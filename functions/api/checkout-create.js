import { loadAvailability } from "./availability.js";
import { calculateBookingPrice, loadPriceTable } from "../lib/pricing.js";
import { formatSimplePayTimestamp, randomSalt, simplePayEndpoint, simplePaySignature, verifySimplePaySignature } from "../lib/simplepay.js";

const MAX_GUESTS = 12;
const MIN_NIGHTS = 2;
const MAX_NIGHTS = 14;
const HOLD_MINUTES = 15;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function onRequestPost({ request, env }) {
  if (!env.BOOKINGS || !env.SIMPLEPAY_MERCHANT || !env.SIMPLEPAY_SECRET || !env.PUBLIC_SITE_URL) {
    return json({ ok: false, error: "Az online fizetés még nincs teljesen beállítva." }, 503);
  }

  let data;
  try { data = await request.json(); } catch { return json({ ok: false, error: "Hibás kérés." }, 400); }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return json({ ok: false, error: "Hibás kérés." }, 400);
  }

  const { checkin, checkout } = data;
  const guests = Number(data.guests);
  const adults = Number(data.adults);
  const billing = validateBilling(data.billing);
  if (!billing) return json({ ok: false, error: "Kérjük, ellenőrizze a számlázási adatokat." }, 400);
  if (!DATE_RE.test(checkin || "") || !DATE_RE.test(checkout || "") ||
      !validDate(checkin) || !validDate(checkout) ||
      !Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS ||
      !Number.isInteger(adults) || adults < 0 || adults > guests) {
    return json({ ok: false, error: "Kérjük, ellenőrizze a dátumokat és a vendégek számát." }, 400);
  }

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  const nights = Math.round((Date.parse(checkout + "T00:00:00Z") - Date.parse(checkin + "T00:00:00Z")) / 86400000);
  if (checkin < today || checkin === today || nights < MIN_NIGHTS || nights > MAX_NIGHTS) {
    return json({ ok: false, error: "A megadott időpont nem foglalható." }, 400);
  }

  let price;
  try {
    price = calculateBookingPrice(loadPriceTable(env.BOOKING_PRICE_TABLE_JSON), {
      checkin, checkout, guests, adults,
    });
  } catch (error) {
    console.error("Checkout pricing unavailable", error.message);
    return json({ ok: false, error: "Az árkalkuláció még nincs beállítva." }, 503);
  }

  let calendar;
  try {
    const availability = await loadAvailability(env);
    calendar = availability.data;
    if (availability.status !== 200 || !calendar.ok || calendar.partial ||
        !Array.isArray(calendar.feeds) || calendar.feeds.length === 0 ||
        calendar.feeds.some(feed => !feed.ok)) {
      return json({ ok: false, error: "A foglaltsági naptár nem ellenőrizhető teljes körűen." }, 503);
    }
    if (calendar.ranges.some(range => checkin < range.end && range.start <= checkout)) {
      return json({ ok: false, conflict: true, error: "A kiválasztott időpont sajnos már foglalt." }, 409);
    }
  } catch {
    return json({ ok: false, error: "A foglaltsági naptár nem ellenőrizhető." }, 503);
  }

  const orderRef = "AFONYA-" + crypto.randomUUID();
  const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60000);
  const timeout = formatSimplePayTimestamp(expiresAt);
  // D1 expiry comparisons use SQLite datetime('now') (UTC, space-separated).
  const expiresAtDb = timeout.slice(0, 19).replace("T", " ");
  let siteUrl;
  try {
    const parsedSiteUrl = new URL(env.PUBLIC_SITE_URL);
    if (parsedSiteUrl.protocol !== "https:") throw new Error("https_required");
    siteUrl = parsedSiteUrl.origin;
  } catch {
    return json({ ok: false, error: "A weboldal címe nincs biztonságosan beállítva." }, 503);
  }
  let bookingId;

  try {
    const inserted = await env.BOOKINGS.prepare(
      `INSERT INTO bookings (checkin, checkout, status, name, email, guests, expires_at)
       SELECT ?, ?, 'hold', ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM bookings
         WHERE checkout >= ? AND checkin <= ?
           AND (
             status IN ('confirmed', 'payment_review')
             OR (status = 'request' AND COALESCE(expires_at, datetime(created_at, '+48 hours')) > datetime('now'))
             OR (status = 'hold' AND expires_at > datetime('now'))
           )
       )
       RETURNING id`
    ).bind(
      checkin, checkout, billing.billing_name, billing.billing_email, guests, expiresAtDb,
      checkin, checkout
    ).first();

    if (!inserted?.id) {
      return json({ ok: false, conflict: true, error: "A kiválasztott időpontot időközben lefoglalták." }, 409);
    }
    bookingId = inserted.id;

    await env.BOOKINGS.prepare(
      `INSERT INTO booking_checkout_details (booking_id, adults, quote_json)
       VALUES (?, ?, ?)`
    ).bind(bookingId, adults, JSON.stringify(price)).run();

    await env.BOOKINGS.prepare(
      `INSERT INTO booking_billing
       (booking_id, billing_name, billing_company, billing_email, billing_country, billing_postal_code, billing_city, billing_address, billing_tax_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      bookingId, billing.billing_name, billing.billing_company, billing.billing_email, billing.billing_country,
      billing.billing_postal_code, billing.billing_city, billing.billing_address, billing.billing_tax_number
    ).run();

    await env.BOOKINGS.prepare(
      `INSERT INTO booking_payments
       (booking_id, provider, order_ref, amount_huf, currency, status, expires_at)
       VALUES (?, 'simplepay', ?, ?, 'HUF', 'created', ?)`
    ).bind(bookingId, orderRef, price.totalHuf, expiresAtDb).run();
  } catch (error) {
    if (bookingId) {
      await env.BOOKINGS.prepare(
        "UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'hold'"
      ).bind(bookingId).run().catch(() => {});
    }
    console.error("Could not create checkout hold", error);
    return json({ ok: false, error: "A foglalás előkészítése nem sikerült. Kérjük, próbálja újra." }, 503);
  }

  const payload = {
    salt: randomSalt(),
    merchant: env.SIMPLEPAY_MERCHANT,
    orderRef,
    currency: "HUF",
    customerEmail: billing.billing_email,
    language: "HU",
    sdkVersion: "AfonyaSite/1.0",
    methods: ["CARD"],
    total: String(price.totalHuf),
    timeout,
    url: siteUrl + "/?payment=return&orderRef=" + encodeURIComponent(orderRef),
    invoice: {
      name: billing.billing_name,
      company: billing.billing_company,
      country: billing.billing_country,
      city: billing.billing_city,
      zip: billing.billing_postal_code,
      address: billing.billing_address,
    },
  };

  try {
    const body = JSON.stringify(payload);
    const signature = await simplePaySignature(env.SIMPLEPAY_SECRET, body);
    const response = await fetch(simplePayEndpoint(env, "start"), {
      method: "POST",
      headers: { "Content-Type": "application/json", signature },
      body,
      signal: AbortSignal.timeout(12000),
    });
    const responseBody = await response.text();
    const responseSignature = response.headers.get("signature");
    if (!response.ok || !(await verifySimplePaySignature(env.SIMPLEPAY_SECRET, responseBody, responseSignature))) {
      throw new Error("simplepay_response_unverified");
    }

    const result = JSON.parse(responseBody);
    const expectedHost = env.SIMPLEPAY_ENV === "production" ? "secure.simplepay.hu" : "sandbox.simplepay.hu";
    const paymentUrl = new URL(result.paymentUrl);
    if (paymentUrl.protocol !== "https:" || paymentUrl.hostname !== expectedHost ||
        !/^\d{1,20}$/.test(String(result.transactionId || "")) ||
        result.merchant !== env.SIMPLEPAY_MERCHANT ||
        result.currency !== "HUF" ||
        Number(result.total) !== price.totalHuf ||
        (result.orderRef && result.orderRef !== orderRef)) {
      throw new Error("simplepay_response_invalid");
    }

    const paymentUpdated = await env.BOOKINGS.prepare(
      `UPDATE booking_payments
       SET status = 'pending', provider_transaction_id = ?, payment_url = ?, updated_at = CURRENT_TIMESTAMP
       WHERE order_ref = ? AND status = 'created'`
    ).bind(String(result.transactionId), paymentUrl.href, orderRef).run();
    if ((paymentUpdated.meta?.changes || 0) !== 1) {
      throw new Error("checkout_payment_record_not_updated");
    }

    return json({
      ok: true,
      orderRef,
      paymentUrl: paymentUrl.href,
      expiresAt: timeout,
      quote: {
        checkin, checkout, guests, nights: price.nights,
        accommodationHuf: price.accommodationHuf,
        touristTaxHuf: price.touristTax.amountHuf,
        totalHuf: price.totalHuf,
        currency: "HUF",
      },
    });
  } catch (error) {
    await env.BOOKINGS.prepare(
      "UPDATE booking_payments SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE order_ref = ?"
    ).bind(orderRef).run().catch(() => {});
    await env.BOOKINGS.prepare(
      "UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'hold'"
    ).bind(bookingId).run().catch(() => {});
    console.error("SimplePay start failed", error.message);
    return json({ ok: false, error: "A fizetés indítása nem sikerült. A dátumokat felszabadítottuk." }, 502);
  }
}

function validateBilling(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = {
    billing_name: String(value.name || "").trim(),
    billing_company: String(value.company || "").trim(),
    billing_email: String(value.email || "").trim(),
    billing_country: String(value.country || "HU").trim().toUpperCase(),
    billing_postal_code: String(value.postalCode || "").trim(),
    billing_city: String(value.city || "").trim(),
    billing_address: String(value.address || "").trim(),
    billing_tax_number: String(value.taxNumber || "").trim(),
  };
  if (!fields.billing_name || fields.billing_name.length > 120 ||
      fields.billing_company.length > 120 ||
      !/^\S+@\S+\.\S+$/.test(fields.billing_email) || fields.billing_email.length > 254 ||
      !/^[A-Z]{2}$/.test(fields.billing_country) ||
      !fields.billing_postal_code || fields.billing_postal_code.length > 20 ||
      !fields.billing_city || fields.billing_city.length > 100 ||
      !fields.billing_address || fields.billing_address.length > 200 ||
      fields.billing_tax_number.length > 40) return null;
  return fields;
}

function validDate(value) {
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
