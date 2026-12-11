// Runs collectors one after another, each in its own process, and keeps going
// when one crashes. The old `a && b && c` chain in package.json stopped at the
// first failure: when Authentic Jobs broke (2026-12-02), every run silently
// skipped the collectors after it. A summary of failures is printed at the
// end and the exit code is 1 if any failed, so the workflow still shows red.
//
//   node scripts/runSequence.mjs collectors/greenhouse.js collectors/ashby.js ...
import { spawn } from "node:child_process";

const files = process.argv.slice(2);
const failed = [];
const started = Date.now();

for (const file of files) {
  const t0 = Date.now();
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { stdio: "inherit" });
    child.on("exit", (c, signal) => resolve(signal ? 1 : c ?? 1));
    child.on("error", () => resolve(1));
  });
  if (code !== 0) {
    failed.push(file);
    console.error(`\n⛔ ${file} exited with code ${code} after ${Math.round((Date.now() - t0) / 1000)} s — continuing with the next collector\n`);
  }
}

const mins = Math.round((Date.now() - started) / 60000);
console.log(`\n==========================================`);
console.log(`Ran ${files.length} collectors in ${mins} min; ${failed.length} failed`);
for (const f of failed) console.log(`  ⛔ ${f}`);
console.log(`==========================================\n`);
process.exit(failed.length ? 1 : 0);
