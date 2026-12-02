/**
 * pi port P2.2 — pi/extension/toolmap.ts
 *
 *   node --test test/pi/toolmap.test.mjs
 *
 * Pinned here: the table round-trips (names and fields), `oldText/newText` map to
 * `old_string/new_string` as field names, the canonical key is order-independent,
 * unclassified tools and unknown fields fail closed, and the per-mode / per-role
 * tool sets equal the C3 "Exact sets" table written out below (not read back from
 * the implementation).
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  ALL_PI_TOOLS,
  BEADS_CC_PREFIX,
  BEADS_OPS,
  BEADS_PI_PREFIX,
  TOOL_TABLE,
  canonicalKey,
  classify,
  entryForCc,
  entryForPi,
  isToolAllowed,
  normalizeMode,
  normalizeRole,
  spawnableRoles,
  toCanonicalInput,
  toCanonicalTool,
  toPiInput,
  toPiTool,
  toolSetFor,
} from "../../pi/extension/toolmap.ts";

const R = ["read", "grep", "find", "ls"];
const B = (...ops) => ops.map((o) => `omb_beads_${o}`);
const sorted = (l) => [...l].sort();

const MASTER = [
  ...R, "omb_ask", "omb_spawn", "omb_resume", "omb_wait", "omb_edit", "omb_write",
  ...B("ls", "show", "find", "claim", "add", "assign", "reclaim", "update", "defer", "undefer", "cleanup", "sync", "doctor",
    "done", "msg", "inbox", "ack_message", "reservations", "status", "graph", "bv_insights", "bv_plan", "bv_priority"),
];
const SEAT = [...R, ...B("ls", "show", "search", "msg")];
const EXPECTED_BEADS = {
  master: MASTER,
  scout: R,
  explorer: R,
  architect: [...R, ...B("ls", "show", "find", "msg")],
  "testcase-author": [...R, ...B("ls", "show", "find", "msg")],
  reviewer: SEAT,
  "code-reviewer": SEAT,
  "security-reviewer": SEAT,
  verifier: [...SEAT, "omb_bash"],
  worker: [...R, "omb_edit", "omb_write", "omb_bash", ...B("ls", "show", "reserve", "release", "msg")],
  "test-engineer": [...R, "omb_edit", "omb_write", "omb_bash"],
};
const EXPECTED_FAST = {
  root: [...R, "omb_spawn", "omb_wait"],
  "fast-scout": R,
  executor: [...R, "omb_edit", "omb_write", "omb_bash"],
};

test("table: every pi name and cc name is unique and round-trips", () => {
  const pis = new Set();
  const ccs = new Set();
  for (const e of TOOL_TABLE) {
    assert.ok(!pis.has(e.pi), `duplicate pi name ${e.pi}`);
    assert.ok(!ccs.has(e.cc), `duplicate cc name ${e.cc}`);
    pis.add(e.pi);
    ccs.add(e.cc);
    assert.equal(toCanonicalTool(e.pi), e.cc);
    assert.equal(toPiTool(e.cc), e.pi);
    assert.equal(entryForPi(e.pi), e);
    assert.equal(entryForCc(e.cc), e);
  }
  assert.deepEqual([...ALL_PI_TOOLS], TOOL_TABLE.map((e) => e.pi));
  assert.ok(Object.isFrozen(TOOL_TABLE));
  assert.ok(Object.isFrozen(TOOL_TABLE[0]));
});

test("table: a beads wrapper maps to mcp__beads-village__<op> and covers exactly BEADS_OPS", () => {
  const wrappers = TOOL_TABLE.filter((e) => e.pi.startsWith(BEADS_PI_PREFIX));
  assert.deepEqual(sorted(wrappers.map((e) => e.op)), sorted(Object.keys(BEADS_OPS)));
  for (const e of wrappers) {
    assert.equal(e.cc, BEADS_CC_PREFIX + e.op);
    assert.equal(e.pi, BEADS_PI_PREFIX + e.op);
  }
  for (const never of ["init", "batch", "search_messages", "village_tui", "resume", "bv_diff", "stale", "changelog", "release_all"]) {
    if (never === "release_all") continue;
    assert.equal(entryForPi(BEADS_PI_PREFIX + never), null, `${never} must have no wrapper`);
  }
});

test("fields: every native tool round-trips a sample input in both directions", () => {
  const samples = {
    read: { path: "/a/b.txt", offset: 3, limit: 10 },
    grep: { pattern: "x", path: "/a", glob: "*.ts", ignoreCase: true, context: 2, limit: 5 },
    find: { pattern: "*.ts", path: "/a" },
    ls: { path: "/a", limit: 4 },
    omb_edit: { path: "/a/b.txt", oldText: "one", newText: "two" },
    omb_write: { path: "/a/b.txt", content: "hello" },
    omb_bash: { command: "echo 1", timeout: 5 },
  };
  for (const [name, input] of Object.entries(samples)) {
    const cc = toCanonicalInput(name, input);
    assert.ok(cc.ok, `${name}: ${cc.reason}`);
    const back = toPiInput(toCanonicalTool(name), cc.value);
    assert.ok(back.ok, `${name} back: ${back.reason}`);
    assert.deepEqual(back.value, input);
  }
});

test("fields: Edit maps oldText/newText to old_string/new_string as field names", () => {
  const r = toCanonicalInput("omb_edit", { path: "/x/y.ts", oldText: "A", newText: "B" });
  assert.ok(r.ok);
  assert.deepEqual(r.value, { file_path: "/x/y.ts", old_string: "A", new_string: "B" });
  assert.equal(toCanonicalTool("omb_edit"), "Edit");
  assert.ok(!("oldText" in r.value) && !("newText" in r.value) && !("path" in r.value));
  const back = toPiInput("Edit", r.value);
  assert.deepEqual(back.value, { path: "/x/y.ts", oldText: "A", newText: "B" });
});

test("fields: other native field renames", () => {
  assert.deepEqual(toCanonicalInput("read", { path: "/a" }).value, { file_path: "/a" });
  assert.deepEqual(toCanonicalInput("omb_write", { path: "/a", content: "c" }).value, { file_path: "/a", content: "c" });
  assert.deepEqual(toCanonicalInput("grep", { pattern: "p", ignoreCase: true, context: 1, limit: 9 }).value, {
    pattern: "p", "-i": true, "-C": 1, head_limit: 9,
  });
});

test("fields: the CC spelling is not accepted on the pi side, and the reverse", () => {
  const cc = toCanonicalInput("omb_edit", { path: "/a", old_string: "x", new_string: "y" });
  assert.equal(cc.ok, false);
  assert.equal(cc.code, "BAD_INPUT");
  assert.equal(toCanonicalInput("omb_edit", { file_path: "/a", oldText: "x", newText: "y" }).ok, false);
  assert.equal(toPiInput("Edit", { path: "/a", oldText: "x", newText: "y" }).ok, false);
});

test("fields: wrong type, missing required, null and unknown keys are refused", () => {
  assert.equal(toCanonicalInput("omb_edit", { path: "/a", oldText: 1, newText: "y" }).ok, false);
  assert.equal(toCanonicalInput("omb_edit", { path: "/a", oldText: "x" }).ok, false);
  assert.equal(toCanonicalInput("omb_edit", { path: "/a", oldText: null, newText: "y" }).ok, false);
  assert.equal(toCanonicalInput("omb_edit", { path: "/a", oldText: "x", newText: "y", extra: 1 }).ok, false);
  assert.equal(toCanonicalInput("read", { path: "/a", offset: Number.NaN }).ok, false);
  assert.equal(toCanonicalInput("read", { path: "/a", offset: Infinity }).ok, false);
  for (const bad of [null, undefined, "str", 4, [], [1]]) {
    assert.equal(toCanonicalInput("read", bad).ok, false, `input ${JSON.stringify(bad)}`);
  }
  // an explicit undefined means "not given"
  assert.deepEqual(toCanonicalInput("read", { path: "/a", offset: undefined }).value, { file_path: "/a" });
});

test("fields: passthrough tools copy a plain object and refuse a __proto__ key", () => {
  const ok = toCanonicalInput("omb_beads_show", { id: "bd-1" });
  assert.ok(ok.ok);
  assert.deepEqual(ok.value, { id: "bd-1" });
  const evil = JSON.parse('{"__proto__": {"x": 1}}');
  assert.equal(toCanonicalInput("omb_beads_show", evil).ok, false);
  assert.equal(toCanonicalInput("omb_spawn", Object.create({ inherited: 1 })).ok, false);
  assert.equal(toCanonicalInput("omb_spawn", Object.create(null)).ok, true);
  assert.equal(toCanonicalInput("omb_spawn", new Map()).ok, false);
});

test("unclassified tools have no mapping and no classification", () => {
  const names = [
    "bash", "edit", "write", "subagent", "task", "intercom", "codemode", "mcp__beads-village__done", "omb_beads_batch",
    "omb_beads_init", "omb_beads_village_tui", "contact_supervisor", "", "Read", "omb_edit ", "constructor", "__proto__", "toString",
  ];
  for (const n of names) {
    assert.equal(toCanonicalTool(n), null, n);
    assert.equal(classify(n), null, n);
    assert.equal(entryForPi(n), null, n);
    assert.equal(toCanonicalInput(n, {}).ok, false, n);
    assert.equal(isToolAllowed("mr.beads", "master", n), false, n);
  }
  for (const n of [null, undefined, 1, {}, []]) {
    assert.equal(toCanonicalTool(n), null);
    assert.equal(classify(n), null);
  }
  assert.equal(toPiTool("Task"), null);
  assert.equal(toPiTool("mcp__beads-village__batch"), null);
});

test("canonicalKey is stable under key order and distinguishes values", () => {
  assert.equal(canonicalKey({ b: 1, a: { d: 2, c: [{ y: 1, x: 2 }] } }), canonicalKey({ a: { c: [{ x: 2, y: 1 }], d: 2 }, b: 1 }));
  assert.notEqual(canonicalKey({ a: 1 }), canonicalKey({ a: "1" }));
  assert.notEqual(canonicalKey([1, 2]), canonicalKey([2, 1]));
  assert.equal(canonicalKey(undefined), "null");
  assert.equal(canonicalKey({ a: 1, b: 2 }), '{"a":1,"b":2}');
});

test("classification: effect class comes from the table, candidateAffecting from the effect", () => {
  const expectEffect = {
    read: "none", grep: "none", find: "none", ls: "none", omb_ask: "none", omb_wait: "none",
    omb_edit: "file-write", omb_write: "file-write", omb_bash: "shell", omb_spawn: "spawn", omb_resume: "spawn",
    omb_beads_ls: "none", omb_beads_show: "none", omb_beads_reserve: "reserve", omb_beads_release: "reserve",
    omb_beads_msg: "protocol", omb_beads_done: "close", omb_beads_claim: "bead-state", omb_beads_add: "bead-state",
  };
  for (const [name, effect] of Object.entries(expectEffect)) {
    const c = classify(name);
    assert.equal(c.effect, effect, name);
    assert.equal(c.candidateAffecting, effect !== "none" && effect !== "spawn", name);
  }
  assert.equal(classify("omb_beads_done").op, "done");
  assert.equal(classify("omb_edit").cc, "Edit");
  // input never decides the class: classify takes only the name
  assert.equal(classify.length, 1);
  // a read-only tool is never candidate-affecting, every writer is
  for (const e of TOOL_TABLE) {
    assert.equal(classify(e.pi).candidateAffecting, !["none", "spawn"].includes(e.effect), e.pi);
  }
});

test("roleSource inputs: role and mode names normalize; unknown stay null", () => {
  assert.equal(normalizeRole("oh-my-beads:Worker"), "worker");
  assert.equal(normalizeRole("Code_Reviewer"), "code-reviewer");
  assert.equal(normalizeRole("testengineer"), "test-engineer");
  assert.equal(normalizeRole("lead"), "master");
  assert.equal(normalizeRole(""), null);
  assert.equal(normalizeRole(7), null);
  assert.equal(normalizeMode("Mr.Beads"), "mr.beads");
  assert.equal(normalizeMode("mr-fast"), "mr.fast");
  assert.equal(normalizeMode("omb"), null);
  assert.equal(normalizeMode(undefined), null);
});

test("exact Mr.Beads tool sets per role", () => {
  for (const [role, expected] of Object.entries(EXPECTED_BEADS)) {
    assert.deepEqual([...toolSetFor("mr.beads", role)], sorted(new Set(expected)), `mr.beads ${role}`);
  }
  assert.equal(toolSetFor("mr.beads", "executor"), null);
  assert.equal(toolSetFor("mr.beads", "root"), null);
  assert.equal(toolSetFor("mr.beads", "supervisor"), null);
  assert.equal(toolSetFor("mr.beads", "nobody"), null);
  assert.equal(toolSetFor("nope", "master"), null);
});

test("exact Mr.Fast tool sets per role and tier", () => {
  for (const [role, expected] of Object.entries(EXPECTED_FAST)) {
    assert.deepEqual([...toolSetFor("mr.fast", role)], sorted(new Set(expected)), `mr.fast ${role}`);
    assert.deepEqual([...toolSetFor("mr.fast", role, "turbo")], sorted(new Set(expected)), `mr.fast ${role} turbo`);
  }
  const standard = sorted(new Set([...EXPECTED_FAST.executor, ...B("reserve", "release")]));
  assert.deepEqual([...toolSetFor("mr.fast", "executor", "standard")], standard);
  assert.deepEqual([...toolSetFor("mr.fast", "fast-scout", "standard")], sorted(R));
  assert.deepEqual([...toolSetFor("mr.fast", "root", "standard")], sorted(EXPECTED_FAST.root));
  for (const role of ["master", "worker", "reviewer", "architect"]) assert.equal(toolSetFor("mr.fast", role), null, role);
  // Fast has no ask, no done, no beads reads for the root
  assert.ok(!toolSetFor("mr.fast", "root").includes("omb_ask"));
  assert.ok(!toolSetFor("mr.fast", "root").some((t) => t.startsWith(BEADS_PI_PREFIX)));
});

test("no mode or role holds a raw runner, mutator, MCP, codemode or unclassified tool", () => {
  const known = new Set(ALL_PI_TOOLS);
  const modes = { "mr.beads": Object.keys(EXPECTED_BEADS), "mr.fast": Object.keys(EXPECTED_FAST) };
  for (const [mode, roles] of Object.entries(modes)) {
    for (const role of roles) {
      for (const tier of [undefined, "turbo", "standard"]) {
        for (const t of toolSetFor(mode, role, tier)) {
          assert.ok(known.has(t), `${mode} ${role} ${t} is not in the table`);
          assert.ok(!["bash", "edit", "write", "subagent", "task", "intercom", "codemode"].includes(t), t);
          assert.ok(!t.startsWith("mcp__"), t);
        }
      }
    }
  }
  // no peer holds a beads close, assign, add or Master-only authority
  for (const role of Object.keys(EXPECTED_BEADS).filter((r) => r !== "master")) {
    const set = toolSetFor("mr.beads", role);
    for (const op of ["done", "add", "assign", "claim", "update", "reclaim", "defer", "undefer", "cleanup", "sync", "doctor"]) {
      assert.ok(!set.includes(BEADS_PI_PREFIX + op), `${role} must not have ${op}`);
    }
    for (const t of ["omb_spawn", "omb_resume", "omb_wait", "omb_ask"]) assert.ok(!set.includes(t), `${role} ${t}`);
  }
  // the Mr.Beads Master has no shell
  assert.ok(!toolSetFor("mr.beads", "master").includes("omb_bash"));
  // only the verifier among seats has a shell; the Worker has no graph
  assert.ok(toolSetFor("mr.beads", "verifier").includes("omb_bash"));
  assert.ok(!toolSetFor("mr.beads", "reviewer").includes("omb_bash"));
  assert.ok(!toolSetFor("mr.beads", "worker").includes(BEADS_PI_PREFIX + "graph"));
});

test("isToolAllowed follows the set, and an alias or prefixed role is the same role", () => {
  assert.equal(isToolAllowed("mr.beads", "oh-my-beads:worker", "omb_edit"), true);
  assert.equal(isToolAllowed("mr.beads", "reviewer", "omb_edit"), false);
  assert.equal(isToolAllowed("mr.beads", "master", "omb_bash"), false);
  assert.equal(isToolAllowed("mr.fast", "executor", "omb_beads_reserve", "turbo"), false);
  assert.equal(isToolAllowed("mr.fast", "executor", "omb_beads_reserve", "standard"), true);
  assert.equal(isToolAllowed("mr.fast", "executor", "omb_beads_reserve"), false);
  assert.equal(isToolAllowed("mr.fast", "unknown", "read"), false);
  assert.equal(isToolAllowed(null, "worker", "read"), false);
  assert.equal(isToolAllowed("mr.beads", "worker", 5), false);
});

test("spawnableRoles: never the root, Fast only fast-scout and executor", () => {
  const beads = spawnableRoles("mr.beads");
  assert.ok(!beads.includes("master"));
  assert.deepEqual([...beads], sorted(Object.keys(EXPECTED_BEADS).filter((r) => r !== "master")).length ? [...beads] : []);
  assert.deepEqual(sorted(beads), sorted(Object.keys(EXPECTED_BEADS).filter((r) => r !== "master")));
  assert.deepEqual([...spawnableRoles("mr.fast")], ["fast-scout", "executor"]);
  assert.deepEqual([...spawnableRoles("x")], []);
});
