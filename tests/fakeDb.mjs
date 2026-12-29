// A stand-in for the jobs table: answers the few PostgREST calls the save
// code makes, from memory. Nothing here reaches the network.
process.env.SUPABASE_URL = "http://fake.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fake";
process.env.STORED_RETRY_MS = "1";

export const db = { jobs: [], collector_runs: [], collector_board_failures: [], calls: [], failReads: 0, failCounts: [] }; // failReads: how many page reads in a row time out; failCounts: kinds of count that do ("exact", "planned")
let nextId = 1;
const id = () => `id-${String(nextId++).padStart(6, "0")}`;

export const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();
export const hoursAgo = (n) => new Date(Date.now() - n * 36e5).toISOString();

export function stored(over = {}) {
  const row = {
    id: id(), source: "test", source_job_id: `s${nextId}`, title: "Data Engineer", company: "Acme",
    location: "Austin, TX", is_active: true, last_seen: hoursAgo(1), posted_date: daysAgo(5),
    created_at: daysAgo(5), description: "x", ...over,
  };
  db.jobs.push(row);
  return row;
}

export const job = (sid, over = {}) => ({
  source: "test", source_job_id: sid, title: `Engineer ${sid}`, company: `Co ${sid}`, location: "Austin, TX",
  posted_date: daysAgo(2), is_active: true, last_seen: new Date().toISOString(), description: "new", ...over,
});

const value = (row, col) => (row[col] === undefined ? null : row[col]);
const cmp = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
// Dates are written both with "Z" and "+00:00"; compare them as moments.
const plain = (v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v);

function matches(row, col, cond) {
  const m = cond.match(/^(eq|gt|gte|lt|lte|is|in)\.([\s\S]*)$/);
  if (!m) throw new Error(`fake db: unknown filter ${col}=${cond}`);
  const [, op, raw] = m;
  const v = value(row, col);
  if (op === "is") return raw === "null" ? v === null : String(v) === raw;
  if (op === "in") return raw.slice(1, -1).split(",").map((x) => x.replace(/^"|"$/g, "")).includes(String(v));
  if (v === null) return false;
  if (op === "eq") return String(v) === raw;
  const c = cmp(plain(v), plain(typeof v === "number" ? Number(raw) : raw));
  return { gt: c > 0, gte: c >= 0, lt: c < 0, lte: c <= 0 }[op];
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url || input));
  const method = (init.method || "GET").toUpperCase();
  const table = url.pathname.split("/").pop();
  const headers = new Headers(init.headers);
  const params = [...url.searchParams];
  db.calls.push({ method, table });
  const reply = (body, extra = {}, status = 200) =>
    new Response(method === "HEAD" ? null : JSON.stringify(body), {
      status, headers: { "content-type": "application/json", ...extra },
    });
  if (db.failReads > 0 && method === "GET" && url.searchParams.get("limit") === "500") {
    db.failReads--;
    return reply({ message: "canceling statement due to statement timeout" }, {}, 500);
  }

  const counting = headers.get("prefer")?.match(/count=(\w+)/)?.[1];
  if (method === "HEAD" && db.failCounts.includes(counting)) return reply(null, {}, 500);

  const rows = db[table];
  const skip = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
  const found = rows.filter((r) => params.every(([k, v]) => skip.has(k) || matches(r, k, v)));

  if (method === "GET" || method === "HEAD") {
    let out = [...found];
    const order = url.searchParams.get("order")?.split(".")[0];
    if (order) out.sort((a, b) => cmp(value(a, order), value(b, order)));
    const offset = Number(url.searchParams.get("offset") || 0);
    const limit = Number(url.searchParams.get("limit") || 1e9);
    out = out.slice(offset, offset + limit);
    if ((headers.get("accept") || "").includes("vnd.pgrst.object")) {
      return out.length ? reply(out[0]) : reply({ code: "PGRST116", message: "0 rows", details: "0 rows" }, {}, 406);
    }
    return reply(out, { "content-range": `0-${Math.max(0, out.length - 1)}/${found.length}` });
  }
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === "PATCH") {
    for (const r of found) Object.assign(r, body);
    return reply([]);
  }
  if (method === "POST") {
    for (const r of [body].flat()) {
      const held = table === "jobs" && rows.find((x) => x.source === r.source && x.source_job_id === r.source_job_id);
      if (held) Object.assign(held, r);
      else rows.push({ id: id(), created_at: new Date().toISOString(), ...r });
    }
    return reply((headers.get("accept") || "").includes("vnd.pgrst.object") ? rows.at(-1) : []);
  }
  throw new Error(`fake db: unexpected ${method} ${table}`);
};
