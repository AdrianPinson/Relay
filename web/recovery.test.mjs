import { test } from "node:test";
import assert from "node:assert/strict";
import { start, transition } from "./src/recovery.ts";

for (const scenario of ["before", "after"]) {
  test(scenario + " commit recovery and repeated delivery", () => {
    const initial = start(scenario);
    const crashed = transition(initial, "crash");
    assert.equal(crashed.pending, true);
    assert.equal(crashed.result, scenario === "before" ? null : 5500);
    assert.equal(transition(crashed, "crash"), crashed);
    let s = crashed;
    for (const phase of scenario === "before"
      ? ["backoff", "queued", "claimed", "saved", "settled"]
      : ["settled"]) {
      s = transition(s, "advance");
      assert.equal(s.phase, phase);
    }
    for (let i = 0; i < 10; i++) s = transition(s, "duplicate");
    assert.equal(s.result, 5500);
    assert.equal(s.generation, scenario === "before" ? 2 : 1);
    assert.equal(s.pending, false);
    assert.equal(transition(s, "advance"), s);
    assert.deepEqual(start(scenario), initial);
  });
}
