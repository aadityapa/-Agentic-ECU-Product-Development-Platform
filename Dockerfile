# ECU AI Development Assistant — server image (backend + built web pages).
# Built on the server by deploy/docker-compose.yml; see README "Running on AWS".

# ---- 1. web pages ----
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 2. backend ----
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ECU_STATIC_DIR=/app/web \
    ECU_DATA_DIR=/data/projects \
    ECU_WATCH_INPUTS=0 \
    ECU_HOSTED=1
WORKDIR /app
RUN pip install --no-cache-dir \
      "fastapi>=0.110" "uvicorn[standard]>=0.29" "pydantic>=2.6" "python-multipart>=0.0.9" \
      "openpyxl>=3.1" "pypdf>=4.2" "python-docx>=1.1" "openai>=1.0" "anthropic>=2.18" "lxml>=5"
COPY backend/ backend/
COPY KStack/ KStack/
COPY shared/ shared/
COPY seed/ seed/
COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY --from=web /web/dist /app/web
RUN chmod 755 /usr/local/bin/entrypoint.sh && rm -f backend/.env
WORKDIR /app/backend
EXPOSE 8009
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
