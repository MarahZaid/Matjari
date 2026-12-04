#!/usr/bin/env python3
"""Generate a review-only classification proposal without a database connection."""
from pathlib import Path
from generate_synthetic_store_identity import seed_store_records, quote

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'proposals' / 'classify_synthetic_lab_stores.sql'
CATEGORIES = ('fashion', 'home-living', 'electronics', 'beauty', 'books',
              'accessories', 'sports', 'food-grocery', 'other')

# BINARY comparisons prevent case/accent-insensitive collations from matching
# a manually edited name or slug that only resembles the seed value.
GUARDS = """s.id = x.store_id AND s.tenant_id = x.tenant_id
  AND s.created_at = x.created_at
  AND BINARY s.slug = BINARY CONCAT('lab-store-', x.store_id)
  AND BINARY s.name = BINARY CONCAT('Lab Store ', x.store_id)
  AND s.description IS NULL
  AND BINARY s.currency = BINARY x.currency AND BINARY s.status = BINARY x.status
  AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
  AND BINARY t.name = BINARY CONCAT('Lab Business ', x.tenant_id)"""

def make_sql():
    records = seed_store_records()
    assert len(records) == 997 and len({record[1] for record in records}) == 198
    values = []
    for store_id, tenant_id, created_at, currency, status in records:
        category = CATEGORIES[store_id % len(CATEGORIES)]
        values.append(f"  ({store_id}, {tenant_id}, {quote(created_at.isoformat(sep=' '))}, {quote(currency)}, {quote(status)}, {quote(category)})")
    rows = ',\n'.join(values)
    return f"""-- REVIEW PROPOSAL ONLY; no SQL has been executed by the generator.
-- Execute statements in sections, in ONE fresh SQL session, never as a batch.
-- Select the intended database, verify a backup, and coordinate a maintenance window.
-- Requires the existing 003 store-category schema. The seed reconstruction contains
-- 997 stores across 198 tenants. Rows that fail ANY guard are skipped, including
-- stores with existing classifications. Investigate all omissions before proceeding.
-- Exact current values do not prove history: review the seed provenance and preview.
-- Two session-local TEMPORARY tables are used; no persistent schema is created.
-- Temporary tables survive ROLLBACK but disappear when the session ends. A fresh
-- session is required. No COMMIT is included: the operator decides after verification.

-- SECTION 1: load the exact reconstructed seed identities into a temporary allowlist.
CREATE TEMPORARY TABLE matjari_lab_seed_review (
  store_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  tenant_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL,
  currency CHAR(3) NOT NULL,
  status VARCHAR(9) NOT NULL,
  category_slug VARCHAR(140) NOT NULL
) ENGINE=InnoDB;
INSERT INTO matjari_lab_seed_review (store_id, tenant_id, created_at, currency, status, category_slug) VALUES
{rows};

CREATE TEMPORARY TABLE matjari_lab_classification_review (
  store_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  tenant_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  category_slug VARCHAR(140) NOT NULL
) ENGINE=InnoDB;
SET @matjari_classification_confirm = 0;
SELECT COUNT(*) AS expected_seed_stores, COUNT(DISTINCT tenant_id) AS expected_seed_tenants
FROM matjari_lab_seed_review;

-- SECTION 2: start the transaction and freeze the candidate set in this session.
-- Do not proceed on a shared database without coordination and a restorable backup.
START TRANSACTION;
INSERT INTO matjari_lab_classification_review (store_id, tenant_id, category_id, category_slug)
SELECT x.store_id, x.tenant_id, sc.id, sc.slug
FROM matjari_lab_seed_review x
JOIN stores s ON s.id = x.store_id AND s.tenant_id = x.tenant_id
JOIN tenants t ON t.id = x.tenant_id
JOIN store_categories sc ON BINARY sc.slug = BINARY x.category_slug
WHERE {GUARDS}
  AND s.store_category_id IS NULL;

-- Preview EVERY candidate and its proposed category; inspect excluded identities too.
SELECT r.store_id, r.tenant_id, s.name, s.slug, s.currency, s.status,
       s.created_at, s.store_category_id AS previous_category_id,
       r.category_id AS proposed_category_id, r.category_slug AS proposed_category
FROM matjari_lab_classification_review r
JOIN stores s ON s.id = r.store_id AND s.tenant_id = r.tenant_id
ORDER BY r.store_id;
SELECT COUNT(*) AS reviewed_stores, COUNT(DISTINCT tenant_id) AS reviewed_tenants
FROM matjari_lab_classification_review;
SELECT x.store_id, x.tenant_id, s.name, s.slug, s.store_category_id
FROM matjari_lab_seed_review x
LEFT JOIN stores s ON s.id = x.store_id AND s.tenant_id = x.tenant_id
LEFT JOIN matjari_lab_classification_review r ON r.store_id = x.store_id
WHERE r.store_id IS NULL ORDER BY x.store_id;

-- SECTION 3: lock and recheck the exact previewed rows, tenant identities and
-- category identities. The returned row count MUST equal reviewed_stores above.
-- If any row is missing, unexpected, or changed, ROLLBACK and investigate.
SELECT r.store_id, r.tenant_id, r.category_id, r.category_slug
FROM matjari_lab_classification_review r
JOIN matjari_lab_seed_review x ON x.store_id = r.store_id AND x.tenant_id = r.tenant_id
JOIN stores s ON s.id = x.store_id AND s.tenant_id = x.tenant_id
JOIN tenants t ON t.id = x.tenant_id
JOIN store_categories sc ON sc.id = r.category_id AND BINARY sc.slug = BINARY r.category_slug
WHERE {GUARDS}
  AND BINARY sc.slug = BINARY x.category_slug AND s.store_category_id IS NULL
ORDER BY r.store_id FOR UPDATE;

-- STOP. Manually confirm the preview, exclusions, and locked-row count. Only then
-- run the next SET by itself to arm the update in this same session/transaction:
-- SET @matjari_classification_confirm = 1;

-- SECTION 4: run only after review. The confirm flag defaults to 0, and the
-- exact snapshot and every original-value guard are checked again. No newly
-- eligible row can enter the reviewed set after preview.
UPDATE stores s
JOIN matjari_lab_classification_review r ON r.store_id = s.id AND r.tenant_id = s.tenant_id
JOIN matjari_lab_seed_review x ON x.store_id = r.store_id AND x.tenant_id = r.tenant_id
JOIN tenants t ON t.id = x.tenant_id
JOIN store_categories sc ON sc.id = r.category_id AND BINARY sc.slug = BINARY r.category_slug
SET s.store_category_id = r.category_id
WHERE @matjari_classification_confirm = 1 AND {GUARDS}
  AND BINARY sc.slug = BINARY x.category_slug AND s.store_category_id IS NULL;
SET @matjari_classification_updated = ROW_COUNT();
SELECT @matjari_classification_updated AS updated_stores,
       COUNT(*) AS reviewed_stores FROM matjari_lab_classification_review;

-- All reviewed rows must now have the selected category and unchanged identity,
-- currency and status. A nonzero mismatch count requires ROLLBACK.
SELECT COUNT(*) AS mismatches
FROM matjari_lab_classification_review r
JOIN matjari_lab_seed_review x ON x.store_id = r.store_id AND x.tenant_id = r.tenant_id
LEFT JOIN stores s ON s.id = r.store_id AND s.tenant_id = r.tenant_id
LEFT JOIN tenants t ON t.id = r.tenant_id
LEFT JOIN store_categories sc ON sc.id = r.category_id
WHERE s.id IS NULL OR t.id IS NULL OR sc.id IS NULL
  OR NOT (s.store_category_id <=> r.category_id)
  OR NOT ({GUARDS})
  OR NOT (BINARY sc.slug = BINARY r.category_slug)
  OR NOT (BINARY sc.slug = BINARY x.category_slug);

-- STOP. Compare updated_stores with reviewed_stores and require mismatches = 0.
-- Inspect affected rows and the agreed backup, then manually choose ONE action:
-- COMMIT;
-- ROLLBACK;
-- Closing the session without COMMIT rolls back InnoDB changes; temporary tables
-- disappear with the session. Automatic updated_at values may change on update.
"""

if __name__ == '__main__':
    OUTPUT.write_text(make_sql(), encoding='utf-8')
    print(f'Wrote {OUTPUT} (997 seed identities; no database connection).')
