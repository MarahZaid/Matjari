-- PROPOSAL ONLY. Select and verify the intended database explicitly before execution.
-- Confirm quantity_delta is signed INT NOT NULL and chk_movements_nonzero is enforced.
-- Capture the existing table definition and indexes for post-change comparison.
-- Plan for metadata locks and a table copy. DDL implicitly commits.
SELECT DATABASE(), VERSION(), @@SESSION.foreign_key_checks;
SHOW CREATE TABLE inventory_movements;
SHOW INDEX FROM inventory_movements;

-- Recreate the dependent CHECK in the same ALTER so there is no committed
-- intermediate schema without the nonzero constraint.
ALTER TABLE inventory_movements
  DROP CHECK chk_movements_nonzero,
  MODIFY COLUMN quantity_delta BIGINT NOT NULL,
  ADD CONSTRAINT chk_movements_nonzero CHECK (quantity_delta <> 0);

-- Reverse narrowing requires approval, backup, and a write pause. Proceed only
-- if every delta fits signed INT and preserve the CHECK in the reverse ALTER.
-- Read-only range check for recovery (must return no rows):
-- SELECT id, quantity_delta FROM inventory_movements
-- WHERE quantity_delta NOT BETWEEN -2147483648 AND 2147483647;
