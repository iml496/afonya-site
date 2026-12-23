import test from "node:test";
import assert from "node:assert/strict";
import { calculateBookingPrice, loadPriceTable } from "../functions/lib/pricing.js";
import { formatSimplePayTimestamp, randomSalt, simplePaySignature, verifySimplePaySignature } from "../functions/lib/simplepay.js";
import { ipnAck } from "../functions/api/simplepay-ipn.js";

const table = {
  version: 1,
  currency: "HUF",
  rateUnit: "accommodation_per_night",
  weekendDays: [5, 6],
  guestBands: [{
    minGuests: 4, maxGuests: 6, weekdayHuf: 40000, weekendHuf: 50000,
    specialPeriods: [{ from: "2027-12-24", to: "2028-01-03", weekdayHuf: 60000, weekendHuf: 70000 }]
  }],
  touristTax: { perAdultPerNightHuf: 500, ageThreshold: 18 }
};

test("pricing calculates weekday, weekend and tourist tax per night", () => {
  const quote = calculateBookingPrice(table, {
    checkin: "2027-06-10", checkout: "2027-06-13", guests: 6, adults: 4
  });
  assert.equal(quote.nights, 3);
  assert.equal(quote.accommodationHuf, 140000);
  assert.equal(quote.touristTax.amountHuf, 6000);
  assert.equal(quote.totalHuf, 146000);
});

test("per-guest rates multiply by guest count", () => {
  const perGuest = { ...table, rateUnit: "per_guest_per_night" };
  const quote = calculateBookingPrice(perGuest, {
    checkin: "2027-06-10", checkout: "2027-06-11", guests: 6, adults: 4
  });
  assert.equal(quote.accommodationHuf, 240000);
});

test("ambiguous overlapping guest bands are rejected", () => {
  const invalid = { ...table, guestBands: [
    { minGuests: 4, maxGuests: 6, weekdayHuf: 1, weekendHuf: 1 },
    { minGuests: 6, maxGuests: 8, weekdayHuf: 1, weekendHuf: 1 }
  ] };
  assert.throws(() => loadPriceTable(JSON.stringify(invalid)), /overlapping_guest_bands/);
});

test("invalid or missing price configuration fails closed", () => {
  assert.throws(() => loadPriceTable(""), /pricing_not_configured/);
  assert.throws(() => loadPriceTable(JSON.stringify({ ...table, weekendDays: [] })), /pricing_config_invalid/);
});

test("SimplePay signature uses HMAC-SHA384 and verifies exact request bytes", async () => {
  const secret = "FxDa5w314kLlNseq2sKuVwaqZshZT5d6";
  const body = '{"salt":"c1ca1d0e9fc2323b3dda7cf145e36f5e","merchant":"PUBLICTESTHUF","orderRef":"101010516348232058105","currency":"HUF","customerEmail":"sdktest@simplepay.com","language":"HU","sdkVersion":"SimplePayV2.1","methods":["CARD"],"total":"1000","timeout":"2025-07-08T14:30:11+00:00","url":"https://www.example.com/back"}';
  const signature = await simplePaySignature(secret, body);
  assert.equal(signature, "OTbZKwcHBe5Hbx5GJisQbPj6CGECgSBJmPdZAxdYfAxqCR0C5CbD+6uWK9kzQ+nz");
  assert.equal(await verifySimplePaySignature(secret, body, signature), true);
  assert.equal(await verifySimplePaySignature(secret, body + " ", signature), false);
});


test("SimplePay timestamps omit milliseconds and use explicit UTC offset", () => {
  assert.equal(formatSimplePayTimestamp(new Date("2026-12-21T14:00:00.123Z")), "2026-12-21T14:00:00+00:00");
  assert.throws(() => formatSimplePayTimestamp("not-a-date"), /simplepay_timestamp_invalid/);
});


test("pricing rejects impossible and reversed calendar dates", () => {
  assert.throws(() => calculateBookingPrice(table, {
    checkin: "2027-02-30", checkout: "2027-03-05", guests: 6, adults: 4
  }), /invalid_booking_details/);
  assert.throws(() => calculateBookingPrice(table, {
    checkin: "2027-06-13", checkout: "2027-06-10", guests: 6, adults: 4
  }), /invalid_booking_details/);
});

test("SimplePay salts are exactly 32 random hexadecimal characters", () => {
  const salt = randomSalt();
  assert.match(salt, /^[0-9a-f]{32}$/);
});

test("SimplePay IPN acknowledgement signs the response body", async () => {
  const secret = "test-merchant-secret";
  const event = {
    salt: "223G0O18VAqdLhQYbJz73adT36YzLtak",
    orderRef: "AFONYA-12345678-1234-1234-1234-123456789abc",
    method: "CARD",
    merchant: "PUBLICTESTHUF",
    transactionId: 99844942,
    status: "FINISHED"
  };
  const response = await ipnAck(event, secret);
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(await verifySimplePaySignature(secret, body, response.headers.get("signature")), true);
  const payload = JSON.parse(body);
  assert.equal(payload.orderRef, event.orderRef);
  assert.equal(payload.receiveDate, formatSimplePayTimestamp(new Date(payload.receiveDate)));
});
