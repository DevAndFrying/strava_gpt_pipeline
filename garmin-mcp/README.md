# garmin-mcp

A small, read-only MCP server that lets Claude read your Garmin Connect data:
overnight HRV, sleep, resting HR, and the run detail that Strava does not keep
(ground contact balance, vertical ratio, training load).

It uses Garmin's official
[Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/)
through the web app's `garmin.js`. Your API key stays in `garmin-mcp/.env`,
which git ignores. What a tool returns does go to Claude, as part of the chat.

## Why it leaves Strava out

Strava's [API Policy](https://www.strava.com/legal/api_policy) (June 1, 2026)
bars using API data in an AI application, including putting it in a context
window (5.3), and bars running your own MCP server on it (5.16). The official
Strava connector is the allowed route (3.5), so use it alongside this one.

## Set up

```bash
cd garmin-mcp
cp .env.example .env   # put your Garmin Personal API key in .env
```

### Option A: Docker (works with Claude on the web, phone and desktop)

Claude calls a remote server from Anthropic's cloud, not from your device, so
the container needs a public HTTPS address. A tunnel provides one without
opening a port on your router.

1. Run `openssl rand -hex 32` and put the result in `.env` as `MCP_TOKEN`.
2. Start it, from this folder: `docker compose up -d --build`
3. Check it: `docker compose exec garmin-mcp node server.js --check`
4. Give it an HTTPS address. With [Tailscale Funnel](https://tailscale.com/kb/1223/funnel):
   `tailscale funnel --bg 8787`. Then `https://YOUR-ADDRESS/healthz` says `ok`.
   Every other page is blank on purpose.
5. In Claude, add a custom connector with this address and no sign-in:

   ```text
   https://YOUR-ADDRESS/YOUR_MCP_TOKEN/mcp
   ```

   If your account shows a "Request headers" section, use
   `https://YOUR-ADDRESS/mcp` with the header
   `Authorization: Bearer YOUR_MCP_TOKEN` instead. That keeps the token out of
   the address and out of proxy logs.

**Treat the full address like a password.** Anyone who has it can read your
health data. To revoke it, change `MCP_TOKEN` and run `docker compose up -d`.

**Never tunnel port 5174.** That is the web app, and it has no login.

### Option B: Claude desktop app (no public address)

You need Node.js 20.12 or newer. Run `npm install` in the repository root and
again in `garmin-mcp`, then `npm run check`. In Claude desktop, open Settings >
Developer > Edit Config and add this, using the full path on your computer:

```json
{
  "mcpServers": {
    "garmin": {
      "command": "node",
      "args": ["/full/path/to/strava_gpt_pipeline/garmin-mcp/server.js"]
    }
  }
}
```

If the repository is in WSL and Claude is on Windows, use
`"command": "wsl"` and `"args": ["node", "/home/you/.../server.js"]`.
Quit Claude completely and open it again.

## Tools

| Tool | Returns |
|---|---|
| `get_wellness` | HRV, sleep, daily summary and VO2 max, up to 31 days |
| `list_activities` | Recent Garmin activities |
| `get_activity` | Laps, mile splits, running dynamics, load, decoupling |
| `get_timeline` | Pace, HR and power in equal time slices, to find real intervals |
| `list_fit_files` | FIT exports you put in `fit/` (Docker) or `FIT_DIR` (desktop) |

## Limits

- The Personal API does not offer training readiness or training status.
- Garmin keys expire. Make a new one when the check says authorization failed.
- On a treadmill, watch pace and distance are estimates.

## Tests

`npm test` uses a synthetic run and a mock API, so it needs no key.
