// scripts/makeRoom.js
//
// Runs before the collectors. The job table has a fixed size (MAX_TOTAL_JOBS),
// so new jobs need free places. Once it was full, new jobs were simply turned
// away: from 2026-12-20 on, whichever collector ran first took the few places
// the nightly cleanup had freed and the other forty added nothing.
//
// This hides the longest-posted jobs so that FREE_PLACES are available, and
// returns the date it stopped at. Collectors get that date as
// JOB_POSTED_CUTOFF and don't bring older postings back. Hidden jobs are
// deleted by the database's own nightly cleanup, which keeps any job a
// customer saved or applied to.
//
//    node scripts/makeRoom.js            hide, and print the cutoff
//    node scripts/makeRoom.js --preview  only say what it would do
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getSupabase } from "../collectors/runtime.js";
import { deactivateWhere, MAX_TOTAL_JOBS } from "../processors/saveJobs.js";
import { postedCutoff } from "../processors/freshness.js";

const FREE_PLACES = Number(process.env.FREE_PLACES || 6000);
// However full it is, jobs posted this recently are never pushed out.
const KEEP_DAYS = Number(process.env.KEEP_DAYS || 21);
const DAY = 24 * 60 * 60 * 1000;

async function countLive(filter = (q) => q) {
  const { count, error } = await filter(
    getSupabase().from("jobs").select("id", { count: "exact", head: true }).eq("is_active", true),
  );
  if (error || count === null) throw new Error(`count failed: ${error?.message || "no count"}`);
  return count;
}

const olderThan = (iso) => (q) => q.lt("posted_date", iso);
const undatedOlderThan = (iso) => (q) => q.is("posted_date", null).lt("created_at", iso);

/**
 * The posting date to stop at: jobs dated before it don't fit. Found by
 * halving the range, one count at a time, because sorting 55,000 rows by a
 * date without an index is slow enough to be cancelled.
 */
export async function findCutoff({ now = Date.now(), count = countLive, limit = MAX_TOTAL_JOBS - FREE_PLACES } = {}) {
  const oldest = postedCutoff(now); // no older than the website shows
  const newest = now - KEEP_DAYS * DAY;
  const live = await count();
  const iso = (ms) => new Date(ms).toISOString();
  const older = async (ms) => (await count(olderThan(iso(ms)))) + (await count(undatedOlderThan(iso(ms))));

  const excess = live - limit;
  if ((await older(oldest)) >= excess) return { live, cutoff: iso(oldest) };
  let [low, high] = [oldest, newest];
  if ((await older(high)) <= excess) return { live, cutoff: iso(high) };
  while (high - low > DAY) {
    const mid = (low + high) / 2;
    if ((await older(mid)) >= excess) high = mid;
    else low = mid;
  }
  return { live, cutoff: iso(high) };
}

export async function makeRoom({ preview = false } = {}) {
  const { live, cutoff } = await findCutoff();
  const days = Math.round((Date.now() - Date.parse(cutoff)) / DAY);
  let hidden = 0;
  for (const filter of [olderThan(cutoff), undatedOlderThan(cutoff)]) {
    if (preview) {
      hidden += await countLive(filter);
      continue;
    }
    const { done, error } = await deactivateWhere(filter);
    hidden += done;
    if (error) console.error(`⚠ making room stopped after ${hidden}: ${error}`);
  }
  console.log(
    `🧹 ${live} live jobs; ${preview ? "would hide" : "hid"} ${hidden} posted more than ${days} days ago (before ${cutoff.slice(0, 10)})`,
  );
  return cutoff;
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  makeRoom({ preview: process.argv.includes("--preview") }).catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  });
}
