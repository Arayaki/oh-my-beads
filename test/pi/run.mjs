#!/usr/bin/env node
/**
 * Runner for the pi port's own tests. Recurses under test/pi/ so a file in a
 * subdirectory is actually run — `node --test test/pi/*.test.mjs` and the
 * default `test/run-all.mjs` both look only at the top of their directory.
 *
 * Not wired into `npm test`: test/run-all.mjs reads test/ non-recursively, so
 * nothing here is discovered by the default suite.
 *
 *   node test/pi/run.mjs                 every *.test.mjs under test/pi/ except test/pi/live/
 *   node test/pi/run.mjs live            only test/pi/live/ (the one way to run it)
 *   node test/pi/run.mjs <dir>           only test/pi/<dir>/
 *
 * A directory that contains no test file is a failure, not a pass: node --test
 * exits 0 when its glob matches nothing.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scope = process.argv[2] ? resolve(here, process.argv[2]) : here;
// Live tests run only when the scope is test/pi/live itself (or inside it).
const liveDir = join(here, "live");
const wantLive = scope === liveDir || scope.startsWith(liveDir + sep);

function collect(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    console.error(`test:pi: ${relative(here, dir) || "."} is not a directory under test/pi`);
    process.exit(1);
  }
  for (const name of entries) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (p === liveDir && !wantLive) continue;
      collect(p, out);
    }
    else if (name.endsWith(".test.mjs")) out.push(p);
  }
}

const files = [];
collect(scope, files);
files.sort();

if (files.length === 0) {
  console.error(`test:pi: no *.test.mjs under test/pi/${process.argv[2] ?? ""}`.trim());
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
