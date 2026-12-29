// processors/saveJobs.js
//
// Shared persistence for every collector. This logic used to be copy-pasted
// into all six, and it drifted: five kept a 500-row chunk that trips
// Postgres' statement_timeout, one swallowed the error message entirely
// (`console.error()` with no argument), and all of them logged a success
// count even when the upsert had just failed.

import { getSupabase } from "../collectors/runtime.js";
import { dedupeJobs, jobFingerprint } from "./fingerprint.js";
import { isTooOld, postedCutoff } from "./freshness.js";
import { runStats } from "./runStats.js";
import { companyName } from "./companyNames.js";
import { plainText } from "./plainText.js";
import { readStored } from "./readStored.js";

/**
 * Of the given source_job_ids, which does this source ALREADY have stored
 * with a usable full description?
 *
 * Used to spend a scarce per-run detail-fetch budget only on jobs we don't
 * already have enriched. Re-clicking a job whose full description is already
 * in the table costs a request against a rate limit that has been observed
 * issuing challenge pages — and buys nothing.
 *
 * @param {string} source
 * @param {string[]} ids
 * @param {number} minDescriptionLength - below this a stored description is
 *   treated as a search-snippet, i.e. still worth enriching
 * @returns {Promise<Set<string>>}
 */
export async function fetchEnrichedJobIds(source, ids, minDescriptionLength = 1000) {
  const known = new Set();
  if (!ids.length) return known;

  const sb = getSupabase();
  // The length test runs in the database (LIKE with one "_" per character):
  // downloading every description just to measure it cost ~2 KB per known job
  // per run, against a 5 GB monthly traffic allowance.
  const longEnough = `${"_".repeat(minDescriptionLength)}%`;
  const CHUNK_IDS = 100; // keep the `in` list well inside URL length limits
  for (let i = 0; i < ids.length; i += CHUNK_IDS) {
    const slice = ids.slice(i, i + CHUNK_IDS);
    const { data, error } = await sb
      .from("jobs")
      .select("source_job_id")
      .eq("source", source)
      .in("source_job_id", slice)
      .like("description", longEnough);
    if (error) {
      console.error(`⚠ existing-job lookup failed: ${error.message}`);
      return known; // degrade to "know nothing" — worst case we re-enrich
    }
    for (const row of data || []) known.add(row.source_job_id);
  }
  return known;
}

/**
 * Drop candidate rows that are the same posting as something ALREADY in the
 * table under a DIFFERENT source_job_id (an employer re-post).
 *
 * saveJobs()'s own dedupe only compares rows WITHIN one batch, and the DB's
 * unique constraint is on (source, source_job_id) — so a re-post collected on
 * a later run slips past both. A live audit found 10 such groups (20 rows) in
 * the Indeed data.
 *
 * Only rows from the same companies are loaded for comparison, so this stays
 * cheap as the table grows rather than pulling every row of the source.
 *
 * @param {string} source
 * @param {object[]} rows - candidate rows (already normalized)
 * @returns {Promise<{rows: object[], removed: number}>}
 */
export async function dropAlreadyStored(source, rows) {
  if (!rows.length) return { rows, removed: 0 };

  const companies = [...new Set(rows.map((r) => r.company).filter(Boolean))];
  if (!companies.length) return { rows, removed: 0 };

  const sb = getSupabase();
  const existing = [];
  const CHUNK_CO = 100;
  for (let i = 0; i < companies.length; i += CHUNK_CO) {
    const slice = companies.slice(i, i + CHUNK_CO);
    const { data, error } = await sb
      .from("jobs")
      .select("source_job_id, title, company, location")
      .eq("source", source)
      .in("company", slice);
    if (error) {
      console.error(`⚠ cross-run dedupe lookup failed: ${error.message}`);
      return { rows, removed: 0 }; // don't drop anything on a failed lookup
    }
    existing.push(...(data || []));
  }

  const storedPrints = new Map(); // fingerprint -> source_job_id already stored
  for (const row of existing) storedPrints.set(jobFingerprint(row), row.source_job_id);

  const kept = rows.filter((row) => {
    const stored = storedPrints.get(jobFingerprint(row));
    // Same id = a normal update of the same posting, keep it (it refreshes
    // last_seen/salary/description). Different id = a duplicate re-post.
    return stored === undefined || stored === row.source_job_id;
  });

  return { rows: kept, removed: rows.length - kept.length };
}

/**
 * Retire postings whose stored expires_at has passed.
 *
 * Deactivates (is_active = false) rather than DELETEs: the matcher only reads
 * is_active = true, saved_jobs/applications have FKs onto jobs.id that would
 * cascade or null out, and the retention migration (0008) owns hard deletion
 * on a schedule. Keeping this non-destructive means a collector run can never
 * silently destroy user-referenced data.
 *
 * @param {string} source
 * @returns {Promise<number>} rows retired
 */
export async function retireExpired(source) {
  if (!source) throw new Error("retireExpired requires a source");

  const now = new Date().toISOString();
  const { done, error } = await deactivateWhere((q) =>
    q.eq("source", source).lt("expires_at", now),
  );
  if (error) console.error(`⚠ Expiry pass failed after ${done} rows: ${error}`);
  console.log(`⌛ Retired ${done} expired ${source} jobs`);
  return done;
}

// Setting is_active on a row rewrites its entries in every index, including
// the trigram index on the long description column, so one UPDATE over a few
// hundred rows trips statement_timeout: 214 Kforce rows took over 8s and was
// cancelled, and about 16,000 closed jobs stayed live that way (2026-11-04).
// So matching ids are fetched in pages and updated a small batch at a time,
// halving a batch that still times out.
const DEACTIVATE_CHUNK = Number(process.env.DEACTIVATE_CHUNK || 50);
const DEACTIVATE_PAGE = 1000;

async function updateIdsWithSplit(sb, ids, change = () => ({ is_active: false })) {
  const { error } = await sb.from("jobs").update(change()).in("id", ids);
  if (!error) return { done: ids.length, error: null };
  if (isStatementTimeout(error) && ids.length > 1) {
    const mid = Math.ceil(ids.length / 2);
    const a = await updateIdsWithSplit(sb, ids.slice(0, mid), change);
    if (a.error) return a;
    const b = await updateIdsWithSplit(sb, ids.slice(mid), change);
    return { done: a.done + b.done, error: b.error };
  }
  return { done: 0, error: error.message };
}

async function updateIds(ids, change) {
  const sb = getSupabase();
  let done = 0;
  for (let i = 0; i < ids.length; i += DEACTIVATE_CHUNK) {
    const r = await updateIdsWithSplit(sb, ids.slice(i, i + DEACTIVATE_CHUNK), change);
    done += r.done;
    if (r.error) return { done, error: r.error };
  }
  return { done, error: null };
}

// Confirming a job doesn't rewrite it, so rows stored under an employer's
// code before companyNames.js knew it get their name here.
async function fixNames(rows) {
  const byName = new Map();
  for (const h of rows) {
    const name = companyName(h.company);
    if (name !== h.company) byName.set(name, [...(byName.get(name) || []), h]);
  }
  for (const [company, held] of byName) {
    const { done, error } = await updateIds(held.map((h) => h.id), () => ({ company }));
    if (error) return console.error(`⚠ naming ${company} failed: ${error}`);
    for (const h of held.slice(0, done)) h.company = company;
  }
}

// =============================================
// WHAT IS ALREADY STORED
// =============================================

// Rewriting a row, even just its last_seen, rewrites its entries in all 14
// indexes, and the full-text one holds every word of the description. Every
// run used to rewrite every open job (~28,000 rows, four times a day), which
// tripled that index in five days (47 -> 154 MB, 2026-12-17 to 22) and pushed
// the database to 494 of its 500 MB. So a stored job is written again only
// once it hasn't been confirmed for REFRESH_HOURS. With a run every 6 hours
// or so that keeps last_seen within a day, which most collectors need (they
// hide jobs not seen for 24 hours) and the admin's "Jobs, 24h" counts.
const REFRESH_HOURS = Math.min(20, Number(process.env.REFRESH_HOURS || 14));
const HOUR = 60 * 60 * 1000;

const nowSeen = () => {
  const now = Date.now();
  return {
    is_active: true,
    last_seen: new Date(now).toISOString(),
    expires_at: new Date(now + 30 * 24 * HOUR).toISOString(),
  };
};

const storedBySource = new Map(); // source -> Promise<Map|null>

/**
 * Every stored job of a source, read once per run:
 * source_job_id -> { id, company, active, seen, posted, created }.
 * null when the lookup failed; callers then treat jobs as not known.
 */
export function storedJobs(source) {
  if (!storedBySource.has(source)) storedBySource.set(source, loadStored(source));
  return storedBySource.get(source);
}

async function loadStored(source) {
  let rows;
  try {
    rows = await readStored(source, "id, source_job_id, company, is_active, last_seen, posted_date, created_at");
  } catch (err) {
    console.error(`⚠ stored-job lookup failed for ${source}: ${err.message}`);
    return null;
  }
  const map = new Map();
  for (const r of rows) {
    map.set(String(r.source_job_id), {
      id: r.id,
      company: r.company,
      active: r.is_active,
      seen: Date.parse(r.last_seen) || 0,
      posted: r.posted_date,
      created: r.created_at,
    });
  }
  return map;
}

const confirmedLately = (held) => held.active && Date.now() - held.seen < REFRESH_HOURS * HOUR;
// An undated job counts from the day it was added.
const heldTooOld = (held) => isTooOld(held.posted || held.created);

/**
 * For collectors that must open a page per job: which of these listed jobs
 * are stored already, so their page needn't be read again? Marks them as
 * still open (a hidden one that is listed again comes back). Jobs that are
 * too old are included, untouched: reading their page would only have it
 * thrown away again.
 *
 * @param {string} source
 * @param {Iterable<string>} ids - source_job_id of listed jobs
 * @returns {Promise<Set<string>>}
 */
export async function confirmStored(source, ids) {
  const known = new Set();
  const stored = await storedJobs(source);
  if (!stored) return known;
  const due = [];
  for (const id of ids) {
    const held = stored.get(String(id));
    if (!held) continue;
    known.add(String(id));
    if (heldTooOld(held)) runStats.tooOld++;
    else if (confirmedLately(held)) runStats.unchanged++;
    else due.push(held);
  }
  const { done, error } = await updateIds(due.map((h) => h.id), nowSeen);
  if (error) {
    failedSavesThisRun += due.length - done;
    console.error(`⚠ confirming stored ${source} jobs failed after ${done}: ${error}`);
  }
  for (const h of due.slice(0, done)) Object.assign(h, { active: true, seen: Date.now() });
  await fixNames(due.slice(0, done));
  return known;
}

// A board counts as gone once it has failed in this many runs spread over at
// least this many days. One bad day (Ashby's Dapster 404'd on 2026-12-11 and
// answered the next day) never qualifies; a company that left the ATS (Cribl
// on Greenhouse) does after a week.
const BOARD_GONE_DAYS = Number(process.env.BOARD_GONE_DAYS || 7);
const BOARD_GONE_RUNS = Number(process.env.BOARD_GONE_RUNS || 3);

/**
 * Record this run's failed boards in collector_board_failures (migration
 * 0045), clear boards that answered, and return the failed boards that now
 * count as gone. Any database problem (e.g. the table isn't there yet) just
 * returns an empty set, which keeps the old behaviour.
 */
async function trackBoardFailures(sb, source, failedNow) {
  const gone = new Set();
  try {
    const { data: rows, error } = await sb
      .from("collector_board_failures")
      .select("company, first_failed_at, fails")
      .eq("source", source);
    if (error) throw error;
    const known = new Map(rows.map((r) => [r.company, r]));
    const now = new Date();
    const cutoff = now.getTime() - BOARD_GONE_DAYS * 864e5;

    const upserts = [...failedNow].map((company) => {
      const prev = known.get(company);
      const row = {
        source,
        company,
        first_failed_at: prev?.first_failed_at || now.toISOString(),
        last_failed_at: now.toISOString(),
        fails: (prev?.fails || 0) + 1,
      };
      if (new Date(row.first_failed_at).getTime() <= cutoff && row.fails >= BOARD_GONE_RUNS) gone.add(company);
      return row;
    });
    for (let i = 0; i < upserts.length; i += 200) {
      const { error: upErr } = await sb.from("collector_board_failures").upsert(upserts.slice(i, i + 200));
      if (upErr) throw upErr;
    }

    // Boards that answered this run are healthy again.
    const recovered = rows.map((r) => r.company).filter((c) => !failedNow.has(c));
    for (let i = 0; i < recovered.length; i += 100) {
      const { error: delErr } = await sb
        .from("collector_board_failures")
        .delete()
        .eq("source", source)
        .in("company", recovered.slice(i, i + 100));
      if (delErr) throw delErr;
    }
  } catch (err) {
    console.error(`⚠ Board failure tracking unavailable for ${source}: ${err.message}`);
    return new Set();
  }
  return gone;
}

/**
 * Hide this source's live jobs that are no longer listed on their board.
 *
 * For collectors that save only recently UPDATED postings (Greenhouse and
 * other ATS boards with a time window). Their older postings are still open
 * but never get a fresh last_seen, so deactivateStale() would hide them.
 * Instead this compares against the full listing fetched this run.
 *
 * @param {string} source
 * @param {Set<string>} listedIds - source_job_id of every posting that should
 *   stay live: listed this run (from every board that answered) and passing
 *   the collector's filters
 * @param {Set<string>} [skipCompanies] - stored company names of boards whose
 *   fetch FAILED this run; their jobs are left alone
 * @param {{listed?: Set<string>}} [opts] - `listed`: every posting listed this
 *   run before filtering, so the mass-disappearance guard counts only jobs
 *   that really left their board
 * @returns {Promise<number>} rows hidden
 */
export async function deactivateMissing(source, listedIds, skipCompanies = new Set(), { listed } = {}) {
  if (!source) throw new Error("deactivateMissing requires a source");
  if (!(listed || listedIds)?.size) {
    console.log(`⏭ Skipping deactivation for ${source}: nothing was listed this run`);
    return 0;
  }
  // No failed-save guard here (unlike deactivateWhere): this compares with
  // the listing, not last_seen, so a job that failed to save but is still
  // listed is never hidden.

  const sb = getSupabase();

  // Boards that failed this run keep their jobs, unless they have been
  // failing long enough to count as gone (see trackBoardFailures).
  const gone = await trackBoardFailures(sb, source, skipCompanies);
  if (gone.size) {
    console.log(`🪦 ${gone.size} ${source} board(s) failing for ${BOARD_GONE_DAYS}+ days, hiding their jobs: ${[...gone].join(", ")}`);
    skipCompanies = new Set([...skipCompanies].filter((c) => !gone.has(c)));
  }
  let live;
  try {
    live = await readStored(source, "id, source_job_id, company, last_seen, posted_date", (q) => q.eq("is_active", true));
  } catch (err) {
    console.error(`⚠ Deactivation lookup failed: ${err.message}`);
    return 0;
  }

  await confirmListed(source, live.filter((r) => listedIds.has(String(r.source_job_id))));

  const missing = live.filter(
    (r) => !listedIds.has(String(r.source_job_id)) && !skipCompanies.has(r.company),
  );
  // A sudden mass disappearance is far more likely a fetch problem than real
  // closures; leave it for a human to look at. When the caller passes
  // `listed` (every posting the source listed, before its own filters), only
  // jobs missing from that count here: jobs still listed but now filtered
  // out (not IT, not in the US) are hidden however many there are.
  const unlisted = listed
    ? missing.filter((r) => !listed.has(String(r.source_job_id)))
    : missing;
  if (live.length >= 200 && unlisted.length > live.length * 0.5) {
    console.error(
      `⚠ Not deactivating: ${unlisted.length} of ${live.length} live ${source} jobs look unlisted, which suggests a fetch problem`,
    );
    return 0;
  }

  const { done, error: hideError } = await updateIds(missing.map((r) => r.id));
  if (hideError) console.error(`⚠ Deactivation failed after ${done} rows: ${hideError}`);
  console.log(`🗑 Deactivated ${done} ${source} jobs no longer listed (of ${live.length} live)`);
  return done;
}

// The nightly cleanup deletes any job not seen for 10 days. Collectors that
// only save new and edited postings (Greenhouse, Remote Landers) never touch
// the rest, so jobs that were still open were deleted, fetched again as new
// and took the places of really new ones (1,365 of them on 2026-12-22).
const CONFIRM_AFTER_DAYS = Number(process.env.CONFIRM_AFTER_DAYS || 3);
const MAX_CONFIRMS = Number(process.env.MAX_CONFIRMS || 4000);

async function confirmListed(source, rows) {
  const before = Date.now() - CONFIRM_AFTER_DAYS * 24 * HOUR;
  const due = rows
    .filter((r) => (Date.parse(r.last_seen) || 0) < before && !isTooOld(r.posted_date))
    .sort((a, b) => (Date.parse(a.last_seen) || 0) - (Date.parse(b.last_seen) || 0))
    .slice(0, MAX_CONFIRMS);
  if (!due.length) return;
  const { done, error } = await updateIds(due.map((r) => r.id), nowSeen);
  if (error) console.error(`⚠ confirming listed ${source} jobs failed after ${done}: ${error}`);
  console.log(`👀 Confirmed ${done} ${source} jobs still listed`);
}

/**
 * Set is_active = false on every active job matching `filter`, in small
 * batches. `filter` adds the conditions to a query builder, e.g.
 * (q) => q.eq("source", "kforce").lt("last_seen", cutoff).
 *
 * @param {(q: any) => any} filter
 * @returns {Promise<{done: number, error: string|null}>}
 */
export async function deactivateWhere(filter) {
  if (failedSavesThisRun > 0) {
    return {
      done: 0,
      error: `skipped: ${failedSavesThisRun} jobs failed to save this run, so their last_seen is out of date`,
    };
  }
  const sb = getSupabase();
  let done = 0;
  const handled = new Set();
  for (;;) {
    const { data, error } = await filter(
      sb.from("jobs").select("id").eq("is_active", true),
    ).limit(DEACTIVATE_PAGE);
    if (error) return { done, error: error.message };
    if (!data?.length) return { done, error: null };
    // Jobs already hidden coming back means the updates aren't landing.
    if (data.some((d) => handled.has(d.id))) return { done, error: "hidden jobs came back unchanged" };
    for (const d of data) handled.add(d.id);

    const r = await updateIds(data.map((d) => d.id));
    done += r.done;
    if (r.error) return { done, error: r.error };
    if (data.length < DEACTIVATE_PAGE) return { done, error: null };
  }
}

// The database is on Supabase's free plan, which turns read-only at 500 MB;
// that would stop sign-ups, chats and applications, not just jobs. A job takes
// ~6 KB with its indexes when freshly rebuilt (373 MB at 65,000 jobs,
// 2026-12-17), but jobs coming and going bloat the search index: the same
// 65,000 had reached 478 MB a day earlier. 55,000 leaves room for that. Raise
// this only together with the plan.
export const MAX_TOTAL_JOBS = Number(process.env.MAX_TOTAL_JOBS || 55000);
// Several collectors run side by side and fill the same places, so a count
// is only good for this long.
const RECOUNT_MS = Number(process.env.ROOM_RECOUNT_MS || 60_000);
let room = 0; // jobs that may still be added
let countedAt = -Infinity;

// Places kept free when only the database's estimate is known. It was 22 off
// at 54,204 jobs, and can lag a little while a run is adding.
const ESTIMATE_MARGIN = Number(process.env.ESTIMATE_MARGIN || 500);

/**
 * How many more jobs may be added to the table right now.
 *
 * Counting exactly reads the whole table: 5 seconds on a quiet database, and
 * cancelled after 8 while other collectors are saving. That used to be taken
 * for "no room": on 2026-12-29 30 of 67 counts were cancelled, and Eightfold
 * and Radancy added nothing while hundreds of places were free. The database's
 * own estimate reads nothing, so it answers however busy things are.
 */
export async function roomForJobs() {
  const ask = (count) => getSupabase().from("jobs").select("id", { count, head: true });
  const exact = await ask("exact");
  if (!exact.error && exact.count !== null) return Math.max(0, MAX_TOTAL_JOBS - exact.count);
  const estimate = await ask("planned");
  if (!estimate.error && estimate.count !== null) {
    return Math.max(0, MAX_TOTAL_JOBS - ESTIMATE_MARGIN - estimate.count);
  }
  console.error(`⚠ couldn't count stored jobs, adding none for now: ${estimate.error?.message || "no count"}`);
  return 0;
}

async function placesLeft(needed) {
  if (room < needed || Date.now() - countedAt >= RECOUNT_MS) {
    room = await roomForJobs();
    countedAt = Date.now();
  }
  return room;
}

/**
 * Of the new jobs a collector is about to open pages for, the ones there are
 * places for. The rest are counted as turned away; a later run gets them.
 */
export async function withinRoom(list) {
  if (!list.length) return list;
  const fits = list.slice(0, await placesLeft(list.length));
  runStats.full += list.length - fits.length;
  return fits;
}

/**
 * Every save of job rows goes through here. Of the given rows, returns the
 * ones to write:
 *   - posted too long ago (freshness.js): never
 *   - stored, and confirmed within REFRESH_HOURS: not needed, unless the
 *     caller knows they were edited (`changed`)
 *   - stored otherwise: always (an update costs no space)
 *   - new: while there is room, most recently posted first
 * What was left out is counted in runStats.
 */
export async function keepWithinLimit(rows, opts) {
  return (await sortOut(rows, opts)).write;
}

async function sortOut(rows, { changed = false } = {}) {
  const recent = rows.filter((r) => !isTooOld(r.posted_date));
  runStats.tooOld += rows.length - recent.length;

  const write = [];
  let unchanged = 0;
  const fresh = [];
  for (const given of recent) {
    const row = {
      ...given,
      title: plainText(given.title),
      company: companyName(plainText(given.company)),
      location: plainText(given.location),
      description: plainText(given.description),
    };
    const held = await heldRow(row);
    if (!held) {
      fresh.push(row);
      continue;
    }
    const next = keepFirstDate(row, held);
    if (isTooOld(next.posted_date || held.created)) runStats.tooOld++;
    else if (!changed && confirmedLately(held)) unchanged++;
    else {
      held.active = true;
      held.seen = Date.now();
      write.push(next);
    }
  }

  if (fresh.length) {
    await placesLeft(fresh.length);
    const posted = (r) => Date.parse(r.posted_date) || 0;
    fresh.sort((a, b) => posted(b) - posted(a));
    const fits = fresh.slice(0, room);
    room -= fits.length;
    write.push(...fits);
    const left = fresh.length - fits.length;
    if (left) {
      runStats.full += left;
      console.log(`   📦 job table is full (${MAX_TOTAL_JOBS}): ${left} new job(s) not added`);
    }
  }
  runStats.unchanged += unchanged;
  return { write, unchanged };
}

// The stored copy of a row, if any. When the source's jobs couldn't be read in
// one go, this row's id alone is looked up; if that fails too the row counts
// as new, so it is only written while there is room.
async function heldRow(row) {
  const stored = await storedJobs(row.source);
  if (stored) return stored.get(String(row.source_job_id));
  const { data, error } = await getSupabase()
    .from("jobs")
    .select("id, is_active, last_seen, posted_date, created_at")
    .eq("source", row.source)
    .eq("source_job_id", row.source_job_id)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: data.id,
    active: data.is_active,
    seen: Date.parse(data.last_seen) || 0,
    posted: data.posted_date,
    created: data.created_at,
  };
}

// Several boards give no date, and their normalizers fill in "now". That is
// fair for a new job, but on every later save it made the job look posted
// today, forever. Keep the date it was first stored with.
function keepFirstDate(row, held) {
  const posted = Date.parse(row.posted_date);
  if (!held.posted || Number.isNaN(posted) || Date.now() - posted > HOUR) return row;
  return Date.parse(held.posted) < posted ? { ...row, posted_date: held.posted } : row;
}

// 500-row upserts of full job descriptions intermittently trip
// statement_timeout. Smaller chunks lose less when one does fail.
const CHUNK = Number(process.env.UPSERT_CHUNK || 100);

// A batch that trips statement_timeout used to be an all-or-nothing loss —
// a live scheduled run of the Indeed collector (which now attaches full
// descriptions up to ~10KB per row, versus a KB or so before) lost 100% of
// 82 jobs to a single timed-out chunk, because 82 fit under the 100-row
// CHUNK and so was never split further. On a timeout specifically (not any
// other error — a bad-data error would just fail again identically), halve
// the batch and retry each half, down to this floor, before giving up on
// whatever's left.
const MIN_SPLIT_SIZE = Number(process.env.UPSERT_MIN_SPLIT || 10);

function isStatementTimeout(error) {
  return /statement timeout/i.test(error?.message || "");
}

async function upsertWithSplit(sb, batch, stats, result) {
  const { error } = await sb
    .from("jobs")
    .upsert(batch, { onConflict: "source,source_job_id" });

  if (!error) {
    result.saved += batch.length;
    stats.saved = (stats.saved || 0) + batch.length;
    return;
  }

  if (isStatementTimeout(error) && batch.length > MIN_SPLIT_SIZE) {
    const mid = Math.ceil(batch.length / 2);
    console.log(
      `   ⏳ batch of ${batch.length} timed out — splitting into ${mid}/${batch.length - mid} and retrying`,
    );
    await upsertWithSplit(sb, batch.slice(0, mid), stats, result);
    await upsertWithSplit(sb, batch.slice(mid), stats, result);
    return;
  }

  result.failed += batch.length;
  stats.failed = (stats.failed || 0) + batch.length;
  failedSavesThisRun += batch.length;
  console.error(`❌ batch of ${batch.length} failed: ${error.message}`);
}

// Each collector runs as its own process, so this counts failed saves for
// the current run. deactivateWhere() refuses to run when it is non-zero: jobs
// in a failed batch kept their old last_seen, so a deactivation pass would
// hide postings that are still open (it hid 519 open Muse jobs that way on
// 2026-11-04; the next good save restored them).
let failedSavesThisRun = 0;

/**
 * De-duplicate then batch-upsert a set of normalized job rows.
 *
 * @param {object[]} rows
 * @param {object} [stats] - mutated in place: saved / failed / deduped
 * @param {{dedupe?: boolean, changed?: boolean}} [opts] - `changed`: these
 *   jobs were edited on their board, so write them even if just confirmed
 * @returns {Promise<{saved:number, failed:number, deduped:number, attempted:number}>}
 */
export async function saveJobs(rows = [], stats = {}, opts = {}) {
  const result = { saved: 0, failed: 0, deduped: 0, attempted: 0 };
  if (!rows.length) return result;

  let toSave = rows;
  if (opts.dedupe !== false) {
    const { unique, removed } = dedupeJobs(rows);
    toSave = unique;
    result.deduped = removed;
    stats.deduped = (stats.deduped || 0) + removed;
  }
  result.attempted = toSave.length;

  // One pass over all of them, so that when places are short the newest jobs
  // of the whole set get them, not those that happen to be listed first.
  const { write: batch, unchanged } = await sortOut(toSave, { changed: opts.changed });
  result.saved += unchanged; // still stored and still open
  stats.saved = (stats.saved || 0) + unchanged;

  const sb = getSupabase();
  for (let i = 0; i < batch.length; i += CHUNK) {
    await upsertWithSplit(sb, batch.slice(i, i + CHUNK), stats, result);
  }

  return result;
}

/**
 * Retire postings from ONE source that this run did not see.
 *
 * The source filter is not optional. Greenhouse and Ashby previously ran this
 * with no `.eq("source", ...)`, so a single `npm run greenhouse` deactivated
 * every job in the table that any other collector had not refreshed inside
 * the window — including sources owned by other collectors entirely.
 *
 * @param {string} source - required; the collector's own source key
 * @param {number} hours - liveness window
 */
export async function deactivateStale(source, hours) {
  if (!source) throw new Error("deactivateStale requires a source");

  const staleCutoff = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const { done, error } = await deactivateWhere((q) =>
    q.eq("source", source).lt("last_seen", staleCutoff),
  );
  if (error) console.error(`⚠ Deactivation pass failed after ${done} rows: ${error}`);
  console.log(`🗑 Deactivated ${done} stale ${source} jobs`);
  return done;
}

export default saveJobs;
