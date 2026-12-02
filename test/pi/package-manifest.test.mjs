/**
 * pi port P2.1 — package.json declares the pi package.
 *
 *   node --test test/pi/package-manifest.test.mjs
 *
 * Static manifest checks only. The packed-install check outside the source tree
 * needs pi/extension/index.ts, pi/bin/omb-pi and pi/agents, which later beads
 * create; it is not covered here.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const HOST_PROVIDED = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "typebox",
];

test("files ships pi/ and keeps every CC entry", () => {
  for (const f of [".claude-plugin", "agents", "skills", "hooks", "scripts", ".mcp.json", "pi"]) {
    assert.ok(pkg.files.includes(f), `files lacks ${f}`);
  }
});

test("pi manifest declares the OMB extension and packaged skills only", () => {
  assert.deepEqual(pkg.pi.extensions, ["./pi/extension/index.ts"]);
  assert.deepEqual(pkg.pi.skills, ["./pi/skills"]);
  assert.equal(pkg.pi.prompts, undefined, "no prompt-template discovery");
  assert.equal(pkg.pi.themes, undefined);
});

test("the isolated Supervisor entry is not a root extension", () => {
  const all = JSON.stringify(pkg.pi.extensions);
  assert.ok(!all.includes("supervisor"));
  assert.ok(!all.includes("runner"));
});

test("pi-subagents agent discovery is declared", () => {
  assert.deepEqual(pkg["pi-subagents"].agents, ["./pi/agents"]);
});

test("pi-subagents is pinned exactly; host-provided packages are not dependencies", () => {
  assert.equal(pkg.dependencies["pi-subagents"], "0.34.0");
  assert.deepEqual(pkg.bundleDependencies, ["pi-subagents"], "the pinned runner ships inside the tarball");
  for (const h of HOST_PROVIDED) assert.equal(pkg.dependencies[h], undefined, h);
});

test("every declared pi path is package-relative and inside the shipped dirs", () => {
  const paths = [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg["pi-subagents"].agents];
  for (const p of paths) {
    assert.ok(p.startsWith("./pi/") && !p.includes(".."), p);
  }
});

test("CC package behavior is unchanged", () => {
  assert.equal(pkg.scripts.test, "node test/run-all.mjs");
  assert.equal(pkg.scripts["test:pi"], "node test/pi/run.mjs");
  assert.equal(pkg.scripts.validate, "claude plugin validate --strict .");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.name, "oh-my-beads");
});
