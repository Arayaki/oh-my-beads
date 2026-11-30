#!/usr/bin/env node

/**
 * Run every test file in test/ as a parallel child process (the integrator owns this file).
 *
 * A test file is run-tests.mjs or any *.test.mjs. Each prints its own TOTAL line.
 * This runner prints a count per file (and how many tests it skipped: a `  SKIP <name>: <reason>` line) and a grand total, and exits 1 when any file
 * fails or crashes (non-zero exit, or no TOTAL line). Run one file alone: node test/<file>.
 *
 * Output of each file is buffered and printed whole when it ends, so lines do not interleave.
 * Pass --quiet to print only the summary for files that pass.
 */

import { spawn } from "child_process";
import { readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const dir = dirname(fileURLToPath(import.meta.url));
const quiet = process.argv.includes("--quiet");
const files = readdirSync(dir).filter((f) => f === "run-tests.mjs" || f.endsWith(".test.mjs")).sort();

function runFile(file) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(process.execPath, [join(dir, file)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (err) => resolve({ file, out: String(err), code: 1, ms: Date.now() - start }));
    child.on("close", (code, signal) => resolve({ file, out, code: code ?? (signal ? 1 : 0), signal, ms: Date.now() - start }));
  });
}

const t0 = Date.now();
const results = await Promise.all(files.map(runFile));

let total = 0, passed = 0, failed = 0, bad = 0, skipped = 0;
for (const r of results) {
  const m = /TOTAL: (\d+)\s+\|\s+PASSED: (\d+)\s+\|\s+FAILED: (\d+)/.exec(r.out);
  r.counts = m ? { total: +m[1], passed: +m[2], failed: +m[3] } : null;
  r.skipped = (r.out.match(/^\s+SKIP /gm) || []).length; // a test that did not run (no fence on this host, no br): not in TOTAL, counted here
  skipped += r.skipped;
  r.ok = r.code === 0 && !!r.counts && r.counts.failed === 0;
  if (r.counts) { total += r.counts.total; passed += r.counts.passed; failed += r.counts.failed; }
  if (!r.ok) bad++;
  if (!quiet || !r.ok) process.stdout.write(`\n##### ${r.file}\n${r.out}`);
}

console.log(`\n${"=".repeat(50)}`);
for (const r of results) {
  const c = r.counts ? `${r.counts.passed}/${r.counts.total} passed` : "no TOTAL line (crashed)";
  console.log(`  ${r.ok ? "ok  " : "FAIL"}  ${r.file.padEnd(24)} ${c.padEnd(22)} ${(r.ms / 1000).toFixed(1)}s${r.skipped ? `  (${r.skipped} skipped)` : ""}${r.ok ? "" : `  (exit ${r.code}${r.signal ? ", " + r.signal : ""})`}`);
}
console.log(`  TOTAL: ${total}  |  PASSED: ${passed}  |  FAILED: ${failed}  |  FILES: ${results.length} (${bad} bad)  |  SKIPPED: ${skipped}  |  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`${"=".repeat(50)}\n`);
process.exit(bad > 0 ? 1 : 0);
