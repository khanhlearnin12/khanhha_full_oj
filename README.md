# Local OJ (Personal)

Dự án chấm bài lập trình cá nhân, gồm 2 phần:

- `local-oj/` — Backend (FastAPI) + lưu trữ bài/test + chấm bài
- `local-oj-ui/` — Frontend (React + Vite + TypeScript)

Xem tài liệu chi tiết: [PROJECT_GUIDE.md](./PROJECT_GUIDE.md)

## Tính năng chính
- 2 tab: **Gym** (giải đề, code, submit, kết quả, lịch sử submission) và **Management** (khoá bằng mật khẩu host; thêm bài/upload ZIP/ảnh/PDF + quản lý problemset).
- Queue chấm giới hạn `JUDGE_MAX_CONCURRENT=1` (có thể đặt `2`), tránh treo CPU khi cả lớp nộp cùng lúc.
- Editor C/C++/Python có số dòng, syntax highlight, auto-indent, tự đóng cặp thông minh, phím tắt `Alt/Cmd + Enter` để submit.
- Hỗ trợ `#include <bits/stdc++.h>` trên cả Linux/Docker và macOS (tự dùng GCC Homebrew hoặc shim `local-oj/compat/bits/stdc++.h`).
- Chúc mừng bằng pháo hoa khi vượt qua toàn bộ test case.
- Ảnh/PDF đính kèm đề bài (bấm "Xem" mới preview), nền slideshow đổi ảnh mỗi 10s, theme sáng/tối, hiệu ứng tuyết và đổi ngôn ngữ VI/EN/繁中.
- Lưu lịch sử nộp bài tại `oj_data/<problem_id>/submissions/`; đổi sang bài khác sẽ reset code về template ban đầu.

## Chạy 1 lệnh (khuyến nghị)

```bash
cd /home/elliot/full_oj
./run.sh
```

Script sẽ tự tạo `.venv`, cài dependency backend, build frontend nếu source mới hơn `dist`, cảnh báo nếu cổng 8000 còn server cũ, rồi chạy 1 process duy nhất.
Mở: http://127.0.0.1:8000

Mật khẩu **Management** (chỉ host): đặt qua biến môi trường `MANAGEMENT_PASSWORD`, hoặc nếu không đặt thì backend tự tạo và in ra terminal lúc chạy (lưu tại `local-oj/oj_data/management_password.txt`). Đổi mật khẩu: `MANAGEMENT_PASSWORD=my-secret ./run.sh`.

> Nếu đăng nhập Management báo **405 Method Not Allowed**, nghĩa là server cũ vẫn còn chạy trên cổng 8000: dừng process đó rồi chạy lại `./run.sh`.

Muốn chấm tối đa 2 submission cùng lúc: `JUDGE_MAX_CONCURRENT=2 ./run.sh`.
Tuỳ chọn chỉ định compiler C++: `CPP_COMPILER=/opt/homebrew/bin/g++-16 ./run.sh`.

## Chạy dev (frontend hot-reload + backend riêng)

### 1. Backend
```bash
cd local-oj
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --reload --port 8000
```

### 2. Frontend
```bash
cd local-oj-ui
npm install
npm run dev
```

Mở: http://localhost:5173 (Vite proxy `/api` -> `http://127.0.0.1:8000`).

> Lưu ý: nếu thấy lỗi `http proxy error ... ECONNREFUSED 127.0.0.1:8000` ở frontend, nghĩa là backend chưa chạy ở port 8000.

## Chạy chỉ bằng backend (UI cũ)
```bash
cd local-oj
source .venv/bin/activate
uvicorn app:app --reload --port 8000
```
Mở: http://127.0.0.1:8000
