import os
import secrets
from pathlib import Path
from uuid import UUID
from fastapi import FastAPI, HTTPException, Depends, Header
from fastapi.staticfiles import StaticFiles
from shared.db import engine, query
from shared.jobs import Batch, submit, retry

app = FastAPI(title="Relay | Order processing")
keys = dict(pair.split(":", 1) for pair in os.environ["RELAY_KEYS"].split(","))
if len(set(keys.values())) != len(keys) or not all(keys.values()):
    raise ValueError("Provide unique non-empty owner tokens")


def owner(authorization: str = Header(default="")):
    for name, value in keys.items():
        if secrets.compare_digest(authorization.encode(), ("Bearer " + value).encode()):
            return name
    raise HTTPException(401, "Enter a valid workspace token")


@app.get("/health")
def health():
    with engine.connect() as c:
        query(c, "SELECT 1 FROM jobs LIMIT 1")
    return {"ok": True}


@app.post("/jobs", status_code=202)
def create(
    batch: Batch,
    idempotency_key: str = Header(min_length=1, max_length=120, pattern=r"^[!-~]+$"),
    user: str = Depends(owner),
):
    job = submit(user, idempotency_key, batch)
    if not job:
        raise HTTPException(409, "This key already belongs to a different batch")
    return {"id": job}


@app.get("/jobs")
def dashboard(user: str = Depends(owner)):
    with engine.connect() as c:
        stats = (
            query(
                c,
                """SELECT count(*) AS total,count(*) FILTER(WHERE status='done') AS done,
          count(*) FILTER(WHERE status='running') AS running,count(*) FILTER(WHERE status='dead') AS dead,
          count(*) FILTER(WHERE status in ('queued','retrying')) AS waiting,
          count(*) FILTER(WHERE status='retrying') AS retrying,
          coalesce(extract(epoch from now()-min(next_run) FILTER(WHERE status='queued')),0) AS age,
          (SELECT count(*) FROM workers WHERE seen>now()-interval '8 seconds') AS workers
          FROM jobs WHERE owner=:owner""",
                owner=user,
            )
            .mappings()
            .one()
        )
        jobs = (
            query(
                c,
                """SELECT id,key,status,generation,created,finished,error,
          jsonb_array_length(payload->'orders') AS size FROM jobs
          WHERE owner=:owner ORDER BY created DESC LIMIT 100""",
                owner=user,
            )
            .mappings()
            .all()
        )
        return {"stats": dict(stats), "jobs": [dict(j) for j in jobs]}


@app.get("/jobs/{job}")
def detail(job: UUID, user: str = Depends(owner)):
    with engine.connect() as c:
        row = (
            query(
                c,
                """SELECT j.id,j.key,j.created,j.status,j.generation,j.next_run,j.lease_until,
          j.finished,j.error,r.data AS result FROM jobs j LEFT JOIN results r ON j.id=r.job
          WHERE j.id=:job AND j.owner=:user""",
                job=job,
                user=user,
            )
            .mappings()
            .first()
        )
        if not row:
            raise HTTPException(404, "Job not found")
        attempts = query(
            c, "SELECT * FROM attempts WHERE job=:job ORDER BY generation", job=job
        ).mappings()
        return {**row, "attempts": [dict(x) for x in attempts]}


@app.post("/jobs/{job}/retry", status_code=202)
def replay(job: UUID, user: str = Depends(owner)):
    if not retry(user, job):
        raise HTTPException(409, "No eligible dead job")
    return {"id": job}


if Path("web/dist").is_dir():
    app.mount("/", StaticFiles(directory="web/dist", html=True), name="web")
