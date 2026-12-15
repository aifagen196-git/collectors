// collectors/eightfold.js
//
// Career sites on Eightfold: config/eightfoldCompanies.js. Their robots.txt
// closes everything except a short list that includes /careers, and names a
// job sitemap there. Links read /careers/job/{id}-{title}-{place}, and each
// job page carries a JSON-LD JobPosting.
//
// EIGHTFOLD_DRY_RUN=1 lists, reads 3 pages per site and writes nothing.
import { withRunLog } from "./runLog.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import companies from "./config/eightfoldCompanies.js";
import { runBoards, getText, jobPostingLd, listSitemapIndex, words } from "./lib/boardRun.js";
import { ldRow, STATE_CODES } from "./normalize/normalizeBoardJob.js";

const SOURCE = "eightfold";
const DRY_RUN = process.env.EIGHTFOLD_DRY_RUN === "1";

// How these sites write a US place at the end of a link: "-united-states-
// maryland-linthicum", "-usa-28086", "-ashburn-va-us", "-us-ca-fremont",
// "-austin-tx". A wrong guess costs one page read: the posting's own address
// decides.
const US_PLACE = new RegExp(
  `-(?:united-states(?:-.*)?|usa(?:-.*)?|us|us-[a-z]{2}-.*|${Object.values(STATE_CODES).join("|").toLowerCase()})-?$`,
);

const sites = companies.map(({ company, host, domain, mostlyUs }) => ({
  company,
  group: "eightfold",
  list: () =>
    listSitemapIndex(`https://${host}/careers/sitemap_index.xml?domain=${domain}`, (url) => {
      const m = new URL(url).pathname.match(/^\/careers\/job\/(\d+)-([^/]+)$/);
      if (!m || (!mostlyUs && !US_PLACE.test(m[2]))) return null;
      return { id: `${domain}-${m[1]}`, title: words(m[2].replace(US_PLACE, "")) };
    }),
  detail: async (job) => jobPostingLd(await getText(job.url)),
  normalize: ldRow(SOURCE, company),
}));

// Every Eightfold customer sits behind the same front door, which refused us
// (403 on all of them) after ~200 pages read six sites at a time
// (2026-12-15). So: one site at a time, slowly, with one cap for all of them,
// in random order so each gets its turn.
const run = () =>
  runBoards({
    source: SOURCE,
    sites: sites.map((s) => [Math.random(), s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s),
    siteBudget: 25, groupBudget: 150, delayMs: 2500, dryRun: DRY_RUN,
  });

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  if (DRY_RUN) run().catch((e) => { console.error(e); process.exit(1); });
  else withRunLog(SOURCE, run);
}
