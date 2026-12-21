import { simplePaySignature, verifySimplePaySignature, signedJson } from "../_lib/simplepay.js";

// SimplePay IPN endpoint. Booking confirmation is based exclusively on a
// signature-verified FINISHED notification, never on the browser redirect.
export async function onRequestPost({ request, env }) {
  if (!env.SIMPLEPAY_SECRET_KEY || !env.SIMPLEPAY_MERCHANT || !env.BOOKINGS) {
    return json({ ok: false, error: "Payment notification service is not configured." }, 503);
  }

  const rawBody = await request.text();
  if (rawBody.length > 16_384) return json({ ok: false }, 413);
  const signature = request.headers.get("signature") || "";
  if (!(await verifySimplePaySignature(env.SIMPLEPAY_SECRET_KEY, rawBody, signature))) {
    return json({ ok: false }, 401);
  }

  let event;
  try { event = JSON.parse(rawBody); } catch { return json({ ok: false }, 400); }

  if (!event || typeof event.orderRef !== "string" ||
      String(event.merchant || "") !== env.SIMPLEPAY_MERCHANT ||
      !event.salt || !event.status || !event.transactionId) {
    return json({ ok: false }, 400);
  }

  try {
    const payment = await env.BOOKINGS.prepare(
      `SELECT id, booking_id, status FROM booking_payments
       WHERE order_ref = ? AND provider = 'simplepay' LIMIT 1`
    ).bind(event.orderRef).first();

    // Unknown references are not acknowledged: SimplePay can retry after
    // transient provisioning/configuration problems.
    if (!payment) return json({ ok: false, error: "Unknown order reference." }, 404);
    // Once a transaction ID has been stored from the signed /start response,
    // the IPN must refer to that exact transaction.
    const paymentDetails = await env.BOOKINGS.prepare(
      `SELECT provider_transaction_id FROM booking_payments WHERE id = ? LIMIT 1`
    ).bind(payment.id).first();
    if (paymentDetails?.provider_transaction_id &&
        String(paymentDetails.provider_transaction_id) !== String(event.transactionId)) {
      return json({ ok: false, error: "Transaction reference mismatch." }, 409);
    }

    const now = new Date().toISOString();
    const eventKey = [event.orderRef, event.transactionId, event.status, event.salt].join(":");

    // Record notification idempotently; status updates are themselves
    // monotonic and constrained to the payment belonging to this order.
    await env.BOOKINGS.batch([
      env.BOOKINGS.prepare(
        `INSERT OR IGNORE INTO payment_notifications
         (provider, event_key, booking_payment_id) VALUES ('simplepay', ?, ?)`
      ).bind(eventKey, payment.id),
      env.BOOKINGS.prepare(
        `UPDATE booking_payments
         SET provider_transaction_id = COALESCE(provider_transaction_id, ?),
             status = CASE
               WHEN ? = 'FINISHED' AND status IN ('created','pending') THEN 'paid'
               WHEN ? IN ('CANCELLED','TIMEOUT') AND status IN ('created','pending') THEN 'failed'
               WHEN ? = 'REVERSED' AND status = 'paid' THEN 'refunded'
               ELSE status END,
             paid_at = CASE WHEN ? = 'FINISHED' THEN COALESCE(paid_at, ?) ELSE paid_at END,
             updated_at = ?
         WHERE id = ? AND order_ref = ?`
      ).bind(String(event.transactionId), event.status, event.status, event.status,
             event.status, now, now, payment.id, event.orderRef),
      env.BOOKINGS.prepare(
        `UPDATE bookings
         SET status = 'confirmed'
         WHERE id = ? AND EXISTS (
           SELECT 1 FROM booking_payments
           WHERE booking_id = bookings.id AND id = ? AND status = 'paid'
         ) AND status IN ('hold','request')`
      ).bind(payment.booking_id, payment.id),
      env.BOOKINGS.prepare(
        `UPDATE bookings
         SET status = 'failed'
         WHERE id = ? AND status = 'hold'
           AND EXISTS (SELECT 1 FROM booking_payments WHERE id = ? AND status = 'failed')`
      ).bind(payment.booking_id, payment.id),
      env.BOOKINGS.prepare(
        `UPDATE bookings
         SET status = 'cancelled'
         WHERE id = ? AND status = 'confirmed'
           AND EXISTS (SELECT 1 FROM booking_payments WHERE id = ? AND status = 'refunded')`
      ).bind(payment.booking_id, payment.id),
    ]);

    const ack = { ...event, receiveDate: now };
    const responseBody = JSON.stringify(ack);
    const responseSignature = await simplePaySignature(env.SIMPLEPAY_SECRET_KEY, responseBody);
    return signedJson(responseBody, responseSignature);
  } catch (error) {
    console.error("SimplePay IPN processing failed:", String(error));
    return json({ ok: false, error: "Notification processing failed." }, 503);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
