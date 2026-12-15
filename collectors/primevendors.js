// collectors/primevendors.js
//
// IT prime vendors and staffing firms that publish their jobs for crawlers on
// their own site: a job sitemap (or a plain search page) plus one page per job.
//
//   Apex Systems   job sitemap (all US), plain HTML job page
//   Randstad USA   job sitemap (all US), JSON-LD JobPosting
//   Experis        job sitemap (all US), JSON-LD JobPosting
//   Robert Half    job sitemap (all US), job card element on the page
//   System One     job sitemap (all US), JSON-LD JobPosting
//   Peraton        job sitemap (all US), JSON-LD JobPosting
//   L3Harris       sitemap, JSON-LD JobPosting
//   GDIT           sitemap, JSON-LD JobPosting
//   EY             SuccessFactors sitemap, microdata job page
//   Wipro          SuccessFactors sitemap, microdata job page
//   Capgemini      SuccessFactors sitemap, microdata job page
//   NTT DATA       SuccessFactors search page, microdata job page
//
// robots.txt checked 2026-12-15: sitemaps, /search/ and job pages are open on
// all of them. The SuccessFactors sites disallow /services/, their JSON search
// API, so it is NOT used here even though it answers. HCLTech is left out for
// that reason: its job links don't say which country a job is in, so finding
// the US ones would mean reading all ~13,800 pages. Matlen Silver's job links
// redirect to its home page. EPAM and Slalom publish sitemaps too, but mostly
// for jobs abroad, with no country in the link.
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

const plain = (s) => words(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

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
      state: cityState ? code : null,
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

// ---------------------------------------------------------------- Experis

// "20261215T041149" -> ISO
const compactDate = (s) =>
  String(s || "").replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2}).*$/, "$1-$2-$3T$4:$5:$6Z");

const experis = {
  company: "Experis",
  // /en/job/420087/senior-business-analyst-
  list: () =>
    listSitemap("https://www.experis.com/sitemap.xml", (url) => {
      const m = url.match(/\/en\/job\/(\d+)\/([^/]+)/);
      return m && { id: `experis-${m[1]}`, title: words(m[2]) };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: (job, ld) => {
    // The city sits in streetAddress; the locality fields hold an unfilled
    // template ("[addressLocality]").
    const place = String([ld.jobLocation].flat()[0]?.address?.streetAddress || "").trim();
    return normalizeBoardJob({
      source: SOURCE, id: job.id, title: ld.title, company: "Experis",
      location: place.startsWith("[") ? "" : place, country: "United States",
      html: ld.description, employment: ld.employmentType, employmentFallback: "Contract",
      url: job.url, posted: compactDate(ld.datePosted),
      boilerplate: [/about manpowergroup[\s\S]*$/i],
    });
  },
};

// ---------------------------------------------------------------- Robert Half

const roberthalf = {
  company: "Robert Half",
  // /us/en/job/wall-nj/cyber-security-engineer/02760-0013545656-usen
  list: () =>
    listSitemap(
      "https://www.roberthalf.com/content/roberthalf.sitemap.us-external-job-details-sitemap.xml",
      (url) => {
        const m = url.match(/\/us\/en\/job\/([^/]+)\/([^/]+)\/([^/]+)$/);
        if (!m) return null;
        const at = m[1].match(/^(.+)-([a-z]{2})$/);
        const city = at && words(at[1]).replace(/\b[a-z]/g, (c) => c.toUpperCase());
        return {
          id: `roberthalf-${m[3]}`, ref: m[3], title: words(m[2]),
          location: at ? `${city}, ${at[2].toUpperCase()}` : "",
        };
      },
    ),
  // A closed job's link shows a list of similar jobs; only its own card counts.
  detail: async (job) => {
    const $ = cheerio.load(await getText(job.url));
    const card = $("rhcl-job-card").filter((_, el) => $(el).attr("job-id") === job.ref).first();
    const part = (name) => card.find(`[data-testid="job-details-${name}"]`).first().text().trim();
    const html = [part("description"), part("requirements")].filter(Boolean).join("<br>");
    const title = card.find('[slot="headline"]').first().text().trim();
    if (!html || !title) return null;
    // "Bloomington, MN onsite Permanent / Full Time 95000 - 130000 USD ..."
    const info = card.find('[slot="job-info"]').first().text().replace(/\s+/g, " ");
    return { title, html, info };
  },
  normalize: (job, d) =>
    normalizeBoardJob({
      source: SOURCE, id: job.id, title: d.title, company: "Robert Half",
      location: `${job.location}${/\bremote\b/i.test(d.info) ? " (Remote)" : /\bhybrid\b/i.test(d.info) ? " (Hybrid)" : ""}`,
      state: job.location.split(", ")[1], country: "United States", html: d.html,
      employment: /permanent/i.test(d.info) ? "Full Time" : "Contract",
      salary: Number(d.info.match(/(\d[\d,.]*)\s*-\s*\d/)?.[1].replace(/,/g, "")) || null,
      url: job.url, posted: d.info.match(/\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?/)?.[0],
    }),
};

// ---------------------------------------------------------------- System One

const systemone = {
  company: "System One",
  // /job/senior-data-engineer-information-technology-salt-lake-city-utah-381353/{guid}
  list: async () => {
    const index = await getText("https://jobs.systemone.com/sitemap.xml", "application/xml");
    const maps = [...index.matchAll(/<loc>\s*([^<\s]+)/g)].map((m) => m[1]);
    const jobs = new Map();
    let complete = maps.length > 0;
    for (const map of maps) {
      const part = await listSitemap(map, (url) => {
        const m = url.match(/\/job\/([^/]+)-(\d+)\/[0-9a-f-]+$/);
        // The link is title-category-place. Without the cut, every job in the
        // Information Technology category would pass the IT title filter.
        return m && { id: `systemone-${m[2]}`, title: words(m[1].split("-information-technology-")[0]) };
      });
      complete &&= part.complete;
      for (const job of part.jobs) jobs.set(job.id, job);
      await sleep(300);
    }
    return { jobs: [...jobs.values()], total: complete ? jobs.size : "?", complete };
  },
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: (job, ld) => {
    const a = [ld.jobLocation].flat()[0]?.address || {};
    return normalizeBoardJob({
      source: SOURCE, id: job.id, title: ld.title, company: "System One",
      location: [a.addressLocality, a.addressRegion].filter(Boolean).join(", "),
      state: a.addressRegion, country: "United States", html: ld.description,
      employment: ld.employmentType, employmentFallback: "Contract", salary: ldSalary(ld),
      url: job.url, posted: ld.datePosted,
    });
  },
};

// ---------------------------------------------------------------- Peraton

const peraton = {
  company: "Peraton",
  // /jobs/software-developer-herndon-virginia-173674-jobs--information-technology--
  // (/jobs-staging/ holds leftovers with no job on them.)
  list: () =>
    listSitemap("https://www.careers.peraton.com/sitemap.xml", (url) => {
      const m = url.match(/\.com\/jobs\/(.+)-(\d{5,})-jobs--/);
      if (!m || /-armed-forces-(?:europe|pacific|americas)$/.test(m[1])) return null; // bases abroad
      return { id: `peraton-${m[2]}`, title: words(m[1]), slug: m[1] };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: (job, ld) => {
    // The posting gives only the state; the city is in the link, after the title.
    const region = [ld.jobLocation].flat()[0]?.address?.addressRegion || "";
    const slug = plain(job.slug);
    const title = plain(cleanDescription(ld.title));
    const rest = slug.startsWith(title) ? slug.slice(title.length).trim() : "";
    const stateName = Object.keys(STATE_CODES).find((n) => STATE_CODES[n] === region);
    const city = stateName && rest.endsWith(` ${stateName}`)
      ? rest.slice(0, -stateName.length).trim().replace(/\b[a-z]/g, (c) => c.toUpperCase())
      : "";
    return normalizeBoardJob({
      source: SOURCE, id: job.id, title: ld.title, company: "Peraton",
      location: [city, region].filter(Boolean).join(", "), state: region,
      country: "United States", html: ld.description, employment: ld.employmentType,
      employmentFallback: "Full Time", salary: ldSalary(ld), url: job.url, posted: ld.datePosted,
    });
  },
};

// ---------------------------------------------------------------- L3Harris

// City, state and country all come from the posting's address.
const ldNormalize = (company) => (job, ld) => {
  const a = [ld.jobLocation].flat()[0]?.address || {};
  const country = a.addressCountry || "";
  const abroad = country && !/^(us|usa|united states.*)$/i.test(country);
  return normalizeBoardJob({
    source: SOURCE, id: job.id, title: ld.title, company,
    location: [a.addressLocality, a.addressRegion, abroad ? country : ""].filter(Boolean).join(", "),
    state: a.addressRegion, country, html: ld.description, employment: ld.employmentType,
    employmentFallback: "Full Time", salary: ldSalary(ld), url: job.url, posted: ld.datePosted,
  });
};

const l3harris = {
  company: "L3Harris",
  // /en/job/salt-lake-city/manufacturing-technician-b/4832/104639787376
  list: () =>
    listSitemap("https://careers.l3harris.com/sitemap.xml", (url) => {
      const m = url.match(/\/en\/job\/([^/]+)\/([^/]+)\/\d+\/(\d+)$/);
      return m && { id: `l3harris-${m[3]}`, title: words(m[2]) };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: ldNormalize("L3Harris"),
};

// ---------------------------------------------------------------- GDIT

const gdit = {
  // Also on Workday, which reaches fewer of them. Same stored name on purpose:
  // the website shows a job found on both once.
  company: "General Dynamics Information Technology",
  // /careers/job/4e2b17369/project-manager-tssci-wpolygraph/
  list: () =>
    listSitemap("https://www.gdit.com/sitemap.xml", (url) => {
      const m = url.match(/\/careers\/job\/([^/]+)\/([^/]+)\/?$/);
      return m && { id: `gdit-${m[1]}`, title: words(m[2]) };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: ldNormalize("General Dynamics Information Technology"),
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

const US_STATES = new Set(Object.values(STATE_CODES));

const ey = {
  company: "EY",
  // /ey/job/Chicago-SAP-IS-U-Billing-Senior-IL-60606/1449513433/
  list: () =>
    listSitemap("https://careers.ey.com/sitemap.xml", (url) => {
      const m = url.match(SF_JOB);
      const state = m?.[1].match(/-([A-Z]{2})-\d{5}$/)?.[1];
      // German and French links also end in two letters and five digits.
      if (!US_STATES.has(state)) return null;
      return { id: `ey-${m[2]}`, title: words(m[1]) };
    }),
  detail: sfDetail,
  normalize: sfNormalize("ey", "EY"),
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

// Separate hosts, so they run side by side; each is read one page at a time.
const run = () =>
  runBoards({
    source: SOURCE,
    sites: [apex, randstad, experis, roberthalf, systemone, peraton, l3harris, gdit, ey, wipro, capgemini, nttdata],
    parallel: true,
    dryRun: DRY_RUN,
  });

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  if (DRY_RUN) run().catch((e) => { console.error(e); process.exit(1); });
  else withRunLog(SOURCE, run);
}
