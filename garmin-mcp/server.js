#!/usr/bin/env node
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { parseFit, summarizeFit, timeline } from "./lib/fit.js";
import { startHttp } from "./lib/http.js";
import { addDays, listActivities, wellness } from "./lib/wellness.js";

const { createGarminService } = createRequire(import.meta.url)("../garmin.js");

// stdout carries the MCP protocol, so anything for a person goes to stderr.
const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const fitDir = process.env.FIT_DIR ? path.resolve(process.env.FIT_DIR.replace(/^~(?=$|[\\/])/, os.homedir())) : null;
// Same service as the web app. Without a key in .env, it uses the one saved there.
const garmin = createGarminService({ dataDir: process.env.DATA_DIR || path.join(here, "..") });

const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

async function listFitFiles() {
  if (!fitDir) throw new Error("FIT_DIR is not set. Add it to garmin-mcp/.env and restart Claude.");
  const names = (await fs.readdir(fitDir)).filter((name) => /\.(fit|zip)$/i.test(name));
  const files = await Promise.all(
    names.map(async (name) => ({ file: name, modified: (await fs.stat(path.join(fitDir, name))).mtime.toISOString() })),
  );
  return files.sort((a, b) => b.modified.localeCompare(a.modified));
}

async function loadActivity({ activity_id, file }) {
  if (Boolean(activity_id) === Boolean(file)) throw new Error("Give either activity_id or file, not both.");
  if (activity_id) return parseFit((await garmin.downloadFit(activity_id)).content);
  // Only names that the listing returned, so a path cannot reach outside FIT_DIR.
  const known = await listFitFiles();
  if (!known.some((entry) => entry.file === file)) throw new Error(`No file named "${file}" in FIT_DIR.`);
  return parseFit(await fs.readFile(path.join(fitDir, file)));
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const activityInput = {
  activity_id: z.string().optional().describe("Garmin activity id from list_activities"),
  file: z.string().optional().describe("File name from list_fit_files"),
};

function createServer() {
  const server = new McpServer({ name: "garmin", version: "0.1.0" });

  function tool(name, description, inputSchema, run) {
    server.registerTool(
      name,
      { description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } },
      async (input) => {
        try {
          return { content: [{ type: "text", text: JSON.stringify(await run(input)) }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: error.message }] };
        }
      },
    );
  }

  const range = {
    oldest: day.optional().describe("Default: 13 days before newest"),
    newest: day.optional().describe("Default: today"),
  };

  tool(
    "get_wellness",
    "Daily recovery data from Garmin Connect for up to 31 days: overnight HRV (RMSSD, ms) with Garmin's baseline and status, sleep, daily summary with resting HR and stress, and VO2 max. A section that Garmin could not return is listed under errors.",
    range,
    ({ oldest, newest = today() }) => wellness(garmin, oldest ?? addDays(newest, -13), newest),
  );

  tool(
    "list_activities",
    "Recent Garmin activities. Use an id from here with get_activity or get_timeline.",
    { ...range, limit: z.number().int().min(1).max(100).default(30) },
    ({ oldest, newest = today(), limit }) =>
      listActivities(garmin, { oldest: oldest ?? addDays(newest, -13), newest, limit }),
  );

  tool("list_fit_files", "Garmin FIT exports in the local folder, newest first.", {}, async () =>
    (await listFitFiles()).slice(0, 100),
  );

  tool(
    "get_activity",
    "Full analysis of one activity from its FIT file: laps, mile splits, ground contact balance, vertical ratio, training load, and decoupling (positive means efficiency faded in the second half; only meaningful for steady runs). Laps triggered by distance are automatic and can blend intervals with rest; use get_timeline to find the real reps.",
    activityInput,
    async (input) => summarizeFit(await loadActivity(input)),
  );

  tool(
    "get_timeline",
    "One activity in equal slices of moving time, for interval structure, pacing and fade.",
    {
      ...activityInput,
      bucket_seconds: z.number().int().min(5).max(600).default(60),
      start_minute: z.number().min(0).optional(),
      end_minute: z.number().positive().optional(),
    },
    async ({ bucket_seconds, start_minute = 0, end_minute, ...input }) => {
      const { samples } = await loadActivity(input);
      const rows = timeline(samples, {
        bucketSeconds: bucket_seconds,
        startSeconds: start_minute * 60,
        endSeconds: end_minute === undefined ? Infinity : end_minute * 60,
      });
      if (rows.length > 400) throw new Error("That is more than 400 slices. Use a larger bucket_seconds or a shorter window.");
      return rows;
    },
  );

  return server;
}

if (process.argv.includes("--check")) {
  await check();
} else if (process.argv.includes("--http")) {
  await startHttp({
    createServer,
    token: process.env.MCP_TOKEN,
    port: Number(process.env.PORT || 8787),
    host: process.env.HOST || "127.0.0.1",
  });
} else {
  await createServer().connect(new StdioServerTransport());
}

async function check() {
  const attempt = async (label, run) => {
    try {
      console.log(`OK    ${label}: ${await run()}`);
    } catch (error) {
      console.log(`FAIL  ${label}: ${error.message}`);
    }
  };
  await attempt("Garmin", async () => {
    const result = await wellness(garmin, addDays(today(), -6), today());
    const failed = Object.entries(result.errors ?? {}).map(([name, message]) => `${name}: ${message}`);
    if (failed.length) throw new Error(failed.join(" | "));
    return `received ${Object.keys(result).join(", ")}`;
  });
  await attempt("Activities", async () => {
    const activities = await listActivities(garmin, { oldest: addDays(today(), -13), newest: today(), limit: 30 });
    return `${activities.length} in the last 14 days`;
  });
  if (fitDir) await attempt("FIT_DIR", async () => `${(await listFitFiles()).length} files`);
  else console.log("--    FIT_DIR: not set (optional)");
}
