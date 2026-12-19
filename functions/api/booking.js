import { onRequestGet as getAvailability } from "./availability.js";

// ---- Beállítások (ezeket lehet később módosítani) ----
const MAX_GUESTS = 12;
const MIN_NIGHTS = 2;           // legalább ennyi éjszaka
const MAX_NIGHTS = 60;
const ALLOW_SAME_DAY = false;   // true: aznapi érkezés is engedélyezett
// ------------------------------------------------------

export async function onRequestPost({ request, env }) {
  let data;
  try {
    data = await request.json();
  } catch {
    return json({ ok: false, error: "Hibás kérés." }, 400);
  }

  // Csapda mező: a botok kitöltik, az emberek nem
  if (data.website) return json({ ok: true });

  const { checkin, checkout, guests, name, email, phone, note } = data;
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  if (!name || !String(name).trim() || !/^\S+@\S+\.\S+$/.test(email || "")) {
    return json({ ok: false, error: "Hiányzó vagy hibás adat." }, 400);
  }
  if (!dateRe.test(checkin || "") || !dateRe.test(checkout || "")) {
    return json({ ok: false, error: "Hibás dátum." }, 400);
  }

  // A mai nap magyar idő szerint (nem UTC)
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  const nights = Math.round((new Date(checkout) - new Date(checkin)) / 864e5);

  if (checkin < today) {
    return json({ ok: false, error: "Az érkezés nem lehet a múltban." }, 400);
  }
  if (!ALLOW_SAME_DAY && checkin === today) {
    return json({ ok: false, error: "Aznapi érkezés nem lehetséges. Kérjük, válasszon egy későbbi napot." }, 400);
  }
  if (!(nights >= 1)) {
    return json({ ok: false, error: "A távozásnak az érkezés után kell lennie." }, 400);
  }
  if (nights < MIN_NIGHTS) {
    return json({ ok: false, error: `A minimális foglalás ${MIN_NIGHTS} éjszaka.` }, 400);
  }
  if (nights > MAX_NIGHTS) {
    return json({ ok: false, error: `A maximális foglalás ${MAX_NIGHTS} éjszaka.` }, 400);
  }

  const g = Number(guests);
  if (!Number.isInteger(g) || g < 1 || g > MAX_GUESTS) {
    return json({ ok: false, error: "Hibás vendégszám." }, 400);
  }

  // Foglaltság ellenőrzése a naptár alapján
  let calendarNote = "";
  try {
    const res = await getAvailability({ env });
    const cal = await res.json();
    if (!cal.ok) throw new Error("calendar");

    const clash = cal.ranges.find(r => checkin < r.end && r.start < checkout);
    if (clash) {
      return json(
        {
          ok: false,
          conflict: true,
          error: "A kiválasztott időpont sajnos már foglalt. Kérjük, válasszon másik dátumot.",
        },
        409
      );
    }
    if (cal.partial) {
      calendarNote = "\n\nFIGYELEM: a naptár egy része nem volt elérhető, kérlek ellenőrizd kézzel a foglaltságot.";
    }
  } catch {
    calendarNote = "\n\nFIGYELEM: a naptár-ellenőrzés nem sikerült, kérlek ellenőrizd kézzel a foglaltságot.";
  }

  const text =
    `Érkezés: ${checkin}\nTávozás: ${checkout} (${nights} éj)\n` +
    `Vendégek: ${g} fő\nNév: ${String(name).trim()}\nE-mail: ${email}\n` +
    `Telefon: ${phone || "-"}\n\nMegjegyzés:\n${note || "-"}` +
    calendarNote;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.BOOKING_FROM,
      to: [env.BOOKING_TO],
      reply_to: email,
      subject: `Foglalási kérés – ${checkin} – ${checkout}`,
      text,
    }),
  });

  if (!r.ok) return json({ ok: false, error: "Küldési hiba." }, 502);
  return json({ ok: true });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
