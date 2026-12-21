import test from "node:test";
import assert from "node:assert/strict";
import { simplePaySignature, verifySimplePaySignature } from "../functions/api/_lib/simplepay.js";

const secret = "FxDa5w314kLlNseq2sKuVwaqZshZT5d6";
const body = '{"salt":"c1ca1d0e9fc2323b3dda7cf145e36f5e","merchant":"PUBLICTESTHUF","orderRef":"101010516348232058105","currency":"HUF","customerEmail":"sdktest@simplepay.com","language":"HU","sdkVersion":"SimplePayV2.1","methods":["CARD"],"total":"1000","timeout":"2025-07-08T14:30:11+00:00","url":"https://www.example.com/back"}';

test("SimplePay signature uses HMAC-SHA384 and Base64", async () => {
  const signature = await simplePaySignature(secret, body);
  assert.equal(signature, "OTbZKwcHBe5Hbx5GJisQbPj6CGECgSBJmPdZAxdYfAxqCR0C5CbD+6uWK9kzQ+nz");
  assert.equal(await verifySimplePaySignature(secret, body, signature), true);
  assert.equal(await verifySimplePaySignature(secret, body + " ", signature), false);
  assert.equal(await verifySimplePaySignature(secret, body, signature + "x"), false);
});
