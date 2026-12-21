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

export async function createSimplePaySession({
  secret, merchant, amountHuf, orderRef, customerEmail, billing,
  returnUrl, sandbox = true, fetchImpl = fetch,
}) {
  if (!secret || !merchant) throw new Error("SimplePay credentials are missing.");
  if (!Number.isSafeInteger(amountHuf) || amountHuf <= 0) throw new Error("Invalid payment amount.");
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(orderRef || "")) throw new Error("Invalid order reference.");
  if (!/^\\S+@\\S+\\.\\S+$/.test(customerEmail || "")) throw new Error("Invalid customer e-mail.");
  const redirect = new URL(returnUrl);
  if (redirect.protocol !== "https:") throw new Error("SimplePay return URL must use HTTPS.");
  for (const key of ["name", "country", "city", "zip", "address"]) {
    if (!billing?.[key] || String(billing[key]).trim().length > 160) {
      throw new Error("Missing or invalid billing field: " + key);
    }
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  const timeout = new Date(Date.now() + 15 * 60 * 1000).toISOString().replace(/\\.\\d{3}Z$/, "+00:00");
  const payload = {
    salt,
    merchant,
    orderRef,
    currency: "HUF",
    customerEmail,
    language: "HU",
    sdkVersion: "AfonyaVendegHaz/1.0",
    methods: ["CARD"],
    total: String(amountHuf),
    timeout,
    url: redirect.toString(),
    invoice: {
      name: String(billing.name),
      company: String(billing.company || ""),
      country: String(billing.country),
      state: String(billing.state || ""),
      city: String(billing.city),
      zip: String(billing.zip),
      address: String(billing.address),
      address2: String(billing.address2 || ""),
      phone: String(billing.phone || ""),
    },
  };
  const requestBody = JSON.stringify(payload);
  const apiUrl = sandbox
    ? "https://sandbox.simplepay.hu/payment/v2/start"
    : "https://secure.simplepay.hu/payment/v2/start";
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "signature": await simplePaySignature(secret, requestBody),
    },
    body: requestBody,
    signal: AbortSignal.timeout(12000),
  });
  const responseBody = await response.text();
  const responseSignature = response.headers.get("signature") || "";
  if (!(await verifySimplePaySignature(secret, responseBody, responseSignature))) {
    throw new Error("SimplePay response signature validation failed.");
  }
  if (!response.ok) throw new Error("SimplePay start request failed: HTTP " + response.status);

  let result;
  try { result = JSON.parse(responseBody); } catch { throw new Error("Invalid SimplePay response JSON."); }
  if (!result.paymentUrl || !result.transactionId) throw new Error("SimplePay response is missing paymentUrl or transactionId.");
  const paymentUrl = new URL(result.paymentUrl);
  const allowedHost = sandbox ? "sandbox.simplepay.hu" : "secure.simplepay.hu";
  if (paymentUrl.protocol !== "https:" || paymentUrl.hostname !== allowedHost) {
    throw new Error("Unexpected SimplePay payment URL.");
  }
  return {
    paymentUrl: paymentUrl.toString(),
    transactionId: String(result.transactionId),
    salt,
    timeout,
  };
}
