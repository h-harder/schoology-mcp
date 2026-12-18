import { Schoology, compact, pick, stripHtml } from "./schoology";

type Args = Record<string, any>;

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
  run: (s: Schoology, args: Args) => Promise<unknown>;
}

const sectionId = { type: "string", description: "Course section id (from list_courses)." };
const limit = (def: number) => ({
  type: "integer",
  minimum: 1,
  maximum: 200,
  description: `Maximum number of items to return (default ${def}).`,
});
const obj = (properties: Record<string, any> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function req(args: Args, key: string): string {
  const v = args[key];
  if (v === undefined || v === null || v === "") throw new Error(`Missing required argument: ${key}`);
  return encodeURIComponent(String(v));
}

const ASSIGNMENT_FIELDS = ["id", "title", "due", "max_points", "grading_category", "type", "allow_dropbox", "completed", "web_url"];

function shapeAssignment(a: any) {
  const o: any = pick([a], ASSIGNMENT_FIELDS)[0];
  if (a.description) o.description = stripHtml(a.description);
  return o;
}

/** Parse Schoology's "YYYY-MM-DD HH:MM:SS" (school-local time) into a sortable value. */
function dueTime(due: unknown): number {
  if (typeof due !== "string" || !due) return NaN;
  return Date.parse(due.replace(" ", "T"));
}

export const tools: Tool[] = [
  {
    name: "get_me",
    description: "Get the Schoology profile of the account the API key belongs to (name, id, school, role).",
    inputSchema: obj(),
    run: async (s) => {
      const me: any = await s.me();
      return pick([me], ["id", "uid", "name_display", "name_first", "name_last", "primary_email", "username", "school_id", "building_id", "role_id", "grad_year", "tz_name"])[0];
    },
  },
  {
    name: "list_courses",
    description: "List the course sections you are enrolled in. Returns section ids used by the other tools.",
    inputSchema: obj(),
    run: async (s) => {
      const uid = await s.uid();
      const r = await s.get(`/users/${uid}/sections`);
      return pick(r.section, ["id", "course_title", "course_code", "section_title", "course_id", "grading_periods", "active"]);
    },
  },
  {
    name: "list_assignments",
    description: "List assignments in one course section, with due dates and points.",
    inputSchema: obj({ section_id: sectionId, limit: limit(50) }, ["section_id"]),
    run: async (s, a) => {
      const r = await s.get(`/sections/${req(a, "section_id")}/assignments`, { start: 0, limit: a.limit ?? 50 });
      return (r.assignment ?? []).map(shapeAssignment);
    },
  },
  {
    name: "get_assignment",
    description: "Get full details of one assignment, including its description.",
    inputSchema: obj({ section_id: sectionId, assignment_id: { type: "string" } }, ["section_id", "assignment_id"]),
    run: async (s, a) => {
      const r = await s.get(`/sections/${req(a, "section_id")}/assignments/${req(a, "assignment_id")}`);
      return compact({ ...shapeAssignment(r), attachments: r.attachments });
    },
  },
  {
    name: "get_upcoming_assignments",
    description:
      "List assignments due in the next N days across all your courses, soonest first. Due times are in your school's time zone.",
    inputSchema: obj({
      days: { type: "integer", minimum: 1, maximum: 120, description: "How many days ahead to look (default 14)." },
      include_overdue_days: {
        type: "integer",
        minimum: 0,
        maximum: 60,
        description: "Also include assignments that were due in the last N days (default 0).",
      },
    }),
    run: async (s, a) => {
      const uid = await s.uid();
      const sections: any[] = (await s.get(`/users/${uid}/sections`)).section ?? [];
      const now = Date.now();
      const from = now - (a.include_overdue_days ?? 0) * 86400_000;
      const to = now + (a.days ?? 14) * 86400_000;
      const lists = await Promise.all(
        sections.map(async (sec) => {
          try {
            const r = await s.get(`/sections/${sec.id}/assignments`, { start: 0, limit: 200 });
            return (r.assignment ?? []).map((x: any) => ({
              course: sec.course_title,
              section_id: sec.id,
              ...pick([x], ["id", "title", "due", "max_points", "completed", "web_url"])[0],
            }));
          } catch {
            return [];
          }
        }),
      );
      return lists
        .flat()
        .filter((x) => {
          const t = dueTime(x.due);
          return !isNaN(t) && t >= from && t <= to;
        })
        .sort((x, y) => dueTime(x.due) - dueTime(y.due));
    },
  },
  {
    name: "get_grades",
    description:
      "Get your grades: per-assignment grades and final/period grades. Optionally limit to one course section.",
    inputSchema: obj({ section_id: { ...sectionId, description: "Optional course section id." } }),
    run: async (s, a) => {
      const uid = await s.uid();
      const r = await s.get(`/users/${uid}/grades`, { section_id: a.section_id });
      return compact(r.section ?? r);
    },
  },
  {
    name: "list_events",
    description: "List calendar events (including assignment due dates) for you, or for one course section.",
    inputSchema: obj({
      section_id: { ...sectionId, description: "Optional. Omit for your personal calendar across courses." },
      start_date: { type: "string", description: "YYYY-MM-DD (default today)." },
      end_date: { type: "string", description: "YYYY-MM-DD (default 30 days after start)." },
      limit: limit(100),
    }),
    run: async (s, a) => {
      const start = a.start_date ?? new Date().toISOString().slice(0, 10);
      const end = a.end_date ?? new Date(Date.parse(start) + 30 * 86400_000).toISOString().slice(0, 10);
      const path = a.section_id ? `/sections/${req(a, "section_id")}/events` : `/users/${await s.uid()}/events`;
      const r = await s.get(path, { start_date: start, end_date: end, start: 0, limit: a.limit ?? 100 });
      return (r.event ?? []).map((e: any) =>
        compact({
          ...pick([e], ["id", "title", "start", "end", "all_day", "type", "assignment_id", "realm", "section_id", "web_url"])[0],
          description: stripHtml(e.description),
        }),
      );
    },
  },
  {
    name: "list_course_updates",
    description: "List recent posts/announcements (updates) in a course section.",
    inputSchema: obj({ section_id: sectionId, limit: limit(20) }, ["section_id"]),
    run: async (s, a) => {
      const r = await s.get(`/sections/${req(a, "section_id")}/updates`, { start: 0, limit: a.limit ?? 20 });
      return (r.update ?? []).map((u: any) =>
        compact({ id: u.id, uid: u.uid, created: u.created, likes: u.likes, num_comments: u.num_comments, body: stripHtml(u.body) }),
      );
    },
  },
  {
    name: "list_course_materials",
    description:
      "List the materials (folders, documents, links, pages, assignments) in a course section folder. Use folder_id 0 or omit it for the top level.",
    inputSchema: obj({ section_id: sectionId, folder_id: { type: "string", description: "Folder id (default 0 = top level)." } }, ["section_id"]),
    run: async (s, a) => {
      const folder = a.folder_id ? req(a, "folder_id") : "0";
      const sid = req(a, "section_id");
      // Schoology documents this under both realms depending on the district's API version.
      let r: any;
      try {
        r = await s.get(`/courses/${sid}/folder/${folder}`);
      } catch {
        r = await s.get(`/sections/${sid}/folder/${folder}`);
      }
      return compact({
        folder: pick([r], ["id", "title"])[0],
        items: pick(r["folder-item"], ["id", "title", "type", "body", "location", "available", "completed", "web_url"]),
      });
    },
  },
  {
    name: "list_discussions",
    description: "List discussion threads in a course section.",
    inputSchema: obj({ section_id: sectionId, limit: limit(50) }, ["section_id"]),
    run: async (s, a) => {
      const r = await s.get(`/sections/${req(a, "section_id")}/discussions`, { start: 0, limit: a.limit ?? 50 });
      return (r.discussion ?? []).map((d: any) =>
        compact({ ...pick([d], ["id", "title", "due", "graded", "num_comments", "published", "web_url"])[0], body: stripHtml(d.body) }),
      );
    },
  },
  {
    name: "list_messages",
    description: "List message threads in your Schoology inbox.",
    inputSchema: obj({ limit: limit(20) }),
    run: async (s, a) => {
      const r = await s.get(`/messages/inbox`, { start: 0, limit: a.limit ?? 20 });
      return pick(r.message, ["id", "subject", "recipient_ids", "last_updated", "author_id", "message_status"]);
    },
  },
  {
    name: "read_message",
    description: "Read all messages in one inbox thread.",
    inputSchema: obj({ message_id: { type: "string", description: "Thread id from list_messages." } }, ["message_id"]),
    run: async (s, a) => {
      const r = await s.get(`/messages/inbox/${req(a, "message_id")}`);
      return (r.message ?? []).map((m: any) =>
        compact({ ...pick([m], ["id", "subject", "author_id", "last_updated"])[0], message: stripHtml(m.message) }),
      );
    },
  },
  {
    name: "schoology_get",
    description:
      "Read-only escape hatch: GET any Schoology API v1 path (e.g. '/sections/123/documents') and return the JSON. Use when no specific tool covers what you need. See https://developers.schoology.com/api-documentation/rest-api-v1",
    inputSchema: obj(
      {
        path: { type: "string", description: "API path beginning with '/', without the /v1 prefix." },
        query: { type: "object", additionalProperties: { type: ["string", "number"] }, description: "Optional query parameters." },
      },
      ["path"],
    ),
    run: async (s, a) => {
      const path = String(a.path ?? "");
      if (!path.startsWith("/") || path.includes("..") || /^\/\//.test(path)) throw new Error("path must be an API path starting with '/'");
      return compact(await s.get(path, a.query ?? {}));
    },
  },
];
