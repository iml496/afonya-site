const encoder = new TextEncoder();

export async function simplePaySignature(secret, body) {
  if (!secret || typeof body !== "string") throw new Error("simplepay_signature_config_missing");
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-384" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return bytesToBase64(new Uint8Array(signature));
}

export async function verifySimplePaySignature(secret, body, suppliedSignature) {
  if (!suppliedSignature) return false;
  const expected = await simplePaySignature(secret, body);
  const a = encoder.encode(expected);
  const b = encoder.encode(String(suppliedSignature).trim());
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function simplePayEndpoint(env, action = "start") {
  const host = env.SIMPLEPAY_ENV === "production" ? "https://secure.simplepay.hu" : "https://sandbox.simplepay.hu";
  const allowed = new Set(["start", "query"]);
  if (!allowed.has(action)) throw new Error("simplepay_action_not_allowed");
  return host + "/payment/v2/" + action;
}

export function randomSalt() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// SimplePay requires ISO-8601 timestamps without fractional seconds.
export function formatSimplePayTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("simplepay_timestamp_invalid");
  return date.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}
