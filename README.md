# Local OJ (Personal)

Dự án chấm bài lập trình cá nhân, gồm 2 phần:

- `local-oj/` — Backend (FastAPI) + lưu trữ bài/test + chấm bài
- `local-oj-ui/` — Frontend (React + Vite + TypeScript)

Xem tài liệu chi tiết: [PROJECT_GUIDE.md](./PROJECT_GUIDE.md)

## Tính năng chính
- 2 tab: **Gym** (giải đề, code, submit, kết quả, lịch sử submission) và **Management** (thêm bài/upload ZIP/ảnh/PDF).
- Editor C/C++/Python có syntax highlight, auto-indent, phím tắt `Alt + Enter` để submit.
- Chúc mừng bằng pháo hoa khi vượt qua toàn bộ test case.
- Ảnh/PDF đính kèm đề bài (bấm "Xem" mới preview), nền slideshow đổi ảnh mỗi 10s, theme sáng/tối, hiệu ứng tuyết và đổi ngôn ngữ VI/EN/繁中.
- Lưu lịch sử nộp bài tại `oj_data/<problem_id>/submissions/`; đổi sang bài khác sẽ reset code về template ban đầu.

## Chạy 1 lệnh (khuyến nghị)

```bash
cd /home/elliot/full_oj
./run.sh
```

Script sẽ tự tạo `.venv`, cài dependency backend, build frontend nếu chưa có, rồi chạy 1 process duy nhất.
Mở: http://127.0.0.1:8000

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
