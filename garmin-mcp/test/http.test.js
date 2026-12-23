import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const serverPath = fileURLToPath(new URL("../server.js", import.meta.url));
const token = "a1".repeat(32);
let child;
let base;

function start(env) {
  const started = spawn(process.execPath, [serverPath, "--http"], {
    env: { PORT: "0", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const output = new Promise((resolve) => {
    let text = "";
    started.stderr.on("data", (chunk) => {
      text += chunk;
      if (/listening on|MCP_TOKEN must/.test(text)) resolve(text);
    });
  });
  return { started, output };
}

before(async () => {
  const { started, output } = start({ MCP_TOKEN: token });
  child = started;
  base = `http://${(await output).match(/listening on (\S+)/)[1]}`;
});
after(() => child.kill());

async function toolCount(url, headers = {}) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const { tools } = await client.listTools();
  await client.close();
  return tools.length;
}

test("the secret address and the bearer header both work", async () => {
  assert.equal(await toolCount(`${base}/${token}/mcp`), 5);
  assert.equal(await toolCount(`${base}/mcp`, { Authorization: `Bearer ${token}` }), 5);
});

test("anything without the token is refused", async () => {
  const status = async (path, headers) => (await fetch(base + path, { method: "POST", headers, body: "{}" })).status;
  assert.equal(await status("/mcp"), 401);
  assert.equal(await status("/mcp", { Authorization: "Bearer nope" }), 401);
  assert.equal(await status(`/${token.slice(1)}/mcp`), 404);
  assert.equal(await status("/.env"), 404);
  assert.equal(await status(`/${token}`), 404);
});

test("it will not start without a strong token", async () => {
  for (const env of [{}, { MCP_TOKEN: "short" }]) {
    const { started, output } = start(env);
    assert.match(await output, /MCP_TOKEN must be/);
    started.kill();
  }
});
