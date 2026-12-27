import React, { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import "./App.css";
import BackgroundSlideshow from "./BackgroundSlideshow";
import CodeEditor from "./CodeEditor";
import CodeViewer from "./CodeViewer";
import Fireworks from "./Fireworks";
import Markdown from "./Markdown";
import Snow from "./Snow";
import type {
  Announcement,
  AuthUser,
  BulkImportResponse,
  ManagementUser,
  MonthlyRankingResponse,
  ProblemDetail,
  ProblemSetRankingResponse,
  ProblemSummary,
  ProblemsetDetail,
  ProblemsetSolversResponse,
  ProblemsetStatus,
  ProblemsetSummary,
  StaffSubmission,
  StaffSubmissionListResponse,
  SubmissionDetail,
  SubmissionListResponse,
  SubmissionResponse,
  SubmissionSummary,
  UserRole,
  Language,
  Verdict,
} from "./types";
import { formatDate, getInitialLocale, LOCALE_LABELS, t, type Locale } from "./i18n";

const PROBLEMSET_STATUSES: ProblemsetStatus[] = ["not_yet", "start", "on_going", "end_time"];

function getStatusLabel(locale: Locale, status: ProblemsetStatus): string {
  switch (status) {
    case "not_yet":
      return t(locale, "statusNotYet");
    case "start":
      return t(locale, "statusStart");
    case "on_going":
      return t(locale, "statusOnGoing");
    case "end_time":
      return t(locale, "statusEndTime");
  }
}

function isProblemsetUnlocked(
  ps: ProblemsetSummary,
  tokens: Record<string, string>,
  reunlocked: Record<string, boolean>,
): boolean {
  if (!ps.has_password) return true;
  if (!tokens[ps.id]) return false;
  // Sau khi end, token cũ vô hiệu: chỉ token cấp lại bằng mật khẩu mới mở được.
  if (ps.status === "end_time" && !reunlocked[ps.id]) return false;
  return true;
}

function formatSchedule(locale: Locale, value: string): string {
  if (!value) return "";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  const dateLocale = locale === "vi" ? "vi-VN" : locale === "zh-TW" ? "zh-TW" : "en-US";
  return dt.toLocaleString(dateLocale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function loadSavedTokens(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem("local-oj-ps-tokens");
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// Cookie lưu trạng thái phiên của người dùng để reload vẫn giữ problemset/bài đang mở.
const SESSION_COOKIE = "local-oj-session";

type SavedSession = {
  activeProblemsetId?: string | null;
  activeUnassigned?: boolean;
  selectedProblemId?: string | null;
  view?: ViewMode;
  unlockedTokens?: Record<string, string>;
  reunlockedPsIds?: Record<string, boolean>;
  submissionsVisible?: boolean;
};

function readSessionCookie(): SavedSession {
  try {
    const entry = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
    if (!entry) return {};
    const parsed = JSON.parse(decodeURIComponent(entry.slice(SESSION_COOKIE.length + 1)));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSessionCookie(state: SavedSession): void {
  try {
    const maxAge = 7 * 24 * 60 * 60;
    document.cookie = `${SESSION_COOKIE}=${encodeURIComponent(JSON.stringify(state))}; path=/; max-age=${maxAge}; SameSite=Lax`;
  } catch {
    // ignore storage errors
  }
}

const CODE_TEMPLATES: Record<Language, string> = {
  cpp: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    
    return 0;
}`,
  c: `#include <stdio.h>

int main() {
    
    return 0;
}`,
  python: `import sys

def solve():
    data = sys.stdin.read().split()
    if not data:
        return

if __name__ == "__main__":
    solve()
`,
};

type Theme = "light" | "dark";
type ViewMode = "gym" | "management";
type MgmtTab =
  | "problemsets"
  | "problems"
  | "users"
  | "announcements"
  | "submissions"
  | "rankings";
type PsDetailTab = "problem" | "ranking";
type AnnouncementEditorMode = "edit" | "preview" | "split";

function getInitials(name: string, email: string): string {
  const src = (name || email || "?").trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase() || "?";
}

function staffDownloadUrl(path: string, params: Record<string, string | number | boolean>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === "" || value === false || value === undefined || value === null) continue;
    qs.set(key, String(value));
  }
  const query = qs.toString();
  return `${path}${query ? `?${query}` : ""}`;
}


function getInitialTheme(): Theme {
  const saved = localStorage.getItem("local-oj-theme");
  if (saved === "light" || saved === "dark") return saved;
  return "dark";
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [locale, setLocale] = useState<Locale>(getInitialLocale);
  const [snowEnabled, setSnowEnabled] = useState<boolean>(true);
  const [view, setView] = useState<ViewMode>("gym");
  const [mgmtTab, setMgmtTab] = useState<MgmtTab>("problemsets");
  const [showFireworks, setShowFireworks] = useState<boolean>(false);

  // Google OAuth session state
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("auth_error") ? t(locale, "authError") : null,
  );
  const [signingIn, setSigningIn] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    if (params.has("auth_error")) {
      params.delete("auth_error");
      const clean = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${clean ? `?${clean}` : ""}`);
    }
    const loadSession = async () => {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (cancelled) return;
        if (res.ok) {
          const data = await res.json();
          setAuthUser(data.user || null);
        } else if (res.status === 401) {
          setAuthUser(null);
        } else {
          setAuthError(t(locale, "authError"));
        }
      } catch {
        if (!cancelled) setAuthError(t(locale, "authError"));
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    };
    void loadSession();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGoogleSignIn = () => {
    setSigningIn(true);
    setAuthError(null);
    window.location.assign("/api/auth/google/login");
  };

  const isAdmin = authUser?.role === "admin";
  const isStaff = isAdmin || authUser?.role === "ta";
  const [psDetailTab, setPsDetailTab] = useState<PsDetailTab>("problem");

  const handleLogout = async () => {
    setAuthError(null);
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } finally {
      setAuthUser(null);
      setPsDetailTab("problem");
      if (view === "management") setView("gym");
    }
  };

  // 0. State quản lý Problemsets (Lobby trước khi vào Problems)
  const MGMT_TOKEN_KEY = "local-oj-management-token";
  const [managementToken, setManagementToken] = useState<string>(() => localStorage.getItem(MGMT_TOKEN_KEY) || "");
  const [managementUnlocked, setManagementUnlocked] = useState<boolean>(false);
  const [mgmtPasswordInput, setMgmtPasswordInput] = useState<string>("");
  const [mgmtUnlockMsg, setMgmtUnlockMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [mgmtUnlocking, setMgmtUnlocking] = useState<boolean>(false);

  const authHeaders = (
    extra: Record<string, string> = {},
    token: string = managementToken,
  ): Record<string, string> =>
    token ? { ...extra, "X-Management-Token": token } : extra;

  const handleManagementUnlock = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMgmtUnlocking(true);
    setMgmtUnlockMsg(null);
    try {
      const res = await fetch("/api/management/unlock", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: mgmtPasswordInput }),
      });
      if (!res.ok) {
        // 405/404 = server đang chạy code cũ (chưa có endpoint unlock) -> cần restart backend.
        const msg = res.status === 405 || res.status === 404
          ? t(locale, "mgmtServerOutdated")
          : t(locale, "mgmtWrongPassword");
        setMgmtUnlockMsg({ text: msg, isError: true });
        return;
      }
      const data = await res.json();
      const token = String(data.token || "");
      setManagementToken(token);
      localStorage.setItem(MGMT_TOKEN_KEY, token);
      setManagementUnlocked(true);
      setMgmtPasswordInput("");
      setMgmtUnlockMsg({ text: t(locale, "mgmtUnlocked"), isError: false });
      // refreshAllData() chạy với state token cũ trong closure -> truyền token mới trực tiếp
      const manageRes = await fetch("/api/problemsets/manage", {
        headers: authHeaders({}, token),
      });
      if (manageRes.ok) setManageProblemsets(await manageRes.json());
    } catch {
      setMgmtUnlockMsg({ text: t(locale, "mgmtServerOutdated"), isError: true });
    } finally {
      setMgmtUnlocking(false);
    }
  };

  const handleManagementLock = () => {
    setManagementToken("");
    localStorage.removeItem(MGMT_TOKEN_KEY);
    setManagementUnlocked(false);
    setMgmtPasswordInput("");
    setMgmtUnlockMsg(null);
  };

  const mgmtFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const extraHeaders = (init.headers || {}) as Record<string, string>;
    const res = await fetch(input, { ...init, credentials: "include", headers: authHeaders(extraHeaders) });
    if (res.status === 401 && !isAdmin) handleManagementLock();
    if (res.status === 403) setAuthError(t(locale, "forbidden"));
    return res;
  };

  // Announcements (public + management)
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [manageAnnouncements, setManageAnnouncements] = useState<Announcement[]>([]);
  const [announcementsExpanded, setAnnouncementsExpanded] = useState<boolean>(true);
  const [announcementEditingId, setAnnouncementEditingId] = useState<number | null>(null);
  const [announcementTitle, setAnnouncementTitle] = useState<string>("");
  const [announcementContent, setAnnouncementContent] = useState<string>("");
  const [announcementPinned, setAnnouncementPinned] = useState<boolean>(false);
  const [announcementPublished, setAnnouncementPublished] = useState<boolean>(true);
  const [announcementMode, setAnnouncementMode] = useState<AnnouncementEditorMode>("split");
  const [announcementMsg, setAnnouncementMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [announcementSaving, setAnnouncementSaving] = useState<boolean>(false);

  // Staff submissions & exports
  const [staffSubs, setStaffSubs] = useState<StaffSubmission[]>([]);
  const [staffSubsTotal, setStaffSubsTotal] = useState<number>(0);
  const [staffSubsPages, setStaffSubsPages] = useState<number>(1);
  const [staffSubsPage, setStaffSubsPage] = useState<number>(1);
  const [staffSubsLoading, setStaffSubsLoading] = useState<boolean>(false);
  const [staffSubsMsg, setStaffSubsMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [staffSubUsername, setStaffSubUsername] = useState<string>("");
  const [staffSubProblem, setStaffSubProblem] = useState<string>("");
  const [staffSubSet, setStaffSubSet] = useState<string>("");
  const [staffSubVerdict, setStaffSubVerdict] = useState<string>("");
  const [staffSubLanguage, setStaffSubLanguage] = useState<string>("");
  const [staffSubMonth, setStaffSubMonth] = useState<string>("");
  const [staffSubOnlyAc, setStaffSubOnlyAc] = useState<boolean>(false);
  const [staffSubDetail, setStaffSubDetail] = useState<StaffSubmission | null>(null);
  const [staffSubDetailLoading, setStaffSubDetailLoading] = useState<boolean>(false);
  const [staffSubSetSolvers, setStaffSubSetSolvers] = useState<ProblemsetSolversResponse | null>(null);

  // Monthly ranking
  const [rankingMonth, setRankingMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [monthlyRanking, setMonthlyRanking] = useState<MonthlyRankingResponse | null>(null);
  const [monthlyRankingLoading, setMonthlyRankingLoading] = useState<boolean>(false);
  const [monthlyRankingMsg, setMonthlyRankingMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Problem set ranking & solvers
  const [psRanking, setPsRanking] = useState<ProblemSetRankingResponse | null>(null);
  const [psRankingLoading, setPsRankingLoading] = useState<boolean>(false);
  const [psSolvers, setPsSolvers] = useState<ProblemsetSolversResponse | null>(null);
  const [psRankingMsg, setPsRankingMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Admin users & roles
  const [adminUsers, setAdminUsers] = useState<ManagementUser[]>([]);
  const [adminUsersLoading, setAdminUsersLoading] = useState<boolean>(false);
  const [adminUsersMsg, setAdminUsersMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const loadAdminUsers = async () => {
    setAdminUsersLoading(true);
    try {
      const res = await mgmtFetch("/api/admin/users");
      if (res.status === 403) {
        setAdminUsersMsg({ text: t(locale, "forbidden"), isError: true });
        return;
      }
      if (!res.ok) {
        setAdminUsersMsg({ text: t(locale, "adminUsersProblem"), isError: true });
        return;
      }
      const data = await res.json();
      setAdminUsers(data.users || []);
      setAdminUsersMsg(null);
    } catch {
      setAdminUsersMsg({ text: t(locale, "adminUsersProblem"), isError: true });
    } finally {
      setAdminUsersLoading(false);
    }
  };

  const handleChangeUserRole = async (target: ManagementUser, role: UserRole) => {
    if (!isAdmin || role === target.role) return;
    setAdminUsersMsg(null);
    try {
      const res = await mgmtFetch(`/api/admin/users/${target.id}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      if (res.status === 403) {
        setAdminUsersMsg({ text: t(locale, "forbidden"), isError: true });
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setAdminUsersMsg({ text: data.detail || t(locale, "adminUsersProblem"), isError: true });
        return;
      }
      setAdminUsers((list) => list.map((u) => (u.id === target.id ? data.user : u)));
      if (target.id === authUser?.id && data.user?.role !== "admin") setAuthUser(data.user);
      setAdminUsersMsg({ text: t(locale, "adminUsersUpdated", { email: target.email, role }), isError: false });
    } catch {
      setAdminUsersMsg({ text: t(locale, "adminUsersProblem"), isError: true });
    }
  };

  // Users toolbar: 300ms debounced search + role dropdown
  const initialQuery = new URLSearchParams(window.location.search);
  const [adminUserSearch, setAdminUserSearch] = useState<string>(() => initialQuery.get("search") || "");
  const [debouncedUserSearch, setDebouncedUserSearch] = useState<string>(() => initialQuery.get("search") || "");
  const [adminRoleFilter, setAdminRoleFilter] = useState<"all" | UserRole>(() => {
    const role = initialQuery.get("role");
    return role === "admin" || role === "ta" || role === "user" ? role : "all";
  });

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedUserSearch(adminUserSearch), 300);
    return () => window.clearTimeout(timer);
  }, [adminUserSearch]);

  const filteredAdminUsers = useMemo(() => {
    const q = debouncedUserSearch.trim().toLowerCase();
    return adminUsers.filter((u) => {
      if (adminRoleFilter !== "all" && u.role !== adminRoleFilter) return false;
      if (!q) return true;
      return (
        String(u.username || "").toLowerCase().includes(q)
        || String(u.name || "").toLowerCase().includes(q)
        || String(u.email || "").toLowerCase().includes(q)
      );
    });
  }, [adminUsers, debouncedUserSearch, adminRoleFilter]);

  useEffect(() => {
    if (view !== "management" || mgmtTab !== "users") return;
    const params = new URLSearchParams(window.location.search);
    if (debouncedUserSearch) params.set("search", debouncedUserSearch);
    else params.delete("search");
    if (adminRoleFilter !== "all") params.set("role", adminRoleFilter);
    else params.delete("role");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [view, mgmtTab, debouncedUserSearch, adminRoleFilter]);

  useEffect(() => {
    if (isAdmin && view === "management" && mgmtTab === "users") {
      void Promise.resolve().then(() => loadAdminUsers());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, view, mgmtTab]);

  // --- Announcements CRUD ---
  const loadAnnouncements = async () => {
    try {
      const res = await fetch("/api/announcements");
      if (res.ok) {
        const data = await res.json();
        setAnnouncements(data.announcements || []);
      }
    } catch {
      // ignore transient errors
    }
  };

  const loadManageAnnouncements = async () => {
    const res = await mgmtFetch("/api/management/announcements");
    if (res.ok) {
      const data = await res.json();
      setManageAnnouncements(data.announcements || []);
    }
  };

  const startNewAnnouncement = () => {
    setAnnouncementEditingId(null);
    setAnnouncementTitle("");
    setAnnouncementContent("");
    setAnnouncementPinned(false);
    setAnnouncementPublished(true);
    setAnnouncementMsg(null);
  };

  const startEditAnnouncement = (a: Announcement) => {
    setAnnouncementEditingId(a.id);
    setAnnouncementTitle(a.title);
    setAnnouncementContent(a.content_md);
    setAnnouncementPinned(a.is_pinned);
    setAnnouncementPublished(a.is_published);
    setAnnouncementMsg(null);
  };

  const handleLoadAnnouncementMd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setAnnouncementContent(text);
      if (!announcementTitle.trim()) {
        setAnnouncementTitle(file.name.replace(/\.md$/i, ""));
      }
      setAnnouncementMsg(null);
    } catch {
      setAnnouncementMsg({ text: t(locale, "announcementError"), isError: true });
    } finally {
      e.target.value = "";
    }
  };

  const handleSaveAnnouncement = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAnnouncementSaving(true);
    setAnnouncementMsg(null);
    try {
      const url = announcementEditingId
        ? `/api/management/announcements/${announcementEditingId}`
        : "/api/management/announcements";
      const res = await mgmtFetch(url, {
        method: announcementEditingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: announcementTitle.trim(),
          content_md: announcementContent,
          is_pinned: announcementPinned,
          is_published: announcementPublished,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAnnouncementMsg({ text: data.detail || t(locale, "announcementError"), isError: true });
        return;
      }
      setAnnouncementMsg({ text: t(locale, "announcementSaved"), isError: false });
      startNewAnnouncement();
      await Promise.all([loadManageAnnouncements(), loadAnnouncements()]);
    } catch {
      setAnnouncementMsg({ text: t(locale, "announcementError"), isError: true });
    } finally {
      setAnnouncementSaving(false);
    }
  };

  const handleDeleteAnnouncement = async (a: Announcement) => {
    if (!window.confirm(t(locale, "announcementConfirmDelete", { title: a.title }))) return;
    const res = await mgmtFetch(`/api/management/announcements/${a.id}`, { method: "DELETE" });
    if (!res.ok) {
      setAnnouncementMsg({ text: t(locale, "announcementError"), isError: true });
      return;
    }
    if (announcementEditingId === a.id) startNewAnnouncement();
    await Promise.all([loadManageAnnouncements(), loadAnnouncements()]);
  };

  useEffect(() => {
    void Promise.resolve().then(() => loadAnnouncements());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Staff submissions / rankings ---
  const staffSubmissionQuery = (page: number): string => {
    const params = new URLSearchParams();
    if (staffSubUsername.trim()) params.set("username", staffSubUsername.trim());
    if (staffSubProblem) params.set("problem_id", staffSubProblem);
    if (staffSubSet) params.set("problem_set_id", staffSubSet);
    if (staffSubVerdict) params.set("verdict", staffSubVerdict);
    if (staffSubLanguage) params.set("language", staffSubLanguage);
    if (staffSubMonth) params.set("month", staffSubMonth);
    params.set("page", String(page));
    params.set("page_size", "50");
    return params.toString();
  };

  const loadStaffSubmissions = async (page: number = staffSubsPage) => {
    setStaffSubsLoading(true);
    setStaffSubsMsg(null);
    try {
      const res = await mgmtFetch(`/api/management/submissions?${staffSubmissionQuery(page)}`);
      if (!res.ok) {
        setStaffSubsMsg({ text: t(locale, "forbidden"), isError: true });
        setStaffSubs([]);
        return;
      }
      const data: StaffSubmissionListResponse = await res.json();
      setStaffSubs(data.submissions || []);
      setStaffSubsTotal(data.total || 0);
      setStaffSubsPages(data.total_pages || 1);
      setStaffSubsPage(data.page || page);
      if (staffSubSet) {
        const solversRes = await mgmtFetch(`/api/management/problemsets/${encodeURIComponent(staffSubSet)}/solvers`);
        setStaffSubSetSolvers(solversRes.ok ? await solversRes.json() : null);
      } else {
        setStaffSubSetSolvers(null);
      }
    } catch {
      setStaffSubsMsg({ text: t(locale, "forbidden"), isError: true });
    } finally {
      setStaffSubsLoading(false);
    }
  };

  const handleOpenStaffSubmissionCode = async (rec: StaffSubmission) => {
    setStaffSubDetailLoading(true);
    setStaffSubDetail(null);
    try {
      const res = await mgmtFetch(
        staffDownloadUrl(`/api/management/submissions/${encodeURIComponent(rec.id)}`, {
          problem_id: rec.problem_id,
        }),
      );
      if (!res.ok) {
        setStaffSubsMsg({ text: t(locale, "forbidden"), isError: true });
        return;
      }
      const data = await res.json();
      setStaffSubDetail(data.submission || null);
    } catch {
      setStaffSubsMsg({ text: t(locale, "forbidden"), isError: true });
    } finally {
      setStaffSubDetailLoading(false);
    }
  };

  const loadMonthlyRanking = async () => {
    setMonthlyRankingLoading(true);
    setMonthlyRankingMsg(null);
    try {
      const res = await mgmtFetch(`/api/management/rankings/monthly?month=${encodeURIComponent(rankingMonth)}`);
      if (!res.ok) {
        setMonthlyRankingMsg({ text: t(locale, "forbidden"), isError: true });
        setMonthlyRanking(null);
        return;
      }
      const data: MonthlyRankingResponse = await res.json();
      setMonthlyRanking(data);
    } catch {
      setMonthlyRankingMsg({ text: t(locale, "forbidden"), isError: true });
    } finally {
      setMonthlyRankingLoading(false);
    }
  };

  const loadPsRanking = async () => {
    if (!activeProblemset) return;
    setPsRankingLoading(true);
    setPsRankingMsg(null);
    try {
      const res = await fetch(`/api/problem-sets/${encodeURIComponent(activeProblemset.id)}/ranking`, {
        credentials: "include",
      });
      if (!res.ok) {
        setPsRankingMsg({ text: t(locale, "forbidden"), isError: true });
        setPsRanking(null);
        return;
      }
      const data: ProblemSetRankingResponse = await res.json();
      setPsRanking(data);
      if (isStaff) {
        const solversRes = await mgmtFetch(
          `/api/management/problemsets/${encodeURIComponent(activeProblemset.id)}/solvers`,
        );
        if (solversRes.ok) setPsSolvers(await solversRes.json());
      }
    } catch {
      setPsRankingMsg({ text: t(locale, "forbidden"), isError: true });
    } finally {
      setPsRankingLoading(false);
    }
  };

  const handleViewUserSubmissions = (user: ManagementUser) => {
    setStaffSubUsername(user.username || user.email);
    setStaffSubsPage(1);
    setMgmtTab("submissions");
    setView("management");
  };

  useEffect(() => {
    if (view !== "management" || !isStaff) return;
    void Promise.resolve().then(() => {
      if (mgmtTab === "announcements") return loadManageAnnouncements();
      if (mgmtTab === "submissions") return loadStaffSubmissions(1);
      if (mgmtTab === "rankings") return loadMonthlyRanking();
      return undefined;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, mgmtTab, isStaff]);

  const [problemsets, setProblemsets] = useState<ProblemsetSummary[]>([]);
  const [manageProblemsets, setManageProblemsets] = useState<ProblemsetSummary[]>([]);
  const [unassignedProblems, setUnassignedProblems] = useState<ProblemSummary[]>([]);
  const [activeProblemset, setActiveProblemset] = useState<ProblemsetDetail | null>(null);
  const [activeUnassignedMode, setActiveUnassignedMode] = useState<boolean>(false);

  const [unlockedTokens, setUnlockedTokens] = useState<Record<string, string>>(() => ({
    ...loadSavedTokens(),
    ...(readSessionCookie().unlockedTokens || {}),
  }));
  const [reunlockedPsIds, setReunlockedPsIds] = useState<Record<string, boolean>>(
    () => readSessionCookie().reunlockedPsIds || {},
  );
  const [sessionRestored, setSessionRestored] = useState<boolean>(false);
  const [psSearch, setPsSearch] = useState<string>("");
  const [psStatusFilter, setPsStatusFilter] = useState<"all" | ProblemsetStatus>("all");
  const [psTagFilter, setPsTagFilter] = useState<string>("");
  const [passwordModalTarget, setPasswordModalTarget] = useState<ProblemsetSummary | null>(null);
  const [passwordInput, setPasswordInput] = useState<string>("");
  const [passwordError, setPasswordError] = useState<string>("");
  const [unlocking, setUnlocking] = useState<boolean>(false);

  // Form tạo Problemset mới
  const [newPsId, setNewPsId] = useState<string>("");
  const [newPsTitle, setNewPsTitle] = useState<string>("");
  const [newPsDateTime, setNewPsDateTime] = useState<string>("");
  const [newPsEndTime, setNewPsEndTime] = useState<string>("");
  const [newPsTags, setNewPsTags] = useState<string>("");
  const [newPsStatus, setNewPsStatus] = useState<ProblemsetStatus>("not_yet");
  const [newPsPassword, setNewPsPassword] = useState<string>("");
  const [newPsProblemIds, setNewPsProblemIds] = useState<string[]>([]);
  const [psMsg, setPsMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Chỉnh sửa Problemset đang chọn
  const [editingPsId, setEditingPsId] = useState<string | null>(null);
  const [editPsTitle, setEditPsTitle] = useState<string>("");
  const [editPsDateTime, setEditPsDateTime] = useState<string>("");
  const [editPsEndTime, setEditPsEndTime] = useState<string>("");
  const [editPsTags, setEditPsTags] = useState<string>("");
  const [editPsStatus, setEditPsStatus] = useState<ProblemsetStatus>("not_yet");
  const [editPsPassword, setEditPsPassword] = useState<string>("");
  const [editPsClearPassword, setEditPsClearPassword] = useState<boolean>(false);
  const [editPsProblemIds, setEditPsProblemIds] = useState<string[]>([]);
  const [editPsMsg, setEditPsMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // 1. State quản lý danh sách & chi tiết bài tập
  const [problems, setProblems] = useState<ProblemSummary[]>([]);
  const [selectedProblem, setSelectedProblem] = useState<ProblemDetail | null>(null);
  const [expandedAssets, setExpandedAssets] = useState<Record<string, boolean>>({});

  // 2. State cho form upload ZIP
  const [problemId, setProblemId] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [statement, setStatement] = useState<string>("");
  const [newProblemProblemsetId, setNewProblemProblemsetId] = useState<string>("");
  const [bulkZipFile, setBulkZipFile] = useState<File | null>(null);
  const [bulkProblemsetId, setBulkProblemsetId] = useState<string>("");
  const [bulkCreatePsTitle, setBulkCreatePsTitle] = useState<string>("");
  const [bulkOverwrite, setBulkOverwrite] = useState<boolean>(true);
  const [bulkPreserveSubs, setBulkPreserveSubs] = useState<boolean>(true);
  const [bulkImporting, setBulkImporting] = useState<boolean>(false);
  const [bulkError, setBulkError] = useState<string>("");
  const [bulkResult, setBulkResult] = useState<BulkImportResponse | null>(null);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [pdfFiles, setPdfFiles] = useState<File[]>([]);
  const [uploadMsg, setUploadMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [uploadingImages, setUploadingImages] = useState<boolean>(false);
  const [uploadingPdfs, setUploadingPdfs] = useState<boolean>(false);

  // 3. State cho Code Place & Kết quả chấm
  const [language, setLanguage] = useState<Language>("cpp");
  const [timeLimit, setTimeLimit] = useState<number>(1.0);
  const [code, setCode] = useState<string>(CODE_TEMPLATES.cpp);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [result, setResult] = useState<SubmissionResponse | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionSummary[]>([]);
  const [submissionsVisible, setSubmissionsVisible] = useState<boolean>(
    () => readSessionCookie().submissionsVisible !== false,
  );
  const [currentUnlocked, setCurrentUnlocked] = useState<boolean>(true);
  const [hiddenCurrentCount, setHiddenCurrentCount] = useState<number>(0);
  const [reviewLocked, setReviewLocked] = useState<boolean>(false);
  const [reviewAcCount, setReviewAcCount] = useState<number>(0);
  const [latestAcAt, setLatestAcAt] = useState<number | null>(null);
  const [selectedSubmissionId, setSelectedSubmissionId] = useState<string | null>(null);
  const [viewingSubmission, setViewingSubmission] = useState<SubmissionDetail | null>(null);
  const [viewingSubmissionId, setViewingSubmissionId] = useState<string | null>(null);
  const [expandedSubmissionCodes, setExpandedSubmissionCodes] = useState<Record<string, boolean>>({});
  const [submissionCodeCache, setSubmissionCodeCache] = useState<Record<string, SubmissionDetail>>({});
  const [loadingSubmissionCodeId, setLoadingSubmissionCodeId] = useState<string | null>(null);
  const [modalCodeVisible, setModalCodeVisible] = useState<boolean>(true);
  const [editingProblemId, setEditingProblemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState<string>("");
  const [editStatement, setEditStatement] = useState<string>("");
  const [editMsg, setEditMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [testFiles, setTestFiles] = useState<File[]>([]);
  const [replaceTests, setReplaceTests] = useState<boolean>(false);
  const [uploadingTests, setUploadingTests] = useState<boolean>(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("local-oj-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("lang", locale);
    localStorage.setItem("local-oj-locale", locale);
  }, [locale]);

  useEffect(() => {
    if (!showFireworks) return;
    const t = window.setTimeout(() => setShowFireworks(false), 4500);
    return () => window.clearTimeout(t);
  }, [showFireworks]);

  useEffect(() => {
    try {
      sessionStorage.setItem("local-oj-ps-tokens", JSON.stringify(unlockedTokens));
    } catch {
      // ignore storage errors
    }
  }, [unlockedTokens]);

  useEffect(() => {
    const check = async () => {
      if (!managementToken) {
        setManagementUnlocked(false);
        return;
      }
      try {
        const res = await fetch("/api/management/status", {
          headers: { "X-Management-Token": managementToken },
        });
        const data = await res.json();
        setManagementUnlocked(!!data.unlocked);
        if (!data.unlocked) {
          localStorage.removeItem(MGMT_TOKEN_KEY);
          setManagementToken("");
        }
      } catch {
        // nếu backend chưa có endpoint (dev cũ) thì coi như chưa mở khoá
        setManagementUnlocked(false);
      }
    };
    void check();
  }, [managementToken]);

  // Lấy danh sách bài tập & problemsets khi mở trang
  const fetchProblems = async () => {
    const res = await fetch("/api/problems");
    if (res.ok) {
      const data: ProblemSummary[] = await res.json();
      setProblems(data);
    }
  };

  const fetchProblemsets = async (): Promise<ProblemsetSummary[]> => {
    const res = await fetch("/api/problemsets");
    if (res.ok) {
      const data: ProblemsetSummary[] = await res.json();
      setProblemsets(data);
      return data;
    }
    return [];
  };

  const fetchManageProblemsets = async () => {
    const res = await mgmtFetch("/api/problemsets/manage");
    if (res.ok) {
      const data: ProblemsetSummary[] = await res.json();
      setManageProblemsets(data);
    } else if (res.status === 401) {
      handleManagementLock();
      setManageProblemsets([]);
    }
  };

  const fetchUnassignedProblems = async () => {
    const res = await fetch("/api/problemsets/unassigned");
    if (res.ok) {
      const data: ProblemSummary[] = await res.json();
      setUnassignedProblems(data);
    }
  };

  const refreshAllData = async (): Promise<ProblemsetSummary[]> => {
    const [, psets] = await Promise.all([
      fetchProblems(),
      fetchProblemsets(),
      fetchManageProblemsets(),
      fetchUnassignedProblems(),
    ]);
    return psets;
  };

  const fetchSubmissions = async (problemId: string, problemsetId?: string) => {
    const query = problemsetId ? `?problemset_id=${encodeURIComponent(problemsetId)}` : "";
    const res = await fetch(`/api/problems/${problemId}/submissions${query}`, { credentials: "include" });
    if (res.status === 401) {
      setAuthUser(null);
      setAuthError(t(locale, "authRequired"));
    }
    if (res.ok) {
      const data: SubmissionListResponse = await res.json();
      setSubmissions(data.submissions || []);
      setCurrentUnlocked(data.current_unlocked !== false);
      setHiddenCurrentCount(data.hidden_current_count || 0);
      setReviewLocked(data.review_locked === true);
      setReviewAcCount(data.review_ac_count || 0);
      setLatestAcAt(data.latest_ac_at ?? null);
    } else {
      setSubmissions([]);
      setCurrentUnlocked(true);
      setHiddenCurrentCount(0);
      setReviewLocked(false);
      setReviewAcCount(0);
      setLatestAcAt(null);
    }
  };

  useEffect(() => {
    if (!sessionRestored) return;
    writeSessionCookie({
      activeProblemsetId: activeProblemset?.id ?? null,
      activeUnassigned: activeUnassignedMode,
      selectedProblemId: selectedProblem?.id ?? null,
      view,
      unlockedTokens,
      reunlockedPsIds,
      submissionsVisible,
    });
  }, [
    sessionRestored,
    activeProblemset,
    activeUnassignedMode,
    selectedProblem,
    view,
    unlockedTokens,
    reunlockedPsIds,
    submissionsVisible,
  ]);

  const resetActiveProblemState = () => {
    setSelectedProblem(null);
    setResult(null);
    setExpandedAssets({});
    setShowFireworks(false);
    setSelectedSubmissionId(null);
    setViewingSubmission(null);
    setExpandedSubmissionCodes({});
    setSubmissionCodeCache({});
    setSubmissions([]);
    setCurrentUnlocked(true);
    setHiddenCurrentCount(0);
    setReviewLocked(false);
    setReviewAcCount(0);
    setLatestAcAt(null);
  };

  const handleBackToProblemsets = () => {
    setActiveProblemset(null);
    setActiveUnassignedMode(false);
    setPsDetailTab("problem");
    setPsRanking(null);
    setPsSolvers(null);
    resetActiveProblemState();
  };

  const loadProblemsetWithToken = async (
    ps: ProblemsetSummary,
    token?: string,
  ): Promise<"opened" | "locked" | "error"> => {
    const headers: Record<string, string> = {};
    if (token) headers["X-Access-Token"] = token;
    const res = await fetch(`/api/problemsets/${ps.id}`, { headers });
    if (!res.ok) return "error";
    const data: ProblemsetDetail = await res.json();
    if (data.locked) {
      return "locked";
    }
    setActiveProblemset(data);
    setPsDetailTab("problem");
    setPsRanking(null);
    setPsSolvers(null);
    if (data.unlocked_after_end) {
      setReunlockedPsIds((prev) => ({ ...prev, [ps.id]: true }));
    }
    setActiveUnassignedMode(false);
    resetActiveProblemState();
    setView("gym");
    return "opened";
  };

  const handleEnterProblemset = async (ps: ProblemsetSummary) => {
    if (ps.has_password) {
      const existingToken = unlockedTokens[ps.id];
      const needsPassword = !existingToken || !isProblemsetUnlocked(ps, unlockedTokens, reunlockedPsIds);
      if (needsPassword) {
        setPasswordModalTarget(ps);
        setPasswordInput("");
        setPasswordError(ps.status === "end_time" ? t(locale, "endedLockedNotice") : "");
        return;
      }
      const outcome = await loadProblemsetWithToken(ps, existingToken);
      if (outcome === "locked") {
        setUnlockedTokens((prev) => {
          const next = { ...prev };
          delete next[ps.id];
          return next;
        });
        setReunlockedPsIds((prev) => {
          const next = { ...prev };
          delete next[ps.id];
          return next;
        });
        setPasswordModalTarget(ps);
        setPasswordInput("");
        setPasswordError(t(locale, "endedLockedNotice"));
      }
      return;
    }
    await loadProblemsetWithToken(ps);
  };

  const handleEnterUnassigned = () => {
    setActiveProblemset(null);
    setActiveUnassignedMode(true);
    setPsDetailTab("problem");
    setPsRanking(null);
    setPsSolvers(null);
    resetActiveProblemState();
    setView("gym");
  };

  const handleLockProblemset = (psId: string) => {
    setUnlockedTokens((prev) => {
      const next = { ...prev };
      delete next[psId];
      return next;
    });
    setReunlockedPsIds((prev) => {
      const next = { ...prev };
      delete next[psId];
      return next;
    });
    handleBackToProblemsets();
  };

  const handleUnlockSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!passwordModalTarget) return;
    setUnlocking(true);
    setPasswordError("");
    try {
      const res = await fetch(`/api/problemsets/${passwordModalTarget.id}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordInput }),
      });
      if (!res.ok) {
        setPasswordError(t(locale, "wrongPassword"));
        return;
      }
      const data = await res.json();
      const token: string = data.token || "";
      const target = passwordModalTarget;
      if (token) {
        setUnlockedTokens((prev) => ({ ...prev, [target.id]: token }));
      }
      if (data.reunlocked || target.status === "end_time") {
        setReunlockedPsIds((prev) => ({ ...prev, [target.id]: true }));
      }
      setPasswordModalTarget(null);
      setPasswordInput("");
      await loadProblemsetWithToken(target, token);
    } finally {
      setUnlocking(false);
    }
  };

  const toggleProblemIdInList = (
    current: string[],
    id: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
  ) => {
    setter(current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  };

  const handleCreateProblemset = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPsMsg(null);
    const res = await mgmtFetch("/api/problemsets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: newPsId.trim() || undefined,
        title: newPsTitle.trim(),
        date_time: newPsDateTime,
        end_time: newPsEndTime,
        tags: newPsTags,
        status: newPsStatus,
        password: newPsPassword.trim() || undefined,
        problem_ids: newPsProblemIds,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setPsMsg({ text: data.detail || t(locale, "problemsetError"), isError: true });
      return;
    }
    setPsMsg({ text: t(locale, "createdProblemset", { title: data.title }), isError: false });
    setNewPsId("");
    setNewPsTitle("");
    setNewPsDateTime("");
    setNewPsEndTime("");
    setNewPsTags("");
    setNewPsStatus("not_yet");
    setNewPsPassword("");
    setNewPsProblemIds([]);
    await refreshAllData();
    handleSelectProblemsetForEdit(data);
  };

  const handleSelectProblemsetForEdit = (ps: ProblemsetSummary) => {
    setEditingPsId(ps.id);
    setEditPsTitle(ps.title);
    setEditPsDateTime(ps.date_time || "");
    setEditPsEndTime(ps.end_time || "");
    setEditPsTags((ps.tags || []).join(", "));
    setEditPsStatus(ps.manual_status || ps.status || "not_yet");
    setEditPsPassword("");
    setEditPsClearPassword(false);
    setEditPsProblemIds(ps.problem_ids ? [...ps.problem_ids] : []);
    setEditPsMsg(null);
  };

  const handleUpdateProblemset = async () => {
    if (!editingPsId) return;
    setEditPsMsg(null);
    const res = await mgmtFetch(`/api/problemsets/${editingPsId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: editPsTitle.trim(),
        date_time: editPsDateTime,
        end_time: editPsEndTime,
        tags: editPsTags,
        status: editPsStatus,
        password: editPsPassword.trim() || undefined,
        clear_password: editPsClearPassword,
        problem_ids: editPsProblemIds,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setEditPsMsg({ text: data.detail || t(locale, "problemsetError"), isError: true });
      return;
    }
    // Đổi mật khẩu hoặc chuyển sang end_time thì token cũ không còn dùng được.
    const passwordChanged = editPsClearPassword || !!editPsPassword.trim();
    const previous = manageProblemsets.find((item) => item.id === editingPsId);
    const becameEnd = editPsStatus === "end_time"
      && (previous?.manual_status || previous?.status) !== "end_time";
    if (passwordChanged || becameEnd) {
      setUnlockedTokens((prev) => {
        const next = { ...prev };
        delete next[editingPsId];
        return next;
      });
      setReunlockedPsIds((prev) => {
        const next = { ...prev };
        delete next[editingPsId];
        return next;
      });
      if (activeProblemset?.id === editingPsId) {
        handleBackToProblemsets();
      }
    }
    setEditPsPassword("");
    setEditPsClearPassword(false);
    await refreshAllData();
    // Keep active problemset sidebar synced if unlocked
    if (
      activeProblemset?.id === editingPsId
      && !passwordChanged
      && !becameEnd
    ) {
      await loadProblemsetWithToken(data, unlockedTokens[editingPsId]);
    }
    setEditPsMsg({ text: t(locale, "updatedProblemset", { title: data.title }), isError: false });
  };

  const handleDeleteProblemset = async (ps: ProblemsetSummary) => {
    if (!window.confirm(t(locale, "confirmDeleteProblemset", { title: ps.title }))) return;
    const res = await mgmtFetch(`/api/problemsets/${ps.id}`, { method: "DELETE" });
    if (!res.ok) {
      setEditPsMsg({ text: t(locale, "problemsetError"), isError: true });
      return;
    }
    setEditPsMsg({ text: t(locale, "deletedProblemset", { title: ps.title }), isError: false });
    if (editingPsId === ps.id) setEditingPsId(null);
    if (activeProblemset?.id === ps.id) handleBackToProblemsets();
    setUnlockedTokens((prev) => {
      const next = { ...prev };
      delete next[ps.id];
      return next;
    });
    setReunlockedPsIds((prev) => {
      const next = { ...prev };
      delete next[ps.id];
      return next;
    });
    await refreshAllData();
  };

  // Chọn một bài tập
  const handleSelectProblem = async (id: string) => {
    const res = await fetch(`/api/problems/${id}`);
    if (res.ok) {
      const data: ProblemDetail = await res.json();
      setSelectedProblem(data);
      setEditTitle(data.title);
      setEditStatement(data.statement);
      setEditingProblemId(data.id);
      setResult(null);
      setExpandedAssets({});
      setShowFireworks(false);
      setView("gym");
      setCode(CODE_TEMPLATES[language]);
      setSelectedSubmissionId(null);
      setViewingSubmission(null);
      setExpandedSubmissionCodes({});
      setSubmissionCodeCache({});
      await fetchSubmissions(id, activeProblemset?.id || "");
    }
  };

  // Chọn bài trong tab Management: chỉnh sửa tại chỗ, không chuyển sang Gym
  const handleSelectProblemInManagement = async (id: string) => {
    const res = await fetch(`/api/problems/${id}`);
    if (!res.ok) return;
    const data: ProblemDetail = await res.json();
    setSelectedProblem(data);
    setEditTitle(data.title);
    setEditStatement(data.statement);
    setEditingProblemId(data.id);
    setResult(null);
    setExpandedAssets({});
    setShowFireworks(false);
    setCode(CODE_TEMPLATES[language]);
    setSelectedSubmissionId(null);
    setViewingSubmission(null);
    setExpandedSubmissionCodes({});
    setSubmissionCodeCache({});
    setUploadMsg(null);
    setEditMsg(null);
    setTestFiles([]);
    setReplaceTests(false);
    await fetchSubmissions(id);
  };

  const handleUploadTestsForSelected = async () => {
    if (!selectedProblem || testFiles.length === 0) return;
    setUploadingTests(true);
    setEditMsg(null);
    try {
      const formData = new FormData();
      const zip = testFiles.find((f) => f.name.toLowerCase().endsWith(".zip"));
      if (zip) formData.append("zip_file", zip);
      for (const f of testFiles) {
        if (f.name.toLowerCase().endsWith(".in") || f.name.toLowerCase().endsWith(".out")) {
          formData.append("test_files", f);
        }
      }
      formData.append("replace", String(replaceTests));
      const res = await mgmtFetch(`/api/problems/${selectedProblem.id}/tests`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setEditMsg({ text: data.detail || t(locale, "testUploadError"), isError: true });
        return;
      }
      await handleSelectProblemInManagement(selectedProblem.id);
      await refreshAllData();
      setEditMsg({
        text: t(locale, "uploadedTests", { id: selectedProblem.id, count: data.test_count }),
        isError: false,
      });
      setTestFiles([]);
    } finally {
      setUploadingTests(false);
    }
  };

  const handleSaveProblem = async () => {
    if (!editingProblemId) return;
    const formData = new FormData();
    formData.append("title", editTitle);
    formData.append("statement", editStatement);
    const res = await mgmtFetch(`/api/problems/${editingProblemId}`, {
      method: "PUT",
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) {
      setEditMsg({ text: t(locale, "saveError"), isError: true });
      return;
    }
    setSelectedProblem((prev) => prev ? { ...prev, title: data.title, statement: data.statement } : prev);
    setEditTitle(data.title);
    setEditStatement(data.statement);
    await refreshAllData();
    setEditMsg({ text: t(locale, "savedChanges", { id: data.id }), isError: false });
  };

  const fetchSubmissionDetail = async (submissionId: string): Promise<SubmissionDetail | null> => {
    if (!selectedProblem) return null;
    const cached = submissionCodeCache[submissionId];
    if (cached) return cached;
    const query = activeProblemset ? `?problemset_id=${encodeURIComponent(activeProblemset.id)}` : "";
    const res = await fetch(`/api/problems/${selectedProblem.id}/submissions/${submissionId}${query}`, { credentials: "include" });
    if (res.status === 401) {
      setAuthUser(null);
      setAuthError(t(locale, "authRequired"));
      return null;
    }
    if (!res.ok) return null;
    const data: SubmissionDetail = await res.json();
    setSubmissionCodeCache((prev) => ({ ...prev, [submissionId]: data }));
    return data;
  };

  const handleViewSubmission = async (submissionId: string) => {
    setViewingSubmissionId(submissionId);
    try {
      const data = await fetchSubmissionDetail(submissionId);
      if (data) {
        setViewingSubmission(data);
        setModalCodeVisible(true);
      }
    } finally {
      setViewingSubmissionId(null);
    }
  };

  const handleToggleSubmissionCode = async (submissionId: string) => {
    if (expandedSubmissionCodes[submissionId]) {
      setExpandedSubmissionCodes((prev) => ({ ...prev, [submissionId]: false }));
      return;
    }
    setLoadingSubmissionCodeId(submissionId);
    try {
      await fetchSubmissionDetail(submissionId);
      setExpandedSubmissionCodes((prev) => ({ ...prev, [submissionId]: true }));
    } finally {
      setLoadingSubmissionCodeId(null);
    }
  };

  const handleUseSubmissionCode = () => {
    if (!viewingSubmission) return;
    setLanguage(viewingSubmission.language);
    setCode(viewingSubmission.code);
    setTimeLimit(viewingSubmission.time_limit || 1.0);
    setResult({
      overall: viewingSubmission.overall,
      compile_error: viewingSubmission.compile_error,
      results: viewingSubmission.results || [],
      submission_id: viewingSubmission.id,
    });
    setSelectedSubmissionId(viewingSubmission.id);
    setViewingSubmission(null);
  };

  const toggleAsset = (url: string) => {
    setExpandedAssets((prev) => ({ ...prev, [url]: !prev[url] }));
  };

  // Đổi ngôn ngữ lập trình
  const handleLanguageChange = (newLang: Language) => {
    setLanguage(newLang);
    setCode(CODE_TEMPLATES[newLang]);
  };

  const handleBulkImportSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!bulkZipFile) return;
    setBulkImporting(true);
    setBulkError("");
    setBulkResult(null);
    const formEl = e.currentTarget;
    try {
      const formData = new FormData();
      formData.append("bundle_zip", bulkZipFile);
      if (bulkProblemsetId) formData.append("problemset_id", bulkProblemsetId);
      if (bulkCreatePsTitle.trim()) formData.append("create_problemset_title", bulkCreatePsTitle.trim());
      formData.append("overwrite", String(bulkOverwrite));
      formData.append("preserve_submissions", String(bulkPreserveSubs));

      const res = await mgmtFetch("/api/problems/bulk-import", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setBulkError(data.detail || t(locale, "bulkImportError"));
        return;
      }
      setBulkResult(data as BulkImportResponse);
      setBulkZipFile(null);
      setBulkCreatePsTitle("");
      formEl.reset();
      await refreshAllData();
    } catch {
      setBulkError(t(locale, "bulkImportError"));
    } finally {
      setBulkImporting(false);
    }
  };

  // Upload file .zip bộ test
  const handleUploadSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!zipFile) return;

    setUploadMsg({ text: t(locale, "uploadingProblem"), isError: false });
    const formData = new FormData();
    formData.append("problem_id", problemId);
    formData.append("title", title);
    formData.append("statement", statement);
    if (newProblemProblemsetId) {
      formData.append("problemset_id", newProblemProblemsetId);
    }
    formData.append("zip_file", zipFile);
    for (const img of imageFiles) {
      formData.append("images", img);
    }
    for (const pdf of pdfFiles) {
      formData.append("pdf_files", pdf);
    }

    const res = await mgmtFetch("/api/problems", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();

    if (!res.ok) {
      setUploadMsg({ text: t(locale, "uploadError"), isError: true });
      return;
    }

    const extra = [
      data.image_count ? t(locale, "imageWord", { count: data.image_count }) : "",
      data.pdf_count ? t(locale, "pdfWord", { count: data.pdf_count }) : "",
    ].filter(Boolean).join(", ");
    setUploadMsg({
      text: t(locale, "addedProblem", {
        id: data.id,
        count: data.test_count,
        extra: extra ? `, ${extra}` : "",
      }),
      isError: false,
    });
    setProblemId("");
    setTitle("");
    setStatement("");
    setZipFile(null);
    setImageFiles([]);
    setPdfFiles([]);
    const assignedPsId = newProblemProblemsetId;
    setNewProblemProblemsetId("");
    e.currentTarget.reset();

    await refreshAllData();
    if (assignedPsId) {
      const targetPs = manageProblemsets.find((ps) => ps.id === assignedPsId);
      if (targetPs && (!targetPs.has_password || unlockedTokens[targetPs.id])) {
        await loadProblemsetWithToken(targetPs, unlockedTokens[targetPs.id]);
      }
      await handleSelectProblem(data.id);
    } else {
      setActiveProblemset(null);
      setActiveUnassignedMode(true);
      await handleSelectProblem(data.id);
    }
    setView("gym");
  };

  const handleUploadImagesForSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedProblem) return;
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    setUploadingImages(true);
    setUploadMsg(null);
    try {
      const formData = new FormData();
      for (const f of files) formData.append("images", f);
      const res = await mgmtFetch(`/api/problems/${selectedProblem.id}/images`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadMsg({ text: t(locale, "imageUploadError"), isError: true });
        return;
      }
      await handleSelectProblemInManagement(selectedProblem.id);
      await fetchProblems();
      setUploadMsg({ text: t(locale, "uploadedImages", { count: data.uploaded?.length || files.length, id: selectedProblem.id }), isError: false });
    } finally {
      setUploadingImages(false);
      e.target.value = "";
    }
  };

  const handleUploadPdfsForSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedProblem) return;
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    setUploadingPdfs(true);
    setUploadMsg(null);
    try {
      const formData = new FormData();
      for (const f of files) formData.append("pdf_files", f);
      const res = await mgmtFetch(`/api/problems/${selectedProblem.id}/pdfs`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadMsg({ text: t(locale, "pdfUploadError"), isError: true });
        return;
      }
      await handleSelectProblemInManagement(selectedProblem.id);
      await fetchProblems();
      setUploadMsg({ text: t(locale, "uploadedPdfs", { count: data.uploaded?.length || files.length, id: selectedProblem.id }), isError: false });
    } finally {
      setUploadingPdfs(false);
      e.target.value = "";
    }
  };

  // Nộp code biên dịch & chấm bài
  const handleCodeSubmit = async () => {
    if (!selectedProblem) {
      alert(t(locale, "selectProblemAlert"));
      return;
    }

    setIsSubmitting(true);
    setResult(null);

    try {
      const res = await fetch("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          problem_id: selectedProblem.id,
          problemset_id: activeProblemset?.id || "",
          language,
          code,
          time_limit: timeLimit,
        }),
      });
      if (res.status === 401) {
        setAuthUser(null);
        setAuthError(t(locale, "authRequired"));
        setResult(null);
        return;
      }
      const data: SubmissionResponse = await res.json();
      setResult(data);
      if (selectedProblem) {
        await fetchSubmissions(selectedProblem.id, activeProblemset?.id || "");
        if (data.submission_id) setSelectedSubmissionId(data.submission_id);
      }
      if (data.overall === "AC" && data.results.length > 0 && data.results.every((r) => r.verdict === "AC")) {
        setShowFireworks(true);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Reload lại trang thì khôi phục trạng thái đã lưu trong cookie (chạy đúng 1 lần lúc mount).
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    const restoreSession = async () => {
      // Kiểm tra lại token Management lưu trong localStorage với backend hiện tại.
      if (managementToken) {
        try {
          const statusRes = await fetch("/api/management/status", {
            headers: authHeaders(),
          });
          const statusData = statusRes.ok ? await statusRes.json() : null;
          if (statusData?.unlocked) {
            setManagementUnlocked(true);
          } else {
            handleManagementLock();
          }
        } catch {
          handleManagementLock();
        }
      }
      const saved = readSessionCookie();
      const psets = await refreshAllData();
      try {
        if (saved.view === "management") {
          setView("management");
          if (saved.selectedProblemId) await handleSelectProblemInManagement(saved.selectedProblemId);
        } else if (saved.activeProblemsetId) {
          const target = psets.find((ps) => ps.id === saved.activeProblemsetId);
          if (target) {
            const token = saved.unlockedTokens?.[target.id] || unlockedTokens[target.id];
            const outcome = await loadProblemsetWithToken(target, token);
            if (outcome === "locked") {
              setUnlockedTokens((prev) => {
                const next = { ...prev };
                delete next[target.id];
                return next;
              });
              setReunlockedPsIds((prev) => {
                const next = { ...prev };
                delete next[target.id];
                return next;
              });
              setPasswordModalTarget(target);
              setPasswordInput("");
              setPasswordError(t(locale, "endedLockedNotice"));
            } else if (outcome === "opened" && saved.selectedProblemId) {
              await handleSelectProblem(saved.selectedProblemId);
            }
          }
        } else if (saved.activeUnassigned) {
          handleEnterUnassigned();
          if (saved.selectedProblemId) await handleSelectProblem(saved.selectedProblemId);
        }
      } finally {
        setSessionRestored(true);
      }
    };
    void restoreSession();
  }, []);
  // oxlint-enable react-hooks/exhaustive-deps

  const allProblemsetTags = Array.from(
    new Set(problemsets.flatMap((ps) => ps.tags || [])),
  ).sort((a, b) => a.localeCompare(b));

  const filteredProblemsets = problemsets.filter((ps) => {
    if (psStatusFilter !== "all" && ps.status !== psStatusFilter) return false;
    if (psTagFilter && !(ps.tags || []).some((tag) => tag.toLowerCase() === psTagFilter.toLowerCase())) {
      return false;
    }
    const q = psSearch.trim().toLowerCase();
    if (q) {
      const hitTitle = ps.title.toLowerCase().includes(q);
      const hitId = ps.id.toLowerCase().includes(q);
      const hitTag = (ps.tags || []).some((tag) => tag.toLowerCase().includes(q));
      if (!hitTitle && !hitId && !hitTag) return false;
    }
    return true;
  });

  const inGymLobby = view === "gym" && !activeProblemset && !activeUnassignedMode;
  const gymProblemList = activeProblemset ? activeProblemset.problems : unassignedProblems;

  return (
    <div className="app-wrapper">
      <BackgroundSlideshow intervalMs={10000} opacity={0.33} />
      <Snow enabled={snowEnabled} />
      <Fireworks active={showFireworks} />
      <header className="topbar">
        <div className="brand-block">
          <h1>LOCAL OJ</h1>
          <p>{t(locale, "brandSubtitle")}</p>
        </div>
        <div className="topbar-right">
          <span>C++17 · C17 · Python 3</span>
          <a
            href="https://discord.gg/jQzGtQpta"
            target="_blank"
            rel="noopener noreferrer"
            className="discord-link"
            title={t(locale, "joinDiscord")}
          >
            💬 {t(locale, "joinDiscord")}
          </a>
          <div className="auth-widget">
            {authLoading ? (
              <span className="auth-loading">{t(locale, "authLoading")}</span>
            ) : authUser ? (
              <div className="auth-profile">
                {authUser.picture && (
                  <img src={authUser.picture} alt={authUser.name} className="auth-avatar" referrerPolicy="no-referrer" />
                )}
                <span className="auth-name" title={authUser.email}>{authUser.name}</span>
                {authUser.role !== "user" && (
                  <span className="auth-role-badge">{authUser.role}</span>
                )}
                <button
                  type="button"
                  className="auth-logout-btn"
                  onClick={() => void handleLogout()}
                  title={t(locale, "signOut")}
                >
                  {t(locale, "signOut")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="google-signin-btn"
                onClick={handleGoogleSignIn}
                disabled={signingIn}
              >
                <svg className="google-icon" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                </svg>
                {signingIn ? t(locale, "signingIn") : t(locale, "signInGoogle")}
              </button>
            )}
          </div>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setSnowEnabled((v) => !v)}
            title={t(locale, "snowTitle")}
            aria-label={t(locale, "snowTitle")}
          >
            {snowEnabled ? t(locale, "snowOn") : t(locale, "snowOff")}
          </button>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title={t(locale, "themeTitle")}
            aria-label={t(locale, "themeAria")}
          >
            {theme === "dark" ? t(locale, "lightMode") : t(locale, "darkMode")}
          </button>
          <div className="locale-switcher" aria-label="Language">
            {(["vi", "en", "zh-TW"] as Locale[]).map((loc) => (
              <button
                key={loc}
                type="button"
                className={`locale-btn ${locale === loc ? "active" : ""}`}
                onClick={() => setLocale(loc)}
                title={loc}
              >
                {LOCALE_LABELS[loc]}
              </button>
            ))}
          </div>
        </div>
      </header>

      {authError && (
        <div className="auth-error-banner" role="alert">
          <span>{authError}</span>
          <button type="button" onClick={() => setAuthError(null)} aria-label="Dismiss">✕</button>
        </div>
      )}

      <div className="content-nav-wrap">
        <div className="content-nav">
          <button
            type="button"
            className={`nav-tab ${view === "gym" ? "active" : ""}`}
            onClick={() => setView("gym")}
          >
            Gym
            <span>{t(locale, "navGymHint")}</span>
          </button>
          {isStaff && (
            <button
              type="button"
              className={`nav-tab ${view === "management" ? "active" : ""}`}
              onClick={() => setView("management")}
            >
              Management / Admin
              <span>{t(locale, "navManagementHint")}</span>
            </button>
          )}
        </div>
      </div>

      {announcements.length > 0 && (
        <section className="announcements-section" aria-label={t(locale, "announcementsTitle")}>
          <div className="panel announcements-panel">
            <div className="announcements-head">
              <h3>
                📣 {t(locale, "announcementsTitle")}
                <span className="badge">{announcements.length}</span>
              </h3>
              <button
                type="button"
                className="announcements-toggle"
                onClick={() => setAnnouncementsExpanded((v) => !v)}
              >
                {announcementsExpanded ? t(locale, "hide") : t(locale, "show")}
              </button>
            </div>
            {announcementsExpanded && (
              <div className="announcements-list">
                {announcements.map((a) => (
                  <article key={a.id} className={`announcement-card ${a.is_pinned ? "pinned" : ""}`}>
                    <div className="announcement-card-head">
                      <h4>
                        {a.is_pinned && <span className="announcement-pin">{t(locale, "announcementPinned")}</span>}
                        {a.title}
                      </h4>
                      <span className="announcement-meta">
                        {t(locale, "announcementBy", {
                          author: a.author_name || t(locale, "roleAdmin"),
                          date: formatSchedule(locale, a.created_at),
                        })}
                      </span>
                    </div>
                    <Markdown content={a.content_md} className="announcement-markdown" />
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      <main
        className={`container ${
          inGymLobby
            ? "lobby-layout"
            : view === "management"
              ? "management-layout"
              : ""
        }`}
      >
        {view === "gym" ? (
          inGymLobby ? (
            <section className="panel ps-lobby-panel">
              <div className="ps-lobby-head">
                <div>
                  <p className="eyebrow">{t(locale, "gymMode")}</p>
                  <h2>{t(locale, "problemsetsTitle")}</h2>
                  <p className="muted">{t(locale, "problemsetsSubtitle")}</p>
                </div>
                <span className="badge">{t(locale, "problemsetsCount", { count: problemsets.length })}</span>
              </div>

              <div className="ps-filter-bar">
                <input
                  type="text"
                  className="ps-search-input"
                  placeholder={t(locale, "problemsetSearchPlaceholder")}
                  value={psSearch}
                  onChange={(e) => setPsSearch(e.target.value)}
                />
                <select
                  className="ps-filter-select"
                  value={psStatusFilter}
                  onChange={(e) => setPsStatusFilter(e.target.value as "all" | ProblemsetStatus)}
                >
                  <option value="all">{t(locale, "allStatuses")}</option>
                  {PROBLEMSET_STATUSES.map((st) => (
                    <option key={st} value={st}>{getStatusLabel(locale, st)}</option>
                  ))}
                </select>
                {allProblemsetTags.length > 0 && (
                  <select
                    className="ps-filter-select"
                    value={psTagFilter}
                    onChange={(e) => setPsTagFilter(e.target.value)}
                  >
                    <option value="">{t(locale, "allTags")}</option>
                    {allProblemsetTags.map((tag) => (
                      <option key={tag} value={tag}>{tag}</option>
                    ))}
                  </select>
                )}
              </div>

              {problemsets.length === 0 ? (
                <div className="ps-empty-state">
                  <p className="muted">{t(locale, "problemsetsEmpty")}</p>
                </div>
              ) : filteredProblemsets.length === 0 ? (
                <div className="ps-empty-state">
                  <p className="muted">{t(locale, "noMatchingProblemsets")}</p>
                </div>
              ) : (
                <div className="ps-grid">
                  {filteredProblemsets.map((ps) => {
                    const isUnlocked = isProblemsetUnlocked(ps, unlockedTokens, reunlockedPsIds);
                    return (
                      <article
                        key={ps.id}
                        className="ps-card"
                        onClick={() => void handleEnterProblemset(ps)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            void handleEnterProblemset(ps);
                          }
                        }}
                      >
                        <div className="ps-card-top">
                          <span className={`ps-status ps-status-${ps.status}`}>
                            {getStatusLabel(locale, ps.status)}
                          </span>
                          {ps.has_password ? (
                            <span className={`ps-lock-badge ${isUnlocked ? "unlocked" : ""}`}>
                              {isUnlocked ? `🔓 ${t(locale, "unlockedLabel")}` : `🔒 ${t(locale, "passwordProtected")}`}
                            </span>
                          ) : (
                            <span className="ps-lock-badge open">{t(locale, "noPassword")}</span>
                          )}
                        </div>

                        <h3 className="ps-card-title">{ps.title}</h3>

                        <div className="ps-card-meta">
                          {ps.date_time ? (
                            <span>
                              <strong>{t(locale, "problemsetStartAt")}</strong> {formatSchedule(locale, ps.date_time)}
                            </span>
                          ) : (
                            <span className="muted">{t(locale, "noSchedule")}</span>
                          )}
                          {ps.end_time && (
                            <span>
                              <strong>{t(locale, "problemsetEndAt")}</strong> {formatSchedule(locale, ps.end_time)}
                            </span>
                          )}
                        </div>

                        <div className="ps-tags">
                          {(ps.tags || []).length > 0 ? (
                            ps.tags.map((tag) => (
                              <span key={tag} className="ps-tag">#{tag}</span>
                            ))
                          ) : (
                            <span className="muted ps-no-tag">{t(locale, "noTags")}</span>
                          )}
                        </div>

                        <div className="ps-card-footer">
                          <span className="badge">{t(locale, "problemsCount", { count: ps.problem_count })}</span>
                          <span className="ps-enter-hint">{t(locale, "enterProblemset")} →</span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {unassignedProblems.length > 0 && (
                <div className="ps-unassigned-section">
                  <div
                    className="ps-card ps-card-unassigned"
                    onClick={handleEnterUnassigned}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleEnterUnassigned();
                      }
                    }}
                  >
                    <div>
                      <h3 className="ps-card-title">{t(locale, "unassignedTitle")}</h3>
                      <p className="muted" style={{ margin: "4px 0 0" }}>{t(locale, "unassignedDesc")}</p>
                    </div>
                    <div className="ps-unassigned-right">
                      <span className="badge">{t(locale, "problemsCount", { count: unassignedProblems.length })}</span>
                      <span className="ps-enter-hint">{t(locale, "enterProblemset")} →</span>
                    </div>
                  </div>
                </div>
              )}
            </section>
          ) : (
            <>
              <div className="ps-breadcrumb-bar">
                <button
                  type="button"
                  className="ps-back-btn"
                  onClick={handleBackToProblemsets}
                >
                  ← {t(locale, "backToProblemsets")}
                </button>
                <div className="ps-breadcrumb-info">
                  <strong>{activeProblemset ? activeProblemset.title : t(locale, "unassignedTitle")}</strong>
                  {activeProblemset && (
                    <>
                      <span className={`ps-status ps-status-${activeProblemset.status}`}>
                        {getStatusLabel(locale, activeProblemset.status)}
                      </span>
                      {activeProblemset.unlocked_after_end && (
                        <span className="ps-lock-badge unlocked">🔓 {t(locale, "reunlockedLabel")}</span>
                      )}
                      {activeProblemset.date_time && (
                        <span className="submission-meta">
                          {t(locale, "problemsetStartAt")} {formatSchedule(locale, activeProblemset.date_time)}
                        </span>
                      )}
                      {activeProblemset.end_time && (
                        <span className="submission-meta">
                          {t(locale, "problemsetEndAt")} {formatSchedule(locale, activeProblemset.end_time)}
                        </span>
                      )}
                      {(activeProblemset.tags || []).map((tag) => (
                        <span key={tag} className="ps-tag">#{tag}</span>
                      ))}
                    </>
                  )}
                </div>
                {activeProblemset?.has_password && (
                  <button
                    type="button"
                    className="ps-back-btn"
                    onClick={() => handleLockProblemset(activeProblemset.id)}
                  >
                    🔒 {t(locale, "lockProblemset")}
                  </button>
                )}
              </div>

              <aside>
                <section className="panel">
                  <div className="panel-header-row">
                    <h3>{t(locale, "problemsTitle")}</h3>
                    <span className="badge">{t(locale, "problemsCount", { count: gymProblemList.length })}</span>
                  </div>
                  {gymProblemList.length === 0 ? (
                    <p className="muted">
                      {activeProblemset ? t(locale, "noProblemsSelectedYet") : t(locale, "problemsEmptyGym")}
                    </p>
                  ) : (
                    gymProblemList.map((p) => (
                      <div
                        key={p.id}
                        className={`problem-item ${selectedProblem?.id === p.id ? "active" : ""}`}
                        onClick={() => handleSelectProblem(p.id)}
                      >
                        <span className="problem-item-title">
                          {p.is_solved && <span className="ac-check" title="AC">✓</span>}
                          {p.id} - {p.title}
                        </span>
                        <span className="badge">{t(locale, "testsCount", { count: p.test_count })}</span>
                      </div>
                    ))
                  )}
                </section>
              </aside>

              <section className="panel">
              {activeProblemset && (
                <div className="ps-detail-tabs">
                  <button
                    type="button"
                    className={`ps-detail-tab ${psDetailTab === "problem" ? "active" : ""}`}
                    onClick={() => setPsDetailTab("problem")}
                  >
                    {t(locale, "psTabProblem")}
                  </button>
                  <button
                    type="button"
                    className={`ps-detail-tab ${psDetailTab === "ranking" ? "active" : ""}`}
                    onClick={() => {
                      setPsDetailTab("ranking");
                      void loadPsRanking();
                    }}
                  >
                    🏆 {t(locale, "psTabRanking")}
                  </button>
                  {isStaff && psDetailTab === "ranking" && (
                    <div className="ps-detail-staff-actions">
                      <a
                        className="ps-detail-action"
                        href={staffDownloadUrl("/api/management/submissions/export-zip", {
                          problem_set_id: activeProblemset.id,
                        })}
                      >
                        ⬇ {t(locale, "psRankingDownloadZip")}
                      </a>
                      <button
                        type="button"
                        className="ps-detail-action"
                        onClick={() => void loadPsRanking()}
                      >
                        ↻ {t(locale, "psRankingRefresh")}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {activeProblemset && psDetailTab === "ranking" ? (
                <div className="ps-ranking-panel">
                  <div className="ps-lobby-head">
                    <div>
                      <p className="eyebrow">{activeProblemset.title}</p>
                      <h2>{t(locale, "psRankingTitle")}</h2>
                      <p className="muted">{t(locale, "psRankingDesc")}</p>
                    </div>
                  </div>
                  {psRankingLoading && <p className="muted">{t(locale, "loading")}</p>}
                  {psRankingMsg && <p className="WA">{psRankingMsg.text}</p>}
                  {!psRankingLoading && psRanking && psRanking.rankings.length === 0 ? (
                    <p className="muted">{t(locale, "psRankingEmpty")}</p>
                  ) : psRanking && (
                    <div className="table-scroll">
                      <table className="ps-ranking-table">
                        <thead>
                          <tr>
                            <th>{t(locale, "psRankingRank")}</th>
                            <th className="ranking-user-col">{t(locale, "psRankingUser")}</th>
                            <th>{t(locale, "psRankingSolved")}</th>
                            {psRanking.problem_ids.map((pid) => (
                              <th key={pid} title={pid}>{pid}</th>
                            ))}
                            <th>{t(locale, "psRankingAttempts")}</th>
                            <th>{t(locale, "psRankingLastAc")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {psRanking.rankings.map((row) => (
                            <tr key={row.user_id}>
                              <td>{row.rank}</td>
                              <td>
                                <div className="ranking-user-main">{row.display_name || row.username}</div>
                                <div className="ranking-user-sub">@{row.username}</div>
                              </td>
                              <td><strong>{row.solved_count}</strong></td>
                              {psRanking.problem_ids.map((pid) => {
                                const status = row.statuses[pid] || "UNSOLVED";
                                const attempts = row.attempts[pid] || 0;
                                const statusLabel = status === "AC"
                                  ? t(locale, "statusAC")
                                  : status === "ATTEMPTED"
                                    ? t(locale, "statusAttempted")
                                    : t(locale, "statusUnsolved");
                                return (
                                  <td key={pid}>
                                    <span
                                      className={`ps-status-cell ${status.toLowerCase()}`}
                                      title={`${pid}: ${statusLabel} (${attempts})`}
                                    >
                                      {status === "AC" ? "✓" : status === "ATTEMPTED" ? "·" : "—"}
                                    </span>
                                  </td>
                                );
                              })}
                              <td>{row.total_submissions}</td>
                              <td>{row.last_ac_time ? formatDate(locale, row.last_ac_time) : "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {isStaff && psSolvers && (
                    <div className="ps-solvers-panel">
                      <h3>{t(locale, "psRankingSolvedBy")}</h3>
                      <div className="ps-solvers-grid">
                        {(psRanking?.problem_ids || []).map((pid) => {
                          const list = psSolvers.solvers[pid] || [];
                          return (
                            <div key={pid} className="ps-solvers-card">
                              <strong>{pid}</strong>
                              <span className="badge">{list.length}</span>
                              {list.length === 0 ? (
                                <p className="muted">{t(locale, "staffSubNoSolvers")}</p>
                              ) : (
                                <ul>
                                  {list.map((s) => (
                                    <li key={s.user_id}>
                                      @{s.username} <span className="muted">({s.display_name})</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ) : selectedProblem ? (
                <div>
                  <div className="gym-problem-head">
                    <div>
                      <p className="eyebrow">{t(locale, "gymMode")}</p>
                      <h2>
                        {activeProblemset?.problems.find((p) => p.id === selectedProblem.id)?.is_solved && (
                          <span className="ac-check" title="AC">✓</span>
                        )}
                        {selectedProblem.id} — {selectedProblem.title}
                      </h2>
                      <p className="muted">{t(locale, "testCases", { count: selectedProblem.test_count })}</p>
                    </div>
                  </div>

                  <p className="statement">
                    {selectedProblem.statement || t(locale, "noStatement")}
                  </p>

                  <div className="problem-images-block">
                    <div className="problem-images-header">
                      <strong>{t(locale, "problemImages")}</strong>
                    </div>
                    {selectedProblem.images && selectedProblem.images.length > 0 ? (
                      <div className="asset-list">
                        {selectedProblem.images.map((img) => {
                          const open = !!expandedAssets[img.url];
                          return (
                            <div key={img.url} className="asset-card">
                              <div className="asset-card-header">
                                <button type="button" className="asset-toggle" onClick={() => toggleAsset(img.url)}>
                                  <span className="pdf-icon img-icon">IMG</span>
                                  <span className="pdf-name" title={img.name}>{img.name}</span>
                                  <span className="asset-toggle-hint">{open ? t(locale, "hide") : t(locale, "show")}</span>
                                </button>
                                <a href={img.url} target="_blank" rel="noreferrer" className="pdf-open-link">
                                  {t(locale, "openNewTab")}
                                </a>
                              </div>
                              {open && (
                                <div className="image-preview-wrap">
                                  <img src={img.url} alt={img.name} className="image-preview" loading="lazy" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="muted">{t(locale, "noImages")}</p>
                    )}
                  </div>

                  <div className="problem-images-block">
                    <div className="problem-images-header">
                      <strong>{t(locale, "pdfDocs")}</strong>
                    </div>
                    {selectedProblem.pdfs && selectedProblem.pdfs.length > 0 ? (
                      <div className="asset-list">
                        {selectedProblem.pdfs.map((pdf) => {
                          const open = !!expandedAssets[pdf.url];
                          return (
                            <div key={pdf.url} className="asset-card">
                              <div className="asset-card-header">
                                <button type="button" className="asset-toggle" onClick={() => toggleAsset(pdf.url)}>
                                  <span className="pdf-icon">PDF</span>
                                  <span className="pdf-name" title={pdf.name}>{pdf.name}</span>
                                  <span className="asset-toggle-hint">{open ? t(locale, "hide") : t(locale, "show")}</span>
                                </button>
                                <a href={pdf.url} target="_blank" rel="noreferrer" className="pdf-open-link">
                                  {t(locale, "openNewTab")}
                                </a>
                              </div>
                              {open && <iframe src={pdf.url} className="pdf-preview" title={pdf.name} />}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="muted">{t(locale, "noPdfs")}</p>
                    )}
                  </div>

                  {selectedProblem.sample && (
                    <div className="sample-box">
                      <div>
                        <strong>{t(locale, "sampleInput", { name: selectedProblem.sample.name })}</strong>
                        <pre>{selectedProblem.sample.input}</pre>
                      </div>
                      <div>
                        <strong>{t(locale, "sampleOutput", { name: selectedProblem.sample.name })}</strong>
                        <pre>{selectedProblem.sample.output}</pre>
                      </div>
                    </div>
                  )}

                  <hr />

                  <h3>{t(locale, "codePlace")}</h3>
                  <div className="toolbar">
                    <label>{t(locale, "languageLabel")}</label>
                    <select
                      value={language}
                      onChange={(e) => handleLanguageChange(e.target.value as Language)}
                    >
                      <option value="cpp">C++17 (g++ -O2)</option>
                      <option value="c">C17 (gcc -O2)</option>
                      <option value="python">Python 3</option>
                    </select>

                    <label>{t(locale, "timeLimitLabel")}</label>
                    <input
                      type="number"
                      step={0.5}
                      min={0.5}
                      max={10}
                      value={timeLimit}
                      onChange={(e) => setTimeLimit(parseFloat(e.target.value) || 1.0)}
                      style={{ width: 75 }}
                    />

                    <button onClick={handleCodeSubmit} disabled={isSubmitting}>
                      {isSubmitting ? t(locale, "judging") : t(locale, "submit")}
                    </button>
                  </div>

                  <CodeEditor
                    value={code}
                    language={language}
                    onChange={setCode}
                    onSubmitShortcut={() => {
                      if (!isSubmitting) void handleCodeSubmit();
                    }}
                  />
                  <p className="muted shortcut-hint">
                    {t(locale, "shortcutHintPrefix")} <kbd>Alt</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd> {t(locale, "shortcutHintSuffix")}
                  </p>

                  {result && (
                    <div style={{ marginTop: 18 }}>
                      {result.overall === "AC" && (
                        <div className="celebrate-banner">
                          <strong>{t(locale, "congratsTitle")}</strong>
                          <span>{t(locale, "congratsDesc")}</span>
                        </div>
                      )}
                      <h3>
                        {t(locale, "overallResult")} <span className={`verdict ${result.overall}`}>{result.overall}</span>
                      </h3>

                      {result.overall === "CE" && result.compile_error ? (
                        <pre className="detail-pre">{result.compile_error}</pre>
                      ) : (
                        <table>
                          <thead>
                            <tr>
                              <th>{t(locale, "tableTest")}</th>
                              <th>{t(locale, "tableVerdict")}</th>
                              <th>{t(locale, "tableTime")}</th>
                              <th>{t(locale, "tableDetail")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {result.results.map((r) => (
                              <tr key={r.test}>
                                <td>Test #{r.test}</td>
                                <td className={`verdict ${r.verdict}`}>{r.verdict}</td>
                                <td>{r.time_ms} ms</td>
                                <td>{r.detail ? <pre className="detail-pre">{r.detail}</pre> : "OK"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}

                  <div className="submissions-block">
                    <div className="panel-header-row">
                      <div className="submissions-header-title">
                        <h3>{t(locale, "submissions")}</h3>
                        <span className="badge">{submissions.length}</span>
                      </div>
                      <button
                        type="button"
                        className="submissions-toggle-btn"
                        aria-expanded={submissionsVisible && !reviewLocked}
                        disabled={reviewLocked}
                        onClick={() => setSubmissionsVisible((prev) => !prev)}
                      >
                        {reviewLocked
                          ? t(locale, "showListLocked")
                          : submissionsVisible
                            ? t(locale, "hideSubmissions")
                            : t(locale, "showSubmissions")}
                      </button>
                    </div>
                    {reviewLocked && (
                      <div className="submissions-locked-notice review-locked-notice">
                        <span aria-hidden="true">🔒</span>
                        <span>
                          {t(locale, "reviewLockHint", {
                            count: reviewAcCount,
                            date: latestAcAt ? formatDate(locale, latestAcAt) : "—",
                          })}
                        </span>
                      </div>
                    )}
                    {submissionsVisible && !reviewLocked && (
                      <>
                        {!currentUnlocked && hiddenCurrentCount > 0 && (
                          <div className="submissions-locked-notice">
                            <span aria-hidden="true">🔒</span>
                            <span>{t(locale, "hiddenCurrentHint", { count: hiddenCurrentCount })}</span>
                          </div>
                        )}
                        {submissions.length === 0 ? (
                          <p className="muted">{t(locale, "submissionsEmpty")}</p>
                        ) : (
                          <div className="submission-list">
                            {submissions.map((s) => (
                              <div
                                key={s.id}
                                className={`submission-item ${selectedSubmissionId === s.id ? "active" : ""}`}
                              >
                                <div className="submission-item-main">
                                  <span className={`verdict ${s.overall}`}>{s.overall}</span>
                                  <span className="submission-meta">{s.language}</span>
                                  <span className="submission-meta">{formatDate(locale, s.created_at)}</span>
                                  <button
                                    type="button"
                                    className="submission-view-btn"
                                    onClick={() => void handleToggleSubmissionCode(s.id)}
                                    disabled={loadingSubmissionCodeId === s.id}
                                  >
                                    {loadingSubmissionCodeId === s.id
                                      ? t(locale, "loading")
                                      : expandedSubmissionCodes[s.id]
                                        ? t(locale, "hideCode")
                                        : t(locale, "viewCode")}
                                  </button>
                                  <button
                                    type="button"
                                    className="submission-view-btn"
                                    onClick={() => void handleViewSubmission(s.id)}
                                    disabled={viewingSubmissionId === s.id}
                                  >
                                    {viewingSubmissionId === s.id ? t(locale, "loading") : t(locale, "details")}
                                  </button>
                                </div>
                                {expandedSubmissionCodes[s.id] && submissionCodeCache[s.id] && (
                                  <div className="submission-code-inline">
                                    <div className="submission-code-inline-actions">
                                      <span className="submission-meta">{t(locale, "codeSubmission")}</span>
                                      <button
                                        type="button"
                                        className="submission-view-btn"
                                        onClick={() => {
                                          const detail = submissionCodeCache[s.id];
                                          setLanguage(detail.language);
                                          setCode(detail.code);
                                          setTimeLimit(detail.time_limit || 1.0);
                                          setResult({
                                            overall: detail.overall,
                                            compile_error: detail.compile_error,
                                            results: detail.results || [],
                                            submission_id: detail.id,
                                          });
                                          setSelectedSubmissionId(detail.id);
                                          setExpandedSubmissionCodes((prev) => ({ ...prev, [s.id]: false }));
                                        }}
                                      >
                                        {t(locale, "loadIntoEditor")}
                                      </button>
                                      <button
                                        type="button"
                                        className="submission-view-btn"
                                        onClick={() => setExpandedSubmissionCodes((prev) => ({ ...prev, [s.id]: false }))}
                                      >
                                        {t(locale, "hideCode")}
                                      </button>
                                    </div>
                                    <CodeViewer code={submissionCodeCache[s.id].code || ""} language={submissionCodeCache[s.id].language} />
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="empty-gym">
                  <p className="eyebrow">{t(locale, "gymMode")}</p>
                  <h2>{t(locale, "emptyGymTitle")}</h2>
                  <p className="muted">{t(locale, "emptyGymDesc")}</p>
                </div>
              )}
            </section>
          </>
          )
        ) : !managementUnlocked && !isStaff ? (
          <section className="panel mgmt-lock-panel">
            <div className="mgmt-lock-card">
              <div className="mgmt-lock-icon" aria-hidden="true">🔒</div>
              <h2>{t(locale, "mgmtLockedTitle")}</h2>
              <p className="muted">{t(locale, "mgmtLockedDesc")}</p>
              <form onSubmit={handleManagementUnlock}>
                <label className="field-label" htmlFor="mgmt-password">
                  {t(locale, "mgmtPasswordLabel")}
                </label>
                <input
                  id="mgmt-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder={t(locale, "mgmtPasswordLabel")}
                  value={mgmtPasswordInput}
                  onChange={(e) => setMgmtPasswordInput(e.target.value)}
                  required
                />
                {mgmtUnlockMsg && (
                  <p className={mgmtUnlockMsg.isError ? "form-error" : "form-success"}>
                    {mgmtUnlockMsg.text}
                  </p>
                )}
                <button type="submit" disabled={mgmtUnlocking}>
                  {mgmtUnlocking ? t(locale, "mgmtUnlocking") : t(locale, "mgmtUnlockBtn")}
                </button>
              </form>
            </div>
          </section>
        ) : (
          <>
            <div className="mgmt-subnav">
              <button
                type="button"
                className="mgmt-subtab"
                onClick={() => {
                  handleManagementLock();
                  setView("gym");
                }}
              >
                🔒 {t(locale, "mgmtLockBtn")}
              </button>
              <button
                type="button"
                className={`mgmt-subtab ${mgmtTab === "problemsets" ? "active" : ""}`}
                onClick={() => setMgmtTab("problemsets")}
              >
                {t(locale, "mgmtTabProblemsets")}
                <span className="badge">{manageProblemsets.length}</span>
              </button>
              <button
                type="button"
                className={`mgmt-subtab ${mgmtTab === "problems" ? "active" : ""}`}
                onClick={() => setMgmtTab("problems")}
              >
                {t(locale, "mgmtTabProblems")}
                <span className="badge">{problems.length}</span>
              </button>
              {isAdmin && (
                <button
                  type="button"
                  className={`mgmt-subtab ${mgmtTab === "users" ? "active" : ""}`}
                  onClick={() => setMgmtTab("users")}
                >
                  {t(locale, "adminTabUsers")}
                  <span className="badge">{adminUsers.length}</span>
                </button>
              )}
              {isStaff && (
                <>
                  <button
                    type="button"
                    className={`mgmt-subtab ${mgmtTab === "announcements" ? "active" : ""}`}
                    onClick={() => setMgmtTab("announcements")}
                  >
                    📣 {t(locale, "mgmtTabAnnouncements")}
                    <span className="badge">{manageAnnouncements.length}</span>
                  </button>
                  <button
                    type="button"
                    className={`mgmt-subtab ${mgmtTab === "submissions" ? "active" : ""}`}
                    onClick={() => setMgmtTab("submissions")}
                  >
                    📄 {t(locale, "mgmtTabSubmissions")}
                  </button>
                  <button
                    type="button"
                    className={`mgmt-subtab ${mgmtTab === "rankings" ? "active" : ""}`}
                    onClick={() => setMgmtTab("rankings")}
                  >
                    🏆 {t(locale, "mgmtTabMonthlyRanking")}
                  </button>
                </>
              )}
            </div>

            {mgmtTab === "users" ? (
              <section className="panel admin-users-panel">
                <div className="ps-lobby-head">
                  <div>
                    <p className="eyebrow">Admin · RBAC</p>
                    <h2>{t(locale, "adminUsersTitle")}</h2>
                    <p className="muted">{t(locale, "adminUsersDesc")}</p>
                  </div>
                  <button type="button" onClick={() => void loadAdminUsers()} disabled={adminUsersLoading}>
                    ↻ {t(locale, "adminUsersRefresh")}
                  </button>
                </div>
                <div className="admin-users-toolbar">
                  <div className="admin-user-search-wrap">
                    <span className="admin-user-search-icon" aria-hidden="true">🔍</span>
                    <input
                      type="text"
                      className="admin-user-search"
                      placeholder={t(locale, "usersSearchPlaceholder")}
                      value={adminUserSearch}
                      onChange={(e) => setAdminUserSearch(e.target.value)}
                      aria-label={t(locale, "usersSearchPlaceholder")}
                    />
                    {adminUserSearch && (
                      <button
                        type="button"
                        className="admin-user-search-clear"
                        onClick={() => setAdminUserSearch("")}
                        aria-label="Clear"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <select
                    className="ps-filter-select admin-user-role-filter"
                    value={adminRoleFilter}
                    onChange={(e) => setAdminRoleFilter(e.target.value as "all" | UserRole)}
                    aria-label={t(locale, "usersAllRoles")}
                  >
                    <option value="all">{t(locale, "usersAllRoles")}</option>
                    <option value="admin">{t(locale, "roleAdmin")}</option>
                    <option value="ta">{t(locale, "roleTa")}</option>
                    <option value="user">{t(locale, "roleUser")}</option>
                  </select>
                  <span className="admin-user-counter">
                    {t(locale, "usersShowing", { shown: filteredAdminUsers.length, total: adminUsers.length })}
                  </span>
                </div>
                {adminUsersLoading && <p className="muted">{t(locale, "adminUsersLoading")}</p>}
                {adminUsersMsg && (
                  <p className={adminUsersMsg.isError ? "WA" : "AC"}>{adminUsersMsg.text}</p>
                )}
                {!adminUsersLoading && adminUsers.length === 0 ? (
                  <p className="muted">{t(locale, "adminUsersEmpty")}</p>
                ) : !adminUsersLoading && filteredAdminUsers.length === 0 ? (
                  <div className="admin-users-empty">{t(locale, "usersEmptyMatch")}</div>
                ) : (
                  <div className="admin-users-table-wrap">
                    <table className="admin-users-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th className="admin-user-col">{t(locale, "adminTabUsers")}</th>
                          <th>{t(locale, "usersSubmissions")}</th>
                          <th>{t(locale, "usersRole")}</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredAdminUsers.map((u) => (
                          <tr key={u.id}>
                            <td>{u.id}</td>
                            <td className="admin-user-cell">
                              {u.picture ? (
                                <img src={u.picture} alt={u.name} className="auth-avatar" referrerPolicy="no-referrer" />
                              ) : (
                                <span className="user-avatar-fallback">{getInitials(u.name, u.email)}</span>
                              )}
                              <div className="admin-user-lines">
                                <div className="admin-user-line1">
                                  <strong>{u.name || u.username || u.email}</strong>
                                  <span className="admin-user-username">
                                    @{u.username || String(u.email || "").split("@")[0]}
                                  </span>
                                </div>
                                <div className="admin-user-email">{u.email}</div>
                              </div>
                            </td>
                            <td>
                              {u.submission_count !== undefined ? (
                                <span className="user-sub-stats">
                                  {u.submission_count}{" "}
                                  <span className="muted">
                                    / <strong className="AC">{u.ac_count || 0}</strong> {t(locale, "usersAc")}
                                  </span>
                                </span>
                              ) : "—"}
                            </td>
                            <td>
                              <div className="admin-user-role-cell">
                                <span className={`role-badge role-badge-${u.role}`}>{u.role}</span>
                                <select
                                  className="ps-filter-select"
                                  value={u.role}
                                  disabled={!isAdmin || u.id === authUser?.id}
                                  onChange={(e) => void handleChangeUserRole(u, e.target.value as UserRole)}
                                >
                                  <option value="user">{t(locale, "roleUser")}</option>
                                  <option value="ta">{t(locale, "roleTa")}</option>
                                  <option value="admin">{t(locale, "roleAdmin")}</option>
                                </select>
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="admin-user-action"
                                onClick={() => handleViewUserSubmissions(u)}
                              >
                                📄 {t(locale, "usersViewSubmissions")}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ) : mgmtTab === "announcements" ? (
              <section className="panel announcements-manage-panel">
                <div className="ps-lobby-head">
                  <div>
                    <p className="eyebrow">Management · Markdown</p>
                    <h2>{t(locale, "mgmtTabAnnouncements")}</h2>
                  </div>
                  <button type="button" onClick={startNewAnnouncement}>+ {t(locale, "announcementNew")}</button>
                </div>
                <form onSubmit={handleSaveAnnouncement} className="announcement-editor">
                  <label className="field-label">{t(locale, "announcementTitle")}</label>
                  <input
                    type="text"
                    value={announcementTitle}
                    onChange={(e) => setAnnouncementTitle(e.target.value)}
                    placeholder={t(locale, "announcementTitle")}
                    required
                  />
                  <div className="announcement-options">
                    <label>
                      <input
                        type="checkbox"
                        checked={announcementPinned}
                        onChange={(e) => setAnnouncementPinned(e.target.checked)}
                      />
                      {" "}{t(locale, "announcementPinnedLabel")}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={announcementPublished}
                        onChange={(e) => setAnnouncementPublished(e.target.checked)}
                      />
                      {" "}{t(locale, "announcementPublishedLabel")}
                    </label>
                    <label className="md-file-label">
                      📂 {t(locale, "announcementLoadMd")}
                      <input
                        type="file"
                        accept=".md,text/markdown,text/plain"
                        onChange={(e) => void handleLoadAnnouncementMd(e)}
                      />
                    </label>
                  </div>
                  <div className="announcement-mode-row">
                    <span className="field-label">{t(locale, "announcementContent")}</span>
                    <div className="announcement-mode-btns">
                      {(["edit", "split", "preview"] as AnnouncementEditorMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`announcement-mode-btn ${announcementMode === mode ? "active" : ""}`}
                          onClick={() => setAnnouncementMode(mode)}
                        >
                          {mode === "edit"
                            ? t(locale, "announcementEditMode")
                            : mode === "split"
                              ? t(locale, "announcementSplitMode")
                              : t(locale, "announcementPreviewMode")}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={`announcement-editor-body mode-${announcementMode}`}>
                    {announcementMode !== "preview" && (
                      <textarea
                        className="announcement-textarea"
                        value={announcementContent}
                        onChange={(e) => setAnnouncementContent(e.target.value)}
                        placeholder="# Markdown..."
                        rows={12}
                      />
                    )}
                    {announcementMode !== "edit" && (
                      <div className="announcement-preview">
                        <Markdown content={announcementContent} />
                      </div>
                    )}
                  </div>
                  {announcementMsg && (
                    <p className={announcementMsg.isError ? "form-error" : "form-success"}>{announcementMsg.text}</p>
                  )}
                  <div className="announcement-editor-actions">
                    <button type="submit" disabled={announcementSaving}>
                      {announcementSaving
                        ? t(locale, "loading")
                        : announcementEditingId
                          ? t(locale, "announcementUpdate")
                          : t(locale, "announcementCreate")}
                    </button>
                    {announcementEditingId && (
                      <button type="button" className="modal-secondary" onClick={startNewAnnouncement}>
                        {t(locale, "close")}
                      </button>
                    )}
                  </div>
                </form>
                <div className="announcement-manage-list">
                  <h3>{t(locale, "announcementsTitle")} ({manageAnnouncements.length})</h3>
                  {manageAnnouncements.length === 0 ? (
                    <p className="muted">{t(locale, "announcementsEmpty")}</p>
                  ) : (
                    manageAnnouncements.map((a) => (
                      <div key={a.id} className={`announcement-manage-row ${a.is_pinned ? "pinned" : ""}`}>
                        <div>
                          <strong>{a.title}</strong>
                          <span className="announcement-manage-badges">
                            {a.is_pinned && <span className="badge">{t(locale, "announcementPinned")}</span>}
                            <span className={`badge ${a.is_published ? "AC" : "muted"}`}>
                              {a.is_published ? t(locale, "announcementPublished") : t(locale, "announcementDraft")}
                            </span>
                            <span className="submission-meta">{formatSchedule(locale, a.created_at)}</span>
                          </span>
                        </div>
                        <div className="announcement-manage-actions">
                          <button type="button" className="modal-secondary" onClick={() => startEditAnnouncement(a)}>
                            {t(locale, "announcementEdit")}
                          </button>
                          <button type="button" className="danger-btn" onClick={() => void handleDeleteAnnouncement(a)}>
                            {t(locale, "announcementDelete")}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            ) : mgmtTab === "submissions" ? (
              <section className="panel staff-submissions-panel">
                <div className="ps-lobby-head">
                  <div>
                    <p className="eyebrow">Management · Staff only</p>
                    <h2>{t(locale, "staffSubTitle")}</h2>
                    <p className="muted">{t(locale, "staffSubDesc")}</p>
                  </div>
                  <button type="button" onClick={() => void loadStaffSubmissions(1)} disabled={staffSubsLoading}>
                    ↻ {t(locale, "staffSubRefresh")}
                  </button>
                </div>
                <div className="staff-filters">
                  <input
                    type="text"
                    placeholder={t(locale, "staffSubUsername")}
                    value={staffSubUsername}
                    onChange={(e) => setStaffSubUsername(e.target.value)}
                  />
                  <select value={staffSubProblem} onChange={(e) => setStaffSubProblem(e.target.value)}>
                    <option value="">{t(locale, "staffSubAll")} · {t(locale, "staffSubProblem")}</option>
                    {problems.map((p) => <option key={p.id} value={p.id}>{p.id}</option>)}
                  </select>
                  <select value={staffSubSet} onChange={(e) => setStaffSubSet(e.target.value)}>
                    <option value="">{t(locale, "staffSubAll")} · {t(locale, "staffSubSet")}</option>
                    {(manageProblemsets.length ? manageProblemsets : problemsets).map((ps) => (
                      <option key={ps.id} value={ps.id}>{ps.title || ps.id}</option>
                    ))}
                  </select>
                  <select value={staffSubVerdict} onChange={(e) => setStaffSubVerdict(e.target.value)}>
                    <option value="">{t(locale, "staffSubAll")} · {t(locale, "staffSubVerdict")}</option>
                    {(["AC", "WA", "TLE", "RE", "CE"] as Verdict[]).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                  <select value={staffSubLanguage} onChange={(e) => setStaffSubLanguage(e.target.value)}>
                    <option value="">{t(locale, "staffSubAll")} · {t(locale, "staffSubLanguage")}</option>
                    {(["cpp", "c", "python"] as Language[]).map((lang) => (
                      <option key={lang} value={lang}>{lang}</option>
                    ))}
                  </select>
                  <input
                    type="month"
                    value={staffSubMonth}
                    onChange={(e) => setStaffSubMonth(e.target.value)}
                    title={t(locale, "staffSubMonth")}
                  />
                  <button type="button" onClick={() => void loadStaffSubmissions(1)}>
                    {t(locale, "staffSubRefresh")}
                  </button>
                </div>
                <div className="staff-export-bar">
                  <label>
                    <input
                      type="checkbox"
                      checked={staffSubOnlyAc}
                      onChange={(e) => setStaffSubOnlyAc(e.target.checked)}
                    />
                    {" "}{t(locale, "staffSubOnlyAc")}
                  </label>
                  <a
                    className="staff-zip-link"
                    href={staffDownloadUrl("/api/management/submissions/export-zip", {
                      problem_set_id: staffSubSet,
                      problem_id: staffSubProblem,
                      month: staffSubMonth,
                      only_ac: staffSubOnlyAc,
                    })}
                  >
                    ⬇ {t(locale, "staffSubExportZip")} (submission_problem_set.zip)
                  </a>
                </div>
                {staffSubsMsg && <p className={staffSubsMsg.isError ? "WA" : "AC"}>{staffSubsMsg.text}</p>}
                {staffSubsLoading ? (
                  <p className="muted">{t(locale, "loading")}</p>
                ) : staffSubs.length === 0 ? (
                  <p className="muted">{t(locale, "staffSubEmpty")}</p>
                ) : (
                  <>
                    <div className="table-scroll">
                      <table className="staff-sub-table">
                        <thead>
                          <tr>
                            <th>User</th>
                            <th>{t(locale, "staffSubProblem")}</th>
                            <th>{t(locale, "staffSubSet")}</th>
                            <th>{t(locale, "staffSubVerdict")}</th>
                            <th>{t(locale, "staffSubLanguage")}</th>
                            <th>{t(locale, "staffSubMonth")}</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {staffSubs.map((s) => (
                            <tr key={`${s.problem_id}-${s.id}`}>
                              <td>
                                <div className="ranking-user-main">{s.display_name || s.username}</div>
                                <div className="ranking-user-sub">@{s.username}</div>
                              </td>
                              <td>{s.problem_id}</td>
                              <td>{s.problemset_id || "—"}</td>
                              <td><span className={`verdict ${s.overall}`}>{s.overall}</span></td>
                              <td>{s.language}</td>
                              <td>{s.created_at ? formatDate(locale, s.created_at) : "—"}</td>
                              <td className="staff-sub-actions">
                                <button
                                  type="button"
                                  className="modal-secondary"
                                  onClick={() => void handleOpenStaffSubmissionCode(s)}
                                >
                                  {t(locale, "staffSubViewCode")}
                                </button>
                                <a
                                  className="staff-zip-link"
                                  href={staffDownloadUrl(
                                    `/api/management/submissions/${encodeURIComponent(s.id)}/download`,
                                    { problem_id: s.problem_id },
                                  )}
                                >
                                  ⬇ {t(locale, "staffSubDownload")}
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="staff-pagination">
                      <span>{t(locale, "staffSubShowing", { total: staffSubsTotal, page: staffSubsPage, pages: staffSubsPages })}</span>
                      <div>
                        <button
                          type="button"
                          className="modal-secondary"
                          disabled={staffSubsPage <= 1}
                          onClick={() => void loadStaffSubmissions(staffSubsPage - 1)}
                        >
                          ← {t(locale, "staffSubPrev")}
                        </button>
                        <button
                          type="button"
                          className="modal-secondary"
                          disabled={staffSubsPage >= staffSubsPages}
                          onClick={() => void loadStaffSubmissions(staffSubsPage + 1)}
                        >
                          {t(locale, "staffSubNext")} →
                        </button>
                      </div>
                    </div>
                    <div className="ps-solvers-panel">
                      <h3>{t(locale, "staffSubSolvedBy")}</h3>
                      {Object.keys(staffSubSetSolvers?.solvers || {}).length > 0 ? (
                        <div className="ps-solvers-grid">
                          {Object.entries(staffSubSetSolvers!.solvers).map(([pid, list]) => (
                            <div key={pid} className="ps-solvers-card">
                              <strong>{pid}</strong>
                              <span className="badge">{list.length}</span>
                              {list.length === 0 ? (
                                <p className="muted">{t(locale, "staffSubNoSolvers")}</p>
                              ) : (
                                <ul>
                                  {list.map((s) => (
                                    <li key={s.user_id}>@{s.username}</li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (() => {
                        const solvedMap = new Map<string, Set<string>>();
                        for (const s of staffSubs) {
                          if (s.overall !== "AC") continue;
                          if (!solvedMap.has(s.problem_id)) solvedMap.set(s.problem_id, new Set());
                          solvedMap.get(s.problem_id)!.add(s.username);
                        }
                        if (solvedMap.size === 0) return <p className="muted">{t(locale, "staffSubNoSolvers")}</p>;
                        return (
                          <div className="ps-solvers-grid">
                            {Array.from(solvedMap.entries()).map(([pid, names]) => (
                              <div key={pid} className="ps-solvers-card">
                                <strong>{pid}</strong>
                                <span className="badge">{names.size}</span>
                                <ul>{Array.from(names).map((name) => <li key={name}>@{name}</li>)}</ul>
                              </div>
                            ))}
                          </div>
                        );
                      })()}
                    </div>
                  </>
                )}
              </section>
            ) : mgmtTab === "rankings" ? (
              <section className="panel monthly-rank-panel">
                <div className="ps-lobby-head">
                  <div>
                    <p className="eyebrow">Management · Analytics</p>
                    <h2>{t(locale, "monthlyRankTitle")}</h2>
                    <p className="muted">{t(locale, "monthlyRankDesc")}</p>
                  </div>
                  <div className="monthly-rank-controls">
                    <label className="field-label">{t(locale, "monthlyRankMonth")}</label>
                    <input
                      type="month"
                      value={rankingMonth}
                      onChange={(e) => setRankingMonth(e.target.value)}
                    />
                    <button type="button" onClick={() => void loadMonthlyRanking()} disabled={monthlyRankingLoading}>
                      ↻ {t(locale, "staffSubRefresh")}
                    </button>
                  </div>
                </div>
                {monthlyRankingMsg && <p className="WA">{monthlyRankingMsg.text}</p>}
                {monthlyRankingLoading ? (
                  <p className="muted">{t(locale, "loading")}</p>
                ) : !monthlyRanking || monthlyRanking.rankings.length === 0 ? (
                  <p className="muted">{t(locale, "monthlyRankEmpty")}</p>
                ) : (
                  <>
                    <h3>{t(locale, "monthlyRankChartTitle")} · {monthlyRanking.month}</h3>
                    <div className="monthly-chart-wrap">
                      <ResponsiveContainer width="100%" height={320}>
                        <BarChart data={monthlyRanking.rankings} margin={{ top: 12, right: 16, left: 0, bottom: 8 }}>
                          <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                          <XAxis dataKey="username" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Legend />
                          <Bar dataKey="total_submissions" name={t(locale, "monthlyRankTotalSubs")} fill="#5b9dff" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="total_ac" name={t(locale, "monthlyRankTotalAc")} fill="#34d399" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="table-scroll">
                      <table className="monthly-rank-table">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>{t(locale, "monthlyRankUser")}</th>
                            <th>{t(locale, "monthlyRankTotalSubs")}</th>
                            <th>{t(locale, "monthlyRankTotalAc")}</th>
                            <th>{t(locale, "monthlyRankUniqueAc")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {monthlyRanking.rankings.map((row) => (
                            <tr key={row.user_id}>
                              <td>{row.rank}</td>
                              <td>
                                <div className="ranking-user-main">{row.display_name || row.username}</div>
                                <div className="ranking-user-sub">@{row.username} · {row.email}</div>
                              </td>
                              <td>{row.total_submissions}</td>
                              <td><strong className="AC">{row.total_ac}</strong></td>
                              <td>{row.unique_ac_problems}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            ) : mgmtTab === "problemsets" ? (
              <>
                <section className="panel">
                  <p className="eyebrow">Management · Problemsets</p>
                  <h2>{t(locale, "createProblemset")}</h2>
                  <p className="muted" style={{ marginBottom: 14 }}>
                    {t(locale, "createProblemsetDesc")}
                  </p>
                  <form onSubmit={handleCreateProblemset}>
                    <input
                      type="text"
                      placeholder={t(locale, "problemsetTitlePlaceholder")}
                      value={newPsTitle}
                      onChange={(e) => setNewPsTitle(e.target.value)}
                      required
                    />
                    <input
                      type="text"
                      placeholder={t(locale, "problemsetIdPlaceholder")}
                      value={newPsId}
                      onChange={(e) => setNewPsId(e.target.value)}
                    />
                    <div className="ps-form-row">
                      <div>
                        <label className="field-label">{t(locale, "problemsetDateTimeLabel")}</label>
                        <input
                          type="datetime-local"
                          value={newPsDateTime}
                          onChange={(e) => setNewPsDateTime(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label">{t(locale, "problemsetEndTimeLabel")}</label>
                        <input
                          type="datetime-local"
                          value={newPsEndTime}
                          onChange={(e) => setNewPsEndTime(e.target.value)}
                        />
                      </div>
                    </div>
                    <label className="field-label">{t(locale, "problemsetTagsLabel")}</label>
                    <input
                      type="text"
                      placeholder={t(locale, "problemsetTagsPlaceholder")}
                      value={newPsTags}
                      onChange={(e) => setNewPsTags(e.target.value)}
                    />
                    <div className="ps-form-row">
                      <div>
                        <label className="field-label">{t(locale, "problemsetStatusLabel")}</label>
                        <select
                          value={newPsStatus}
                          onChange={(e) => setNewPsStatus(e.target.value as ProblemsetStatus)}
                        >
                          {PROBLEMSET_STATUSES.map((st) => (
                            <option key={st} value={st}>{getStatusLabel(locale, st)}</option>
                          ))}
                        </select>
                        <p className="muted ps-status-hint">{t(locale, "statusAutoHint")}</p>
                      </div>
                      <div>
                        <label className="field-label">{t(locale, "problemsetPasswordLabel")}</label>
                        <input
                          type="password"
                          placeholder={t(locale, "problemsetPasswordPlaceholder")}
                          value={newPsPassword}
                          onChange={(e) => setNewPsPassword(e.target.value)}
                        />
                      </div>
                    </div>
                    <label className="field-label">{t(locale, "problemsetAssignProblems")}</label>
                    <div className="ps-problem-picker">
                      {problems.length === 0 ? (
                        <p className="muted" style={{ margin: 0 }}>{t(locale, "noProblems")}</p>
                      ) : (
                        problems.map((p) => (
                          <label key={p.id} className="checkbox-row ps-picker-item">
                            <input
                              type="checkbox"
                              checked={newPsProblemIds.includes(p.id)}
                              onChange={() => toggleProblemIdInList(newPsProblemIds, p.id, setNewPsProblemIds)}
                            />
                            <span>{p.id} - {p.title}</span>
                          </label>
                        ))
                      )}
                    </div>
                    <button type="submit">{t(locale, "createProblemsetBtn")}</button>
                  </form>
                  {psMsg && <p className={psMsg.isError ? "WA" : "AC"}>{psMsg.text}</p>}
                </section>

                <section className="panel">
                  <div className="panel-header-row">
                    <div>
                      <p className="eyebrow">Management · Problemsets</p>
                      <h2>{t(locale, "manageProblemsets")}</h2>
                    </div>
                    <span className="badge">{t(locale, "problemsetsCount", { count: manageProblemsets.length })}</span>
                  </div>
                  <p className="muted" style={{ marginBottom: 12 }}>{t(locale, "manageProblemsetsDesc")}</p>
                  <div className="management-list">
                    {manageProblemsets.length === 0 ? (
                      <p className="muted">{t(locale, "problemsetsEmpty")}</p>
                    ) : (
                      manageProblemsets.map((ps) => (
                        <div
                          key={ps.id}
                          className={`problem-item ${editingPsId === ps.id ? "active" : ""}`}
                          onClick={() => handleSelectProblemsetForEdit(ps)}
                        >
                          <div className="ps-mgmt-item-title">
                            <span>{ps.title}</span>
                            <div className="ps-mgmt-item-badges">
                              <span className={`ps-status ps-status-${ps.status}`}>
                                {getStatusLabel(locale, ps.status)}
                              </span>
                              {ps.has_password && <span className="ps-lock-badge">🔒</span>}
                            </div>
                          </div>
                          <span className="badge">{t(locale, "problemsCount", { count: ps.problem_count })}</span>
                        </div>
                      ))
                    )}
                  </div>

                  {editingPsId && (
                    <div className="edit-problem-block" style={{ marginTop: 16 }}>
                      <p className="eyebrow">{t(locale, "editProblemset")} ({editingPsId})</p>
                      <input
                        type="text"
                        value={editPsTitle}
                        onChange={(e) => setEditPsTitle(e.target.value)}
                        placeholder={t(locale, "problemsetTitlePlaceholder")}
                      />
                      <div className="ps-form-row">
                        <div>
                          <label className="field-label">{t(locale, "problemsetDateTimeLabel")}</label>
                          <input
                            type="datetime-local"
                            value={editPsDateTime}
                            onChange={(e) => setEditPsDateTime(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="field-label">{t(locale, "problemsetEndTimeLabel")}</label>
                          <input
                            type="datetime-local"
                            value={editPsEndTime}
                            onChange={(e) => setEditPsEndTime(e.target.value)}
                          />
                        </div>
                      </div>
                      <label className="field-label">{t(locale, "problemsetTagsLabel")}</label>
                      <input
                        type="text"
                        value={editPsTags}
                        onChange={(e) => setEditPsTags(e.target.value)}
                        placeholder={t(locale, "problemsetTagsPlaceholder")}
                      />
                      <div className="ps-form-row">
                        <div>
                          <label className="field-label">{t(locale, "problemsetStatusLabel")}</label>
                          <select
                            value={editPsStatus}
                            onChange={(e) => setEditPsStatus(e.target.value as ProblemsetStatus)}
                          >
                            {PROBLEMSET_STATUSES.map((st) => (
                              <option key={st} value={st}>{getStatusLabel(locale, st)}</option>
                            ))}
                          </select>
                          <p className="muted ps-status-hint">{t(locale, "statusAutoHint")}</p>
                        </div>
                        <div>
                          <label className="field-label">{t(locale, "problemsetPasswordLabel")}</label>
                          <input
                            type="password"
                            value={editPsPassword}
                            onChange={(e) => {
                              setEditPsPassword(e.target.value);
                              if (e.target.value) setEditPsClearPassword(false);
                            }}
                            placeholder={t(locale, "problemsetNewPasswordPlaceholder")}
                          />
                        </div>
                      </div>
                      {manageProblemsets.find((p) => p.id === editingPsId)?.has_password && (
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={editPsClearPassword}
                            onChange={(e) => {
                              setEditPsClearPassword(e.target.checked);
                              if (e.target.checked) setEditPsPassword("");
                            }}
                          />
                          {t(locale, "problemsetClearPassword")}
                        </label>
                      )}
                      <label className="field-label">{t(locale, "problemsetAssignProblems")}</label>
                      <div className="ps-problem-picker">
                        {problems.length === 0 ? (
                          <p className="muted" style={{ margin: 0 }}>{t(locale, "noProblems")}</p>
                        ) : (
                          problems.map((p) => (
                            <label key={p.id} className="checkbox-row ps-picker-item">
                              <input
                                type="checkbox"
                                checked={editPsProblemIds.includes(p.id)}
                                onChange={() => toggleProblemIdInList(editPsProblemIds, p.id, setEditPsProblemIds)}
                              />
                              <span>{p.id} - {p.title}</span>
                            </label>
                          ))
                        )}
                      </div>
                      <div className="ps-edit-actions">
                        <button type="button" onClick={() => void handleUpdateProblemset()}>
                          {t(locale, "saveChanges")}
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={() => {
                            const target = manageProblemsets.find((p) => p.id === editingPsId);
                            if (target) void handleDeleteProblemset(target);
                          }}
                        >
                          {t(locale, "deleteProblemsetBtn")}
                        </button>
                      </div>
                      {editPsMsg && <p className={editPsMsg.isError ? "WA" : "AC"}>{editPsMsg.text}</p>}
                    </div>
                  )}
                </section>
              </>
            ) : (
              <>
            <section className="panel">
              <p className="eyebrow">Management</p>
              <h2>{t(locale, "addProblem")}</h2>
              <p className="muted" style={{ marginBottom: 14 }}>
                {t(locale, "addProblemDesc")}
              </p>
              <form onSubmit={handleUploadSubmit}>
                <input
                  type="text"
                  placeholder={t(locale, "problemIdPlaceholder")}
                  value={problemId}
                  onChange={(e) => setProblemId(e.target.value)}
                  required
                />
                <input
                  type="text"
                  placeholder={t(locale, "titlePlaceholder")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
                <label className="field-label">{t(locale, "assignToProblemsetOptional")}</label>
                <select
                  value={newProblemProblemsetId}
                  onChange={(e) => setNewProblemProblemsetId(e.target.value)}
                >
                  <option value="">{t(locale, "noProblemsetAssigned")}</option>
                  {manageProblemsets.map((ps) => (
                    <option key={ps.id} value={ps.id}>{ps.title}</option>
                  ))}
                </select>
                <textarea
                  rows={5}
                  placeholder={t(locale, "statementPlaceholder")}
                  value={statement}
                  onChange={(e) => setStatement(e.target.value)}
                />
                <label className="field-label">{t(locale, "testsZip")}</label>
                <input
                  type="file"
                  accept=".zip"
                  onChange={(e) => setZipFile(e.target.files?.[0] ?? null)}
                  required
                />
                <label className="field-label">{t(locale, "imagesOptional")}</label>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => setImageFiles(Array.from(e.target.files || []))}
                />
                {imageFiles.length > 0 && <p className="muted">{t(locale, "selectedImages", { count: imageFiles.length })}</p>}
                <label className="field-label">{t(locale, "pdfsOptional")}</label>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  multiple
                  onChange={(e) => setPdfFiles(Array.from(e.target.files || []))}
                />
                {pdfFiles.length > 0 && <p className="muted">{t(locale, "selectedPdfs", { count: pdfFiles.length })}</p>}
                <button type="submit">{t(locale, "uploadProblem")}</button>
              </form>
              {uploadMsg && <p className={uploadMsg.isError ? "WA" : "AC"}>{uploadMsg.text}</p>}

              <hr />

              <div className="bulk-import-card">
                <p className="eyebrow">Management · Batch</p>
                <h3>{t(locale, "bulkImportTitle")}</h3>
                <p className="muted" style={{ marginTop: 0, marginBottom: 10 }}>
                  {t(locale, "bulkImportDesc")}
                </p>
                <form onSubmit={handleBulkImportSubmit}>
                  <label className="field-label">{t(locale, "bulkBundleLabel")}</label>
                  <input
                    type="file"
                    accept=".zip"
                    onChange={(e) => setBulkZipFile(e.target.files?.[0] ?? null)}
                    required
                  />
                  <label className="field-label">{t(locale, "assignToProblemsetOptional")}</label>
                  <select
                    value={bulkProblemsetId}
                    onChange={(e) => setBulkProblemsetId(e.target.value)}
                  >
                    <option value="">{t(locale, "noProblemsetAssigned")}</option>
                    {manageProblemsets.map((ps) => (
                      <option key={ps.id} value={ps.id}>{ps.title}</option>
                    ))}
                  </select>
                  <label className="field-label">{t(locale, "bulkCreatePsLabel")}</label>
                  <input
                    type="text"
                    placeholder={t(locale, "bulkCreatePsPlaceholder")}
                    value={bulkCreatePsTitle}
                    onChange={(e) => setBulkCreatePsTitle(e.target.value)}
                  />
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={bulkOverwrite}
                      onChange={(e) => setBulkOverwrite(e.target.checked)}
                    />
                    {t(locale, "bulkOverwriteLabel")}
                  </label>
                  <label className="checkbox-row" style={{ opacity: bulkOverwrite ? 1 : 0.55 }}>
                    <input
                      type="checkbox"
                      checked={bulkPreserveSubs}
                      disabled={!bulkOverwrite}
                      onChange={(e) => setBulkPreserveSubs(e.target.checked)}
                    />
                    {t(locale, "bulkPreserveSubsLabel")}
                  </label>
                  <button type="submit" disabled={!bulkZipFile || bulkImporting}>
                    {bulkImporting ? t(locale, "bulkImporting") : t(locale, "bulkImportBtn")}
                  </button>
                </form>

                {bulkError && <p className="WA">{bulkError}</p>}

                {bulkResult && (
                  <div className="bulk-result-box">
                    <div className="bulk-result-summary">
                      <span className="AC">{t(locale, "bulkImportedCount", { count: bulkResult.imported.length })}</span>
                      <span className="TLE">{t(locale, "bulkSkippedCount", { count: bulkResult.skipped.length })}</span>
                      <span className="WA">{t(locale, "bulkFailedCount", { count: bulkResult.failed.length })}</span>
                    </div>
                    {bulkResult.problemset_title && (
                      <p className="muted" style={{ margin: "6px 0" }}>
                        {t(locale, "bulkAssignedToPs", { title: bulkResult.problemset_title })}
                      </p>
                    )}
                    {bulkResult.imported.length > 0 && (
                      <div className="bulk-result-list">
                        {bulkResult.imported.map((item) => (
                          <div key={item.id} className="bulk-result-row">
                            <span className="AC">✓ {item.id} — {item.title}</span>
                            <span className="submission-meta">
                              {item.test_count} tests · {item.pdf_count} PDF · {item.image_count} IMG
                              {item.overwritten ? ` · ${t(locale, "bulkOverwrittenTag")}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {bulkResult.skipped.length > 0 && (
                      <div className="bulk-result-list">
                        {bulkResult.skipped.map((s, idx) => (
                          <div key={`skip-${idx}`} className="bulk-result-row">
                            <span className="TLE">⊘ {s.folder}</span>
                            <span className="submission-meta">{s.reason}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {bulkResult.failed.length > 0 && (
                      <div className="bulk-result-list">
                        {bulkResult.failed.map((f, idx) => (
                          <div key={`fail-${idx}`} className="bulk-result-row">
                            <span className="WA">✕ {f.folder}</span>
                            <span className="submission-meta">{f.reason}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-header-row">
                <div>
                  <p className="eyebrow">Management</p>
                  <h2>{t(locale, "manageProblems")}</h2>
                </div>
                <span className="badge">{t(locale, "problemsCount", { count: problems.length })}</span>
              </div>
              <p className="muted" style={{ marginBottom: 12 }}>{t(locale, "manageDesc")}</p>
              <div className="management-list">
                {problems.length === 0 ? (
                  <p className="muted">{t(locale, "noProblems")}</p>
                ) : (
                  problems.map((p) => (
                    <div
                      key={p.id}
                      className={`problem-item ${selectedProblem?.id === p.id ? "active" : ""}`}
                      onClick={() => void handleSelectProblemInManagement(p.id)}
                    >
                      <span>{p.id} - {p.title}</span>
                      <span className="badge">{t(locale, "testsCount", { count: p.test_count })}</span>
                    </div>
                  ))
                )}
              </div>

              {selectedProblem && (
                <div style={{ marginTop: 16 }}>
                  <hr />
                  <h3>{t(locale, "selected", { id: selectedProblem.id, title: selectedProblem.title })}</h3>
                  <div className="edit-problem-block">
                    <p className="eyebrow">{t(locale, "editProblem")}</p>
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder={t(locale, "titlePlaceholder")}
                    />
                    <textarea
                      rows={4}
                      value={editStatement}
                      onChange={(e) => setEditStatement(e.target.value)}
                      placeholder={t(locale, "statementPlaceholder")}
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveProblem()}
                      disabled={!editingProblemId}
                    >
                      {t(locale, "saveChanges")}
                    </button>
                    {editMsg && <p className={editMsg.isError ? "WA" : "AC"}>{editMsg.text}</p>}
                  </div>

                  <div className="problem-images-block">
                    <div className="problem-images-header">
                      <strong>{t(locale, "testsManagement")}</strong>
                    </div>
                    <input
                      type="file"
                      accept=".zip,.in,.out"
                      multiple
                      onChange={(e) => setTestFiles(Array.from(e.target.files || []))}
                    />
                    <p className="muted" style={{ marginTop: 6 }}>{t(locale, "testFilesHint")}</p>
                    {testFiles.length > 0 && (
                      <p className="muted">{t(locale, "selectedFiles", { count: testFiles.length })}</p>
                    )}
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={replaceTests}
                        onChange={(e) => setReplaceTests(e.target.checked)}
                      />
                      {t(locale, "replaceTests")}
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleUploadTestsForSelected()}
                      disabled={testFiles.length === 0 || uploadingTests}
                    >
                      {uploadingTests ? t(locale, "uploadingTests") : t(locale, "uploadTests")}
                    </button>
                  </div>

                  <div className="problem-images-block">
                    <div className="problem-images-header">
                      <strong>{t(locale, "problemImages")}</strong>
                      <label className={`upload-images-btn ${uploadingImages ? "disabled" : ""}`}>
                        {uploadingImages ? t(locale, "uploading") : t(locale, "addImage")}
                        <input type="file" accept="image/*" multiple onChange={handleUploadImagesForSelected} disabled={uploadingImages} hidden />
                      </label>
                    </div>
                    {selectedProblem.images && selectedProblem.images.length > 0 ? (
                      <div className="asset-list">
                        {selectedProblem.images.map((img) => (
                          <a key={img.url} href={img.url} target="_blank" rel="noreferrer" className="pdf-item">
                            <span className="pdf-icon img-icon">IMG</span>
                            <span className="pdf-name">{img.name}</span>
                          </a>
                        ))}
                      </div>
                    ) : <p className="muted">{t(locale, "noImage")}</p>}
                  </div>

                  <div className="problem-images-block">
                    <div className="problem-images-header">
                      <strong>{t(locale, "pdfDocs")}</strong>
                      <label className={`upload-images-btn ${uploadingPdfs ? "disabled" : ""}`}>
                        {uploadingPdfs ? t(locale, "uploading") : t(locale, "addPdf")}
                        <input type="file" accept="application/pdf,.pdf" multiple onChange={handleUploadPdfsForSelected} disabled={uploadingPdfs} hidden />
                      </label>
                    </div>
                    {selectedProblem.pdfs && selectedProblem.pdfs.length > 0 ? (
                      <div className="asset-list">
                        {selectedProblem.pdfs.map((pdf) => (
                          <a key={pdf.url} href={pdf.url} target="_blank" rel="noreferrer" className="pdf-item">
                            <span className="pdf-icon">PDF</span>
                            <span className="pdf-name">{pdf.name}</span>
                          </a>
                        ))}
                      </div>
                    ) : <p className="muted">{t(locale, "noPdf")}</p>}
                  </div>
                </div>
              )}
            </section>
              </>
            )}
          </>
        )}
      </main>

      {passwordModalTarget && (
        <div className="modal-backdrop" onClick={() => setPasswordModalTarget(null)}>
          <div className="submission-modal ps-password-modal" onClick={(e) => e.stopPropagation()}>
            <div className="submission-modal-header">
              <div>
                <p className="eyebrow">🔒 {t(locale, "passwordProtected")}</p>
                <h3>{t(locale, "passwordModalTitle")}</h3>
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => setPasswordModalTarget(null)}
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleUnlockSubmit} className="ps-password-form">
              <p className="muted" style={{ marginTop: 0 }}>
                {t(locale, "passwordModalDesc", { title: passwordModalTarget.title })}
              </p>
              {passwordModalTarget.status === "end_time" && (
                <p className="TLE" style={{ margin: "0 0 8px" }}>
                  {t(locale, "endedLockedNotice")}
                </p>
              )}
              <input
                type="password"
                placeholder={t(locale, "passwordPlaceholder")}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                autoFocus
                required
              />
              {passwordError && <p className="WA" style={{ margin: "0 0 8px" }}>{passwordError}</p>}
              <div className="submission-modal-footer" style={{ padding: "12px 0 0", borderTop: 0, background: "transparent" }}>
                <button
                  type="button"
                  className="modal-secondary"
                  onClick={() => setPasswordModalTarget(null)}
                >
                  {t(locale, "close")}
                </button>
                <button type="submit" disabled={unlocking}>
                  {unlocking ? t(locale, "unlocking") : t(locale, "unlockBtn")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {viewingSubmission && (
        <div className="modal-backdrop" onClick={() => setViewingSubmission(null)}>
          <div className="submission-modal" onClick={(e) => e.stopPropagation()}>
            <div className="submission-modal-header">
              <div>
                <p className="eyebrow">{t(locale, "submissionModalTitle")}</p>
                <h3>
                  <span className={`verdict ${viewingSubmission.overall}`}>{viewingSubmission.overall}</span>
                  <span className="submission-meta"> · {viewingSubmission.language} · {formatDate(locale, viewingSubmission.created_at)}</span>
                </h3>
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => setModalCodeVisible((v) => !v)}
              >
                {modalCodeVisible ? t(locale, "hideCode") : t(locale, "showCode")}
              </button>
              <button type="button" className="modal-close" onClick={() => setViewingSubmission(null)}>✕</button>
            </div>
            {modalCodeVisible ? (
              <CodeViewer code={viewingSubmission.code || ""} language={viewingSubmission.language} />
            ) : (
              <p className="muted" style={{ padding: 16 }}>{t(locale, "codeHidden")}</p>
            )}
            <div className="submission-modal-footer">
              <button type="button" className="modal-secondary" onClick={() => setViewingSubmission(null)}>{t(locale, "close")}</button>
              <button type="button" onClick={handleUseSubmissionCode}>{t(locale, "loadThisCode")}</button>
            </div>
          </div>
        </div>
      )}

      {(staffSubDetail || staffSubDetailLoading) && (
        <div className="modal-backdrop" onClick={() => setStaffSubDetail(null)}>
          <div className="submission-modal" onClick={(e) => e.stopPropagation()}>
            <div className="submission-modal-header">
              <div>
                <p className="eyebrow">{t(locale, "staffSubCodeTitle")}</p>
                <h3>
                  {staffSubDetail ? (
                    <>
                      <span className={`verdict ${staffSubDetail.overall}`}>{staffSubDetail.overall}</span>
                      <span className="submission-meta">
                        {" "}· {staffSubDetail.problem_id} · @{staffSubDetail.username} · {staffSubDetail.language} ·{" "}
                        {formatDate(locale, staffSubDetail.created_at)}
                      </span>
                    </>
                  ) : t(locale, "loading")}
                </h3>
              </div>
              <button type="button" className="modal-close" onClick={() => setStaffSubDetail(null)}>✕</button>
            </div>
            {staffSubDetail ? (
              <CodeViewer
                code={staffSubDetail.code || ""}
                language={(["cpp", "c", "python"] as Language[]).includes(staffSubDetail.language as Language)
                  ? (staffSubDetail.language as Language)
                  : "cpp"}
              />
            ) : (
              <p className="muted" style={{ padding: 16 }}>{t(locale, "loading")}</p>
            )}
            <div className="submission-modal-footer">
              {staffSubDetail && (
                <a
                  className="staff-zip-link"
                  href={staffDownloadUrl(
                    `/api/management/submissions/${encodeURIComponent(staffSubDetail.id)}/download`,
                    { problem_id: staffSubDetail.problem_id },
                  )}
                >
                  ⬇ {t(locale, "staffSubDownload")}
                </a>
              )}
              <button type="button" className="modal-secondary" onClick={() => setStaffSubDetail(null)}>
                {t(locale, "close")}
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="community-section">
        <div className="community-info">
          <p className="eyebrow">{t(locale, "communityTitle")}</p>
          <p className="muted">{t(locale, "communityDesc")}</p>
        </div>
        <a
          href="https://discord.gg/jQzGtQpta"
          target="_blank"
          rel="noopener noreferrer"
          className="discord-link discord-link-large"
        >
          💬 {t(locale, "joinDiscord")} ↗
        </a>
      </footer>
    </div>
  );
}
