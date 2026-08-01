import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";

const SECRET_PREFIX = "whsec_";
const SECRET_PATTERN = /^whsec_[A-Za-z0-9_-]{43}$/u;

export async function readProjectWebhookSigningKey(path: string): Promise<Buffer> {
  const encoded = (await readFile(path, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/u.test(encoded)) {
    throw new Error("Webhook signing key file must contain one base64url-encoded 32-byte key");
  }
  const key = Buffer.from(encoded, "base64url");
  if (key.byteLength !== 32 || key.toString("base64url") !== encoded) {
    throw new Error("Webhook signing key file must contain one canonical base64url-encoded 32-byte key");
  }
  return key;
}

export function deriveProjectWebhookSecret(
  signingKey: Uint8Array,
  tenantId: string,
  projectId: string,
  subscriptionId: string,
): string {
  if (signingKey.byteLength !== 32) throw new TypeError("Webhook signing key must contain 32 bytes");
  const secret = `${SECRET_PREFIX}${createHmac("sha256", signingKey)
    .update(`canvas-webhook-v1\0${tenantId}\0${projectId}\0${subscriptionId}`)
    .digest("base64url")}`;
  if (!SECRET_PATTERN.test(secret)) throw new Error("Derived webhook secret is malformed");
  return secret;
}

export function signProjectWebhookPayload(secret: string, signedAt: number, body: Uint8Array): string {
  if (!SECRET_PATTERN.test(secret)) throw new TypeError("Webhook secret is malformed");
  if (!Number.isSafeInteger(signedAt) || signedAt < 0) throw new TypeError("Webhook signedAt must be a non-negative integer");
  const signature = createHmac("sha256", secret)
    .update(String(signedAt))
    .update(".")
    .update(body)
    .digest("hex");
  return `v1=${signature}`;
}

export function verifyProjectWebhookSignature(
  secret: string,
  signedAt: number,
  body: Uint8Array,
  signature: string,
): boolean {
  const expected = Buffer.from(signProjectWebhookPayload(secret, signedAt, body));
  const actual = Buffer.from(signature);
  return expected.byteLength === actual.byteLength && timingSafeEqual(expected, actual);
}
