import { verifyToken } from "./tokens.mjs";
import { canPerform } from "./policy.mjs";

export function authorizeRequest({ token, action, secret, nowMs, audit }) {
  const verified = verifyToken(token, secret, nowMs);
  if (!verified.ok) {
    audit?.record({ decision: "deny", reason: verified.reason });
    return { status: 401, reason: verified.reason };
  }
  if (!canPerform(verified.payload.role, action)) {
    audit?.record({ decision: "deny", reason: "forbidden", sub: verified.payload.sub });
    return { status: 403, reason: "forbidden" };
  }
  audit?.record({ decision: "allow", sub: verified.payload.sub, action });
  return { status: 200, user: verified.payload };
}
