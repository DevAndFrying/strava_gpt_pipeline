import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { compact } from "../lib/wellness.js";
import { syntheticRun } from "./helpers.js";

const serverPath = fileURLToPath(new URL("../server.js", import.meta.url));
const mock = new URL("./mock-garmin.js", import.meta.url).href;
let folder;
let client;

async function connect(key) {
  const next = new Client({ name: "test", version: "1" });
  await next.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", mock, serverPath],
      env: { GARMIN_PERSONAL_API_KEY: key, FIT_DIR: path.join(folder, "fit"), DATA_DIR: folder },
    }),
  );
  return next;
}

async function call(name, args = {}, using = client) {
  const result = await using.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}

before(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "garmin-mcp-"));
  await fs.mkdir(path.join(folder, "fit"));
  await fs.writeFile(path.join(folder, "fit", "run.fit"), syntheticRun());
  await fs.writeFile(path.join(folder, "secret.fit"), "outside FIT_DIR");
  client = await connect("good");
});

after(async () => {
  await client.close();
  await fs.rm(folder, { recursive: true });
});

test("every tool is listed as read-only", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "get_activity", "get_timeline", "get_wellness", "list_activities", "list_fit_files",
  ]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint));
});

test("wellness is compacted, and one failing section does not lose the rest", async () => {
  const result = await call("get_wellness", { oldest: "2026-01-10", newest: "2026-01-11" });
  assert.deepEqual(result.hrv, { hrvSummaries: [{ calendarDate: "2026-01-10", weeklyAvg: 47, lastNightAvg: 50 }] });
  assert.deepEqual(result.sleep, [{ calendarDate: "2026-01-10", sleepTimeSeconds: 27000 }]);
  assert.equal(result.daily, "no data");
  assert.match(result.errors.vo2max, /HTTP 500/);
});

test("ranges are limited to 31 days", async () => {
  assert.match((await call("get_wellness", { oldest: "2026-01-01", newest: "2026-03-01" })).error, /31 days/);
  assert.match((await call("get_wellness", { oldest: "2026-01-02", newest: "2026-01-01" })).error, /31 days/);
});

test("compact keeps zeros and false", () => {
  assert.deepEqual(compact({ steps: 0, ok: false, userId: 5, note: null }), { steps: 0, ok: false });
});

test("activities are paged", async () => {
  const all = await call("list_activities");
  assert.equal(all.length, 25);
  assert.equal(new Set(all.map((a) => a.id)).size, 25);
  assert.equal(all[0].distance_mi, 2.24);
  assert.equal((await call("list_activities", { limit: 3 })).length, 3);
});

test("an activity can be read by id or by file", async () => {
  const byId = await call("get_activity", { activity_id: "1000" });
  assert.equal(byId.moving_time, "20:00");
  assert.deepEqual(await call("get_activity", { file: "run.fit" }), byId);
  assert.equal((await call("get_timeline", { activity_id: "1000", bucket_seconds: 300 })).length, 5);
});

test("neither a file name nor an id can reach elsewhere", async () => {
  assert.match((await call("get_activity", { file: "../secret.fit" })).error, /No file named/);
  assert.match((await call("get_activity", { activity_id: "../../x" })).error, /positive integer/);
});

test("a bad key gives a clear error that repeats neither the key nor Garmin's reply", async () => {
  const other = await connect("wrong-key");
  const { error } = await call("list_activities", {}, other);
  assert.match(error, /Personal API key is valid/);
  assert.doesNotMatch(error, /wrong-key|secret detail/);
  await other.close();
});
