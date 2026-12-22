import axios from "axios";
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { normalizeWorkday } from "./normalize/normalizeWorkday.js";
import companies from "./config/workdayCompanies.js";
import { isUsJob, usFromLocation } from "./lib/isUsJob.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import { saveJobs as saveJobRows, deactivateWhere, confirmStored, withinRoom } from "../processors/saveJobs.js";
import { companyName } from "../processors/companyNames.js";
import { skipList } from "../processors/skipList.js";
import { isTooOld } from "../processors/freshness.js";
import { runStats } from "../processors/runStats.js";

dotenv.config({ path: ".env" });

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

// =============================================
// CONFIG
// =============================================
// Workday has no public multi-tenant discovery API like Greenhouse — every
// company is its own walled-off instance (own host shard + arbitrary siteId).
// This collector loops the same per-tenant cxs API logic over a hand-verified
// list in config/workdayCompanies.js rather than crawling for tenants.

const SCRAPE_LAST_HOURS = Number(process.env.SCRAPE_LAST_HOURS || 24);
const PAGE_SIZE = 20;
const DETAIL_CONCURRENCY = Number(process.env.DETAIL_CONCURRENCY || 8);
// How many facets deep to keep splitting a query that hits the tenant's
// offset cap. Each extra level only costs requests on the branches that are
// still clamped after the previous split — most tenants never recurse this
// deep at all. Verified against Target (2026-08-12): splitting by state alone
// (depth 1) got to 12,040/~12,063 possible postings, with one state+category
// intersection still clamped at depth 2 — depth 3 is the margin for that kind
// of rare double-clamp rather than the common case.
const MAX_PARTITION_DEPTH = Number(process.env.MAX_PARTITION_DEPTH || 3);

// Optional comma-separated allowlist, for scraping a newly-added tenant
// without re-running the whole list (a full pass is dominated by the largest
// tenants — CVS alone is ~19k detail requests). Unset means "all".
//
// This also narrows the stale-deactivation pass at the end of the run: with a
// filter active, only the selected companies are considered, so a partial run
// can't mark every other tenant's jobs inactive just because they weren't
// touched.
const ONLY_COMPANIES = (process.env.ONLY_COMPANIES || "")
  .split(",")
  .map((c) => c.trim().toLowerCase())
  .filter(Boolean);

// WORKDAY_PART=1/2 runs every other tenant (2/2 the rest), so the list can be
// split across GitHub Actions steps that each fit their own time limit. It
// narrows the deactivation pass exactly like ONLY_COMPANIES does.
const PART = /^(\d+)\/(\d+)$/.exec(process.env.WORKDAY_PART || "");
const partFilter = PART
  ? (_, i) => i % Number(PART[2]) === Number(PART[1]) - 1
  : () => true;

const filtered = ONLY_COMPANIES.length > 0 || Boolean(PART);
const selectedCompanies = (ONLY_COMPANIES.length
  ? companies.filter((c) => ONLY_COMPANIES.includes(c.company.toLowerCase()))
  : companies
).filter(partFilter);

// Optional cap on how many listings to collect per company, for trying a
// large or newly-added tenant (CVS's ~19k reqs) on a small slice before
// committing to a full pass. 0/unset means "no cap". This only shortens
// pagination — it doesn't skip the clamp-detection/facet-split path, so a
// capped run against a clamped tenant like Target still exercises that logic
// correctly, just against a smaller slice.
const MAX_LISTINGS_PER_COMPANY = Number(process.env.MAX_LISTINGS_PER_COMPANY || 0);

// =============================================
// STATS
// =============================================

const stats = {
  companies: 0,
  fetched: 0,
  skipped: 0,
  processed: 0,
  saved: 0,
  failed: 0,
  nonUs: 0,
  known: 0,
};

// =============================================
// SAVE JOB
// =============================================

async function saveJobs(jobs) {
  if (!jobs.length) return;
  // Shared helper: 100-row batches, split and retried on statement timeout.
  // A failed save also blocks the deactivation pass (see deactivateWhere).
  // `changed`: only new jobs and ones with something to correct get here.
  await saveJobRows(jobs, stats, { dedupe: false, changed: true });
}

// =============================================
// FETCH LISTINGS
// =============================================

async function fetchListingsPage(tenantBase, appliedFacets, offset, attempt = 1) {
  try {
    const response = await axios.post(`${tenantBase}/jobs`, {
      appliedFacets,
      limit: PAGE_SIZE,
      offset,
      searchText: "",
    });
    return {
      postings: response.data?.jobPostings || [],
      total: response.data?.total,
      facets: response.data?.facets || [],
    };
  } catch (err) {
    // Transient resets happen mid-pagination on the larger tenants (NVIDIA's
    // ~3k listings take enough requests that one connection reset is
    // expected) — one retry recovers most of these instead of truncating
    // the whole company's listing set.
    if (attempt < 3) {
      return fetchListingsPage(tenantBase, appliedFacets, offset, attempt + 1);
    }
    console.error(`❌ Failed to fetch listings page at offset ${offset}: ${err.message}`);
    return null;
  }
}

/**
 * Paginate one facet selection to exhaustion.
 *
 * Returns `{ clamped, facets }`. `clamped` means the tenant stopped advancing
 * the offset while still serving full pages — the caller then has to split the
 * query up to reach the rest (see collectListings).
 */
async function paginateSelection(tenantBase, appliedFacets, seen) {
  let offset = 0;
  let facets = [];
  let previousPageKey = null;

  while (true) {
    const page = await fetchListingsPage(tenantBase, appliedFacets, offset);
    if (page === null) return { clamped: false, facets };
    if (offset === 0) facets = page.facets;

    // Workday's offset pagination can return overlapping postings across
    // pages on tenants with thousands of listings (the underlying result set
    // shifts slightly mid-scrape) — dedupe by externalPath so the same job
    // isn't fetched/normalized/upserted multiple times in one run (which was
    // also causing "ON CONFLICT DO UPDATE... affect row a second time"
    // errors when duplicates landed in the same save batch).
    for (const posting of page.postings) {
      if (posting.externalPath) seen.set(posting.externalPath, posting);
    }

    if (MAX_LISTINGS_PER_COMPANY && seen.size >= MAX_LISTINGS_PER_COMPANY) {
      console.log(`   ⚙ MAX_LISTINGS_PER_COMPANY reached (${seen.size}) — stopping this slice early`);
      return { clamped: false, facets };
    }

    // Workday's `total` field is only reliable on the first page — it
    // comes back as 0 on subsequent pages even though real postings are
    // still returned, so a short/empty page (not `total`) is what
    // actually signals the last page.
    offset += PAGE_SIZE;
    if (page.postings.length < PAGE_SIZE) return { clamped: false, facets };

    // ...except on tenants that cap how deep the offset will go. Target stops
    // advancing at offset 2000 and re-serves that same full page forever
    // (confirmed: offsets 2000, 2020, 3000 and 5000 return identical
    // postings), so the short-page check never fires.
    //
    // Detect that by comparing consecutive pages, NOT by asking whether the
    // page added anything new to `seen`. `seen` is shared across every facet
    // slice, so a slice whose postings were already collected by an earlier
    // pass adds nothing on its very first page and would look clamped
    // immediately — which silently truncated the split to 3,674 of Target's
    // ~12,000 postings before this was caught. Two identical consecutive
    // pages is the actual signature of the cap.
    const pageKey = page.postings.map((p) => p.externalPath).join("|");
    if (pageKey === previousPageKey) return { clamped: true, facets };
    previousPageKey = pageKey;

    // Backstop: no tenant in config has six figures of postings, so an offset
    // this deep means a pagination pattern we haven't seen rather than real
    // data. Bail instead of looping forever.
    if (offset > 100000) {
      console.log(`   ⚠ abandoning pagination at offset ${offset} — unexpected paging behaviour`);
      return { clamped: false, facets };
    }
  }
}

/**
 * Facets usable for splitting a clamped query: multi-valued, and every value
 * carries an id and a real count. Ordered by largest bucket ascending, so the
 * facet that divides the result set most evenly is tried first.
 *
 * `locationMainGroup` and `distance` are naturally excluded — their values
 * come back with undefined ids/counts and aren't real filters.
 */
function partitionCandidates(facets) {
  return (facets || [])
    .filter(
      (f) =>
        f.facetParameter &&
        Array.isArray(f.values) &&
        f.values.length > 1 &&
        f.values.every((v) => v.id && Number.isFinite(v.count)),
    )
    .sort(
      (a, b) =>
        Math.max(...a.values.map((v) => v.count)) -
        Math.max(...b.values.map((v) => v.count)),
    );
}

/**
 * Collect every reachable posting, splitting the query by facet whenever the
 * tenant's offset cap gets in the way.
 *
 * This matters more than it sounds. Target reports `total: 2000` and refuses
 * to page past it, but its own facet counts add up to ~12,000 postings — so
 * plain pagination silently collected 16% of the board and looked successful.
 * Filtering by state brings each slice under the cap (California, the largest,
 * is 1,634) and the slices are disjoint, so the union is the full set.
 *
 * Recursion handles tenants where one facet isn't enough to get under the cap:
 * a slice that still clamps is split again by the next-best facet.
 */
async function collectListings(
  tenantBase,
  seen,
  appliedFacets = {},
  usedFacets = new Set(),
  depth = 0,
) {
  const { clamped, facets } = await paginateSelection(tenantBase, appliedFacets, seen);
  if (!clamped) return;

  const candidates = partitionCandidates(facets).filter(
    (f) => !usedFacets.has(f.facetParameter),
  );

  if (!candidates.length || depth >= MAX_PARTITION_DEPTH) {
    console.log(
      `   ⚠ offset cap hit with no facet left to split on — ` +
        `${seen.size} postings reachable, some are not`,
    );
    return;
  }

  const facet = candidates[0];
  if (depth === 0) {
    console.log(
      `   ↳ offset cap hit — splitting by ${facet.facetParameter} (${facet.values.length} values)`,
    );
  }

  for (const value of facet.values) {
    if (MAX_LISTINGS_PER_COMPANY && seen.size >= MAX_LISTINGS_PER_COMPANY) break;
    await collectListings(
      tenantBase,
      seen,
      { ...appliedFacets, [facet.facetParameter]: [value.id] },
      new Set([...usedFacets, facet.facetParameter]),
      depth + 1,
    );
  }
}

async function fetchAllListings(tenantBase) {
  const seen = new Map();
  await collectListings(tenantBase, seen);

  return [...seen.values()];
}

// =============================================
// FETCH JOB DETAILS
// =============================================

// Workday answers bursts with 429/5xx now and then (169 detail pages lost on
// 2026-12-11, spread over many tenants). Retry those twice with a pause; a
// 404 (posting just closed) is final.
async function fetchJobDetails(tenantBase, externalPath, attempt = 0) {
  try {
    const response = await axios.get(`${tenantBase}${externalPath}`, { timeout: 20000 });
    return response.data;
  } catch (err) {
    const status = err.response?.status;
    const transient = !status || status === 429 || status >= 500;
    if (transient && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 1000));
      return fetchJobDetails(tenantBase, externalPath, attempt + 1);
    }
    console.error(`❌ Failed details ${externalPath} (${status || err.code || err.message})`);
    return null;
  }
}

// The listing has no id that matches the stored one, but its link does.
// Read in one go: the run used to open the page of every IT job again, 29 of
// its minutes.
// `vague`: stored as "3 Locations" before 2026-12-23; read once more to name
// the places.
const VAGUE = /^\d+ locations\b/i;
async function storedByLink() {
  const links = new Map();
  const vague = new Set();
  let last = null;
  for (;;) {
    let q = supabase.from("jobs").select("id, source_job_id, apply_url, location").eq("source", "workday");
    if (last) q = q.gt("id", last);
    const { data, error } = await q.order("id").limit(1000);
    if (error) {
      console.error(`⚠ stored-link lookup failed, reading every page: ${error.message}`);
      return { links: new Map(), vague };
    }
    for (const r of data) {
      links.set(r.apply_url, r.source_job_id);
      if (VAGUE.test(r.location || "")) vague.add(r.apply_url);
    }
    if (data.length < 1000) return { links, vague };
    last = data[data.length - 1].id;
  }
}

// =============================================
// MAIN
// =============================================

async function run() {
  console.log("\n==========================================");
  console.log("🚀 Workday Collector Started");
  console.log("==========================================\n");

  if (ONLY_COMPANIES.length) {
    console.log(`⚙ ONLY_COMPANIES active — ${selectedCompanies.length} of ${companies.length} tenants\n`);
  }

  const { links, vague } = await storedByLink();
  const skip = skipList(`workday-${(process.env.WORKDAY_PART || "all").replace("/", "of")}`);

  // `name` (optional) is what job cards show; `company` is the Workday tenant.
  for (const { company, host, siteId, name } of selectedCompanies) {
    try {
      stats.companies++;

      const tenantBase = `https://${company}.${host}.myworkdayjobs.com/wday/cxs/${company}/${siteId}`;
      const applyBase = `https://${company}.${host}.myworkdayjobs.com/${siteId}`;

      const listings = await fetchAllListings(tenantBase);
      stats.fetched += listings.length;

      console.log(`\n🏢 ${company.toUpperCase()} (${listings.length} jobs)`);

      // The Workday jobs list only ever returns currently-active postings
      // (there's no way to ask for "everything, including closed roles"), so
      // every listing here is current by definition — no freshness pre-filter
      // needed. The final last_seen-based deactivation pass handles staleness
      // across runs.
      const linkOf = (listing) => `${applyBase}${listing.externalPath}`;
      const wanted = listings.filter((listing) => {
        if (!isDomainJob(listing.title)) {
          stats.offDomain = (stats.offDomain || 0) + 1;
          return false;
        }
        // "Bangalore, India" on the list row: no need for the details.
        // ("3 Locations" and the like say nothing, so those are fetched.)
        if (usFromLocation(listing.locationsText) === false) {
          stats.nonUs++;
          return false;
        }
        return true;
      });
      const held = wanted.filter((l) => links.has(linkOf(l)));
      const known = await confirmStored("workday", held.map((l) => links.get(linkOf(l))));
      stats.known += known.size;
      const toRead = await withinRoom(
        wanted.filter((l) => !skip.has(linkOf(l)) && (!known.has(links.get(linkOf(l))) || vague.has(linkOf(l)))),
      );
      console.log(`   ${wanted.length} IT, ${known.size} stored, ${toRead.length} to read`);

      const normalized = [];
      let idx = 0;
      await Promise.all(
        Array.from({ length: Math.min(DETAIL_CONCURRENCY, toRead.length) }, async () => {
          while (idx < toRead.length) {
            const listing = toRead[idx++];
            const details = await fetchJobDetails(tenantBase, listing.externalPath);
            if (!details) {
              stats.failed++;
              continue;
            }
            const applyUrl = linkOf(listing);
            const normalizedJob = await normalizeWorkday(listing, details, name || company, applyUrl);
            if (!isUsJob(normalizedJob)) {
              stats.nonUs++;
              skip.add(applyUrl);
              continue;
            }
            if (isTooOld(normalizedJob.posted_date)) {
              runStats.tooOld++;
              skip.add(applyUrl, 90);
              continue;
            }
            // The page doesn't name them either: don't try again for a while.
            if (VAGUE.test(normalizedJob.location)) skip.add(applyUrl);
            normalized.push(normalizedJob);
            stats.processed++;
          }
        }),
      );

      const savedBefore = stats.saved;
      await saveJobs(normalized);
      console.log(`   💾 saved ${stats.saved - savedBefore} / ${normalized.length}`);
    } catch (err) {
      console.error(`\n❌ Company failed: ${company}`);
      console.error(err.message);
    }
  }

  const staleCutoff = new Date(
    Date.now() - SCRAPE_LAST_HOURS * 60 * 60 * 1000,
  ).toISOString();
  // A filtered run only refreshed `last_seen` for the selected tenants, so
  // deactivating on source alone would retire every other tenant's jobs.
  // Batched (shared helper): one UPDATE over this many rows trips the
  // statement timeout, which left ~5,000 closed Workday jobs live.
  const { done: count, error: deErr } = await deactivateWhere((q) => {
    q = q.lt("last_seen", staleCutoff).eq("source", "workday");
    return filtered
      ? q.in("company", selectedCompanies.flatMap((c) => [c.name || c.company, companyName(c.name || c.company)]))
      : q;
  });
  if (deErr) console.error(`⚠ Deactivation pass failed after ${count} rows: ${deErr}`);
  console.log(`🗑 Deactivated ${count} stale jobs`);

  console.log("\n==========================================");
  console.log("✅ Workday Collector Finished");
  console.log("==========================================");

  console.table(stats);

  console.log("==========================================\n");
}

// CLI-only guard — this file used to call run() unconditionally at
// import time, which meant `import()`-ing it for any reason (a test
// harness, a future registry, etc.) triggered a real scrape/save run as a
// side effect. Only run when invoked directly (node collectors/workday.js),
// matching every other collector in this repo (see runtime.js).
const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  withRunLog("workday", run);
}
