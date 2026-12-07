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
  if (!checkin || !checkout || !name || !/^\S+@\S+\.\S+$/.test(email || "")) {
    return json({ ok: false, error: "Hiányzó vagy hibás adat." }, 400);
  }
  const nights = Math.round((new Date(checkout) - new Date(checkin)) / 864e5);
  if (!(nights > 0)) return json({ ok: false, error: "Hibás dátum." }, 400);

  const text =
    `Érkezés: ${checkin}\nTávozás: ${checkout} (${nights} éj)\n` +
    `Vendégek: ${guests} fő\nNév: ${name}\nE-mail: ${email}\n` +
    `Telefon: ${phone || "-"}\n\nMegjegyzés:\n${note || "-"}`;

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
