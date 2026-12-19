import os
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from api.main import app
from shared.jobs import Batch, claim, complete, submit, recover, retry, renew
from shared.db import engine, query
from worker.run import (
    CLIENT,
    STREAM,
    GROUP,
    NAME,
    group,
    publish,
    execute,
    consume,
    aggregate,
)

fixture = Batch(orders=list(range(1, 11)))
headers = {"Authorization": "Bearer local-demo", "Idempotency-Key": "sample"}


@pytest.fixture(autouse=True)
def isolated():
    if os.getenv("RELAY_TEST") != "1":
        pytest.skip("Set RELAY_TEST=1 only with disposable PostgreSQL and Redis")
    with engine.begin() as c:
        query(c, "TRUNCATE results,attempts,retries,outbox,jobs,workers")
    CLIENT.delete(STREAM)
    group()


def sql(statement):
    with engine.begin() as c:
        result = query(c, statement)
        return result.all() if result.returns_rows else []


def test_contract():
    with TestClient(app) as client:

        def send(i):
            return client.post("/jobs", headers=headers, json=fixture.model_dump())

        with ThreadPoolExecutor(10) as pool:
            responses = list(pool.map(send, range(10)))
        assert all(r.status_code == 202 for r in responses)
        ids = {r.json()["id"] for r in responses}
        assert len(ids) == 1
        assert (
            client.post("/jobs", headers=headers, json={"orders": [1]}).status_code
            == 409
        )
        for samples in ([], [-1], [True], [1] * 501):
            assert (
                client.post(
                    "/jobs", headers=headers, json={"orders": samples}
                ).status_code
                == 422
            )
        path = "/jobs/" + ids.pop()
        assert client.get(path).status_code == 401
        assert (
            client.get(
                path, headers={"Authorization": "Bearer local-other"}
            ).status_code
            == 404
        )
        assert client.get("/jobs", headers=headers).json()["stats"]["waiting"] == 1
        execute(claim("db-only"))
        got = client.get(path, headers=headers).json()
        assert got["result"]["total_cents"] == 55 and len(got["attempts"]) == 1
        assert client.post(path + "/retry", headers=headers).status_code == 409


def test_fence():
    submit("demo", "a", fixture)
    first = claim("lost")
    assert renew(first)
    sql("UPDATE jobs SET lease_until=now()-interval '1 second'")
    recover()
    sql("UPDATE jobs SET next_run=now()")
    recover()
    second = claim("replacement")
    assert not complete(first, {"stale": 1})
    assert complete(second, aggregate(second))
    assert not complete(second, aggregate(second))


def test_dead_and_manual_retry():
    job = submit("demo", "bad", fixture)

    def broken(row):
        raise ValueError("synthetic")

    for i in range(3):
        execute(claim("test", job), broken)
        assert sql("SELECT failures FROM jobs")[0][0] == i + 1
        with TestClient(app) as client:
            stats = client.get("/jobs", headers=headers).json()["stats"]
            assert stats["retrying"] == stats["waiting"] == int(i < 2)
        sql("UPDATE jobs SET next_run=now()")
        recover()
    assert not claim("test")
    submit("demo", "good", fixture)
    execute(claim("test"))
    with TestClient(app) as client:
        path = f"/jobs/{job}"
        got = client.get(path, headers=headers).json()
        assert got["status"] == "dead" and got["error"] == "ValueError"
        assert (
            client.post(
                path + "/retry", headers={"Authorization": "Bearer local-other"}
            ).status_code
            == 409
        )
        assert client.post(path + "/retry", headers=headers).status_code == 202
        assert client.post(path + "/retry", headers=headers).status_code == 409
    execute(claim("test"))
    assert sql("SELECT count(*) FROM results")[0][0] == 2
    assert sql("SELECT actor FROM retries")[0][0] == "demo"
    assert len(sql("SELECT * FROM attempts")) == 5


@pytest.mark.parametrize("checkpoint", ["before", "after"])
def test_worker_kill(checkpoint):
    job = submit("demo", "crash", fixture)
    publish()
    code = """
from worker.run import *
def stop(*args):
    print("checkpoint",flush=True)
    time.sleep(20)
msg=CLIENT.xreadgroup(GROUP,NAME,{STREAM:'>'},count=1)[0][1][0]
consume(msg,handler=stop) if sys.argv[1]=='before' else consume(msg,after_commit=stop)
"""
    with subprocess.Popen(
        [sys.executable, "-c", code, checkpoint], stdout=subprocess.PIPE, text=True
    ) as child:
        try:
            for line in child.stdout:
                print(line.strip())
                if line.strip() == "checkpoint":
                    break
            else:
                pytest.fail("Missing checkpoint")
        finally:
            child.kill()
            child.wait()
    assert child.returncode == -signal.SIGKILL
    print("SIGKILL", checkpoint, "commit", job)
    assert CLIENT.xpending(STREAM, GROUP)["pending"] == 1
    with subprocess.Popen(
        [sys.executable, "-m", "worker.run", "consume"]
    ) as replacement:
        try:
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                recover()
                publish()
                if (
                    sql("SELECT count(*) FROM results")[0][0]
                    and not CLIENT.xpending(STREAM, GROUP)["pending"]
                ):
                    break
                time.sleep(0.05)
            else:
                pytest.fail("Recovery timed out")
        finally:
            replacement.terminate()
            replacement.wait()
    assert submit("demo", "crash", fixture) == job
    assert sql("SELECT data FROM results") == [
        ({"total_cents": 55, "count": 10, "max_cents": 10},)
    ]
    assert len(sql("SELECT * FROM attempts")) == (2 if checkpoint == "before" else 1)
    print("verified one result, 55 cents, no pending messages")


def test_long_job_keeps_lease(monkeypatch):
    monkeypatch.setattr("worker.run.LEASE", 1)
    monkeypatch.setattr("shared.jobs.LEASE", 1)
    monkeypatch.setenv("WORK_SECONDS", "1.6")
    job = submit("demo", "long", fixture)
    row = claim(NAME, job)
    with ThreadPoolExecutor(1) as pool:
        task = pool.submit(execute, row)
        while not task.done():
            recover()
            time.sleep(0.05)
        task.result()
    assert sql("SELECT status,generation FROM jobs") == [("done", 1)]
    assert sql("SELECT data FROM results") == [(aggregate(row),)]
    assert sql("SELECT count(*) FROM workers") == [(1,)]


def test_concurrent_replay_has_one_winner():
    job = submit("demo", "replay", fixture)

    def broken(row):
        raise ValueError("permanent failure")

    for _ in range(3):
        execute(claim(NAME, job), broken)
        sql("UPDATE jobs SET next_run=now()")
        recover()
    with ThreadPoolExecutor(10) as pool:
        assert sum(pool.map(lambda _: retry("demo", job), range(10))) == 1
    assert sql("SELECT actor,generation FROM retries") == [("demo", 3)]
    assert publish() == 1
    consume(CLIENT.xreadgroup(GROUP, NAME, {STREAM: ">"}, count=1)[0][1][0])
    assert sql("SELECT status,generation,failures FROM jobs") == [("done", 4, 0)]
    assert sql("SELECT count(*) FROM attempts") == [(4,)]
