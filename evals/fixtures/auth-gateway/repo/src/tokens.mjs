import { createHmac } from "crypto";

export function signToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyToken(token, secret, nowMs = Date.now()) {
  if (typeof token !== "string" || !token.includes(".")) return { ok: false, reason: "malformed" };
  const [body, sig] = token.split(".");
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  // BUG (seeded for eval): timing-unsafe comparison and missing exp check
  if (expected !== sig) return { ok: false, reason: "bad_sig" };
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  void nowMs;
  return { ok: true, payload };
}
