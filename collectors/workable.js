import fs from "node:fs";
import path from "node:path";
import axios from "axios";
import { runCollector } from "./runtime.js";
import { normalizeBasic } from "./normalize/normalizeBasic.js";
import { isUsJob } from "./lib/isUsJob.js";
import { isDomainJob } from "./lib/isDomainJob.js";
import targetDomains from "../config/targetDomains.js";
import { saveJobs, deactivateStale } from "../processors/saveJobs.js";
import { CACHE_DIR } from "../processors/skipList.js";

// Workable, through the public JSON feed behind jobs.workable.com (Workable's
// own job search across every company that hires with Workable):
//   GET https://jobs.workable.com/api/v1/jobs?query=..&location=United States
//       [&pageToken=..] -> {totalSize, nextPageToken, jobs: [{id, title,
//       description, requirementsSection, benefitsSection, url, location,
//       locations, created, company: {title}, employmentType, workplace}]}
// No key and no browser. This replaced a Playwright scraper of individual
// company boards (2026-11-10): that list had gone stale (5 of 251 boards had
// jobs) and the per-board API was rate-limiting us.
//
// The feed has a daily request quota: after ~380 pages in one day it answered
// 429 with Retry-After: 86400, and from 2026-12-17 on it refused our schedule's
// first request on every run. So each run asks for little and keeps what it
// gets:
//   1. New jobs: every search with day_range=NEW_DAYS, which is about a tenth
//      of the pages. Saved straight away.
//   2. Once every FULL_EVERY_HOURS, all open jobs, at most PAGE_BUDGET pages,
//      to confirm the stored ones. Only after a complete one are jobs hidden
//      that no search has returned for STALE_HOURS.
// A refusal stops the run and is reported as a failure, not as "0 jobs".

const API = "https://jobs.workable.com/api/v1/jobs";
const UA = "Mozilla/5.0 (compatible; JobCollectorBot/1.0)";
const DELAY_MS = Number(process.env.WORKABLE_DELAY_MS || 1500);
const PAGE_BUDGET = Number(process.env.WORKABLE_PAGE_BUDGET || 250); // 20 jobs a page
const MAX_PAGES = Math.ceil(PAGE_BUDGET / targetDomains.length);
const MAX_RETRY_WAIT_S = 60;
const NEW_DAYS = Number(process.env.WORKABLE_NEW_DAYS || 7);
const FULL_EVERY_HOURS = Number(process.env.WORKABLE_FULL_EVERY_HOURS || 20);
const STALE_HOURS = Number(process.env.WORKABLE_STALE_HOURS || 72);
const STATE_FILE = path.join(CACHE_DIR, "workable.json"); // { fullAt: ISO date }

class RateLimited extends Error {}

const stats = {
  searches: 0,
  pages: 0,
  listed: 0,
  offDomain: 0,
  nonUs: 0,
  processed: 0,
  saved: 0,
  deduped: 0,
  failed: 0,
};

const http = axios.create({ timeout: 30000, headers: { "User-Agent": UA } });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPage(params) {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await http.get(API, { params })).data;
    } catch (err) {
      if (err.response?.status === 429) {
        const waitS = Number(err.response.headers?.["retry-after"]) || 30 * (attempt + 1);
        if (waitS > MAX_RETRY_WAIT_S || attempt >= 1) {
          throw new RateLimited(`rate-limited (Retry-After ${waitS}s)`);
        }
        console.log(`   ⏳ rate-limited, waiting ${waitS}s`);
        await delay(waitS * 1000);
        continue;
      }
      throw err;
    }
  }
}

// Every job for one search, up to MAX_PAGES (results are sorted by
// relevance, so a capped search keeps its best matches).
async function searchAll(query, extra = {}) {
  const jobs = [];
  let pageToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await getPage({ query, location: "United States", ...extra, ...(pageToken ? { pageToken } : {}) });
    stats.pages++;
    jobs.push(...(data.jobs || []));
    pageToken = data.nextPageToken;
    if (!pageToken || !data.jobs?.length) return jobs;
    await delay(DELAY_MS);
  }
  console.log(`   ⚠ "${query}": stopped at ${MAX_PAGES} pages`);
  return jobs;
}

const locationOf = (job) =>
  (job.locations?.length
    ? job.locations
    : [[job.location?.city, job.location?.subregion, job.location?.countryName].filter(Boolean).join(", ")]
  )
    .filter(Boolean)
    .join(" / ");

// One pass over every search. `refused` says why the site stopped answering.
async function sweep(extra) {
  const byId = new Map();
  let complete = true;
  let refused = null;
  for (const query of targetDomains) {
    stats.searches++;
    let jobs;
    try {
      jobs = await searchAll(query, extra);
    } catch (err) {
      console.error(`❌ "${query}": ${err.response?.status || err.message}`);
      complete = false;
      if (err instanceof RateLimited || err.response?.status === 403) {
        refused = err.message;
        break;
      }
      continue;
    }
    console.log(`🔎 "${query}": ${jobs.length} jobs`);
    for (const j of jobs) byId.set(j.id, j);
    await delay(DELAY_MS);
  }
  stats.listed += byId.size;
  return { rows: await toRows(byId.values()), complete, refused };
}

async function toRows(jobs) {
  const rows = [];
  for (const job of jobs) {
    if (!isDomainJob(job.title)) {
      stats.offDomain++;
      continue;
    }
    const row = await normalizeBasic({
      source: "workable",
      id: job.id,
      title: job.title,
      company: job.company?.title || "",
      location: locationOf(job) || (job.workplace === "remote" ? "Remote, United States" : ""),
      descriptionHtml: [job.description, job.requirementsSection, job.benefitsSection].filter(Boolean).join("\n"),
      applyUrl: job.url,
      postedDate: job.created || undefined,
      employmentType: job.employmentType || "",
    });
    if (!row.company || !isUsJob(row)) {
      stats.nonUs++;
      continue;
    }
    stats.processed++;
    rows.push(row);
  }
  return rows;
}

// When every open job was last gone through. Lost with the cache, which only
// means one full pass early.
function lastFull() {
  try {
    return Date.parse(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")).fullAt) || 0;
  } catch {
    return 0;
  }
}

function rememberFull() {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ fullAt: new Date().toISOString() }));
  } catch (err) {
    console.error(`⚠ couldn't note the full pass: ${err.message}`);
  }
}

export default async function collectWorkableJobs() {
  console.log("\n==========================================");
  console.log("🚀 Workable Collector Started");
  console.log("==========================================\n");

  const isNew = await sweep({ day_range: NEW_DAYS });
  await saveJobs(isNew.rows, stats);
  let refused = isNew.refused;

  const fullAt = lastFull();
  if (!refused && Date.now() - fullAt >= FULL_EVERY_HOURS * 3600 * 1000) {
    const all = await sweep();
    await saveJobs(all.rows, stats);
    refused = all.refused;
    // A broad search can run past MAX_PAGES, so the results aren't always the
    // full set. Hide jobs no search has returned for STALE_HOURS instead of
    // ones missing from this run.
    if (all.complete) {
      rememberFull();
      await deactivateStale("workable", STALE_HOURS);
    } else {
      console.log("⏭ Skipping deactivation: a search failed");
    }
  }

  console.log("\n==========================================");
  console.log("✅ Workable Collector Finished");
  console.log("==========================================");
  console.table(stats);
  console.log("==========================================\n");

  return {
    saved: stats.saved,
    failed: stats.failed,
    problem: refused ? `Workable refused our requests: ${refused}. ${stats.saved} jobs were saved before that.` : undefined,
  };
}

runCollector(import.meta.url, collectWorkableJobs);
