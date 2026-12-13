-- Proposal only. Verify the selected database, target definition, and approval.
-- Check for an equivalent key and rehearse the exact ALTER on a disposable restore.
ALTER TABLE products
  ADD INDEX ix_products_store_active_newest
    (tenant_id, store_id, active, created_at DESC, id DESC),
  ALGORITHM=INPLACE,
  LOCK=NONE;
