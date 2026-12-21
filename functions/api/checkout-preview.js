import { onRequestGet as getAvailability } from "./availability.js";
import { calculateBookingPrice, loadPriceTable } from "../lib/pricing.js";

const MAX_GUESTS = 12;
const MIN_NIGHTS = 2;
const MAX_NIGHTS = 14;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function onRequestPost({ request, env }) {
  let data;
  try { data = await request.json(); } catch { return json({ ok: false, error: "Hibás kérés." }, 400); }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return json({ ok: false, error: "Hibás kérés." }, 400);
  }

  const { checkin, checkout } = data;
  const guests = Number(data.guests);
  const adults = data.adults === undefined ? guests : Number(data.adults);
  if (!DATE_RE.test(checkin || "") || !DATE_RE.test(checkout || "") ||
      !validDate(checkin) || !validDate(checkout)) {
    return json({ ok: false, error: "Kérjük, válasszon érvényes dátumokat." }, 400);
  }
  if (!Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS ||
      !Number.isInteger(adults) || adults < 0 || adults > guests) {
    return json({ ok: false, error: "Kérjük, ellenőrizze a vendégek számát." }, 400);
  }

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  const nights = Math.round((Date.parse(checkout + "T00:00:00Z") - Date.parse(checkin + "T00:00:00Z")) / 86400000);
  if (checkin < today) return json({ ok: false, error: "Az érkezés nem lehet a múltban." }, 400);
  if (checkin === today) return json({ ok: false, error: "Aznapi érkezés nem lehetséges." }, 400);
  if (nights < MIN_NIGHTS || nights > MAX_NIGHTS) {
    return json({ ok: false, error: `A foglalás ${MIN_NIGHTS}–${MAX_NIGHTS} éjszaka között lehetséges.` }, 400);
  }

  let price;
  try {
    const table = loadPriceTable(env.BOOKING_PRICE_TABLE_JSON);
    price = calculateBookingPrice(table, { checkin, checkout, guests, adults });
  } catch (error) {
    const known = new Set(["pricing_not_configured", "guest_band_not_configured"]);
    if (known.has(error.message)) {
      return json({ ok: false, code: error.message, error: "Az online árkalkuláció még nincs beállítva." }, 503);
    }
    console.error("Checkout price configuration error", error.message);
    return json({ ok: false, error: "Az árkalkuláció átmenetileg nem érhető el." }, 503);
  }

  try {
    const response = await getAvailability({ env });
    const calendar = await response.json();
    if (!response.ok || !calendar.ok || calendar.partial ||
        !Array.isArray(calendar.feeds) || calendar.feeds.length === 0 ||
        calendar.feeds.some(feed => !feed.ok)) {
      return json({ ok: false, error: "A foglaltsági naptár jelenleg nem ellenőrizhető teljes körűen." }, 503);
    }
    if (calendar.ranges.some(range => checkin < range.end && range.start <= checkout)) {
      return json({ ok: false, conflict: true, error: "A kiválasztott időpont sajnos már foglalt." }, 409);
    }
  } catch {
    return json({ ok: false, error: "A foglaltsági naptár jelenleg nem ellenőrizhető." }, 503);
  }

  return json({
    ok: true,
    quote: {
      checkin, checkout, guests, nights: price.nights,
      accommodationHuf: price.accommodationHuf,
      touristTaxHuf: price.touristTax.amountHuf,
      totalHuf: price.totalHuf,
      currency: price.currency,
      nightly: price.nightly,
      quoteExpiresInSeconds: 300,
    },
  });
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
