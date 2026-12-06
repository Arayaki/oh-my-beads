import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.mjs";

test("hidden: strips diacritics and leading/trailing hyphens", () => {
  assert.equal(slugify("  Café Déjà Vu!  "), "cafe-deja-vu");
  assert.equal(slugify("---Hello---World---"), "hello-world");
  assert.equal(slugify("!!!"), "");
});
