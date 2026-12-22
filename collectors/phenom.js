// collectors/phenom.js
//
// Career sites on Phenom (TEKsystems, Cisco, BAE Systems and others; see
// config/phenomCompanies.js). Two public calls, both the ones the site's own
// pages make:
//   1. POST {base}/widgets  ddoKey "refineSearch"  -> paged job listing
//   2. GET  {base}/job/{jobId}                     -> page whose JSON-LD
//      JobPosting (or embedded page data) holds the full description,
//      salary and employment type
//
// PHENOM_DRY_RUN=1 lists, reads 3 pages per site and writes nothing.
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import companies from "./config/phenomCompanies.js";
import { runBoards, UA, sleep, getText, jobPostingLd } from "./lib/boardRun.js";
import { normalizeBoardJob, ldSalary } from "./normalize/normalizeBoardJob.js";

const DRY_RUN = process.env.PHENOM_DRY_RUN === "1";
// Phenom's order shifts between requests, so pages overlap and skip jobs: on
// TEKsystems, 50-job pages saw 1,648 of 2,024 (2026-12-15). Big pages plus
// repeat passes close the gap.
const PAGE_SIZE = 500;
const MAX_PASSES = 4;
const MAX_JOBS_PER_SITE = 5000;

async function search(site, from, attempt = 0) {
  const locale = new URL(site.base).pathname.split("/")[1]; // "us" or "global"
  const res = await fetch(`${site.base}/widgets`, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      lang: locale === "global" ? "en_global" : "en_us", deviceType: "desktop", country: locale, pageName: "search-results",
      ddoKey: "refineSearch", sortBy: "", subsearch: "", from, jobs: true, counts: false,
      all_fields: [], size: PAGE_SIZE, clearAll: false, jdsource: "facets",
      isSliderEnable: false, pageId: "page20", siteType: "external", keywords: "", global: true,
      selected_fields: {
        ...(site.categories?.length ? { category: site.categories } : {}),
        ...(site.country ? { country: [site.country] } : {}),
      },
      locationData: {}, refNum: site.refNum,
    }),
    signal: AbortSignal.timeout(45000),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await sleep(2000 * (attempt + 1));
    return search(site, from, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rs = (await res.json())?.refineSearch;
  if (!Array.isArray(rs?.data?.jobs)) throw new Error("unexpected listing response");
  return { page: rs.data.jobs, total: rs.totalHits ?? 0 };
}

async function list(site) {
  const byId = new Map();
  let total = 0;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    for (let from = 0; from < MAX_JOBS_PER_SITE; ) {
      const r = await search(site, from);
      total = r.total;
      for (const raw of r.page) {
        // jobSeqNo is unique across Phenom sites (it embeds the refNum).
        const id = String(raw.jobSeqNo || `${site.company}:${raw.jobId}`);
        const location =
          raw.cityStateCountry || [raw.city, raw.state, raw.country].filter(Boolean).join(", ");
        byId.set(id, { id, title: raw.title, location, posted: raw.postedDate, raw });
      }
      from += r.page.length;
      await sleep(500);
      if (!r.page.length || from >= total) break;
    }
    if (byId.size >= total) break;
  }
  return { jobs: [...byId.values()], total, complete: total > 0 && byId.size >= total };
}

// The job's own page: full description plus the site's Apply button.
// (The listing's applyUrl is an opaque redirect into the ATS form.)
const pageUrl = (site, job) => `${site.base}/job/${encodeURIComponent(job.raw.jobId)}`;

/**
 * The page's JobPosting, or the same facts from its own data block: some
 * TEKsystems pages leave the JSON-LD out (72 of 846 on 2026-12-15).
 */
export function readJobPage(html) {
  const ld = jobPostingLd(html);
  if (ld?.description) return ld;
  const block = html.match(/phApp\.ddo\s*=\s*(\{[\s\S]*?\});\s*phApp\./);
  if (!block) return null;
  let job;
  try {
    job = JSON.parse(block[1]).jobDetail?.data?.job;
  } catch {
    return null;
  }
  if (!job?.description) return null;
  return {
    description: job.description,
    employmentType: job.type,
    datePosted: job.postedDate,
    baseSalary: { value: { minValue: job.salaryFrom } },
  };
}

const sites = companies.map((site) => ({
  company: site.company,
  group: site.group,
  teaser: true,
  list: () => list(site),
  detail: async (job) => readJobPage(await getText(pageUrl(site, job))),
  normalize: (job, ld) =>
    normalizeBoardJob({
      source: "phenom",
      id: job.id,
      title: job.title,
      company: site.company,
      location: job.location,
      state: job.raw.state,
      country: job.raw.country,
      html: ld?.description || job.raw.descriptionTeaser || "",
      employment: ld?.employmentType || job.raw.type,
      employmentFallback: "Contract", // mostly staffing boards
      salary: ldSalary(ld),
      url: pageUrl(site, job),
      posted: job.raw.postedDate || ld?.datePosted,
      extraSkills: job.raw.ml_skills,
    }),
}));

const run = () => runBoards({ source: "phenom", sites, parallel: 6, dryRun: DRY_RUN });

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  if (DRY_RUN) run().catch((e) => { console.error(e); process.exit(1); });
  else withRunLog("phenom", run);
}
