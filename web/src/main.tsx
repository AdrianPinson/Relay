import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Layers,
  Plus,
  Search,
  Clock3,
  Activity,
  CheckCircle2,
  CircleAlert,
  Server,
  Pause,
  Play,
  X,
  ChevronRight,
  KeyRound,
  Inbox,
} from "lucide-react";
import "./style.css";

type Job = {
  id: string;
  key: string;
  created: string;
  finished: string | null;
  status: string;
  generation: number;
  size: number;
  error: string | null;
};
type Detail = Job & {
  result: null | { total_cents: number; count: number; max_cents: number };
  attempts: {
    generation: number;
    worker: string;
    started: string;
    ended: string | null;
    error: string | null;
  }[];
};
type Board = {
  jobs: Job[];
  stats: {
    total: number;
    waiting: number;
    running: number;
    done: number;
    dead: number;
    workers: number;
    age: number;
  };
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB");
const duration = (start: string, end: string | null) => {
  const ms = Math.max(
    0,
    (end ? Date.parse(end) : Date.now()) - Date.parse(start),
  );
  return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
};
const newKey = () => "batch-" + crypto.randomUUID();
function App() {
  const [token, setToken] = useState(
    sessionStorage.getItem("relay") || "local-demo",
  );
  const [board, setBoard] = useState<Board>(),
    [details, setDetails] = useState<Detail>();
  const [selected, select] = useState(""),
    [paused, pause] = useState(false),
    [stamp, time] = useState("");
  const [search, filter] = useState(""),
    [status, setStatus] = useState("all");
  const [modal, show] = useState(""),
    [error, fail] = useState(""),
    [validation, warn] = useState("");
  const [sending, send] = useState(false),
    [rev, refresh] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  async function request(path: string, body?: object, key?: string) {
    const res = await fetch(path, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + token,
        ...(key ? { "Idempotency-Key": key } : {}),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!res.ok)
      throw Error(
        typeof data.detail === "string"
          ? data.detail
          : "Invalid request. Check the batch values and key.",
      );
    return data;
  }
  useEffect(() => {
    let active = true,
      timer: number;
    async function read() {
      try {
        const b: Board = await request("/jobs");
        const id = selected || b.jobs[0]?.id;
        const d = id ? await request("/jobs/" + id) : undefined;
        if (active) {
          setBoard(b);
          setDetails(d);
          time(clock(new Date().toISOString()));
          fail("");
        }
      } catch (e) {
        if (active) fail((e as Error).message);
      } finally {
        if (active && !paused) timer = window.setTimeout(read, 2000);
      }
    }
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, selected, paused, rev]);
  useEffect(() => {
    warn("");
    if (modal) dialog.current?.showModal();
    else dialog.current?.close();
  }, [modal]);
  async function run(form: HTMLFormElement) {
    const f = new FormData(form);
    if (modal === "Workspace token") {
      const next = String(f.get("token")).trim();
      sessionStorage.setItem("relay", next);
      setBoard(undefined);
      setDetails(undefined);
      select("");
      setToken(next);
      show("");
      refresh((v) => v + 1);
      return;
    }
    send(true);
    try {
      const raw = String(f.get("orders")).trim();
      if (!/^\d+(?:[\s,]+\d+)*$/.test(raw))
        throw Error("Use whole cents separated by spaces or commas.");
      const orders = raw.split(/[\s,]+/).map(Number);
      if (orders.length > 500 || orders.some((n) => n > 100000000))
        throw Error("Use up to 500 amounts of 0–100,000,000 cents.");
      const { id } = await request(
        "/jobs",
        { orders },
        String(f.get("key")).trim(),
      );
      select(id);
      filter("");
      setStatus("all");
      pause(false);
      refresh((v) => v + 1);
      show("");
    } catch (e) {
      warn((e as Error).message);
    } finally {
      send(false);
    }
  }
  async function retry() {
    send(true);
    try {
      await request("/jobs/" + details?.id + "/retry", {});
      pause(false);
      refresh((v) => v + 1);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      send(false);
    }
  }
  const jobs = board?.jobs || [],
    stats = board?.stats;
  const rows = jobs.filter(
    (j) =>
      (status === "all" || j.status === status) &&
      (j.key + " " + j.id).toLowerCase().includes(search.toLowerCase()),
  );
  const cards = [
    ["Waiting", stats?.waiting, Clock3, "amber"],
    ["Running", stats?.running, Activity, "blue"],
    ["Completed", stats?.done, CheckCircle2, "green"],
    ["Dead", stats?.dead, CircleAlert, "red"],
  ] as const;
  return (
    <>
      <header>
        <div className="wrap">
          <strong>
            <Layers /> Relay
          </strong>
          <span className="crumb">Order processing</span>
          <button className="auth" onClick={() => show("Workspace token")}>
            <KeyRound size={16} /> Workspace token
          </button>
        </div>
      </header>
      <main className="wrap">
        <div className="heading">
          <div>
            <h1>Job overview</h1>
            <div className="meta">
              <span>
                <Server size={15} />
                {stats?.workers ?? "–"} active{" "}
                {stats?.workers === 1 ? "worker" : "workers"}
              </span>
              <span>
                Oldest queued · {stats ? Math.floor(stats.age) + "s" : "–"}
              </span>
            </div>
          </div>
          <button className="primary" onClick={() => show("Submit batch")}>
            <Plus size={18} /> Submit batch
          </button>
        </div>
        {error && (
          <p role="alert">
            {error} <button onClick={() => refresh((v) => v + 1)}>Retry</button>
          </p>
        )}
        <section className="metrics">
          {cards.map(([label, value, Icon, tone]) => (
            <div key={label}>
              <span>
                <Icon className={tone} size={18} />
                {label}
              </span>
              <b>{value?.toLocaleString() ?? "–"}</b>
            </div>
          ))}
        </section>
        <div className="grid">
          <section>
            <div className="bar">
              <h2>Recent jobs</h2>
              <button className="subtle" onClick={() => pause(!paused)}>
                {paused ? <Play size={14} /> : <Pause size={14} />}
                {error
                  ? "Disconnected"
                  : paused
                    ? "Paused"
                    : stamp
                      ? "Updated " + stamp
                      : "Connecting"}
              </button>
            </div>
            <div className="tools">
              <label>
                <Search size={17} />
                <input
                  type="search"
                  aria-label="Search recent jobs"
                  placeholder="Search"
                  value={search}
                  onChange={(e) => filter(e.target.value)}
                />
              </label>
              <select
                aria-label="Filter status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                {["all", "queued", "retrying", "running", "done", "dead"].map(
                  (s) => (
                    <option key={s} value={s}>
                      {s === "all" ? "All statuses" : s}
                    </option>
                  ),
                )}
              </select>
            </div>
            <div className="row labels">
              <span>Batch key</span>
              <span>Status</span>
              <span>Orders</span>
              <span>Submitted</span>
            </div>
            <div className="list">
              {rows.map((j) => (
                <button
                  key={j.id}
                  className="row"
                  aria-pressed={j.id === details?.id}
                  onClick={() => {
                    select(j.id);
                    if (innerWidth < 860) show("Job details");
                  }}
                >
                  <code>{j.key}</code>
                  <span className={"status " + j.status}>{j.status}</span>
                  <span>{j.size}</span>
                  <span>{clock(j.created)}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
              {!rows.length && (
                <div className="empty">
                  <Inbox />
                  <h3>
                    {!board
                      ? "Waiting for data"
                      : jobs.length
                        ? "No matches"
                        : "No jobs yet"}
                  </h3>
                  {board &&
                    (jobs.length
                      ? "Try another filter."
                      : "Submit an order batch to start.")}
                </div>
              )}
            </div>
            <footer>{rows.length} shown · Latest 100 jobs</footer>
          </section>
          <section className="detail">
            <div className="bar">
              <h2>Job details</h2>
            </div>
            <Panel job={details} retry={retry} busy={sending} />
          </section>
        </div>
      </main>
      <dialog ref={dialog} onCancel={() => show("")}>
        <div className="bar">
          <h2>{modal}</h2>
          <button aria-label="Close" onClick={() => show("")}>
            <X size={18} />
          </button>
        </div>
        {modal === "Job details" ? (
          <Panel
            job={details?.id === selected ? details : undefined}
            retry={retry}
            busy={sending}
          />
        ) : (
          modal && (
            <form
              key={modal}
              onSubmit={(e) => {
                e.preventDefault();
                run(e.currentTarget);
              }}
            >
              {modal === "Workspace token" ? (
                <label>
                  Bearer token
                  <input
                    type="password"
                    required
                    name="token"
                    autoComplete="off"
                  />
                </label>
              ) : (
                <>
                  <label>
                    Idempotency key
                    <input
                      name="key"
                      required
                      pattern="[!-~]+"
                      maxLength={120}
                      defaultValue={newKey()}
                    />
                  </label>
                  <label>
                    Order amounts in cents
                    <textarea
                      name="orders"
                      rows={3}
                      required
                      defaultValue="100, 200, 300, 400, 500, 600, 700, 800, 900, 1000"
                    />
                  </label>
                  <small>
                    Reuse the same key and amounts to retrieve the original job.
                  </small>
                </>
              )}
              {validation && <p role="alert">{validation}</p>}
              <button disabled={sending} className="primary">
                {modal === "Workspace token" ? "Connect" : "Submit batch"}
              </button>
            </form>
          )
        )}
      </dialog>
    </>
  );
}
function Panel({
  job: j,
  retry,
  busy,
}: {
  job?: Detail;
  retry: () => void;
  busy: boolean;
}) {
  if (!j)
    return (
      <div className="empty">
        Select a job to inspect its attempts and result.
      </div>
    );
  return (
    <div className="panel">
      <div className="bar">
        <strong>{j.key}</strong>
        <span className={"status " + j.status}>{j.status}</span>
      </div>
      <code>{j.id}</code>
      <dl>
        <dt>Submitted</dt>
        <dd>{new Date(j.created).toLocaleString()}</dd>
        <dt>Elapsed</dt>
        <dd>{duration(j.created, j.finished)}</dd>
      </dl>
      {j.result && (
        <div className="result">
          <span>Total order value</span>
          <b>${(j.result.total_cents / 100).toFixed(2)}</b>
          {j.result.count} orders · Max ${(j.result.max_cents / 100).toFixed(2)}
        </div>
      )}
      {j.error && <p role="alert">{j.error}</p>}
      {j.status === "dead" && (
        <button disabled={busy} className="primary" onClick={retry}>
          Retry job
        </button>
      )}
      <h3>Attempts · {j.generation}</h3>
      {!j.attempts.length
        ? "Awaiting a worker"
        : j.attempts.map((a) => (
            <div className="attempt" key={a.generation}>
              <b>
                #{a.generation} ·{" "}
                {a.error || (a.ended ? "Completed" : "Processing")}
              </b>
              <small>
                {clock(a.started)} · {duration(a.started, a.ended)}
              </small>
              <code>{a.worker}</code>
            </div>
          ))}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
