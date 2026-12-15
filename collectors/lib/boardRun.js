// collectors/lib/boardRun.js
//
// Shared run for career sites that list jobs cheaply but need one page read
// per job for the full text (phenom.js, primevendors.js):
//   list -> keep US IT -> skip what is stored -> read new pages slowly ->
//   save -> hide jobs that left the board.
//
// Pages are read one at a time per site, about a second apart, with a cap per
// run. CloudFront blocked a run that read ~900 TEKsystems pages in a few
// minutes (2026-12-15). Jobs past the cap wait for a later run.
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { isUsJob } from "./isUsJob.js";
import { isDomainJob } from "./isDomainJob.js";
import { dedupeJobs, jobFingerprint } from "../../processors/fingerprint.js";
import { saveJobs, deactivateMissing, fetchEnrichedJobIds } from "../../processors/saveJobs.js";

dotenv.config({ path: ".env" });

export const UA = "Mozilla/5.0 (compatible; JobCollectorBot/1.0)";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DETAIL_DELAY_MS = Number(process.env.BOARD_DETAIL_DELAY_MS || 1000);
const DETAIL_BUDGET = Number(process.env.BOARD_DETAIL_BUDGET || 300);
const MAX_REFUSALS_IN_A_ROW = 5;
// The database is on a plan that turns read-only at 500 MB, which would stop
// sign-ups and chats too. At ~6 KB a job (indexes included), 65,000 jobs is
// about 400 MB. Past this many rows these collectors add nothing new; they
// still refresh and hide what is stored. Raise it only with the plan.
const MAX_TOTAL_JOBS = Number(process.env.MAX_TOTAL_JOBS || 65000);
const SAVE_EVERY = 50; // an interrupted run keeps what it has read

// isDomainJob() accepts supply-chain and "front end" titles, which on large
// employers' boards also means store and warehouse floor work.
const MANUAL_WORK =
  /\b(?:cashier|fork ?lift|material handler|order (?:selector|filler|picker)|picker|packer|(?:warehouse|fulfil?lment|inventory|receiving|shipping)[ /-]+(?:associate|worker|selector|operator|handler|clerk|loader|specialist|assistant|helper)|stocker|custodian|janitor|truck driver|delivery driver|machine operator|assembler|nurse|pharmacy tech\w*)\b/i;

let client;
const db = () =>
  (client ||= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY));

/** GET a page's text. Errors carry `refused` on 403/429. */
export async function getText(url, accept = "text/html") {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: accept },
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.refused = res.status === 403 || res.status === 429;
    throw err;
  }
  return res.text();
}

/** Job entries from a sitemap. `parse(url)` returns a job or null. */
export async function listSitemap(url, parse) {
  const xml = await getText(url, "application/xml,text/xml");
  const byId = new Map();
  for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/g)) {
    const link = m[1].replace(/&amp;/g, "&");
    const job = parse(link);
    if (job) byId.set(job.id, { ...job, url: link });
  }
  const complete = xml.includes("</urlset>"); // a cut-off download has no end tag
  return { jobs: [...byId.values()], total: complete ? byId.size : "?", complete };
}

/** Same, for a sitemap index: every sitemap it names, read in turn. */
export async function listSitemapIndex(url, parse, keep = () => true) {
  const index = await getText(url, "application/xml,text/xml");
  const maps = [...index.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/g)]
    .map((m) => m[1].replace(/&amp;/g, "&"))
    .filter(keep);
  const jobs = new Map();
  let complete = maps.length > 0;
  for (const map of maps) {
    const part = await listSitemap(map, parse);
    complete &&= part.complete;
    for (const job of part.jobs) jobs.set(job.id, job);
    await sleep(300);
  }
  return { jobs: [...jobs.values()], total: complete ? jobs.size : "?", complete };
}

/** A link's words: "senior-data-engineer" -> "senior data engineer". */
export function words(slug) {
  let s = slug;
  try { s = decodeURIComponent(slug); } catch { /* keep the raw slug */ }
  return s.replace(/[-_]+/g, " ").trim();
}

/** The JSON-LD JobPosting in a page, or null. */
export function jobPostingLd(html) {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const posting = [JSON.parse(m[1])].flat().find((x) => x?.["@type"] === "JobPosting");
      if (posting) return posting;
    } catch {
      // a malformed block; try the next one
    }
  }
  return null;
}

/** How many more jobs may be added before MAX_TOTAL_JOBS. */
async function roomForJobs() {
  const { count, error } = await db().from("jobs").select("id", { count: "exact", head: true });
  if (error || count === null) {
    console.error(`⚠ couldn't count stored jobs, adding none this run: ${error?.message || "no count"}`);
    return 0;
  }
  return Math.max(0, MAX_TOTAL_JOBS - count);
}

/** Keep stored jobs live without touching their description. */
async function refresh(source, ids, stats) {
  for (let i = 0; i < ids.length; i += 50) await refreshChunk(source, ids.slice(i, i + 50), stats);
}

async function refreshChunk(source, ids, stats) {
  const now = Date.now();
  const { error } = await db()
    .from("jobs")
    .update({
      is_active: true,
      last_seen: new Date(now).toISOString(),
      expires_at: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    })
    .eq("source", source)
    .in("source_job_id", ids);
  if (!error) {
    stats.refreshed += ids.length;
    return;
  }
  if (/statement timeout/i.test(error.message) && ids.length > 5) {
    const mid = Math.ceil(ids.length / 2);
    await refreshChunk(source, ids.slice(0, mid), stats);
    await refreshChunk(source, ids.slice(mid), stats);
    return;
  }
  stats.failed += ids.length;
  console.error(`⚠ refresh of ${ids.length} known jobs failed: ${error.message}`);
}

/** Add teaser-only rows if new; never write a teaser over a stored job. */
async function saveTeasers(source, rows, stats) {
  const { unique } = dedupeJobs(rows);
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const { data, error } = await db()
      .from("jobs")
      .upsert(batch, { onConflict: "source,source_job_id", ignoreDuplicates: true })
      .select("source_job_id");
    if (error) {
      stats.failed += batch.length;
      console.error(`❌ teaser batch of ${batch.length} failed: ${error.message}`);
      continue;
    }
    const added = new Set(data.map((d) => d.source_job_id));
    stats.teasers += added.size;
    await refresh(source, batch.map((r) => r.source_job_id).filter((x) => !added.has(x)), stats);
  }
}

/** Count every live job of a short-listed company as still listed. */
async function protectLive(source, company, ...sets) {
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from("jobs")
      .select("source_job_id")
      .eq("source", source)
      .eq("company", company)
      .eq("is_active", true)
      .order("id")
      .range(from, from + 999);
    if (error) {
      console.error(`⚠ ${company}: live-job lookup failed, hiding nothing: ${error.message}`);
      return false;
    }
    for (const r of data) for (const set of sets) set.add(String(r.source_job_id));
    if (data.length < 1000) return true;
  }
}

/**
 * One entry per distinct role. Reposts share title, company and place; only
 * one is stored, so without this the others would be re-read every run.
 * A copy that is already stored wins. Jobs with no listed place are all kept.
 */
function dropReposts(keep, known, company) {
  const groups = new Map();
  for (const job of keep) {
    const key = job.location
      ? jobFingerprint({ title: job.title, company, location: job.location })
      : job.id;
    const held = groups.get(key);
    if (!held || (!known.has(held.id) && known.has(job.id))) groups.set(key, job);
  }
  return [...groups.values()];
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const k = Math.floor(Math.random() * (i + 1));
    [list[i], list[k]] = [list[k], list[i]];
  }
  return list;
}

/**
 * @param {object} opts
 * @param {string} opts.source  jobs.source value; also the run-log name
 * @param {object[]} opts.sites each:
 *   company    stored company name
 *   list()     -> { jobs: [{ id, title, location? , ... }], total, complete }
 *              `complete: false` = the site counts more jobs than it returned
 *   detail(job)         -> page data, or null when the page has no posting
 *   normalize(job, detail) -> jobs row; called with detail null only when
 *              `teaser` is set
 *   teaser     save jobs whose page wasn't read, from the listing alone
 *   group      sites behind the same front door; never read at the same time
 *   A listed job may carry `place` (a city from its link). When a job turns
 *   out to be abroad, the run skips the other jobs from that place.
 *              A refusal (403/429) stops the whole group for this run.
 * @param {number} [opts.parallel] how many sites to read side by side
 * @param {number} [opts.siteBudget]  new pages per site per run
 * @param {number} [opts.groupBudget] new pages per group per run
 * @param {number} [opts.delayMs]  pause between two pages of one site
 * @param {boolean} [opts.dryRun]  read 3 pages per site, write nothing
 */
export async function runBoards({
  source, sites, parallel = 1, dryRun = false,
  siteBudget = DETAIL_BUDGET, groupBudget = Infinity, delayMs = DETAIL_DELAY_MS,
}) {
  let room = await roomForJobs();
  console.log(`   room for ${room} more jobs (limit ${MAX_TOTAL_JOBS})`);
  const groups = new Map(); // group key -> { left, refused }
  const stats = {
    sites: sites.length, listed: 0, offDomain: 0, nonUs: 0, reposts: 0, known: 0, read: 0,
    readFailed: 0, leftForLater: 0, noRoom: 0, teasers: 0, refreshed: 0, saved: 0, failed: 0,
  };
  const listedIds = new Set(); // still listed and passing the filters
  const listed = new Set(); // everything listed
  const failed = new Set(); // listing failed outright
  // Answered, but short. Kept apart from `failed`: deactivateMissing treats
  // those as broken boards and hides all their jobs after a week.
  const short = new Set();

  async function runSite(site) {
    const log = (msg) => console.log(`   ${site.company}: ${msg}`);
    const key = site.group || site.company;
    if (!groups.has(key)) groups.set(key, { left: groupBudget, refused: false });
    const group = groups.get(key);
    if (group.refused) {
      short.add(site.company); // not asked, so nothing is known to be gone
      log("⏭ skipped: its group refused us earlier in this run");
      return;
    }
    let listing;
    try {
      listing = await site.list();
    } catch (err) {
      console.error(`❌ ${site.company}: listing failed: ${err.message}`);
      if (err.refused && site.group) {
        group.refused = true;
        short.add(site.company);
      } else {
        failed.add(site.company);
      }
      return;
    }
    // A working board of this size never lists nothing; treat it as broken
    // rather than as "every job closed".
    if (!listing.jobs.length) {
      console.error(`❌ ${site.company}: listing came back empty`);
      failed.add(site.company);
      return;
    }
    if (!listing.complete) {
      short.add(site.company);
      log(`⚠ saw ${listing.jobs.length} of ${listing.total}; hiding nothing this run`);
    }
    stats.listed += listing.jobs.length;

    const keep = [];
    for (const job of listing.jobs) {
      listed.add(job.id);
      if (!isDomainJob(job.title) || MANUAL_WORK.test(job.title)) stats.offDomain++;
      else if (job.location && !isUsJob({ location: job.location })) stats.nonUs++;
      else keep.push(job);
    }
    for (const job of keep) listedIds.add(job.id);

    const known = await fetchEnrichedJobIds(source, keep.map((j) => j.id), site.teaser ? 500 : 1);
    const distinct = dropReposts(keep, known, site.company);
    // Random order: sitemaps keep closed jobs whose page never yields a
    // posting, and in a fixed order those would use up the cap every run.
    const fresh = shuffle(distinct.filter((j) => !known.has(j.id)));
    stats.known += known.size;
    stats.reposts += keep.length - distinct.length;
    log(`${listing.jobs.length} listed · ${keep.length} US IT · ${keep.length - distinct.length} reposts · ${known.size} stored · ${fresh.length} new`);
    if (!dryRun) await refresh(source, [...known], stats);

    let rows = [];
    const teasers = [];
    let saved = 0;
    const flush = async () => {
      if (!rows.length) return;
      if (dryRun) {
        for (const { profile, description, ...r } of rows) {
          console.log("   DRY", JSON.stringify({ ...r, description: `${description.length} chars: ${description.slice(0, 120)}` }));
        }
      } else {
        saved += (await saveJobs(rows, stats, { dedupe: false })).saved;
      }
      rows = [];
    };

    let budget = dryRun ? 3 : siteBudget;
    let refusals = 0;
    const abroad = new Set();
    for (const job of fresh) {
      if (room <= 0) {
        stats.noRoom++;
        continue;
      }
      if (job.place && abroad.has(job.place)) {
        stats.nonUs++;
        continue;
      }
      let detail = null;
      if (budget > 0 && group.left > 0 && refusals < MAX_REFUSALS_IN_A_ROW) {
        budget--;
        group.left--;
        try {
          detail = await site.detail(job);
          if (detail) stats.read++;
          else stats.readFailed++;
          refusals = 0;
        } catch (err) {
          stats.readFailed++;
          refusals = err.refused ? refusals + 1 : 0;
          if (refusals === MAX_REFUSALS_IN_A_ROW) group.refused = true;
          if (refusals === MAX_REFUSALS_IN_A_ROW) log(`⏸ pages refused ${refusals} times in a row; stopping for this run`);
        }
        await sleep(delayMs);
      } else {
        stats.leftForLater++;
      }
      if (!detail && !site.teaser) continue;
      try {
        const row = await site.normalize(job, detail);
        if (!isUsJob(row)) {
          stats.nonUs++;
          if (job.place) abroad.add(job.place);
        }
        else {
          room--;
          (detail ? rows : teasers).push(row);
        }
      } catch (err) {
        console.error(`   ❌ ${site.company} ${job.id}: normalize failed: ${err.message}`);
      }
      if (rows.length >= SAVE_EVERY) await flush();
    }
    await flush();
    if (!dryRun && teasers.length) await saveTeasers(source, teasers, stats);
    if (!dryRun) log(`💾 ${saved} saved with full text${teasers.length ? `, ${teasers.length} from the listing only` : ""}`);
  }

  console.log(`\n🚀 ${source} collector started${dryRun ? " (dry run)" : ""}\n`);
  // Sites in one group queue behind each other; the rest run side by side.
  const queues = new Map();
  for (const site of sites) {
    const key = site.group || site.company;
    queues.set(key, [...(queues.get(key) || []), site]);
  }
  const waiting = [...queues.values()];
  await Promise.all(
    Array.from({ length: Math.min(parallel, waiting.length) }, async () => {
      while (waiting.length) for (const site of waiting.shift()) await runSite(site);
    }),
  );

  if (!dryRun) {
    let safe = true;
    for (const company of short) safe = (await protectLive(source, company, listedIds, listed)) && safe;
    if (safe) await deactivateMissing(source, listedIds, failed, { listed });
  }
  console.log(`\n✅ ${source} collector finished`);
  console.table(stats);
  if (failed.size + short.size === sites.length && !listed.size) throw new Error(`every ${source} site failed to list`);
  // No `saved` here: runLog then counts every job this run touched, which
  // includes the refreshed ones.
  return { failed: stats.failed };
}
