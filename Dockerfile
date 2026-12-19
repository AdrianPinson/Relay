FROM node:24-bookworm-slim AS ui
WORKDIR /ui
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm test
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY api/ api/
COPY shared/ shared/
COPY worker/ worker/
COPY migrations/ migrations/
COPY tests/ tests/
COPY scripts/ scripts/
COPY alembic.ini .
COPY --from=ui /ui/dist web/dist
USER 10001
CMD ["uvicorn","api.main:app","--host","0.0.0.0","--port","8000"]
