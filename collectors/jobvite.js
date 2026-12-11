import axios from "axios";
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { normalizeJobvite } from "./normalize/normalizeJobvite.js";
import companies from "./config/jobviteCompanies.js";
import { isUsJob } from "./lib/isUsJob.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import { deactivateWhere } from "../processors/saveJobs.js";
import { saveJobs as saveJobRows } from "../processors/saveJobs.js";

dotenv.config({ path: ".env" });

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

// =============================================
// CONFIG
// =============================================

const SCRAPE_LAST_HOURS = Number(process.env.SCRAPE_LAST_HOURS || 24);
const DETAIL_CONCURRENCY = Number(process.env.DETAIL_CONCURRENCY || 8);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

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
};

// =============================================
// SAVE JOB
// =============================================

// Shared saver: on a database statement timeout it splits the batch and
// retries instead of losing all of it (Jobicy lost 175 of 175 on 2026-12-11).
async function saveJobs(jobs) {
  if (!jobs.length) return;
  await saveJobRows(jobs, stats, { dedupe: false });
}

// =============================================
// FETCH COMPANY JOB LIST
// =============================================

/**
 * Jobvite boards at https://jobs.jobvite.com/{company} are server-rendered
 * (Angular directives sit in the markup, but the job list is already
 * present in the initial HTML response -- no headless browser needed).
 * Open roles are anchor tags shaped <a href="/{company}/job/{id}">Title</a>.
 */
async function fetchCompanyJobIds(company) {
  try {
    const url = `https://jobs.jobvite.com/${company}`;

    const { data } = await axios.get(url, {
      timeout: 15000,
      headers: { "User-Agent": UA },
    });

    const ids = new Set();
    const re = new RegExp(`href="/${company}/job/([a-zA-Z0-9]+)"`, "g");
    let m;
    while ((m = re.exec(data))) ids.add(m[1]);

    return [...ids];
  } catch (err) {
    console.error(`❌ Failed to fetch ${company}: ${err.message}`);
    return [];
  }
}

// =============================================
// FETCH JOB DETAILS
// =============================================

/**
 * Some career sites (Nutanix, since 2026-12) leave the JSON-LD out of the job
 * page. The visible page still has the title (h2.jv-header), a meta line
 * "Department | City, Country | Req.Num.: 123" and the description, so build
 * the same JobPosting shape from those. Returns null when even that is absent.
 */
export function ldFromHtml(html, jobId) {
  const text = (s) =>
    s.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  const title = html.match(/<h2 class="jv-header">([\s\S]*?)<\/h2>/);
  const desc = html.match(/<div class="jv-job-detail-description"[^>]*>([\s\S]*?)<div class="jv-job-detail-bottom-actions"/);
  if (!title || !desc) return null;

  const meta = html.match(/<p class="jv-job-detail-meta">([\s\S]*?)<\/p>/);
  const parts = meta
    ? meta[1].split(/<span class=['"]jv-inline-separator['"]><\/span>/).map(text).filter(Boolean)
    : [];
  // First part is the department; "Req.Num.: …" is the requisition number.
  const places = parts.slice(1).filter((p) => !/^req\.?\s*num/i.test(p));

  return {
    title: text(title[1]),
    description: desc[1].replace(/<!--[\s\S]*?-->/g, ""),
    identifier: jobId,
    jobLocation: places.map((p) => ({ address: { addressLocality: p } })),
  };
}

/**
 * Each job detail page embeds a full schema.org JobPosting as JSON-LD in a
 * <script type="application/ld+json"> tag -- parsed directly instead of
 * scraping the visible HTML.
 */
async function fetchJobDetail(company, jobId) {
  try {
    const url = `https://jobs.jobvite.com/${company}/job/${jobId}`;

    const { data } = await axios.get(url, {
      timeout: 15000,
      headers: { "User-Agent": UA },
    });

    const match = data.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
    );
    const ld = match ? JSON.parse(match[1]) : ldFromHtml(data, jobId);
    if (!ld) {
      console.error(`❌ No job data on ${company}/${jobId}`);
      return null;
    }
    return { ld, applyUrl: url };
  } catch (err) {
    console.error(`❌ Failed details ${company}/${jobId}`);
    return null;
  }
}

// =============================================
// MAIN
// =============================================

async function run() {
  console.log("\n==========================================");
  console.log("🚀 Jobvite Collector Started");
  console.log("==========================================\n");

  for (const company of companies) {
    try {
      stats.companies++;

      const jobIds = await fetchCompanyJobIds(company);

      stats.fetched += jobIds.length;

      console.log(`\n🏢 ${company.toUpperCase()} (${jobIds.length} jobs)`);

      const normalized = [];
      let idx = 0;
      await Promise.all(
        Array.from({ length: Math.min(DETAIL_CONCURRENCY, jobIds.length) }, async () => {
          while (idx < jobIds.length) {
            const jobId = jobIds[idx++];
            const details = await fetchJobDetail(company, jobId);
            if (!details) {
              stats.failed++;
              continue;
            }
            const normalizedJob = await normalizeJobvite(
              details.ld,
              company,
              details.applyUrl,
            );
            if (!isDomainJob(normalizedJob.title)) {
              stats.offDomain = (stats.offDomain || 0) + 1;
              continue;
            }
            if (!isUsJob(normalizedJob)) {
              stats.nonUs = (stats.nonUs || 0) + 1;
              continue;
            }
            normalized.push(normalizedJob);
            stats.processed++;
          }
        }),
      );

      await saveJobs(normalized);
      if (normalized.length) console.log(`   💾 saved ${normalized.length}`);
    } catch (err) {
      console.error(`\n❌ Company failed: ${company}`);
      console.error(err.message);
    }
  }

  // =============================================
  // DEACTIVATE STALE JOBS
  // =============================================

  const staleCutoff = new Date(
    Date.now() - SCRAPE_LAST_HOURS * 60 * 60 * 1000,
  ).toISOString();

  // Batched (shared helper): one UPDATE over thousands of rows trips the
  // statement timeout.
  const { done: count, error: deErr } = await deactivateWhere((q) =>
    q.lt("last_seen", staleCutoff).eq("source", "jobvite"),
  );
  if (deErr) {
    console.error(`⚠ Deactivation failed after ${count} rows: ${deErr}`);
  } else {
    console.log(`🗑 Deactivated ${count} stale jobs`);
  }

  console.log("\n==========================================");
  console.log("✅ Jobvite Collector Finished");
  console.log("==========================================");

  console.table(stats);

  console.log("==========================================\n");
}

// CLI-only guard — this file used to call run() unconditionally at
// import time, which meant `import()`-ing it for any reason (a test
// harness, a future registry, etc.) triggered a real scrape/save run as a
// side effect. Only run when invoked directly (node collectors/jobvite.js),
// matching every other collector in this repo (see runtime.js).
const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  withRunLog("jobvite", run);
}
