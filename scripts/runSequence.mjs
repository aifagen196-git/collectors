// Runs collectors, each in its own process, a few side by side, and keeps
// going when one crashes. The old `a && b && c` chain in package.json stopped
// at the first failure: when Authentic Jobs broke (2026-12-02), every run
// silently skipped the collectors after it. A summary is printed at the end
// and the exit code is 1 if any failed, so the workflow still shows red.
//
//   node scripts/runSequence.mjs collectors/greenhouse.js collectors/ashby.js ...
//
// Settings for one collector go after a "?": "collectors/workday.js?WORKDAY_PART=1/2".
// "?OPTIONAL=1" marks one whose failure shouldn't turn the run red (sources
// that need an account we may not have).
//
// COLLECTOR_LANES    how many run at once (3). They read different sites, so
//                    no site sees more traffic; the limit is our database.
// COLLECTOR_MINUTES  a collector still running after this long is stopped
//                    (45), so one stuck site can't use up the whole run.
// SKIP_MAKE_ROOM=1   don't make room for new jobs first.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { makeRoom } from "./makeRoom.js";

const jobs = process.argv.slice(2).map((arg) => {
  const [file, query = ""] = arg.split("?");
  const env = Object.fromEntries(new URLSearchParams(query));
  const { OPTIONAL, ...rest } = env;
  const label = Object.values(rest).join(" ");
  return { file, env: rest, optional: OPTIONAL === "1", name: path.basename(file, ".js") + (label ? ` ${label}` : "") };
});
const LANES = Math.max(1, Number(process.env.COLLECTOR_LANES || 3));
const MAX_MS = Number(process.env.COLLECTOR_MINUTES || 45) * 60 * 1000;
const started = Date.now();
const results = [];

if (!process.env.SKIP_MAKE_ROOM && !process.env.JOB_POSTED_CUTOFF) {
  try {
    const cutoff = await makeRoom();
    process.env.JOB_POSTED_CUTOFF = cutoff;
    // The workflow's later steps (Workday, the sources with a key) need it too.
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `JOB_POSTED_CUTOFF=${cutoff}\n`);
  } catch (err) {
    console.error(`⚠ couldn't make room (${err.message}); new jobs get only the places that are free`);
  }
}

function runOne({ file, env, optional, name }) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    let timedOut = false;
    let kill;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
    }, MAX_MS);
    // Lines from different collectors mix, so each says whose it is.
    for (const out of [child.stdout, child.stderr]) {
      createInterface({ input: out }).on("line", (line) => line.trim() && console.log(`[${name}] ${line}`));
    }
    let ended = false;
    const end = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      clearTimeout(kill);
      const secs = Math.round((Date.now() - t0) / 1000);
      results.push({ name, code, secs, timedOut, optional });
      if (timedOut) console.error(`⛔ [${name}] stopped after ${Math.round(secs / 60)} min: it was still running`);
      else if (code !== 0) console.error(`⛔ [${name}] exited with code ${code} after ${secs} s; the others continue`);
      else console.log(`🏁 [${name}] done in ${secs} s`);
      resolve();
    };
    child.on("close", (code, signal) => end(signal ? 1 : (code ?? 1)));
    child.on("error", (err) => {
      console.error(`[${name}] ${err.message}`);
      end(1);
    });
  });
}

const waiting = [...jobs];
await Promise.all(
  Array.from({ length: Math.min(LANES, jobs.length) }, async () => {
    while (waiting.length) await runOne(waiting.shift());
  }),
);

const failed = results.filter((r) => r.code !== 0 || r.timedOut);
console.log(`\n==========================================`);
console.log(`Ran ${jobs.length} collectors in ${Math.round((Date.now() - started) / 60000)} min; ${failed.length} failed`);
for (const r of failed) console.log(`  ⛔ ${r.name}${r.timedOut ? " (took too long)" : ""}`);
console.log("Slowest:");
for (const r of [...results].sort((a, b) => b.secs - a.secs).slice(0, 8)) {
  console.log(`  ${String(Math.round(r.secs / 60)).padStart(3)} min  ${r.name}`);
}
console.log(`==========================================\n`);
process.exitCode = failed.some((r) => !r.optional) ? 1 : 0;
