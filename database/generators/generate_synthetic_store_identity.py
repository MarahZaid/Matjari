#!/usr/bin/env python3
"""Generate a review-only MySQL proposal; never connects to a database.

Reconstructs the identities produced by generate_admin_seed.py (seed 42).
The SQL checks those identities again and uses the existing category at review time.
"""
from datetime import datetime, timedelta
from pathlib import Path
import random

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'proposals' / 'rename_synthetic_lab_stores.sql'
FIRST = ('Amber Ash Aspen Birch Blue Briar Cedar Clover Copper Coral Dawn Dune Elm Ember Fern Flint Gold Hazel Indigo Ivory Juniper Laurel Maple Meadow Moss Olive Pearl Pine River Sage Silver Willow').split()
SECOND = ('Alley Arch Bay Beck Bloom Branch Brook Cove Dale Field Grove Harbor Haven Hill Hollow Lane Leaf Linden Marsh Mill Moon Moor Orchard Park Point Ridge Shore Spring Stone Vale View Wood').split()
CATEGORIES = {
    'fashion': ('Clothiers', ('Everyday clothing and carefully chosen pieces for a personal wardrobe.', 'A considered selection of clothing, layers and seasonal wardrobe staples.', 'Easy-to-wear clothing and thoughtful details for everyday dressing.')),
    'home-living': ('Home', ('Furniture and home accents chosen to make everyday spaces feel welcoming.', 'Thoughtful furnishings, textiles and decorative pieces for a comfortable home.', 'A collection of furniture and useful details for lived-in spaces.')),
    'electronics': ('Electronics', ('Practical electronics and accessories for work, listening and everyday life.', 'A selection of useful devices and accessories for a connected day.', 'Everyday technology, from personal devices to essential accessories.')),
    'beauty': ('Beauty', ('Skincare, bath and beauty essentials for simple daily rituals.', 'A thoughtful selection of skincare and personal care favorites.', 'Beauty and self-care essentials chosen for everyday routines.')),
    'books': ('Bookshop', ('A neighborhood collection of fiction, nonfiction and books for curious readers.', 'Books for slow afternoons, new ideas and stories worth sharing.', 'A welcoming selection of novels, thoughtful reads and literary discoveries.')),
    'accessories': ('Accessories', ('Bags, jewelry and finishing touches for everyday outfits.', 'A considered assortment of jewelry, bags and small accessories.', 'Everyday accessories and distinctive details to complete a look.')),
    'sports': ('Sport', ('Sportswear and practical gear for movement, training and time outdoors.', 'Equipment and active essentials for everyday movement and outdoor pursuits.', 'A selection of sporting goods and activewear for an active routine.')),
    'food-grocery': ('Market', ('Pantry staples, snacks and carefully selected ingredients for everyday meals.', 'A neighborhood assortment of pantry goods and flavorful provisions.', 'Everyday groceries and pantry finds for cooking and sharing.')),
    'other': ('General Store', ('A varied collection of useful goods and thoughtful everyday finds.', 'Useful essentials and distinctive finds for everyday living.', 'A changing selection of practical goods and small discoveries.')),
}

def seed_store_records():
    rng = random.Random(42)
    ids = list(range(1001, 1199))
    dates = sorted(datetime(2025, 1, 1) + timedelta(days=rng.randrange(365)) for _ in ids)
    created = dict(zip(ids, dates))
    # Consume exactly the same tenant plan and status draws as the seed script.
    for _ in ids:
        rng.choices(['starter', 'business', 'enterprise'], weights=[70, 25, 5])
        rng.choices(['active', 'suspended'], weights=[95, 5])
    owners = ids + rng.choices(ids, weights=[1 / i for i in range(1, 199)], k=799)
    records = [(owner, created[owner] + timedelta(days=rng.randrange(180))) for owner in owners]
    records.sort(key=lambda row: row[1])
    return [
        (store_id, tenant_id, created_at, rng.choice(['USD', 'EUR', 'ILS']),
         rng.choices(['active', 'suspended'], weights=[90, 10])[0])
        for store_id, (tenant_id, created_at) in enumerate(records, 1001)
    ]

def seed_stores():
    return [(store_id, tenant_id, created_at) for store_id, tenant_id, created_at, _, _ in seed_store_records()]

def quote(value):
    return "'" + value.replace("'", "''") + "'"

def make_sql():
    rows = seed_stores()
    assert len(rows) == 997 and len(FIRST) * len(SECOND) >= len(rows)
    # A permutation spreads neighboring IDs across the vocabulary without collisions.
    names = [(FIRST[((i * 541) % 1024) // 32], SECOND[((i * 541) % 1024) % 32]) for i in range(len(rows))]
    assert len(set(names)) == len(rows)
    selects = [f"SELECT {sid} AS id, {tenant} AS tenant_id, {quote(created.isoformat(sep=' '))} AS created_at, {quote(a)} AS first_word, {quote(b)} AS second_word" for (sid, tenant, created), (a, b) in zip(rows, names)]
    cte = 'WITH seed AS (\n  ' + '\n  UNION ALL '.join(selects) + '\n)\n'
    suffix = 'CASE sc.slug\n' + ''.join(f"    WHEN {quote(slug)} THEN {quote(value[0])}\n" for slug, value in CATEGORIES.items()) + '  END'
    description = 'CASE sc.slug\n' + ''.join(f"    WHEN {quote(slug)} THEN ELT(MOD(FLOOR(s.id / 9), 3) + 1, " + ', '.join(map(quote, value[1])) + ')\n' for slug, value in CATEGORIES.items()) + '  END'
    joins = """FROM seed x
JOIN stores s ON s.id = x.id AND s.tenant_id = x.tenant_id
JOIN tenants t ON t.id = x.tenant_id
JOIN store_categories sc ON sc.id = s.store_category_id
WHERE s.created_at = x.created_at
  AND s.slug = CONCAT('lab-store-', x.id)
  AND s.name = CONCAT('Lab Store ', x.id)
  AND s.description IS NULL
  AND t.slug = CONCAT('lab-tenant-', x.tenant_id)
  AND t.name = CONCAT('Lab Business ', x.tenant_id)
  AND sc.slug IN (""" + ', '.join(map(quote, CATEGORIES)) + ')\n'
    name = f"CONCAT(x.first_word, ' ', x.second_word, ' ', {suffix})"
    header = '''-- REVIEW ONLY: generated by database/generators/generate_synthetic_store_identity.py.
-- No SQL has been executed. Select the intended database explicitly.
-- Requires the existing store_categories table and stores.store_category_id.
-- The seed reconstruction identifies 997 stores. The preview may return fewer:
-- renamed/edited stores, changed creation dates or tenants, non-NULL descriptions, and
-- unclassified or unknown-category stores are deliberately excluded. Review every candidate and
-- investigate omissions before executing the UPDATE. No categories are assigned.
-- Back up the original names/descriptions before manually running this proposal.
-- Fictional combinations are not checked against real-world trademarks or stores.
\n-- Preview the exact guarded candidate set and the proposed values.\n'''
    preview = cte + f"SELECT s.id, s.tenant_id, s.slug, sc.slug AS category, s.name AS old_name,\n  {name} AS proposed_name,\n  {description} AS proposed_description\n" + joins + 'ORDER BY s.id;\n\n'
    # MySQL permits a CTE before UPDATE. The same predicates are repeated to guard
    # changes between the preview and update; only two fields are written.
    update = cte + 'UPDATE stores s\nJOIN seed x ON s.id = x.id AND s.tenant_id = x.tenant_id\nJOIN tenants t ON t.id = x.tenant_id\nJOIN store_categories sc ON sc.id = s.store_category_id\n' + f'SET s.name = {name},\n    s.description = {description}\n' + joins.split('WHERE ', 1)[1].join(['WHERE ', '']) + ';\n'
    return header + preview + '-- Run only after reviewing the preview and selecting the correct database.\n' + update

if __name__ == '__main__':
    OUTPUT.write_text(make_sql(), encoding='utf-8')
    print(f'Wrote {OUTPUT} (997 seed identities; no database connection).')
