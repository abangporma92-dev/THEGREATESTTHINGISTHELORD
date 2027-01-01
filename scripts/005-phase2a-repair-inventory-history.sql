-- Phase 2A repair audit trail. Additive and non-destructive: existing damage-report and
-- clearance-damage rows stay valid. Repairs lower the damaged count and return the unit to
-- rentable stock, so only the repair kind may record a decrease.

ALTER TABLE inventory_adjustments
  DROP CONSTRAINT IF EXISTS inventory_adjustments_kind_check;

ALTER TABLE inventory_adjustments
  ADD CONSTRAINT inventory_adjustments_kind_check
  CHECK (kind IN ('damage_report', 'clearance_damage', 'repair'));

ALTER TABLE inventory_adjustments
  DROP CONSTRAINT IF EXISTS inventory_adjustments_counts_check;

ALTER TABLE inventory_adjustments
  ADD CONSTRAINT inventory_adjustments_counts_check
  CHECK (
    previous_damaged_count >= 0
    AND previous_inventory_count >= 0
    AND new_damaged_count >= 0
    AND new_inventory_count >= 0
    AND (
      (
        kind = 'repair'
        AND new_damaged_count <= previous_damaged_count
        AND new_inventory_count <= previous_inventory_count
      )
      OR (
        kind <> 'repair'
        AND new_damaged_count >= previous_damaged_count
        AND new_inventory_count = previous_inventory_count
      )
    )
  );
