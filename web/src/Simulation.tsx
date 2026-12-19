import { useEffect, useReducer, useState } from "react";
import {
  Layers,
  FlaskConical,
  ArrowLeft,
  RotateCcw,
  Zap,
  Pause,
  Play,
  StepForward,
  Copy,
  CheckCircle2,
  Activity,
  Server,
  Database,
  Mail,
} from "lucide-react";
import {
  amounts,
  start,
  transition,
  type Scenario,
  type Model,
  type Action,
} from "./recovery";
import "./simulation.css";

function reduce(s: Model, a: Action | Scenario) {
  return a === "before" || a === "after" ? start(a) : transition(s, a);
}
export default function Simulation({ exit }: { exit?: () => void }) {
  const [s, dispatch] = useReducer(reduce, "before", start);
  const [paused, pause] = useState(false);
  const ready = s.phase === "ready",
    done = s.phase === "settled",
    saved = s.result !== null,
    before = s.scenario === "before";
  const lane = saved
    ? 3
    : s.phase === "queued"
      ? 0
      : s.phase === "backoff"
        ? 2
        : 1;
  const active = !ready && !done;
  useEffect(() => {
    if (!active || paused) return;
    const timer = setTimeout(
      () => dispatch("advance"),
      s.phase === "lost" ? 2600 : 1700,
    );
    return () => clearTimeout(timer);
  }, [s.phase, paused, active]);
  function reset(which: Scenario) {
    pause(false);
    dispatch(which);
  }
  const result = s.result === null ? "—" : "$" + (s.result / 100).toFixed(2);
  const stats = [
    ["Attempts", s.generation, Activity],
    ["Pending messages", Number(s.pending), Mail],
    ["Saved results", Number(saved), Database],
    ["Order total", result, CheckCircle2],
  ] as const;
  return (
    <div className="sim">
      <header>
        <div className="wrap">
          <strong>
            <Layers size={27} /> Relay
          </strong>
          <span className="simtag">
            <FlaskConical size={16} /> Simulation
          </span>
          {exit && (
            <button className="back" onClick={exit}>
              <ArrowLeft size={15} /> Live board
            </button>
          )}
        </div>
      </header>
      <main className="wrap">
        <div className="heading">
          <h1>Worker recovery</h1>
          <button onClick={() => reset(s.scenario)}>
            <RotateCcw size={15} />
            Reset
          </button>
        </div>
        <p className="intro">
          Choose when Worker A crashes. This browser simulation uses sample data
          and accelerated timing. Live jobs are untouched.
        </p>
        <section className="controls">
          <div className="scenarios" role="group" aria-label="Crash timing">
            <button aria-pressed={before} onClick={() => reset("before")}>
              Before commit
            </button>
            <button aria-pressed={!before} onClick={() => reset("after")}>
              After commit
            </button>
          </div>
          <div className="actions">
            {ready ? (
              <button className="primary" onClick={() => dispatch("crash")}>
                <Zap size={16} />
                Crash Worker A
              </button>
            ) : done ? (
              <button className="primary" onClick={() => dispatch("duplicate")}>
                <Copy size={16} />
                Redeliver message
              </button>
            ) : (
              <>
                <button onClick={() => pause(!paused)}>
                  {paused ? <Play size={15} /> : <Pause size={15} />}
                  {paused ? "Resume" : "Pause"}
                </button>
                <button
                  onClick={() => {
                    pause(true);
                    dispatch("advance");
                  }}
                >
                  <StepForward size={16} />
                  Step
                </button>
              </>
            )}
          </div>
          <div className="explain" aria-live="polite">
            <b>
              {ready
                ? before
                  ? "Can another worker finish the batch?"
                  : "Can Relay avoid a second result?"
                : done
                  ? "Recovered · 1 saved result"
                  : paused
                    ? "Recovery paused"
                    : "Recovering"}
            </b>
            <span>
              {ready
                ? before
                  ? "The crash will interrupt processing before the database saves a result."
                  : "The crash will happen after the database saves the result but before Redis receives an acknowledgement."
                : s.history.at(-1)}
            </span>
          </div>
        </section>
        <section className="metrics" aria-label="Simulation totals">
          {stats.map(([title, value, Icon]) => (
            <div key={title}>
              <Icon size={17} />
              {title}
              <b>{value}</b>
            </div>
          ))}
        </section>
        <div className="lanes">
          {["Queued", "Running", "Needs attention", "Done"].map((title, n) => (
            <section
              key={title}
              className={"lane " + (lane === n ? "current" : "")}
            >
              <h2>
                <i className={["queued", "running", "retrying", "done"][n]} />
                {title}
                <span>{Number(n === lane)}</span>
              </h2>
              {n === lane ? (
                <article className="sample">
                  <code>batch-8428</code>
                  <span className="info">
                    {amounts.length} orders · Attempt {s.generation}
                  </span>
                  <span
                    className={
                      "caption " +
                      (done ? "done" : s.phase === "lost" ? "dead" : "running")
                    }
                  >
                    <Server size={16} />
                    {done
                      ? "Acknowledged"
                      : s.phase === "lost"
                        ? saved
                          ? "Saved · ACK pending"
                          : "Worker A offline"
                        : s.phase === "backoff"
                          ? "Lease expired"
                          : s.phase === "queued"
                            ? "Waiting for Worker B"
                            : s.phase === "saved"
                              ? "Worker B · Saved"
                              : ready
                                ? "Worker A · Processing"
                                : "Worker B · Processing"}
                  </span>
                </article>
              ) : (
                <div className="placeholder">—</div>
              )}
            </section>
          ))}
        </div>
        <section className="events">
          <h2>
            Event history <small>Newest first</small>
          </h2>
          <ol reversed>
            {s.history
              .slice()
              .reverse()
              .map((event, n) => (
                <li key={s.history.length - n}>{event}</li>
              ))}
          </ol>
        </section>
      </main>
    </div>
  );
}
