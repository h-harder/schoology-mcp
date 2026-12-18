export interface Env {
  SCHOOLOGY_CONSUMER_KEY: string;
  SCHOOLOGY_CONSUMER_SECRET: string;
  MCP_SECRET: string;
  SCHOOLOGY_API_BASE?: string;
}

const DEFAULT_BASE = "https://api.schoology.com/v1";

/** Percent-encoding as OAuth 1.0a (RFC 5849) requires. */
function oauthEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * Two-legged OAuth 1.0a header with the PLAINTEXT signature method,
 * which Schoology accepts over HTTPS.
 */
function authHeader(env: Env): string {
  const params: Record<string, string> = {
    realm: "Schoology API",
    oauth_consumer_key: env.SCHOOLOGY_CONSUMER_KEY,
    oauth_token: "",
    oauth_nonce: crypto.randomUUID().replace(/-/g, ""),
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_signature_method: "PLAINTEXT",
    oauth_version: "1.0",
    // PLAINTEXT signature is "<encoded consumer secret>&<encoded token secret>"; the token secret is empty.
    oauth_signature: oauthEncode(env.SCHOOLOGY_CONSUMER_SECRET) + "&",
  };
  return (
    "OAuth " +
    Object.entries(params)
      .map(([k, v]) => `${k}="${k === "realm" ? v : oauthEncode(v)}"`) // realm is not encoded (RFC 5849 §3.5.1)
      .join(",")
  );
}

export class SchoologyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export class Schoology {
  private base: string;
  private meCache?: Record<string, unknown>;

  constructor(private env: Env) {
    if (!env.SCHOOLOGY_CONSUMER_KEY || !env.SCHOOLOGY_CONSUMER_SECRET) {
      throw new SchoologyError(500, "SCHOOLOGY_CONSUMER_KEY and SCHOOLOGY_CONSUMER_SECRET must be set as Worker secrets.");
    }
    this.base = (env.SCHOOLOGY_API_BASE || DEFAULT_BASE).replace(/\/+$/, "");
  }

  /** GET a Schoology API path (e.g. "/users/me"). Follows redirects, re-signing each hop. */
  async get(path: string, query: Record<string, string | number | undefined> = {}): Promise<any> {
    const url = new URL(this.base + (path.startsWith("/") ? path : "/" + path));
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    const apiHost = new URL(this.base).host;
    let target = url.toString();

    for (let hop = 0; hop < 5; hop++) {
      if (new URL(target).host !== apiHost) {
        throw new SchoologyError(502, `Refusing to follow redirect to another host: ${new URL(target).host}`);
      }
      const res = await fetch(target, {
        method: "GET",
        redirect: "manual",
        headers: { Authorization: authHeader(this.env), Accept: "application/json" },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("Location");
        if (!loc) throw new SchoologyError(res.status, "Redirect without Location header");
        target = new URL(loc, target).toString();
        continue;
      }
      const text = await res.text();
      if (!res.ok) {
        throw new SchoologyError(res.status, `Schoology API ${res.status} for ${new URL(target).pathname}: ${text.slice(0, 500)}`);
      }
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch {
        return { raw: text };
      }
    }
    throw new SchoologyError(508, "Too many redirects");
  }

  async me(): Promise<Record<string, unknown>> {
    if (!this.meCache) this.meCache = await this.get("/users/me");
    return this.meCache!;
  }

  async uid(): Promise<string> {
    const me = await this.me();
    const id = me.id ?? me.uid;
    if (id === undefined) throw new SchoologyError(500, "Could not determine your Schoology user id from /users/me");
    return String(id);
  }
}

/** Drop null, empty strings, empty arrays and empty objects to keep tool output small. */
export function compact(value: any): any {
  if (Array.isArray(value)) {
    const arr = value.map(compact).filter((v) => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "links") continue; // Schoology's self-links add noise
      const c = compact(v);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (value === null || value === "") return undefined;
  return value;
}

/** Keep only the listed fields of each item. */
export function pick<T extends Record<string, any>>(items: T[] | undefined, fields: string[]): Record<string, any>[] {
  return (items ?? []).map((it) => {
    const o: Record<string, any> = {};
    for (const f of fields) if (it[f] !== undefined && it[f] !== null && it[f] !== "") o[f] = it[f];
    return o;
  });
}

/** Strip HTML tags from Schoology rich-text fields. */
export function stripHtml(s: unknown): unknown {
  if (typeof s !== "string") return s;
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
