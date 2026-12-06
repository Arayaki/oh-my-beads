import test from "node:test";
import assert from "node:assert/strict";
import { signToken } from "../src/tokens.mjs";
import { authorizeRequest } from "../src/router.mjs";
import { createAuditLog } from "../src/audit.mjs";

test("auth gateway allows valid editor write and blocks viewer delete", () => {
  const secret = "test-secret-key";
  const audit = createAuditLog();
  const editorTok = signToken({ sub: "u1", role: "editor" }, secret);
  const viewerTok = signToken({ sub: "u2", role: "viewer" }, secret);
  assert.equal(authorizeRequest({ token: editorTok, action: "write", secret, audit }).status, 200);
  assert.equal(authorizeRequest({ token: viewerTok, action: "delete", secret, audit }).status, 403);
  assert.equal(audit.list().length, 2);
});
