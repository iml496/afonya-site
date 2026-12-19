import { onRequestGet as getAvailability } from "./availability.js";

// ---- Beállítások (később módosítható) ----
const MAX_GUESTS = 12;
const MIN_NIGHTS = 2;
const MAX_NIGHTS = 60;
const ALLOW_SAME_DAY = false;
const TOURIST_TAX = 0; // Ft / 18 év feletti vendég / éjszaka (0 = még nincs megadva)
// ------------------------------------------

export async function onRequestPost({ request, env }) {
  let data;
  try {
    data = await request.json();
  } catch {
    return json({ ok: false, error: "Hibás kérés." }, 400);
  }

  // Csapda mező: a botok kitöltik, az emberek nem
  if (data.website) return json({ ok: true });

  const { checkin, checkout, guests, adults, name, email, phone, note } = data;
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  if (!name || !String(name).trim() || !/^\S+@\S+\.\S+$/.test(email || "")) {
    return json({ ok: false, error: "Hiányzó vagy hibás adat." }, 400);
  }
  if (!dateRe.test(checkin || "") || !dateRe.test(checkout || "")) {
    return json({ ok: false, error: "Hibás dátum." }, 400);
  }

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  const nights = Math.round((new Date(checkout) - new Date(checkin)) / 864e5);

  if (checkin < today) return json({ ok: false, error: "Az érkezés nem lehet a múltban." }, 400);
  if (!ALLOW_SAME_DAY && checkin === today) return json({ ok: false, error: "Aznapi érkezés nem lehetséges." }, 400);
  if (nights < MIN_NIGHTS) return json({ ok: false, error: `A minimális foglalás ${MIN_NIGHTS} éjszaka.` }, 400);
  if (nights > MAX_NIGHTS) return json({ ok: false, error: `A maximális foglalás ${MAX_NIGHTS} éjszaka.` }, 400);

  const g = Number(guests);
  const ad = Number(adults);
  if (!Number.isInteger(g) || g < 1 || g > MAX_GUESTS) {
    return json({ ok: false, error: "Hibás vendégszám." }, 400);
  }
  if (!Number.isInteger(ad) || ad < 1 || ad > g) {
    return json({ ok: false, error: "Kérjük, adja meg, hányan töltötték be a 18. életévüket." }, 400);
  }

  // Foglaltság ellenőrzése a naptár alapján
  let calendarNote = "";
  try {
    const cal = await (await getAvailability({ env })).json();
    if (!cal.ok) throw new Error("calendar");
    if (cal.ranges.find(r => checkin < r.end && r.start < checkout)) {
      return json(
        { ok: false, conflict: true, error: "A kiválasztott időpont sajnos már foglalt. Kérjük, válasszon másik dátumot." },
        409
      );
    }
    if (cal.partial) {
      calendarNote = "\n\nFIGYELEM: a naptár egy része nem volt elérhető, ellenőrizd kézzel.";
    }
  } catch {
    calendarNote = "\n\nFIGYELEM: a naptár-ellenőrzés nem sikerült, ellenőrizd kézzel.";
  }

  const ifa = TOURIST_TAX > 0
    ? `Idegenforgalmi adó (helyszínen, készpénzben): ${ad} fő × ${nights} éj × ${TOURIST_TAX} Ft = ${ad * nights * TOURIST_TAX} Ft`
    : `Idegenforgalmi adó: ${ad} fő × ${nights} éj (helyszínen, készpénzben fizetendő)`;
  const cleanName = String(name).trim();
  const summary =
    `Érkezés: ${checkin}\nTávozás: ${checkout} (${nights} éj)\n` +
    `Vendégek: ${g} fő (ebből 18 éves vagy idősebb: ${ad} fő)\n${ifa}`;

  // 1) értesítő a szállásadónak
  const owner = await send(env, {
    from: env.BOOKING_FROM,
    to: [env.BOOKING_TO],
    reply_to: email,
    subject: `Foglalási kérés – ${checkin} – ${checkout}`,
    text: `${summary}\n\nNév: ${cleanName}\nE-mail: ${email}\nTelefon: ${phone || "-"}\n\nMegjegyzés:\n${note || "-"}${calendarNote}`,
  });
  if (!owner.ok) {
    return json({ ok: false, error: "Küldési hiba." }, 502);
  }

  // 2) visszajelzés a vendégnek (ha ez nem sikerül, a foglalási kérés attól még megérkezett)
  await send(env, {
    from: env.BOOKING_FROM,
    to: [email],
    reply_to: env.BOOKING_TO,
    subject: "Foglalási kérését megkaptuk – Áfonya Vendégház",
    text:
      `Kedves ${cleanName}!\n\n` +
      `Köszönjük a foglalási kérését. Megkaptuk, de ez még NEM végleges foglalás: ` +
      `akkor jön létre, amikor e-mailben visszaigazoljuk (legkésőbb 48 órán belül).\n\n` +
      `${summary}\n\n` +
      `Az idegenforgalmi adót a helyszínen, készpénzben kell megfizetni.\n\n` +
      `Üdvözlettel,\nÁfonya Vendégház`,
  });

  return json({ ok: true });
}

async function send(env, payload) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  return { ok: r.ok };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
