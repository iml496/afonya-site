import { formatSimplePayTimestamp, randomSalt, simplePayEndpoint, simplePaySignature, verifySimplePaySignature } from "../lib/simplepay.js";

export async function onRequestPost({ request, env }) {
  if (!env.BOOKINGS || !env.SIMPLEPAY_SECRET || !env.SIMPLEPAY_MERCHANT) {
    return new Response("Unavailable", { status: 503 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 32768) return new Response("Payload too large", { status: 413 });
  if (!(await verifySimplePaySignature(env.SIMPLEPAY_SECRET, rawBody, request.headers.get("signature")))) {
    return new Response("Invalid signature", { status: 400 });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch { return new Response("Invalid JSON", { status: 400 }); }
  const transactionId = String(event.transactionId || "");
  const orderRef = String(event.orderRef || "");
  const status = String(event.status || "");
  if (!transactionId || !orderRef || !event.salt ||
      !["FINISHED", "CANCELLED", "TIMEOUT", "REVERSED"].includes(status) ||
      event.merchant !== env.SIMPLEPAY_MERCHANT) {
    return new Response("Invalid event", { status: 400 });
  }

  try {
    const payment = await env.BOOKINGS.prepare(
      `SELECT id, booking_id, amount_huf, currency, status
       FROM booking_payments
       WHERE order_ref = ? AND provider_transaction_id = ? AND provider = 'simplepay'`
    ).bind(orderRef, transactionId).first();
    if (!payment) return new Response("Unknown transaction", { status: 404 });

    // IPN itself does not contain the paid amount/currency. Verify the final state,
    // amount and currency with a signed server-to-server query before confirming.
    if (status === "FINISHED") {
      const queryPayload = {
        salt: randomSalt(),
        merchant: env.SIMPLEPAY_MERCHANT,
        transactionIds: [transactionId],
        detailed: true,
        sdkVersion: "SimplePayV2.1",
      };
      const queryBody = JSON.stringify(queryPayload);
      const querySignature = await simplePaySignature(env.SIMPLEPAY_SECRET, queryBody);
      const queryResponse = await fetch(simplePayEndpoint(env, "query"), {
        method: "POST",
        headers: { "Content-Type": "application/json", signature: querySignature },
        body: queryBody,
        signal: AbortSignal.timeout(10000),
      });
      const queryText = await queryResponse.text();
      if (!queryResponse.ok ||
          !(await verifySimplePaySignature(env.SIMPLEPAY_SECRET, queryText, queryResponse.headers.get("signature")))) {
        throw new Error("simplepay_query_unverified");
      }
      const queryData = JSON.parse(queryText);
      const verified = Array.isArray(queryData.transactions)
        ? queryData.transactions.find(t =>
            String(t.transactionId) === transactionId && t.orderRef === orderRef
          )
        : null;
      if (!verified || verified.status !== "FINISHED" ||
          verified.currency !== "HUF" || Number(verified.total) !== payment.amount_huf ||
          verified.merchant !== env.SIMPLEPAY_MERCHANT) {
        console.error("SimplePay query did not confirm the expected payment", { orderRef, transactionId });
        return new Response("Payment not verified", { status: 409 });
      }
    }

    const eventKey = transactionId + ":" + status;
    await env.BOOKINGS.prepare(
      `INSERT INTO payment_notifications (provider, event_key, booking_payment_id)
       VALUES ('simplepay', ?, ?)
       ON CONFLICT(event_key) DO NOTHING`
    ).bind(eventKey, payment.id).run();

    const notification = await env.BOOKINGS.prepare(
      "SELECT id, processed_at FROM payment_notifications WHERE event_key = ?"
    ).bind(eventKey).first();

    // Only skip notifications that were fully processed. If a prior attempt failed
    // halfway through, SimplePay's retry can safely resume the idempotent work.
    if (notification?.processed_at) return ipnAck(event, env.SIMPLEPAY_SECRET);

    if (status === "FINISHED") {
      await env.BOOKINGS.prepare(
        `UPDATE booking_payments
         SET status = 'paid', paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN ('created', 'pending', 'paid', 'failed', 'expired', 'cancelled')`
      ).bind(payment.id).run();

      await env.BOOKINGS.prepare(
        `UPDATE bookings
         SET status = 'confirmed'
         WHERE id = ? AND status = 'hold' AND expires_at > datetime('now')
           AND NOT EXISTS (
             SELECT 1 FROM bookings other
             WHERE other.id != bookings.id
               AND other.checkin <= bookings.checkout
               AND other.checkout >= bookings.checkin
               AND (
                 other.status IN ('confirmed', 'payment_review')
                 OR (other.status = 'request' AND COALESCE(other.expires_at, datetime(other.created_at, '+48 hours')) > datetime('now'))
                 OR (other.status = 'hold' AND other.expires_at > datetime('now'))
               )
           )`
      ).bind(payment.booking_id).run();

      const bookingState = await env.BOOKINGS.prepare(
        "SELECT status FROM bookings WHERE id = ?"
      ).bind(payment.booking_id).first();
      if (bookingState?.status === "confirmed") {
        await env.BOOKINGS.prepare(
          `INSERT INTO booking_invoices (booking_id, provider, status)
           VALUES (?, 'szamlazz_hu', 'pending')
           ON CONFLICT(booking_id) DO NOTHING`
        ).bind(payment.booking_id).run();
      } else {
        await env.BOOKINGS.prepare(
          "UPDATE bookings SET status = 'payment_review' WHERE id = ? AND status IN ('hold', 'cancelled')"
        ).bind(payment.booking_id).run();
        console.error("Paid checkout requires manual review", { orderRef, transactionId });
      }
    } else {
      if (status === "REVERSED") {
        await env.BOOKINGS.prepare(
          "UPDATE booking_payments SET status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('paid', 'pending')"
        ).bind(payment.id).run();
      } else {
        const paymentStatus = status === "CANCELLED" ? "cancelled" : "expired";
        await env.BOOKINGS.prepare(
          "UPDATE booking_payments SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('created', 'pending')"
        ).bind(paymentStatus, payment.id).run();
      }
      await env.BOOKINGS.prepare(
        "UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'hold'"
      ).bind(payment.booking_id).run();
      if (status === "REVERSED") {
        await env.BOOKINGS.prepare(
          "UPDATE bookings SET status = 'payment_review' WHERE id = ? AND status = 'confirmed'"
        ).bind(payment.booking_id).run();
      }
    }

    await env.BOOKINGS.prepare(
      "UPDATE payment_notifications SET processed_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).bind(notification.id).run();

    return ipnAck(event, env.SIMPLEPAY_SECRET);
  } catch (error) {
    console.error("SimplePay IPN processing failed", error.message);
    return new Response("Processing failed", { status: 503 });
  }
}

export async function ipnAck(event, secret) {
  const body = JSON.stringify({
    ...event,
    receiveDate: formatSimplePayTimestamp(new Date()),
  });
  const signature = await simplePaySignature(secret, body);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      signature,
    },
  });
}
