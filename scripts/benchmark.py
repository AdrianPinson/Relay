"""Isolated service benchmark. Start with an empty, dedicated database and stream."""

import csv, json, os, platform, subprocess, sys, time
from pathlib import Path
from shared.jobs import Batch, submit
from shared.db import engine, query
from worker.run import CLIENT, STREAM


def fetch(sql, **kw):
    with engine.connect() as c:
        return query(c, sql, **kw).all()


def trial(count, trial_no, size, raw, summary):
    owner = f"bench-{count}-{trial_no}"
    start = time.monotonic()
    for i in range(size):
        submit(owner, str(i), Batch(orders=list(range(i, i + 10))))
    while (
        fetch("SELECT count(*) FROM jobs WHERE owner=:u AND status='done'", u=owner)[0][
            0
        ]
        != size
    ):
        if time.monotonic() - start > 150:
            raise TimeoutError(owner)
        time.sleep(0.03)
    rows = fetch(
        """SELECT j.id,extract(epoch FROM a.started-j.created)*1000,
       extract(epoch FROM j.finished-j.created)*1000,
       extract(epoch FROM j.finished-min(j.created) OVER ()),r.data,j.key
       FROM jobs j JOIN attempts a ON a.job=j.id AND a.generation=1
       JOIN results r ON r.job=j.id WHERE owner=:u""",
        u=owner,
    )
    assert len(rows) == size and all(
        r[4]["total_cents"] == 10 * int(r[5]) + 45 for r in rows
    )
    if not trial_no:
        return
    for r in rows:
        raw.writerow([count, trial_no, *r[:3]])

    def p95(idx):
        return round(sorted(r[idx] for r in rows)[int(0.95 * size) - 1], 3)

    line = [
        count,
        trial_no,
        size,
        p95(1),
        p95(2),
        round(size / max(r[3] for r in rows), 2),
        len(rows) - len(set(r[0] for r in rows)),
    ]
    summary.writerow(line)
    print(line, flush=True)


if __name__ == "__main__":
    assert not fetch("SELECT 1 FROM jobs LIMIT 1") and not CLIENT.xlen(STREAM), (
        "Use empty services"
    )
    assert float(os.getenv("WORK_SECONDS", "0")) == 0
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    out = Path("docs")
    (out / "environment.json").write_text(
        json.dumps(
            dict(
                commit=commit,
                os=platform.platform(),
                python=platform.python_version(),
                cpu=next(
                    l.strip()
                    for l in open("/proc/cpuinfo")
                    if l.startswith("model name")
                ),
                logical_cpus=os.cpu_count(),
                memory=open("/proc/meminfo").readline().strip(),
                orders=10,
                pg=fetch("SHOW server_version")[0][0],
                redis=CLIENT.info()["redis_version"],
            ),
            indent=2,
        )
    )
    with (
        open(out / "raw.csv", "w", newline="") as r,
        open(out / "benchmark.csv", "w", newline="") as s,
    ):
        raw, summary = csv.writer(r), csv.writer(s)
        raw.writerow(["workers", "trial", "job", "queue_ms", "end_to_end_ms"])
        summary.writerow(
            [
                "workers",
                "trial",
                "jobs",
                "queue_p95_ms",
                "end_to_end_p95_ms",
                "jobs_per_sec",
                "duplicate_results",
            ]
        )
        for count in (1, 4):
            procs = [
                subprocess.Popen(
                    [sys.executable, "-m", "worker.run", mode],
                    stdout=subprocess.DEVNULL,
                )
                for mode in ["dispatch"] + ["consume"] * count
            ]
            try:
                trial(count, 0, 100, raw, summary)
                for n in range(1, 6):
                    trial(count, n, 1000, raw, summary)
                    r.flush()
                    s.flush()
            finally:
                for p in procs:
                    p.terminate()
                    p.wait()
