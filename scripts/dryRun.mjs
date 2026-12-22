// Run any collector without changing the database:
//
//   node --import ./scripts/dryRun.mjs collectors/ashby.js
//
// Reads go through; every write to Supabase is answered with an empty success
// and counted instead. What would have been written is printed at the end.
// Set DRY_RUN_OUT=<file> to also keep the rows of job upserts as JSON lines.
import { appendFileSync } from "node:fs";
import dotenv from "dotenv";

dotenv.config({ path: new URL("../.env", import.meta.url), quiet: true });

const base = process.env.SUPABASE_URL;
if (!base) throw new Error("dry run: SUPABASE_URL is not set, refusing to guess what to block");
const realFetch = globalThis.fetch;
const tally = {};

globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url || input);
  const method = (init.method || input?.method || "GET").toUpperCase();
  if (!url.startsWith(base) || method === "GET" || method === "HEAD") return realFetch(input, init);

  const { pathname, searchParams } = new URL(url);
  const headers = new Headers(init.headers || input?.headers);
  let body = null;
  try { body = init.body ? JSON.parse(init.body) : null; } catch { /* not JSON */ }
  const rows = Array.isArray(body) ? body : body ? [body] : [];
  const what =
    method === "POST" ? "save"
    : method === "DELETE" ? "delete"
    : body?.is_active === false ? "hide"
    : body?.is_active === true || body?.last_seen ? "confirm"
    : "update";
  // Updates and deletes name their rows in the address: id=in.(a,b,c)
  const named = [...searchParams.values()].find((v) => v.startsWith("in.("));
  const n = method === "POST" ? rows.length : named ? named.split(",").length : 1;
  const key = `${what} ${pathname.split("/").pop()}`;
  tally[key] = (tally[key] || 0) + n;
  if (process.env.DRY_RUN_OUT && method === "POST" && pathname.endsWith("/jobs")) {
    for (const r of rows) appendFileSync(process.env.DRY_RUN_OUT, `${JSON.stringify(r)}\n`);
  }

  const one = (headers.get("accept") || "").includes("vnd.pgrst.object");
  return new Response(one ? '{"id":"dry-run"}' : "[]", {
    status: 200,
    headers: { "content-type": "application/json", "content-range": `0-${Math.max(0, n - 1)}/${n}` },
  });
};

process.on("exit", () => {
  console.log("\n🧪 DRY RUN: nothing was written. It would have been:");
  console.table(tally);
});
