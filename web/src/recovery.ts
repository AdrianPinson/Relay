// Browser-only model. One synthetic job, one stream entry and one result slot.
export type Scenario = "before" | "after";
type Phase =
  "ready" | "lost" | "backoff" | "queued" | "claimed" | "saved" | "settled";
export type Model = {
  scenario: Scenario;
  phase: Phase;
  generation: number;
  result: number | null;
  pending: boolean;
  history: string[];
};
export const amounts = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
export function start(scenario: Scenario): Model {
  return {
    scenario,
    phase: "ready",
    generation: 1,
    result: null,
    pending: true,
    history: ["Worker A claimed batch-8428 and started attempt 1."],
  };
}
export type Action = "crash" | "advance" | "duplicate";
function commit(state: Model, generation: number) {
  if (state.result !== null || state.generation !== generation) return state;
  return { ...state, result: amounts.reduce((a, b) => a + b, 0) };
}
export function transition(s: Model, action: Action): Model {
  function move(
    phase: Phase,
    message: string,
    patch: Partial<Model> = {},
  ): Model {
    return { ...s, ...patch, phase, history: [...s.history, message] };
  }
  if (action === "duplicate") {
    if (s.phase !== "settled" || s.result === null) return s;
    // A delivery cannot claim a completed job.
    return move(
      "settled",
      "Duplicate delivery skipped. The job is already done, so no new attempt started.",
    );
  }
  if (action === "crash") {
    if (s.phase !== "ready") return s;
    if (s.scenario === "after") {
      const saved = commit(s, 1);
      return move(
        "lost",
        "Worker A saved the result, then crashed before acknowledging the message.",
        { result: saved.result },
      );
    }
    return move(
      "lost",
      "Worker A crashed before saving. Its lease is still active.",
    );
  }
  switch (s.phase) {
    case "lost":
      return s.result === null
        ? move(
            "backoff",
            "The lease expired. Relay scheduled a retry and cleared the abandoned delivery.",
            { pending: false },
          )
        : move(
            "settled",
            "Worker B reclaimed the message, saw the completed job and acknowledged it without running it again.",
            { pending: false },
          );
    case "backoff":
      return move(
        "queued",
        "The retry delay ended. Relay queued the same job again.",
      );
    case "queued":
      return move(
        "claimed",
        "Worker B claimed attempt 2. Worker A can no longer save a result.",
        { generation: s.generation + 1, pending: true },
      );
    case "claimed":
      return move(
        "saved",
        "Worker B saved the result and marked the job done in one transaction.",
        { result: commit(s, s.generation).result },
      );
    case "saved":
      return move(
        "settled",
        "Worker B acknowledged the message. No deliveries remain pending.",
        { pending: false },
      );
    default:
      return s;
  }
}
