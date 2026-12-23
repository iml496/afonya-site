-- Preserve the exact server-calculated quote used for the payment.
-- Apply after 0002_checkout_foundation.sql, together with checkout endpoints.
CREATE TABLE IF NOT EXISTS booking_checkout_details (
  booking_id INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  adults INTEGER NOT NULL CHECK (adults >= 0),
  quote_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
