-- Phase 2A final lifecycle corrections. Additive and non-destructive: existing rental,
-- inventory, review, message, inspection, and notification records are preserved.

-- Tracks one active inventory-shortage incident per affected reservation so repeated
-- re-checks do not duplicate notifications, resolved shortages disappear from active
-- warnings, and a genuinely recurring shortage opens a new incident.
CREATE TABLE IF NOT EXISTS inventory_conflicts (
  id text PRIMARY KEY,
  owner_user_id text NOT NULL,
  item_id text NOT NULL,
  reservation_id text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  required_units integer NOT NULL,
  available_units integer NOT NULL,
  notification_id text,
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  last_detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT inventory_conflicts_status_check
    CHECK (status IN ('active', 'resolved')),
  CONSTRAINT inventory_conflicts_units_check
    CHECK (required_units >= 0 AND available_units >= 0)
);

CREATE INDEX IF NOT EXISTS inventory_conflicts_item_id_status_idx
  ON inventory_conflicts (item_id, status);

CREATE INDEX IF NOT EXISTS inventory_conflicts_reservation_id_status_idx
  ON inventory_conflicts (reservation_id, status);

-- At most one active incident per reservation; resolved incidents stay as history.
CREATE UNIQUE INDEX IF NOT EXISTS inventory_conflicts_one_active_per_reservation_idx
  ON inventory_conflicts (reservation_id)
  WHERE status = 'active';

-- Audit trail for physical inventory adjustments (manual damage reports and damage
-- confirmed during rental clearance). Rows are append-only historical records.
CREATE TABLE IF NOT EXISTS inventory_adjustments (
  id text PRIMARY KEY,
  item_id text NOT NULL,
  owner_user_id text NOT NULL,
  kind text NOT NULL,
  previous_damaged_count integer NOT NULL,
  new_damaged_count integer NOT NULL,
  previous_inventory_count integer NOT NULL,
  new_inventory_count integer NOT NULL,
  reason text NOT NULL,
  reported_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_adjustments_kind_check
    CHECK (kind IN ('damage_report', 'clearance_damage')),
  CONSTRAINT inventory_adjustments_counts_check
    CHECK (
      previous_damaged_count >= 0
      AND new_damaged_count >= previous_damaged_count
      AND previous_inventory_count >= 0
      AND new_inventory_count = previous_inventory_count
    ),
  CONSTRAINT inventory_adjustments_reason_check
    CHECK (char_length(btrim(reason)) >= 2)
);

CREATE INDEX IF NOT EXISTS inventory_adjustments_item_id_created_at_idx
  ON inventory_adjustments (item_id, created_at);

CREATE INDEX IF NOT EXISTS inventory_adjustments_owner_user_id_created_at_idx
  ON inventory_adjustments (owner_user_id, created_at);
