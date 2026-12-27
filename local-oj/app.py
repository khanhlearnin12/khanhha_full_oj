import asyncio
import glob
import hashlib
import hmac
import io
import json
import os
import posixpath
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import zipfile
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import List, Optional
from urllib.parse import urlencode

import jwt
import requests as http_requests
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel

app = FastAPI(title="Local CSES-Style OJ")
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "oj_data"
DATA_DIR.mkdir(exist_ok=True)
UI_DIST = BASE_DIR.parent / "local-oj-ui" / "dist"

# --- Auth / env config (production-ready; no hardcoded secrets) ---
GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_REDIRECT_URI = os.getenv("GOOGLE_REDIRECT_URI", "").strip()
JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "").strip()
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_HOURS = max(1, int(os.getenv("JWT_EXPIRE_HOURS", "168") or "168"))  # default 7 days
AUTH_COOKIE_NAME = os.getenv("AUTH_COOKIE_NAME", "oj_session").strip() or "oj_session"
AUTH_COOKIE_SECURE = os.getenv("AUTH_COOKIE_SECURE", "").strip().lower() in {"1", "true", "yes"}
FRONTEND_BASE_URL = os.getenv("FRONTEND_BASE_URL", "http://localhost:5173").strip().rstrip("/")
# Comma-separated verified Google emails auto-promoted to admin on login (case-insensitive).
ADMIN_EMAILS = {e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()}
ALLOWED_ROLES = {"user", "ta", "admin"}

# Comma-separated extra origins, e.g. "https://khanhhaoj.dev,https://www.khanhhaoj.dev"
EXTRA_CORS_ORIGINS = [o.strip().rstrip("/") for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]

def _cors_origins() -> list[str]:
    base = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "https://khanhhaoj.dev",
        "https://www.khanhhaoj.dev",
    ]
    if FRONTEND_BASE_URL:
        base.append(FRONTEND_BASE_URL)
    base.extend(EXTRA_CORS_ORIGINS)
    # de-dupe while preserving order
    seen = set()
    out = []
    for o in base:
        if o and o not in seen:
            seen.add(o)
            out.append(o)
    return out

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

USERS_DB = DATA_DIR / "users.db"
_USERS_DB_LOCK = threading.Lock()


def _db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(USERS_DB), timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init_users_db() -> None:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    google_sub TEXT NOT NULL UNIQUE,
                    email TEXT NOT NULL,
                    email_verified INTEGER NOT NULL DEFAULT 0,
                    name TEXT NOT NULL DEFAULT '',
                    picture TEXT NOT NULL DEFAULT '',
                    role TEXT NOT NULL DEFAULT 'user',
                    created_at TEXT NOT NULL,
                    last_login TEXT NOT NULL
                )
                """
            )
            # Migration an toàn cho DB cũ chưa có cột role
            cols = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
            if "role" not in cols:
                conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
            conn.execute(
                "UPDATE users SET role = 'user' WHERE role IS NULL OR role NOT IN ('user', 'ta', 'admin')"
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS announcements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    content_md TEXT NOT NULL DEFAULT '',
                    is_pinned INTEGER NOT NULL DEFAULT 0,
                    is_published INTEGER NOT NULL DEFAULT 1,
                    author_id INTEGER,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            ann_cols = {row["name"] for row in conn.execute("PRAGMA table_info(announcements)").fetchall()}
            if "is_published" not in ann_cols:
                conn.execute("ALTER TABLE announcements ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1")
            if "author_id" not in ann_cols:
                conn.execute("ALTER TABLE announcements ADD COLUMN author_id INTEGER")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_announcements_order ON announcements(is_published, is_pinned, created_at)"
            )
            conn.commit()
        finally:
            conn.close()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_role(u: dict) -> str:
    role = str(u.get("role") or "user").strip().lower()
    return role if role in ALLOWED_ROLES else "user"


def _is_admin_email(email: str, email_verified: bool) -> bool:
    return bool(email_verified) and str(email or "").strip().lower() in ADMIN_EMAILS


def upsert_google_user(*, google_sub: str, email: str, email_verified: bool, name: str, picture: str) -> dict:
    now = _now_iso()
    promoted = _is_admin_email(email, email_verified)
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            row = conn.execute("SELECT * FROM users WHERE google_sub = ?", (google_sub,)).fetchone()
            if row is None:
                role = "admin" if promoted else "user"
                cur = conn.execute(
                    """
                    INSERT INTO users (google_sub, email, email_verified, name, picture, role, created_at, last_login)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (google_sub, email, 1 if email_verified else 0, name, picture, role, now, now),
                )
                conn.commit()
                user_id = int(cur.lastrowid)
            else:
                # Tự promote khi verified email nằm trong ADMIN_EMAILS; không tự demote.
                role = "admin" if promoted else _normalize_role(dict(row))
                conn.execute(
                    """
                    UPDATE users
                    SET email = ?, email_verified = ?, name = ?, picture = ?, role = ?, last_login = ?
                    WHERE google_sub = ?
                    """,
                    (email, 1 if email_verified else 0, name, picture, role, now, google_sub),
                )
                conn.commit()
                user_id = int(row["id"])
            out = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            conn.commit()
            return dict(out) if out else {}
        finally:
            conn.close()


def get_user_by_id(user_id: int) -> Optional[dict]:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def list_users() -> list[dict]:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            rows = conn.execute("SELECT * FROM users ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def set_user_role(user_id: int, role: str) -> Optional[dict]:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            cur = conn.execute("UPDATE users SET role = ? WHERE id = ?", (role, user_id))
            conn.commit()
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def _username_for_user(u: dict) -> str:
    """Stable human-readable username derived from the Google email/name."""
    email = str(u.get("email") or "").strip().lower()
    if "@" in email:
        local = re.sub(r"[^a-z0-9_.-]", "_", email.split("@", 1)[0]).strip("._-")
        if local:
            return local[:64]
    name = re.sub(r"[^a-zA-Z0-9_.-]", "_", str(u.get("name") or "")).strip("._-")
    if name:
        return name[:64]
    return f"user_{u.get('id') or 0}"


def _public_user(u: dict) -> dict:
    return {
        "id": u.get("id"),
        "username": _username_for_user(u),
        "email": u.get("email", ""),
        "name": u.get("name", ""),
        "picture": u.get("picture", ""),
        "role": _normalize_role(u),
        "created_at": u.get("created_at", ""),
        "last_login": u.get("last_login", ""),
    }


def _announcement_public(row: sqlite3.Row) -> dict:
    return {
        "id": int(row["id"]),
        "title": row["title"],
        "content_md": row["content_md"],
        "is_pinned": bool(row["is_pinned"]),
        "is_published": bool(row["is_published"]),
        "author_id": row["author_id"],
        "author_name": row["author_name"] if "author_name" in row.keys() else "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_announcements(published_only: bool = True) -> list[dict]:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            where = "WHERE a.is_published = 1" if published_only else ""
            rows = conn.execute(
                f"""
                SELECT a.*, COALESCE(u.name, '') AS author_name
                FROM announcements a
                LEFT JOIN users u ON u.id = a.author_id
                {where}
                ORDER BY a.is_pinned DESC, a.created_at DESC, a.id DESC
                """
            ).fetchall()
            return [_announcement_public(r) for r in rows]
        finally:
            conn.close()


def get_announcement(announcement_id: int) -> Optional[dict]:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            row = conn.execute(
                """
                SELECT a.*, COALESCE(u.name, '') AS author_name
                FROM announcements a
                LEFT JOIN users u ON u.id = a.author_id
                WHERE a.id = ?
                """,
                (announcement_id,),
            ).fetchone()
            return _announcement_public(row) if row else None
        finally:
            conn.close()


def create_announcement(*, title: str, content_md: str, is_pinned: bool, is_published: bool, author_id: int) -> dict:
    now = _now_iso()
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            cur = conn.execute(
                """
                INSERT INTO announcements (title, content_md, is_pinned, is_published, author_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (title, content_md, 1 if is_pinned else 0, 1 if is_published else 0, author_id, now, now),
            )
            conn.commit()
            new_id = int(cur.lastrowid)
        finally:
            conn.close()
    return get_announcement(new_id) or {}


def update_announcement(announcement_id: int, **fields) -> Optional[dict]:
    allowed = {"title", "content_md", "is_pinned", "is_published"}
    updates = {k: v for k, v in fields.items() if k in allowed and v is not None}
    if not updates:
        return get_announcement(announcement_id)
    updates["updated_at"] = _now_iso()
    if "is_pinned" in updates:
        updates["is_pinned"] = 1 if updates["is_pinned"] else 0
    if "is_published" in updates:
        updates["is_published"] = 1 if updates["is_published"] else 0
    set_sql = ", ".join(f"{k} = ?" for k in updates)
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            cur = conn.execute(
                f"UPDATE announcements SET {set_sql} WHERE id = ?",
                (*updates.values(), announcement_id),
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
        finally:
            conn.close()
    return get_announcement(announcement_id)


def delete_announcement(announcement_id: int) -> bool:
    with _USERS_DB_LOCK:
        conn = _db_connect()
        try:
            cur = conn.execute("DELETE FROM announcements WHERE id = ?", (announcement_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def _require_auth_config() -> None:
    missing = []
    if not GOOGLE_CLIENT_ID:
        missing.append("GOOGLE_CLIENT_ID")
    if not GOOGLE_CLIENT_SECRET:
        missing.append("GOOGLE_CLIENT_SECRET")
    if not GOOGLE_REDIRECT_URI:
        missing.append("GOOGLE_REDIRECT_URI")
    if not JWT_SECRET_KEY:
        missing.append("JWT_SECRET_KEY")
    if missing:
        raise HTTPException(status_code=500, detail=f"Auth chưa được cấu hình: thiếu {', '.join(missing)}")


def _issue_session_jwt(user: dict) -> str:
    _require_auth_config()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user["id"]),
        "email": user.get("email", ""),
        "name": user.get("name", ""),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=JWT_EXPIRE_HOURS)).timestamp()),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def _cookie_secure(request: Request) -> bool:
    # Explicit env wins; otherwise secure when behind https / production base url.
    if os.getenv("AUTH_COOKIE_SECURE", "").strip():
        return AUTH_COOKIE_SECURE
    if FRONTEND_BASE_URL.startswith("https://"):
        return True
    xf_proto = (request.headers.get("x-forwarded-proto") or "").lower()
    return xf_proto == "https" or request.url.scheme == "https"


def _set_session_cookie(response, request: Request, token: str) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        max_age=JWT_EXPIRE_HOURS * 3600,
        httponly=True,
        secure=_cookie_secure(request),
        samesite="Lax",
        path="/",
    )


def _clear_session_cookie(response, request: Request) -> None:
    response.delete_cookie(
        key=AUTH_COOKIE_NAME,
        path="/",
        httponly=True,
        secure=_cookie_secure(request),
        samesite="Lax",
    )


def _decode_session_token(token: str) -> dict:
    _require_auth_config()
    try:
        return jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập đã hết hạn.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ.")


def get_current_user(request: Request) -> dict:
    token = request.cookies.get(AUTH_COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="Chưa đăng nhập.")
    payload = _decode_session_token(token)
    sub = str(payload.get("sub") or "").strip()
    if not sub.isdigit():
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ.")
    user = get_user_by_id(int(sub))
    if not user:
        raise HTTPException(status_code=401, detail="Tài khoản không tồn tại.")
    return user


def get_optional_user(request: Request) -> Optional[dict]:
    token = request.cookies.get(AUTH_COOKIE_NAME)
    if not token:
        return None
    try:
        payload = _decode_session_token(token)
        sub = str(payload.get("sub") or "").strip()
        if not sub.isdigit():
            return None
        return get_user_by_id(int(sub))
    except Exception:
        return None


def require_roles(*allowed_roles: str):
    """FastAPI dependency: yêu cầu đăng nhập + role nằm trong allowed_roles (403 nếu sai)."""
    allowed = set(allowed_roles)

    def _check(user: dict = Depends(get_current_user)) -> dict:
        if _normalize_role(user) not in allowed:
            raise HTTPException(status_code=403, detail="Bạn không có quyền thực hiện thao tác này.")
        return user

    return _check


def require_admin(user: dict = Depends(require_roles("admin"))) -> dict:
    """Chỉ admin (đăng nhập Google, role = admin)."""
    return user


def require_staff(user: dict = Depends(require_roles("ta", "admin"))) -> dict:
    """ta hoặc admin: được xem mọi submission."""
    return user


def require_admin_or_management(
    request: Request,
    x_management_token: Optional[str] = Header(default=None),
) -> dict:
    """Cho phép admin (Google session) hoặc token mật khẩu Management (legacy).

    Nếu đã có Google session mà role không phải admin thì từ chối 403 ngay cả khi
    có X-Management-Token, để tránh user thường lạm dụng token Management cũ.
    """
    user = get_optional_user(request)
    if user is not None:
        if _normalize_role(user) != "admin":
            raise HTTPException(status_code=403, detail="Bạn không có quyền quản lý (cần role admin).")
        return user
    require_management(x_management_token)
    return {"id": 0, "email": "", "name": "", "role": "admin"}


init_users_db()

@app.on_event("startup")
def _startup_init() -> None:
    init_users_db()


# ------------------------- Google OAuth 2.0 / Session auth -------------------------
GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}
OAUTH_STATE_COOKIE = "oj_oauth_state"


class GoogleCredential(BaseModel):
    credential: str


def _verify_google_id_token(raw_id_token: str) -> dict:
    """Strictly verify Google ID token signature, aud, iss and email_verified."""
    _require_auth_config()
    try:
        claims = google_id_token.verify_oauth2_token(
            raw_id_token,
            google_requests.Request(),
            audience=GOOGLE_CLIENT_ID,
        )
    except Exception as exc:
        raise HTTPException(status_code=401, detail=f"Google ID token không hợp lệ: {exc}")
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise HTTPException(status_code=401, detail="Google ID token có issuer không hợp lệ.")
    if claims.get("aud") != GOOGLE_CLIENT_ID:
        raise HTTPException(status_code=401, detail="Google ID token có audience không khớp GOOGLE_CLIENT_ID.")
    if claims.get("email_verified") is not True:
        raise HTTPException(status_code=401, detail="Tài khoản Google chưa xác thực email.")
    email = str(claims.get("email") or "").strip()
    if not email:
        raise HTTPException(status_code=401, detail="Google ID token thiếu email.")
    return {
        "google_sub": str(claims.get("sub") or ""),
        "email": email,
        "email_verified": True,
        "name": str(claims.get("name") or email.split("@")[0]),
        "picture": str(claims.get("picture") or ""),
    }


def _session_response(request: Request, identity: dict) -> JSONResponse:
    user = upsert_google_user(**identity)
    token = _issue_session_jwt(user)
    response = JSONResponse({"user": _public_user(user)})
    _set_session_cookie(response, request, token)
    return response


@app.get("/api/auth/google/login")
async def auth_google_login(request: Request, next: str = ""):
    """Bắt đầu OAuth 2.0 authorization-code flow (dùng cho nút Sign in with Google)."""
    _require_auth_config()
    state = secrets.token_urlsafe(24)
    safe_next = next if (next.startswith("/") and not next.startswith("//")) else ""
    params = {
        "client_id": GOOGLE_CLIENT_ID,
        "redirect_uri": GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "access_type": "online",
        "prompt": "select_account",
        "include_granted_scopes": "true",
    }
    response = RedirectResponse(url=f"{GOOGLE_AUTHORIZE_URL}?{urlencode(params)}")
    response.set_cookie(
        key=OAUTH_STATE_COOKIE,
        value=f"{state}|{safe_next}",
        max_age=600,
        httponly=True,
        secure=_cookie_secure(request),
        samesite="Lax",
        path="/",
    )
    return response


def _auth_redirect_error() -> RedirectResponse:
    """Trả về frontend kèm cờ lỗi để UI hiển thị trạng thái thất bại."""
    sep = "&" if "?" in FRONTEND_BASE_URL else "?"
    response = RedirectResponse(url=f"{FRONTEND_BASE_URL}{sep}auth_error=1", status_code=303)
    response.delete_cookie(OAUTH_STATE_COOKIE, path="/")
    return response


@app.get("/api/auth/google/callback")
async def auth_google_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    """Đổi authorization code lấy ID token, verify nghiêm ngặt rồi cấp session JWT cookie."""
    _require_auth_config()
    saved = request.cookies.get(OAUTH_STATE_COOKIE, "")
    expected_state, _, safe_next = saved.partition("|")
    if error or not code or not state or not hmac.compare_digest(state, expected_state):
        return _auth_redirect_error()

    try:
        token_res = await asyncio.to_thread(
            http_requests.post,
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
            timeout=10,
        )
        token_res.raise_for_status()
        payload = token_res.json()
    except Exception:
        return _auth_redirect_error()

    raw_id_token = str(payload.get("id_token") or "")
    if not raw_id_token:
        return _auth_redirect_error()

    try:
        identity = _verify_google_id_token(raw_id_token)
        user = upsert_google_user(**identity)
        jwt_token = _issue_session_jwt(user)
    except HTTPException:
        return _auth_redirect_error()

    target = f"{FRONTEND_BASE_URL}{safe_next}" if safe_next else FRONTEND_BASE_URL
    response = RedirectResponse(url=target, status_code=303)
    _set_session_cookie(response, request, jwt_token)
    response.delete_cookie(OAUTH_STATE_COOKIE, path="/")
    return response


@app.post("/api/auth/google/token")
async def auth_google_token(body: GoogleCredential, request: Request):
    """Đăng nhập bằng Google ID token (dùng với @react-oauth/google nếu bật)."""
    identity = _verify_google_id_token(body.credential)
    return _session_response(request, identity)


@app.get("/api/auth/me")
async def auth_me(user: dict = Depends(get_current_user)):
    return {"user": _public_user(user)}


@app.post("/api/auth/logout")
async def auth_logout(request: Request):
    response = JSONResponse({"ok": True})
    _clear_session_cookie(response, request)
    return response


class RoleUpdate(BaseModel):
    role: str


@app.get("/api/admin/users")
async def admin_list_users(admin: dict = Depends(require_admin)):
    users = [_public_user(u) for u in list_users()]
    # Optional submission/AC statistics for the Management > Users table.
    try:
        stats: dict[int, dict[str, int]] = {}
        for rec in _load_staff_submission_records():
            uid = rec.get("user_id")
            if not uid:
                continue
            bucket = stats.setdefault(int(uid), {"submission_count": 0, "ac_count": 0})
            bucket["submission_count"] += 1
            if rec.get("overall") == "AC":
                bucket["ac_count"] += 1
        for u in users:
            bucket = stats.get(int(u["id"]), {})
            u["submission_count"] = bucket.get("submission_count", 0)
            u["ac_count"] = bucket.get("ac_count", 0)
    except Exception:
        for u in users:
            u["submission_count"] = 0
            u["ac_count"] = 0
    return {"users": users}


@app.patch("/api/admin/users/{user_id}/role")
async def admin_update_user_role(user_id: int, payload: RoleUpdate, admin: dict = Depends(require_admin)):
    role = str(payload.role or "").strip().lower()
    if role not in ALLOWED_ROLES:
        raise HTTPException(status_code=400, detail=f"Role không hợp lệ. Chọn một trong: {', '.join(sorted(ALLOWED_ROLES))}.")
    if int(admin["id"]) == user_id and role != "admin":
        raise HTTPException(status_code=400, detail="Không thể tự gỡ quyền admin của chính mình.")
    updated = set_user_role(user_id, role)
    if updated is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng.")
    return {"user": _public_user(updated)}


# ------------------------- Announcements (SQLite, Markdown) -------------------------
class AnnouncementCreate(BaseModel):
    title: str
    content_md: str = ""
    is_pinned: bool = False
    is_published: bool = True


class AnnouncementUpdate(BaseModel):
    title: Optional[str] = None
    content_md: Optional[str] = None
    is_pinned: Optional[bool] = None
    is_published: Optional[bool] = None


@app.get("/api/announcements")
async def public_announcements():
    """Published announcements only: pinned first, then newest created_at."""
    return {"announcements": list_announcements(published_only=True)}


@app.get("/api/management/announcements")
async def management_announcements(_: dict = Depends(require_staff)):
    """All announcements (including drafts) for admin/ta."""
    return {"announcements": list_announcements(published_only=False)}


@app.post("/api/management/announcements", status_code=201)
async def management_create_announcement(payload: AnnouncementCreate, staff: dict = Depends(require_staff)):
    title = str(payload.title or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Tiêu đề không được để trống.")
    created = create_announcement(
        title=title[:300],
        content_md=str(payload.content_md or ""),
        is_pinned=bool(payload.is_pinned),
        is_published=bool(payload.is_published),
        author_id=int(staff["id"]),
    )
    return {"announcement": created}


@app.put("/api/management/announcements/{announcement_id}")
async def management_update_announcement(
    announcement_id: int, payload: AnnouncementUpdate, _: dict = Depends(require_staff)
):
    fields = payload.model_dump(exclude_unset=True)
    if "title" in fields:
        fields["title"] = str(fields["title"] or "").strip()
        if not fields["title"]:
            raise HTTPException(status_code=400, detail="Tiêu đề không được để trống.")
        fields["title"] = fields["title"][:300]
    if "content_md" in fields:
        fields["content_md"] = str(fields["content_md"] or "")
    updated = update_announcement(announcement_id, **fields)
    if updated is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy thông báo.")
    return {"announcement": updated}


@app.delete("/api/management/announcements/{announcement_id}")
async def management_delete_announcement(announcement_id: int, _: dict = Depends(require_staff)):
    if not delete_announcement(announcement_id):
        raise HTTPException(status_code=404, detail="Không tìm thấy thông báo.")
    return {"ok": True, "id": announcement_id}


templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"}
ALLOWED_IMAGE_TYPES = {
    "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/svg+xml",
}
ALLOWED_PDF_EXTS = {".pdf"}
ALLOWED_PDF_TYPES = {"application/pdf"}
ALLOWED_ASSET_EXTS = ALLOWED_IMAGE_EXTS | ALLOWED_PDF_EXTS

BULK_MAX_UPLOAD_MB = 500
BULK_MAX_FILES = 5000
BULK_MAX_UNCOMPRESSED_MB = 1024

JUDGE_MODE = os.getenv("JUDGE_MODE", "local").strip().lower()  # local | docker
RUNNER_IMAGE = os.getenv("RUNNER_IMAGE", "local-oj-runner:latest").strip()
RUNNER_MEMORY = os.getenv("RUNNER_MEMORY", "256m").strip()
RUNNER_CPUS = os.getenv("RUNNER_CPUS", "1").strip()
RUNNER_PIDS = os.getenv("RUNNER_PIDS", "64").strip()

# Trên macOS, /usr/bin/g++ thực chất là Apple Clang và KHÔNG có <bits/stdc++.h>.
# Ưu tiên GNU GCC từ Homebrew (có sẵn bits/stdc++.h), nếu không có thì dùng
# header tương thích tại local-oj/compat/bits/stdc++.h với Apple Clang.
CPP_COMPAT_DIR = BASE_DIR / "compat"


def _compiler_supports_bits_stdcpp(compiler: str) -> bool:
    try:
        proc = subprocess.run(
            [compiler, "-std=c++17", "-x", "c++", "-fsyntax-only", "-"],
            input="#include <bits/stdc++.h>\nint main() { return 0; }\n",
            capture_output=True,
            text=True,
            timeout=10,
        )
        return proc.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _detect_cpp_compiler() -> List[str]:
    override = os.getenv("CPP_COMPILER", "").strip()
    if override:
        # Khi host chỉ định rõ compiler, tôn trọng lựa chọn đó (thêm shim nếu compiler không có bits/stdc++.h).
        return [override] if _compiler_supports_bits_stdcpp(override) else [override, "-I", str(CPP_COMPAT_DIR)]
    candidates: List[str] = []
    homebrew_gcc: List[str] = []
    for pattern in ("/opt/homebrew/bin/g++-*", "/usr/local/bin/g++-*", "/opt/local/bin/g++-*"):
        for path in glob.glob(pattern):
            version = [int(x) for x in re.findall(r"\d+", Path(path).name)]
            homebrew_gcc.append((version, path))
    candidates.extend(path for _, path in sorted(homebrew_gcc, reverse=True))
    candidates.extend(["g++", "clang++", "c++"])

    seen = set()
    for compiler in candidates:
        if not compiler or compiler in seen:
            continue
        seen.add(compiler)
        if _compiler_supports_bits_stdcpp(compiler):
            return [compiler]

    fallback = shutil.which("g++") or shutil.which("clang++") or "g++"
    return [fallback, "-I", str(CPP_COMPAT_DIR)]


CPP_COMPILER_CMD = _detect_cpp_compiler()
C_COMPILER_CMD = [os.getenv("C_COMPILER", "").strip() or shutil.which("gcc") or "gcc"]
print(f"[Local OJ] C++ compiler: {' '.join(CPP_COMPILER_CMD)}", flush=True)

# Giới hạn số lần chấm chạy song song để tránh quá tải CPU (đặc biệt khi 40-60 HS nộp cùng lúc).
# Mặc định 1 (an toàn cho máy yếu). Tăng lên 2 nếu máy đủ khỏe.
JUDGE_MAX_CONCURRENT = max(1, int(os.getenv("JUDGE_MAX_CONCURRENT", "1") or "1"))
_JUDGE_SEMAPHORE: asyncio.Semaphore | None = None
_JUDGE_SEMAPHORE_LOCK = threading.Lock()


def _get_judge_semaphore() -> asyncio.Semaphore:
    # Tạo semaphore gắn với event loop hiện tại (tránh lỗi "attached to a different loop").
    global _JUDGE_SEMAPHORE
    with _JUDGE_SEMAPHORE_LOCK:
        if _JUDGE_SEMAPHORE is None:
            _JUDGE_SEMAPHORE = asyncio.Semaphore(JUDGE_MAX_CONCURRENT)
        return _JUDGE_SEMAPHORE

# Bảo vệ thao tác quản lý (tạo/sửa/xoá problem/problemset, upload tests/assets, bulk import).
# Mật khẩu được lưu NGOÀI repo (~/.local-oj/management_password, hoặc LOCAL_OJ_CONFIG_DIR)
# nên push GitHub / clone lại trên cùng máy vẫn dùng lại được, không cần copy tay.
# Ưu tiên: MANAGEMENT_PASSWORD (env/.env) > file host > oj_data/management_password.txt (cũ) > tự sinh.
HOST_CONFIG_DIR = Path(
    os.getenv("LOCAL_OJ_CONFIG_DIR", "").strip()
    or os.getenv("XDG_CONFIG_HOME", "").strip()
    or (Path.home() / ".local-oj")
).expanduser()
HOST_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
try:
    os.chmod(HOST_CONFIG_DIR, 0o700)
except OSError:
    pass
MANAGEMENT_PASSWORD_FILE = HOST_CONFIG_DIR / "management_password"
LEGACY_MANAGEMENT_PASSWORD_FILE = DATA_DIR / "management_password.txt"


def _write_management_password(password: str) -> None:
    MANAGEMENT_PASSWORD_FILE.write_text(password, encoding="utf-8")
    try:
        os.chmod(MANAGEMENT_PASSWORD_FILE, 0o600)
    except OSError:
        pass


def _load_management_password() -> str:
    env_pw = os.getenv("MANAGEMENT_PASSWORD", "").strip()
    if env_pw:
        return env_pw
    if MANAGEMENT_PASSWORD_FILE.exists():
        saved = MANAGEMENT_PASSWORD_FILE.read_text(encoding="utf-8").strip()
        if saved:
            return saved
    # Migration từ bản trước: giữ nguyên mật khẩu đang dùng trong oj_data
    if LEGACY_MANAGEMENT_PASSWORD_FILE.exists():
        legacy = LEGACY_MANAGEMENT_PASSWORD_FILE.read_text(encoding="utf-8").strip()
        if legacy:
            _write_management_password(legacy)
            print(f"[Local OJ] Đã chuyển mật khẩu Management sang {MANAGEMENT_PASSWORD_FILE}", flush=True)
            return legacy
    generated = secrets.token_urlsafe(9)
    _write_management_password(generated)
    print(f"[Local OJ] Management password (host only): {generated}", flush=True)
    print(f"[Local OJ] Saved at: {MANAGEMENT_PASSWORD_FILE} (tự dùng lại cho mọi clone trên máy này)", flush=True)
    print("[Local OJ] Đổi mật khẩu: MANAGEMENT_PASSWORD=... ./run.sh (hoặc xoá file trên rồi restart)", flush=True)
    return generated


MANAGEMENT_PASSWORD = _load_management_password()
MANAGEMENT_TOKENS: dict[str, int] = {}
MANAGEMENT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000  # 7 ngày


def _is_hidden_or_macosx(rel_parts: tuple[str, ...]) -> bool:
    for part in rel_parts:
        if part.startswith(".") or part == "__MACOSX":
            return True
    return False


def safe_extract_zip(
    zf: zipfile.ZipFile,
    dest_dir: Path,
    allowed_exts: set[str] | None = None,
    flatten: bool = False,
    max_files: int = BULK_MAX_FILES,
    max_bytes: int = BULK_MAX_UNCOMPRESSED_MB * 1024 * 1024,
) -> tuple[int, int]:
    """Safely extract zip contents protecting against Zip Slip, symlinks, and zip bombs."""
    dest_resolved = dest_dir.resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)
    extracted_files = 0
    extracted_bytes = 0

    for member in zf.infolist():
        if member.is_dir():
            continue
        # Skip symlinks (Unix mode 0120000)
        if ((member.external_attr >> 16) & 0o170000) == 0o120000:
            continue
        member_path = Path(member.filename)
        if member_path.is_absolute() or ".." in member_path.parts:
            raise ValueError(f"Unsafe path in ZIP: {member.filename}")
        if _is_hidden_or_macosx(member_path.parts):
            continue

        filename = member_path.name
        if not filename:
            continue
        if allowed_exts is not None and member_path.suffix.lower() not in allowed_exts:
            continue

        extracted_files += 1
        if extracted_files > max_files:
            raise ValueError(f"ZIP vượt quá số lượng file cho phép ({max_files}).")
        if extracted_bytes + max(member.file_size, 0) > max_bytes:
            raise ValueError("ZIP vượt quá dung lượng giải nén tối đa.")

        target = (dest_resolved / filename) if flatten else (dest_resolved / member_path)
        target_resolved = target.resolve()
        if dest_resolved not in target_resolved.parents:
            raise ValueError(f"Unsafe destination path in ZIP: {member.filename}")

        target_resolved.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(member) as src, target_resolved.open("wb") as dst:
            while True:
                chunk = src.read(65536)
                if not chunk:
                    break
                extracted_bytes += len(chunk)
                if extracted_bytes > max_bytes:
                    raise ValueError("ZIP vượt quá dung lượng giải nén tối đa.")
                dst.write(chunk)

    return extracted_files, extracted_bytes


def has_problem_payload(directory: Path) -> bool:
    for child in directory.iterdir():
        if child.name.startswith(".") or child.name == "__MACOSX":
            continue
        if child.is_file():
            suffix = child.suffix.lower()
            if (
                suffix in ALLOWED_ASSET_EXTS
                or suffix in {".zip", ".in", ".out"}
                or child.name.lower() in {"meta.txt", "statement.txt"}
            ):
                return True
    return False


def discover_problem_dirs(root_dir: Path) -> list[Path]:
    subdirs = sorted(
        [
            p
            for p in root_dir.iterdir()
            if p.is_dir() and not p.name.startswith(".") and p.name != "__MACOSX"
        ],
        key=lambda p: natural_key(p.name),
    )
    if len(subdirs) == 1 and not has_problem_payload(subdirs[0]):
        nested = sorted(
            [
                p
                for p in subdirs[0].iterdir()
                if p.is_dir() and not p.name.startswith(".") and p.name != "__MACOSX"
            ],
            key=lambda p: natural_key(p.name),
        )
        if nested:
            return nested
    return subdirs


def derive_problem_title(folder: Path, pdf_paths: list[Path]) -> str:
    meta_file = folder / "meta.txt"
    if meta_file.is_file():
        meta_text = meta_file.read_text(encoding="utf-8", errors="replace").strip()
        if meta_text:
            return meta_text
    if pdf_paths:
        stem = pdf_paths[0].stem.strip()
        if stem:
            return stem
    return folder.name.strip()


def judge_in_docker(sub: "Submission", tests_dir: Path, stems: list[str]) -> dict:
    """Compile and execute all test cases inside an isolated single-shot Docker container."""
    ext_map = {"cpp": ".cpp", "c": ".c", "python": ".py"}
    if sub.language not in ext_map:
        raise HTTPException(status_code=400, detail="Ngôn ngữ không được hỗ trợ.")

    with tempfile.TemporaryDirectory() as job_tmp:
        job_dir = Path(job_tmp)
        os.chmod(job_dir, 0o755)
        src_name = f"main{ext_map[sub.language]}"
        src_path = job_dir / src_name
        src_path.write_text(sub.code, encoding="utf-8")
        os.chmod(src_path, 0o644)

        job_cfg = {
            "language": sub.language,
            "source_file": src_name,
            "time_limit": sub.time_limit,
            "stems": stems,
        }
        cfg_path = job_dir / "job.json"
        cfg_path.write_text(json.dumps(job_cfg), encoding="utf-8")
        os.chmod(cfg_path, 0o644)

        docker_cmd = [
            "docker",
            "run",
            "--rm",
            "--network=none",
            "--read-only",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            f"--memory={RUNNER_MEMORY}",
            f"--cpus={RUNNER_CPUS}",
            f"--pids-limit={RUNNER_PIDS}",
            "--user",
            "65534:65534",
            "--tmpfs",
            "/work:rw,exec,nosuid,size=64m",
            "-v",
            f"{job_dir.resolve()}:/job:ro",
            "-v",
            f"{tests_dir.resolve()}:/tests:ro",
            RUNNER_IMAGE,
            "python3",
            "/judge/judge_runner.py",
            "/job/job.json",
        ]
        outer_timeout = 15.0 + max(1, len(stems)) * (float(sub.time_limit) + 1.0)
        try:
            proc = subprocess.run(
                docker_cmd,
                capture_output=True,
                text=True,
                timeout=outer_timeout,
            )
        except FileNotFoundError:
            raise HTTPException(
                status_code=500,
                detail="JUDGE_MODE=docker nhưng không tìm thấy lệnh docker trên máy.",
            )
        except subprocess.TimeoutExpired:
            return {
                "overall": "TLE",
                "compile_error": None,
                "results": [
                    {
                        "test": stem,
                        "verdict": "TLE",
                        "time_ms": round(sub.time_limit * 1000, 1),
                        "detail": "Container exceeded total time limit",
                    }
                    for stem in stems
                ],
            }

        if proc.returncode != 0:
            return {
                "overall": "RE",
                "compile_error": None,
                "results": [
                    {
                        "test": "runner",
                        "verdict": "RE",
                        "time_ms": 0.0,
                        "detail": (proc.stderr or proc.stdout or f"Docker exit code: {proc.returncode}")[:500],
                    }
                ],
            }

        try:
            return json.loads(proc.stdout)
        except Exception:
            return {
                "overall": "RE",
                "compile_error": None,
                "results": [
                    {
                        "test": "runner",
                        "verdict": "RE",
                        "time_ms": 0.0,
                        "detail": f"Invalid runner output: {proc.stdout[:400]}",
                    }
                ],
            }

PROBLEMSETS_FILE = DATA_DIR / "problemsets.json"
ALLOWED_PROBLEMSET_STATUSES = {"not_yet", "start", "on_going", "end_time"}
# Khoảng thời gian trước giờ bắt đầu được coi là trạng thái "start" (đang bắt đầu).
START_SOON_WINDOW_MINUTES = 15
# Ôn tập: sau REVIEW_AC_THRESHOLD lần AC trên cùng 1 bài (mọi problemset), nếu lần AC
# gần nhất cũ hơn REVIEW_LOCK_DAYS ngày thì khoá nút "Hiện danh sách" của bài đó.
REVIEW_AC_THRESHOLD = 5
REVIEW_LOCK_DAYS = 3
# ps_id -> {token: thời điểm cấp token (ms)}. Token cấp sau khi end được coi là mở lại bằng mật khẩu.
UNLOCK_TOKENS: dict[str, dict[str, int]] = {}
_LAST_SUBMISSION_ID_MS = 0


def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    actual_salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        actual_salt.encode("utf-8"),
        100_000,
    ).hex()
    return digest, actual_salt


def verify_password(password: str, stored_hash: str, stored_salt: str) -> bool:
    if not stored_hash or not stored_salt:
        return False
    candidate, _ = hash_password(password, stored_salt)
    return hmac.compare_digest(candidate, stored_hash)


def _cleanup_management_tokens() -> None:
    now = int(time.time() * 1000)
    expired = [tok for tok, ts in MANAGEMENT_TOKENS.items() if now - ts > MANAGEMENT_TOKEN_TTL_MS]
    for tok in expired:
        MANAGEMENT_TOKENS.pop(tok, None)


def verify_management_password(password: str) -> bool:
    return hmac.compare_digest(password, MANAGEMENT_PASSWORD)


def issue_management_token() -> str:
    _cleanup_management_tokens()
    token = secrets.token_urlsafe(24)
    MANAGEMENT_TOKENS[token] = int(time.time() * 1000)
    return token


def require_management(x_management_token: Optional[str] = Header(default=None)) -> None:
    _cleanup_management_tokens()
    token = (x_management_token or "").strip()
    if not token or token not in MANAGEMENT_TOKENS:
        raise HTTPException(status_code=401, detail="Cần đăng nhập Management để thực hiện thao tác này.")
    # Chạm để gia hạn phiên hoạt động
    MANAGEMENT_TOKENS[token] = int(time.time() * 1000)


def normalize_tags(tags: Optional[List[str] | str]) -> list[str]:
    if tags is None:
        return []
    raw_items = tags.split(",") if isinstance(tags, str) else tags
    seen: set[str] = set()
    cleaned: list[str] = []
    for item in raw_items:
        tag = str(item).strip()
        key = tag.lower()
        if tag and key not in seen:
            seen.add(key)
            cleaned.append(tag)
    return cleaned


def load_problemsets() -> list[dict]:
    if not PROBLEMSETS_FILE.exists():
        return []
    try:
        data = json.loads(PROBLEMSETS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_problemsets(items: list[dict]) -> None:
    tmp_file = PROBLEMSETS_FILE.with_suffix(".tmp")
    tmp_file.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_file.replace(PROBLEMSETS_FILE)


def parse_schedule_ms(value: Optional[str]) -> Optional[int]:
    """Đổi chuỗi datetime-local / ISO sang mốc thời gian (ms). None nếu không hợp lệ."""
    if not value or not str(value).strip():
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        # datetime-local từ trình duyệt là giờ địa phương.
        dt = dt.astimezone()
    return int(dt.timestamp() * 1000)


def derive_problemset_status(ps: dict) -> str:
    """Trạng thái tính theo lịch: not_yet -> start (15p trước) -> on_going -> end_time."""
    stored = ps.get("status", "not_yet")
    if stored not in ALLOWED_PROBLEMSET_STATUSES:
        stored = "not_yet"

    start_ms = parse_schedule_ms(ps.get("date_time"))
    end_ms = parse_schedule_ms(ps.get("end_time"))
    # Không đặt lịch thì dùng status do người dùng chọn thủ công.
    if start_ms is None and end_ms is None:
        return stored

    now_ms = int(time.time() * 1000)
    if end_ms is not None and now_ms > end_ms:
        return "end_time"
    if start_ms is None:
        # Chỉ có end_time (và chưa tới giờ đó) thì coi như đang diễn ra.
        return "on_going"
    if now_ms < start_ms - START_SOON_WINDOW_MINUTES * 60_000:
        return "not_yet"
    if now_ms < start_ms:
        return "start"
    return "on_going"


def problemset_lock_since_ms(ps: dict) -> int:
    """Thời điểm bắt đầu khoá (end_time nếu có, nếu không thì lúc đổi status sang end_time)."""
    end_ms = parse_schedule_ms(ps.get("end_time"))
    if end_ms is not None:
        return end_ms
    return int(ps.get("status_updated_at", 0) or 0)


def slugify_problemset_id(raw: str, existing_ids: set[str]) -> str:
    base = re.sub(r"[^a-zA-Z0-9_-]", "-", (raw or "").strip().lower())
    base = re.sub(r"-+", "-", base).strip("-_")
    if not base:
        base = f"set-{int(time.time())}"
    candidate = base
    n = 2
    while candidate in existing_ids:
        candidate = f"{base}-{n}"
        n += 1
    return candidate


def existing_problem_ids() -> set[str]:
    return {
        p.name
        for p in DATA_DIR.iterdir()
        if p.is_dir() and not p.name.startswith(("_", "."))
    }


def build_problem_summary(p_dir: Path) -> dict:
    meta_file = p_dir / "meta.txt"
    title = meta_file.read_text(encoding="utf-8").strip() if meta_file.exists() else p_dir.name
    tests_dir = p_dir / "tests"
    in_files = list(tests_dir.glob("*.in")) if tests_dir.exists() else []
    images = list_problem_images(p_dir.name, p_dir)
    pdfs = list_problem_pdfs(p_dir.name, p_dir)
    return {
        "id": p_dir.name,
        "title": title,
        "test_count": len(in_files),
        "image_count": len(images),
        "pdf_count": len(pdfs),
    }


def is_problemset_unlocked(ps: dict, token: Optional[str]) -> bool:
    if not ps.get("password_hash"):
        return True
    if not token:
        return False
    issued_at = UNLOCK_TOKENS.get(ps["id"], {}).get(token)
    if issued_at is None:
        return False
    # Đã end thì token cũ (cấp trước giờ kết thúc) không còn giá trị:
    # người dùng phải nhập lại mật khẩu để cấp token mới.
    if derive_problemset_status(ps) == "end_time":
        return issued_at >= problemset_lock_since_ms(ps)
    return True


def serialize_problemset(
    ps: dict,
    valid_problem_ids: set[str],
    include_problem_ids: bool = False,
) -> dict:
    ps_problem_ids = [pid for pid in ps.get("problem_ids", []) if pid in valid_problem_ids]
    has_password = bool(ps.get("password_hash"))
    data = {
        "id": ps["id"],
        "title": ps.get("title", ps["id"]),
        "date_time": ps.get("date_time", ""),
        "end_time": ps.get("end_time", ""),
        "tags": ps.get("tags", []),
        # status luôn được tính theo lịch (nếu có đặt lịch), manual_status là giá trị lưu trong form.
        "status": derive_problemset_status(ps),
        "manual_status": ps.get("status", "not_yet"),
        "has_password": has_password,
        "problem_count": len(ps_problem_ids),
        "created_at": ps.get("created_at", 0),
    }
    if include_problem_ids or not has_password:
        data["problem_ids"] = ps_problem_ids
    return data


def normalize_problem_ids(raw_ids: Optional[List[str]]) -> list[str]:
    if not raw_ids:
        return []
    valid = existing_problem_ids()
    seen: set[str] = set()
    cleaned: list[str] = []
    for pid in raw_ids:
        val = str(pid).strip()
        if val in valid and val not in seen:
            seen.add(val)
            cleaned.append(val)
    return cleaned


class ProblemsetCreate(BaseModel):
    id: Optional[str] = None
    title: str
    date_time: str = ""
    end_time: str = ""
    tags: List[str] | str = []
    status: str = "not_yet"
    password: Optional[str] = None
    problem_ids: List[str] = []


class ProblemsetUpdate(BaseModel):
    title: Optional[str] = None
    date_time: Optional[str] = None
    end_time: Optional[str] = None
    tags: Optional[List[str] | str] = None
    status: Optional[str] = None
    password: Optional[str] = None
    clear_password: bool = False
    problem_ids: Optional[List[str]] = None


class ProblemsetUnlock(BaseModel):
    password: str


class ManagementUnlock(BaseModel):
    password: str


def natural_key(text: str):
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r"(\d+)", text)]


def safe_filename(name: str, fallback: str = "file", allowed_exts: set[str] | None = None) -> str:
    allowed = allowed_exts or ALLOWED_ASSET_EXTS
    name = Path(name or fallback).name
    stem = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(name).stem).strip("._") or fallback
    suffix = Path(name).suffix.lower()
    if suffix not in allowed:
        suffix = ""
    return f"{stem}{suffix}"


def list_problem_images(problem_id: str, p_dir: Path) -> list[dict]:
    assets_dir = p_dir / "assets"
    if not assets_dir.exists():
        return []
    items = []
    for f in sorted(assets_dir.iterdir(), key=lambda p: natural_key(p.name)):
        if f.is_file() and f.suffix.lower() in ALLOWED_IMAGE_EXTS:
            items.append({
                "name": f.name,
                "url": f"/api/problems/{problem_id}/assets/{f.name}",
            })
    return items


def list_problem_pdfs(problem_id: str, p_dir: Path) -> list[dict]:
    assets_dir = p_dir / "assets"
    if not assets_dir.exists():
        return []
    items = []
    for f in sorted(assets_dir.iterdir(), key=lambda p: natural_key(p.name)):
        if f.is_file() and f.suffix.lower() in ALLOWED_PDF_EXTS:
            items.append({
                "name": f.name,
                "url": f"/api/problems/{problem_id}/assets/{f.name}",
            })
    return items


def normalize_output(text: str) -> str:
    # Chuẩn hóa giống CSES: bỏ khoảng trắng thừa cuối mỗi dòng và dòng trống cuối tệp
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines)


class Submission(BaseModel):
    problem_id: str
    language: str  # cpp | c | python
    code: str
    time_limit: float = 1.0  # giây
    # Submission được tách riêng theo problemset. Để trống khi làm bài ở chế độ "Bài tập khác".
    problemset_id: str = ""
    # Gắn bởi /api/submit sau khi xác thực session (không nhận trực tiếp từ client).
    user_id: Optional[int] = None
    user_email: str = ""


def submissions_scope_dir(problem_id: str, problemset_id: str) -> Path:
    """Thư mục submissions riêng cho từng problemset (tránh dùng lại lịch sử cũ)."""
    scope = re.sub(r"[^a-zA-Z0-9_-]", "_", (problemset_id or "").strip()) or "unassigned"
    return DATA_DIR / problem_id / "submissions" / scope


def submission_files(problem_id: str, problemset_id: str) -> list[Path]:
    subs_root = DATA_DIR / problem_id / "submissions"
    if problemset_id:
        scope_dir = submissions_scope_dir(problem_id, problemset_id)
        return sorted(scope_dir.glob("*.json"), key=lambda x: x.name, reverse=True) if scope_dir.exists() else []

    # Chế độ không thuộc problemset: ưu tiên file mới (submissions/unassigned),
    # đồng thời hỗ trợ đọc các file submissions/<timestamp>.json của bản cũ.
    by_name: dict[str, Path] = {}
    if subs_root.exists():
        for f in subs_root.glob("*.json"):
            by_name[f.name] = f
    unassigned_dir = submissions_scope_dir(problem_id, "")
    if unassigned_dir.exists():
        for f in unassigned_dir.glob("*.json"):
            by_name[f.name] = f
    return sorted(by_name.values(), key=lambda x: x.name, reverse=True)


def save_submission(problem_id: str, sub: Submission, result: dict) -> dict:
    global _LAST_SUBMISSION_ID_MS
    subs_dir = submissions_scope_dir(problem_id, sub.problemset_id or "")
    subs_dir.mkdir(parents=True, exist_ok=True)
    ts = max(int(time.time() * 1000), _LAST_SUBMISSION_ID_MS + 1)
    sid = f"{ts}"
    while (subs_dir / f"{sid}.json").exists():
        ts += 1
        sid = f"{ts}"
    _LAST_SUBMISSION_ID_MS = ts
    entry = {
        "id": sid,
        "problem_id": problem_id,
        "problemset_id": sub.problemset_id or "",
        "language": sub.language,
        "time_limit": sub.time_limit,
        "code": sub.code,
        "overall": result.get("overall"),
        "compile_error": result.get("compile_error"),
        "results": result.get("results", []),
        "created_at": ts,
        "user_id": getattr(sub, "user_id", None),
        "user_email": getattr(sub, "user_email", ""),
    }
    (subs_dir / f"{sid}.json").write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
    return entry


def _submission_belongs_to_user(data: dict, user_id: Optional[int] = None, user_email: Optional[str] = None) -> bool:
    """Ownership check. Legacy submissions (no user_id) are hidden from regular users."""
    if user_id is None and not user_email:
        return True
    owner_id = data.get("user_id")
    if owner_id is not None and user_id is not None:
        try:
            if int(owner_id) == int(user_id):
                return True
        except (TypeError, ValueError):
            pass
    owner_email = str(data.get("user_email") or "").strip().lower()
    if owner_email and user_email and owner_email == str(user_email).strip().lower():
        return True
    # Legacy record (no user_id/email match): do not expose to regular users.
    return False


def load_submissions(problem_id: str, problemset_id: str = "", user_id: Optional[int] = None, user_email: Optional[str] = None) -> list[dict]:
    items = []
    for f in submission_files(problem_id, problemset_id):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not _submission_belongs_to_user(data, user_id=user_id, user_email=user_email):
            continue
        items.append({
            "id": data.get("id", f.stem),
            "problem_id": problem_id,
            "problemset_id": data.get("problemset_id", ""),
            "language": data.get("language"),
            "time_limit": data.get("time_limit"),
            "overall": data.get("overall"),
            "created_at": data.get("created_at"),
            "code_preview": "\n".join((data.get("code") or "").splitlines()[:10])[:600],
        })
    return items


def all_submission_dirs(problem_id: str) -> list[tuple[str, Path]]:
    """Mọi thư mục submission của 1 bài: (problemset_id, thư mục)."""
    subs_root = DATA_DIR / problem_id / "submissions"
    if not subs_root.exists():
        return []
    result = []
    for child in sorted(subs_root.iterdir()):
        if child.is_dir() and not child.name.startswith("."):
            result.append(("" if child.name == "unassigned" else child.name, child))
    return result


def load_all_submissions(problem_id: str, user_id: Optional[int] = None, user_email: Optional[str] = None) -> list[dict]:
    """Toàn bộ submission của bài trên mọi problemset (dùng để hiện lại bài cũ)."""
    subs_root = DATA_DIR / problem_id / "submissions"
    if not subs_root.exists():
        return []
    files: list[Path] = []
    for child in subs_root.iterdir():
        if child.is_dir():
            files.extend(child.glob("*.json"))
        elif child.suffix == ".json" and not child.name.startswith("."):
            files.append(child)
    items = []
    for f in sorted(files, key=lambda p: p.name, reverse=True):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not _submission_belongs_to_user(data, user_id=user_id, user_email=user_email):
            continue
        stored = data.get("problemset_id")
        if stored:
            ps_id = str(stored)
        else:
            ps_id = "" if f.parent == subs_root or f.parent.name == "unassigned" else f.parent.name
        items.append({
            "id": data.get("id", f.stem),
            "problem_id": problem_id,
            "problemset_id": ps_id,
            "language": data.get("language"),
            "time_limit": data.get("time_limit"),
            "overall": data.get("overall"),
            "created_at": data.get("created_at"),
            "code_preview": "\n".join((data.get("code") or "").splitlines()[:10])[:600],
        })
    return items


def current_scope_has_ac(problem_id: str, problemset_id: str, user_id: Optional[int] = None, user_email: Optional[str] = None) -> bool:
    """Đã có ít nhất 1 AC trong problemset hiện tại cho bài này (theo đúng user) chưa."""
    return any(s.get("overall") == "AC" for s in load_submissions(problem_id, problemset_id, user_id=user_id, user_email=user_email))


def review_lock_state(problem_id: str, all_subs: Optional[list[dict]] = None) -> dict:
    """Trạng thái khoá danh sách submission theo chu kỳ ôn tập (riêng cho từng bài & từng user).

    Đếm mọi AC của bài trên tất cả problemset. Khi đã đạt ngưỡng và lần AC gần nhất
    cách đây đủ số ngày cấu hình thì khoá. Nộp AC lại làm lần AC gần nhất mới -> mở khoá.
    """
    subs = all_subs if all_subs is not None else []
    ac_times = [
        int(s["created_at"])
        for s in subs
        if s.get("overall") == "AC" and str(s.get("created_at") or "").isdigit()
    ]
    ac_count = len(ac_times)
    latest_ac_at = max(ac_times) if ac_times else None
    lock_after_ms = REVIEW_LOCK_DAYS * 24 * 60 * 60 * 1000
    locked = (
        ac_count >= REVIEW_AC_THRESHOLD
        and latest_ac_at is not None
        and int(time.time() * 1000) - latest_ac_at >= lock_after_ms
    )
    return {
        "review_locked": locked,
        "review_ac_count": ac_count,
        "latest_ac_at": latest_ac_at,
        "review_threshold": REVIEW_AC_THRESHOLD,
        "review_lock_after_days": REVIEW_LOCK_DAYS,
    }


@app.get("/", response_class=HTMLResponse)
async def home(request: Request):
    index_file = UI_DIST / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    return templates.TemplateResponse("index.html", {"request": request})


@app.get("/api/problemsets")
async def list_problemsets():
    items = load_problemsets()
    valid = existing_problem_ids()
    return [serialize_problemset(ps, valid, include_problem_ids=False) for ps in items]


@app.get("/api/problemsets/manage")
async def list_problemsets_manage(_: dict = Depends(require_admin_or_management)):
    items = load_problemsets()
    valid = existing_problem_ids()
    return [serialize_problemset(ps, valid, include_problem_ids=True) for ps in items]


@app.get("/api/problemsets/unassigned")
async def list_unassigned_problems():
    items = load_problemsets()
    assigned: set[str] = set()
    for ps in items:
        for pid in ps.get("problem_ids", []):
            assigned.add(pid)
    problems = []
    for p_dir in sorted(DATA_DIR.iterdir(), key=lambda p: natural_key(p.name)):
        if p_dir.is_dir() and not p_dir.name.startswith(("_", ".")) and p_dir.name not in assigned:
            problems.append(build_problem_summary(p_dir))
    return problems


@app.post("/api/management/unlock")
async def unlock_management(payload: ManagementUnlock):
    if not verify_management_password(payload.password):
        raise HTTPException(status_code=403, detail="Mật khẩu quản lý không đúng.")
    return {"ok": True, "token": issue_management_token()}


@app.get("/api/management/status")
async def management_status(request: Request, x_management_token: Optional[str] = Header(default=None)):
    _cleanup_management_tokens()
    token = (x_management_token or "").strip()
    user = get_optional_user(request)
    is_admin = bool(user and _normalize_role(user) == "admin")
    return {"unlocked": is_admin or bool(token and token in MANAGEMENT_TOKENS), "admin": is_admin}


@app.post("/api/problemsets")
async def create_problemset(payload: ProblemsetCreate, _: dict = Depends(require_admin_or_management)):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Title không được để trống.")
    status = payload.status.strip() if payload.status else "not_yet"
    if status not in ALLOWED_PROBLEMSET_STATUSES:
        raise HTTPException(status_code=400, detail="Status không hợp lệ.")

    items = load_problemsets()
    existing_ids = {ps["id"] for ps in items}
    ps_id = slugify_problemset_id(payload.id or title, existing_ids)

    password_hash = ""
    password_salt = ""
    if payload.password and payload.password.strip():
        password_hash, password_salt = hash_password(payload.password)

    entry = {
        "id": ps_id,
        "title": title,
        "date_time": (payload.date_time or "").strip(),
        "end_time": (payload.end_time or "").strip(),
        "tags": normalize_tags(payload.tags),
        "status": status,
        "password_hash": password_hash,
        "password_salt": password_salt,
        "problem_ids": normalize_problem_ids(payload.problem_ids),
        "status_updated_at": int(time.time() * 1000),
        "created_at": int(time.time() * 1000),
    }
    items.insert(0, entry)
    save_problemsets(items)
    valid = existing_problem_ids()
    return serialize_problemset(entry, valid, include_problem_ids=True)


@app.get("/api/problemsets/{ps_id}")
async def get_problemset(ps_id: str, request: Request, x_access_token: Optional[str] = Header(default=None)):
    items = load_problemsets()
    ps = next((item for item in items if item["id"] == ps_id), None)
    if not ps:
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")

    valid = existing_problem_ids()
    unlocked = is_problemset_unlocked(ps, x_access_token)
    data = serialize_problemset(ps, valid, include_problem_ids=unlocked)
    data["locked"] = not unlocked
    data["unlocked_after_end"] = bool(
        unlocked
        and ps.get("password_hash")
        and derive_problemset_status(ps) == "end_time"
    )
    if unlocked:
        viewer = get_optional_user(request)
        solved_ids = (
            _distinct_ac_problem_ids_for_scope(
                int(viewer["id"]),
                str(viewer.get("email") or ""),
                ps_id,
            )
            if viewer
            else set()
        )
        ps_problems = []
        for pid in ps.get("problem_ids", []):
            p_dir = DATA_DIR / pid
            if p_dir.is_dir() and not pid.startswith(("_", ".")):
                summary = build_problem_summary(p_dir)
                summary["is_solved"] = pid in solved_ids
                ps_problems.append(summary)
        data["problems"] = ps_problems
    else:
        data["problems"] = []
    return data


@app.post("/api/problemsets/{ps_id}/unlock")
async def unlock_problemset(ps_id: str, payload: ProblemsetUnlock):
    items = load_problemsets()
    ps = next((item for item in items if item["id"] == ps_id), None)
    if not ps:
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")

    if not ps.get("password_hash"):
        valid = existing_problem_ids()
        data = serialize_problemset(ps, valid, include_problem_ids=True)
        return {"ok": True, "token": "", "problemset": data, "reunlocked": False}

    if not verify_password(payload.password, ps.get("password_hash", ""), ps.get("password_salt", "")):
        raise HTTPException(status_code=403, detail="Mật khẩu không đúng.")

    token = secrets.token_urlsafe(24)
    UNLOCK_TOKENS.setdefault(ps_id, {})[token] = int(time.time() * 1000)
    valid = existing_problem_ids()
    data = serialize_problemset(ps, valid, include_problem_ids=True)
    return {
        "ok": True,
        "token": token,
        "problemset": data,
        "reunlocked": data["status"] == "end_time",
    }


@app.put("/api/problemsets/{ps_id}")
async def update_problemset(ps_id: str, payload: ProblemsetUpdate, _: dict = Depends(require_admin_or_management)):
    items = load_problemsets()
    idx = next((i for i, item in enumerate(items) if item["id"] == ps_id), None)
    if idx is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")

    ps = items[idx]
    if payload.title is not None:
        title = payload.title.strip()
        if not title:
            raise HTTPException(status_code=400, detail="Title không được để trống.")
        ps["title"] = title
    if payload.date_time is not None:
        ps["date_time"] = payload.date_time.strip()
    if payload.end_time is not None:
        ps["end_time"] = payload.end_time.strip()
    if payload.tags is not None:
        ps["tags"] = normalize_tags(payload.tags)
    if payload.status is not None:
        status = payload.status.strip()
        if status not in ALLOWED_PROBLEMSET_STATUSES:
            raise HTTPException(status_code=400, detail="Status không hợp lệ.")
        if ps.get("status") != status:
            ps["status_updated_at"] = int(time.time() * 1000)
        ps["status"] = status
    if payload.problem_ids is not None:
        ps["problem_ids"] = normalize_problem_ids(payload.problem_ids)

    if payload.clear_password:
        ps["password_hash"] = ""
        ps["password_salt"] = ""
        UNLOCK_TOKENS.pop(ps_id, None)
    elif payload.password is not None and payload.password.strip():
        pw_hash, pw_salt = hash_password(payload.password)
        ps["password_hash"] = pw_hash
        ps["password_salt"] = pw_salt
        UNLOCK_TOKENS.pop(ps_id, None)

    items[idx] = ps
    save_problemsets(items)
    valid = existing_problem_ids()
    return serialize_problemset(ps, valid, include_problem_ids=True)


@app.delete("/api/problemsets/{ps_id}")
async def delete_problemset(ps_id: str, _: dict = Depends(require_admin_or_management)):
    items = load_problemsets()
    remaining = [item for item in items if item["id"] != ps_id]
    if len(remaining) == len(items):
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")
    save_problemsets(remaining)
    UNLOCK_TOKENS.pop(ps_id, None)
    return {"ok": True, "id": ps_id}


@app.get("/api/problems")
async def list_problems():
    problems = []
    for p_dir in sorted(DATA_DIR.iterdir(), key=lambda p: natural_key(p.name)):
        if p_dir.is_dir() and not p_dir.name.startswith(("_", ".")):
            problems.append(build_problem_summary(p_dir))
    return problems


@app.post("/api/problems")
async def create_problem(
    _: dict = Depends(require_admin_or_management),
    problem_id: str = Form(...),
    title: str = Form(...),
    statement: str = Form(""),
    problemset_id: str = Form(""),
    zip_file: UploadFile = File(...),
    images: List[UploadFile] = File(default=[]),
    pdf_files: List[UploadFile] = File(default=[]),
):
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", problem_id.strip())
    if not safe_id:
        raise HTTPException(status_code=400, detail="Problem ID không hợp lệ.")

    p_dir = DATA_DIR / safe_id
    tests_dir = p_dir / "tests"
    if p_dir.exists():
        shutil.rmtree(p_dir)
    tests_dir.mkdir(parents=True)

    (p_dir / "meta.txt").write_text(title.strip(), encoding="utf-8")
    (p_dir / "statement.txt").write_text(statement.strip(), encoding="utf-8")

    # Lưu ảnh/PDF đính kèm (tùy chọn)
    saved_images = []
    saved_pdfs = []
    assets_dir = p_dir / "assets"
    assets_dir.mkdir(exist_ok=True)
    for idx, img in enumerate(images, start=1):
        if not img or not img.filename:
            continue
        suffix = Path(img.filename).suffix.lower()
        content_type = (img.content_type or "").lower()
        if suffix not in ALLOWED_IMAGE_EXTS and content_type not in ALLOWED_IMAGE_TYPES:
            shutil.rmtree(p_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"File ảnh không hợp lệ: {img.filename}")
        data = await img.read()
        if len(data) > 10 * 1024 * 1024:
            shutil.rmtree(p_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"Ảnh quá lớn (tối đa 10MB): {img.filename}")
        name = safe_filename(img.filename, fallback="image", allowed_exts=ALLOWED_IMAGE_EXTS)
        if not Path(name).suffix:
            ext_map = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp", "image/svg+xml": ".svg"}
            name = name + ext_map.get(content_type, ".png")
        target = assets_dir / name
        if target.exists():
            target = assets_dir / f"{Path(name).stem}_{idx}{Path(name).suffix}"
        target.write_bytes(data)
        saved_images.append(target.name)

    for idx, pdf in enumerate(pdf_files, start=1):
        if not pdf or not pdf.filename:
            continue
        suffix = Path(pdf.filename).suffix.lower()
        content_type = (pdf.content_type or "").lower()
        if suffix not in ALLOWED_PDF_EXTS and content_type not in ALLOWED_PDF_TYPES:
            shutil.rmtree(p_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"File PDF không hợp lệ: {pdf.filename}")
        data = await pdf.read()
        if len(data) > 20 * 1024 * 1024:
            shutil.rmtree(p_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"PDF quá lớn (tối đa 20MB): {pdf.filename}")
        name = safe_filename(pdf.filename, fallback="document", allowed_exts=ALLOWED_PDF_EXTS)
        if not Path(name).suffix:
            name = name + ".pdf"
        target = assets_dir / name
        if target.exists():
            target = assets_dir / f"{Path(name).stem}_{idx}{Path(name).suffix}"
        target.write_bytes(data)
        saved_pdfs.append(target.name)

    zip_path = p_dir / "tests.zip"
    with zip_path.open("wb") as f:
        f.write(await zip_file.read())

    # Giải nén và gom các file .in / .out về tests_dir
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                filename = Path(member.filename).name
                if filename.startswith(".") or "__MACOSX" in member.filename:
                    continue
                if filename.endswith(".in") or filename.endswith(".out"):
                    target = tests_dir / filename
                    with zf.open(member) as src, target.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
    except zipfile.BadZipFile:
        shutil.rmtree(p_dir)
        raise HTTPException(status_code=400, detail="Tệp tải lên không phải định dạng ZIP hợp lệ.")
    finally:
        if zip_path.exists():
            zip_path.unlink()

    in_stems = {f.stem for f in tests_dir.glob("*.in")}
    out_stems = {f.stem for f in tests_dir.glob("*.out")}
    valid_pairs = sorted(in_stems & out_stems, key=natural_key)

    if not valid_pairs:
        shutil.rmtree(p_dir)
        raise HTTPException(
            status_code=400,
            detail="Không tìm thấy cặp tệp .in và .out trùng tên nào trong file ZIP.",
        )

    ps_id = problemset_id.strip()
    if ps_id:
        items = load_problemsets()
        for ps in items:
            if ps["id"] == ps_id:
                if safe_id not in ps.get("problem_ids", []):
                    ps.setdefault("problem_ids", []).append(safe_id)
                save_problemsets(items)
                break

    return {
        "id": safe_id,
        "title": title.strip(),
        "test_count": len(valid_pairs),
        "image_count": len(saved_images),
        "pdf_count": len(saved_pdfs),
        "images": [
            {"name": name, "url": f"/api/problems/{safe_id}/assets/{name}"}
            for name in saved_images
        ],
        "pdfs": [
            {"name": name, "url": f"/api/problems/{safe_id}/assets/{name}"}
            for name in saved_pdfs
        ],
    }


@app.post("/api/problems/bulk-import")
async def bulk_import_problems(
    _: dict = Depends(require_admin_or_management),
    bundle_zip: UploadFile = File(...),
    problemset_id: str = Form(""),
    create_problemset_title: str = Form(""),
    overwrite: bool = Form(True),
    preserve_submissions: bool = Form(True),
):
    if not bundle_zip or not bundle_zip.filename:
        raise HTTPException(status_code=400, detail="Vui lòng chọn file ZIP.")
    if Path(bundle_zip.filename).suffix.lower() != ".zip":
        raise HTTPException(status_code=400, detail="File tải lên phải có định dạng .zip.")

    max_upload_bytes = BULK_MAX_UPLOAD_MB * 1024 * 1024
    raw_bytes = await bundle_zip.read()
    if len(raw_bytes) > max_upload_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"File ZIP quá lớn (tối đa {BULK_MAX_UPLOAD_MB}MB).",
        )

    imported: list[dict] = []
    skipped: list[dict] = []
    failed: list[dict] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)
        bundle_path = tmp_root / "bundle.zip"
        bundle_path.write_bytes(raw_bytes)
        extract_root = tmp_root / "extracted"

        try:
            with zipfile.ZipFile(bundle_path, "r") as zf:
                safe_extract_zip(zf, extract_root, flatten=False)
        except zipfile.BadZipFile:
            raise HTTPException(status_code=400, detail="File tải lên không phải ZIP hợp lệ.")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        problem_dirs = discover_problem_dirs(extract_root)
        if not problem_dirs:
            raise HTTPException(
                status_code=400,
                detail="Không tìm thấy thư mục bài tập nào trong file ZIP.",
            )

        for folder in problem_dirs:
            folder_name = folder.name
            safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", folder_name.strip()).lstrip("_")
            if not safe_id:
                skipped.append({"folder": folder_name, "reason": "Invalid problem ID"})
                continue

            p_dir = DATA_DIR / safe_id
            existed = p_dir.exists()
            if existed and not overwrite:
                skipped.append({"folder": folder_name, "reason": "Problem already exists"})
                continue

            try:
                staging_tests = tmp_root / f"stage_{safe_id}_tests"
                staging_assets = tmp_root / f"stage_{safe_id}_assets"
                staging_tests.mkdir(parents=True, exist_ok=True)
                staging_assets.mkdir(parents=True, exist_ok=True)

                # Collect files inside problem folder (including assets/ and tests/ subfolders)
                all_files = sorted(
                    [
                        f
                        for f in folder.rglob("*")
                        if f.is_file() and not _is_hidden_or_macosx(f.relative_to(folder).parts)
                    ],
                    key=lambda p: natural_key(str(p.relative_to(folder))),
                )

                pdf_sources: list[Path] = []
                image_sources: list[Path] = []
                nested_zips: list[Path] = []
                loose_tests: list[Path] = []

                for f in all_files:
                    suffix = f.suffix.lower()
                    if suffix == ".zip":
                        nested_zips.append(f)
                    elif suffix in {".in", ".out"}:
                        loose_tests.append(f)
                    elif suffix in ALLOWED_PDF_EXTS:
                        pdf_sources.append(f)
                    elif suffix in ALLOWED_IMAGE_EXTS:
                        image_sources.append(f)

                # Extract nested test zips safely
                for nz in nested_zips:
                    with zipfile.ZipFile(nz, "r") as nzf:
                        safe_extract_zip(
                            nzf,
                            staging_tests,
                            allowed_exts={".in", ".out"},
                            flatten=True,
                        )

                # Copy loose .in / .out files
                for tf in loose_tests:
                    shutil.copy2(tf, staging_tests / tf.name)

                in_stems = {f.stem for f in staging_tests.glob("*.in")}
                out_stems = {f.stem for f in staging_tests.glob("*.out")}
                valid_pairs = sorted(in_stems & out_stems, key=natural_key)
                if not valid_pairs:
                    skipped.append({
                        "folder": folder_name,
                        "reason": "No valid .in/.out pair found",
                    })
                    continue

                # Copy validated PDFs and images to staging_assets
                saved_pdfs: list[str] = []
                saved_images: list[str] = []
                used_asset_names: set[str] = set()

                for idx, img in enumerate(image_sources, start=1):
                    if img.stat().st_size > 10 * 1024 * 1024:
                        raise ValueError(f"Image too large (>10MB): {img.name}")
                    name = safe_filename(img.name, fallback="image", allowed_exts=ALLOWED_IMAGE_EXTS)
                    candidate = name
                    n = idx
                    while candidate in used_asset_names:
                        candidate = f"{Path(name).stem}_{n}{Path(name).suffix}"
                        n += 1
                    used_asset_names.add(candidate)
                    shutil.copy2(img, staging_assets / candidate)
                    saved_images.append(candidate)

                for idx, pdf in enumerate(pdf_sources, start=1):
                    if pdf.stat().st_size > 20 * 1024 * 1024:
                        raise ValueError(f"PDF too large (>20MB): {pdf.name}")
                    name = safe_filename(pdf.name, fallback="document", allowed_exts=ALLOWED_PDF_EXTS)
                    candidate = name
                    n = idx
                    while candidate in used_asset_names:
                        candidate = f"{Path(name).stem}_{n}{Path(name).suffix}"
                        n += 1
                    used_asset_names.add(candidate)
                    shutil.copy2(pdf, staging_assets / candidate)
                    saved_pdfs.append(candidate)

                title = derive_problem_title(folder, pdf_sources)
                stmt_file = folder / "statement.txt"
                statement = (
                    stmt_file.read_text(encoding="utf-8", errors="replace").strip()
                    if stmt_file.is_file()
                    else ""
                )

                # Write into DATA_DIR/<safe_id> while preserving submissions/ if requested
                p_dir.mkdir(parents=True, exist_ok=True)
                if existed and not preserve_submissions:
                    subs_dir = p_dir / "submissions"
                    if subs_dir.exists():
                        shutil.rmtree(subs_dir)

                target_tests = p_dir / "tests"
                if target_tests.exists():
                    shutil.rmtree(target_tests)
                shutil.copytree(staging_tests, target_tests)

                target_assets = p_dir / "assets"
                if target_assets.exists():
                    shutil.rmtree(target_assets)
                target_assets.mkdir(parents=True, exist_ok=True)
                for asset_file in staging_assets.iterdir():
                    if asset_file.is_file():
                        shutil.copy2(asset_file, target_assets / asset_file.name)

                (p_dir / "meta.txt").write_text(title, encoding="utf-8")
                (p_dir / "statement.txt").write_text(statement, encoding="utf-8")

                imported.append({
                    "id": safe_id,
                    "title": title,
                    "test_count": len(valid_pairs),
                    "image_count": len(saved_images),
                    "pdf_count": len(saved_pdfs),
                    "overwritten": existed,
                })
            except zipfile.BadZipFile:
                failed.append({"folder": folder_name, "reason": "Corrupt nested zip file"})
            except Exception as exc:
                failed.append({"folder": folder_name, "reason": str(exc)})

    assigned_ps_id: Optional[str] = None
    assigned_ps_title: Optional[str] = None
    imported_ids = [item["id"] for item in imported]

    if imported_ids:
        new_ps_title = create_problemset_title.strip()
        target_ps_id = problemset_id.strip()
        items = load_problemsets()
        if new_ps_title:
            existing_ids = {ps["id"] for ps in items}
            ps_id = slugify_problemset_id(new_ps_title, existing_ids)
            entry = {
                "id": ps_id,
                "title": new_ps_title,
                "date_time": "",
                "end_time": "",
                "tags": [],
                "status": "not_yet",
                "password_hash": "",
                "password_salt": "",
                "problem_ids": imported_ids,
                "status_updated_at": int(time.time() * 1000),
                "created_at": int(time.time() * 1000),
            }
            items.insert(0, entry)
            save_problemsets(items)
            assigned_ps_id = ps_id
            assigned_ps_title = new_ps_title
        elif target_ps_id:
            for ps in items:
                if ps["id"] == target_ps_id:
                    current_ids = ps.setdefault("problem_ids", [])
                    for pid in imported_ids:
                        if pid not in current_ids:
                            current_ids.append(pid)
                    save_problemsets(items)
                    assigned_ps_id = ps["id"]
                    assigned_ps_title = ps.get("title", ps["id"])
                    break

    return {
        "imported": imported,
        "skipped": skipped,
        "failed": failed,
        "problemset_id": assigned_ps_id,
        "problemset_title": assigned_ps_title,
    }


@app.get("/api/problems/{problem_id}")
async def get_problem(problem_id: str):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")

    title = (p_dir / "meta.txt").read_text(encoding="utf-8")
    statement = (p_dir / "statement.txt").read_text(encoding="utf-8")
    tests_dir = p_dir / "tests"
    stems = sorted(
        {f.stem for f in tests_dir.glob("*.in")} & {f.stem for f in tests_dir.glob("*.out")},
        key=natural_key,
    )

    sample = None
    if stems:
        first = stems[0]
        sample = {
            "name": first,
            "input": (tests_dir / f"{first}.in").read_text(encoding="utf-8", errors="replace")[:2000],
            "output": (tests_dir / f"{first}.out").read_text(encoding="utf-8", errors="replace")[:2000],
        }

    return {
        "id": problem_id,
        "title": title,
        "statement": statement,
        "test_count": len(stems),
        "sample": sample,
        "images": list_problem_images(problem_id, p_dir),
        "pdfs": list_problem_pdfs(problem_id, p_dir),
    }


@app.post("/api/problems/{problem_id}/tests")
async def upload_problem_tests(
    problem_id: str,
    _: dict = Depends(require_admin_or_management),
    zip_file: Optional[UploadFile] = File(None),
    test_files: List[UploadFile] = File(default=[]),
    replace: bool = Form(False),
):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")

    tests_dir = p_dir / "tests"
    tests_dir.mkdir(exist_ok=True)
    if replace:
        for f in list(tests_dir.glob("*.in")) + list(tests_dir.glob("*.out")):
            f.unlink()

    if zip_file and zip_file.filename:
        if Path(zip_file.filename).suffix.lower() != ".zip":
            raise HTTPException(status_code=400, detail="File test phải là .zip.")
        zip_path = p_dir / "tests_upload.zip"
        zip_path.write_bytes(await zip_file.read())
        try:
            with zipfile.ZipFile(zip_path, "r") as zf:
                for member in zf.infolist():
                    if member.is_dir():
                        continue
                    filename = Path(member.filename).name
                    if filename.startswith(".") or "__MACOSX" in member.filename:
                        continue
                    if filename.endswith(".in") or filename.endswith(".out"):
                        with zf.open(member) as src, (tests_dir / filename).open("wb") as dst:
                            shutil.copyfileobj(src, dst)
        except zipfile.BadZipFile:
            raise HTTPException(status_code=400, detail="ZIP test không hợp lệ.")
        finally:
            if zip_path.exists():
                zip_path.unlink()

    for f in test_files:
        if not f or not f.filename:
            continue
        name = Path(f.filename).name
        if not (name.endswith(".in") or name.endswith(".out")):
            raise HTTPException(status_code=400, detail=f"File test không hợp lệ: {name}")
        (tests_dir / name).write_bytes(await f.read())

    stems = sorted(
        {f.stem for f in tests_dir.glob("*.in")} & {f.stem for f in tests_dir.glob("*.out")},
        key=natural_key,
    )
    if not stems:
        raise HTTPException(
            status_code=400,
            detail="Không tìm thấy cặp tệp .in và .out trùng tên nào.",
        )

    return {
        "problem_id": problem_id,
        "test_count": len(stems),
        "tests": stems,
    }


@app.put("/api/problems/{problem_id}")
async def update_problem(
    problem_id: str,
    _: dict = Depends(require_admin_or_management),
    title: str = Form(...),
    statement: str = Form(""),
):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")
    (p_dir / "meta.txt").write_text(title.strip(), encoding="utf-8")
    (p_dir / "statement.txt").write_text(statement.strip(), encoding="utf-8")
    return {
        "id": problem_id,
        "title": title.strip(),
        "statement": statement.strip(),
    }


@app.get("/api/problems/{problem_id}/assets/{filename}")
async def get_problem_asset(problem_id: str, filename: str):
    p_dir = DATA_DIR / problem_id
    assets_dir = (p_dir / "assets").resolve()
    if not p_dir.exists() or not assets_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy tài nguyên.")
    safe_name = Path(filename).name
    target = (assets_dir / safe_name).resolve()
    if assets_dir not in target.parents and target != assets_dir:
        raise HTTPException(status_code=404, detail="Không tìm thấy tài nguyên.")
    if not target.is_file() or target.suffix.lower() not in ALLOWED_ASSET_EXTS:
        raise HTTPException(status_code=404, detail="Không tìm thấy tài nguyên.")
    return FileResponse(target)


@app.post("/api/problems/{problem_id}/images")
async def upload_problem_images(problem_id: str, _: dict = Depends(require_admin_or_management), images: List[UploadFile] = File(...)):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")
    assets_dir = p_dir / "assets"
    assets_dir.mkdir(exist_ok=True)

    saved = []
    existing = {f.name for f in assets_dir.iterdir() if f.is_file()}
    for idx, img in enumerate(images, start=1):
        if not img or not img.filename:
            continue
        suffix = Path(img.filename).suffix.lower()
        content_type = (img.content_type or "").lower()
        if suffix not in ALLOWED_IMAGE_EXTS and content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail=f"File ảnh không hợp lệ: {img.filename}")
        data = await img.read()
        if len(data) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"Ảnh quá lớn (tối đa 10MB): {img.filename}")
        name = safe_filename(img.filename, fallback="image", allowed_exts=ALLOWED_IMAGE_EXTS)
        if not Path(name).suffix:
            ext_map = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp", "image/svg+xml": ".svg"}
            name = name + ext_map.get(content_type, ".png")
        target = assets_dir / name
        n = idx
        while target.name in existing or target.exists():
            target = assets_dir / f"{Path(name).stem}_{n}{Path(name).suffix}"
            n += 1
        target.write_bytes(data)
        existing.add(target.name)
        saved.append({"name": target.name, "url": f"/api/problems/{problem_id}/assets/{target.name}"})

    return {"problem_id": problem_id, "uploaded": saved, "images": list_problem_images(problem_id, p_dir)}


@app.post("/api/problems/{problem_id}/pdfs")
async def upload_problem_pdfs(problem_id: str, _: dict = Depends(require_admin_or_management), pdf_files: List[UploadFile] = File(...)):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")
    assets_dir = p_dir / "assets"
    assets_dir.mkdir(exist_ok=True)

    saved = []
    existing = {f.name for f in assets_dir.iterdir() if f.is_file()}
    for idx, pdf in enumerate(pdf_files, start=1):
        if not pdf or not pdf.filename:
            continue
        suffix = Path(pdf.filename).suffix.lower()
        content_type = (pdf.content_type or "").lower()
        if suffix not in ALLOWED_PDF_EXTS and content_type not in ALLOWED_PDF_TYPES:
            raise HTTPException(status_code=400, detail=f"File PDF không hợp lệ: {pdf.filename}")
        data = await pdf.read()
        if len(data) > 20 * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"PDF quá lớn (tối đa 20MB): {pdf.filename}")
        name = safe_filename(pdf.filename, fallback="document", allowed_exts=ALLOWED_PDF_EXTS)
        if not Path(name).suffix:
            name = name + ".pdf"
        target = assets_dir / name
        n = idx
        while target.name in existing or target.exists():
            target = assets_dir / f"{Path(name).stem}_{n}{Path(name).suffix}"
            n += 1
        target.write_bytes(data)
        existing.add(target.name)
        saved.append({"name": target.name, "url": f"/api/problems/{problem_id}/assets/{target.name}"})

    return {"problem_id": problem_id, "uploaded": saved, "pdfs": list_problem_pdfs(problem_id, p_dir)}


def _run_submission(sub: Submission) -> dict:
    """Chạy biên dịch/chấm bài trong worker thread (được gọi qua to_thread)."""
    p_dir = DATA_DIR / sub.problem_id
    tests_dir = p_dir / "tests"
    if not tests_dir.exists():
        raise HTTPException(status_code=404, detail="Bài tập không tồn tại.")

    stems = sorted(
        {f.stem for f in tests_dir.glob("*.in")} & {f.stem for f in tests_dir.glob("*.out")},
        key=natural_key,
    )

    if JUDGE_MODE == "docker":
        result = judge_in_docker(sub, tests_dir, stems)
        saved = save_submission(sub.problem_id, sub, result)
        result["submission_id"] = saved["id"]
        return result

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        exe_path = tmp / "main"

        # 1. Biên dịch (nếu là C/C++)
        if sub.language == "cpp":
            src_path = tmp / "main.cpp"
            src_path.write_text(sub.code, encoding="utf-8")
            compile_cmd = [*CPP_COMPILER_CMD, "-O2", "-std=c++17", "-Wall", str(src_path), "-o", str(exe_path)]
            run_cmd = [str(exe_path)]
        elif sub.language == "c":
            src_path = tmp / "main.c"
            src_path.write_text(sub.code, encoding="utf-8")
            compile_cmd = [*C_COMPILER_CMD, "-O2", "-std=c17", "-Wall", str(src_path), "-o", str(exe_path)]
            run_cmd = [str(exe_path)]
        elif sub.language == "python":
            src_path = tmp / "main.py"
            src_path.write_text(sub.code, encoding="utf-8")
            compile_cmd = None
            run_cmd = ["python3", str(src_path)]
        else:
            raise HTTPException(status_code=400, detail="Ngôn ngữ không được hỗ trợ.")

        if compile_cmd:
            comp = subprocess.run(
                compile_cmd,
                capture_output=True,
                text=True,
                timeout=10,
            )
            if comp.returncode != 0:
                result = {
                    "overall": "CE",
                    "compile_error": comp.stderr,
                    "results": [],
                }
                saved = save_submission(sub.problem_id, sub, result)
                result["submission_id"] = saved["id"]
                return result

        # 2. Chạy từng test case
        results: List[dict] = []
        overall = "AC"

        for stem in stems:
            in_data = (tests_dir / f"{stem}.in").read_text(encoding="utf-8", errors="replace")
            expected = (tests_dir / f"{stem}.out").read_text(encoding="utf-8", errors="replace")

            start = time.perf_counter()
            try:
                proc = subprocess.run(
                    run_cmd,
                    input=in_data,
                    capture_output=True,
                    text=True,
                    timeout=sub.time_limit,
                )
                elapsed_ms = round((time.perf_counter() - start) * 1000, 1)

                if proc.returncode != 0:
                    verdict = "RE"
                    detail = proc.stderr[:500] or f"Exit code: {proc.returncode}"
                else:
                    actual_norm = normalize_output(proc.stdout)
                    expected_norm = normalize_output(expected)
                    if actual_norm == expected_norm:
                        verdict = "AC"
                        detail = ""
                    else:
                        verdict = "WA"
                        detail = (
                            f"Expected:\n{expected_norm[:300]}\n\n"
                            f"Got:\n{actual_norm[:300]}"
                        )
            except subprocess.TimeoutExpired:
                elapsed_ms = round(sub.time_limit * 1000, 1)
                verdict = "TLE"
                detail = f"Vượt quá {sub.time_limit}s"

            if verdict != "AC" and overall == "AC":
                overall = verdict

            results.append({
                "test": stem,
                "verdict": verdict,
                "time_ms": elapsed_ms,
                "detail": detail,
            })

        result = {
            "overall": overall,
            "compile_error": None,
            "results": results,
        }
        saved = save_submission(sub.problem_id, sub, result)
        result["submission_id"] = saved["id"]
        return result


@app.post("/api/submit")
async def submit_code(sub: Submission, user: dict = Depends(get_current_user)):
    # Queue có giới hạn: chỉ cho JUDGE_MAX_CONCURRENT submission chạy cùng lúc.
    # Các request dư sẽ xếp hàng (await semaphore) thay vì chạy đồng loạt và làm treo máy.
    sem = _get_judge_semaphore()
    try:
        await asyncio.wait_for(sem.acquire(), timeout=300)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail="Hệ thống chấm đang bận, vui lòng thử lại sau.")
    try:
        sub.user_id = user["id"]
        sub.user_email = user.get("email", "")
        return await asyncio.to_thread(_run_submission, sub)
    finally:
        sem.release()


@app.get("/api/problems/{problem_id}/submissions")
async def list_submissions(problem_id: str, problemset_id: str = "", user: dict = Depends(get_current_user)):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")
    # admin / ta có quyền xem mọi submission (kể cả legacy); user thường chỉ xem của mình.
    privileged = _normalize_role(user) in {"ta", "admin"}
    uid = None if privileged else int(user["id"])
    uemail = "" if privileged else str(user.get("email") or "")
    current = load_submissions(problem_id, problemset_id, user_id=uid, user_email=uemail)
    all_subs = load_all_submissions(problem_id, user_id=uid, user_email=uemail)
    review = review_lock_state(problem_id, all_subs)
    # Chế độ unassigned: không có "problemset hiện tại" để khoá -> hiện hết như cũ.
    if not problemset_id:
        return {
            "problem_id": problem_id,
            "problemset_id": "",
            "submissions": current,
            "current_unlocked": True,
            "hidden_current_count": 0,
            **review,
        }

    # Problemset cũ: hiện bình thường. Problemset hiện tại: ẩn cho tới khi có 1 AC.
    unlocked = current_scope_has_ac(problem_id, problemset_id, user_id=uid, user_email=uemail)
    old = [s for s in all_subs if (s.get("problemset_id") or "") != problemset_id]
    visible = old + (current if unlocked else [])
    visible.sort(key=lambda s: s.get("created_at") or 0, reverse=True)
    return {
        "problem_id": problem_id,
        "problemset_id": problemset_id,
        "submissions": visible,
        "current_unlocked": unlocked,
        "hidden_current_count": 0 if unlocked else len(current),
        **review,
    }


@app.get("/api/problems/{problem_id}/submissions/{submission_id}")
async def get_submission(problem_id: str, submission_id: str, problemset_id: str = "", user: dict = Depends(get_current_user)):
    p_dir = DATA_DIR / problem_id
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy bài tập.")
    privileged = _normalize_role(user) in {"ta", "admin"}
    uid = None if privileged else int(user["id"])
    uemail = "" if privileged else str(user.get("email") or "")
    filename = f"{Path(submission_id).name}.json"
    sub_file = None
    found_scope = ""

    # Ưu tiên scope hiện tại (nếu có problemset), rồi đến file phẳng cũ (unassigned).
    candidates = [submissions_scope_dir(problem_id, problemset_id) / filename]
    if not problemset_id:
        candidates.append(p_dir / "submissions" / filename)
    sub_file = next((f for f in candidates if f.is_file()), None)
    if sub_file is not None:
        found_scope = problemset_id
    else:
        # Các problemset cũ vẫn đọc được bình thường.
        for ps_id, directory in all_submission_dirs(problem_id):
            candidate = directory / filename
            if candidate.is_file():
                sub_file = candidate
                found_scope = ps_id
                break

    if sub_file is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy submission.")
    data = json.loads(sub_file.read_text(encoding="utf-8"))
    # Ownership check: admin/ta xem được tất cả; user thường chỉ xem của mình (legacy ẩn).
    if not privileged and not _submission_belongs_to_user(data, user_id=uid, user_email=uemail):
        raise HTTPException(status_code=403, detail="Bạn không có quyền xem submission này.")
    # Submission của problemset hiện tại chỉ mở sau khi có ít nhất 1 AC ở scope này (miễn trừ admin/ta).
    if not privileged and problemset_id and found_scope == problemset_id and not current_scope_has_ac(problem_id, problemset_id, user_id=uid, user_email=uemail):
        raise HTTPException(status_code=404, detail="Submission sẽ hiện sau khi bạn nộp AC 1 lần ở problemset này.")
    return data


# ------------------------- Staff submissions, rankings & exports -------------------------
_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _safe_export_segment(raw: str, fallback: str = "x") -> str:
    """Allow only safe filename/path characters; block path traversal."""
    cleaned = re.sub(r"[^A-Za-z0-9_.-]", "_", str(raw or "")).strip("._-")
    return cleaned[:80] or fallback


def _safe_zip_entry(problem_id: str, filename: str) -> str:
    folder = _safe_export_segment(problem_id, "problem")
    name = _safe_export_segment(filename, "submission.txt")
    if not name.lower().endswith(".txt"):
        name += ".txt"
    entry = posixpath.normpath(posixpath.join(folder, name))
    parts = entry.split("/")
    if entry.startswith("/") or ".." in parts or len(parts) != 2:
        return "problem/submission.txt"
    return entry


def _ms_to_iso(ms: int) -> str:
    if ms <= 0:
        return ""
    try:
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="seconds")
    except (OverflowError, OSError, ValueError):
        return ""


def _user_lookup() -> tuple[dict[int, dict], dict[str, dict]]:
    by_id: dict[int, dict] = {}
    by_email: dict[str, dict] = {}
    for u in list_users():
        by_id[int(u["id"])] = u
        email = str(u.get("email") or "").strip().lower()
        if email:
            by_email[email] = u
    return by_id, by_email


def _resolve_submission_user(data: dict, by_id: dict[int, dict], by_email: dict[str, dict]) -> dict:
    uid = data.get("user_id")
    if uid is not None:
        try:
            found = by_id.get(int(uid))
            if found:
                return found
        except (TypeError, ValueError):
            pass
    email = str(data.get("user_email") or "").strip().lower()
    if email and email in by_email:
        return by_email[email]
    return {
        "id": uid if isinstance(uid, int) else 0,
        "email": email,
        "name": email or "",
    }


def _load_staff_submission_records() -> list[dict]:
    """All submissions on disk, enriched with user identity (staff-only use)."""
    by_id, by_email = _user_lookup()
    records: list[dict] = []
    for pid in sorted(existing_problem_ids()):
        subs_root = DATA_DIR / pid / "submissions"
        if not subs_root.exists():
            continue
        files: list[Path] = []
        for child in subs_root.iterdir():
            if child.is_dir():
                files.extend(child.glob("*.json"))
            elif child.suffix == ".json" and not child.name.startswith("."):
                files.append(child)
        for f in files:
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(data, dict):
                continue
            stored_ps = data.get("problemset_id")
            if stored_ps:
                ps_id = str(stored_ps)
            else:
                ps_id = "" if f.parent == subs_root or f.parent.name == "unassigned" else f.parent.name
            u = _resolve_submission_user(data, by_id, by_email)
            try:
                created_ms = int(data.get("created_at") or 0)
            except (TypeError, ValueError):
                created_ms = 0
            iso = _ms_to_iso(created_ms)
            username = _username_for_user(u)
            records.append({
                "id": str(data.get("id") or f.stem),
                "problem_id": pid,
                "problemset_id": ps_id,
                "language": str(data.get("language") or ""),
                "overall": str(data.get("overall") or ""),
                "created_at": created_ms,
                "created_at_iso": iso,
                "month": iso[:7],
                "code": str(data.get("code") or ""),
                "user_id": int(u.get("id") or 0),
                "user_email": str(u.get("email") or data.get("user_email") or ""),
                "username": username,
                "display_name": str(u.get("name") or username),
            })
    records.sort(key=lambda r: r["created_at"], reverse=True)
    return records


def _filter_staff_records(
    records: list[dict],
    *,
    username: str = "",
    user_id: Optional[int] = None,
    problem_id: str = "",
    problem_set_id: str = "",
    verdict: str = "",
    language: str = "",
    month: str = "",
) -> list[dict]:
    if month:
        if not _MONTH_RE.match(month.strip()):
            raise HTTPException(status_code=400, detail="Tháng không hợp lệ (định dạng YYYY-MM).")
        month = month.strip()
    needle = str(username or "").strip().lower()
    pid = str(problem_id or "").strip()
    ps_id = str(problem_set_id or "").strip()
    v = str(verdict or "").strip().upper()
    lang = str(language or "").strip().lower()
    out = []
    for r in records:
        if needle and not (
            needle in r["username"].lower()
            or needle in r["display_name"].lower()
            or needle in r["user_email"].lower()
        ):
            continue
        if user_id is not None and int(r["user_id"]) != int(user_id):
            continue
        if pid and r["problem_id"] != pid:
            continue
        if ps_id and r["problemset_id"] != ps_id:
            continue
        if v and r["overall"].upper() != v:
            continue
        if lang and r["language"].lower() != lang:
            continue
        if month and r["month"] != month:
            continue
        out.append(r)
    return out


def _staff_submission_summary(rec: dict) -> dict:
    return {k: v for k, v in rec.items() if k != "code"}


def _staff_submission_export_text(rec: dict) -> str:
    return (
        f"Problem: {rec['problem_id']}\n"
        f"Verdict: {rec['overall']}\n"
        f"Language: {rec['language']}\n"
        f"Submitted At: {rec['created_at_iso']}\n"
        f"Username: {rec['username']}\n"
        f"Submission ID: {rec['id']}\n"
        "\n"
        f"{rec['code']}"
    )


def _find_staff_submission(submission_id: str, problem_id: str = "") -> dict:
    sid = str(submission_id or "").strip()
    pid = str(problem_id or "").strip()
    for rec in _load_staff_submission_records():
        if rec["id"] == sid and (not pid or rec["problem_id"] == pid):
            return rec
    raise HTTPException(status_code=404, detail="Không tìm thấy submission.")


@app.get("/api/management/submissions")
async def management_list_submissions(
    username: str = "",
    user_id: Optional[int] = None,
    problem_id: str = "",
    problem_set_id: str = "",
    verdict: str = "",
    language: str = "",
    month: str = "",
    page: int = 1,
    page_size: int = 50,
    _: dict = Depends(require_staff),
):
    page = max(1, int(page or 1))
    page_size = min(200, max(1, int(page_size or 50)))
    matched = _filter_staff_records(
        _load_staff_submission_records(),
        username=username,
        user_id=user_id,
        problem_id=problem_id,
        problem_set_id=problem_set_id,
        verdict=verdict,
        language=language,
        month=month,
    )
    start = (page - 1) * page_size
    return {
        "submissions": [_staff_submission_summary(r) for r in matched[start : start + page_size]],
        "total": len(matched),
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (len(matched) + page_size - 1) // page_size),
    }


@app.get("/api/management/rankings/monthly")
async def management_monthly_rankings(month: str = "", _: dict = Depends(require_staff)):
    if not month.strip():
        month = datetime.now(timezone.utc).strftime("%Y-%m")
    if not _MONTH_RE.match(month.strip()):
        raise HTTPException(status_code=400, detail="Tháng không hợp lệ (định dạng YYYY-MM).")
    month = month.strip()
    recs = _filter_staff_records(_load_staff_submission_records(), month=month)
    agg: dict[int, dict] = {}
    for r in recs:
        uid = int(r["user_id"] or 0)
        if not uid:
            continue
        row = agg.setdefault(uid, {
            "user_id": uid,
            "username": r["username"],
            "display_name": r["display_name"],
            "email": r["user_email"],
            "total_submissions": 0,
            "total_ac": 0,
            "_ac_problems": set(),
        })
        row["total_submissions"] += 1
        if r["overall"].upper() == "AC":
            row["total_ac"] += 1
            row["_ac_problems"].add(r["problem_id"])
    rankings = []
    for row in agg.values():
        ac_problems = row.pop("_ac_problems")
        row["unique_ac_problems"] = len(ac_problems)
        rankings.append(row)
    rankings.sort(
        key=lambda r: (
            -r["total_submissions"],
            -r["total_ac"],
            -r["unique_ac_problems"],
            r["username"].lower(),
        )
    )
    for rank, row in enumerate(rankings, 1):
        row["rank"] = rank
    return {"month": month, "rankings": rankings}


@app.get("/api/management/submissions/export-zip")
async def management_export_submissions_zip(
    problem_set_id: str = "",
    problem_id: str = "",
    month: str = "",
    only_ac: bool = False,
    _: dict = Depends(require_staff),
):
    recs = _filter_staff_records(
        _load_staff_submission_records(),
        problem_id=problem_id,
        problem_set_id=problem_set_id,
        month=month,
    )
    if only_ac:
        recs = [r for r in recs if r["overall"].upper() == "AC"]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for r in recs:
            fname = f"{r['username']}_{r['overall']}_{r['id']}.txt"
            zf.writestr(_safe_zip_entry(r["problem_id"], fname), _staff_submission_export_text(r))
    buf.seek(0)
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="submission_problem_set.zip"'},
    )


@app.get("/api/management/submissions/{submission_id}/download")
async def management_download_submission(
    submission_id: str,
    problem_id: str = "",
    _: dict = Depends(require_staff),
):
    rec = _find_staff_submission(submission_id, problem_id=problem_id)
    fname = _safe_export_segment(f"{rec['username']}_{rec['overall']}_{rec['id']}", "submission") + ".txt"
    return Response(
        content=_staff_submission_export_text(rec),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.get("/api/management/submissions/{submission_id}")
async def management_get_submission(
    submission_id: str,
    problem_id: str = "",
    _: dict = Depends(require_staff),
):
    return {"submission": _find_staff_submission(submission_id, problem_id=problem_id)}


def _distinct_ac_problem_ids_for_scope(user_id: Optional[int], user_email: str, problemset_id: str) -> set[str]:
    """Single pass over one problemset's submissions to collect distinct AC problem ids."""
    scope = re.sub(r"[^a-zA-Z0-9_-]", "_", (problemset_id or "").strip()) or "unassigned"
    solved: set[str] = set()
    for p_dir in DATA_DIR.iterdir():
        if not p_dir.is_dir() or p_dir.name.startswith(("_", ".")) or p_dir.name in solved:
            continue
        scope_dir = p_dir / "submissions" / scope
        if not scope_dir.is_dir():
            continue
        for f in scope_dir.glob("*.json"):
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            if data.get("overall") != "AC":
                continue
            if not _submission_belongs_to_user(data, user_id=user_id, user_email=user_email):
                continue
            solved.add(p_dir.name)
            break
    return solved


def _problemset_ranking_data(set_id: str, ps: dict) -> dict:
    """Aggregated ranking only — never exposes source_code or other users' submissions."""
    valid = existing_problem_ids()
    problem_ids = [pid for pid in ps.get("problem_ids", []) if pid in valid]
    by_id, by_email = _user_lookup()
    users: dict[int, dict] = {}
    scope = re.sub(r"[^a-zA-Z0-9_-]", "_", (set_id or "").strip()) or "unassigned"
    for pid in problem_ids:
        scope_dir = DATA_DIR / pid / "submissions" / scope
        if not scope_dir.is_dir():
            continue
        for f in scope_dir.glob("*.json"):
            try:
                s = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(s, dict):
                continue
            u = _resolve_submission_user(s, by_id, by_email)
            try:
                uid = int(u.get("id") or 0)
            except (TypeError, ValueError):
                uid = 0
            if not uid:
                continue
            username = _username_for_user(u)
            entry = users.setdefault(uid, {
                "user_id": uid,
                "username": username,
                "display_name": str(u.get("name") or username),
                "solved_count": 0,
                "total_submissions": 0,
                "last_ac_time": None,
                "statuses": {p: "UNSOLVED" for p in problem_ids},
                "attempts": {p: 0 for p in problem_ids},
                "_ac": set(),
            })
            entry["total_submissions"] += 1
            entry["attempts"][pid] = entry["attempts"].get(pid, 0) + 1
            if s.get("overall") == "AC":
                entry["_ac"].add(pid)
                ts = s.get("created_at")
                if isinstance(ts, (int, float)):
                    entry["last_ac_time"] = (
                        int(ts) if entry["last_ac_time"] is None else max(int(entry["last_ac_time"]), int(ts))
                    )
    rankings = []
    for entry in users.values():
        ac_ids = entry.pop("_ac")
        entry["solved_count"] = len(ac_ids)
        for pid in ac_ids:
            entry["statuses"][pid] = "AC"
        for pid, count in entry["attempts"].items():
            if count > 0 and entry["statuses"].get(pid) != "AC":
                entry["statuses"][pid] = "ATTEMPTED"
        rankings.append(entry)
    rankings.sort(
        key=lambda r: (
            -r["solved_count"],
            r["last_ac_time"] if r["last_ac_time"] is not None else 10**18,
            r["username"].lower(),
        )
    )
    for rank, r in enumerate(rankings, 1):
        r["rank"] = rank
    return {
        "problem_set_id": set_id,
        "title": ps.get("title", ""),
        "problem_ids": problem_ids,
        "rankings": rankings,
    }


@app.get("/api/problem-sets/{set_id}/ranking")
@app.get("/api/problemsets/{ps_id}/ranking")
async def problem_set_ranking(set_id: str, ps_id: str = "", user: dict = Depends(get_current_user)):
    target_id = set_id or ps_id
    items = load_problemsets()
    ps = next((item for item in items if item["id"] == target_id), None)
    if not ps:
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")
    return _problemset_ranking_data(target_id, ps)


@app.get("/api/management/problemsets/{set_id}/solvers")
async def management_problemset_solvers(set_id: str, _: dict = Depends(require_staff)):
    items = load_problemsets()
    ps = next((item for item in items if item["id"] == set_id), None)
    if not ps:
        raise HTTPException(status_code=404, detail="Không tìm thấy problemset.")
    data = _problemset_ranking_data(set_id, ps)
    solvers: dict[str, list[dict]] = {pid: [] for pid in data["problem_ids"]}
    for row in data["rankings"]:
        for pid in data["problem_ids"]:
            if row["statuses"].get(pid) == "AC":
                solvers[pid].append({
                    "user_id": row["user_id"],
                    "username": row["username"],
                    "display_name": row["display_name"],
                    "attempts": row["attempts"].get(pid, 0),
                    "last_ac_time": row["last_ac_time"],
                })
    return {"problem_set_id": set_id, "solvers": solvers}


# Serve built React UI (single-process mode) when available.
if UI_DIST.exists():
    assets_dir = UI_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", response_class=HTMLResponse)
    async def spa_fallback(full_path: str, request: Request):
        # Let unknown /api/* paths return a real 404 JSON from FastAPI.
        if full_path.startswith("api/") or full_path == "api":
            raise HTTPException(status_code=404, detail="Not found")
        target = (UI_DIST / full_path).resolve()
        if target.is_file() and UI_DIST.resolve() in target.parents:
            return FileResponse(target)
        index_file = UI_DIST / "index.html"
        if index_file.exists():
            return FileResponse(index_file)
        raise HTTPException(status_code=404, detail="Not found")
