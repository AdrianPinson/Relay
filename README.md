# Relay • Distributed order processing

Relay accepts a batch of order amounts in integer cents and returns an ID immediately. The dashboard tracks the queue, active workers, attempts and the committed result. This is a local portfolio project. It does not perform financial transactions.

## Run locally

Use Docker Desktop or Docker Engine with Compose v2. From this directory run:

```sh
docker compose up --build -d --wait
docker compose exec -T api python -m scripts.demo
```

Open [Relay](http://127.0.0.1:8000) or [the API docs](http://127.0.0.1:8000/docs). The demo submits ten amounts, verifies $55.00 in total, and repeats the key to check that it gets the original ID. Click **Submit batch** for another. The queue board groups the latest 100 jobs into Queued, Running, Needs attention and Done. Search by batch key or ID and filter by status. Column counts reflect the visible jobs. The summary shows active workers across the service, plus queue age, retrying and completed counts for the workspace. Select a card to see attempts and results. Dead jobs can be retried from the card or details. Pause stops automatic refresh while workers continue processing. The dashboard polls every two seconds and shows all workers seen in the last eight seconds. Default simulated work is two seconds per batch.

The Compose file supplies local defaults. Copy .env.example to .env to override them. For a second user set RELAY_KEYS to demo:local-demo,other:local-other, then use Workspace token to switch. Tokens stay in session storage. These are public test credentials. Keep the service on loopback with synthetic data. Use independent random tokens, TLS, request-size limits and real identity management before any shared deployment.

```sh
docker compose up -d --scale worker=4
docker compose logs -f worker dispatch
docker compose down
```

Stopping retains the volumes. Only use `docker compose down -v` if you intend to erase this project's local database and stream.

## Interactive recovery simulation

Choose **Simulation** on the queue board or open [the walkthrough](http://127.0.0.1:8000/Relay-Simulation.html). The browser models one ten-order batch with accelerated timing. It never sends jobs or stops workers. Live jobs continue independently.

1. Choose **Before commit** and click **Crash Worker A**. Watch the lease expire and a replacement finish attempt 2.
2. Choose **After commit** and trigger the crash again. The first result survives. Worker B acknowledges the pending message without starting attempt 2.
3. Click **Redeliver message** repeatedly. Both paths keep one $55.00 result. **Pause**, **Step** and **Reset** let you inspect the sequence.

For a portable demo, run `cd web && npm ci && npm test && npm run build` with Node 24. Open `web/dist/Relay-Simulation.html` in a browser. It includes all assets. The model illustrates expected behavior. The process-kill tests below verify recovery against PostgreSQL and Redis.

## Watch crash recovery

Start with one worker. Set WORK_SECONDS=10 in .env and recreate the worker. Submit a batch and wait for Running. In a separate terminal run the following:

```sh
docker compose kill -s SIGKILL worker
docker compose up -d worker
```

The replacement can claim work after lease expiry and backoff. Open the job and look for a failed attempt followed by completion. The automated tests place the kill precisely before and after the commit. See [the trace](docs/recovery.log) and [sample CLI output](docs/demo.txt).

## HTTP contract

Every jobs request needs `Authorization: Bearer local-demo` or an equivalent configured owner token. Use a visible ASCII Idempotency-Key of 1–120 characters. Same owner, same key and same ordered list return the same ID. Changed input returns 409. Different owners have independent keys.

```sh
curl -X POST http://127.0.0.1:8000/jobs -H 'Authorization: Bearer local-demo' -H 'Idempotency-Key: first-run' -H 'Content-Type: application/json' -d '{"orders":[125,250,500]}'
```

| Route | Behavior |
|---|---|
| POST /jobs | 202 with id. Accept 1–500 integers, each 0–100,000,000 cents. Invalid batches return 422. |
| GET /jobs | Owner totals, age of oldest queued job, active worker count and 100 latest jobs. |
| GET /jobs/{id} | Status, timestamps, attempt history, generation and inline result. Other owners receive 404. |
| POST /jobs/{id}/retry | 202 for a dead job, 409 otherwise. Reset the failure budget, keep generations and record the actor. |
| GET /health | Database readiness. Check the dashboard separately for workers. |

## How it survives failure

![Job sequence](docs/sequence.svg)

PostgreSQL holds the source of truth. A unique owner/key constraint serializes concurrent submissions. Inserting a job and its outbox row is atomic. The dispatcher publishes IDs to one Redis Streams group. A lost publish acknowledgement can produce duplicates. Unclaimed queued jobs are republished after 60 seconds. A worker must win a conditional update to start work.

A generation identifies the current claim. A lease check and a generation check fence stale writes. The result primary key permits one result per job. Completion and result insertion share a transaction. A crash after commit leaves a pending message. The next consumer can reclaim it, see the completed state, and acknowledge it. Redis entries are deleted after acknowledgement because there is a single consumer group.

A failed or expired attempt enters retrying with exponential backoff and jitter. The third failure moves the job to dead. Attempts are retained across manual retries. The fixed aggregation is bounded. The simulated delay renews the lease in slices. A future long-running external handler would need its own heartbeat and idempotency contract. The database guarantee covers stored results only.

## Native setup, tests and benchmarking

Use Python 3.12, Node 24, PostgreSQL 16 and Redis 6.2 or 7. These examples use a POSIX shell, a local PostgreSQL role with access to a dedicated database named relay, and an isolated Redis instance. Adjust the connection string for your local credentials.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export DATABASE_URL=postgresql+psycopg://localhost/relay
export REDIS_URL=redis://localhost:6379/0
export RELAY_KEYS=demo:local-demo,other:local-other
alembic upgrade head
(cd web && npm ci && npm run build)
uvicorn api.main:app
```

In separate terminals with the same environment run `python -m worker.run dispatch`, `python -m worker.run consume` and `python -m scripts.demo`. For PostgreSQL-only operation run `python -m worker.run database` instead of both Redis processes. To observe the demo, set WORK_SECONDS=2 in the worker terminal.

**Tests clear the job tables and the configured stream.** Use a fresh disposable database and Redis instance with no competing workers. Apply migrations and use both test tokens shown above.

```sh
RELAY_TEST=1 LEASE_SECONDS=1 python -m pytest -qs
```

The eight tests cover concurrent requests, ownership, input bounds, stale writes, recovery, manual replay, duplicate messages, disconnected publishing and two real process kills. They also verify lease renewal during long jobs and race ten manual retries against one dead job. The GitHub Actions workflow also builds and runs Compose. It checks the built dashboard assets and runs the HTTP demo.

### Measured performance

| Workers | Median jobs/s | Median trial p95 queue delay | Median trial p95 end-to-end | Duplicate results |
|---|---:|---:|---:|---:|
| 1 | 367.65 | 1,534.998 ms | 1,535.560 ms | 0 |
| 4 | 858.88 | 86.114 ms | 87.218 ms | 0 |

Five trials per worker count, 1,000 jobs per trial, 10 deterministic amounts per job, 100 warm-ups per configuration. The same Linux workspace ran the producer, database, Redis, dispatcher and workers. The producer called the submission service directly. Times cover job creation through the database completion timestamp, excluding HTTP and browser overhead. Results reflect the local workload, including producer pacing. They are not a production capacity claim.

[Trial summaries](docs/benchmark.csv) · [10,000 raw measurements](docs/raw.csv) · [Environment and tested revision](docs/environment.json)

For reproduction use a fresh empty database and stream, no other workers, Linux and a Git checkout. Apply migrations, then run `WORK_SECONDS=0 python -m scripts.benchmark`. This overwrites the three benchmark files. The current results use worker revision `8537abf` and show a 2.34× median throughput increase. The [earlier run](docs/baseline/benchmark.csv) on `bfe28ea` measured 656.89 and 1,635.49 jobs/s. These were separate workspace sessions, so the difference cannot be attributed to a code change. Both revisions are in the downloadable Git bundle.

## Repository map

- api/ — FastAPI routes, owner checks and dashboard serving
- migrations/ and shared/ — Alembic, SQLAlchemy, validation and state transitions
- worker/ — outbox dispatch, consumption, leases and aggregation
- web/ — React and TypeScript client
- scripts/ and tests/ — CLI demo, benchmark and recovery checks
- docs/ — evidence and architecture

Kafka and AWS were deferred as planned. The next useful experiment is a second independent consumer with its own replay requirements.
