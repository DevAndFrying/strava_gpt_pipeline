import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const digest = (text) => createHash("sha256").update(text).digest();

/**
 * Serves MCP over HTTP. This is health data on a public address, so every
 * request must carry the token, in one of two ways:
 *   Authorization: Bearer <token>   to /mcp
 *   the secret address              /<token>/mcp
 */
export async function startHttp({ createServer, token, port, host }) {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token ?? "")) {
    throw new Error("MCP_TOKEN must be at least 32 letters or digits. Make one with: openssl rand -hex 32");
  }
  const expected = digest(token);
  const matches = (given) => timingSafeEqual(digest(given), expected);

  const listener = http.createServer(async (request, response) => {
    const path = request.url.split("?")[0];
    const secret = path.match(/^\/([^/]+)\/mcp$/)?.[1];
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];

    if (path === "/healthz") return response.writeHead(200).end("ok");
    if (path === "/mcp" ? !(bearer && matches(bearer)) : !(secret && matches(secret))) {
      return response.writeHead(path === "/mcp" ? 401 : 404).end();
    }
    // Stateless: there are no sessions to resume or close.
    if (request.method !== "POST") return response.writeHead(405, { Allow: "POST" }).end();

    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.on("close", () => server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      console.error("Request failed:", error.message);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise((resolve, reject) => listener.once("error", reject).listen(port, host, resolve));
  console.error(`garmin-mcp listening on ${host}:${listener.address().port}`);
  process.once("SIGTERM", () => process.exit(0));
}
