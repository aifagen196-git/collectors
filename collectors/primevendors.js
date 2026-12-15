// collectors/primevendors.js
//
// IT prime vendors and staffing firms that publish their jobs for crawlers on
// their own site: a job sitemap (or a plain search page) plus one page per job.
//
//   Apex Systems   job sitemap (all US), plain HTML job page
//   Randstad USA   job sitemap (all US), JSON-LD JobPosting
//   Wipro          SuccessFactors sitemap, microdata job page
//   Capgemini      SuccessFactors sitemap, microdata job page
//   NTT DATA       SuccessFactors search page, microdata job page
//
// robots.txt checked 2026-12-15: sitemaps, /search/ and job pages are open on
// all five. The SuccessFactors sites disallow /services/, their JSON search
// API, so it is NOT used here even though it answers. HCLTech is left out for
// that reason: its job links don't say which country a job is in, so finding
// the US ones would mean reading all ~13,800 pages. Matlen Silver's job links
// redirect to its home page.
//
// PRIMES_DRY_RUN=1 lists, reads 3 pages per site and writes nothing.
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as cheerio from "cheerio";
import { runBoards, sleep, getText, jobPostingLd } from "./lib/boardRun.js";
import { normalizeBoardJob, cleanDescription, ldSalary, STATE_CODES } from "./normalize/normalizeBoardJob.js";

const SOURCE = "primevendors";
const DRY_RUN = process.env.PRIMES_DRY_RUN === "1";

/** Job entries from a sitemap. `parse(url)` returns a job or null. */
async function listSitemap(url, parse) {
  const xml = await getText(url, "application/xml,text/xml");
  const byId = new Map();
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)/g)) {
    const link = m[1].replace(/&amp;/g, "&");
    const job = parse(link);
    if (job) byId.set(job.id, { ...job, url: link });
  }
  const complete = xml.includes("</urlset>"); // a cut-off download has no end tag
  return { jobs: [...byId.values()], total: complete ? byId.size : "?", complete };
}

const words = (slug) => {
  let s = slug;
  try { s = decodeURIComponent(slug); } catch { /* keep the raw slug */ }
  return s.replace(/[-_]+/g, " ").trim();
};

// ---------------------------------------------------------------- Apex

const STATE_NAMES = Object.keys(STATE_CODES).join("|");
const CITY_STATE = new RegExp(`([A-Z][A-Za-z.'\\- ]+?),\\s*([A-Z]{2}\\b|(?:${STATE_NAMES})\\b)`, "i");

const apex = {
  company: "Apex Systems",
  // /job/3062177_usa/cloud-engineer
  list: () =>
    listSitemap("https://www.apexsystems.com/jobs-sitemap.xml", (url) => {
      const m = url.match(/\/job\/(\d+)_usa\/([^/]+)/i);
      return m && { id: `apex-${m[1]}`, title: words(m[2]) };
    }),
  detail: async (job) => {
    const $ = cheerio.load(await getText(job.url));
    const html = $(".job-details__description").first().html();
    const title = $("h1.job-details__header-title").first().text().trim();
    return html && title ? { html, title } : null;
  },
  normalize: (job, d) => {
    // Recruiters type the place into the text: "Location: Richmond, VA (Hybrid)".
    const text = cleanDescription(d.html);
    const line = text.match(/\blocations?\s*:\s*([^\n]{2,80})/i)?.[1] || "";
    const m = line.match(CITY_STATE);
    const code = m && (STATE_CODES[m[2].toLowerCase()] || m[2].toUpperCase());
    const cityState = Object.values(STATE_CODES).includes(code) ? `${m[1].trim()}, ${code}` : "";
    const location = cityState
      ? `${cityState}${/remote/i.test(line) ? " (Remote)" : /hybrid/i.test(line) ? " (Hybrid)" : ""}`
      : /\bremote\b/i.test(line) ? "Remote, United States" : "United States";
    return normalizeBoardJob({
      source: SOURCE, id: job.id, title: d.title, company: "Apex Systems", location,
      country: "United States", html: d.html, employmentFallback: "Contract", url: job.url,
      // "Apex" is also Salesforce's language; keep it only when that's meant.
      boilerplate: /salesforce/i.test(text)
        ? [/\b(?:everforth\s+apex|apex\s+systems)\b/gi]
        : [/\bapex\b/gi],
    });
  },
};

// ---------------------------------------------------------------- Randstad

const randstad = {
  company: "Randstad USA",
  // /jobs/141/1390106/project-manager_atlanta/
  list: () =>
    listSitemap("https://www.randstadusa.com/sitemaps/us/sitemap-jobs.xml", (url) => {
      const m = url.match(/\/jobs\/\d+\/([^/]+)\/([^/]+?)(?:_[^/_]*)?\/?$/);
      return m && { id: `randstad-${m[1]}`, title: words(m[2]) };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: (job, ld) => {
    const a = [ld.jobLocation].flat()[0]?.address || {};
    return normalizeBoardJob({
      source: SOURCE, id: job.id, title: ld.title || job.title, company: "Randstad USA",
      location: [a.addressLocality, a.addressRegion].filter(Boolean).join(", "),
      state: a.addressRegion, country: "United States", html: ld.description,
      employment: ld.employmentType, employmentFallback: "Contract", salary: ldSalary(ld),
      url: job.url, posted: ld.datePosted,
    });
  },
};

// ---------------------------------------------------------------- SuccessFactors

const SF_JOB = /\/job\/([^/]+)\/(\d+)\/?$/;

/** The job page marks its fields with schema.org itemprops. */
async function sfDetail(job) {
  const $ = cheerio.load(await getText(job.url));
  const prop = (name) => {
    const el = $(`[itemprop=${name}]`).first();
    return (el.attr("content") || el.text() || "").trim();
  };
  const html = $("[itemprop=description]").map((_, el) => $(el).html()).get().join("<br>");
  const title = prop("title");
  if (!html || !title) return null;
  return {
    title, html, city: prop("addressLocality"), region: prop("addressRegion"),
    country: prop("addressCountry"), posted: prop("datePosted"),
  };
}

const plain = (s) => words(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function sfNormalize(prefix, company, boilerplate = []) {
  return (job, d) => {
    let city = d.city;
    if (!city) {
      // Wipro's page has no address; its link is City-Title-USA-Zip.
      const slug = plain(job.url.match(SF_JOB)[1]);
      const at = slug.indexOf(plain(d.title));
      city = at > 0 ? slug.slice(0, at).trim().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : "";
    }
    // Capgemini's "locality" is already "Atlanta, GA".
    const region = d.region && !new RegExp(`\\b${d.region}$`).test(city) ? d.region : "";
    return normalizeBoardJob({
      source: SOURCE, id: `${prefix}-${job.id.split("-").pop()}`, title: d.title, company,
      location: [city, region, "United States"].filter(Boolean).join(", "),
      state: d.region, country: d.country || job.country, html: d.html,
      employmentFallback: "Full Time", url: job.url, posted: d.posted, boilerplate,
    });
  };
}

const wipro = {
  company: "Wipro",
  // /job/New-York-Java-Full-Stack-Developer-USA-10110/1353785055/
  list: () =>
    listSitemap("https://careers.wipro.com/sitemap.xml", (url) => {
      const m = url.match(SF_JOB);
      if (!m || !/-USA(?:-\d+)?$/.test(m[1])) return null;
      return { id: `wipro-${m[2]}`, title: words(m[1]), country: "US" };
    }),
  detail: sfDetail,
  normalize: sfNormalize("wipro", "Wipro"),
};

const capgemini = {
  company: "Capgemini",
  // /job/Chicago%2C-IL-Teamcenter-Solution-Architect-IL-60290/1458215933/
  list: () =>
    listSitemap("https://careers.capgemini.com/sitemap.xml", (url) => {
      const m = url.match(SF_JOB);
      if (!m || !/-[A-Z]{2}-\d{5}$/.test(m[1])) return null;
      return { id: `capgemini-${m[2]}`, title: words(m[1]) };
    }),
  detail: sfDetail,
  normalize: sfNormalize("capgemini", "Capgemini", [/capabilities in AI, generative AI[^.]*\./gi]),
};

const NTT = "https://careers-inc.nttdata.com";
const nttdata = {
  company: "NTT DATA",
  // Empty sitemap, so its search page, 25 a page.
  list: async () => {
    const byId = new Map();
    let total = 0;
    for (let start = 0; start < 3000; start += 25) {
      const html = await getText(`${NTT}/search/?q=&locationsearch=United+States&startrow=${start}`);
      const $ = cheerio.load(html);
      total = Number($(".paginationLabel").first().text().match(/of\s+([\d,]+)/)?.[1]?.replace(/,/g, "") || total);
      const before = byId.size;
      $("tr.data-row").each((_, row) => {
        const a = $(row).find("a.jobTitle-link").first();
        const m = (a.attr("href") || "").match(SF_JOB);
        if (!m) return;
        const id = `nttdata-${m[2]}`;
        const location = $(row).find(".jobLocation").first().clone().children().remove().end().text().trim();
        byId.set(id, { id, title: a.text().trim(), location, url: NTT + a.attr("href") });
      });
      await sleep(500);
      if (byId.size === before || byId.size >= total) break;
    }
    return { jobs: [...byId.values()], total, complete: total > 0 && byId.size >= total };
  },
  detail: sfDetail,
  normalize: sfNormalize("nttdata", "NTT DATA", [/while many positions offer remote[^.]*\./gi]),
};

// Five separate hosts, so they run side by side; each is read one page at a time.
const run = () =>
  runBoards({
    source: SOURCE, sites: [apex, randstad, wipro, capgemini, nttdata], parallel: true, dryRun: DRY_RUN,
  });

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  if (DRY_RUN) run().catch((e) => { console.error(e); process.exit(1); });
  else withRunLog(SOURCE, run);
}
