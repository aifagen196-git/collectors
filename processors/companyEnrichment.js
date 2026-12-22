// processors/companyEnrichment.js
//
// Turns raw ATS board slugs into human display names.
//
// A live audit found 865 of 1,409 distinct company values (61%) were stored
// as the raw config slug — "scaleai", "planetlabs", "bellababyphotography" —
// because collectors pass the slug straight through as `company`. Those are
// what users actually see on a job card.
//
// Greenhouse exposes the real name on its board metadata endpoint
// (/v1/boards/{slug} -> {name}), verified: scaleai -> "Scale AI". Ashby and
// Lever leave the name out of their posting APIs, but the board's own page is
// titled with it: cwsc -> "Computer World Services". SmartRecruiters returns
// job.company.name. Anything else falls back to a deliberately conservative
// prettifier.
//
// Results are cached on disk: resolving 432 Greenhouse boards on every run
// would be 432 wasted requests a day.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiClient as httpClient } from "../utils/httpClient.js";
import withRetry from "./retry.js";
import normalizeCompany from "./companyNormalizer.js";
import { CACHE_DIR } from "./skipList.js";

const LEGACY_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.company-cache.json");
const DAY = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 30 * DAY; // names change very rarely
const UNRESOLVED_TTL_MS = 3 * DAY; // the board didn't answer; ask again soon

// One file per source: collectors run side by side, and with a shared file
// the last to finish would wipe out what the others had looked up.
const caches = new Map(); // source -> { "source:slug": { name, at, resolved } }
const fileOf = (source) => path.join(CACHE_DIR, `names-${source}.json`);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function loadCache(source) {
  if (!caches.has(source)) {
    let cache = readJson(fileOf(source));
    if (!cache) {
      const old = readJson(LEGACY_FILE) || {};
      cache = Object.fromEntries(Object.entries(old).filter(([k]) => k.startsWith(`${source}:`)));
    }
    caches.set(source, cache);
  }
  return caches.get(source);
}

/** Flush pending cache writes — call once at the end of a collector run. */
export function persistCompanyCache() {
  for (const [source, cache] of caches) {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(fileOf(source), JSON.stringify(cache));
    } catch (e) {
      console.error(`⚠ company cache write failed: ${e.message}`);
    }
  }
}

// Suffixes that are reliably their own word in a slug. Anything not on this
// list is left alone: blindly splitting "bellababyphotography" produces
// garbage, and a wrong display name is worse than an unstyled one.
const KNOWN_SUFFIXES = [
  // not "io": it made "alluxio" "Allux IO" and would do the same to "studio"
  "ai", "labs", "lab", "hq", "health", "bio", "tech", "soft", "works",
  "cloud", "data", "app", "apps", "systems", "robotics", "energy", "capital",
];

/** Conservative slug -> display name. Never invents word breaks it can't justify. */
export function prettifySlug(slug = "") {
  const s = String(slug).trim();
  if (!s) return "";
  // Already looks like a real name (has spaces or internal capitals).
  if (/\s/.test(s) || /[a-z][A-Z]/.test(s)) return normalizeCompany(s);

  const lower = s.toLowerCase();
  // "spear-ai" says itself where its words end.
  if (/[-_]/.test(lower)) {
    return lower
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => (/^(?:ai|io|hq|it|usa?|llc)$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
      .join(" ");
  }
  for (const suf of KNOWN_SUFFIXES) {
    if (lower.length > suf.length + 2 && lower.endsWith(suf)) {
      const stem = lower.slice(0, -suf.length);
      const suffix = suf === "ai" || suf === "hq"
        ? suf.toUpperCase()
        : suf[0].toUpperCase() + suf.slice(1);
      return `${stem[0].toUpperCase()}${stem.slice(1)} ${suffix}`;
    }
  }
  return lower[0].toUpperCase() + lower.slice(1);
}

// A board page's <title>, without the "Jobs" the ATS adds.
async function pageTitle(url) {
  const res = await withRetry(() => httpClient.get(url, { timeout: 15000 }), { maxRetries: 1 });
  const title = String(res.data).match(/<title>([^<]{1,120})<\/title>/i)?.[1] || "";
  const name = title
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+(?:jobs|careers)\s*$/i, "")
    .trim();
  // An error or empty page is titled with the ATS itself.
  return /^(?:jobs|careers|ashby|lever|not found|404.*)?$/i.test(name) ? null : name;
}

const RESOLVERS = {
  ashby: (slug) => pageTitle(`https://jobs.ashbyhq.com/${slug}`),
  lever: (slug) => pageTitle(`https://jobs.lever.co/${slug}`),

  async greenhouse(slug) {
    const res = await withRetry(
      () =>
        httpClient.get(`https://boards-api.greenhouse.io/v1/boards/${slug}`),
      { maxRetries: 1 },
    );
    return res.data?.name || null;
  },
};

/**
 * Resolve a board slug to a display name, using the ATS when it exposes one.
 * Always returns something usable — never throws, never returns empty.
 *
 * @param {string} slug
 * @param {string} source - "greenhouse" | "ashby" | ...
 * @returns {Promise<string>}
 */
export async function resolveCompanyName(slug, source) {
  const raw = String(slug || "").trim();
  if (!raw) return "";

  const c = loadCache(source);
  const key = `${source}:${raw.toLowerCase()}`;
  const hit = c[key];
  if (hit && Date.now() - hit.at < (hit.resolved ? CACHE_TTL_MS : UNRESOLVED_TTL_MS)) return hit.name;

  let name = null;
  const resolver = RESOLVERS[source];
  if (resolver) {
    try {
      name = await resolver(raw);
    } catch {
      name = null; // board gone or rate-limited — fall through to the slug
    }
  }

  // Couldn't ask just now: better the name from last month than a new one.
  if (!name && hit?.resolved) return hit.name;
  const display = normalizeCompany(name || "") || prettifySlug(raw);
  c[key] = { name: display, at: Date.now(), resolved: Boolean(name) };
  return display;
}

/** The name found for a board earlier, however long ago; null if never. */
export function knownCompanyName(slug, source) {
  const hit = loadCache(source)[`${source}:${String(slug || "").trim().toLowerCase()}`];
  return hit?.resolved ? hit.name : null;
}

/** Resolve many slugs, reusing the cache and writing it once at the end. */
export async function resolveCompanyNames(slugs, source, concurrency = 5) {
  const out = new Map();
  const list = [...new Set(slugs)];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, list.length) }, async () => {
      while (i < list.length) {
        const slug = list[i++];
        out.set(slug, await resolveCompanyName(slug, source));
      }
    }),
  );
  persistCompanyCache();
  return out;
}

export default resolveCompanyName;
