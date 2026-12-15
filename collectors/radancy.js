// collectors/radancy.js
//
// Career sites built by Radancy (TalentBrew): config/radancyCompanies.js.
// They share one shape: a sitemap.xml of /job/{city}/{title}/{org}/{id} links
// and a JSON-LD JobPosting on each job page. Their robots.txt closes
// /search-jobs/, so only the sitemap and job pages are read.
//
// RADANCY_DRY_RUN=1 lists, reads 3 pages per site and writes nothing.
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import companies from "./config/radancyCompanies.js";
import { runBoards, getText, jobPostingLd, listSitemap, words } from "./lib/boardRun.js";
import { ldRow } from "./normalize/normalizeBoardJob.js";

const SOURCE = "radancy";
const DRY_RUN = process.env.RADANCY_DRY_RUN === "1";

const sites = companies.map(({ company, host }) => ({
  company,
  // /job/city/title/org/id, with /en/ in front on multi-language sites.
  // Other languages repeat the same jobs.
  list: () =>
    listSitemap(`https://${host}/sitemap.xml`, (url) => {
      const m = new URL(url).pathname.match(/^\/(?:en\/)?job\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)\/?$/);
      return m && { id: `${m[3]}-${m[4]}`, title: words(m[2]), place: m[1] };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: ldRow(SOURCE, company),
}));

const run = () => runBoards({ source: SOURCE, sites, parallel: 8, dryRun: DRY_RUN });

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  if (DRY_RUN) run().catch((e) => { console.error(e); process.exit(1); });
  else withRunLog(SOURCE, run);
}
