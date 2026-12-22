// Remembers job pages that were opened and turned out to be no use (abroad,
// not IT, too old, no posting on the page), so later runs don't open them
// again. Remote Landers alone re-read up to 300 such pages every run, six
// minutes of the schedule, and never got to the new ones behind them.
//
// Kept as small files in .collector-cache/, which the GitHub workflow carries
// from one run to the next. Losing them costs only the extra reading.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.collector-cache");
const DAY = 24 * 60 * 60 * 1000;
const lists = new Map();

/**
 * @param {string} source
 * @returns {{has(id: string): boolean, add(id: string, days?: number): void, size: number}}
 */
export function skipList(source) {
  if (lists.has(source)) return lists.get(source);
  const file = path.join(CACHE_DIR, `skip-${source}.json`);
  let until = {};
  try {
    until = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // first run, or an unreadable file: start empty
  }
  const today = Math.floor(Date.now() / DAY);
  for (const [id, day] of Object.entries(until)) if (!(day > today)) delete until[id];
  let dirty = false;

  const list = {
    has: (id) => Object.hasOwn(until, String(id)),
    add(id, days = 21) {
      until[String(id)] = today + days;
      dirty = true;
    },
    get size() {
      return Object.keys(until).length;
    },
  };
  process.on("exit", () => {
    if (!dirty) return;
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(until));
    } catch (err) {
      console.error(`⚠ couldn't save the skip list for ${source}: ${err.message}`);
    }
  });
  lists.set(source, list);
  return list;
}

export default skipList;
