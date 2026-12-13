"""Generate canonical catalogue TSVs with a deterministic PCG-independent seed."""
import argparse
import hashlib
import json
import random
from pathlib import Path

COLUMNS = {
    "tenants": "id,name,slug,status",
    "stores": "id,tenant_id,name,slug,currency,status",
    "categories": "id,tenant_id,store_id,name,slug",
    "products": "id,tenant_id,store_id,category_id,sku,name,description,price,currency,active,created_at",
    "inventory": "product_id,tenant_id,store_id,quantity_on_hand,reserved_quantity",
}
TEXT = [('Coffee Grinder', 'مطحنة قهوة'), ('Wireless Headphones', 'سماعات لاسلكية'),
        ('Electric Kettle', 'غلاية كهربائية'), ('Reading Lamp', 'مصباح قراءة'),
        ('Travel Mug', 'كوب سفر'), ('Studio Microphone', 'ميكروفون استوديو')]


def rows(count, seed):
    rng = random.Random(seed)
    for tenant in range(1, 41):
        yield 'tenants', (tenant, f'Benchmark tenant {tenant}', f'bench-t{tenant}',
                          'suspended' if tenant == 40 else 'active')
    for store in range(1, 201):
        tenant = (store - 1) // 5 + 1
        currency = ('USD', 'EUR', 'ILS')[store % 3]
        yield 'stores', (store, tenant, f'Benchmark store {store}', f'bench-s{store}', currency,
                         'suspended' if store in (190, 191) else 'active')
        for k, pair in enumerate(TEXT):
            yield 'categories', ((store - 1) * len(TEXT) + k + 1, tenant, store, pair[0], f'category-{k + 1}')
    weights = [1/(rank**1.12) for rank in range(1, 197)]
    for product in range(1, count + 1):
        store = rng.choices(range(1, 197), weights=weights)[0]
        tenant = (store - 1) // 5 + 1
        subtype = rng.choices(range(len(TEXT)), weights=[37, 24, 17, 12, 7, 3])[0]
        english, arabic = TEXT[subtype]
        style = rng.randrange(3)
        name = [english, arabic, f'{english} {arabic}'][style]
        if product % 101 == 0:
            name += ' commonprobe'
        category = None if rng.random() < .06 else (store - 1) * len(TEXT) + subtype + 1
        cents = (subtype + 1) * 800 + 99 + 100 * min(350, int(rng.expovariate(.045)))
        currency = ('USD', 'EUR', 'ILS')[store % 3] if rng.random() < .93 else ('USD', 'ILS', 'EUR')[store % 3]
        date = f'2026-01-{1+product%28:02d} {product%24:02d}:00:00.{(product//240)%1000:03d}'
        yield 'products', (product, tenant, store, category, f'BENCH-{product}', name, f'{arabic} | {english}',
                           f'{cents//100}.{cents%100:02d}', currency, int(rng.random() >= .06), date)
        condition = rng.random()
        if condition >= .02:
            on_hand = 0 if condition < .16 else rng.randint(1, 25 + 5*subtype)
            reserved = on_hand if condition < .32 else rng.randint(0, on_hand // 2)
            yield 'inventory', (product, tenant, store, on_hand, reserved)


def generate(directory, count, seed=28102):
    assert count in (10_000, 100_000)
    directory.mkdir(parents=True)
    files = {table: (directory / (table+'.tsv')).open('wb') for table in COLUMNS}
    sums = {table: hashlib.sha256() for table in COLUMNS}
    counts = dict.fromkeys(COLUMNS, 0)
    try:
        for table, row in rows(count, seed):
            assert all(value is None or not any(ch in str(value) for ch in '\t\r\n\\') for value in row)
            line = ('\t'.join(r'\N' if v is None else str(v) for v in row)+'\n').encode()
            files[table].write(line)
            sums[table].update(line)
            counts[table] += 1
    finally:
        for file in files.values():
            file.close()
    manifest = {'seed':seed,'prng':'Python random.Random MT19937','products':count,
                'source':'provisional 40 tenants / 200 stores; no Orders or Events data',
                'tables':{t:{'rows':counts[t],'sha256':sums[t].hexdigest(),'columns':COLUMNS[t]} for t in COLUMNS}}
    (directory/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('products',type=int,choices=[10_000,100_000])
    args = parser.parse_args()
    generate(args.directory,args.products)
