-- Phase 2 rental lifecycle migration. Additive and non-destructive: existing rental history is preserved.
-- Legacy Approved rows stay Approved; they are never reclassified as Ongoing without evidence of pickup.

ALTER TABLE rental_requests
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by_user_id text,
  ADD COLUMN IF NOT EXISTS ready_for_pickup_at timestamptz,
  ADD COLUMN IF NOT EXISTS ready_by_user_id text,
  ADD COLUMN IF NOT EXISTS picked_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS picked_up_by_user_id text,
  ADD COLUMN IF NOT EXISTS return_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS returned_by_user_id text,
  ADD COLUMN IF NOT EXISTS overdue_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS return_condition text,
  ADD COLUMN IF NOT EXISTS components_complete boolean,
  ADD COLUMN IF NOT EXISTS missing_components text,
  ADD COLUMN IF NOT EXISTS damage_description text,
  ADD COLUMN IF NOT EXISTS inspection_notes text,
  ADD COLUMN IF NOT EXISTS rentable_after_inspection boolean,
  ADD COLUMN IF NOT EXISTS inspected_at timestamptz,
  ADD COLUMN IF NOT EXISTS inspected_by_user_id text,
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleared_by_user_id text,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by_user_id text,
  ADD COLUMN IF NOT EXISTS cancelled_by_role text,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

ALTER TABLE store_items
  ADD COLUMN IF NOT EXISTS damaged_count integer NOT NULL DEFAULT 0;

-- Existing rentals keep their agreed end date; the return deadline uses the same Asia/Manila end-of-day policy.
UPDATE rental_requests
SET return_deadline = (end_date + time '23:59:59') AT TIME ZONE 'Asia/Manila'
WHERE return_deadline IS NULL;

ALTER TABLE rental_requests DROP CONSTRAINT IF EXISTS rental_requests_status_check;
ALTER TABLE rental_requests ADD CONSTRAINT rental_requests_status_check
  CHECK (status IN (
    'Pending Approval',
    'Approved',
    'Ready for Pickup',
    'Ongoing',
    'Overdue',
    'Returned',
    'Clearance',
    'Completed',
    'Declined',
    'Cancelled'
  ));

ALTER TABLE rental_requests DROP CONSTRAINT IF EXISTS rental_requests_return_condition_check;
ALTER TABLE rental_requests ADD CONSTRAINT rental_requests_return_condition_check
  CHECK (return_condition IS NULL OR return_condition IN ('Good', 'Minor Wear', 'Damaged', 'Incomplete'));

ALTER TABLE rental_requests DROP CONSTRAINT IF EXISTS rental_requests_cancelled_by_role_check;
ALTER TABLE rental_requests ADD CONSTRAINT rental_requests_cancelled_by_role_check
  CHECK (cancelled_by_role IS NULL OR cancelled_by_role IN ('renter', 'owner'));

ALTER TABLE store_items DROP CONSTRAINT IF EXISTS store_items_damaged_count_check;
ALTER TABLE store_items ADD CONSTRAINT store_items_damaged_count_check
  CHECK (damaged_count >= 0 AND damaged_count <= inventory_count);

CREATE INDEX IF NOT EXISTS rental_requests_status_deadline_idx
  ON rental_requests (status, return_deadline);

CREATE INDEX IF NOT EXISTS rental_requests_item_id_status_idx
  ON rental_requests (item_id, status);

CREATE TABLE IF NOT EXISTS rental_status_history (
  id text PRIMARY KEY,
  request_id text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  changed_by_user_id text,
  changed_by_role text NOT NULL DEFAULT 'system',
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rental_status_history_request_id_fkey
    FOREIGN KEY (request_id) REFERENCES rental_requests(id) ON DELETE RESTRICT,
  CONSTRAINT rental_status_history_role_check
    CHECK (changed_by_role IN ('renter', 'owner', 'system'))
);

CREATE INDEX IF NOT EXISTS rental_status_history_request_id_created_at_idx
  ON rental_status_history (request_id, created_at);

-- Give every pre-existing rental one reconciliation entry so its lifecycle can be traced.
INSERT INTO rental_status_history (id, request_id, from_status, to_status, changed_by_role, note, created_at)
SELECT
  'phase2-import:' || r.id,
  r.id,
  NULL,
  r.status,
  'system',
  CASE
    WHEN r.status = 'Approved' THEN 'Existing Approved reservation kept as approved without pickup evidence.'
    WHEN r.status = 'Returned' THEN 'Existing Returned record kept and queued for return inspection.'
    ELSE 'Status imported from the pre-Phase 2 rental record.'
  END,
  r.created_at
FROM rental_requests r
WHERE NOT EXISTS (
  SELECT 1 FROM rental_status_history h WHERE h.request_id = r.id
);
