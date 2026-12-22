import { apiClient as httpClient } from "../utils/httpClient.js";
import { getSupabase, runCollector } from "./runtime.js";
import { normalizeLever } from "../processors/normalizeLever.js";
import companies from "../config/leverCompanies.js";
import withRetry from "../processors/retry.js";
import runPool from "../processors/workerPool.js";
import normalizeCompany from "../processors/companyNormalizer.js";
import { resolveCompanyName, knownCompanyName, persistCompanyCache } from "../processors/companyEnrichment.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import { isUsJob } from "./lib/isUsJob.js";
import { saveJobs, deactivateMissing } from "../processors/saveJobs.js";
import { isTooOld } from "../processors/freshness.js";
import { runStats } from "../processors/runStats.js";

// Every open US IT job on each board is saved each run, and jobs that leave a
// board are hidden at the end. Until 2026-11-10 only jobs posted in the last
// 24 hours were kept (so most open jobs never showed), and there was no US
// filter.

// =============================================
// STATS
// =============================================

// Boards read side by side. One at a time, a few that answer slowly held up
// all the others.
const BOARDS_AT_ONCE = Number(process.env.LEVER_BOARDS_AT_ONCE || 4);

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
// FETCH COMPANY JOBS
// =============================================

async function fetchCompanyJobs(company) {
  try {
    const url = `https://api.lever.co/v0/postings/${company}`;

    const { data } = await withRetry(() =>
      httpClient.get(url, {
        timeout: 15000,
        params: {
          mode: "json",
        },
      }),
    );

    return data || [];
  } catch (err) {
    console.error(`❌ Failed to fetch ${company}`);

    return null; // unlike [], tells the caller not to hide this board's jobs
  }
}

// =============================================
// MAIN
// =============================================

export default async function collectLeverJobs() {
  console.log("\n==========================================");
  console.log("🚀 Lever Collector Started");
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
    const name = knownCompanyName(board, "lever");
    if (name) failedCompanies.add(name);
  };

  await runPool(companies, async (company) => {
    try {
      stats.companies++;

      const jobs = await fetchCompanyJobs(company);
      if (!Array.isArray(jobs)) {
        markFailed(company);
        return;
      }
      for (const job of jobs) listed.add(String(job.id));

      stats.fetched += jobs.length;

      console.log(`\n🏢 ${company.toUpperCase()} (${jobs.length} jobs)`);

      const name = jobs.length ? await resolveCompanyName(company, "lever") : company;
      const normalized = [];
      for (const job of jobs) {
        if (!isDomainJob(job.text)) {
          stats.skipped++;
          continue;
        }
        if (isTooOld(job.createdAt)) {
          runStats.tooOld++;
          continue;
        }

        const row = await normalizeLever(job, name);
        // Lever's own country code covers postings whose location text has no
        // state ("San Francisco").
        if (!isUsJob(row) && job.country !== "US") {
          stats.skipped++;
          continue;
        }

        listedIds.add(String(job.id));
        normalized.push(row);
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

  // =============================================
  // DEACTIVATE JOBS NO LONGER LISTED
  // =============================================

  persistCompanyCache();
  await deactivateMissing("lever", listedIds, failedCompanies, { listed });

  console.log("\n==========================================");
  console.log("✅ Lever Collector Finished");
  console.log("==========================================");

  console.table(stats);

  console.log("==========================================\n");
}

runCollector(import.meta.url, collectLeverJobs);
