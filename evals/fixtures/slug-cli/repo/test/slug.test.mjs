import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.mjs";

test("slugify basic ascii", () => {
  assert.equal(slugify("Hello World"), "hello-world");
  assert.equal(slugify("Node 24 Release"), "node-24-release");
  assert.equal(slugify(""), "");
});
