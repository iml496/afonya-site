# Checkout foundation

This branch is intentionally separate from production. Do not merge or deploy the checkout until the accommodation owner confirms the final rate table, tax treatment, SimplePay merchant account, invoice issuer details, and test credentials.

## Implemented in this foundation

- Server-side price-table validation and HUF quote calculation.
- Per-night weekday/weekend prices, guest-count bands, and special date ranges.
- Tourist-tax calculation as a separately itemized amount; the tax rate and age threshold must be explicitly configured, including an explicit zero rate if the owner confirms no tax applies.
- Checkout preview endpoint that checks the full iCal + D1 availability response and fails closed when any source is incomplete.
- SimplePay HMAC-SHA384 signing and signature verification helpers.
- Server-side checkout creation with a 15-minute D1 hold, billing-data persistence, immutable quote snapshot, and signed SimplePay start request.
- Signed SimplePay IPN handling, verified server-to-server query, idempotent event processing, and late-payment manual-review handling.
- A minimal checkout-status endpoint for the browser return page.

## Price configuration

Set the Cloudflare Pages secret/variable `BOOKING_PRICE_TABLE_JSON` only after the owner confirms the final table. JSON shape:

```json
{
  "version": 1,
  "currency": "HUF",
  "rateUnit": "accommodation_per_night",
  "weekendDays": [5, 6],
  "guestBands": [
    {
      "minGuests": 4,
      "maxGuests": 6,
      "weekdayHuf": 0,
      "weekendHuf": 0,
      "specialPeriods": [
        {
          "from": "2027-12-24",
          "to": "2028-01-03",
          "weekdayHuf": 0,
          "weekendHuf": 0
        }
      ]
    }
  ],
  "touristTax": {
    "perAdultPerNightHuf": 0,
    "ageThreshold": 18
  }
}
```

All rate values are integer HUF. Set `rateUnit` to `accommodation_per_night` if each band rate is the full accommodation price, or `per_guest_per_night` if it is charged per person. `weekendDays` uses JavaScript weekday numbers (0 Sunday through 6 Saturday), so the example [5, 6] means Friday and Saturday nights; confirm the correct days with the owner before setting this value. `specialPeriods.to` is exclusive. Add a band for every supported guest count; overlapping bands are rejected, and missing bands intentionally disable quotes instead of guessing. The checkout request must include the explicit adult count so tourist tax is not inferred.

The zero values above are schema placeholders, not actual prices. Do not configure or use them as live rates.

## Checkout preview

`POST /api/checkout-preview`

Request:
```json
{
  "checkin": "2027-06-10",
  "checkout": "2027-06-13",
  "guests": 6,
  "adults": 4
}
```

The response contains the accommodation amount, separately itemized tourist tax, total HUF, and a per-night breakdown. The endpoint does not create a booking or hold dates. A quote is indicative for five minutes; the final create-payment endpoint must recalculate the amount server-side and recheck availability immediately before creating a hold.

## SimplePay

- Start: `POST /payment/v2/start` on sandbox by default.
- Signature: Base64(HMAC-SHA384(secret, exact compact JSON request body)).
- Verify the signed response header before trusting `paymentUrl` or `transactionId`.
- Never treat the browser return URL as proof of payment. Only a verified IPN and/or a server-to-server query confirming the provider's final `FINISHED` state can confirm a booking.
- Keep merchant secrets in Cloudflare secrets, never in the repository or browser code.

Expected variables/secrets for the later integration:
- `SIMPLEPAY_ENV` = `sandbox` or `production` (production requires owner approval and live account)
- `SIMPLEPAY_MERCHANT`
- `SIMPLEPAY_SECRET`
- `PUBLIC_SITE_URL`

Configure the SimplePay IPN URL in the merchant dashboard as `https://<production-domain>/api/simplepay-ipn`. The IPN payload itself does not include amount/currency; the handler therefore verifies the signed IPN and then performs a signed detailed query before marking a payment as paid.

## Számlázz.hu

The final integration should use the Számla Agent API from the server only, with the Agent key stored as a Cloudflare secret. The invoice should be issued only once after a verified successful payment, with an idempotency guard in D1. Before enabling it, the owner/accountant must confirm the legal issuer, tax status, invoice type (advance/final invoice), accommodation service description, and whether the invoice is emailed by Számlázz.hu or by the site.

## Safety and rollout rules

1. Never accept a price or total supplied by the browser.
2. Never mark a booking confirmed based on a redirect query parameter.
3. Hold dates only after the server recalculates the quote and atomically checks for conflicts.
4. Expire unpaid holds after 15 minutes; release them from availability.
5. Deduplicate IPN notifications and make invoice creation idempotent.
6. Do not issue real invoices during testing. Use a Számlázz.hu test account.
7. Do not apply migration `0002_checkout_foundation.sql` to production until the matching payment workflow is complete and sandbox-tested.
