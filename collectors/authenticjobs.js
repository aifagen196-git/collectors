import axios from "axios";
import { runCollector } from "./runtime.js";
import { normalizeBasic } from "./normalize/normalizeBasic.js";
import { isUsJob } from "./lib/isUsJob.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import { saveJobs, deactivateMissing } from "../processors/saveJobs.js";

// Authentic Jobs (authenticjobs.com), a design and development jobs board.
//
// The site was rebuilt around 2026-12-02 and its WordPress REST API
// (/wp-json/wp/v2/job-listings) now 404s, which crashed this collector and,
// through the `&&` chain in package.json, stopped the collectors after it.
// Now: the listing pages link every open job as /job/<id>/<slug>/, and each
// job page carries a schema.org JobPosting in JSON-LD. The <id> is the same
// number the old API used, so stored rows keep their source_job_id.
// A small board (about 50 open jobs), so every run reads every job page.

const BASE = "https://authenticjobs.com";
// The full list is on /jobs/; the category pages are read too in case the
// main page ever trims what it shows.
const LIST_PAGES = ["/jobs/", "/developer-jobs/", "/design-jobs/", "/ai-jobs/", "/remote-jobs/", "/contract-jobs/", "/fractional-jobs/"];
const UA = "Mozilla/5.0 (compatible; JobCollectorBot/1.0)";
const CONCURRENCY = 4;

const stats = {
  listPages: 0,
  listPagesFailed: 0,
  listed: 0,
  pageFailed: 0,
  offDomain: 0,
  nonUs: 0,
  processed: 0,
  saved: 0,
  deduped: 0,
  failed: 0,
};

const get = (path) =>
  axios.get(path.startsWith("http") ? path : BASE + path, {
    timeout: 25000,
    headers: { "User-Agent": UA },
    responseType: "text",
  });

async function listJobPaths() {
  const paths = new Map(); // id -> path
  for (const page of LIST_PAGES) {
    try {
      const { data } = await get(page);
      stats.listPages++;
      for (const m of String(data).matchAll(/href="(\/job\/(\d+)\/[^"]*)"/g)) paths.set(m[2], m[1]);
    } catch (err) {
      stats.listPagesFailed++;
      console.error(`❌ list page ${page}: ${err.response?.status || err.message}`);
    }
  }
  return paths;
}

/** The JobPosting object from a job page's JSON-LD, or null. */
export function jobPostingFromHtml(html) {
  for (const m of String(html).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const ld = JSON.parse(m[1]);
      const nodes = Array.isArray(ld) ? ld : ld["@graph"] || [ld];
      const jp = nodes.find((n) => n?.["@type"] === "JobPosting");
      if (jp) return jp;
    } catch {
      /* not JSON; try the next block */
    }
  }
  return null;
}

function locationOf(jp) {
  const places = [].concat(jp.jobLocation || []);
  const parts = places.map((p) => {
    const a = p?.address || {};
    return [a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean).join(", ");
  });
  if (jp.jobLocationType === "TELECOMMUTE") {
    const where = [].concat(jp.applicantLocationRequirements || []).map((r) => r?.name).filter(Boolean).join(", ");
    parts.push(where ? `Remote (${where})` : "Remote");
  }
  return parts.filter(Boolean).join(" / ");
}

function salaryOf(jp) {
  const v = jp.baseSalary?.value;
  if (!v || (!v.minValue && !v.maxValue && !v.value)) return null;
  const amount = v.minValue && v.maxValue ? `${v.minValue}-${v.maxValue}` : v.minValue || v.maxValue || v.value;
  return `${jp.baseSalary.currency || ""} ${amount}${v.unitText ? ` per ${v.unitText.toLowerCase()}` : ""}`.trim();
}

async function readJob(id, path) {
  try {
    const { data } = await get(path);
    const jp = jobPostingFromHtml(data);
    if (!jp?.title) {
      stats.pageFailed++;
      console.error(`❌ no job data on ${path}`);
      return null;
    }
    return jp;
  } catch (err) {
    stats.pageFailed++;
    console.error(`❌ job page ${path}: ${err.response?.status || err.message}`);
    return null;
  }
}

export default async function collectAuthenticJobs() {
  console.log("\n==========================================");
  console.log("🚀 Authentic Jobs Collector Started");
  console.log("==========================================\n");

  const paths = await listJobPaths();
  stats.listed = paths.size;

  const entries = [...paths.entries()];
  const rows = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, entries.length) }, async () => {
      while (next < entries.length) {
        const [id, path] = entries[next++];
        const jp = await readJob(id, path);
        if (!jp) continue;
        if (!isDomainJob(jp.title)) {
          stats.offDomain++;
          continue;
        }
        const row = await normalizeBasic({
          source: "authenticjobs",
          id,
          title: jp.title,
          company: jp.hiringOrganization?.name,
          location: locationOf(jp),
          descriptionHtml: jp.description,
          applyUrl: jp.url || BASE + path,
          postedDate: jp.datePosted,
          employmentType: jp.employmentType,
          salary: salaryOf(jp),
          expiresAt: jp.validThrough,
        });
        if (!isUsJob(row)) {
          stats.nonUs++;
          continue;
        }
        stats.processed++;
        rows.push(row);
      }
    }),
  );

  const r = await saveJobs(rows, stats);
  console.log(`💾 saved ${r.saved}/${r.attempted} of ${paths.size} listings`);

  // Only retire jobs when every list page loaded and the list isn't
  // suspiciously empty; otherwise a site hiccup would hide open jobs.
  if (stats.listPagesFailed === 0 && paths.size > 0) {
    await deactivateMissing("authenticjobs", new Set(paths.keys()));
  } else {
    console.log("⚠ list incomplete — not retiring any jobs this run");
  }

  console.log("\n==========================================");
  console.log("✅ Authentic Jobs Collector Finished");
  console.log("==========================================");
  console.table(stats);
  console.log("==========================================\n");

  return { saved: stats.saved, failed: stats.failed };
}

runCollector(import.meta.url, collectAuthenticJobs);
