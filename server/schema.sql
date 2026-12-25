CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'driver')), name text NOT NULL,
  phone text NOT NULL DEFAULT '', has_truck boolean NOT NULL DEFAULT false,
  locations text NOT NULL DEFAULT ''
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS closed_at timestamptz;
CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY, value text NOT NULL
);
INSERT INTO settings (key, value) VALUES ('default_fee', '15') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS activity_clock (
  id text PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO activity_clock (id) VALUES ('default') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS routes (
  name text PRIMARY KEY, base_pence integer NOT NULL CHECK (base_pence > 0), warning text NOT NULL DEFAULT ''
);
ALTER TABLE routes ADD COLUMN IF NOT EXISTS warning text NOT NULL DEFAULT '';
ALTER TABLE routes ADD COLUMN IF NOT EXISTS min_base_pence integer;
INSERT INTO settings (key, value)
  SELECT 'benchmark_labels_normalized', CASE WHEN EXISTS (SELECT 1 FROM routes) THEN 'false' ELSE 'true' END
  ON CONFLICT DO NOTHING;
INSERT INTO settings (key, value)
  SELECT 'benchmark_ranges_ready', CASE WHEN EXISTS (SELECT 1 FROM routes) THEN 'false' ELSE 'true' END
  ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS manual_routes (
  origin_key text NOT NULL, destination_key text NOT NULL,
  origin text NOT NULL, destination text NOT NULL,
  base_pence integer NOT NULL CHECK (base_pence > 0),
  PRIMARY KEY (origin_key, destination_key)
);
CREATE TABLE IF NOT EXISTS fee_rules (
  id text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('route', 'date', 'driver')),
  target text, start_date text, end_date text, percentage numeric NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS verification_tokens (
  token_hash text PRIMARY KEY, email text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS businesses (
  id text PRIMARY KEY, name text NOT NULL, role text NOT NULL CHECK (role IN ('customer','provider','both')),
  email text NOT NULL, phone text NOT NULL, address text NOT NULL
);
CREATE TABLE IF NOT EXISTS invoice_settings (
  id text PRIMARY KEY, legal_name text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '', vat_number text NOT NULL DEFAULT '', vat_registered boolean NOT NULL DEFAULT false,
  payment_days integer NOT NULL DEFAULT 30
);
INSERT INTO invoice_settings (id) VALUES ('default') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS jobs (
  id text PRIMARY KEY, customer_email text NOT NULL, customer_name text NOT NULL,
  phone text NOT NULL, pickup text NOT NULL, origin_area text NOT NULL,
  destination text NOT NULL, travel_date text NOT NULL, goods text NOT NULL,
  base_pence integer, initial_estimate_pence integer, assigned_driver text REFERENCES users(id),
  job_fee numeric NOT NULL DEFAULT 0, quoted_pence integer,
  status text NOT NULL DEFAULT 'new', created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS duration_minutes integer;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS trip_started_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS departure_source text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS tracking_hash text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS tracking_expires_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS tracking_email_status text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_sharing boolean NOT NULL DEFAULT false;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_lat double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_lon double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_accuracy double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_updated_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_anchor_lat double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_anchor_lon double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_anchor_accuracy double precision;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS gps_anchor_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_business_id text REFERENCES businesses(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS billing_address text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS provider_id text REFERENCES businesses(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payee_type text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS agreed_pay_pence integer;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payout_paid boolean NOT NULL DEFAULT false;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS initial_estimate_min_pence integer;
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START 1;
CREATE TABLE IF NOT EXISTS invoices (
  id text PRIMARY KEY, job_id text NOT NULL UNIQUE REFERENCES jobs(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued')),
  number text UNIQUE, issued_at timestamptz, due_date text, payment_status text NOT NULL DEFAULT 'unpaid',
  seller_name text, seller_address text, seller_email text, seller_vat_number text,
  customer_name text, customer_address text, customer_email text, description text,
  transport_pence integer, finder_fee_pence integer, subtotal_pence integer, vat_pence integer, total_pence integer,
  tax_point_date text
);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_point_date text;
