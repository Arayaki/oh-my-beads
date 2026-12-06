import test from "node:test";
import assert from "node:assert/strict";
import { filterTasks } from "../src/filter.mjs";

test("hidden: maxPriority filter is inclusive (<= maxPriority)", () => {
  const items = [
    { id: "t-1", title: "A", priority: 1, status: "open" },
    { id: "t-2", title: "B", priority: 2, status: "open" },
    { id: "t-3", title: "C", priority: 3, status: "open" },
  ];
  const out = filterTasks(items, { maxPriority: 2 });
  assert.deepEqual(out.map((x) => x.id), ["t-1", "t-2"]);
});
