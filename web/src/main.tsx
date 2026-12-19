import Simulation from "./Simulation";
import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Layers,
  FlaskConical,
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
  ArrowUpRight,
  Timer,
  RotateCw,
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
    retrying: number;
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
  const offline = document.documentElement.hasAttribute("data-simulation");
  const [sim, setSim] = useState(offline || location.hash === "#simulation");
  if (sim)
    return <Simulation exit={offline ? undefined : () => setSim(false)} />;
  return <LiveBoard simulate={() => setSim(true)} />;
}
function LiveBoard({ simulate }: { simulate: () => void }) {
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
        const id = modal === "Job details" ? selected : "";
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
  }, [token, selected, paused, rev, modal === "Job details"]);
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
      time("");
      filter("");
      setStatus("all");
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
  async function retry(id: string) {
    send(true);
    try {
      await request("/jobs/" + id + "/retry", {});
      select(id);
      filter("");
      setStatus("all");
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
    ["Active workers", stats?.workers, Server],
    [
      "Oldest queued",
      stats ? Math.max(0, Math.floor(stats.age)) + " s" : undefined,
      Timer,
    ],
    ["Retrying", stats?.retrying, RotateCw],
    ["Completed", stats?.done, CheckCircle2],
  ] as const;
  const lanes = [
    ["Queued", "queued", Clock3, "Queue empty"],
    ["Running", "running", Activity, "No jobs running"],
    ["Needs attention", "retrying", CircleAlert, "All clear"],
    ["Done", "done", CheckCircle2, "No completed jobs"],
  ] as const;
  const filtered = status !== "all" || !!search;
  return (
    <>
      <header>
        <div className="wrap">
          <strong>
            <Layers size={27} /> Relay
          </strong>
          <span className="crumb">Local workspace</span>
          <span
            className={
              "connection " +
              (error ? "dead" : paused || !stamp ? "queued" : "done")
            }
          >
            <i />
            {error
              ? "Disconnected"
              : paused
                ? "Paused"
                : stamp
                  ? "Live"
                  : "Connecting"}
          </span>
          <time>{stamp}</time>
          <button onClick={() => pause(!paused)}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? "Resume" : "Pause"}
          </button>
          <button
            className="auth"
            aria-label="Workspace token"
            title="Workspace token"
            onClick={() => show("Workspace token")}
          >
            <KeyRound size={18} />
          </button>
        </div>
      </header>
      <main className="wrap">
        <div className="heading">
          <h1>Queue board</h1>
          <div className="tools">
            <button className="launch" onClick={simulate}>
              <FlaskConical size={16} />
              Simulation
            </button>
            <label>
              <Search size={16} />
              <input
                type="search"
                aria-label="Search recent jobs"
                placeholder="Search jobs"
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
            </label>
            <select
              aria-label="Filter status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {["all", "queued", "running", "retrying", "dead", "done"].map(
                (s) => (
                  <option key={s} value={s}>
                    {s === "all"
                      ? "All statuses"
                      : s[0].toUpperCase() + s.slice(1)}
                  </option>
                ),
              )}
            </select>
          </div>
          <button className="primary" onClick={() => show("Submit batch")}>
            <Plus size={17} /> Submit batch
          </button>
        </div>
        {error && (
          <p role="alert">
            {error} <button onClick={() => refresh((v) => v + 1)}>Retry</button>
          </p>
        )}
        <section className="metrics" aria-label="Workspace totals">
          {cards.map(([title, value, Icon]) => (
            <div key={title}>
              <Icon size={17} />
              {title}
              <b>{value?.toLocaleString() ?? "–"}</b>
            </div>
          ))}
        </section>
        {board && !rows.length && (
          <div className="empty">
            <Inbox />
            <h3>{filtered ? "No matching jobs" : "No jobs yet"}</h3>
            {filtered ? (
              <button
                onClick={() => {
                  filter("");
                  setStatus("all");
                }}
              >
                Clear filters
              </button>
            ) : (
              "Submit an order batch to start."
            )}
          </div>
        )}
        <div className="lanes">
          {lanes.map(([title, tone, Icon, emptyLabel]) => {
            const lane = rows.filter(
              (j) =>
                j.status === tone ||
                (tone === "retrying" && j.status === "dead"),
            );
            return (
              <section key={tone} aria-label={title} className="lane">
                <h2>
                  <i className={tone} />
                  {title}
                  <span>{lane.length}</span>
                </h2>
                {!lane.length && (
                  <div className="placeholder">
                    <Icon size={18} />
                    {!board
                      ? error
                        ? "Unavailable"
                        : "Loading…"
                      : filtered
                        ? "No matches"
                        : emptyLabel}
                  </div>
                )}
                {lane.map((j) => {
                  const elapsed = duration(j.created, j.finished);
                  const caption =
                    j.status === "done"
                      ? (j.generation > 1 ? "Recovered in " : "Completed in ") +
                        elapsed
                      : j.status === "queued"
                        ? "Queued at " + clock(j.created)
                        : j.status === "running"
                          ? "Running · " + elapsed + " elapsed"
                          : (j.status === "dead" ? "Dead" : "Retrying") +
                            (j.error ? " · " + j.error : "");
                  return (
                    <article
                      key={j.id}
                      className={j.id === selected ? "selected" : ""}
                    >
                      <button
                        className="ticket"
                        onClick={() => {
                          select(j.id);
                          show("Job details");
                        }}
                      >
                        <span className="name">
                          <code title={j.key}>{j.key}</code>
                          <ArrowUpRight size={16} />
                        </span>
                        <span className="info">
                          {j.size} order{j.size === 1 ? "" : "s"}　·　
                          {j.generation || "No"} attempt
                          {j.generation === 1 ? "" : "s"}
                        </span>
                        <span className={"caption " + j.status}>
                          <Icon size={15} />
                          {caption}
                        </span>
                      </button>
                      {j.status === "dead" && (
                        <button
                          className="retry"
                          disabled={sending}
                          onClick={() => retry(j.id)}
                        >
                          <RotateCw size={14} /> Retry job
                        </button>
                      )}
                    </article>
                  );
                })}
              </section>
            );
          })}
        </div>
        <footer>
          <span>
            {rows.length} shown · {stats?.total.toLocaleString() ?? "–"} total ·{" "}
            {stats?.dead ?? "–"} dead
          </span>
          <span>
            {paused
              ? "Paused"
              : error
                ? "Disconnected"
                : "Refresh every 2 seconds"}{" "}
            · Latest 100 jobs
          </span>
        </footer>
      </main>
      <dialog aria-label={modal} ref={dialog} onCancel={() => show("")}>
        <div className="bar">
          <h2>{modal}</h2>
          <button aria-label="Close" onClick={() => show("")}>
            <X size={18} />
          </button>
        </div>
        {modal === "Job details" ? (
          <>
            {" "}
            {error && <p role="alert">{error}</p>}
            <Panel
              job={details?.id === selected ? details : undefined}
              retry={() => retry(selected)}
              busy={sending}
            />
          </>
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
  if (!j) return <div className="empty">Loading job details…</div>;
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
