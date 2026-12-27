# PROJECT GUIDE — Local OJ

Tài liệu này mô tả cấu trúc và cách hoạt động của dự án **Local OJ** (gộp `local-oj-ui/` và `local-oj/` thành một workspace dùng cá nhân).

## 1. Tổng quan

- Mục tiêu: tạo bài tập + upload bộ test `.zip` + nộp code để chấm tự động (giống CSES cơ bản).
- Kiến trúc:
  - **Frontend** (`local-oj-ui/`): React SPA, gọi API `/api/*`.
  - **Backend** (`local-oj/`): FastAPI phục vụ API + lưu test + biên dịch/chạy code.
  - **Dữ liệu** (`local-oj/oj_data/`): lưu metadata bài, cặp test `.in/.out`, submissions, problemsets và mật khẩu quản lý (`management_password.txt`) trên đĩa; hồ sơ người dùng và **thông báo (announcements)** lưu trong SQLite `oj_data/users.db`.
- **Bảo vệ quản lý & RBAC**: tab **Management / Admin** hiện với `role = admin` hoặc `ta` (xem mọi submission, quản lý thông báo, bảng xếp hạng và export; không đổi role/quản lý bài); `admin` tự cấp cho email trong `ADMIN_EMAILS`. Các endpoint quản lý bài/problemset yêu cầu `role = admin` hoặc token mật khẩu Management (legacy); endpoint staff submissions/rankings/announcements yêu cầu `require_staff` (`admin`/`ta`, `user` → `403`); sub-tab **Users** chỉ dành cho `admin`. `user` thường chỉ xem submission của mình và bảng xếp hạng tổng hợp của problemset.
- **Queue chấm có giới hạn**: chỉ chấm 1 submission tại một thời điểm (có thể đặt 2 qua `JUDGE_MAX_CONCURRENT`), các submit đồng loạt xếp hàng thay vì chạy cùng lúc làm treo CPU (máy yếu / 40–60 học sinh nộp cùng lúc).
- **Hỗ trợ `<bits/stdc++.h>` trên macOS**: tự chọn GNU GCC từ Homebrew (`g++-16`, `g++-15`...), hoặc dùng header tương thích `local-oj/compat/bits/stdc++.h` khi chỉ có Apple Clang.
- **Đăng nhập Google OAuth 2.0 + RBAC**: xác thực Google ID token trên FastAPI bằng `google-auth`, lưu user kèm `role` (`user`/`ta`/`admin`) vào SQLite (`oj_data/users.db`), cấp session JWT trong cookie `HttpOnly; Secure; SameSite=Lax`. `/api/submit` và xem lịch sử submission yêu cầu đăng nhập (`401` nếu thiếu/sai); endpoint quản lý & `/api/admin/*` yêu cầu role phù hợp (`403` nếu sai).
- **Community / Discord**: nút "Join Discord" ở topbar + khối Community cuối trang trỏ tới `https://discord.gg/jQzGtQpta` (`target="_blank" rel="noopener noreferrer"`).
- **Announcements & xếp hạng**: thông báo Markdown (SQLite, pinned trước) ngay dưới thanh điều hướng; public problem-set ranking chỉ trả dữ liệu tổng hợp (`AC`/`ATTEMPTED`/`UNSOLVED`, số lần nộp, thời điểm AC cuối, không trả `source_code`); staff (`admin`/`ta`) xem/lọc/export submissions (`.txt`, ZIP trong bộ nhớ), bảng xếp hạng tháng biểu đồ `recharts`, danh sách người AC mỗi bài.

Luồng chính:
1. Người dùng tạo bài và upload file `.zip` chứa test.
2. Backend giải nén, tìm các cặp `*.in` / `*.out` trùng tên, lưu vào `oj_data/<problem_id>/tests/`.
3. Người dùng chọn bài, viết code, bấm Submit.
4. Backend ghi code ra file tạm, biên dịch (C/C++), chạy từng test với input, so sánh output đã chuẩn hoá, trả verdict.

---

## 2. Cấu trúc thư mục (workspace)

```text
full_oj/
├── .gitignore                # cấu hình bỏ qua file tạm/build/venv/.env/oj_data khi push GitHub
├── .env.example              # mẫu biến môi trường (kể cả Google OAuth + JWT)
├── .env                      # (gitignored) secrets thật trên máy/server — KHÔNG commit
├── README.md                 # chạy nhanh
├── PROJECT_GUIDE.md          # tài liệu chi tiết (file này)
├── run.sh                    # chạy 1 lệnh (build frontend nếu cần + start backend)
├── backgroud_img/            # ảnh nền gốc dùng cho slideshow
├── local-oj-ui/              # FRONTEND (React + Vite)
│   ├── index.html
│   ├── package.json
│   ├── vite.config.ts
│   ├── dist/                 # bản build frontend (được backend serve ở single-process mode)
│   ├── public/
│   │   └── bg/               # ảnh nền đã copy để Vite serve (/bg/...)
│   │       ├── icpc_cover.jpeg
│   │       ├── ICPC-contest.png
│   │       ├── icpc-logo.png
│   │       ├── Newsbtye-SOC-11.avif
│   │       └── Your-paragraph-text.png
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── App.css
│       ├── index.css
│       ├── types.ts
│       ├── Markdown.tsx      # render Markdown an toàn (react-markdown + remark-gfm + rehype-sanitize)
│       ├── CodeEditor.tsx    # editor code: syntax highlight, số dòng, shortcut submit, auto-close thông minh
│       ├── CodeViewer.tsx    # xem code submission read-only (dùng lại ở modal staff)
│       ├── Snow.tsx          # hiệu ứng tuyết nền
│       ├── Fireworks.tsx     # pháo hoa khi AC toàn bộ test
│       ├── BackgroundSlideshow.tsx # đổi ảnh nền mỗi 10s (opacity 0.33)
│       └── assets/
└── local-oj/                 # BACKEND (FastAPI)
    ├── app.py
    ├── requirements.txt
    ├── compat/
    │   └── bits/stdc++.h     # header tương thích cho Apple Clang trên macOS
    ├── templates/
    │   └── index.html        # UI cũ (Jinja) dùng trực tiếp qua backend
    └── oj_data/              # dữ liệu bài + test + problemsets + users (tạo lúc chạy, gitignored)
        ├── users.db          # SQLite: users (...) + announcements (id, title, content_md, is_pinned, is_published, author_id, created_at, updated_at)
        ├── management_password.txt  # mật khẩu Management tự sinh (hoặc đặt qua MANAGEMENT_PASSWORD)
        ├── problemsets.json  # danh sách problemset (title, date_time, end_time, tags, status, status_updated_at, hash password, problem_ids)
        └── <problem_id>/
            ├── meta.txt
            ├── statement.txt
            ├── assets/       # ảnh/PDF đính kèm đề bài (nếu có)
            │   ├── figure.png
            │   └── document.pdf
            ├── submissions/  # lịch sử nộp, tách riêng theo problemset
            │   ├── <problemset_id>/  # submission chỉ thuộc problemset này
            │   │   └── <timestamp>.json
            │   ├── unassigned/       # submission khi làm bài ngoài problemset
            │   └── <timestamp>.json  # file cũ của bản trước (vẫn đọc được)
            └── tests/
                ├── 1.in
                ├── 1.out
                └── ...
```

---

## 3. Frontend (`local-oj-ui/`)

### 3.1. Công nghệ / UI dùng gì

- **Framework UI**: React 19 (`react`, `react-dom`).
- **Ngôn ngữ**: TypeScript (`~7.x` trong cấu hình hiện tại).
- **Bundler/dev server**: Vite 8 (`vite`) + plugin `@vitejs/plugin-react`.
- **Lint**: `oxlint`.
- **Syntax highlighting**: `prismjs` (highlight cho C/C++/Python trong editor).
- **Markdown & biểu đồ**: `react-markdown` + `remark-gfm` + `rehype-sanitize` (render thông báo Markdown, chặn XSS); `recharts` (biểu đồ cột bảng xếp hạng tháng).
- **Styling**: CSS thuần (`src/App.css`, `src/index.css`), không dùng UI library.
- **Kiểu giao diện**: 1 trang (single-page) với 2 tab nội dung: **Gym** (danh sách bài + đề + code + submit/kết quả + submissions + dấu ✓ bài đã AC + tab **Ranking** của problemset) và **Management / Admin** (hiện với `admin`/`ta`; sub-tab **Problemsets**, **Problems**, **Users** [admin-only], **Announcements**, **Submissions**, **Monthly Ranking**). Ngay dưới thanh Gym/Management là khối **Announcements** công khai (pinned trước). Có **dark/light theme**, **hiệu ứng tuyết** bật/tắt, **background slideshow** (đổi ảnh mỗi 10s, opacity 0.33) và **pháo hoa** khi pass hết test.
- **Xác thực & cộng đồng**: topbar có nút **Sign in with Google** (chuyển tới `GET /api/auth/google/login`), trạng thái loading/error, và khi đã đăng nhập hiển thị avatar + tên + nút **Log out**; có nút **Join Discord** trên topbar và khối Community cuối trang (`https://discord.gg/jQzGtQpta`, `target="_blank" rel="noopener noreferrer"`).

### 3.2. Chạy frontend bằng công cụ gì

Cài dependency và chạy dev server:

```bash
cd local-oj-ui
npm install
npm run dev
```

Các script (trong `package.json`):
- `npm run dev` — chạy Vite dev server (mặc định `http://localhost:5173`).
- `npm run build` — type-check (`tsc -b`) rồi build production.
- `npm run preview` — preview bản build.
- `npm run lint` — chạy oxlint.

### 3.3. Cấu hình quan trọng

`vite.config.ts` cấu hình proxy:
- Mọi request tới `/api/*` từ frontend dev server được proxy sang `http://127.0.0.1:8000` (backend FastAPI).
- Nhờ vậy frontend gọi `fetch("/api/...")` mà không cần cấu hình CORS trong dev.

### 3.4. Các file chính và vai trò

- `src/main.tsx`: entry point, mount React vào `#root`, import `App`.
- `src/App.tsx`: toàn bộ logic UI + gọi API (state, 2 tab Gym/Management, form upload, submit, lịch sử submission, theme/snow/fireworks).
- `src/CodeEditor.tsx`: editor code (overlay highlight bằng Prism + textarea + cột số dòng đồng bộ cuộn), hỗ trợ `Tab` / `Shift+Tab` (thụt/bỏ thụt cả đoạn), auto-indent, tự đóng cặp ngoặc/quote `( )`, `[ ]`, `{ }`, `< >`, `' '`, `" "` (smart auto-close), xoá cặp rỗng bằng Backspace, Enter tách dòng giữa ngoặc, autocomplete popup (identifier/member access + `Ctrl/Cmd+Space`, `↑/↓`, `Enter/Tab`, `Esc`), không chặn IME/Undo-Redo, `Alt + Enter` / `Cmd + Enter` (macOS) để submit.
- `src/CodeViewer.tsx`: xem code submission dạng read-only có highlight Prism + line numbers (dùng lại trong modal xem code staff).
- `src/Markdown.tsx`: render nội dung Markdown đã sanitize (`rehype-sanitize` default schema + `remark-gfm`), dùng cho thông báo công khai và live preview trong editor.
- `src/Snow.tsx`: hiệu ứng tuyết canvas (có thể bật/tắt).
- `src/Fireworks.tsx`: canvas pháo hoa chúc mừng khi `overall === "AC"` và mọi test đều AC (tự tắt sau ~4.5s).
- `src/BackgroundSlideshow.tsx`: nền fixed gồm 5 ảnh trong `public/bg/`, đổi ảnh mỗi 10s với transition mờ dần, hiển thị opacity `0.33`.
- `src/types.ts`: định nghĩa type dùng chung với response/request phía UI.
- `src/i18n.ts`: dictionary + helper đa ngôn ngữ (`vi` / `en` / `zh-TW`), hàm `t(locale, key, vars?)` và `formatDate()`.
- `src/App.css`: style cho layout 2 tab, dark/light theme, bộ chọn ngôn ngữ, bảng kết quả, màu verdict, editor highlight, gallery ảnh/PDF (bấm "Xem" mới preview), danh sách submission, banner chúc mừng, background slideshow.
- `src/index.css`: base reset nhỏ cho trang.
- `public/bg/`: ảnh nền được copy từ thư mục `backgroud_img/` ở root (tên `Your paragraph text.png` đổi thành `Your-paragraph-text.png` để URL an toàn).

### 3.5. Kiểu dữ liệu (frontend)

Định nghĩa trong `src/types.ts`:
- `UserRole = "user" | "ta" | "admin"`, `AuthUser { id, email, name, picture, role, created_at, last_login }`
- `ManagementUser extends AuthUser { username?, submission_count?, ac_count? }`
- `Language = "cpp" | "c" | "python"`
- `Verdict = "AC" | "WA" | "TLE" | "RE" | "CE"`
- `ProblemAsset { name, url }` (dùng cho cả ảnh và PDF)
- `ProblemSummary { id, title, test_count, image_count?, pdf_count?, is_solved? }` (`is_solved`: current user đã có ≥ 1 AC trong problemset đang mở, kể cả sau đó WA)
- `ProblemDetail extends ProblemSummary { statement, sample, images?, pdfs? }`
- `SampleTest { name, input, output }`
- `TestCaseResult { test, verdict, time_ms, detail }`
- `SubmissionResponse { overall, compile_error, results, submission_id? }`
- `SubmissionSummary { id, problem_id, problemset_id?, language, time_limit, overall, created_at, code_preview }`
- `SubmissionDetail extends SubmissionSummary { code, compile_error, results }`
- `SubmissionListResponse { problem_id, problemset_id?, submissions, current_unlocked, hidden_current_count }`
  - `submissions`: submission đang được phép thấy (mọi problemset cũ + current nếu đã AC).
  - `current_unlocked`: đã có ≥ 1 AC trong problemset hiện tại cho bài này chưa.
  - `hidden_current_count`: số submission của problemset hiện tại đang bị ẩn.
- `ProblemsetStatus = "not_yet" | "start" | "on_going" | "end_time"`
- `ProblemsetSummary { id, title, date_time, end_time, tags, status, manual_status?, has_password, problem_count, created_at, problem_ids? }`
  - `status`: trạng thái **tự tính theo lịch** do backend trả về.
  - `manual_status`: trạng thái người dùng chọn trong form (dùng khi không đặt lịch).
- `ProblemsetDetail extends ProblemsetSummary { locked, unlocked_after_end?, problems }`
- `Announcement { id, title, content_md, is_pinned, is_published, author_id, author_name, created_at, updated_at }`
- `StaffSubmission { id, problem_id, problemset_id, language, overall, created_at, created_at_iso, month, user_id, user_email, username, display_name, code? }`; `StaffSubmissionListResponse { submissions, total, page, page_size, total_pages }`
- `MonthlyRankingRow { rank, user_id, username, display_name, email, total_submissions, total_ac, unique_ac_problems }`; `MonthlyRankingResponse { month, rankings }`
- `ProblemStatusCode = "AC" | "ATTEMPTED" | "UNSOLVED"`; `ProblemSetRankingRow { rank, user_id, username, display_name, solved_count, total_submissions, last_ac_time, statuses, attempts }`; `ProblemSetRankingResponse { problem_set_id, title, problem_ids, rankings }`
- `ProblemsetSolversResponse { problem_set_id, solvers: Record<string, Array<{ user_id, username, display_name, attempts, last_ac_time }>> }`

### 3.6. State & function/hành động cụ thể (trong `App.tsx`)

#### State chính
- `theme`: theme giao diện (`dark | light`, lưu `localStorage` key `local-oj-theme`).
- `locale`: ngôn ngữ UI (`vi | en | zh-TW`, lưu `localStorage` key `local-oj-locale`, đồng bộ `document.documentElement.lang`).
- `snowEnabled`: bật/tắt hiệu ứng tuyết.
- `view`: tab đang mở (`gym | management`).
- `unlockedTokens`: map `problemset_id -> token` mở khoá (sessionStorage `local-oj-ps-tokens` + cookie `local-oj-session`).
- `reunlockedPsIds`: map đánh dấu problemset đã **nhập lại mật khẩu sau khi end** (token cũ không còn dùng được).
- `sessionRestored`: chặn ghi cookie trước khi khôi phục xong trạng thái lúc mount (tránh ghi đè cookie bằng state rỗng).
- `managementToken` / `managementUnlocked` / `mgmtPasswordInput` / `mgmtUnlockMsg` / `mgmtUnlocking`: khoá tab Management bằng mật khẩu host (token lưu `localStorage` key `local-oj-management-token`, kiểm tra lại bằng `GET /api/management/status` lúc mount).
- `showFireworks`: bật/tắt pháo hoa chúc mừng (tự tắt sau 4.5s bằng `useEffect`).
- `authUser` / `authLoading` / `authError` / `signingIn`: trạng thái phiên Google (gọi `GET /api/auth/me` lúc mount; xử lý `?auth_error=1` sau callback thất bại). `isAdmin = authUser?.role === "admin"`, `isStaff = isAdmin || authUser?.role === "ta"` điều khiển hiển thị tab **Management / Admin** và các sub-tab staff.
- `adminUsers` / `adminUsersLoading` / `adminUsersMsg`: danh sách người dùng từ `GET /api/admin/users` (có `username`, `submission_count`, `ac_count`) và thông báo cập nhật role (xử lý `403`).
- `adminUserSearch` / `debouncedUserSearch` / `adminRoleFilter` / `filteredAdminUsers`: thanh tìm kiếm (debounce 300ms, case-insensitive theo `username`/`name`/`email`), dropdown role, bộ đếm `Showing X / Y users`, đồng bộ `?search=&role=` trên URL.
- `announcements` / `manageAnnouncements` / `announcementsExpanded`; `announcementEditingId` / `announcementTitle` / `announcementContent` / `announcementPinned` / `announcementPublished` / `announcementMode` (`edit | split | preview`) / `announcementSaving` / `announcementMsg`: thông báo công khai & editor Markdown có tải file `.md`.
- `staffSubs` / `staffSubsTotal` / `staffSubsPage` / `staffSubsPages` / `staffSubsLoading` / `staffSubsMsg` + bộ lọc `staffSubUsername` / `staffSubProblem` / `staffSubSet` / `staffSubVerdict` / `staffSubLanguage` / `staffSubMonth` / `staffSubOnlyAc`; `staffSubDetail` / `staffSubDetailLoading` / `staffSubSetSolvers`: danh sách, chi tiết code và AC theo bài của staff.
- `rankingMonth` / `monthlyRanking` / `monthlyRankingLoading` / `monthlyRankingMsg`: bảng xếp hạng tháng (biểu đồ + bảng).
- `psDetailTab` (`problem | ranking`), `psRanking` / `psRankingLoading` / `psRankingMsg`, `psSolvers`: tab Ranking trong problemset và danh sách người AC mỗi bài (staff).
- `problems`: danh sách bài (`ProblemSummary[]`).
- `selectedProblem`: bài đang chọn (`ProblemDetail | null`).
- `expandedAssets`: map `url -> boolean`, quyết định asset ảnh/PDF nào đang mở preview (bấm "Xem/Ẩn" mới render).
- `problemId/title/statement/zipFile/imageFiles/pdfFiles/uploadMsg/uploadingImages/uploadingPdfs`: state form upload bài + test + ảnh + PDF.
- `language`, `timeLimit`, `code`, `isSubmitting`, `result`: state Code Place & kết quả chấm.
- `submissions`: danh sách submission đang hiển thị của bài đang chọn (`SubmissionSummary[]`) — gồm submission mọi problemset cũ + submission problemset hiện tại (chỉ sau khi có AC).
- `currentUnlocked` / `hiddenCurrentCount`: trạng thái khoá của submission trong problemset hiện tại (từ `SubmissionListResponse`), dùng để hiện thông báo "nộp AC 1 lần để hiện".
- `submissionsVisible`: bật/tắt **toàn bộ khối danh sách Submissions** (khác với "Xem code/Ẩn code" trên từng item). Khởi tạo từ cookie (`submissionsVisible !== false`, mặc định hiện), tự lưu vào cookie khi đổi.
- `selectedSubmissionId`: submission đang xem lại (highlight trong danh sách).

#### Hằng số
- `CODE_TEMPLATES`: template code mặc định cho `cpp`, `c`, `python` (nạp lại khi đổi bài hoặc đổi ngôn ngữ).

#### Hàm / hành động
- `fetchProblems()`: `GET /api/problems`, cập nhật `problems`; gọi lúc mount và sau khi upload bài/ảnh/PDF.
- `fetchSubmissions(problemId, problemsetId?)`: `GET /api/problems/{id}/submissions?problemset_id=...`, cập nhật `submissions` + `currentUnlocked` + `hiddenCurrentCount`. Có `problemsetId`: trả submission các problemset **khác** (luôn hiện) + submission problemset hiện tại (chỉ khi đã AC); chưa AC thì current bị ẩn và đếm vào `hiddenCurrentCount`. Không có `problemsetId`: lấy submission chế độ unassigned (kèm file cũ tương thích), không khoá.
- `readSessionCookie()` / `writeSessionCookie()`: đọc/ghi cookie `local-oj-session` (7 ngày) lưu `{ activeProblemsetId, activeUnassigned, selectedProblemId, view, unlockedTokens, reunlockedPsIds, submissionsVisible }`. Một `useEffect` chạy 1 lần lúc mount sẽ đọc cookie, refresh danh sách rồi mở lại đúng problemset/bài đang dùng; effect khác ghi cookie mỗi khi state thay đổi (chỉ sau `sessionRestored === true`). `submissionsVisible` được khởi tạo trực tiếp từ cookie nên reload vẫn giữ trạng thái ẩn/hiện danh sách.
- Nút **Ẩn danh sách / Hiện danh sách** trong header khối Submissions: `setSubmissionsVisible((prev) => !prev)`; chỉ ẩn phần nội dung (notice + list), header và badge số lượng vẫn hiện.
- `isProblemsetUnlocked(ps, tokens, reunlocked)`: problemset có mật khẩu thì chỉ coi là mở khi có token; nếu `status === "end_time"` thì bắt buộc token phải được cấp lại bằng mật khẩu (`reunlockedPsIds[ps.id]`).
- `handleSelectProblem(id)` (tab Gym):
  - `GET /api/problems/{id}`
  - Cập nhật `selectedProblem`, reset `result`/`expandedAssets`/`showFireworks`/`selectedSubmissionId`.
  - **Reset `code` về `CODE_TEMPLATES[language]`** (code quay về format ban đầu khi đổi sang bài mới).
  - Load submissions của bài đó, chuyển về tab `gym`.
- `handleOpenSubmission(id)`: `GET /api/problems/{pid}/submissions/{id}` -> nạp lại `language`, `code`, `time_limit` và kết quả của lần nộp đó vào editor/bảng kết quả.
- `handleLanguageChange(newLang)`: đổi ngôn ngữ và đặt lại `code` theo template tương ứng.
- `toggleAsset(url)`: bật/tắt preview của 1 ảnh/PDF trong chi tiết bài.
- `CodeEditor` xử lý phím trong editor (chi tiết spec: mục 3.7):
  - `Tab` / `Shift+Tab`: chèn / bỏ 4 dấu cách; có vùng chọn thì thụt/bỏ thụt cả đoạn.
  - `Enter`: auto-indent theo dòng hiện tại; giữa cặp ngoặc `()`, `[]`, `{}` thì tách thành 3 dòng và giữ indent.
  - **Auto-pair**: gõ `(`, `[`, `{`, `'`, `"` sẽ tự chèn ký tự đóng tương ứng và đặt con trỏ ở giữa; nếu có bôi đen sẽ bọc vùng chọn. Chỉ áp dụng khi **không ở trong chuỗi/comment và không đứng ngay trước ký tự chữ/số/`_`** (tránh phá `printf("it's|")`, `if (|x > 0)`).
  - **Smart `< >`**: chỉ auto-close `<` thành `<>` trong ngữ cảnh type/template/include (vd. `vector<|>`, `template<|>`, `#include <|>` / `#include <bits/stdc++.h>`); **không** auto-close trong phép so sánh (vd. `a < b`, `i < n`) và không biến `<<` thành `<<>>`.
  - **Overtype ký tự đóng**: nếu ký tự ngay sau con trỏ đúng là ký tự đóng của cặp (`) ] } > ' "`) và người dùng gõ đúng ký tự đó, editor nhảy con trỏ qua (không chèn trùng). Với quote, chỉ skip khi đang ở trong chuỗi để tránh nuốt dấu `'`/`"` người dùng muốn gõ.
  - **Auto-delete pair**: `Backspace` ngay giữa một cặp rỗng (`()`, `[]`, `{}`, `<>`, `''`, `""`) xoá cả ký tự mở và đóng.
  - Không chặn IME (gõ tiếng Việt/Trung) và Undo/Redo (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Y`).
  - `Alt + Enter` hoặc `Cmd + Enter` (macOS): gọi `onSubmitShortcut()` -> `handleCodeSubmit()` nếu không đang chấm.
- `handleUploadSubmit(e)`: form Management, gửi `FormData` gồm `problem_id`, `title`, `statement`, `zip_file`, nhiều `images` và nhiều `pdf_files` tới `POST /api/problems`; reset form, reload danh sách, tự chọn bài vừa tạo.
- `handleUploadImagesForSelected(e)` / `handleUploadPdfsForSelected(e)`: gửi `POST /api/problems/{id}/images` hoặc `/pdfs`, refresh chi tiết bài + danh sách.
- `handleCodeSubmit()`: `POST /api/submit` với `{ problem_id, problemset_id, language, code, time_limit }` (`problemset_id` lấy từ `activeProblemset?.id`, để trống khi làm bài unassigned); hiển thị kết quả, reload **submission theo đúng problemset**, lưu `submission_id`, bật pháo hoa nếu AC toàn bộ test. `fetchSubmissionDetail()` cũng gửi `problemset_id` để chỉ đọc được submission trong scope hiện tại.
- `handleManagementUnlock()`: `POST /api/management/unlock` với `{ password }`; lưu token trả về vào `localStorage`, verify bằng `GET /api/management/status`, và nạp lại `GET /api/problemsets/manage` với header `X-Management-Token`.
- `handleManagementLock()` / `mgmtFetch()`: xoá token, đưa tab Management về màn hình nhập mật khẩu; mọi request quản lý đều đi qua `mgmtFetch()` để gắn `credentials: "include"` + `X-Management-Token`, tự khoá khi `401` (nếu không phải admin) và hiện banner `403 Forbidden`.
- `handleGoogleSignIn()` / `handleLogout()`: chuyển tới `/api/auth/google/login` hoặc gọi `POST /api/auth/logout` (đồng thời về tab Gym nếu đang ở Management); `handleCodeSubmit()` / `fetchSubmissions()` / `fetchSubmissionDetail()` xử lý `401` bằng banner yêu cầu đăng nhập lại.
- `loadAdminUsers()` / `handleChangeUserRole()`: tải `GET /api/admin/users` và gọi `PATCH /api/admin/users/{id}/role` (chỉ `admin` đổi được, disabled với chính mình để tránh tự gỡ admin; xử lý `403`); `handleViewUserSubmissions(user)` chuyển sang tab **Submissions** với `username` điền sẵn.
- `loadAnnouncements()` / `loadManageAnnouncements()` / `handleSaveAnnouncement()` / `handleDeleteAnnouncement()` / `handleLoadAnnouncementMd()`: CRUD thông báo qua `/api/announcements` và `/api/management/announcements`, tải nội dung từ file `.md` vào editor.
- `loadStaffSubmissions(page)` / `handleOpenStaffSubmissionCode(rec)` / `staffSubmissionQuery(page)` / `staffDownloadUrl(path, params)`: lọc phân trang staff submissions, mở modal `CodeViewer`, tạo URL tải `.txt` / ZIP (sanitize query).
- `loadMonthlyRanking()` / `loadPsRanking()`: tải bảng xếp hạng tháng và bảng xếp hạng problemset (kèm `/api/management/problemsets/{id}/solvers` nếu `isStaff`).

#### Hiển thị kết quả
- Banner chúc mừng + pháo hoa khi `overall === "AC"`.
- Nếu `overall === "CE"`: hiển thị `compile_error`.
- Ngược lại: bảng từng test với `verdict`, `time_ms`, `detail` (màu theo class `.AC/.WA/.RE/.TLE/.CE`).
- Khối `Submissions`: header gồm tiêu đề + badge số lượng + nút **"Ẩn danh sách"/"Hiện danh sách"** (`aria-expanded` theo `submissionsVisible`). Khi ẩn, toàn bộ nội dung bên dưới (notice khoá + danh sách) không render; khi hiện: list các lần nộp (verdict, ngôn ngữ, thời gian) — submission của problemset cũ hiện ngay; nếu `currentUnlocked === false` và `hiddenCurrentCount > 0` thì hiện dòng thông báo 🔒 giải AC 1 lần để mở submission của problemset hiện tại. Mỗi item có:
  - nút **"Xem code"/"Ẩn code"** để mở/đóng code inline đã format + highlight (có nút "Nạp vào editor" và "Ẩn code" bên trong);
  - nút **"Chi tiết"** mở modal đầy đủ (có thể ẩn/hiện code, nạp code vào editor).

#### Layout theo tab
- **Announcements (công khai)**: ngay dưới thanh **Gym / Management**, hiện danh sách thông báo đã đăng (pinned trước, sau đó mới nhất), có tiêu đề, badge 📌 Đã ghim, tác giả + thời gian, nội dung Markdown đã sanitize; có nút Ẩn/Hiện.
- **Gym** (2 bước):
  1. **Problemsets Lobby**: hiển thị danh sách problemset trước khi vào bài tập (lọc theo tên/tag, status `Not yet / Start / On going / End time`, hiển thị ngày giờ, end time, tags, trạng thái khoá mật khẩu, số bài). Status được backend tính tự động theo lịch; problemset đã `End time` và có mật khẩu luôn hiện 🔒 và bắt nhập lại mật khẩu (dù đã mở trước đó). Nếu có bài tập chưa gán vào problemset nào sẽ có thẻ **"Bài tập khác (chưa thuộc problemset)"** để truy cập ngay.
  2. **Workspace trong Problemset**: thanh breadcrumb phía trên (**Quay lại Problemsets**, thông tin problemset, badge "Đã mở lại sau khi end" nếu vừa nhập lại mật khẩu, nút **Khoá lại** nếu có mật khẩu); 2 sub-tab **Bài tập** / **🏆 Ranking**; cột trái danh sách bài (dấu ✓ màu xanh cạnh bài đã AC); cột phải đề bài (kèm ảnh/PDF dạng bấm "Xem"), sample, Code Place, kết quả, Submissions (problemset cũ hiện bình thường; submission của problemset hiện tại bị ẩn tới khi có AC — xem 4.8). Tab **Ranking** hiển thị bảng tổng hợp theo `solved_count` rồi `last_ac_time` với ô trạng thái `AC`/`ATTEMPTED`/`UNSOLVED` cho từng bài, số lần nộp; với `admin`/`ta` có thêm ô **Ai đã AC mỗi bài** và nút **Tải submission ZIP**.
- **Management / Admin** (hiện khi `authUser.role` là `admin` hoặc `ta`; 6 sub-tab):
  - **Problemsets** / **Problems**: như cũ (chỉ `admin` hoặc management token mới thao tác được).
  - **Users** (chỉ `admin`): toolbar tìm kiếm rộng (🔍 + nút ✕ xoá, debounce 300ms, khớp `username`/`name`/`email`), dropdown lọc role, bộ đếm `Showing X / Y users`; bảng có `overflow-x-auto`, cột User `min-w-[280px]` với avatar tròn (ảnh Google hoặc initials) + 2 dòng (tên đậm + `@username` mono; email mờ), badge màu theo role + dropdown đổi role (`PATCH`, disable với chính mình), cột `Submissions / AC`, nút **Xem submissions** nhảy sang tab Submissions lọc sẵn theo user, empty state khi không khớp.
  - **Announcements** (`admin`/`ta`): form tiêu đề, checkbox Ghim/Đăng, nút tải file `.md`, chế độ **Soạn / Chia đôi / Xem trước** (editor + live preview Markdown sanitize), danh sách thông báo (kể cả bản nháp) với nút Sửa / Xoá.
  - **Submissions** (`admin`/`ta`): bộ lọc `username/user_id`, `problem_id`, `problem_set_id`, `verdict`, `language`, `month` (`YYYY-MM`), phân trang; bảng có nút **Xem code** (modal `CodeViewer`), **Tải .txt** từng submission; thanh **Chỉ AC** + **Tải ZIP** (`submission_problem_set.zip`); khối **Người đã AC theo bài**.
  - **Monthly Ranking** (`admin`/`ta`): chọn tháng `YYYY-MM`, biểu đồ cột `recharts` **Total Submissions vs AC**, bảng thống kê `total_submissions`, `total_ac`, `unique_ac_problems`.

### 3.7. Code Editor Features (spec / hiện trạng)

> Thành phần: `local-oj-ui/src/CodeEditor.tsx` (CodeMirror/Monaco không dùng; editor tự dựng bằng overlay `textarea` + Prism highlight + gutter).

#### 1. Auto-Closing Brackets & Quotes
- **Auto-pair:** Tự động chèn ký tự đóng khi gõ ký tự mở `(` `[` `{` `<` `'` `"` → `()` `[]` `{}` `<>` `''` `""`, đặt con trỏ ở giữa.
  - Nếu đang bôi đen một vùng, thao tác sẽ bọc vùng chọn bằng cặp ký tự.
  - Guard hiện có: không auto-pair ngoặc/quote khi con trỏ đang ở trong chuỗi/comment, hoặc đứng ngay trước ký tự chữ/số/`_` (tránh chèn sai trong `if (|x > 0)`, `printf("it's|")`).
- **Smart `< >` handling:** Chỉ auto-close `<` thành `<>` trong ngữ cảnh type/template/include; bỏ qua khi là phép so sánh.
  - Auto-close: `vector<|>`, `pair<int, string>`, `template<|>`, `#include <|>`, `#include <bits/stdc++.h>`.
  - Không auto-close: `a < b`, `i < n`, `while (l < r)`, và không biến `<<` thành `<<>>`.
  - **Hiện trạng:** đã có trong `CodeEditor.tsx` (`shouldAutoCloseAngleBracket()` + xử lý phím `<`).
- **Overtype closing character:** Nếu ký tự ngay sau con trỏ là ký tự đóng của cặp và người dùng gõ đúng ký tự đó, di chuyển con trỏ qua phải thay vì chèn trùng.
  - Áp dụng cho `) ] } >` và quote `' "`.
  - Với quote: chỉ overtype/skip khi đang ở trong chuỗi (để không nuốt ký tự người dùng muốn gõ).
  - **Hiện trạng:** đã có.
- **Auto-delete pair:** Nhấn `Backspace` khi con trỏ nằm giữa một cặp rỗng (`()`, `[]`, `{}`, `<>`, `''`, `""`) sẽ xoá cả ký tự mở và đóng.
  - **Hiện trạng:** đã có.

#### 2. Code Autocomplete (IntelliSense)
- **Trigger:** Tự động hiện popup gợi ý nổi (floating) khi người dùng gõ identifier (từ >= 2 ký tự) hoặc sau toán tử truy cập thành viên `.` (vd. `arr.` gợi ý `push_back()`, `back()`, `begin()`), hoặc mở thủ công bằng `Ctrl + Space` (`Cmd + Space` cũng được xử lý trong editor, nhưng trên macOS có thể bị Spotlight chặn).
- **Keyboard navigation:** `ArrowUp` / `ArrowDown` để di chuyển lựa chọn trong danh sách gợi ý.
- **Selection & insertion:** `Enter` hoặc `Tab` để chèn gợi ý đang chọn vào vị trí con trỏ. Khi popup đang mở, `Enter`/`Tab` chèn gợi ý (không xuống dòng / không thụt lề như hành vi mặc định). Nếu gợi ý kết thúc bằng `()`, con trỏ được đặt vào giữa ngoặc.
- **Dismissal:** `Esc` hoặc click ra ngoài (blur) để đóng popup mà không chèn.
- **Nguồn gợi ý (đã triển khai, lightweight/local):**
  - Từ khoá + hàm/thư viện phổ biến theo ngôn ngữ (`cpp`/`c`/`python`) và thành viên phổ biến cho container/kiểu quen thuộc (`vector`, `string`, `map`, `set`, `queue`, `stack`, `deque`, list/dict/set/str Python...).
  - Identifier đã xuất hiện trong buffer hiện tại (tần suất cao ưu tiên hơn).
  - Khớp prefix/contains gần con trỏ, giới hạn tối đa 40 mục.
- **UI/UX:**
  - Popup nổi bám gần caret, có scroll, theme-aware (`var(--panel)`, `var(--border)`, `var(--text)`, `var(--accent-soft)`).
  - Không can thiệp IME/Undo-Redo; không chặn `Alt/Cmd+Enter` submit.
  - Không tự bật trong comment; trong string chỉ bật khi trigger thủ công.
- **Hiện trạng:** đã triển khai bản lightweight trong `local-oj-ui/src/CodeEditor.tsx` (không dùng compiler/LSP).

---

## 4. Backend (`local-oj/`)

### 4.1. Framework / công nghệ

- **Framework**: FastAPI.
- **Server chạy app**: Uvicorn (ASGI).
- **Template engine**: Jinja2 (dùng cho UI cũ ở `templates/index.html`).
- **Upload file**: `python-multipart` (cần cho `UploadFile`/form).
- **Chấm bài**: dùng `subprocess` để gọi trình biên dịch/chạy (`CPP_COMPILER_CMD`, `C_COMPILER_CMD`, `python3`); tự nhận diện compiler hỗ trợ `<bits/stdc++.h>` (xem mục 4.10).
- **Lưu trữ**: filesystem (`oj_data/` cho bài/test/submissions/problemsets) + **SQLite** (`oj_data/users.db` cho hồ sơ người dùng Google và bảng `announcements`). Export ZIP tạo hoàn toàn trong `io.BytesIO` (không ghi file tạm ra đĩa).
- **Markdown & thống kê**: quét JSON submission trên đĩa một lượt cho các endpoint staff/ranking (`_load_staff_submission_records`, `_distinct_ac_problem_ids_for_scope`, `_problemset_ranking_data`); `_safe_export_segment` / `_safe_zip_entry` chặn path traversal cho mọi tên file export.
- **Xác thực**: `google-auth` (`id_token.verify_oauth2_token`), `PyJWT` (ký/kiểm tra session JWT), `requests` (đổi authorization code với Google OAuth 2.0 token endpoint).

> Biến môi trường cấu hình (đọc **duy nhất** từ `.env`/environment, không hardcode secret; xem `.env.example` và `docker-compose.yml`):
> - `GOOGLE_CLIENT_ID` (**bắt buộc**): OAuth 2.0 Web Client ID; dùng làm `audience` khi verify Google ID token.
> - `GOOGLE_CLIENT_SECRET` (**bắt buộc**): OAuth client secret dùng ở `/api/auth/google/callback` để đổi code.
> - `GOOGLE_REDIRECT_URI` (**bắt buộc**): URI callback đã đăng ký trên Google, vd. `https://khanhhaoj.dev/api/auth/google/callback` (dev: `http://localhost:8000/api/auth/google/callback`).
> - `JWT_SECRET_KEY` (**bắt buộc**): khoá bí mật ký session JWT (`python3 -c "import secrets; print(secrets.token_urlsafe(48))"`).
> - `JWT_EXPIRE_HOURS` (mặc định `168` = 7 ngày): thời hạn cookie/JWT.
> - `FRONTEND_BASE_URL` (mặc định `http://localhost:5173`): đích redirect sau đăng nhập & mặc định bật cookie `Secure` khi là `https://...`.
> - `CORS_ORIGINS`: danh sách origin bổ sung (phân cách dấu phẩy); mặc định đã cho phép `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:8000`, `http://127.0.0.1:8000`, `https://khanhhaoj.dev`, `https://www.khanhhaoj.dev`.
> - `AUTH_COOKIE_SECURE` (`true`/`false`, tuỳ chọn): ép bật/tắt cờ `Secure`; mặc định tự bật trên HTTPS.
> - `AUTH_COOKIE_NAME` (mặc định `oj_session`): tên cookie session.
> - `ADMIN_EMAILS`: danh sách email Google **đã xác thực** (phân cách dấu phẩy, không phân biệt hoa/thường) được tự động cấp `role = admin` mỗi lần đăng nhập qua Google OAuth.
> - `JUDGE_MAX_CONCURRENT` (mặc định `1`, khuyến nghị `1–2`): số submission chấm đồng thời.
> - `MANAGEMENT_PASSWORD`: mật khẩu tab Management do host đặt. Nếu không đặt, backend tự tạo mật khẩu ngẫu nhiên, lưu tại `~/.local-oj/management_password` (gitignored) và **in ra terminal khi khởi động**.
> - `CPP_COMPILER` / `C_COMPILER`: chỉ định rõ trình biên dịch C++/C (tuỳ chọn; mặc định tự chọn).
> - `JUDGE_MODE` (`local` | `docker`), `RUNNER_IMAGE`, `RUNNER_MEMORY`, `RUNNER_CPUS`, `RUNNER_PIDS`.

### 4.2. Chạy backend như thế nào

```bash
cd local-oj
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --reload --port 8000
```

- API base: `http://127.0.0.1:8000`
- UI cũ (Jinja): `http://127.0.0.1:8000/` (fallback khi chưa có frontend build)
- Nếu đã có `local-oj-ui/dist`, backend sẽ serve luôn frontend React tại `http://127.0.0.1:8000/` (single-process mode).

Chạy 1 lệnh từ root project:
```bash
cd /home/elliot/full_oj
./run.sh
```

Yêu cầu môi trường để chấm:
- Trình biên dịch C++17/C17 và `python3` có trong PATH. Trên Linux (Docker): `g++` / `gcc` của GNU. Trên macOS: `/usr/bin/g++` là Apple Clang (không có `<bits/stdc++.h>`), backend tự ưu tiên `g++-N` từ Homebrew (`brew install gcc`) hoặc dùng shim `local-oj/compat/bits/stdc++.h` (xem mục 4.10).
- `./run.sh` tự build lại frontend khi `src/` mới hơn `dist`, tự cảnh báo nếu cổng 8000 còn server cũ, và in gợi ý về mật khẩu Management.
- **Sau khi sửa `app.py` / `App.tsx`, phải dừng server cũ rồi chạy lại `./run.sh`**; nếu không, browser gọi `POST /api/management/unlock` sẽ nhận `405 Method Not Allowed` vì process cũ chưa có endpoint này.

### 4.3. Mô hình dữ liệu (API)

Pydantic model:
- `Submission` (body của `/api/submit`)
  - `problem_id: str`
  - `language: str` (`cpp | c | python`)
  - `code: str`
  - `time_limit: float = 1.0` (giây)
  - `problemset_id: str = ""` (scope của submission; rỗng = bài unassigned)

### 4.4. Cấu trúc lưu trữ bài/test (`oj_data/`)

Mỗi bài là một thư mục `oj_data/<problem_id>/`:
- `meta.txt`: tên bài (1 dòng/text).
- `statement.txt`: đề bài (text).
- `assets/` (tuỳ chọn): ảnh và PDF đính kèm đề bài.
- `submissions/` (tuỳ chọn): lịch sử nộp, **tách riêng theo problemset**: `submissions/<problemset_id>/<timestamp>.json` và `submissions/unassigned/<timestamp>.json`. Mỗi file chứa `id`, `problem_id`, `problemset_id`, `language`, `time_limit`, `code`, `overall`, `compile_error`, `results`, `created_at`. API list chỉ trả metadata + `code_preview` (tối đa 10 dòng / 600 ký tự). File `<timestamp>.json` phẳng trong `submissions/` của bản cũ vẫn đọc được khi vào chế độ unassigned. Submission của **problemset cũ vẫn hiện bình thường** khi xem bài ở problemset khác; chỉ submission của **problemset hiện tại** bị ẩn cho tới khi có AC trong scope đó.
- `tests/`: chứa các file test.

Quy ước cặp test:
- `tests/<name>.in`  (input)
- `tests/<name>.out` (output kỳ vọng)
- Hai file được ghép cặp theo **cùng stem** (`name`).

Khi upload ZIP:
- Backend giải nén, chỉ lấy file đuôi `.in` / `.out` (bỏ `__MACOSX`, file ẩn).
- Chỉ giữ các cặp có đủ cả `.in` và `.out`.
- Nếu không có cặp hợp lệ -> xoá bài vừa tạo và trả lỗi 400.

### 4.5. API endpoints (chi tiết)

#### `GET /` (HTML)
- Nếu tồn tại `local-oj-ui/dist/index.html`: trả bản build React (single-process mode), Spa fallback mọi path không phải `/api/*`.
- Ngược lại trả `templates/index.html` (UI Jinja cũ).

#### Auth endpoints (Google OAuth 2.0 + JWT cookie)

| Endpoint | Mô tả |
| --- | --- |
| `GET /api/auth/google/login?next=/...` | Tạo `state` ngẫu nhiên lưu cookie `oj_oauth_state` (10 phút, HttpOnly/SameSite=Lax), redirect sang Google authorize URL với `client_id`, `redirect_uri=GOOGLE_REDIRECT_URI`, `scope=openid email profile`. |
| `GET /api/auth/google/callback?code=...&state=...` | So khớp `state` (`hmac.compare_digest`), đổi `code` lấy `id_token` qua `https://oauth2.googleapis.com/token` dùng `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REDIRECT_URI`, verify ID token, upsert user, set cookie session JWT rồi redirect về `FRONTEND_BASE_URL`. Lỗi → redirect `?auth_error=1`. |
| `POST /api/auth/google/token` | Nhận `{ credential }` (Google ID token từ `@react-oauth/google` nếu dùng), verify cùng cách, set cookie, trả `{ user }`. |
| `GET /api/auth/me` | `401` nếu chưa đăng nhập / JWT sai hoặc hết hạn; ngược lại trả `{ user }` từ SQLite, **bao gồm `role`** (`user` \| `ta` \| `admin`). |
| `POST /api/auth/logout` | Xoá cookie session (`Max-Age=0`), trả `{ ok: true }`. |

#### Admin endpoints (RBAC)

| Endpoint | Mô tả |
| --- | --- |
| `GET /api/admin/users` | `Depends(require_admin)` → `403` nếu không phải admin; trả `{ users: [...] }` với `id, username, email, name, picture, role, created_at, last_login, submission_count, ac_count` (2 số cuối tính từ toàn bộ submission trên đĩa, phục vụ cột **Submissions / AC**). |
| `PATCH /api/admin/users/{user_id}/role` | Body `{ "role": "user" \| "ta" \| "admin" }`. Cập nhật role, trả `{ user }`. Role không hợp lệ → `400`; tự gỡ quyền `admin` của chính mình → `400`; user không tồn tại → `404`; không phải admin → `403`. |

**Xác minh ID token (`_verify_google_id_token`)**: gọi `google.oauth2.id_token.verify_oauth2_token(raw_id_token, google_requests.Request(), audience=GOOGLE_CLIENT_ID)` (kiểm tra chữ ký RSA với Google JWKS, `exp`, `aud`, `iss`), sau đó kiểm tra thêm `iss ∈ {accounts.google.com, https://accounts.google.com}`, `aud == GOOGLE_CLIENT_ID` và `email_verified is True`. Chỉ lưu hồ sơ khi hợp lệ.

**Session cookie**: tên `AUTH_COOKIE_NAME` (mặc định `oj_session`), payload JWT ký HS256 với `JWT_SECRET_KEY`, các cờ `HttpOnly`, `Secure` (tự bật trên HTTPS / `FRONTEND_BASE_URL=https://...` / `AUTH_COOKIE_SECURE=true`), `SameSite=Lax`, `Path=/`, `Max-Age=JWT_EXPIRE_HOURS*3600`.

**Bảng `users` trong `oj_data/users.db`** (SQLite, tự tạo lúc import app): `id`, `google_sub` (UNIQUE), `email`, `email_verified`, `name`, `picture`, `role` (`user` mặc định / `ta` / `admin`), `created_at`, `last_login`. `init_users_db()` tự migration DB cũ chưa có cột `role` (`ALTER TABLE ... ADD COLUMN role TEXT NOT NULL DEFAULT 'user'`) và chuẩn hoá giá trị không hợp lệ về `user`. Lần đăng nhập đầu tạo bản ghi; các lần sau cập nhật `name`/`picture`/`email` và `last_login`. Nếu `email` (đã `email_verified`) nằm trong `ADMIN_EMAILS` thì tự động promote `role = 'admin'` (không tự demote nếu email bị xoá khỏi danh sách).

**Bảng `announcements` trong `oj_data/users.db`** (SQLite, tự `CREATE TABLE IF NOT EXISTS` lúc import/startup — **không cần migration thủ công**, không dùng file JSON riêng): `id` (INTEGER PRIMARY KEY AUTOINCREMENT), `title`, `content_md` (TEXT, Markdown), `is_pinned` (bool, mặc định `False`), `is_published` (bool, mặc định `True`), `author_id` (FK `users.id`, nullable), `created_at`, `updated_at`. Truy vấn công khai lọc `is_published = 1`, sắp xếp `is_pinned DESC, created_at DESC`; staff xem cả bản nháp.

**Dependency bảo vệ & RBAC**:
- `get_current_user`: đọc cookie, giải mã JWT, tra user trong DB; thiếu/sai/hết hạn → `401 Unauthorized`. Dùng cho `POST /api/submit`, `GET /api/problems/{problem_id}/submissions`, `GET /api/problems/{problem_id}/submissions/{submission_id}`.
- `require_roles(*allowed_roles)`: factory trả dependency kiểm tra `_normalize_role(user) ∈ allowed_roles`, sai → `403 Forbidden`. Có sẵn `require_admin` (`admin`) và `require_staff` (`ta`, `admin`).
- `require_admin_or_management`: dùng cho mọi endpoint quản lý — chấp nhận Google session có `role = admin` **hoặc** token `X-Management-Token` hợp lệ (tương thích mật khẩu Management cũ); nếu đã đăng nhập Google nhưng role không phải `admin` → `403` ngay cả khi có `X-Management-Token`.
- Mỗi submission lưu thêm `user_id`, `user_email` (từ session, không nhận từ client).
- **Username**: `_username_for_user()` suy từ phần local của email Google (chuẩn hoá ký tự, fallback `name` / `user_{id}`) và đưa vào `_public_user()` cùng mọi bản ghi staff/ranking/export; dùng để hiển thị `@username` và đặt tên file tải về.

**Cách ly dữ liệu submission (user privacy)**: với `role = "user"`, mọi thao tác đọc submission đều lọc theo chủ sở hữu (`_submission_belongs_to_user`: `user_id == user["id"]` hoặc `user_email == user["email"]`); submission legacy không có `user_id`/email khớp bị ẩn. Gọi thẳng `GET .../submissions/{id}` của user khác → `403 Forbidden`. `review_lock_state` và `current_scope_has_ac` cũng chỉ tính trên submission của đúng user hiện tại. **`admin` và `ta`** được xem mọi submission (kể cả legacy) và không bị khoá AC theo scope; `ta` không có quyền quản lý bài/problemset/user. Xem mục 4.8.

#### `POST /api/management/unlock` (JSON)
- Body `{ password }`. Xác thực mật khẩu quản lý của host (`MANAGEMENT_PASSWORD` hoặc file `management_password.txt`); sai trả `403`, đúng trả `{ ok: true, token }`.
- Token được gửi qua header **`X-Management-Token`** cho mọi endpoint quản lý; hết hạn sau 7 ngày không hoạt động (mỗi request hợp lệ gia hạn).

#### `GET /api/management/status`
- Kiểm tra token trong `X-Management-Token` **hoặc** Google session `role = admin`, trả `{ unlocked: boolean, admin: boolean }`.

> **Tất cả endpoint thay đổi dữ liệu bên dưới đều yêu cầu `Depends(require_admin_or_management)`** (Google session `admin` hoặc `X-Management-Token` hợp lệ; user/ta đã đăng nhập → `403`, thiếu cả hai → `401`):
> `POST/PUT/DELETE /api/problemsets*`, `GET /api/problemsets/manage`, `POST /api/problems`, `POST /api/problems/bulk-import`, `POST /api/problems/{id}/tests`, `PUT /api/problems/{id}`, `POST /api/problems/{id}/images`, `POST /api/problems/{id}/pdfs`.
> Các endpoint đọc công khai (`GET /api/problems`, `GET /api/problems/{id}`, `GET /api/problemsets`, `GET /api/problems/{id}/assets/...`) **không** cần token. Tuy nhiên `POST /api/submit` và các endpoint submission (`GET /api/problems/{id}/submissions*`) yêu cầu **đăng nhập Google** (cookie session JWT); thiếu/sai → `401`.

#### `GET /api/problemsets`
- Trả danh sách problemset công khai (`ProblemsetSummary[]`), không trả `password_hash`/`password_salt`, không lộ `problem_ids` nếu problemset đang đặt mật khẩu.
- `status` luôn là trạng thái **tính theo lịch hiện tại**; `manual_status` là giá trị lưu trong form để tiện chỉnh sửa.

#### `GET /api/problemsets/manage`
- Trả đầy đủ danh sách problemset kèm `problem_ids` (vẫn ẩn hash/salt) để phục vụ tab **Management → Problemsets**.

#### `GET /api/problemsets/unassigned`
- Trả danh sách `ProblemSummary[]` cho các bài tập chưa thuộc problemset nào.

#### `POST /api/problemsets` (JSON)
- Tạo problemset mới: `{ id?, title, date_time?, end_time?, tags?, status?, password?, problem_ids? }`.
- `status` hợp lệ: `not_yet | start | on_going | end_time`.
- `password` (tuỳ chọn) được băm bằng `PBKDF2-HMAC-SHA256` + salt ngẫu nhiên 16 byte; không lưu plaintext.
- Lưu thêm `status_updated_at` (ms) làm mốc khoá khi người dùng tự chuyển `status` sang `end_time` mà không có `end_time` cụ thể.

#### `GET /api/problemsets/{ps_id}`
- Trả thông tin chi tiết + `locked` + `problems` + `unlocked_after_end`.
- Nếu có mật khẩu và chưa gửi header `X-Access-Token` hợp lệ: trả `locked: true` và `problems: []`.
- Nếu trạng thái tính được là `end_time`: mọi token cấp **trước** `end_time` (hoặc trước `status_updated_at` nếu end thủ công) đều vô hiệu → `locked: true`; chỉ token cấp lại bằng mật khẩu sau đó mới mở được (`unlocked_after_end: true`).

#### `POST /api/problemsets/{ps_id}/unlock` (JSON)
- Body `{ password }`. Xác thực bằng `hmac.compare_digest`; sai trả `403`, đúng trả `{ ok: true, token, problemset, reunlocked }`.
- `UNLOCK_TOKENS` lưu dạng `{ token: thời_điểm_cấp_ms }` trong memory. `reunlocked: true` nếu problemset đã `end_time` (dùng để UI đánh dấu đã nhập lại mật khẩu).

#### `PUT /api/problemsets/{ps_id}` (JSON)
- Cập nhật `title`, `date_time`, `end_time`, `tags`, `status`, `problem_ids`, đổi `password` hoặc `clear_password: true`. Khi đổi giá trị `status` sẽ cập nhật `status_updated_at`; khi đổi/xoá mật khẩu sẽ huỷ các token cũ của problemset đó.

#### `DELETE /api/problemsets/{ps_id}`
- Xoá problemset khỏi `problemsets.json` (không xoá các thư mục bài tập gốc trong `oj_data/`).

#### `GET /api/problems`
- Duyệt các thư mục con trong `oj_data/`, trả:
  ```json
  [
    { "id": "1068", "title": "Weird Algorithm", "test_count": 10, "image_count": 2, "pdf_count": 1 }
  ]
  ```

#### `POST /api/problems` (multipart/form-data)
Form fields:
- `problem_id` (string, sanitize còn `[a-zA-Z0-9_-]`)
- `title` (string)
- `statement` (string, optional)
- `problemset_id` (string, optional — nếu truyền sẽ tự động gán bài mới vào problemset tương ứng)
- `zip_file` (file `.zip`)
- `images` (file ảnh, optional, nhiều file; tối đa 10MB/file)
- `pdf_files` (file PDF, optional, nhiều file; tối đa 20MB/file)

Hành vi: nếu `problem_id` đã tồn tại thì **xoá và tạo lại**. Lưu `meta.txt`, `statement.txt`, asset vào `assets/`, giải nén ZIP lấy các cặp `.in/.out` trùng tên vào `tests/`. Trả:
```json
{
  "id": "1068",
  "title": "Weird Algorithm",
  "test_count": 10,
  "image_count": 1,
  "pdf_count": 1,
  "images": [{"name":"figure.png","url":"/api/problems/1068/assets/figure.png"}],
  "pdfs": [{"name":"statement.pdf","url":"/api/problems/1068/assets/statement.pdf"}]
}
```
Lỗi 400 nếu ID rỗng, ảnh/PDF sai định dạng hoặc quá lớn, ZIP hỏng, hoặc không có cặp `.in/.out` hợp lệ.

#### `GET /api/problems/{problem_id}`
- Trả metadata + sample test đầu tiên + danh sách ảnh/PDF:
  ```json
  {
    "id": "1068",
    "title": "Weird Algorithm",
    "statement": "...",
    "test_count": 10,
    "sample": { "name": "1", "input": "...", "output": "..." },
    "images": [{ "name": "figure.png", "url": "/api/problems/1068/assets/figure.png" }],
    "pdfs": [{ "name": "statement.pdf", "url": "/api/problems/1068/assets/statement.pdf" }]
  }
  ```
- `sample.input/output` bị cắt tối đa 2000 ký tự; 404 nếu bài không tồn tại.

#### `POST /api/problems/{problem_id}/images` (multipart/form-data)
- Thêm ảnh vào bài đã có. Field `images` (nhiều file). Trả `{ problem_id, uploaded, images }`.

#### `POST /api/problems/{problem_id}/pdfs` (multipart/form-data)
- Thêm PDF vào bài đã có. Field `pdf_files` (nhiều file). Trả `{ problem_id, uploaded, pdfs }`.

#### `PUT /api/problems/{problem_id}` (multipart/form-data)
- Cập nhật `title` / `statement` của bài có sẵn (không xoá tests, assets, submissions).
- Form fields: `title`, `statement`. Trả `{ id, title, statement }`.

#### `GET /api/problems/{problem_id}/assets/{filename}`
- Serve ảnh hoặc PDF đính kèm (chỉ cho phép đuôi nằm trong `ALLOWED_ASSET_EXTS`, chặn path traversal).

#### `POST /api/submit` (JSON)
Body: `{ "problem_id", "problemset_id" (tuỳ chọn), "language", "code", "time_limit" }`. Submission được lưu riêng vào `submissions/<problemset_id>/` (hoặc `submissions/unassigned/` nếu để trống). Submission của problemset cũ vẫn xem được ở problemset khác; submission của problemset hiện tại bị ẩn tới khi có ≥ 1 AC trong scope đó (xem 4.8). Trả:
```json
{
  "overall": "AC",
  "compile_error": null,
  "results": [{ "test": "1", "verdict": "AC", "time_ms": 3.2, "detail": "" }],
  "submission_id": "1797754311424"
}
```
- Mọi lần chấm (kể cả CE) đều được lưu vào `submissions/`, kèm `submission_id` trong response.

#### `GET /api/problems/{problem_id}/submissions`
- Yêu cầu đăng nhập và **chỉ trả submission của chính user đó** (`load_submissions` / `load_all_submissions` nhận `user_id`, `user_email` từ `get_current_user`); submission legacy không có `user_id`/`user_email` khớp bị ẩn.
- Query `?problemset_id=<id>` (tuỳ chọn). Trả `{ "problem_id", "problemset_id", "submissions", "current_unlocked", "hidden_current_count", ...review }`, sắp xếp mới nhất trước.
- Có `problemset_id`: `submissions` gồm mọi submission **của user** ở các problemset khác (luôn hiện) + submission của problemset hiện tại **chỉ khi user đã có ≥ 1 AC trong scope này**. Khi chưa có AC, current bị loại khỏi `submissions` và đếm ở `hidden_current_count`, `current_unlocked = false`.
- Không truyền `problemset_id`: đọc `submissions/unassigned/` + file phẳng cũ (chỉ nếu khớp chủ sở hữu); không áp dụng khoá (`current_unlocked = true`).
- `review_locked` / `review_ac_count` / `latest_ac_at` được tính riêng từ `all_subs` đã lọc theo user hiện tại.
- Sau khi user nộp AC trong problemset hiện tại, gọi lại API là `current_unlocked` chuyển `true` và các submission current của user đó xuất hiện (kể cả các lần WA trước đó).

#### `GET /api/problems/{problem_id}/submissions/{submission_id}`
- Yêu cầu đăng nhập. Sau khi đọc file JSON, kiểm tra quyền sở hữu qua `_submission_belongs_to_user`: nếu `user_id`/`user_email` không khớp user hiện tại (hoặc là submission legacy không có chủ sở hữu) → **403 Forbidden**.
- Query `?problemset_id=<id>` (tuỳ chọn). Trả full `SubmissionDetail` (code + kết quả) để UI nạp lại code cũ.
- Submission ở **problemset khác** (cũ) của chính user luôn đọc được bình thường.
- Submission thuộc **problemset hiện tại** chỉ đọc được khi đã có ≥ 1 AC trong scope đó của chính user; nếu chưa có thì trả **404** (kể cả biết `submission_id`). Điều này chặn việc bypass ẩn bằng cách gọi thẳng API chi tiết.

#### Announcements endpoints (SQLite)

| Endpoint | Quyền | Mô tả |
| --- | --- | --- |
| `GET /api/announcements` | public | Trả `{ announcements }` chỉ những bài `is_published = true`, sắp xếp pinned trước rồi `created_at` mới nhất trước; có `author_name`. |
| `GET /api/management/announcements` | `require_staff` | Trả toàn bộ (kể cả nháp), sắp xếp pinned trước. `user` → `403`. |
| `POST /api/management/announcements` | `require_staff` | Body `{ title, content_md, is_pinned?, is_published? }` → `201 { announcement }`; `author_id` lấy từ session, tiêu đề trống → `400`. |
| `PUT /api/management/announcements/{id}` | `require_staff` | Cập nhật từng phần (`title`, `content_md`, `is_pinned`, `is_published`), cập nhật `updated_at`; không thấy → `404`. |
| `DELETE /api/management/announcements/{id}` | `require_staff` | Xoá thông báo, trả `{ ok: true, id }`; không thấy → `404`. |

#### Staff submissions, rankings & exports (`admin`/`ta`, `user` → `403`)

| Endpoint | Mô tả |
| --- | --- |
| `GET /api/management/submissions` | `Depends(require_staff)`. Lọc `username` (khớp_username/email), `user_id`, `problem_id`, `problem_set_id`, `verdict`, `language`, `month` (`YYYY-MM`), phân trang `page` (mặc định 1), `page_size` (mặc định 50, tối đa 200). Trả `{ submissions, total, page, page_size, total_pages }`; mỗi record có `id, problem_id, problemset_id, language, overall, created_at, created_at_iso, month, user_id, user_email, username, display_name` (**không** kèm `code`). |
| `GET /api/management/submissions/{submission_id}` | `?problem_id=` tuỳ chọn (phân biệt id trùng giữa các bài). Trả `{ submission }` kèm `code` để xem trong modal staff. |
| `GET /api/management/submissions/{submission_id}/download` | `?problem_id=` tuỳ chọn. Trả `Content-Type: text/plain; charset=utf-8` + `Content-Disposition: attachment; filename="{username}_{verdict}_{submission_id}.txt"`, nội dung gồm header `Problem`, `Verdict`, `Language`, `Submitted At` rồi code. Tên file đi qua `_safe_export_segment`. |
| `GET /api/management/submissions/export-zip` | Lọc `problem_set_id`, `problem_id`, `month` (`YYYY-MM`), `only_ac: bool = False`. Đóng gói **trong bộ nhớ** (`io.BytesIO` + `zipfile`) thành `submission_problem_set.zip`, entry `{problem_id}/{username}_{verdict}_{submission_id}.txt` qua `_safe_zip_entry` (chặn `..`, `/` tuyệt đối, ký tự lạ). |
| `GET /api/management/rankings/monthly?month=YYYY-MM` | Mặc định tháng hiện tại (UTC); sai định dạng → `400`. Tổng hợp theo user: `total_submissions`, `total_ac`, `unique_ac_problems`, sắp xếp giảm dần theo `total_submissions` (rồi `total_ac`, `unique_ac_problems`, `username`). Trả `{ month, rankings: [{ rank, ... }] }`. |
| `GET /api/management/problemsets/{set_id}/solvers` | Trả `{ problem_set_id, solvers: { problem_id: [{ user_id, username, display_name, attempts, last_ac_time }] } }` cho mỗi bài trong problemset (chỉ AC). |

#### Problem-set ranking & dấu ✓ đã AC

| Endpoint | Quyền | Mô tả |
| --- | --- | --- |
| `GET /api/problem-sets/{set_id}/ranking` (alias `/api/problemsets/{ps_id}/ranking`) | `get_current_user` (mọi user đã đăng nhập, **không** bị khoá mật khẩu problemset) | Chỉ trả **dữ liệu tổng hợp** (`problem_set_id`, `title`, `problem_ids`, `rankings`): `rank`, `user_id`, `username`, `display_name`, `solved_count`, `total_submissions`, `last_ac_time`, `statuses` (`AC`/`ATTEMPTED`/`UNSOLVED` từng bài), `attempts`. Sắp xếp `solved_count` giảm dần rồi `last_ac_time` sớm nhất trước. **Không bao giờ** trả `source_code` hay submission của user khác cho `role = user`. |
| `GET /api/problemsets/{ps_id}` | public (mở khoá như cũ) | Khi problemset mở, gắn `is_solved: bool` cho từng `ProblemSummary` bằng **1 lượt quét** `_distinct_ac_problem_ids_for_scope()` trên submission của **current user** trong scope đó (`AC` → `True` vĩnh viễn, kể cả sau lần WA mới hơn). Dùng để hiện dấu ✓ xanh cạnh tên bài. |

### 4.6. Cách backend chấm input/output (chi tiết)

#### Chuẩn bị test
- Lấy tất cả stem có cả `*.in` và `*.out` trong `oj_data/<problem_id>/tests/`.
- Sắp xếp theo `natural_key` (để `2` đứng trước `10`).

#### Biên dịch / chạy theo ngôn ngữ
- `cpp`:
  - ghi code vào `main.cpp`
  - compile: `g++ -O2 -std=c++17 -Wall main.cpp -o main`
  - run: `./main`
- `c`:
  - ghi code vào `main.c`
  - compile: `gcc -O2 -std=c17 -Wall main.c -o main`
  - run: `./main`
- `python`:
  - ghi code vào `main.py`
  - không compile
  - run: `python3 main.py`

Tất cả chạy trong thư mục tạm (`tempfile.TemporaryDirectory()`), tự xoá sau khi chấm.

#### Chạy từng test case
Với mỗi test `<stem>`:
- Input: đọc `tests/<stem>.in` (UTF-8, `errors="replace"`) và truyền vào `stdin` của process.
- Expected: đọc `tests/<stem>.out`.
- Chạy bằng `subprocess.run(..., input=in_data, capture_output=True, text=True, timeout=time_limit)`.
- Đo thời gian bằng `time.perf_counter()` (ms).

Xác định verdict:
- **TLE**: quá `time_limit` (`subprocess.TimeoutExpired`).
- **RE**: process return code != 0 (kèm stderr/exit code trong `detail`).
- **AC/WA**: so sánh stdout của chương trình với output kỳ vọng sau khi chuẩn hoá.

#### Chuẩn hoá output trước khi so sánh (`normalize_output`)
Để giống judge kiểu CSES cơ bản:
- Đổi `\r\n` -> `\n`.
- `rstrip()` từng dòng (bỏ khoảng trắng/tab cuối dòng).
- Bỏ các dòng trống ở cuối file.

Sau đó so sánh chuỗi bằng nhau tuyệt đối:
- Bằng nhau -> `AC`
- Khác nhau -> `WA` (detail hiển thị 300 ký tự đầu của expected/got)

#### Quy tắc overall
- `overall` bắt đầu là `AC`.
- Gặp verdict đầu tiên khác `AC` thì khóa `overall` thành verdict đó (nhưng vẫn chạy tiếp các test còn lại).
- Nếu lỗi biên dịch: trả ngay `overall = CE`.

### 4.7. Status problemset theo thời gian & khoá sau khi end

Backend không dùng trực tiếp `status` lưu trong `problemsets.json` khi có lịch; hàm `derive_problemset_status()` tính lại theo `datetime.now()` mỗi lần trả API:

| Điều kiện | `status` trả về |
| --- | --- |
| Không đặt cả `date_time` lẫn `end_time` | `status` do người dùng chọn trong form (`manual_status`) |
| `now < date_time - 15 phút` | `not_yet` |
| `date_time - 15 phút <= now < date_time` | `start` (khoảng 15 phút trước giờ bắt đầu) |
| `date_time <= now <= end_time` | `on_going` |
| `now > end_time` | `end_time` |
| Chỉ đặt `end_time` (chưa tới giờ đó) | `on_going` |

- Hằng số cấu hình: `START_SOON_WINDOW_MINUTES = 15` trong `local-oj/app.py`.
- `date_time` / `end_time` nhận cả chuỗi `datetime-local` (`YYYY-MM-DDTHH:mm`) lẫn ISO có timezone; chuỗi không có timezone được hiểu là giờ địa phương.
- Nếu người dùng tự đổi `status` thành `end_time` trong Management (không có `end_time`), backend ghi `status_updated_at` làm mốc khoá.

Khoá mật khẩu sau khi end:
- Problemset có mật khẩu và `status === "end_time"` luôn trả `locked: true`, `problems: []` với token cũ (kể cả token còn trong cookie/sessionStorage).
- Người dùng phải gọi lại `POST /api/problemsets/{id}/unlock` với đúng mật khẩu; token mới có thời điểm cấp >= mốc end/status_updated_at nên được chấp nhận (`unlocked_after_end: true`).
- Nút **Khoá lại** trong breadcrumb xoá token và cờ mở lại; reload sau đó vẫn bắt nhập mật khẩu.

### 4.8. Ẩn submission của problemset hiện tại cho tới khi AC

Đây là **điều chỉnh** so với mục 18.(1) ở phần `update_session` (ban đầu tách hẳn submission theo problemset). Hành vi hiện tại:

| Scope submission | Hiện khi nào (chỉ cho **chính chủ sở hữu**) |
| --- | --- |
| Problemset **khác** (cũ) — cùng bài được dùng lại | Luôn hiện bình thường, kể cả chi tiết/code |
| Problemset **hiện tại** | Ẩn cho tới khi user nộp đạt **AC ít nhất 1 lần** cho bài đó trong problemset hiện tại |
| Chế độ **unassigned** | Hiện bình thường, không bị khoá |
| Submission của **user khác** hoặc **legacy không có `user_id`** | Luôn ẩn với `role = user` (list lọc bỏ; đọc chi tiết trả `403`); **`admin` / `ta` xem được tất cả** |

- Backend:
  - `load_submissions(..., user_id, user_email)` / `load_all_submissions(..., user_id, user_email)` lọc bằng `_submission_belongs_to_user` (`user_id` khớp, hoặc fallback `user_email`); legacy không có chủ sở hữu bị loại.
  - `current_scope_has_ac(problem_id, problemset_id, user_id, user_email)` kiểm tra có submission `overall == "AC"` **của đúng user** trong scope hiện tại.
  - `review_lock_state(problem_id, all_subs)` nhận `all_subs` đã lọc theo user → AC của người khác không mở khoá ôn tập cho user này.
  - `list_submissions()` trả `submissions` (cũ + current nếu đã mở), `current_unlocked`, `hidden_current_count`, `review_*` — tất cả ở phạm vi user hiện tại.
  - `get_submission()` kiểm tra ownership trước: khác user / legacy → **403** (miễn trừ `admin`/`ta`); còn submission của scope hiện tại chưa có AC của chính user → **404** (chặn bypass qua API chi tiết, miễn trừ `admin`/`ta`).
- Frontend: `fetchSubmissions()` nạp 3 giá trị trên; khối Submissions hiện dòng 🔒 "Submission của problemset hiện tại ({count}) sẽ hiện sau khi bạn nộp AC 1 lần. Các problemset cũ vẫn xem bình thường." Sau khi `handleCodeSubmit()` nhận `overall === "AC"`, hàm reload submissions → current hiện ra (cả các lần WA trước đó).
- Tính AC theo **từng bài trong từng problemset**: AC ở bài A/set X không mở submission của bài B/set X, và AC ở set Y không mở submission của set X.
- Ngoài ra, khối Submissions có nút **"Ẩn danh sách"/"Hiện danh sách"** để thu gọn/mở toàn bộ nội dung (độc lập với cơ chế khoá ở trên và với nút "Xem code" từng item); trạng thái này nằm trong cookie `local-oj-session` (`submissionsVisible`) nên reload vẫn giữ nguyên (xem mục (20)).

### 4.9. Queue chấm có giới hạn & khoá Management

#### Queue chấm (chống quá tải CPU khi 40–60 học sinh nộp cùng lúc)
- `POST /api/submit` **không** chạy biên dịch/chấm trực tiếp trên event loop nữa: tách thành `_run_submission()` chạy qua `asyncio.to_thread(...)`, được bảo vệ bởi `asyncio.Semaphore(JUDGE_MAX_CONCURRENT)`.
- `JUDGE_MAX_CONCURRENT` mặc định `1` (an toàn cho CPU đời cũ như Intel Core i7-7xxx); có thể đặt `2` nếu máy đủ mạnh. Các submission vượt giới hạn sẽ **xếp hàng chờ** thay vì chạy đồng loạt; chờ quá 300 giây trả `503`.
- Semanticaphore được tạo theo event loop hiện tại (`_get_judge_semaphore()`) để tránh lỗi khi reload/restart uvicorn.

#### Khoá Management / Admin (RBAC + tương thích mật khẩu host)
- **Cách mới (RBAC)**: tab **Management / Admin** hiển thị với `role = admin` hoặc `ta` (email admin trong `ADMIN_EMAILS`), **không cần nhập mật khẩu Management**. Backend dùng `require_admin` cho `/api/admin/*`, `require_staff` cho thông báo/submissions/rankings/export và `require_admin_or_management` cho mọi endpoint quản lý bài/problemset.
- **Cách cũ (vẫn giữ tương thích)**: nếu chưa đăng nhập Google admin, có thể mở khoá bằng mật khẩu host → token `X-Management-Token` (lưu `localStorage`, TTL 7 ngày). Tuy nhiên **user đã đăng nhập Google mà không phải admin luôn nhận `403`** kể cả khi có token này.
- Backend: `require_management` kiểm tra `X-Management-Token` trong `MANAGEMENT_TOKENS`; `require_admin_or_management` ưu tiên Google session `admin`, fallback sang `require_management`.
- Vai trò: `user` (mặc định, chỉ submission của mình + ranking tổng hợp problemset) · `ta` (xem mọi submission, quản lý thông báo, rankings/export; không quản lý bài/problemset/users) · `admin` (toàn quyền). Role đổi qua `PATCH /api/admin/users/{id}/role` hoặc tự promote từ `ADMIN_EMAILS` khi đăng nhập; không thể tự gỡ `admin` của chính mình.
- Mật khẩu: ưu tiên biến môi trường `MANAGEMENT_PASSWORD`; nếu không có thì tự sinh lần đầu, ghi vào `local-oj/oj_data/management_password.txt` (quyền `0600`, gitignored) và in ra log khi khởi động. Muốn đổi mật khẩu: đặt `MANAGEMENT_PASSWORD` rồi restart (token cũ tự vô hiệu).
- **Vì sao phải nhập mật khẩu Management?** Đây là yêu cầu bảo vệ: chỉ host mới được thêm/sửa bài, upload test/ảnh/PDF và chỉnh problemset; học sinh chỉ dùng tab Gym (đọc đề, submit, xem lịch sử). Mật khẩu `Y8ZGDuF04_VG` đã được tự sinh lần đầu khi import `app.py` và lưu tại `local-oj/oj_data/management_password.txt`. Nếu muốn dùng mật khẩu dễ nhớ: `MANAGEMENT_PASSWORD=my-secret ./run.sh`, hoặc xoá file `management_password.txt` rồi restart để tạo mật khẩu mới (được in ra terminal).
- **Lỗi `405 Method Not Allowed` khi đăng nhập Management**: không phải sai mật khẩu — process uvicorn **cũ** vẫn còn chạy trên cổng 8000 (chưa có `POST /api/management/unlock`, nên FastAPI trả `405`/`404` từ route fallback). Cách xử lý: dừng process cũ (`Ctrl+C` hoặc `kill <PID>` từ `lsof -i :8000`) rồi chạy lại `./run.sh`. Từ bản fix này, UI hiển thị riêng thông báo "Backend chưa được khởi động lại (405/404)" thay vì báo "Sai mật khẩu", và `run.sh` cảnh báo sớm nếu cổng 8000 đã có process.
- Reload trang: `GET /api/management/status` được gọi lúc mount để xác thực token trong `localStorage`; token hết hạn hoặc backend restart → tự về màn hình khoá.

### 4.10. Biên dịch C++ `<bits/stdc++.h>` trên macOS

- **Nguyên nhân**: trên macOS, `/usr/bin/g++` thực chất là **Apple Clang** (không phải GNU GCC) và **không đi kèm** header GCC-only `<bits/stdc++.h>`, nên code CSES/contest dùng `#include <bits/stdc++.h>` báo `fatal error: 'bits/stdc++.h' file not found` (verdict `CE`). Trên Linux/Docker (`g++` của GNU) header này có sẵn nên không lỗi.
- **Cách fix trong `local-oj/app.py`** (không cần cài thêm gì nếu đã có Homebrew GCC; trên máy này có `/opt/homebrew/bin/g++-16`):
  - `_detect_cpp_compiler()` kiểm tra thực tế từng ứng viên bằng lệnh biên dịch thử `#include <bits/stdc++.h>` (`-fsyntax-only`).
  - Thứ tự ưu tiên: `CPP_COMPILER` (nếu đặt) → GNU GCC Homebrew `/opt/homebrew/bin/g++-*`, `/usr/local/bin/g++-*`, `/opt/local/bin/g++-*` (sắp theo số phiên bản giảm dần) → `g++` / `clang++` / `c++`.
  - Nếu **không có compiler nào** hỗ trợ sẵn (chỉ có Apple Clang), tự thêm `-I <local-oj/compat>` để dùng `local-oj/compat/bits/stdc++.h` (shim include toàn bộ header chuẩn C++17, từng header bọc `#if __has_include(...)`).
  - Kết quả lưu ở `CPP_COMPILER_CMD` (và `C_COMPILER_CMD`), dùng trong `_run_submission()`; log `[Local OJ] C++ compiler: ...` in lúc khởi động để biết đang dùng compiler nào.
- **Nếu muốn tự cài GNU GCC trên macOS**: `brew install gcc` rồi restart `./run.sh` (backend sẽ tự chọn `g++-N` mới nhất). Docker runner (`Dockerfile.runner`) dùng Debian `g++` nên vẫn có `<bits/stdc++.h>` nguyên bản.

### 4.11. Thiết lập Google OAuth 2.0 trên server (`https://khanhhaoj.dev`)

1. Vào **Google Cloud Console → APIs & Services → Credentials → Create Credentials → OAuth client ID** (Application type: **Web application**).
2. Thêm vào **Authorized JavaScript origins**:
   - `http://localhost:5173`, `http://localhost:8000`
   - `https://khanhhaoj.dev`
3. Thêm vào **Authorized redirect URIs**:
   - `http://localhost:8000/api/auth/google/callback` (dev)
   - `https://khanhhaoj.dev/api/auth/google/callback` (production — phải khớp `GOOGLE_REDIRECT_URI`)
4. Tạo file `.env` trên server (đã gitignored, **không** commit; copy từ `.env.example`) với các biến bắt buộc:
   ```env
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=https://khanhhaoj.dev/api/auth/google/callback
   JWT_SECRET_KEY=<chuỗi ngẫu nhiên >= 48 ký tự>
   FRONTEND_BASE_URL=https://khanhhaoj.dev
   CORS_ORIGINS=https://khanhhaoj.dev,http://localhost:5173,http://localhost:8000
   ADMIN_EMAILS=your-email@gmail.com
   ```
   Sinh secret: `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`.
   `ADMIN_EMAILS` là email Google đã xác thực của host (phân cách dấu phẩy nếu nhiều admin); khi đăng nhập lần đầu sẽ tự động được cấp `role = admin` và thấy tab **Management / Admin**.
5. Cài dependency mới vào venv/service đang chạy backend:
   ```bash
   cd /home/khanhserver/khanhha_full_oj/local-oj
   .venv/bin/python -m pip install -r requirements.txt   # google-auth, PyJWT, requests
   ```
   (Nếu chạy Docker: `docker compose build local-oj && docker compose up -d local-oj`; compose tự truyền biến từ `.env` sang container.)
6. Deploy & restart: `git pull` + `sudo systemctl restart local-oj` (workflow `.github/workflows/deploy.yml` **không** ghi đè `.env` hay `local-oj/oj_data/`). Nếu service dùng `./run.sh`, script tự `source .env` và tự cài `requirements.txt`.
7. Kiểm tra: mở `https://khanhhaoj.dev` → bấm **Sign in with Google** → sau khi redirect về, topbar hiện tên/avatar (và badge `admin` nếu email nằm trong `ADMIN_EMAILS`); `GET /api/auth/me` trả `{ user }` kèm `role`; tab **Management / Admin → Users** hiện danh sách user; `POST /api/submit` hoạt động; `POST /api/auth/logout` xoá cookie.

---

## 5. Lưu ý / giới hạn (quan trọng khi dùng cá nhân)

- **Không sandbox**: code người dùng được chạy trực tiếp trên máy bằng `subprocess` (có thể đọc/xoá file, gọi mạng...). Chỉ dùng cho bản thân/máy tin cậy.
- **Timeout chỉ cho từng process run**: không giới hạn CPU/RAM/memory; chương trình có thể fork/process con.
- **Compile timeout**: C/C++ compile giới hạn 10s.
- **Queue chấm có giới hạn (đã thêm)**: `JUDGE_MAX_CONCURRENT` mặc định `1` (tối đa `2`), dùng `asyncio.Semaphore` + `asyncio.to_thread` nên các request dư xếp hàng chứ không chạy đồng loạt; chờ quá 300s trả 503. **Vẫn chưa có sandbox/isolate hoàn toàn** khi `JUDGE_MODE=local` (dùng `JUDGE_MODE=docker` để cô lập).
- **Dữ liệu local**: bài/test nằm trong `local-oj/oj_data/` (nên backup nếu cần).
- **Upload ZIP replace**: upload cùng `problem_id` sẽ ghi đè bài cũ (kể cả thư mục `submissions/` của bài đó).
- **Submission theo problemset & riêng tư theo user**: cùng 1 bài dùng lại ở 2 problemset sẽ có 2 lịch sử nộp riêng. Mỗi user **chỉ xem được submission/code của chính mình** (khác user hoặc legacy không có chủ sở hữu → ẩn / `403` khi gọi thẳng). Submission của problemset **cũ vẫn hiện** khi xem bài ở set khác; submission của problemset **hiện tại bị ẩn** cho tới khi chính user nộp AC 1 lần trong set đó (xem mục 4.8).
- **Server cũ trên cổng 8000**: sau khi cập nhật code, phải restart uvicorn nếu không sẽ gặp `405/404` ở `/api/management/unlock` và UI/API lệch phiên bản (`./run.sh` có cảnh báo phát hiện sớm).
- **macOS + `<bits/stdc++.h>`**: tự động xử lý (xem mục 4.10). Nếu vẫn `CE`, kiểm tra dòng `[Local OJ] C++ compiler:` trong terminal và thử `CPP_COMPILER=/opt/homebrew/bin/g++-16 ./run.sh`.
- **Cookie phiên**: `local-oj-session` chỉ lưu trạng thái UI + token mở khoá ở phía browser (7 ngày, `SameSite=Lax`); token vẫn nằm trong memory backend nên restart backend phải nhập lại mật khẩu. Problemset đã end tự động vô hiệu token cũ dù cookie còn.
- **Cookie đăng nhập Google**: `oj_session` (JWT, `HttpOnly; Secure; SameSite=Lax`, mặc định 7 ngày) khác với `local-oj-session` (chỉ trạng thái UI). Đăng nhập là bắt buộc để nộp bài/xem submissions; JWT ký bằng `JWT_SECRET_KEY` nên **không đổi secret khi đang có người dùng đăng nhập** (sẽ làm hết hạn tất cả session).
- **RBAC & `ADMIN_EMAILS`**: role được lưu trong `users.db` (`user`/`ta`/`admin`); email trong `ADMIN_EMAILS` được tự promote lên `admin` mỗi lần đăng nhập Google (không tự demote nếu xoá khỏi `.env`, phải đổi bằng tab **Users** hoặc `PATCH /api/admin/users/{id}/role`). Admin không thể tự gỡ quyền admin của chính mình. Mật khẩu Management (`X-Management-Token`) vẫn hoạt động cho API/client cũ, nhưng user đã đăng nhập Google mà không phải `admin` thì bị `403` ngay cả khi có token này.
- **Announcements & staff exports**: bảng `announcements` tự tạo trong `users.db` khi khởi động backend (không cần lệnh migration tay); chỉ `admin`/`ta` mới CRUD thông báo, xem mọi submission, tải `.txt`/ZIP và xem bảng xếp hạng tháng (`user` → `403`). Public ranking của problemset chỉ lấy dữ liệu tổng hợp, không lộ code/submission của người khác. Export ZIP nằm hoàn toàn trong RAM nên tránh ghi file tạm ra đĩa. Sau khi cập nhật frontend, chạy `./run.sh` (hoặc `npm --prefix local-oj-ui run build`) để rebuild `local-oj-ui/dist` rồi restart uvicorn.
- **CI/CD & dữ liệu server**: `.github/workflows/deploy.yml` chỉ `git pull` + `sudo systemctl restart local-oj`; `.env`, `local-oj/oj_data/users.db`, bài/test/submissions đều nằm ngoài git (gitignored) nên không bị ghi đè khi deploy. Luôn cài `requirements.txt` mới trước/sau khi restart nếu chạy trực tiếp bằng systemd.
- **HTTPS bắt buộc trên production**: `FRONTEND_BASE_URL=https://khanhhaoj.dev` → cookie tự bật `Secure`. Với dev HTTP cục bộ, cookie không được gắn `Secure` để browser vẫn lưu được; có thể ép bằng `AUTH_COOKIE_SECURE=true/false`.

## 6. Ý tưởng mở rộng (nếu cần)
- Thêm `requirements.txt` / `pyproject.toml` cho backend.
- Thêm giới hạn memory + sandbox (docker/nsjail/firejail).
- Hỗ trợ nhiều file test lớn hơn (streaming) và giới hạn kích thước upload.
- Tách frontend build để backend serve static (deploy 1 cổng).

## update_session

Phần này ghi lại các cập nhật đã làm trong phiên làm việc gần nhất (để lần sau đọc nhanh).

### 1) Gộp chạy dễ hơn (frontend + backend)
- Đã thêm `run.sh` ở root để chạy 1 lệnh:
  - tự tạo `local-oj/.venv` nếu chưa có
  - cài `local-oj/requirements.txt`
  - build `local-oj-ui` nếu chưa có `dist/index.html`
  - chạy `uvicorn app:app --host 127.0.0.1 --port 8000`
- Cập nhật `README.md` để hướng dẫn chạy 1 lệnh và cách chạy dev tách frontend/backend.

### 2) Fix lỗi kết nối frontend ↔ backend (proxy ECONNREFUSED)
- Vấn đề gặp: Vite proxy `/api` -> `127.0.0.1:8000` nhưng backend chưa chạy => lỗi `ECONNREFUSED /api/problems`.
- Cách xử lý:
  - chạy backend trước (hoặc dùng `run.sh`)
  - thêm CORS trong backend cho `localhost:5173` / `127.0.0.1:5173` để dev ổn định hơn
  - backend phục vụ luôn frontend build (`local-oj-ui/dist`) khi có build (single-process mode), tránh cần chạy 2 process.

### 3) Backend: thêm tính năng upload hình ảnh/PDF cho đề bài
- Sửa `local-oj/app.py`:
  - `POST /api/problems` nhận thêm field `images` (optional, nhiều file) và `pdf_files` (optional, nhiều file PDF).
  - Thêm `POST /api/problems/{problem_id}/images` để upload thêm ảnh cho bài đã có.
  - Thêm `POST /api/problems/{problem_id}/pdfs` để upload thêm PDF cho bài đã có.
  - Thêm `GET /api/problems/{problem_id}/assets/{filename}` để serve ảnh/PDF đính kèm.
  - `GET /api/problems` trả thêm `image_count`, `pdf_count`.
  - `GET /api/problems/{problem_id}` trả thêm `images`, `pdfs`.
- Lưu tài nguyên vào `oj_data/<problem_id>/assets/`.
- Validate cơ bản:
  - ảnh: `png/jpg/jpeg/gif/webp/bmp/svg`, tối đa 10MB/ảnh
  - PDF: `.pdf` (`application/pdf`), tối đa 20MB/file
  - sanitize tên file, tránh trùng tên

### 4) Frontend: nâng cấp UI + editor + upload ảnh/PDF
- Cập nhật `local-oj-ui/src/App.tsx`:
  - thêm **dark/light theme** (toggle trên topbar, lưu `localStorage` key `local-oj-theme`)
  - thêm **hiệu ứng tuyết** kiểu LeetCode (toggle bật/tắt)
  - thêm chọn ảnh/PDF khi tạo bài (`accept="image/*"` / `accept="application/pdf,.pdf"`, `multiple`)
  - nút **"Thêm ảnh"/"Thêm PDF"** và gallery nằm ở tab **Management** (bài đã chọn)
- Component mới:
  - `local-oj-ui/src/CodeEditor.tsx`: syntax highlight Prism C/C++/Python, Tab + auto-indent, shortcut `Alt + Enter`
  - `local-oj-ui/src/Snow.tsx`: canvas snowfall
  - `local-oj-ui/src/Fireworks.tsx`: canvas pháo hoa
  - `local-oj-ui/src/BackgroundSlideshow.tsx`: slideshow nền 10s / opacity 0.33
- Style/types: `App.css` (theme, editor, asset preview, tabs, banner, fireworks, nền), `types.ts` (`ProblemAsset`, `image_count/pdf_count`, `images/pdfs`, submission types).

### 5) Preview asset theo kiểu bấm mới xem
- Ảnh và PDF trong trang Gym không auto-render nội dung nữa.
- Mỗi asset là thẻ `asset-card` với nút **Xem/Ẩn** (`expandedAssets[url]`); chỉ khi mở mới render `<img>` / `<iframe>`.
- Vẫn có link **"Mở tab mới"** cho từng file.

### 6) Phân chia nội dung Gym / Management + pháo hoa
- Thanh tab trên đầu trang: **Gym** (giải đề) và **Management** (thêm bài riêng, quản lý bài).
- Header đổi thành `LOCAL OJ` + phụ đề `Gym luyện thuật toán · Management quản lý đề`.
- Khi submit xong mà `overall === "AC"` và mọi test đều `AC`: bật `Fireworks` + banner "🎉 Chúc mừng!..." (tự tắt sau 4.5s).

### 7) Background slideshow
- Copy 5 ảnh từ `backgroud_img/` vào `local-oj-ui/public/bg/` (`Your paragraph text.png` -> `Your-paragraph-text.png`).
- `BackgroundSlideshow.tsx`: đổi ảnh mỗi `10000ms`, opacity ảnh active `0.33`, fade 900ms, có overlay nhẹ; nội dung/header nằm trên nền (`z-index`).
- Kiểm tra: `GET /bg/icpc_cover.jpeg` trả `200`.

### 8) Shortcut Alt + Enter
- `CodeEditor.tsx`: nhận `onSubmitShortcut`, bắt `e.altKey && e.key === "Enter"` -> `preventDefault()` + gọi callback (không chèn dòng mới).
- `App.tsx`: callback gọi `handleCodeSubmit()` khi `!isSubmitting`; thêm hint `Alt + Enter để submit` dưới editor.

### 9) Lịch sử Submission + reset code khi đổi bài
- Backend `local-oj/app.py`:
  - thêm `import json`; hàm `save_submission()` lưu mỗi lần chấm thành `oj_data/<problem_id>/submissions/<timestamp>.json` (cả trường hợp CE).
  - `load_submissions()` trả metadata mới nhất trước + `code_preview` 120 ký tự.
  - Mọi response `/api/submit` đều kèm `submission_id`.
  - Thêm `GET /api/problems/{problem_id}/submissions` và `GET /api/problems/{problem_id}/submissions/{submission_id}`.
- Frontend:
  - `types.ts`: thêm `SubmissionSummary`, `SubmissionDetail`, `submission_id?`.
  - `App.tsx`: state `submissions`, `selectedSubmissionId`; `fetchSubmissions()` sau khi submit và khi chọn bài; khối **Submissions** trong Gym (bấm 1 item -> `handleOpenSubmission` nạp lại language/code/time_limit/results).
  - **`handleSelectProblem()` đặt lại `code = CODE_TEMPLATES[language]`** và clear `result`/`selectedSubmissionId` -> sang bài mới là code về format ban đầu.
  - `App.css`: style danh sách submission (item active, meta, preview code).

### 10) Kiểm tra đã thực hiện
- `python3 -m py_compile local-oj/app.py` (pass).
- `npm --prefix local-oj-ui run build` (pass, sau mỗi thay đổi).
- Test API thực tế:
  - `GET /api/problems` OK (có `image_count`, `pdf_count`)
  - `POST /api/problems/{id}/images`, `/pdfs` OK
  - `GET /api/problems/{id}` trả `images`/`pdfs` OK
  - `GET /api/problems/{id}/assets/<file>` trả ảnh/PDF OK (`200`)
  - `POST /api/submit` trả `submission_id`; `GET .../submissions` và `GET .../submissions/{id}` trả đúng lịch sử (dữ liệu test đã dọn sau khi kiểm tra).

### 11) Ghi chú vận hành
- Nếu frontend báo `ECONNREFUSED 127.0.0.1:8000`: backend chưa chạy.
- Nếu chạy single-process (`./run.sh`) thì mở `http://127.0.0.1:8000`; mọi thay đổi frontend cần `npm --prefix local-oj-ui run build` rồi refresh (backend serve `dist`).
- Nếu dev Vite (`npm run dev`) thì mở `http://localhost:5173` và vẫn cần backend port `8000`.
- Ảnh/PDF lưu local trong `local-oj/oj_data/<problem_id>/assets/`; submission lưu trong `.../submissions/` (chưa có UI xóa riêng).
- Upload lại cùng `problem_id` sẽ **xoá cả thư mục bài** (kể cả assets/submissions cũ).

### 12) Fix format code ở phần Submission + nút Xem code
- Backend: `code_preview` giữ lại tối đa 10 dòng / 600 ký tự (thay vì cắt phẳng 120 ký tự một dòng).
- `local-oj-ui/src/CodeViewer.tsx` (mới): hiển thị code submission chế độ read-only, highlight Prism theo ngôn ngữ, có cột số dòng.
- `local-oj-ui/src/App.tsx`:
  - state `viewingSubmission`, `viewingSubmissionId`.
  - mỗi submission là 1 item có nút **"Xem code"** (thay vì bấm cả item để nạp thẳng vào editor).
  - modal xem code: header verdict/ngôn ngữ/thời gian, vùng code scroll được, 2 nút **Đóng** và **Nạp code này vào editor**.
  - đổi bài mới cũng đóng modal đang mở.
- `local-oj-ui/src/App.css`: style preview `white-space: pre-wrap` (giữ xuống dòng), nút "Xem code", backdrop/modal, code viewer (gutter + code).
- Kiểm tra: `python3 -m py_compile local-oj/app.py` OK; `npm --prefix local-oj-ui run build` OK; test `POST /api/submit` + `GET .../submissions` trả `code_preview` có `\n` (dữ liệu test đã dọn).

### 13) Xem/ẩn code trong Submission
- Thêm state `expandedSubmissionCodes`, `submissionCodeCache`, `loadingSubmissionCodeId`, `modalCodeVisible`.
- Mỗi submission item có nút **"Xem code" / "Ẩn code"**: khi xem thì fetch full chi tiết (cache lại) và render `CodeViewer` ngay dưới item; khi ẩn thì gỡ code block đi.
- Thêm nút **"Chi tiết"** để mở modal như cũ; trong modal cũng có nút **"Ẩn code" / "Hiện code"** (hiện placeholder "Code đã được ẩn.").
- Đổi bài mới reset toàn bộ trạng thái xem/ẩn + cache submission.
- `App.css`: style khối code inline (border, header actions, max-height 320px, scroll) và nút ẩn/hiện.
- Kiểm tra: `npm --prefix local-oj-ui run build` OK (không đổi backend, chỉ cần refresh trang).

### 14) Đa ngôn ngữ UI (Việt / Anh / Trung phồn thể)
- Thêm `local-oj-ui/src/i18n.ts`:
  - `Locale = "vi" | "en" | "zh-TW"`, nhãn nút `VI / EN / 繁中`.
  - Dictionary đầy đủ cho 3 ngôn ngữ (header, tab, form, submit, kết quả, submission, modal, thông báo upload...).
  - `t(locale, key, vars?)` thay biến `{count}`, `{id}`, `{name}`...; `formatDate(locale, ts)` theo `vi-VN / en-US / zh-TW`.
  - `getInitialLocale()` đọc `localStorage` (`local-oj-locale`), mặc định `vi`.
- `App.tsx`: state `locale`, effect lưu localStorage + set `lang`, bộ chọn ngôn ngữ trên topbar; mọi chuỗi hiển thị và thông báo động dùng `t(locale, ...)` (backend trả lỗi được thay bằng message đã dịch).
- `App.css`: style `.locale-switcher` / `.locale-btn` (nút active dùng màu accent).
- Kiểm tra: `npm --prefix local-oj-ui run build` OK; không đổi backend, chỉ cần refresh trang.

### 15) Chỉnh sửa bài trực tiếp trong Management
- Vấn đề: clicking bài trong danh sách Management gọi `handleSelectProblem()` -> tự `setView("gym")`, làm người dùng bị nhảy sang trang giải đề.
- Backend: thêm `PUT /api/problems/{problem_id}` (Form `title`, `statement`) ghi đè `meta.txt` / `statement.txt`, giữ nguyên tests/assets/submissions.
- Frontend:
  - Thêm `handleSelectProblemInManagement(id)`: tải chi tiết bài, nạp `editTitle`/`editStatement`, reset trạng thái submit/submission nhưng **không đổi `view`**.
  - Danh sách bài trong tab Management dùng handler mới. Upload ảnh/PDF cũng dùng handler này nên không còn nhảy sang Gym.
  - Khu vực "Đang chọn" thay đoạn statement tĩnh bằng form **Chỉnh sửa bài tập** (input tiêu đề + textarea đề + nút **Lưu thay đổi**); gọi `handleSaveProblem()` -> `PUT`, cập nhật `selectedProblem`, `problems`, hiển thị thông báo `editMsg`.
  - State mới: `editingProblemId`, `editTitle`, `editStatement`, `editMsg`.
  - i18n thêm keys `editProblem`, `saveChanges`, `savedChanges`, `saveError`; cập nhật `manageDesc` cho 3 ngôn ngữ.
- `App.css`: style `.edit-problem-block`.
- Kiểm tra: `python3 -m py_compile local-oj/app.py` OK; `npm --prefix local-oj-ui run build` OK; test API tạo bài tạm -> `PUT` đổi title/statement -> `GET` trả giá trị mới -> xoá bài tạm.

### 16) Thêm `.gitignore`, tự đóng cặp ngoặc ở CodeEditor, và tính năng Problemset (Backend + Frontend)
- **`.gitignore` (root)**:
  - Thêm cấu hình chuẩn để push GitHub: bỏ qua `.venv/`, `__pycache__/`, `node_modules/`, `local-oj-ui/dist/`, `local-oj/oj_data/` (dữ liệu bài, test, submissions, `problemsets.json`), `.env`, file log, metadata OS/WSL (`*:Zone.Identifier`, `.DS_Store`, `Thumbs.db`), cấu hình IDE.
- **Tự đóng cặp ngoặc trong `local-oj-ui/src/CodeEditor.tsx`**:
  - Gõ `(`, `[`, `{` tự động chèn `()`, `[]`, `{}` và đặt con trỏ ở giữa (nếu đang bôi đen đoạn text sẽ bọc text đó trong cặp ngoặc).
  - Gõ `)`, `]`, `}` khi ký tự kế tiếp trùng sẽ nhảy con trỏ qua thay vì chèn trùng.
  - Bấm `Backspace` giữa cặp rỗng `(|)`, `[|]`, `{|}` sẽ xoá cả hai ký tự.
  - Bấm `Enter` giữa cặp ngoặc khớp sẽ tự tách thành 3 dòng có thụt lề ở giữa.
  - Dùng `pendingSelectionRef` + `useLayoutEffect` để giữ vị trí con trỏ ổn định khi gõ nhanh.
- **Backend `local-oj/app.py` — Problemsets**:
  - Lưu dữ liệu tại `local-oj/oj_data/problemsets.json` (tự động gitignored, ghi atomic qua file `.tmp`).
  - Hỗ trợ đầy đủ trường: `title`, `date_time` (ngày & giờ bắt đầu), `end_time` (tuỳ chọn), `tags`, `status` (`not_yet | start | on_going | end_time`), `password` (tuỳ chọn, hash PBKDF2-HMAC-SHA256 + salt ngẫu nhiên, xác thực `hmac.compare_digest`), `problem_ids`.
  - Thêm các endpoint: `GET /api/problemsets`, `GET /api/problemsets/manage`, `GET /api/problemsets/unassigned`, `POST /api/problemsets`, `GET /api/problemsets/{ps_id}`, `POST /api/problemsets/{ps_id}/unlock`, `PUT /api/problemsets/{ps_id}`, `DELETE /api/problemsets/{ps_id}`.
  - Mở rộng `POST /api/problems` nhận thêm `problemset_id` (tuỳ chọn) để gán trực tiếp bài mới vào problemset.
  - `list_problems()` và `existing_problem_ids()` bỏ qua thư mục bắt đầu bằng `_` hoặc `.`.
- **Frontend (`types.ts`, `i18n.ts`, `App.tsx`, `App.css`)**:
  - Gym hiển thị **Problemsets Lobby** trước khi đi vào bài tập, có tìm kiếm theo tên/tag, lọc theo `status` và `tag`, hiển thị badge status màu riêng, lịch bắt đầu/kết thúc, tags, icon khoá mật khẩu, và thẻ bài tập chưa phân loại (`unassigned`) để giữ tương thích với các bài cũ (`1`, `494`, `11541`, `11636`).
  - Click problemset có mật khẩu mở modal nhập mật khẩu; token mở khoá lưu trong `sessionStorage` (`local-oj-ps-tokens`) và có nút **Khoá lại** trong thanh breadcrumb.
  - Tab **Management** tách 2 sub-tab: **Problemsets** (tạo/sửa/xoá problemset, gán bài bằng checkbox, đổi/xoá mật khẩu) và **Problems** (giao diện cũ + dropdown gán Problemset tuỳ chọn khi thêm bài).
  - Bổ sung đầy đủ key đa ngôn ngữ (`vi` / `en` / `zh-TW`) trong `src/i18n.ts`.
- **Kiểm tra**:
  - `python3 -m py_compile local-oj/app.py` (pass).
  - `npm --prefix local-oj-ui run build` (pass, `tsc -b && vite build`).
  - `npm --prefix local-oj-ui run lint` (0 errors, 1 warning sẵn có `set-state-in-effect` trong `App.tsx`).
  - Test luồng API Problemset end-to-end (list, unassigned, create có password, verify ẩn hash/salt, locked 403 khi sai mật khẩu, unlock lấy token, đọc bài khi đúng token, update status/tags/clear_password, validate status sai 400, delete không xoá bài gốc) — tất cả đều pass và dữ liệu tạm đã được dọn sạch.
  - Kiểm tra thứ tự route FastAPI: `/api/problemsets/manage` và `/api/problemsets/unassigned` đứng trước `/api/problemsets/{ps_id}`.

### 17) Shortcut submit cho macOS + tự đóng ngoặc kép/ngoặc đơn trong CodeEditor
- **`local-oj-ui/src/CodeEditor.tsx`**:
  - Thêm nhận diện `Cmd + Enter` (`e.metaKey && e.key === "Enter"`) để submit, giữ nguyên `Alt + Enter` cho các hệ khác.
  - Thêm tự đóng ngoặc kép và ngoặc đơn: gõ `'` hoặc `"` sẽ tự chèn `''` / `""` và đặt con trỏ ở giữa (nếu đang bôi đen sẽ bọc vùng chọn).
  - Khi ký tự kế tiếp đã là cùng dấu `'` / `"` thì bấm `'` / `"` sẽ nhảy qua (skip) thay vì chèn trùng.
  - `Backspace` giữa cặp rỗng `''` hoặc `""` sẽ xoá cả hai dấu.
  - Vẫn giữ nguyên hành vi cũ cho `()`, `[]`, `{}`, Tab, auto-indent và tách dòng giữa ngoặc.
- **`local-oj-ui/src/App.tsx` + `local-oj-ui/src/i18n.ts`**:
  - Cập nhật hint dưới editor thành `Alt/Cmd + Enter` (đa ngôn ngữ vi/en/zh-TW) để người dùng macOS thấy rõ phím tắt.
- **Kiểm tra**:
  - `npm --prefix local-oj-ui run build` (pass).

### 18) Submission riêng theo Problemset + status theo lịch + auto-lock khi end + cookie phiên

Theo yêu cầu xử lý 4 điểm: tạo problemset mới dùng lại bài cũ không được mang submission cũ, status chạy theo thời gian, end thì khoá lại và phải nhập lại mật khẩu, reload vẫn giữ trạng thái người dùng.

#### (1) Tách submission theo Problemset
- Backend `Submission` thêm `problemset_id: str = ""`; `save_submission()` ghi vào `oj_data/<problem_id>/submissions/<problemset_id>/<timestamp>.json` (rỗng → `submissions/unassigned/`). ID submission được cấp tăng dần theo ms để không trùng khi nộp cùng lúc ở 2 scope.
- `GET /api/problems/{pid}/submissions?problemset_id=...` và `GET .../submissions/{sid}?problemset_id=...` ban đầu chỉ đọc trong scope đó, đọc scope khác trả 404; không truyền query thì đọc `unassigned/` + file phẳng cũ (tương thích dữ liệu cũ). **Đã sửa ở mục (19)**: giờ submission scope khác (cũ) hiện bình thường, còn scope hiện tại bị ẩn tới khi có AC trong scope đó.
- Frontend `fetchSubmissions()`, `fetchSubmissionDetail()` gửi `activeProblemset?.id`; `handleCodeSubmit()` gửi `problemset_id` trong body. Đổi problemset/đổi bài đều reset danh sách submission.
- **Đã điều chỉnh ở mục (19)**: ban đầu hiểu là problemset mới "không lấy lại" submission cũ; theo yêu cầu sửa lại thì submission problemset cũ **vẫn hiện**, chỉ submission problemset hiện tại bị ẩn tới khi AC 1 lần.

#### (2) Status tự động theo thời gian
- Thêm `parse_schedule_ms()`, `derive_problemset_status()`; `START_SOON_WINDOW_MINUTES = 15`.
- `serialize_problemset()` trả `status` (tính theo lịch) + `manual_status` (giá trị form). Không đặt lịch thì dùng `manual_status`. Có lịch: trước start 15p = `not_yet`, 15p trước start = `start`, trong lịch = `on_going`, quá `end_time` = `end_time`.
- UI form tạo/sửa problemset có dòng ghi chú "tự động theo lịch", bộ lọc lobby dùng `status` đã tính; `handleSelectProblemsetForEdit()` nạp `manual_status` để form không bị ghi đè bởi status tự động.

#### (3) Đã end + có mật khẩu thì khoá, nhập lại mật khẩu để mở
- `UNLOCK_TOKENS` đổi từ `set` sang `{token: issued_at_ms}`.
- `is_problemset_unlocked()` khi `status === "end_time"` chỉ chấp nhận token có `issued_at >= end_time` (hoặc `status_updated_at` nếu end thủ công). `GET /api/problemsets/{id}` trả `locked: true`, `problems: []`, `unlocked_after_end: false` với token cũ.
- `POST /api/problemsets/{id}/unlock` vẫn xác thực mật khẩu như cũ, cấp token mới kèm `reunlocked: true`. Frontend lưu cờ `reunlockedPsIds`, hiển thị badge "Đã mở lại sau khi end"; lobby hiện 🔒 và modal có thông báo "Đã hết thời gian. Nhập lại mật khẩu để mở khoá.".
- Đổi mật khẩu / xoá problemset / tự chuyển status sang `end_time` đều xoá token + cờ mở lại trên UI.

#### (4) Cookie lưu trạng thái người dùng
- Cookie `local-oj-session` (7 ngày, `SameSite=Lax`) lưu `{ activeProblemsetId, activeUnassigned, selectedProblemId, view, unlockedTokens, reunlockedPsIds, submissionsVisible }`; vẫn giữ sessionStorage `local-oj-ps-tokens` để tương thích.
- `readSessionCookie()` / `writeSessionCookie()` trong `App.tsx`; effect mount đọc cookie → refresh API → mở lại problemset/bài đang dùng (nếu token đã bị vô hiệu do end thì mở modal nhập mật khẩu). `sessionRestored` chặn ghi cookie lúc state còn rỗng.

#### Kiểm tra đã thực hiện
- `python3 -m py_compile local-oj/app.py` (pass).
- `npm --prefix local-oj-ui run build` (pass) và `npm --prefix local-oj-ui run lint` (0 warning).
- Test logic backend bằng venv (`local-oj/.venv/bin/python`) với `DATA_DIR` tạm: 5 case status theo lịch (not_yet/start/on_going/end/manual), token cũ bị từ chối sau end + token mới sau nhập mật khẩu được chấp nhận, submission tách 2 problemset và không đọc chéo scope — tất cả pass; dữ liệu thật trong `local-oj/oj_data/` không bị chỉnh sửa. (Riêng phần "không đọc chéo scope" đã được đổi ở mục (19).)

### 19) Sửa lại cơ chế submission: ẩn current tới khi AC, old vẫn hiện

Người dùng đính chính sau câu hỏi làm rõ: "chỉ ẩn problem set hiện tại cho đến khi AC một lần, còn những problem set cũ thì vẫn hiện bình thường". Chi tiết ở mục **4.8**.

- **Backend `local-oj/app.py`**:
  - Thêm `all_submission_dirs()` / `load_all_submissions()` (gộp mọi scope) và `current_scope_has_ac()`.
  - `GET /api/problems/{pid}/submissions?problemset_id=X`: trả `submissions` = mọi scope **khác X** + scope X **chỉ khi đã có AC trong X**; kèm `current_unlocked`, `hidden_current_count`. Không truyền query → giữ nguyên chế độ unassigned, không khoá.
  - `GET .../submissions/{sid}?problemset_id=X`: submission scope khác luôn đọc được; submission scope X trả 404 nếu X chưa có AC (chặn bypass).
- **Frontend**:
  - `types.ts`: thêm `SubmissionListResponse`.
  - `App.tsx`: thêm state `currentUnlocked`, `hiddenCurrentCount`; `fetchSubmissions()` nạp cả 3; đổi bài/problemset reset chúng; khối Submissions hiện dòng 🔒 `hiddenCurrentHint` khi `!currentUnlocked && hiddenCurrentCount > 0`.
  - `i18n.ts`: thêm key `hiddenCurrentHint` cho vi/en/zh-TW.
  - `App.css`: style `.submissions-locked-notice`.
- **Kiểm tra**: `python3 -m py_compile local-oj/app.py` OK; `npm --prefix local-oj-ui run build` OK; `npm --prefix local-oj-ui run lint` OK; test venv với `DATA_DIR` tạm: old-set WA+AC hiện ngay, new-set WA bị ẩn + chi tiết 404, sau khi thêm AC vào new-set thì cả 4 submission hiện và chi tiết mở được, unassigned không đổi — tất cả pass, dữ liệu thật không bị đụng.

### 20) Thêm nút ẩn/hiện cả khối Submissions

Yêu cầu: "add hide and show feature for submission part" — tách biệt với nút "Xem code/Ẩn code" có sẵn trên từng submission.

- **Frontend `local-oj-ui/src/App.tsx`**:
  - `SavedSession` thêm `submissionsVisible?: boolean`.
  - State `submissionsVisible` khởi tạo từ `readSessionCookie().submissionsVisible !== false` (mặc định là hiện).
  - Header khối Submissions: bọc `<h3>` + badge trong `.submissions-header-title`, thêm nút `.submissions-toggle-btn` với `aria-expanded={submissionsVisible}`, label `hideSubmissions`/`showSubmissions`, onClick đảo state.
  - Toàn bộ nội dung (notice 🔒 + empty state + danh sách) nằm trong `{submissionsVisible && (<>...</>)}`; header/badge vẫn hiện khi đã ẩn.
  - `writeSessionCookie()` ghi thêm `submissionsVisible` và đưa vào dependency list của effect ghi cookie.
- **`i18n.ts`**: thêm `hideSubmissions` / `showSubmissions` cho vi ("Ẩn danh sách"/"Hiện danh sách"), en ("Hide list"/"Show list"), zh-TW ("隱藏列表"/"顯示列表").
- **`App.css`**: thêm `.submissions-header-title` (flex, gap 8px) và `.submissions-toggle-btn` (border/padding như `.submission-view-btn`), giữ badge sát tiêu đề còn nút nằm bên phải.
- **Backend**: không đổi (chỉ là UI collapse; dữ liệu vẫn được fetch đúng như mục (19)).
- **Kiểm tra**: `npm --prefix local-oj-ui run lint` (0 warning) OK; `npm --prefix local-oj-ui run build` OK.

### 21) Queue chấm tối đa 1–2 submission + khoá Management bằng mật khẩu + sửa Code Editor

Ba yêu cầu xử lý (máy CPU Intel gen 7, 40–60 học sinh dùng cùng lúc):

#### (1) Giới hạn queue chấm (chống treo CPU)
- **Backend `local-oj/app.py`**:
  - Thêm `JUDGE_MAX_CONCURRENT` (mặc định `1`, đặt `2` nếu máy khỏe) + `_get_judge_semaphore()` (`asyncio.Semaphore` gắn với event loop hiện tại).
  - Tách phần biên dịch/chạy test từ `submit_code()` sang `_run_submission()`; `POST /api/submit` giờ `await asyncio.wait_for(sem.acquire(), timeout=300)` rồi `await asyncio.to_thread(_run_submission, sub)`, `finally: sem.release()`. Quá 300s chờ → `503`.
  - `docker-compose.yml`: thêm `JUDGE_MAX_CONCURRENT` (default `1`) và `MANAGEMENT_PASSWORD`.
- **Kiểm tra**: chạy 4 submit Python `sleep(0.3)` đồng thời qua uvicorn thật → cả 4 `AC`, tổng thời gian ~1.4s (tuần tự theo queue), không chạy cùng lúc.

#### (2) Khoá Management bằng mật khẩu
- **Backend `local-oj/app.py`**:
  - Thêm `MANAGEMENT_PASSWORD` (env) hoặc tự sinh mật khẩu ngẫu nhiên lưu `oj_data/management_password.txt` + in ra terminal lúc khởi động.
  - Thêm `POST /api/management/unlock`, `GET /api/management/status`, `MANAGEMENT_TOKENS` (TTL 7 ngày, gia hạn khi dùng) và dependency `require_management` (`X-Management-Token`).
  - Gắn `Depends(require_management)` vào mọi endpoint quản lý: `GET /api/problemsets/manage`, `POST/PUT/DELETE /api/problemsets*`, `POST /api/problems`, `/bulk-import`, `PUT /api/problems/{id}`, `POST .../tests`, `.../images`, `.../pdfs`.
- **Frontend (`App.tsx`, `i18n.ts`, `App.css`)**:
  - State mới `managementToken`, `managementUnlocked`, `mgmtPasswordInput`, `mgmtUnlockMsg`, `mgmtUnlocking`; `handleManagementUnlock()`, `handleManagementLock()`, `mgmtFetch()` (tự gắn header, tự khoá khi `401`); check `GET /api/management/status` lúc mount.
  - Tab Management khi chưa mở khoá chỉ render thẻ 🔒 nhập mật khẩu; khi mở rồi có nút **"Khoá lại"**.
  - Thêm key i18n `mgmt*` cho VI / EN / 繁中 và CSS `.mgmt-lock-*`, `.form-error`, `.form-success`.

#### (3) Sửa Code Editor bị "clunky"
- **Frontend `local-oj-ui/src/CodeEditor.tsx` + `App.css`**:
  - Thêm **cột số dòng** (`.code-editor-gutter`) đồng bộ cuộn dọc với textarea; dùng `line-height: 22px` cố định cho cả 3 lớp (gutter/highlight/textarea), `wrap="off"`, font/padding khớp nhau, eliminate `margin-bottom: 10px` và focus outline của rule `textarea` toàn cục.
  - Hiện placeholder khi editor trống (trước đây text `color: transparent` nên không thấy placeholder).
  - Chuẩn hoá `\r\n` / `\r` về `\n`, bỏ `"\n"` thừa luôn nối vào cuối highlight (chỉ thêm 1 dấu cách nếu kết thúc bằng `\n`) → không lệch dòng cuối.
  - Nhận diện **IME / Undo-Redo** (`isComposing`, `keyCode 229`, Ctrl/Cmd+Z/Y) không chặn phím của trình gõ tiếng Việt/Undo.
  - Auto-close ngoặc/ngoặc kép **thông minh hơn**: không tự chèn cặp khi đang ở trong chuỗi/comment hoặc ngay trước ký tự chữ/số (`if (|x > 0)`, `printf("it's|")`...); nhảy qua dấu đóng chuỗi hợp lý.
  - Thêm `Shift+Tab` bỏ thụt lề và `Tab` với vùng chọn thụt cả đoạn; giữ nguyên Tab/Enter auto-indent, tự đóng `() [] {} '' ""`, Backspace xoá cặp rỗng, `Alt/Cmd+Enter` submit.
- **Kiểm tra**: `python3 -m py_compile local-oj/app.py` OK; `npm --prefix local-oj-ui run build` OK; `npm --prefix local-oj-ui run lint` (0 warning) OK; test API bằng uvicorn + `DATA_DIR` tạm: 401 khi chưa unlock, 403 sai mật khẩu, 200 sau unlock, queue 4 submit tuần tự — tất cả pass.

### 22) Đăng nhập Management bị `405` / giải thích mật khẩu + sửa `<bits/stdc++.h>` trên macOS

#### Vấn đề 1: "Tại sao phải nhập mật khẩu `Y8ZGDuF04_VG`? Tại sao 405 Method Not Allowed, không đăng nhập được Management?"
- **Giải thích mật khẩu**: theo yêu cầu khoá Management để chỉ host thêm/sửa bài, backend tự sinh mật khẩu ngẫu nhiên lần đầu khởi động và lưu tại `local-oj/oj_data/management_password.txt` (`Y8ZGDuF04_VG`, quyền `0600`). Đặt mật khẩu riêng bằng `MANAGEMENT_PASSWORD=... ./run.sh`; muốn tạo mật khẩu khác thì xoá file trên rồi restart.
- **Nguyên nhân 405**: process uvicorn đang chạy trên `127.0.0.1:8000` (PID 80656, khởi động 14:40) là **code cũ**, chưa có route `POST /api/management/unlock` (openapi lúc đó chỉ có 17 path, không có `/api/management/*`). Browser gửi POST tới route fallback `GET /{full_path:path}` → FastAPI trả `405 Method Not Allowed` (`allow: GET`), UI lại hiển thị chung "Sai mật khẩu quản lý" nên rất khó hiểu.
- **Cách fix**:
  - Restart server với code mới (đã dừng PID 80656 và chạy lại `./run.sh` → `POST /api/management/unlock` trả `200`, `/api/management/status` trả `{"unlocked":true}`).
  - `local-oj-ui/src/App.tsx`: nếu unlock nhận `405`/`404` hoặc lỗi mạng → hiện thông báo riêng `mgmtServerOutdated` ("Backend chưa được khởi động lại... chạy lại ./run.sh") thay vì báo sai mật khẩu; bổ sung kiểm tra `GET /api/management/status` lúc mount để khôi phục token `localStorage`.
  - `local-oj-ui/src/i18n.ts`: thêm key `mgmtServerOutdated` cho VI / EN / 繁中.
  - `run.sh`: tự build lại frontend khi `src/` mới hơn `dist`, cảnh báo nếu cổng 8000 còn process cũ, in gợi ý đặt `MANAGEMENT_PASSWORD`.

#### Vấn đề 2: macOS không biên dịch được `#include <bits/stdc++.h>` cho C++
- **Nguyên nhân**: `/usr/bin/g++` trên macOS là Apple Clang 21 (`Apple clang version 21.0.0`, target `arm64-apple-darwin`), **không có** `bits/stdc++.h` (header riêng của GNU libstdc++); thử biên dịch trực tiếp cho `fatal error: 'bits/stdc++.h' file not found`. Máy có sẵn Homebrew GCC 16 tại `/opt/homebrew/bin/g++-16` (có `/opt/homebrew/Cellar/gcc/16.2.0/include/c++/16/.../bits/stdc++.h`).
- **Cách fix**:
  - Thêm `local-oj/compat/bits/stdc++.h`: shim include các header chuẩn C++17 (mỗi cái bọc `#if __has_include(...)`) để Apple Clang biên dịch được code dùng `<bits/stdc++.h>`.
  - `local-oj/app.py`: thêm `_compiler_supports_bits_stdcpp()`, `_detect_cpp_compiler()`, `CPP_COMPILER_CMD`, `C_COMPILER_CMD`; ưu tiên `CPP_COMPILER` → Homebrew `g++-N` → `g++`/`clang++`, fallback thêm `-I local-oj/compat`. Dùng trong `_run_submission()` thay vì hardcode `"g++"`. Log compiler lúc startup.
- **Kiểm tra**:
  - `py_compile`, `npm run build`, `npm run lint` đều pass.
  - Test API với `DATA_DIR` tạm + `CPP_COMPILER=/usr/bin/g++` (bắt buộc dùng shim): submit C++ `<bits/stdc++.h>` (`vector`, `sort`, `accumulate`) → `AC`; unlock `403/200`, status `unlocked: true`.
  - Test mặc định (tự chọn `/opt/homebrew/bin/g++-16`): cùng đoạn C++ → `AC`; `401` chưa unlock, `403` sai mật khẩu, `200` đúng mật khẩu.
  - Test trên server thật cổng 8000 sau restart: `POST /api/management/unlock` → `200 OK`.

### 23) Code Editor: smart `< >` auto-close + spec Auto-Closing/Autocomplete vào PROJECT_GUIDE

- **`local-oj-ui/src/CodeEditor.tsx`**:
  - Bổ sung xử lý **smart auto-close cho `< >`**: chỉ chèn `<>` khi đang ở ngữ cảnh type/template/include (`vector<|>`, `template<|>`, `#include <|>`), không tự đóng trong phép so sánh (`a < b`, `i < n`) và không biến `<<` thành `<<>>`.
  - Giữ nguyên các hành vi đã có: auto-pair `() [] {} '' ""`, bọc vùng chọn, overtype ký tự đóng, Backspace xoá cả cặp rỗng, Tab/Shift+Tab, Enter auto-indent/tách dòng trong ngoặc, không chặn IME/Undo-Redo, `Alt/Cmd+Enter` submit.
- **`PROJECT_GUIDE.md`**:
  - Cập nhật mô tả `CodeEditor.tsx` (mục 3.4) và hành vi phím (mục 3.6).
  - Thêm mục **3.7. Code Editor Features (spec / hiện trạng)** ghi rõ 2 nhóm tính năng do yêu cầu: (1) Auto-Closing Brackets & Quotes (đã có, gồm smart `< >`) và (2) Code Autocomplete/IntelliSense (ghi là **SPEC, chưa triển khai** trong code hiện tại) để tránh tài liệu đánh dấu sai trạng thái.
- **Kiểm tra**:
  - `npm --prefix local-oj-ui run lint` (pass).
  - `npm --prefix local-oj-ui run build` (pass).

### 24) Discord community + Google OAuth 2.0 (FastAPI + React)

Hai yêu cầu: (1) nút tham gia Discord `https://discord.gg/jQzGtQpta`, (2) đăng nhập Google production-ready với xác minh ID token trên backend, user lưu DB, cookie JWT HttpOnly/Secure/SameSite=Lax, bảo vệ endpoint nộp/submission.

#### (1) Community / Discord
- `local-oj-ui/src/App.tsx`: nút **Join Discord** trên topbar + khối `<footer className="community-section">` cuối trang, cả hai dùng `href="https://discord.gg/jQzGtQpta" target="_blank" rel="noopener noreferrer"`.
- `local-oj-ui/src/App.css`: style `.discord-link`, `.community-section`; `i18n.ts` thêm key `communityTitle`, `communityDesc`, `joinDiscord` cho VI/EN/繁中.

#### (2) Google OAuth 2.0 + session
- **Backend `local-oj/app.py`**:
  - Thêm `google-auth`, `PyJWT`, `requests` vào `requirements.txt`; mọi secret đọc từ env (`.env`): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `JWT_SECRET_KEY` (+ `JWT_EXPIRE_HOURS`, `FRONTEND_BASE_URL`, `CORS_ORIGINS`, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_NAME`). Không hardcode.
  - CORS mở rộng: localhost:5173/8000 + `https://khanhhaoj.dev` + `FRONTEND_BASE_URL` + `CORS_ORIGINS`, `allow_credentials=True`.
  - SQLite `oj_data/users.db` (bảng `users` với `google_sub UNIQUE`, `email`, `email_verified`, `name`, `picture`, `role`, `created_at`, `last_login`): tạo user lần đầu, cập nhật `last_login` các lần sau.
  - `_verify_google_id_token()` gọi `id_token.verify_oauth2_token(..., audience=GOOGLE_CLIENT_ID)` + kiểm tra `iss`, `aud`, `email_verified == True`.
  - Flow chính: `GET /api/auth/google/login` (state cookie chống CSRF) → `GET /api/auth/google/callback` (đổi code qua Google token endpoint, verify ID token, upsert user, set cookie JWT, redirect về `FRONTEND_BASE_URL`). Ngoài ra hỗ trợ `POST /api/auth/google/token` cho `@react-oauth/google`, `GET /api/auth/me`, `POST /api/auth/logout`.
  - Cookie `oj_session`: JWT HS256, `HttpOnly`, `Secure` (tự bật trên HTTPS/production), `SameSite=Lax`, hạn `JWT_EXPIRE_HOURS`.
  - Dependency `get_current_user` gắn vào `POST /api/submit`, `GET /api/problems/{id}/submissions`, `GET .../submissions/{sid}` → `401` khi thiếu/sai; submission lưu thêm `user_id`/`user_email` từ session.
- **Frontend**: `types.ts` thêm `AuthUser`; `App.tsx` thêm state auth, gọi `/api/auth/me` lúc mount, nút **Sign in with Google** (`window.location.assign("/api/auth/google/login")`), loading/error banner (gồm `?auth_error=1`), hiển thị avatar/tên + nút **Log out**, xử lý `401` khi submit/xem submissions; i18n + CSS tương ứng.
- **Cấu hình server / CI-CD**: cập nhật `.env.example`, `docker-compose.yml` (truyền biến auth từ `.env`, không ghi file), `PROJECT_GUIDE.md` mục 4.11. `.github/workflows/deploy.yml` giữ nguyên (chỉ pull + restart, không đụng `.env`/`oj_data`).
- **Kiểm tra**: `python3 -m py_compile local-oj/app.py`, `npm --prefix local-oj-ui run build`, `npm --prefix local-oj-ui run lint` (0 warning); test uvicorn tạm với env test: 401 trên endpoint protected, redirect login có state cookie, state sai bị từ chối, JWT bị sửa bị từ chối, `/api/auth/me` trả user, logout xoá cookie, CORS dev + prod đều đúng; dữ liệu thật trong `local-oj/oj_data/` không bị đụng.

### 25) Cách ly dữ liệu submission theo user (user privacy)

Vấn đề: `list_submissions` và `get_submission` đã yêu cầu `get_current_user` nhưng chưa lọc theo user, nên user đã đăng nhập có thể xem submission/code của người khác (và AC của người khác làm mở `review_lock`/scope AC cho mình).

- **Backend `local-oj/app.py`**:
  - Thêm `_submission_belongs_to_user(data, user_id, user_email)`: khớp `user_id == user["id"]` (hoặc fallback `user_email == user["email"]`); **submission legacy không có `user_id`/`user_email` bị ẩn** khỏi user thường.
  - `load_submissions()` và `load_all_submissions()` nhận `user_id`, `user_email` và bỏ qua bản ghi không thuộc user; `current_scope_has_ac()` cũng nhận `user_id`, `user_email`.
  - `review_lock_state()` dùng `all_subs` đã lọc theo user (không tự gọi `load_all_submissions()` toàn hệ thống) → trạng thái ôn tập tính riêng cho từng user.
  - `list_submissions()` truyền `user["id"]` / `user["email"]` cho mọi hàm trên → chỉ trả submission + review state của chính user.
  - `get_submission()` đọc JSON xong kiểm tra ownership → **403 Forbidden** nếu thuộc user khác hoặc legacy; vẫn giữ **404** nếu scope hiện tại chưa có AC của chính user.
- **`PROJECT_GUIDE.md`**: cập nhật mục 3.5/4.5/4.8/5 và ghi chú cách ly ở mục 24/25.
- **Kiểm tra**: `python3 -m py_compile local-oj/app.py` pass; test uvicorn với `DATA_DIR` tạm và 3 user A/B/C: A chỉ thấy 3 submission của mình (review_ac_count=2), B chỉ thấy của B (7), C với 6 AC cũ thì `review_locked=True` trong khi A/B không bị ảnh hưởng; A đọc chi tiết của B / legacy → `403`, chủ sở hữu đọc được `200`; scope AC (`current_unlocked`) cũng tách riêng A (`False`) vs B (`True`). Dữ liệu thật trong `local-oj/oj_data/` không bị đụng.

### 26) Role-Based Access Control (RBAC) cho user

Yêu cầu: phân quyền `user` / `ta` / `admin`, tự promote admin từ `.env`, bảo vệ endpoint quản lý và thêm màn hình quản lý user trên frontend.

- **DB & bootstrap (`local-oj/oj_data/users.db`, `.env`, `.env.example`, `docker-compose.yml`)**:
  - Thêm cột `role TEXT NOT NULL DEFAULT 'user'` vào bảng `users`; `init_users_db()` tự migration DB cũ (bảng chưa có `role`) và chuẩn hoá giá trị lạ về `user`.
  - Đọc `ADMIN_EMAILS` (comma-separated, case-insensitive) từ env. `upsert_google_user()` tự đặt `role='admin'` khi `email_verified` là True và email nằm trong `ADMIN_EMAILS` (không tự demote).
- **Backend `local-oj/app.py`**:
  - `_public_user()` / `GET /api/auth/me` trả `role`.
  - `require_roles(*allowed_roles)` → dependency kiểm tra role (sai → `403`); `require_admin`, `require_staff` (`ta`/`admin`); `require_admin_or_management` cho phép Google session `admin` **hoặc** `X-Management-Token`, còn user đã đăng nhập mà không phải admin → `403` (tương thích mật khẩu Management cũ, xem 4.9).
  - Gắn `Depends(require_admin_or_management)` vào toàn bộ 10 endpoint quản lý (`GET /api/problemsets/manage`, `POST/PUT/DELETE /api/problemsets*`, `POST /api/problems`, `/bulk-import`, `POST .../tests`, `PUT /api/problems/{id}`, `POST .../images`, `.../pdfs`); `/api/management/status` trả thêm `admin`.
  - `GET /api/admin/users` và `PATCH /api/admin/users/{user_id}/role` (`require_admin`, chặn tự gỡ `admin` của chính mình → `400`).
  - Submission isolation (mục 25) có ngoại lệ có kiểm soát: `admin`/`ta` xem được mọi submission kể cả legacy và không bị khoá scope AC; `ta` không có quyền quản lý.
- **Frontend `local-oj-ui`**: `UserRole` + `AuthUser.role`; tab **Management / Admin** chỉ hiện khi `authUser.role === "admin"`, không cần nhập mật khẩu; sub-tab **Users** với bảng user + dropdown đổi role (`PATCH`); `mgmtFetch` gửi `credentials: "include"` và xử lý `403` bằng banner; disable dropdown của chính admin; badge role trên topbar; i18n VI/EN/繁中 + CSS.
- **Kiểm tra**: `python3 -m py_compile local-oj/app.py`, `npm --prefix local-oj-ui run build`, `npm --prefix local-oj-ui run lint` đều pass (0 warning); test uvicorn với `DATA_DIR` tạm, `ADMIN_EMAILS=ADMIN@Example.com,...`: migration DB cũ → `role='user'`, auto-promote admin (không phân biệt hoa/thường, chỉ khi verified email), `/api/auth/me` có `role`, user thường `403` trên mọi endpoint quản lý & `/api/admin/*` (kể cả có management token), admin `200` và promote/demote được user khác nhưng tự demote → `400`, `ta` xem được mọi submission nhưng `403` khi quản lý, token Management legacy vẫn hoạt động khi không có Google session. Dữ liệu thật trong `local-oj/oj_data/` không bị đụng.

### 27) Announcements, quản lý submissions/rankings/export & nâng cấp UI

Yêu cầu: thông báo Markdown lưu SQLite, staff (`admin`/`ta`) xem/lọc/tải submissions và bảng xếp hạng tháng, public problem-set ranking + dấu ✓ bài đã AC, nâng cấp bảng Management > Users.

- **Packages mới (`local-oj-ui`)**: `react-markdown`, `remark-gfm`, `rehype-sanitize`, `recharts` (cập nhật `package.json` / `package-lock.json`; backend không thêm dependency).
- **Backend `local-oj/app.py`**:
  - Bảng `announcements` (`id`, `title`, `content_md`, `is_pinned`, `is_published`, `author_id`, `created_at`, `updated_at`) trong `users.db`, tự tạo bởi `init_users_db()` (**không cần migration tay**); helper `list_announcements` / `create_announcement` / `update_announcement` / `delete_announcement`; public `/api/announcements` (published, pinned trước) và CRUD `/api/management/announcements*` (`require_staff`).
  - `_username_for_user()` suy username từ email local-part, đưa vào `_public_user` và mọi bản ghi staff/ranking/export; `GET /api/admin/users` bổ sung `username`, `submission_count`, `ac_count`.
  - Quét JSON submission một lượt (`_load_staff_submission_records`, `_distinct_ac_problem_ids_for_scope`, `_problemset_ranking_data`) phục vụ `/api/management/submissions`, `/api/management/submissions/{id}`, `.../download`, `.../export-zip`, `/api/management/rankings/monthly`, `/api/management/problemsets/{id}/solvers`, `/api/problem-sets/{id}/ranking` (+ alias `/api/problemsets/{id}/ranking`) và `is_solved` trong `GET /api/problemsets/{ps_id}`.
  - Export `.txt` / ZIP tạo trong `io.BytesIO` (không file tạm), sanitize mọi tên file/đường dẫn (`_safe_export_segment`, `_safe_zip_entry`); mọi endpoint staff dùng `require_staff` → `user` nhận `403`, per-user submission isolation và Google OAuth/RBAC giữ nguyên.
- **Frontend `local-oj-ui`**:
  - `src/Markdown.tsx` (mới): `react-markdown` + `remark-gfm` + `rehype-sanitize` (default schema) chống XSS; `src/types.ts`, `src/i18n.ts` (vi/en/zh-TW), `src/App.css` (dark/light) cập nhật đầy đủ.
  - `src/App.tsx`: `isStaff` mở tab **Management / Admin** cho `admin`/`ta` (Users vẫn admin-only), khối **Announcements** dưới nav, sub-tab **Announcements** (editor Soạn/Chia đôi/Xem trước + tải `.md`), **Submissions** (bộ lọc, phân trang, modal `CodeViewer`, tải `.txt`/ZIP với **Chỉ AC**, AC theo bài), **Monthly Ranking** (chọn `YYYY-MM`, biểu đồ `recharts` + bảng); Gym thêm dấu ✓ bài đã AC và tab **Ranking** (bảng tổng hợp, staff xem solvers + tải ZIP).
  - Users: toolbar search rộng `flex-1 min-w-[260px]` (🔍, ✕, debounce 300ms, đồng bộ `?search=&role=`), dropdown role + bộ đếm, bảng `overflow-x-auto` cột User `min-w-[280px]` avatar/initials + 2 dòng, badge màu + dropdown đổi role (admin-only), cột `Submissions / AC`, nút nhảy sang Submissions lọc theo user, empty state.
- **Migration**: không cần chạy lệnh SQL/ZIP tay; khởi động backend (`./run.sh`) sẽ tự tạo bảng `announcements` trong `local-oj/oj_data/users.db`. Rebuild frontend: `npm --prefix local-oj-ui run build`.
- **Kiểm tra**: `local-oj/.venv/bin/python -m py_compile local-oj/app.py`, `npm --prefix local-oj-ui run build`, `npm --prefix local-oj-ui run lint` (0 warning/0 error) đều pass; smoke test uvicorn với `DATA_DIR` tạm xác nhận CRUD/ghim/đăng thông báo, `403` cho `user`, lọc submissions, chi tiết code, tải `.txt`, export ZIP (chỉ AC, entry an toàn), monthly ranking, problem-set ranking không lộ code, `is_solved`, solvers và stats trong `/api/admin/users`.

### problem_meet

Tổng hợp các lỗi/vấn đề thực tế đã gặp và cách xử lý để lần sau tra cứu nhanh:

#### 1) Submission `View code` bị lệch/cắt dòng (khung thấy ~15 dòng, cuộn lên tới 29 dòng)
- **Hiện tượng**: Khi mở code submission (đặc biệt inline với `max-height: 320px`), khung hiển thị khoảng ~15 dòng (`320 / 20 ≈ 15`), còn phần số dòng (gutter) cuộn đến dòng 29 (vd. bài `494` có đúng 29 dòng code thực tế trong JSON), dễ bị 2 thanh cuộn chồng nhau hoặc lệch 1px / mất nền & đường kẻ ở gutter khi cuộn xuống.
- **Nguyên nhân**:
  1. Rule CSS toàn cục `pre` (`overflow-x: auto`, `border: 1px solid var(--border)`, `padding: 10px`, `background`, `border-radius`) áp lên `.code-viewer-code`. Theo CSS Overflow, `overflow-x: auto` tự kéo theo `overflow-y: auto`, biến `<pre>` thành vùng cuộn riêng bên trong `.code-viewer` và làm lệch chiều cao/đường viền so với `.code-viewer-gutter`.
  2. `.code-viewer` dùng `display: flex` trực tiếp kèm `max-height: 320px`, khiến chiều cao flex item bị giới hạn theo `max-height` khi cuộn sâu hơn khung nhìn.
  3. `CodeViewer.tsx` luôn nối thêm `+ "\n"` vào cuối `highlighted` và chưa chuẩn hoá `\r\n`, cũng chưa ép `<code>` kế thừa `font-family`/`font-size`/`line-height: 20px` giống gutter.
- **Cách fix**:
  - `local-oj-ui/src/CodeViewer.tsx`:
    - Chuẩn hoá `\r\n` / `\r` về `\n` trước khi highlight và đếm `lineCount`.
    - Bỏ việc luôn cộng thêm `"\n"`; chỉ thêm `" "` nếu chuỗi kết thúc bằng `"\n"` để trình duyệt render đúng dòng trống cuối khớp 1:1 với `lineCount`.
    - Bọc gutter + `<pre>` trong `.code-viewer-inner` để `.code-viewer` là **một vùng cuộn duy nhất** (cả ngang và dọc).
  - `local-oj-ui/src/App.css`:
    - Reset `border: 0`, `border-radius: 0`, `background: transparent`, `overflow: visible` trên `.code-viewer-code` và ép `code` dùng `display: block; font-family: inherit; font-size: inherit; line-height: inherit;`.
    - Đặt `.code-viewer-inner` có `display: flex; align-items: stretch; min-width: 100%; width: max-content; min-height: 100%;` để nền và đường kẻ dọc giữa gutter/code chạy đủ tới dòng cuối cùng.
    - Đặt `.code-viewer-gutter` có `position: sticky; left: 0; background: var(--panel-2);` và từng `span` cao cố định `20px` để số dòng luôn ghim khi cuộn ngang và khớp từng dòng code.
- **Kiểm tra**: `npm --prefix local-oj-ui run build` (pass) và `npm --prefix local-oj-ui run lint` (pass).

#### 2) Frontend báo lỗi `ECONNREFUSED /api/problems` (proxy Vite)
- **Nguyên nhân**: Vite proxy `/api` → `http://127.0.0.1:8000` nhưng backend FastAPI chưa chạy.
- **Cách fix**: Chạy `./run.sh` (single-process mode: backend serve luôn `local-oj-ui/dist`) hoặc chạy backend port `8000` trước khi `npm run dev`.

#### 3) Click bài trong tab Management bị nhảy sang tab Gym
- **Nguyên nhân**: Dùng chung handler `handleSelectProblem()` vốn gọi `setView("gym")`.
- **Cách fix**: Tách riêng `handleSelectProblemInManagement(id)` giữ nguyên tab Management và cho sửa trực tiếp qua `PUT /api/problems/{problem_id}`.

#### 4) Lưu ý dữ liệu `local-oj/oj_data/` và token mật khẩu Problemset
- `local-oj/oj_data/` (gồm `problemsets.json`, bài tập, test, ảnh/PDF, submissions) đã được đưa vào `.gitignore` nên không bị push lên GitHub.
- `UNLOCK_TOKENS` của problemset có mật khẩu được lưu trong memory của backend, nên khi restart backend sẽ cần nhập lại mật khẩu để mở khoá.
