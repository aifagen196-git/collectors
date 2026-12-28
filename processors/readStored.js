// processors/readStored.js
//
// Read every stored job of one source, a page at a time.
//
// Pages follow source_job_id, which the unique index (source, source_job_id)
// already holds in order, so a page costs one short index read. Ordering by
// id made the database read and sort all of the source's jobs for every page
// (1,067 ms against 57 ms, 2026-12-28); while three collectors were saving at
// once that ran into its time limit. The collector then knew none of its
// jobs: SmartRecruiters counted its 1,273 stored jobs as new in 4 of 18 runs,
// and Remote Landers stopped altogether on 2026-12-26.

import { getSupabase } from "../collectors/runtime.js";

const PAGE = 500;
const TRIES = 4;
const RETRY_MS = Number(process.env.STORED_RETRY_MS || 3000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {string} source
 * @param {string} columns - must include source_job_id
 * @param {(q: any) => any} [filter] - more conditions, e.g. q => q.eq("is_active", true)
 * @returns {Promise<object[]>}
 * @throws when a page can't be read after a few tries
 */
export async function readStored(source, columns, filter = (q) => q) {
  const sb = getSupabase();
  const rows = [];
  for (let last = null; ; last = rows.at(-1).source_job_id) {
    const page = async (attempt = 1) => {
      let q = filter(sb.from("jobs").select(columns).eq("source", source));
      if (last !== null) q = q.gt("source_job_id", last);
      const { data, error } = await q.order("source_job_id").limit(PAGE);
      if (!error) return data;
      if (attempt >= TRIES) throw new Error(error.message);
      await sleep(RETRY_MS * attempt);
      return page(attempt + 1);
    };
    const data = await page();
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}
