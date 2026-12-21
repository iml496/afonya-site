import { verifySimplePaySignature } from "../lib/simplepay.js";

export async function onRequestPost({ request, env }) {
  if (!env.BOOKINGS || !env.SIMPLEPAY_SECRET) return new Response("Unavailable", { status: 503 });

  const rawBody = await request.text();
  if (rawBody.length > 32768) return new Response("Payload too large", { status: 413 });

  const signature = request.headers.get("signature");
  if (!(await verifySimplePaySignature(env.SIMPLEPAY_SECRET, rawBody, signature))) {
    return new Response("Invalid signature", { status: 400 });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch { return new Response("Invalid JSON", { status: 400 }); }
  const transactionId = String(event.transactionId || "");
  const orderRef = String(event.orderRef || "");
  const status = String(event.status || "");
  if (!transactionId || !orderRef || !["FINISHED", "CANCELLED", "TIMEOUT", "FRAUD"].includes(status)) {
    return new Response("Invalid event", { status: 400 });
  }

  try {
    const payment = await env.BOOKINGS.prepare(
      `SELECT id, booking_id, amount_huf, currency, status
       FROM booking_payments
       WHERE order_ref = ? AND provider_transaction_id = ? AND provider = 'simplepay'`
    ).bind(orderRef, transactionId).first();
    if (!payment) return new Response("Unknown transaction", { status: 404 });

    if (status === "FINISHED") {
      const paidAmount = Number(event.total);
      if (event.currency !== "HUF" || paidAmount !== payment.amount_huf) {
        console.error("SimplePay IPN amount mismatch", { orderRef, transactionId });
        return new Response("Payment mismatch", { status: 409 });
      }
    }

    const eventKey = transactionId + ":" + status + ":" + String(event.salt || "");
    const inserted = await env.BOOKINGS.prepare(
      `INSERT INTO payment_notifications (provider, event_key, booking_payment_id)
       VALUES ('simplepay', ?, ?)
       ON CONFLICT(event_key) DO NOTHING
       RETURNING id`
    ).bind(eventKey, payment.id).first();

    // SimplePay may retry the same signed notification. A duplicate is already handled.
    if (!inserted?.id) return new Response("OK", { status: 200 });

    if (status === "FINISHED") {
      await env.BOOKINGS.prepare(
        `UPDATE booking_payments
         SET status = 'paid', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN ('created', 'pending')`
      ).bind(payment.id).run();

      const confirmed = await env.BOOKINGS.prepare(
        `UPDATE bookings
         SET status = 'confirmed'
         WHERE id = ? AND status = 'hold' AND expires_at > datetime('now')
           AND NOT EXISTS (
             SELECT 1 FROM bookings other
             WHERE other.id != bookings.id
               AND other.checkin <= bookings.checkout
               AND other.checkout >= bookings.checkin
               AND (
                 other.status = 'confirmed'
                 OR (other.status = 'request' AND COALESCE(other.expires_at, datetime(other.created_at, '+48 hours')) > datetime('now'))
                 OR (other.status = 'hold' AND other.expires_at > datetime('now'))
               )
           )`
      ).bind(payment.booking_id).run();

      if ((confirmed.meta?.changes || 0) === 0) {
        // The payment arrived after its hold expired or another reservation took the dates.
        // Keep the paid booking out of availability and flag it for owner review/refund.
        await env.BOOKINGS.prepare(
          "UPDATE bookings SET status = 'payment_review' WHERE id = ? AND status = 'hold'"
        ).bind(payment.booking_id).run();
        console.error("Paid checkout requires manual review", { orderRef, transactionId });
      } else {
        await env.BOOKINGS.prepare(
          `INSERT INTO booking_invoices (booking_id, provider, status)
           VALUES (?, 'szamlazz_hu', 'pending')
           ON CONFLICT(booking_id) DO NOTHING`
        ).bind(payment.booking_id).run();
      }
    } else {
      const paymentStatus = status === "CANCELLED" ? "cancelled" : status === "TIMEOUT" ? "expired" : "failed";
      await env.BOOKINGS.prepare(
        "UPDATE booking_payments SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status != 'paid'"
      ).bind(paymentStatus, payment.id).run();
      await env.BOOKINGS.prepare(
        "UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'hold'"
      ).bind(payment.booking_id).run();
    }

    await env.BOOKINGS.prepare(
      "UPDATE payment_notifications SET processed_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).bind(inserted.id).run();

    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("SimplePay IPN processing failed", error);
    return new Response("Processing failed", { status: 503 });
  }
}
