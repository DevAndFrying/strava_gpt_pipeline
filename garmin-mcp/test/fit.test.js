import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync, zipSync } from "fflate";
import { formatPace, parseFit, summarizeFit, timeline } from "../lib/fit.js";
import { syntheticRun } from "./helpers.js";

const fit = syntheticRun();

test("summary leaves the pause out of moving time and pace", () => {
  const run = summarizeFit(parseFit(fit));
  assert.equal(run.moving_time, "20:00");
  assert.equal(run.elapsed_time, "21:00");
  assert.equal(run.start_local, "2026-01-10T08:00:00");
  assert.equal(run.distance_mi, 2.24);
  assert.equal(run.pace, "8:56/mi");
  assert.equal(run.avg_cadence, 165);
  assert.equal(run.gct_balance_left_pct, 49);
  assert.deepEqual(run.pauses, [{ at_moving_time: "10:00", paused_for: "1:00" }]);
  assert.equal(run.laps.length, 1);
});

test("decoupling is positive when heart rate rises at the same output", () => {
  const { decoupling } = summarizeFit(parseFit(fit));
  assert.equal(decoupling.power_hr_pct, 9.1); // 1 - 150/165
  assert.ok(Math.abs(decoupling.pace_hr_pct - 9.1) <= 0.2);
});

test("timeline honours bucket size and window", () => {
  const { samples } = parseFit(fit);
  assert.equal(timeline(samples, { bucketSeconds: 60 }).length, 21);
  const window = timeline(samples, { bucketSeconds: 60, startSeconds: 600, endSeconds: 720 });
  assert.deepEqual(window.map((row) => row.from), ["10:00", "11:00"]);
});

test("gzip and zip exports are unwrapped", () => {
  for (const wrapped of [gzipSync(fit), zipSync({ "123_ACTIVITY.fit": new Uint8Array(fit) })]) {
    assert.equal(summarizeFit(parseFit(wrapped)).moving_time, "20:00");
  }
});

test("files that are not activities are refused", () => {
  assert.throws(() => parseFit(Buffer.from("not a fit file at all")), /not a FIT file/);
  assert.throws(() => parseFit(zipSync({ "a.txt": new Uint8Array([1]) })), /no \.fit file/);
});

test("pace never shows 60 seconds", () => {
  assert.equal(formatPace(1609.344 / 539.7), "9:00/mi");
  assert.equal(formatPace(0), null);
});
