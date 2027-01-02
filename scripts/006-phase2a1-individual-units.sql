-- Run in a maintenance window, before the Phase 2A.1 deployment.
-- Existing aggregate damage is preserved; historical rentals are NOT assigned invented units.
BEGIN;
CREATE SEQUENCE IF NOT EXISTS dress_unit_code_seq;
CREATE TABLE IF NOT EXISTS dress_units (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  item_id text NOT NULL REFERENCES store_items(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE DEFAULT ('D-' || nextval('dress_unit_code_seq')::text),
  status text NOT NULL CHECK (status IN ('available','held','damaged','cleaning','retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,item_id)
);
CREATE INDEX IF NOT EXISTS dress_units_item_status_idx ON dress_units(item_id,status);
CREATE TABLE IF NOT EXISTS dress_unit_events (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  unit_id text NOT NULL REFERENCES dress_units(id) ON DELETE CASCADE,
  actor_user_id text,
  request_id text,
  action text NOT NULL,
  reason text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dress_unit_events_unit_date_idx ON dress_unit_events(unit_id,created_at);
ALTER TABLE rental_requests ADD COLUMN IF NOT EXISTS unit_id text;
ALTER TABLE rental_requests ADD COLUMN IF NOT EXISTS cleaning_required boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rental_requests_unit_item_fkey' AND conrelid = 'rental_requests'::regclass) THEN
    ALTER TABLE rental_requests ADD CONSTRAINT rental_requests_unit_item_fkey FOREIGN KEY (unit_id,item_id) REFERENCES dress_units(id,item_id) ON DELETE RESTRICT;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS rental_requests_active_unit_idx ON rental_requests(unit_id)
 WHERE unit_id IS NOT NULL AND status IN ('Ongoing','Overdue','Returned','Clearance');

-- New listings automatically get physical units, in the same insert transaction.
CREATE OR REPLACE FUNCTION create_listing_dress_units() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH inserted AS (
    INSERT INTO dress_units(item_id,status)
    SELECT NEW.id, CASE WHEN n <= NEW.damaged_count THEN 'damaged' ELSE 'available' END
    FROM generate_series(1,NEW.inventory_count) AS n
    RETURNING id,status
  )
  INSERT INTO dress_unit_events(unit_id,actor_user_id,action,reason,to_status)
    SELECT id,NEW.owner_user_id,'added','Registered with new listing',status FROM inserted;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS store_items_create_dress_units ON store_items;
CREATE TRIGGER store_items_create_dress_units AFTER INSERT ON store_items
 FOR EACH ROW EXECUTE FUNCTION create_listing_dress_units();

-- Only perform backfill once per listing. Zero-stock listings require no rows.
WITH inserted AS (
  INSERT INTO dress_units(item_id,status)
  SELECT i.id, CASE WHEN n <= i.damaged_count THEN 'damaged' ELSE 'available' END
  FROM store_items AS i CROSS JOIN LATERAL generate_series(1,i.inventory_count) n
  WHERE NOT EXISTS (SELECT 1 FROM dress_units u WHERE u.item_id=i.id)
  RETURNING id,status
)
INSERT INTO dress_unit_events(unit_id,action,reason,to_status)
 SELECT id,'migration','Imported existing stock count; owner must label physical dress. Earlier physical assignments unknown.',status FROM inserted;

-- Existing held requests with NULL unit_id remain held by the Phase 2A capacity rules.
-- The owner must explicitly reconcile those requests before any new handover or unit edits.

-- Prevent older cached clients/deployments from confirming a pickup without a
-- physical code and prevent reassignment after the code is recorded. Legacy
-- overdue synchronization remains permitted without inventing an assignment.
CREATE OR REPLACE FUNCTION protect_rental_dress_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.unit_id IS NOT NULL AND NEW.unit_id IS DISTINCT FROM OLD.unit_id THEN
    RAISE EXCEPTION 'Assigned dress identity cannot be changed' USING ERRCODE='23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND
      NEW.status IN ('Ongoing','Returned','Clearance','Completed') AND NEW.unit_id IS NULL THEN
    RAISE EXCEPTION 'Identify the physical dress before progressing this rental' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rental_requests_protect_dress ON rental_requests;
CREATE TRIGGER rental_requests_protect_dress BEFORE UPDATE OF unit_id,status ON rental_requests
 FOR EACH ROW EXECUTE FUNCTION protect_rental_dress_identity();

-- Deferred checks allow the server to update physical state and cached Phase 2A counts
-- atomically in either order, but reject old aggregate-only edits at commit.
CREATE OR REPLACE FUNCTION check_dress_unit_counts() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text; physical integer; unavailable integer; expected_total integer; expected_unavailable integer;
BEGIN
  IF TG_TABLE_NAME = 'store_items' THEN target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN target := OLD.item_id;
  ELSE target := NEW.item_id; END IF;
  SELECT inventory_count,damaged_count INTO expected_total,expected_unavailable FROM store_items WHERE id=target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*) FILTER (WHERE status <> 'retired'),count(*) FILTER (WHERE status IN ('damaged','cleaning'))
    INTO physical,unavailable FROM dress_units WHERE item_id=target;
  IF physical <> expected_total OR unavailable <> expected_unavailable THEN
    RAISE EXCEPTION 'Physical inventory and aggregate stock mismatch for listing %', target USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS check_listing_dress_counts ON store_items;
CREATE CONSTRAINT TRIGGER check_listing_dress_counts AFTER INSERT OR UPDATE OF inventory_count,damaged_count ON store_items
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_dress_unit_counts();
DROP TRIGGER IF EXISTS check_unit_dress_counts ON dress_units;
CREATE CONSTRAINT TRIGGER check_unit_dress_counts AFTER INSERT OR UPDATE OF status OR DELETE ON dress_units
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_dress_unit_counts();
COMMIT;
