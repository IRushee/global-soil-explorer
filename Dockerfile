FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HWSD_BIL_PATH=/app/data/output/HWSD2.bilz \
    HWSD_HDR_PATH=/app/data/raw/hwsd/HWSD2.hdr \
    HWSD_DB_PATH=/app/data/output/hwsd.db \
    PORT=8000

WORKDIR /app

COPY backend/pyproject.toml /app/backend/pyproject.toml
COPY backend /app/backend
RUN pip install --no-cache-dir /app/backend

# Copy lightweight HWSD runtime assets (~107 MB total: hwsd.db + HWSD2.bilz + HWSD2.hdr)
COPY data/output/hwsd.db /app/data/output/hwsd.db
COPY data/output/HWSD2.bilz /app/data/output/HWSD2.bilz
COPY data/raw/hwsd/HWSD2.hdr /app/data/raw/hwsd/HWSD2.hdr

RUN groupadd --system app && useradd --system --gid app app && chown -R app:app /app
USER app

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/v1/health')" || exit 1

CMD ["sh", "-c", "uvicorn backend.api.app:app --host 0.0.0.0 --port ${PORT}"]
