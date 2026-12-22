import { apiClient as httpClient } from "../utils/httpClient.js";
import { getSupabase, runCollector } from "./runtime.js";
import { normalizeAshby } from "../processors/normalizeAshby.js";
import companies from "../config/ashbyCompanies.js";
import withRetry from "../processors/retry.js";
import runPool from "../processors/workerPool.js";
import normalizeCompany from "../processors/companyNormalizer.js";
import { resolveCompanyName, knownCompanyName, persistCompanyCache } from "../processors/companyEnrichment.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import { saveJobs, deactivateMissing } from "../processors/saveJobs.js";
import { isTooOld } from "../processors/freshness.js";
import { runStats } from "../processors/runStats.js";

// Every open US IT job on each board is saved each run, and jobs that leave a
// board are hidden at the end. Until 2026-11-10 only jobs posted in the last
// 24 hours were kept, so most open jobs never showed.

// =============================================
// STATS
// =============================================

// Boards read side by side. One at a time, a few that answer slowly held up
// all the others.
const BOARDS_AT_ONCE = Number(process.env.ASHBY_BOARDS_AT_ONCE || 3);

const stats = {
  companies: 0,
  fetched: 0,
  skipped: 0,
  processed: 0,
  inserted: 0,
  updated: 0,
  failed: 0,
};

// =============================================
// SAVE JOB
// =============================================

// =============================================
// FETCH COMPANY JOBS
// =============================================
// Unlike Greenhouse, Ashby's job-board endpoint returns the FULL posting
// (description included) in one call — no per-job details fetch needed.

async function fetchCompanyJobs(company) {
  try {
    const url = `https://api.ashbyhq.com/posting-api/job-board/${company}`;

    const response = await withRetry(() => httpClient.get(url));

    return response.data.jobs || [];
  } catch (err) {
    console.error(`❌ Failed to fetch ${company}`);
    return null; // unlike [], tells the caller not to hide this board's jobs
  }
}

// =============================================
// US FILTER
// =============================================
// Ashby boards are global and postings carry no reliable country field, so
// filter here at collect time (Greenhouse boards are already US-scoped).

const BLOCKED_TITLE_REGIONS = [
  "apac",
  "emea",
  "anz",
  "australia",
  "singapore",
  "india",
  "japan",
  "tokyo",
  "korea",
  "china",
  "taiwan",
  "hong kong",
  "vietnam",
  "thailand",
  "malaysia",
  "philippines",
  "canada",
  "mexico",
  "brazil",
  "argentina",
  "uk",
  "united kingdom",
  "london",
  "france",
  "germany",
  "netherlands",
  "spain",
  "italy",
  "ireland",
  "europe",
];

const US_LOCATION_HINTS = [
  "united states",
  "usa",
  "us remote",
  "remote us",
  "remote (us)",
  "remote - us",
  "north america",
  "san francisco",
  "new york",
  "california",
  "texas",
  "florida",
  "virginia",
  "north carolina",
  "new jersey",
  "colorado",
  "seattle",
  "austin",
  "boston",
  "los angeles",
  "chicago",
  "washington",
];

function isUSJob(job) {
  const title = (job.title || "").toLowerCase();
  if (BLOCKED_TITLE_REGIONS.some((region) => title.includes(region))) {
    return false;
  }

  // If Ashby provides the country, trust it.
  const country =
    job.address?.postalAddress?.addressCountry?.toLowerCase() || "";
  if (country) {
    return country === "united states" || country === "us" || country === "usa";
  }

  // Fallback for companies that don't provide addressCountry.
  const location = (job.location || job.locationName || "").toLowerCase();
  return US_LOCATION_HINTS.some((hint) => location.includes(hint));
}

// =============================================
// MAIN
// =============================================

export default async function collectAshbyJobs() {
  console.log("\n==========================================");
  console.log("🚀 Ashby Collector Started");
  console.log("==========================================\n");

  // Every posting listed, and the ones that pass the filters (IT, US): jobs
  // still listed but filtered out are hidden too.
  const listed = new Set();
  const listedIds = new Set();
  const failedCompanies = new Set();
  // Rows are stored under the company's real name, or the board's code if
  // they were saved before 2026-12-22.
  const markFailed = (board) => {
    failedCompanies.add(normalizeCompany(board) || board);
    const name = knownCompanyName(board, "ashby");
    if (name) failedCompanies.add(name);
  };

  await runPool(companies, async (company) => {
    try {
      stats.companies++;

      const jobs = await fetchCompanyJobs(company);
      if (!jobs) {
        markFailed(company);
        return;
      }
      for (const job of jobs) listed.add(String(job.id));

      stats.fetched += jobs.length;

      console.log(`\n🏢 ${company.toUpperCase()} (${jobs.length} jobs)`);

      const name = jobs.length ? await resolveCompanyName(company, "ashby") : company;
      const normalized = [];
      for (const job of jobs) {
        if (!isDomainJob(job.title) || !isUSJob(job)) {
          stats.skipped++;
          continue;
        }
        if (isTooOld(job.publishedAt)) {
          runStats.tooOld++;
          continue;
        }

        listedIds.add(String(job.id));
        normalized.push(await normalizeAshby(job, name));
        stats.processed++;
      }

      const r = await saveJobs(normalized, stats);
      if (r.deduped) console.log(`   🧹 ${r.deduped} duplicate(s) collapsed`);
      if (r.attempted) console.log(`   💾 saved ${r.saved}/${r.attempted}`);
    } catch (err) {
      console.error(`\n❌ Company failed: ${company}`);

      console.error(err.message);
      markFailed(company);
    }
  }, BOARDS_AT_ONCE);

  persistCompanyCache();
  await deactivateMissing("ashby", listedIds, failedCompanies, { listed });

  console.log("\n==========================================");
  console.log("✅ Ashby Collector Finished");
  console.log("==========================================");

  console.table(stats);

  console.log("==========================================\n");
}

runCollector(import.meta.url, collectAshbyJobs);
