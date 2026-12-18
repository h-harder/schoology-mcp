/**
 * Schoology MCP server for Cloudflare Workers.
 *
 * Speaks the MCP Streamable HTTP transport in stateless mode: every JSON-RPC
 * request is a POST to /mcp/<MCP_SECRET> and gets a single JSON response.
 */
import { Env, Schoology, SchoologyError } from "./schoology";
import { tools } from "./tools";

const SERVER_INFO = { name: "schoology-mcp", version: "1.0.0" };
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** Constant-time string comparison so the secret can't be guessed by timing. */
function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Accepts the secret as the last path segment (/mcp/<secret>) or as "Authorization: Bearer <secret>". */
function authorized(req: Request, url: URL, env: Env): boolean {
  if (!env.MCP_SECRET || env.MCP_SECRET.length < 16) return false;
  const fromPath = url.pathname.replace(/^\/mcp\/?/, "").replace(/\/$/, "");
  const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  return (fromPath !== "" && safeEqual(decodeURIComponent(fromPath), env.MCP_SECRET)) || (bearer !== "" && safeEqual(bearer, env.MCP_SECRET));
}

async function handle(msg: JsonRpcRequest, env: Env): Promise<object | null> {
  const isNotification = msg.id === undefined;
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "Read-only access to the user's Schoology account. Start with list_courses to get section ids. " +
            "Use get_upcoming_assignments for 'what's due', get_grades for grades.",
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
            annotations: { readOnlyHint: true, openWorldHint: true },
          })),
        },
      };
    case "tools/call": {
      const tool = tools.find((t) => t.name === msg.params?.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const result = await tool.run(new Schoology(env), msg.params?.arguments ?? {});
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text: JSON.stringify(result ?? null, null, 2) }] },
        };
      } catch (e) {
        const text = e instanceof SchoologyError || e instanceof Error ? e.message : String(e);
        return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], isError: true } };
      }
    }
    default:
      if (isNotification) return null; // e.g. notifications/initialized
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, server: SERVER_INFO, mcp_endpoint: "/mcp/<MCP_SECRET>" });
    }

    if (!url.pathname.startsWith("/mcp")) return json({ error: "Not found" }, 404);

    if (!env.MCP_SECRET || env.MCP_SECRET.length < 16) {
      return json({ error: "Server misconfigured: set an MCP_SECRET of at least 16 characters." }, 500);
    }
    if (!authorized(req, url, env)) return json({ error: "Unauthorized" }, 401);

    // Stateless server: no server-initiated SSE stream and no sessions to delete.
    if (req.method === "GET" || req.method === "DELETE") return new Response(null, { status: 405, headers: { Allow: "POST", ...CORS } });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(rpcError(null, -32700, "Parse error"), 400);
    }

    const batch = Array.isArray(body);
    const messages: JsonRpcRequest[] = batch ? body : [body];
    const replies = (await Promise.all(messages.map((m) => handle(m, env)))).filter((r): r is object => r !== null);

    if (replies.length === 0) return new Response(null, { status: 202, headers: CORS });
    return json(batch ? replies : replies[0]);
  },
} satisfies ExportedHandler<Env>;
