# Schoology MCP

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server that connects Claude to your Schoology account: courses, assignments, grades, calendar, course posts, materials, discussions and inbox.

It runs on **Cloudflare Workers** (free tier) and uses the MCP Streamable HTTP transport.
**Setup guide (GitHub Pages):** https://h-harder.github.io/schoology-mcp/

> **Why isn't the MCP URL the GitHub Pages link?** GitHub Pages only serves static files. It can't answer the POST requests an MCP client sends, and it can't keep your Schoology API secret private. So the Pages site is the setup guide and URL builder, and the server itself runs on your Worker.

## Quick start

1. Get your Schoology **Consumer Key** and **Consumer Secret** from `https://<your-school>.schoology.com/api`.
2. Generate an MCP secret (at least 16 characters), e.g. `openssl rand -hex 24`.
3. Deploy:

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/h-harder/schoology-mcp)

   or from a terminal:

   ```sh
   npm install
   npx wrangler secret put SCHOOLOGY_CONSUMER_KEY
   npx wrangler secret put SCHOOLOGY_CONSUMER_SECRET
   npx wrangler secret put MCP_SECRET
   npx wrangler deploy
   ```

4. Your MCP URL is `https://schoology-mcp.<you>.workers.dev/mcp/<MCP_SECRET>`.
5. Add it to Claude:
   - **Claude apps:** Settings → Connectors → Add custom connector, paste the URL.
   - **Claude Code:** `claude mcp add --transport http schoology https://schoology-mcp.<you>.workers.dev/mcp/<MCP_SECRET>`

The secret can also be sent as `Authorization: Bearer <MCP_SECRET>` to `/mcp` instead of in the path. Treat the full URL like a password: anyone who has it can read your Schoology data.

## Tools

| Tool | What it does |
| --- | --- |
| `get_me` | Your profile |
| `list_courses` | Your course sections (ids used by other tools) |
| `list_assignments`, `get_assignment` | Assignments in a section |
| `get_upcoming_assignments` | Everything due in the next N days, all courses, soonest first |
| `get_grades` | Assignment, period and final grades |
| `list_events` | Calendar events, personal or per section |
| `list_course_updates` | Course posts/announcements |
| `list_course_materials` | Folder contents (documents, links, pages) |
| `list_discussions` | Discussion threads |
| `list_messages`, `read_message` | Inbox |
| `schoology_get` | Any other read-only `GET` path in the [Schoology API v1](https://developers.schoology.com/api-documentation/rest-api-v1) |

Everything is read-only: no submitting, posting or messaging.

## Configuration

| Name | Kind | Purpose |
| --- | --- | --- |
| `SCHOOLOGY_CONSUMER_KEY` | secret | Schoology API key |
| `SCHOOLOGY_CONSUMER_SECRET` | secret | Schoology API secret |
| `MCP_SECRET` | secret | Protects the MCP endpoint (≥16 chars) |
| `SCHOOLOGY_API_BASE` | var | Defaults to `https://api.schoology.com/v1` |

## Local development

```sh
cp .dev.vars.example .dev.vars   # fill in values
npm run dev                      # http://localhost:8787/mcp/<MCP_SECRET>
npm run typecheck
```

## GitHub Pages

The setup site lives in `docs/`. Enable it under **Settings → Pages → Deploy from a branch → `main` / `/docs`**.
