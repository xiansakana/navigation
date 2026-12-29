-- Bookkeeping depreciation flags (idempotent, in-place migration).
-- Safe to run repeatedly; mirrors the SQLite ALTER TABLE in bookkeeping-store.js.
ALTER TABLE navigation.bookkeeping_entries ADD COLUMN IF NOT EXISTS depreciable bigint NOT NULL DEFAULT 0;
ALTER TABLE navigation.bookkeeping_entries ADD COLUMN IF NOT EXISTS depreciation_days bigint;
ALTER TABLE navigation.bookkeeping_entries ADD COLUMN IF NOT EXISTS depreciation_end_date TEXT;
ALTER TABLE navigation.bookkeeping_entries ADD COLUMN IF NOT EXISTS depreciation_residual bigint;

-- Intentionally no navigation_schema_migrations row: the production portal uses
-- SQLite, and this keeps the Postgres readiness version unchanged.
