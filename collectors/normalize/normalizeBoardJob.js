// Builds a jobs row for the collectors that run on lib/boardRun.js.
import { extractJobProfile } from "../processors/extractProfile.js";
import extractRoleFamily from "../../processors/roleFamilyExtractor.js";
import { parseLocation } from "../../processors/locationParser.js";

// The JSON-LD description is HTML with its tags escaped (&lt;p&gt;), so
// entities are decoded first and the tags stripped after.
export function cleanDescription(html = "") {
  return String(html)
    .replace(/&amp;(?=#?\w{2,8};)/g, "&") // escaped twice: &amp;nbsp;
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/<(br|\/p|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

// The most the other collectors store; the database has a hard size limit.
const MAX_DESCRIPTION = 5000;

export const STATE_CODES = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
  kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA",
  michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM",
  "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK",
  oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};
const US_CODES = new Set(Object.values(STATE_CODES));
const stateCode = (name) => {
  const s = String(name || "").trim();
  const code = /^[A-Z]{2}$/.test(s) ? s : STATE_CODES[s.toLowerCase()];
  return US_CODES.has(code) ? code : null;
};

// "CONTRACTOR" / ["FULL_TIME"] / '["CONTRACTOR","FULL_TIME"]' -> our labels
function employmentType(raw, fallback) {
  const s = String([raw].flat()[0] || "").toLowerCase();
  if (s.includes("contract")) return "Contract";
  if (s.includes("part")) return "Part Time";
  if (s.includes("intern")) return "Internship";
  if (s.includes("temp")) return "Temporary";
  return s ? "Full Time" : fallback;
}

/** baseSalary.value.minValue: an hourly or yearly number, often a string. */
export function ldSalary(ld) {
  const v = ld?.baseSalary?.value;
  const n = Number(v?.minValue ?? v?.value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {object} j { source, id, title, company, location, state, country,
 *   html, employment, employmentFallback, salary, url, posted, extraSkills,
 *   boilerplate }
 *   `boilerplate`: regexes for standing company text that would otherwise be
 *   read as part of the job (Capgemini's "capabilities in AI, generative AI"
 *   as a skill, NTT DATA's "many positions offer remote" as a remote job).
 *   It stays in the stored description; only the extraction skips it.
 */
export async function normalizeBoardJob(j) {
  const title = cleanDescription(j.title);
  const description = cleanDescription(j.html);
  const facts = (j.boilerplate || []).reduce((t, re) => t.replace(re, " "), description);
  const profile = await extractJobProfile(facts, { title });
  // The text-based role picks "frontend" from any mention of React; the
  // title is the better witness when it names a role at all.
  const titleFamily = extractRoleFamily(title);
  const skills = profile.skills_required?.length ? profile.skills_required : (j.extraSkills || []).slice(0, 15);
  const place = parseLocation(j.location || "");
  const isUs = /^(usa?|united states.*)$/i.test(String(j.country || place.country || "").trim());
  const posted = Date.parse(j.posted || "");

  return {
    title,
    company: j.company,
    location: j.location || "United States",
    employment_type: employmentType(j.employment, j.employmentFallback || "Full Time"),
    salary: j.salary ?? null,
    description: description.slice(0, MAX_DESCRIPTION),
    source: j.source,
    source_job_id: String(j.id),
    apply_url: j.url,
    posted_date: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
    skills,
    skills_required: skills,
    skills_preferred: profile.skills_preferred || [],
    role_family: titleFamily && titleFamily !== "other" ? titleFamily : profile.role_family,
    min_years: profile.min_years,
    // The site's own country and state beat what the text extractor infers.
    country: isUs ? "United States" : j.country || place.country || profile.country,
    state: stateCode(j.state) || stateCode(place.state) || profile.state,
    is_remote_us: profile.is_remote_us || (isUs && /\bremote\b/i.test(`${title} ${j.location || ""}`)),
    profile,
    match_score: 0,
    is_active: true,
    last_seen: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

const words = (slug) => String(slug || "").replace(/[-_]+/g, " ").trim();

/**
 * normalize() for sites whose JSON-LD gives a full address (city, state and
 * country), which is most of them.
 */
export const ldRow = (source, company, extra = {}) => (job, ld) => {
  const a = [ld.jobLocation].flat()[0]?.address || {};
  const text = (v) => (typeof v === "string" ? v : v?.name || "").trim();
  const city = text(a.addressLocality);
  let region = text(a.addressRegion).replace(/,\s*(?:US|USA)$/, ""); // Eightfold: "ID,US"
  let country = text(a.addressCountry);
  // Some sites stamp every job US ("Medellin, AN, US"): a two-letter region
  // that is no US state says otherwise.
  if (/^us/i.test(country) && /^[A-Z]{2}$/.test(region) && !US_CODES.has(region) && !["US", "PR"].includes(region)) {
    country = "International";
  }
  if (/^remote$/i.test(city) || region === "US") region = ""; // a placeholder state
  const abroad = country && !/^(us|usa|united states.*)$/i.test(country);
  return normalizeBoardJob({
    source, id: job.id, title: ld.title || job.title, company,
    // No address: fall back on the place in the link rather than assume the US.
    location:
      [city, region === city ? "" : region, abroad ? country : ""].filter(Boolean).join(", ") ||
      (country && !abroad ? "United States" : country) ||
      words(job.place).replace(/\b[a-z]/g, (c) => c.toUpperCase()),
    state: region, country, html: ld.description, employment: ld.employmentType,
    employmentFallback: "Full Time", salary: ldSalary(ld), url: job.url,
    posted: ld.datePosted, ...extra,
  });
};
