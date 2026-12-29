-- The index of the foreign key to orders, made covering for the top products.
ALTER TABLE order_items
  ADD INDEX ix_order_items_report (tenant_id, store_id, order_id, product_id, currency, quantity, line_total),
  DROP INDEX ix_order_items_order,
  ALGORITHM=INPLACE, LOCK=NONE;
