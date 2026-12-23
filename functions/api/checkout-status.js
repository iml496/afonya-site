export async function onRequestGet({ request, env }) {
  if (!env.BOOKINGS) return json({ ok: false, error: "A foglalási rendszer átmenetileg nem érhető el." }, 503);
  const orderRef = new URL(request.url).searchParams.get("orderRef") || "";
  if (!/^AFONYA-[0-9a-f-]{36}$/i.test(orderRef)) return json({ ok: false, error: "Érvénytelen azonosító." }, 400);

  try {
    await env.BOOKINGS.prepare(
      `UPDATE booking_payments
       SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       WHERE order_ref = ? AND status IN ('created', 'pending')
         AND expires_at <= datetime('now')`
    ).bind(orderRef).run();

    await env.BOOKINGS.prepare(
      `UPDATE bookings
       SET status = 'cancelled'
       WHERE id = (SELECT booking_id FROM booking_payments WHERE order_ref = ?)
         AND status = 'hold' AND expires_at <= datetime('now')`
    ).bind(orderRef).run();

    const row = await env.BOOKINGS.prepare(
      `SELECT p.status AS paymentStatus, b.status AS bookingStatus, p.expires_at AS expiresAt
       FROM booking_payments p
       JOIN bookings b ON b.id = p.booking_id
       WHERE p.order_ref = ? AND p.provider = 'simplepay'`
    ).bind(orderRef).first();
    if (!row) return json({ ok: false, error: "A fizetés nem található." }, 404);

    return json({
      ok: true,
      paymentStatus: row.paymentStatus,
      bookingStatus: row.bookingStatus,
      expiresAt: row.expiresAt ? row.expiresAt.replace(" ", "T") + "Z" : null,
    });
  } catch (error) {
    console.error("Checkout status lookup failed", error);
    return json({ ok: false, error: "A fizetés állapota jelenleg nem kérdezhető le." }, 503);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
