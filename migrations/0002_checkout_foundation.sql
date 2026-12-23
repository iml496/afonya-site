-- Checkout foundation for Áfonya Vendégház.
-- Intentionally not applied to production yet. Apply only together with the
-- matching checkout/payment endpoints after pricing and provider credentials
-- have been confirmed and sandbox tests have passed.

CREATE TABLE IF NOT EXISTS booking_billing (
  booking_id INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  billing_name TEXT NOT NULL,
  billing_company TEXT,
  billing_email TEXT NOT NULL,
  billing_country TEXT NOT NULL DEFAULT 'HU',
  billing_postal_code TEXT NOT NULL,
  billing_city TEXT NOT NULL,
  billing_address TEXT NOT NULL,
  billing_tax_number TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS booking_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider = 'simplepay'),
  order_ref TEXT NOT NULL UNIQUE,
  provider_transaction_id TEXT UNIQUE,
  amount_huf INTEGER NOT NULL CHECK (amount_huf > 0),
  currency TEXT NOT NULL DEFAULT 'HUF' CHECK (currency = 'HUF'),
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'pending', 'paid', 'failed', 'expired', 'cancelled', 'refunded')),
  payment_url TEXT,
  expires_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_booking_payments_booking
  ON booking_payments (booking_id, created_at);

CREATE INDEX IF NOT EXISTS idx_booking_payments_expiry
  ON booking_payments (status, expires_at);

CREATE TABLE IF NOT EXISTS booking_invoices (
  booking_id INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'szamlazz_hu',
  invoice_number TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'issued', 'failed')),
  error_message TEXT,
  issued_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Deduplicate repeated SimplePay server notifications without storing
-- unnecessary payment-card or full customer payload data.
CREATE TABLE IF NOT EXISTS payment_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL CHECK (provider = 'simplepay'),
  event_key TEXT NOT NULL UNIQUE,
  booking_payment_id INTEGER NOT NULL REFERENCES booking_payments(id) ON DELETE CASCADE,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at TEXT
);
