// How old a posting may be. The job table has a fixed size (see saveJobs.js),
// so an old posting is only worth its place while nothing newer needs it.
//
// scripts/makeRoom.js works out the cutoff at the start of a run and hands it
// to every collector as JOB_POSTED_CUTOFF. Without it, the limit is the age
// at which the website stops showing a job (MAX_POSTING_AGE_DAYS in the main
// repo's matching.service.js): older ones took up 1 place in 8 on 2026-12-22
// and no customer could see them.
export const MAX_POSTING_AGE_DAYS = Number(process.env.MAX_POSTING_AGE_DAYS || 180);

const DAY = 24 * 60 * 60 * 1000;

/** Postings dated before this moment (ms) are not kept. */
export function postedCutoff(now = Date.now()) {
  const oldest = now - MAX_POSTING_AGE_DAYS * DAY;
  const given = Date.parse(process.env.JOB_POSTED_CUTOFF || "");
  return Number.isNaN(given) ? oldest : Math.max(oldest, given);
}

/** True for a posting known to be too old. No date, or a bad one: not too old. */
export function isTooOld(postedDate, now = Date.now()) {
  if (postedDate === null || postedDate === undefined || postedDate === "") return false;
  const t = typeof postedDate === "number" ? postedDate : Date.parse(postedDate);
  return !Number.isNaN(t) && t < postedCutoff(now);
}
