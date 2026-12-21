import test from "node:test";
import assert from "node:assert/strict";
import { simplePaySignature, verifySimplePaySignature, createSimplePaySession } from "../functions/api/_lib/simplepay.js";

const secret = "FxDa5w314kLlNseq2sKuVwaqZshZT5d6";
const body = '{"salt":"c1ca1d0e9fc2323b3dda7cf145e36f5e","merchant":"PUBLICTESTHUF","orderRef":"101010516348232058105","currency":"HUF","customerEmail":"sdktest@simplepay.com","language":"HU","sdkVersion":"SimplePayV2.1","methods":["CARD"],"total":"1000","timeout":"2025-07-08T14:30:11+00:00","url":"https://www.example.com/back"}';

test("SimplePay signature uses HMAC-SHA384 and Base64", async () => {
  const signature = await simplePaySignature(secret, body);
  assert.equal(signature, "OTbZKwcHBe5Hbx5GJisQbPj6CGECgSBJmPdZAxdYfAxqCR0C5CbD+6uWK9kzQ+nz");
  assert.equal(await verifySimplePaySignature(secret, body, signature), true);
  assert.equal(await verifySimplePaySignature(secret, body + " ", signature), false);
  assert.equal(await verifySimplePaySignature(secret, body, signature + "x"), false);
});

test("SimplePay start helper signs requests and verifies the signed response", async () => {
  const secret = "local-test-secret";
  let sent;
  const mockFetch = async (url, options) => {
    sent = { url, options };
    const responseBody = JSON.stringify({
      paymentUrl: "https://sandbox.simplepay.hu/pay/test-token",
      transactionId: "123456789",
    });
    const signature = await simplePaySignature(secret, responseBody);
    return new Response(responseBody, { status: 200, headers: { signature } });
  };
  const result = await createSimplePaySession({
    secret,
    merchant: "TESTMERCHANT",
    amountHuf: 42000,
    orderRef: "AFONYA-TEST-1",
    customerEmail: "test@example.com",
    billing: {
      name: "Teszt Vendég", country: "HU", city: "Budapest",
      zip: "1111", address: "Teszt utca 1.",
    },
    returnUrl: "https://afonyahaz.hu/payment/return",
    sandbox: true,
    fetchImpl: mockFetch,
  });
  assert.equal(sent.url, "https://sandbox.simplepay.hu/payment/v2/start");
  assert.equal(sent.options.headers["Content-Type"], "application/json");
  assert.equal(await verifySimplePaySignature(secret, sent.options.body, sent.options.headers.signature), true);
  assert.equal(JSON.parse(sent.options.body).total, "42000");
  assert.equal(result.transactionId, "123456789");
  assert.equal(result.paymentUrl, "https://sandbox.simplepay.hu/pay/test-token");
});

test("SimplePay start helper rejects a payment URL outside the expected environment", async () => {
  const secret = "local-test-secret";
  const mockFetch = async () => {
    const responseBody = JSON.stringify({
      paymentUrl: "https://example.com/fake-payment",
      transactionId: "123456789",
    });
    return new Response(responseBody, {
      status: 200,
      headers: { signature: await simplePaySignature(secret, responseBody) },
    });
  };
  await assert.rejects(() => createSimplePaySession({
    secret, merchant: "TESTMERCHANT", amountHuf: 1000,
    orderRef: "AFONYA-TEST-2", customerEmail: "test@example.com",
    billing: { name: "Teszt", country: "HU", city: "Budapest", zip: "1111", address: "Teszt utca 1." },
    returnUrl: "https://afonyahaz.hu/payment/return", sandbox: true, fetchImpl: mockFetch,
  }), /Unexpected SimplePay payment URL/);
});
