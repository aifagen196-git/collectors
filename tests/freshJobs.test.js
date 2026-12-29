// The rules that decide which jobs are stored: newest first, nothing rewritten
// without need, nothing shown for longer than it should be.
//   node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { db, stored, job, daysAgo, hoursAgo } from "./fakeDb.mjs";

process.env.MAX_TOTAL_JOBS = "20";
process.env.FREE_PLACES = "5";
process.env.ESTIMATE_MARGIN = "3";
process.env.ROOM_RECOUNT_MS = "0"; // tests change the table between saves
const S = await import("../processors/saveJobs.js");
const { runStats } = await import("../processors/runStats.js");
const { isTooOld, postedCutoff } = await import("../processors/freshness.js");
const { findCutoff, makeRoom } = await import("../scripts/makeRoom.js");

let n = 0;
// Each test gets its own source, because a run reads a source's jobs once.
const fresh = () => {
  db.jobs.length = 0;
  db.calls.length = 0;
  db.failReads = 0;
  db.failCounts = [];
  Object.assign(runStats, { unchanged: 0, tooOld: 0, full: 0 });
  delete process.env.JOB_POSTED_CUTOFF;
  return `src${++n}`;
};
const find = (source, sid) => db.jobs.find((r) => r.source === source && r.source_job_id === sid);
const writes = () => db.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD").length;

test("a job confirmed an hour ago is not written again, but counts as saved", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", last_seen: hoursAgo(1) });
  const r = await S.saveJobs([job("a", { source })]);
  assert.equal(writes(), 0);
  assert.equal(r.saved, 1);
  assert.equal(runStats.unchanged, 1);
});

test("a job last confirmed 15 hours ago is written; an edited one always is", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", last_seen: hoursAgo(15) });
  stored({ source, source_job_id: "b", last_seen: hoursAgo(1) });
  await S.saveJobs([job("a", { source, title: "New title" })]);
  assert.equal(find(source, "a").title, "New title");
  await S.saveJobs([job("b", { source, title: "Edited" })], {}, { changed: true });
  assert.equal(find(source, "b").title, "Edited");
});

test("postings older than the limit are never stored; undated ones are", async () => {
  const source = fresh();
  await S.saveJobs([
    job("old", { source, posted_date: daysAgo(200) }),
    job("undated", { source, posted_date: null }),
    job("new", { source }),
  ]);
  assert.deepEqual(db.jobs.map((r) => r.source_job_id).sort(), ["new", "undated"]);
  assert.equal(runStats.tooOld, 1);
});

test("a tighter limit from makeRoom applies, a looser one doesn't", () => {
  fresh();
  process.env.JOB_POSTED_CUTOFF = daysAgo(60);
  assert.equal(isTooOld(daysAgo(61)), true);
  assert.equal(isTooOld(daysAgo(59)), false);
  process.env.JOB_POSTED_CUTOFF = daysAgo(900);
  assert.equal(isTooOld(daysAgo(200)), true);
  process.env.JOB_POSTED_CUTOFF = "nonsense";
  assert.equal(isTooOld(daysAgo(200)), true);
  assert.equal(isTooOld(null), false);
  assert.equal(isTooOld("not a date"), false);
  delete process.env.JOB_POSTED_CUTOFF;
  assert.ok(postedCutoff() < Date.now());
});

test("when places are short the most recently posted get them, and the rest are counted", async () => {
  const source = fresh();
  for (let i = 0; i < 18; i++) stored({ source: "other", source_job_id: `o${i}` });
  await S.saveJobs([
    job("p9", { source, posted_date: daysAgo(9) }),
    job("p1", { source, posted_date: daysAgo(1) }),
    job("p5", { source, posted_date: daysAgo(5) }),
    job("p2", { source, posted_date: daysAgo(2) }),
  ]);
  assert.deepEqual(db.jobs.filter((r) => r.source === source).map((r) => r.source_job_id).sort(), ["p1", "p2"]);
  assert.equal(runStats.full, 2);
  assert.equal(db.jobs.length, 20);
});

test("pages are only opened for jobs that would get a place", async () => {
  fresh();
  for (let i = 0; i < 18; i++) stored({ source: "other", source_job_id: `o${i}` });
  assert.deepEqual(await S.withinRoom(["a", "b", "c", "d", "e"]), ["a", "b"]);
  assert.equal(runStats.full, 3);
});

test("a count the database is too busy for doesn't make the table look full", async () => {
  const source = fresh();
  for (let i = 0; i < 10; i++) stored({ source: "other", source_job_id: `o${i}` });
  db.failCounts = ["exact"];
  assert.equal(await S.roomForJobs(), 7); // 20 places, 10 taken, 3 kept back
  await S.saveJobs([job("a", { source }), job("b", { source })]);
  assert.equal(db.jobs.filter((r) => r.source === source).length, 2);
  assert.equal(runStats.full, 0);
  for (let i = 0; i < 6; i++) stored({ source: "other", source_job_id: `m${i}` });
  assert.equal(await S.roomForJobs(), 0); // 18 taken: never past the limit
  db.failCounts = ["exact", "planned"];
  assert.equal(await S.roomForJobs(), 0);
});

test("a full table still updates the jobs it has", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", last_seen: hoursAgo(30) });
  for (let i = 0; i < 19; i++) stored({ source: "other", source_job_id: `o${i}` });
  await S.saveJobs([job("a", { source, title: "Still open" }), job("b", { source })]);
  assert.equal(find(source, "a").title, "Still open");
  assert.equal(find(source, "b"), undefined);
});

test("a board without dates doesn't make its jobs look new on every run", async () => {
  const source = fresh();
  const first = daysAgo(12);
  stored({ source, source_job_id: "a", last_seen: hoursAgo(30), posted_date: first });
  await S.saveJobs([job("a", { source, posted_date: new Date().toISOString() })]);
  assert.equal(find(source, "a").posted_date, first);
});

test("a hidden, too old job without a real date is not brought back", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", is_active: false, posted_date: daysAgo(190), last_seen: hoursAgo(30) });
  stored({ source, source_job_id: "b", is_active: false, posted_date: null, created_at: daysAgo(190), last_seen: hoursAgo(30) });
  await S.saveJobs([
    job("a", { source, posted_date: new Date().toISOString() }),
    job("b", { source, posted_date: null }),
  ]);
  assert.equal(find(source, "a").is_active, false);
  assert.equal(find(source, "b").is_active, false);
});

test("a job that closed and is listed again comes back", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", is_active: false, last_seen: hoursAgo(2) });
  await S.saveJobs([job("a", { source })]);
  assert.equal(find(source, "a").is_active, true);
});

test("confirmStored says which pages needn't be read, and marks them open", async () => {
  const source = fresh();
  stored({ source, source_job_id: "recent", last_seen: hoursAgo(2) });
  stored({ source, source_job_id: "due", last_seen: hoursAgo(23) });
  stored({ source, source_job_id: "old", posted_date: daysAgo(300), last_seen: hoursAgo(50), is_active: false });
  stored({ source, source_job_id: "back", is_active: false, last_seen: hoursAgo(30) });
  const before = find(source, "recent").last_seen;
  const known = await S.confirmStored(source, ["recent", "due", "old", "back", "new"]);
  assert.deepEqual([...known].sort(), ["back", "due", "old", "recent"]);
  assert.equal(find(source, "recent").last_seen, before);
  assert.ok(Date.parse(find(source, "due").last_seen) > Date.now() - 60000);
  assert.equal(find(source, "back").is_active, true);
  assert.equal(find(source, "old").is_active, false);
});

test("jobs stored under an employer's code get the real name", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", company: "capitalone", last_seen: hoursAgo(23) });
  await S.confirmStored(source, ["a"]);
  assert.equal(find(source, "a").company, "Capital One");
  await S.saveJobs([job("b", { source, company: "oracle-tenant-hcgn" })]);
  assert.equal(find(source, "b").company, "Citizens");
});

test("nothing confirmed today is hidden by a 24-hour sweep; what left the board is", async () => {
  const source = fresh();
  stored({ source, source_job_id: "open", last_seen: hoursAgo(13) });
  stored({ source, source_job_id: "closed", last_seen: hoursAgo(26) });
  await S.saveJobs([job("open", { source })]);
  await S.deactivateWhere((q) => q.eq("source", source).lt("last_seen", hoursAgo(24)));
  assert.equal(find(source, "open").is_active, true);
  assert.equal(find(source, "closed").is_active, false);
});

test("jobs still on their board are confirmed before the 10-day cleanup takes them", async () => {
  const source = fresh();
  stored({ source, source_job_id: "listed", last_seen: daysAgo(8) });
  stored({ source, source_job_id: "seen", last_seen: daysAgo(1) });
  stored({ source, source_job_id: "gone", last_seen: daysAgo(1) });
  stored({ source, source_job_id: "failed", company: "Down Co", last_seen: daysAgo(4) });
  const seen = find(source, "seen").last_seen;
  await S.deactivateMissing(source, new Set(["listed", "seen"]), new Set(["Down Co"]));
  assert.ok(Date.parse(find(source, "listed").last_seen) > Date.now() - 60000);
  assert.equal(find(source, "seen").last_seen, seen);
  assert.equal(find(source, "gone").is_active, false);
  assert.equal(find(source, "failed").is_active, true);
});

test("if the stored jobs can't be read in one go, each job is still looked up", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", last_seen: hoursAgo(1) });
  db.failReads = Infinity;
  await S.saveJobs([job("a", { source }), job("b", { source })]);
  assert.equal(runStats.unchanged, 1);
  assert.ok(find(source, "b"));
});

test("a busy database is asked again, so stored jobs are not taken for new ones", async () => {
  const source = fresh();
  stored({ source, source_job_id: "a", last_seen: hoursAgo(1) });
  db.failReads = 3;
  assert.deepEqual([...(await S.confirmStored(source, ["a", "b"]))], ["a"]);
});

test("stored jobs are read through all pages, each once, whatever their ids look like", async () => {
  const source = fresh();
  for (let i = 0; i < 1250; i++) stored({ source, source_job_id: i % 3 ? `r_${i}/x,y "z"` : String(i) });
  stored({ source: "other", source_job_id: "5" });
  assert.equal((await S.storedJobs(source)).size, 1250);
});

test("makeRoom hides the oldest until enough places are free, and no recent job", async () => {
  fresh();
  for (let i = 1; i <= 20; i++) stored({ source_job_id: `d${i}`, posted_date: daysAgo(i * 5) });
  const cutoff = await makeRoom();
  const live = db.jobs.filter((r) => r.is_active);
  assert.equal(live.length, 15);
  assert.ok(live.every((r) => Date.parse(r.posted_date) >= Date.parse(cutoff)));

  fresh();
  for (let i = 1; i <= 20; i++) stored({ source_job_id: `r${i}`, posted_date: daysAgo(i) });
  const { cutoff: kept } = await findCutoff();
  assert.ok(Date.now() - Date.parse(kept) >= 20.9 * 864e5);
});

test("hiding goes through all pages, each job once", async () => {
  const source = fresh();
  for (let i = 0; i < 2300; i++) stored({ source, source_job_id: `m${i}`, last_seen: daysAgo(3) });
  const r = await S.deactivateWhere((q) => q.eq("source", source).lt("last_seen", daysAgo(1)));
  assert.deepEqual(r, { done: 2300, error: null });
  assert.equal(db.jobs.filter((j) => j.is_active).length, 0);
});

test("makeRoom with room to spare only drops what the website no longer shows", async () => {
  fresh();
  stored({ source_job_id: "ok", posted_date: daysAgo(170) });
  stored({ source_job_id: "old", posted_date: daysAgo(181) });
  stored({ source_job_id: "undated-old", posted_date: null, created_at: daysAgo(181) });
  stored({ source_job_id: "undated", posted_date: null, created_at: daysAgo(3) });
  await makeRoom();
  assert.deepEqual(db.jobs.filter((r) => r.is_active).map((r) => r.source_job_id), ["ok", "undated"]);
});

test("character codes are undone in what is stored, and nothing else changes", async () => {
  const source = fresh();
  await S.saveJobs([
    job("a", {
      source,
      title: "R&amp;D Engineer",
      company: "Hims &amp; Hers",
      location: "Montr&eacute;al",
      description: "Build &mdash; and ship&amp;nbsp;it &#8217;til &#x2022; done. AT&T; a &lt;b&gt; tag &unknown; x&y",
    }),
  ]);
  const row = find(source, "a");
  assert.equal(row.title, "R&D Engineer");
  assert.equal(row.company, "Hims & Hers");
  assert.equal(row.location, "Montréal");
  assert.equal(row.description, "Build — and ship it ’til • done. AT&T; a &lt;b&gt; tag &unknown; x&y");
});

test("Workday names the places its list only counts", async () => {
  const { normalizeWorkday } = await import("../collectors/normalize/normalizeWorkday.js");
  const row = (locationsText, location, additionalLocations) =>
    normalizeWorkday(
      { title: "Data Engineer", locationsText, externalPath: "/job/x" },
      { jobPostingInfo: { id: "1", location, additionalLocations, jobDescription: "<p>SQL</p>", country: { descriptor: "United States of America" } } },
      "PTC", "https://x",
    ).then((r) => r.location);
  assert.equal(await row("3 Locations", "Remote, USA", ["Shoreview, MN, USA", "Boston, MA, USA"]),
    "Remote, USA / Shoreview, MN, USA / Boston, MA, USA");
  assert.match(await row("7 Locations", "A", ["B", "C", "D", "E", "F", "G"]), /^A \/ B \/ C \/ D \+ 3 more, United/);
  assert.equal(await row("Austin, TX", "Austin, TX, USA", []), "Austin, TX, United States of America");
  assert.equal(await row("2 Locations", undefined, undefined), "2 Locations, United States of America");
});
