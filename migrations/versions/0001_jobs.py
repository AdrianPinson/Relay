from alembic import op

revision = "0001"
down_revision = None


def upgrade():
    for sql in """
    CREATE TABLE jobs(
      id uuid PRIMARY KEY, owner text NOT NULL, key text NOT NULL,
      payload_hash text NOT NULL, payload jsonb NOT NULL,
      status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','retrying','done','dead')),
      created timestamptz NOT NULL DEFAULT clock_timestamp(),
      next_run timestamptz NOT NULL DEFAULT clock_timestamp(), lease_until timestamptz,
      generation int NOT NULL DEFAULT 0, failures int NOT NULL DEFAULT 0,
      finished timestamptz, error text, UNIQUE(owner,key));
    CREATE INDEX owner_jobs ON jobs(owner,created DESC);
    CREATE INDEX due ON jobs(next_run) WHERE status IN ('queued','retrying');
    CREATE INDEX expired ON jobs(lease_until) WHERE status='running';
    CREATE TABLE outbox(job uuid PRIMARY KEY REFERENCES jobs, sent timestamptz);
    CREATE INDEX unsent ON outbox(sent);
    CREATE TABLE attempts(job uuid REFERENCES jobs, generation int, worker text NOT NULL,
      started timestamptz DEFAULT clock_timestamp(), ended timestamptz, error text,
      PRIMARY KEY(job,generation));
    CREATE TABLE results(job uuid PRIMARY KEY REFERENCES jobs, data jsonb NOT NULL);
    CREATE TABLE retries(job uuid REFERENCES jobs, actor text NOT NULL,
      generation int, at timestamptz DEFAULT clock_timestamp(), PRIMARY KEY(job,generation));
    CREATE TABLE workers(name text PRIMARY KEY, seen timestamptz NOT NULL)
    """.split(";"):
        op.execute(sql)


def downgrade():
    op.execute("DROP TABLE workers, retries, results, attempts, outbox, jobs")
