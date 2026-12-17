FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN addgroup --system app && adduser --system --ingroup app app

# 先装第三方依赖（仅在 pyproject.toml 变化时重建该层），再装应用代码
COPY pyproject.toml ./
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']))" \
    | pip install --no-cache-dir -r /dev/stdin

COPY app ./app
COPY scripts ./scripts
RUN pip install --no-cache-dir --no-deps . \
    && mkdir -p /app/data/uploads \
    && chown -R app:app /app/data

USER app

EXPOSE 8000

# SQLite WAL 与进程内热缓存要求单进程（--workers 1），数据目录通过卷挂载至 /app/data
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
