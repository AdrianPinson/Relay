import hashlib
import json
import os
import random
import uuid
from typing import Annotated
from pydantic import BaseModel, ConfigDict, Field
from shared.db import engine, query

LEASE = float(os.getenv("LEASE_SECONDS", "12"))


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    orders: list[Annotated[int, Field(strict=True, ge=0, le=100000000)]] = Field(
        min_length=1, max_length=500
    )


def submit(owner, key, batch):
    raw = batch.model_dump_json()
    digest = hashlib.sha256(raw.encode()).hexdigest()
    with engine.begin() as c:
        job = query(
            c,
            """INSERT INTO jobs(id,owner,key,payload_hash,payload)
           VALUES(:id,:owner,:key,:hash,cast(:raw as jsonb))
           ON CONFLICT(owner,key) DO NOTHING RETURNING id""",
            id=uuid.uuid4(),
            owner=owner,
            key=key,
            hash=digest,
            raw=raw,
        ).scalar()
        if job:
            query(c, "INSERT INTO outbox(job) VALUES(:job)", job=job)
        else:
            row = query(
                c,
                "SELECT id,payload_hash FROM jobs WHERE owner=:owner AND key=:key",
                owner=owner,
                key=key,
            ).one()
            if row.payload_hash != digest:
                return None
            job = row.id
        return job


def claim(worker, job=None):
    with engine.begin() as c:
        condition = "AND id=:job" if job else ""
        row = query(
            c,
            f"""UPDATE jobs SET status='running', generation=generation+1,
          lease_until=clock_timestamp()+:lease*interval '1 second'
          WHERE id=(SELECT id FROM jobs WHERE status='queued' AND next_run<=now()
          {condition} ORDER BY next_run LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id,generation,payload""",
            worker=worker,
            job=job,
            lease=LEASE,
        ).first()
        if row:
            query(
                c,
                "INSERT INTO attempts(job,generation,worker) VALUES(:id,:gen,:w)",
                id=row.id,
                gen=row.generation,
                w=worker,
            )
        return row


FENCE = (
    "id=:id AND status='running' AND generation=:gen AND lease_until>clock_timestamp()"
)


def renew(row):
    with engine.begin() as c:
        return query(
            c,
            "UPDATE jobs SET lease_until=clock_timestamp()+:lease*interval '1 second' WHERE "
            + FENCE
            + " RETURNING id",
            id=row.id,
            gen=row.generation,
            lease=LEASE,
        ).scalar()


def complete(row, data):
    with engine.begin() as c:
        if not query(
            c,
            "UPDATE jobs SET status='done',finished=clock_timestamp(),lease_until=NULL,error=NULL WHERE "
            + FENCE
            + " RETURNING id",
            id=row.id,
            gen=row.generation,
        ).scalar():
            return False
        query(
            c,
            "INSERT INTO results VALUES(:id,cast(:data as jsonb))",
            id=row.id,
            data=json.dumps(data),
        )
        query(
            c,
            "UPDATE attempts SET ended=clock_timestamp() WHERE job=:id AND generation=:gen",
            id=row.id,
            gen=row.generation,
        )
        return True


def failure(c, row, reason, expired=False):
    check = (
        "id=:id AND generation=:gen AND status='running' AND lease_until<=clock_timestamp()"
        if expired
        else FENCE
    )
    changed = query(
        c,
        """UPDATE jobs SET failures=failures+1,lease_until=NULL,error=:reason,
      status=CASE WHEN failures>=2 THEN 'dead' ELSE 'retrying' END,
      finished=CASE WHEN failures>=2 THEN clock_timestamp() END,
      next_run=clock_timestamp()+power(2,failures)*:jitter*interval '1 second'
      WHERE """
        + check
        + " RETURNING id",
        id=row.id,
        gen=row.generation,
        reason=reason,
        jitter=random.uniform(0.6, 1.2),
    ).scalar()
    if changed:
        query(
            c,
            "UPDATE attempts SET ended=clock_timestamp(),error=:reason WHERE job=:id AND generation=:gen",
            id=row.id,
            gen=row.generation,
            reason=reason,
        )


def recover():
    with engine.begin() as c:
        for row in query(
            c,
            """SELECT id,generation FROM jobs WHERE status='running'
          AND lease_until<=now() LIMIT 100 FOR UPDATE SKIP LOCKED""",
        ).all():
            failure(c, row, "Lease expired", True)
        query(
            c,
            """WITH due AS (UPDATE jobs SET status='queued'
          WHERE status='retrying' AND next_run<=now() RETURNING id)
          UPDATE outbox SET sent=NULL FROM due WHERE job=due.id""",
        )


def retry(owner, job):
    with engine.begin() as c:
        row = query(
            c,
            """UPDATE jobs SET status='queued',failures=0,next_run=clock_timestamp(),
          error=NULL,finished=NULL WHERE id=:job AND owner=:owner AND status='dead'
          RETURNING generation""",
            job=job,
            owner=owner,
        ).first()
        if not row:
            return False
        query(
            c,
            "INSERT INTO retries(job,actor,generation) VALUES(:job,:owner,:gen)",
            job=job,
            owner=owner,
            gen=row.generation,
        )
        query(c, "UPDATE outbox SET sent=NULL WHERE job=:job", job=job)
        return True
