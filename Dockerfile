# Stage 1: Build React frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /build/local-oj-ui

COPY local-oj-ui/package.json local-oj-ui/package-lock.json ./
RUN npm ci

COPY local-oj-ui/ ./
RUN npm run build

# Stage 2: FastAPI backend + compilers + built frontend (single-process mode)
FROM python:3.12-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    JUDGE_MODE=local \
    RUNNER_IMAGE=local-oj-runner:latest

# Install C/C++ compilers for judging
RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ \
    gcc \
    libc6-dev \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY local-oj/requirements.txt ./local-oj/requirements.txt
RUN pip install --no-cache-dir -r ./local-oj/requirements.txt

# Copy backend source & compiled frontend assets
COPY local-oj/ ./local-oj/
COPY --from=frontend-builder /build/local-oj-ui/dist ./local-oj-ui/dist

# Ensure persistent data directory exists
RUN mkdir -p /app/local-oj/oj_data

VOLUME ["/app/local-oj/oj_data"]

EXPOSE 8000

WORKDIR /app/local-oj
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
