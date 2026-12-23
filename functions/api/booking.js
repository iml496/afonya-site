import { loadAvailability } from "./availability.js";

// ---- Beállítások (később módosítható) ----
const MAX_GUESTS = 12;
const MIN_NIGHTS = 2;
const MAX_NIGHTS = 14;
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
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return json({ ok: false, error: "Hibás kérés." }, 400);
  }

  // Csapda mező: a botok kitöltik, az emberek nem
  if (data.website) return json({ ok: true });

  // Cloudflare Turnstile: only enforced when the server secret is configured.
  if (env.TURNSTILE_SECRET) {
    const human = await verifyTurnstile(env, data.turnstile, request.headers.get("CF-Connecting-IP"));
    if (!human) {
      return json({ ok: false, error: "Az ellenőrzés nem sikerült. Kérjük, frissítse az oldalt, és próbálja újra." }, 400);
    }
  }

  const { checkin, checkout, guests, adults, name, email, phone, note } = data;
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  if (!name || !String(name).trim() || String(name).trim().length > 100 ||
      String(email || "").length > 254 || !/^\S+@\S+\.\S+$/.test(email || "") ||
      String(phone || "").length > 40 || String(note || "").length > 2000) {
    return json({ ok: false, error: "Hiányzó vagy hibás adat." }, 400);
  }
  if (!dateRe.test(checkin || "") || !dateRe.test(checkout || "") || !validDate(checkin) || !validDate(checkout)) {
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

  // Foglaltság ellenőrzése: hiányos vagy hibás naptár esetén nem fogadunk el
  // foglalást, mert a Szallas.hu-n lévő időpontok ellenőrzése nélkül dupla foglalás
  // keletkezhetne.
  const calendarUnavailable = json({
    ok: false,
    error: "A foglaltsági naptár jelenleg nem ellenőrizhető teljes körűen. A foglalási kérelmet nem rögzítettük; kérjük, próbálja meg később."
  }, 503);
  try {
    const { status, data: cal } = await loadAvailability(env);
    if (status !== 200 || !cal.ok || cal.partial ||
        !Array.isArray(cal.feeds) || cal.feeds.length === 0 ||
        cal.feeds.some(feed => !feed.ok)) {
      return calendarUnavailable;
    }
    if (cal.ranges.some(r => checkin < r.end && r.start <= checkout)) {
      return json(
        { ok: false, conflict: true, error: "A kiválasztott időpont sajnos már foglalt. Kérjük, válasszon másik dátumot." },
        409
      );
    }
  } catch {
    return calendarUnavailable;
  }
  const calendarNote = "";

  const ifa = TOURIST_TAX > 0
    ? `Idegenforgalmi adó: ${ad} fő × ${nights} éj × ${TOURIST_TAX} Ft = ${ad * nights * TOURIST_TAX} Ft`
    : "Idegenforgalmi adó: a pontos összeg és fizetési mód egyeztetés alatt.";

  const d = {
    checkin, checkout, nights, g, ad, ifa, calendarNote,
    name: String(name).trim(), email, phone: String(phone || "").trim(), note: String(note || "").trim(),
  };

  // A foglalási kérés mentése D1-be. Az INSERT ... SELECT egyetlen atomi
  // műveletben ellenőrzi az átfedést és menti a kérést, így párhuzamos
  // beküldések sem tudják ugyanazt az időszakot egyszerre lefoglalni.
  if (!env.BOOKINGS) {
    return json({ ok: false, error: "A foglalási rendszer átmenetileg nem érhető el." }, 503);
  }

  let bookingId;
  try {
    const saved = await env.BOOKINGS.prepare(
      `INSERT INTO bookings (checkin, checkout, status, name, email, guests, expires_at, phone, note, adults)
       SELECT ?, ?, 'request', ?, ?, ?, datetime('now', '+48 hours'), ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM bookings
         WHERE checkout >= ? AND checkin <= ?
           AND (
             status IN ('confirmed', 'payment_review')
             OR (status = 'request' AND COALESCE(expires_at, datetime(created_at, '+48 hours')) > datetime('now'))
             OR (status = 'hold' AND expires_at > datetime('now'))
           )
       )`
    ).bind(checkin, checkout, d.name, email, g, d.phone, d.note, ad, checkin, checkout).run();

    if (saved.meta?.changes !== 1) {
      return json(
        { ok: false, conflict: true, error: "A kiválasztott időpont sajnos már foglalt. Kérjük, válasszon másik dátumot." },
        409
      );
    }
    bookingId = saved.meta?.last_row_id;
  } catch {
    return json({ ok: false, error: "A foglalási kérés mentése nem sikerült. Kérjük, próbálja újra később." }, 503);
  }

  // 1) értesítő a szállásadónak
  const owner = await send(env, {
    from: env.BOOKING_FROM,
    to: [env.BOOKING_TO],
    reply_to: email,
    subject: `Foglalási kérés – ${checkin} – ${checkout}`,
    html: ownerHtml(d),
    text: ownerText(d),
  });
  if (!owner.ok) {
    console.error("Resend owner email failed:", JSON.stringify({
      bookingId, status: owner.status, error: owner.error
    }));
    // Do not leave an invisible request blocking the dates when the owner
    // was not notified. Keep an audit row, but make the dates available again.
    try {
      const released = await env.BOOKINGS.prepare(
        "UPDATE bookings SET status = 'email_failed' WHERE id = ? AND status = 'request'"
      ).bind(bookingId).run();
      if (released.meta?.changes !== 1) {
        const removed = await env.BOOKINGS.prepare(
          "DELETE FROM bookings WHERE id = ? AND status = 'request'"
        ).bind(bookingId).run();
        if (removed.meta?.changes !== 1) {
          console.error("Could not release unnotified booking request:", JSON.stringify({ bookingId }));
        }
      }
    } catch (releaseError) {
      console.error("Failed to mark unnotified booking request:", String(releaseError));
      try {
        await env.BOOKINGS.prepare(
          "DELETE FROM bookings WHERE id = ? AND status = 'request'"
        ).bind(bookingId).run();
      } catch (deleteError) {
        console.error("Failed to delete unnotified booking request:", String(deleteError));
      }
    }
    return json({
      ok: false,
      saved: false,
      error: "A foglalási kérelmet nem sikerült véglegesíteni, mert a szállásadó értesítése nem ment ki. Kérjük, próbálja újra később."
    }, 502);
  }

  // 2) visszajelzés a vendégnek (ha ez nem sikerül, a foglalási kérés attól még megérkezett)
  const guest = await send(env, {
    from: env.BOOKING_FROM,
    to: [email],
    reply_to: env.BOOKING_TO,
    subject: "Foglalási kérését megkaptuk – Áfonya Vendégház",
    html: guestHtml(d),
    text: guestText(d),
  });
  if (!guest.ok) {
    console.error("Resend guest email failed:", JSON.stringify({
      bookingId, status: guest.status, error: guest.error
    }));
  }

  // A foglalási kérés akkor is megmarad, ha a vendégnek küldött e-mail sikertelen.
  return json({ ok: true, guestEmailSent: guest.ok });
}

// ---- E-mail sablonok (HTML + szöveges változat) ----
const esc = (v) => String(v ?? "-").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function row(label, value) {
  return `<tr><td style="padding:8px 0;color:#5b6a5f;width:150px;vertical-align:top">${label}</td><td style="padding:8px 0;color:#1f2a22;font-weight:600">${value}</td></tr>`;
}

function stayTable(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-top:1px solid #e1dccb;border-bottom:1px solid #e1dccb;margin:16px 0">${rows.map(([l, v]) => row(l, v)).join("")}</table>`;
}

function wrap(title, inner) {
  return `<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>@media only screen and (max-width:620px){.email-wrap{padding:10px 6px!important}.email-card{border-radius:10px!important}.email-pad{padding:20px 16px!important}.email-title{font-size:22px!important}}</style></head><body style="margin:0;padding:0;background:#f4f1ea">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">Áfonya Vendégház – foglalási információk</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ea;padding:24px 12px" class="email-wrap"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden" class="email-card">
<tr><td style="background:#2f5d3a;padding:24px 28px;color:#ffffff" class="email-pad">
  <div style="font:700 13px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase">Áfonya Vendégház · Őriszentpéter</div>
  <div style="font:24px Georgia,serif;margin-top:6px" class="email-title">${title}</div>
</td></tr>
<tr><td style="padding:24px 28px;color:#1f2a22;font:16px/1.6 system-ui,sans-serif" class="email-pad">${inner}</td></tr>
<tr><td style="padding:16px 28px;background:#fbf9f4;color:#5b6a5f;font:13px/1.5 system-ui,sans-serif;border-top:1px solid #e1dccb" class="email-pad">9941 Őriszentpéter, Alszer 23/a · Ez az üzenet automatikusan készült.</td></tr>
</table></td></tr></table></body></html>`;
}

function ownerHtml(d) {
  return wrap("Új foglalási kérés", `
<p style="margin:0 0 12px">Új foglalási kérés érkezett a weboldalról.</p>
${stayTable([
  ["Érkezés", esc(d.checkin)],
  ["Távozás", `${esc(d.checkout)} (${d.nights} éj)`],
  ["Vendégek", `${d.g} fő, ebből 18 éves vagy idősebb: ${d.ad} fő`],
  ["Idegenforgalmi adó", esc(d.ifa)],
])}
<p style="margin:16px 0 0;font-weight:700">Vendég</p>
${stayTable([
  ["Név", esc(d.name)],
  ["E-mail", `<a href="mailto:${esc(d.email)}" style="color:#2f5d3a">${esc(d.email)}</a>`],
  ["Telefon", esc(d.phone || "-")],
  ["Megjegyzés", esc(d.note || "-")],
])}
${d.calendarNote ? `<p style="color:#b3261e">${esc(d.calendarNote.trim())}</p>` : ""}
<p style="margin:16px 0 0;color:#5b6a5f;font-size:14px">Válaszoljon erre az e-mailre a vendégnek.</p>`);
}

function guestHtml(d) {
  return wrap("Köszönjük a foglalási kérését!", `
<p style="margin:0 0 12px">Kedves ${esc(d.name)}!</p>
<div style="margin:0 0 18px;padding:14px 16px;border:1px solid #d8e6d9;border-radius:10px;background:#f2f7f1"><div style="font:700 12px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#2f5d3a;margin-bottom:5px">Kérelem sikeresen beérkezett</div><div style="font:15px/1.55 system-ui,sans-serif;color:#1f2a22"><strong>Ez még nem visszaigazolt foglalás.</strong> A szállásadó ellenőrzi az időpontot, és legkésőbb 48 órán belül e-mailben visszajelez.</div></div>
${stayTable([
  ["Érkezés", esc(d.checkin)],
  ["Távozás", `${esc(d.checkout)} (${d.nights} éj)`],
  ["Vendégek", `${d.g} fő`],
  ["Idegenforgalmi adó", esc(d.ifa)],
])}
<p style="margin:12px 0 0;color:#5b6a5f;font-size:14px">Az idegenforgalmi adó pontos összegéről és fizetési módjáról a szállásadó ad tájékoztatást.</p>
<p style="margin:16px 0 0">Üdvözlettel,<br>Áfonya Vendégház</p>`);
}

function ownerText(d) {
  return `Új foglalási kérés\n\nÉrkezés: ${d.checkin}\nTávozás: ${d.checkout} (${d.nights} éj)\nVendégek: ${d.g} fő (18+: ${d.ad} fő)\n${d.ifa}\n\nNév: ${d.name}\nE-mail: ${d.email}\nTelefon: ${d.phone || "-"}\nMegjegyzés: ${d.note || "-"}${d.calendarNote}`;
}

function guestText(d) {
  return `Kedves ${d.name}!\n\nMegkaptuk a foglalási kérését. Ez még nem végleges foglalás, azt e-mailben visszaigazoljuk (legkésőbb 48 órán belül).\n\nÉrkezés: ${d.checkin}\nTávozás: ${d.checkout} (${d.nights} éj)\nVendégek: ${d.g} fő\n${d.ifa}\n\nAz idegenforgalmi adó pontos összegéről és fizetési módjáról a szállásadó ad tájékoztatást.\n\nÜdvözlettel,\nÁfonya Vendégház`;
}

async function verifyTurnstile(env, token, ip) {
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  try {
    const form = new FormData();
    form.append("secret", env.TURNSTILE_SECRET);
    form.append("response", token);
    if (ip) form.append("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body: form, signal: AbortSignal.timeout(8000),
    });
    const result = await r.json();
    return result?.success === true;
  } catch (error) {
    console.error("Turnstile verification failed:", String(error));
    return false;
  }
}

async function send(env, payload) {
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const body = await r.text();
    let result = body;
    try { result = body ? JSON.parse(body) : null; } catch {}
    const error = r.ok ? null : (result?.message || result?.error || body || "Unknown Resend error");
    if (!r.ok) {
      console.error("Resend API request failed:", JSON.stringify({
        status: r.status, error, recipient: payload.to
      }));
    }
    return { ok: r.ok, status: r.status, error };
  } catch (error) {
    console.error("Resend network request failed:", String(error));
    return { ok: false, status: 0, error: String(error) };
  }
}

function validDate(value) {
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
    },
  });
}
