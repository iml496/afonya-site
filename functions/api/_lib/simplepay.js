// SimplePay API v2 signing helpers. Cloudflare Workers-compatible Web Crypto.
const encoder = new TextEncoder();

export async function simplePaySignature(secret, rawBody) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-384" }, false, ["sign"]
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function verifySimplePaySignature(secret, rawBody, supplied) {
  if (!secret || !supplied || supplied.length > 256) return false;
  const expected = await simplePaySignature(secret, rawBody);
  // Compare fixed-length byte arrays without an early exit.
  const a = encoder.encode(expected);
  const b = encoder.encode(supplied);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export function signedJson(body, signature) {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "signature": signature,
    },
  });
}
