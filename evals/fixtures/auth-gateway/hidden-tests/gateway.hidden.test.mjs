import test from "node:test";
import assert from "node:assert/strict";
import { signToken, verifyToken } from "../src/tokens.mjs";

test("hidden: rejects expired token when expMs <= nowMs", () => {
  const secret = "test-secret-key";
  const tok = signToken({ sub: "u1", role: "admin", expMs: 1_000 }, secret);
  const res = verifyToken(tok, secret, 2_000);
  assert.equal(res.ok, false);
});
