import test from "node:test";
import assert from "node:assert/strict";
import { createTaskStore } from "../src/store.mjs";
import { filterTasks } from "../src/filter.mjs";
import { formatTaskLine } from "../src/format.mjs";

test("task store basic lifecycle", () => {
  const s = createTaskStore();
  const a = s.add("Write docs", 1);
  assert.equal(a.id, "t-1");
  assert.equal(filterTasks(s.list(), { status: "open" }).length, 1);
  assert.equal(formatTaskLine(a), "[open] t-1 (P1): Write docs");
  assert.equal(s.close("t-1"), true);
});
