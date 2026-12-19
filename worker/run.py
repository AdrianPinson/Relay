"""Run with python -m worker.run [dispatch|consume|database]."""

import json
import os
import socket
import sys
import time
import uuid

import redis
from shared.db import engine, query
from shared.jobs import LEASE, claim, complete, failure, recover, renew

STREAM = os.getenv("STREAM", "relay")
GROUP = "aggregators"
NAME = socket.gethostname() + "-" + uuid.uuid4().hex[:6]
CLIENT = redis.Redis.from_url(
    os.environ.get("REDIS_URL", "redis://localhost"),
    decode_responses=True,
    socket_timeout=4,
)


def log(event, **fields):
    print(
        json.dumps(
            dict(event=event, worker=NAME, at=time.time(), **fields), default=str
        ),
        flush=True,
    )


def group():
    try:
        CLIENT.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except redis.ResponseError as e:
        if "BUSYGROUP" not in str(e):
            raise


def publish():
    # Never mark a message sent until XADD succeeds. Republish stranded work after broker loss.
    with engine.begin() as c:
        rows = (
            query(
                c,
                """SELECT job FROM outbox JOIN jobs ON id=job
         WHERE status='queued' AND (sent IS NULL OR sent<now()-interval '60 seconds')
         LIMIT 200 FOR UPDATE OF outbox SKIP LOCKED""",
            )
            .scalars()
            .all()
        )
        if rows:
            with CLIENT.pipeline(transaction=False) as pipe:
                for job in rows:
                    pipe.xadd(STREAM, {"job": str(job)})
                pipe.execute()
            query(
                c,
                "UPDATE outbox SET sent=clock_timestamp() WHERE job=ANY(:ids)",
                ids=rows,
            )
        return len(rows)


def pulse():
    with engine.begin() as c:
        query(
            c,
            """INSERT INTO workers VALUES(:w,now()) ON CONFLICT(name)
           DO UPDATE SET seen=now()""",
            w=NAME,
        )


def aggregate(row):
    orders = row.payload["orders"]
    return {"count": len(orders), "total_cents": sum(orders), "max_cents": max(orders)}


def execute(row, handler=aggregate):
    log("claimed", job=row.id, generation=row.generation)
    # Only the optional simulated workload is long. Renew before each further slice.
    delay = float(os.getenv("WORK_SECONDS", "0"))
    while delay > 0:
        step = min(delay, LEASE / 3, 3)
        time.sleep(step)
        delay -= step
        if delay > 0:
            pulse()
        if delay > 0 and not renew(row):
            return
    try:
        data = handler(row)
    except Exception as exc:
        with engine.begin() as c:
            failure(c, row, type(exc).__name__)
        log("failed", job=row.id, reason=type(exc).__name__)
        return
    log(
        "committed" if complete(row, data) else "stale",
        job=row.id,
        generation=row.generation,
    )


def consume(message, handler=aggregate, after_commit=None):
    mid, fields = message
    row = claim(NAME, fields["job"])
    if row:
        execute(row, handler)
        if after_commit:
            after_commit()
    else:
        log("duplicate_or_ineligible", job=fields["job"])
    with CLIENT.pipeline() as pipe:
        pipe.xack(STREAM, GROUP, mid)
        pipe.xdel(STREAM, mid)
        pipe.execute()


def run(mode):
    last = 0
    cursor = "0-0"
    if mode == "consume":
        group()
    log("started", mode=mode)
    while True:
        if time.monotonic() - last > 1:
            last = time.monotonic()
            if mode != "dispatch":
                pulse()
            if mode != "consume":
                recover()
            else:
                pending = CLIENT.xautoclaim(
                    STREAM, GROUP, NAME, int(LEASE * 1000), cursor, count=25
                )
                cursor = pending[0]
                for message in pending[1]:
                    consume(message)
        if mode == "dispatch":
            if not publish():
                time.sleep(0.08)
        elif mode == "database":
            row = claim(NAME)
            if row:
                execute(row)
            else:
                time.sleep(0.1)
        else:
            messages = CLIENT.xreadgroup(GROUP, NAME, {STREAM: ">"}, count=1, block=250)
            if messages:
                consume(messages[0][1][0])


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "consume"
    if mode not in ("database", "consume", "dispatch"):
        raise SystemExit("Choose database, consume or dispatch")
    while True:
        try:
            run(mode)
        except redis.RedisError as e:
            log("broker_retry", error=type(e).__name__)
            time.sleep(1)
