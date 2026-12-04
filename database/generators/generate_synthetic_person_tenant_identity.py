#!/usr/bin/env python3
"""Build review-only SQL for confirmed synthetic tenants/users; no DB connection.

Original generators are untouched. Proposals target only identities reconstructed
from their exact seeded sequences. The generated email proposal is optional.
"""
from datetime import datetime, timedelta
from pathlib import Path
import random

ROOT = Path(__file__).resolve().parents[1]
PROPOSALS = ROOT / 'proposals'
USER_COUNT = 99_998
BASE = datetime(2025, 1, 1)

# Each given-name bank starts with 12 mostly feminine and then 12 mostly
# masculine names. Families are grouped for plausible combinations; names are
# fictional combinations and do not identify actual people in the dataset.
PEOPLE = (
    ("Amina Layla Mariam Noor Salma Huda Dalia Hana Rania Yasmin Fatima Lina Omar Adam Karim Samir Zaid Sami Yazan Nabil Tareq Fadi Basel Rami", "Haddad Mansour Khalil Saleh Nasser Hamdan Farah Saad Masri Sharif Amin Darwish Ibrahim Rashed Jaber Zidan Bakri Odeh Karam Najjar Rahman Barakat Hamed Malik"),
    ("Amara Adaeze Chinwe Ifeoma Ngozi Zainab Funmi Sade Binta Aisha Kemi Esi Chidi Emeka Tunde Kofi Kwame Yaw Kojo Ayo Femi Obinna Musa Idris", "Okafor Mensah Adeyemi Diallo Owusu Bello Nwosu Boateng Mensima Kamara Okoye Balogun Baako Konate Osei Amadi Eze Mensimah Traore Abebe Dapaah Diop Nnamdi Adebayo"),
    ("Asha Nia Zuri Imani Wanjiku Mumbi Amina Neema Zawadi Halima Farida Eshe Baraka Jabari Kamau Otieno Tesfaye Dawit Abdi Musa Juma Kato Omari Daniel", "Mwangi Njoroge Otieno Kamau Odhiambo Wanjala Kiptoo Mugo Maina Okello Abebe Bekele Tadesse Desta Hassan Osman Ouma Achieng Were Mutua Karanja Wekesa Njeri Tesfaye"),
    ("Aditi Anika Priya Meera Kavya Anjali Neha Riya Pooja Nisha Diya Isha Aarav Arjun Ravi Rohan Kiran Nikhil Sameer Amit Dev Arman Vikram Suresh", "Sharma Patel Mehta Rao Iyer Nair Kapoor Joshi Singh Das Gupta Roy Desai Reddy Kumar Shah Malhotra Bhat Sen Khan Bose Varma Kulkarni Sethi"),
    ("Mei Lin Xinyi Jia Wen Yuna Lian Yue An Qi Lan Ning Wei Jun Hao Tao Ming Kai Chen Bo Peng Lei Jian Liang", "Chen Wang Li Zhang Liu Yang Huang Zhao Wu Zhou Xu Sun Ma Zhu Hu Lin Guo He Gao Luo Zheng Xie Song Tang"),
    ("Aiko Hana Yui Mei Sakura Emi Yuna Rin Kaori Nao Haruka Sora Haruto Ren Kaito Sota Hiro Yuto Kenji Akira Daichi Riku Masato Takumi", "Sato Suzuki Tanaka Watanabe Ito Yamamoto Nakamura Kobayashi Kato Yoshida Yamada Sasaki Yamaguchi Matsumoto Inoue Kimura Hayashi Shimizu Saito Mori Abe Ikeda Hashimoto Ishikawa"),
    ("Soojin Jiwon Minji Yuna Haeun Jihye Nari Sora Eunji Yuri Seoyeon Hana Minho Jisoo Hyunwoo Junho Taeyang Seojun Donghyun Jinwoo Hojun Youngho Joon Sungmin", "Kim Lee Park Choi Jung Kang Cho Yoon Jang Lim Han Shin Kwon Hwang Ahn Song Hong Seo Moon Yang Jeon Oh Bae Ryu"),
    ("Sofia Camila Lucia Valeria Elena Isabel Daniela Paula Carmen Natalia Teresa Mariana Mateo Diego Rafael Javier Andres Tomas Gabriel Luis Carlos Nicolas Pablo Emilio", "Garcia Rivera Morales Castillo Vega Navarro Rojas Silva Herrera Cruz Romero Mendoza Paredes Reyes Molina Salazar Mendez Fuentes Vargas Suarez Cabrera Ortega Flores Alvarez"),
    ("Emma Olivia Sophie Chloe Amelia Alice Grace Nora Eva Clara Lucy Maya Oliver Henry Thomas James Daniel Samuel Leo Julian Felix Arthur Isaac Lucas", "Bennett Parker Hughes Cooper Morgan Foster Walker Turner Reed Bailey Hayes Ellis Brooks Porter Miller Carter Griffin Russell Sullivan Palmer Dawson Fletcher Hunter Sutton"),
    ("Elise Amelie Camille Lea Margot Ines Juliette Celine Adele Manon Claire Noemie Louis Hugo Antoine Julien Luc Etienne Remy Theo Pascal Olivier Mathieu Simon", "Laurent Moreau Lefevre Girard Bernard Fournier Dubois Martin Mercier Perrin Rousseau Lambert Chevalier Durand Robert Petit Garnier Leclerc Faure Renard Marchand Bonnet Renaud Vincent"),
    ("Elena Mila Anya Katya Irina Nina Daria Alina Olga Vera Nadia Tania Ivan Mikhail Alexei Pavel Denis Anton Boris Roman Nikita Dmitri Stefan Marko", "Petrov Ivanov Sokolov Volkov Novak Kovac Horvat Popov Orlov Morozov Kozlov Pavlov Kuznetsov Vukovic Markovic Nikolic Jovanovic Dimitrov Stoyanov Nowak Kowalski Zielinski Baran Kaczmarek"),
    ("Aylin Elif Deniz Leyla Derya Selin Asli Ece Nazli Ceyda Mina Rana Arda Emre Kerem Can Deniz Baran Hakan Murat Orhan Tamer Eren Kaan", "Yilmaz Kaya Demir Sahin Celik Aydin Arslan Dogan Kilic Aslan Polat Yavuz Aksoy Erdem Kaplan Kurt Eren Demirel Ozturk Koc Kayaalp Karaca Tekin Ozdemir"),
    ("Anisa Putri Sari Maya Dewi Intan Ratna Ayu Citra Rina Lestari Nadia Aditya Budi Dimas Andi Rafi Agus Rizky Bayu Farhan Ilham Reza Wahyu", "Santoso Wijaya Pratama Saputra Setiawan Hidayat Nugroho Wibowo Kusuma Hartono Gunawan Kurniawan Lestari Sari Utami Putra Susanto Permana Cahyono Gunadi Surya Hadi Purnomo Nasution"),
    ("Sara Laleh Neda Shirin Parisa Yasmin Maryam Sahar Leila Darya Tara Roya Arash Reza Amir Kian Darius Ramin Farid Navid Omid Shahin Kamran Nima", "Farhadi Rahimi Karimi Moradi Ahmadi Bahrami Tavakoli Sadeghi Rostami Najafi Azimi Asadi Mohammadi Kiani Nouri Jalali Darvishi Kaviani Davari Taheri Yavari Maleki Zamani Abbasi"),
)
PEOPLE = tuple((tuple(given.split()), tuple(family.split())) for given, family in PEOPLE)

COMPANY_FIRST = ('Alder Amber Arbor Atlas Birch Briar Cedar Clover Copper Dune Elm Fern Hearth Hazel Juniper Laurel Maple Olive').split()
COMPANY_SECOND = (
    'Vale Trading', 'Ridge Collective', 'Harbor Goods', 'Grove Company',
    'Field Supply', 'Lane Partners', 'Stone Ventures', 'Bay Studio',
    'Meadow Enterprises', 'Oak Merchants', 'Point Holdings',
)


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def tenants():
    rng = random.Random(42)
    ids = list(range(1001, 1199))
    dates = sorted(BASE + timedelta(days=rng.randrange(365)) for _ in ids)
    rows = []
    for index, (tenant_id, created) in enumerate(zip(ids, dates)):
        plan = rng.choices(['starter', 'business', 'enterprise'], weights=[70, 25, 5])[0]
        status = rng.choices(['active', 'suspended'], weights=[95, 5])[0]
        combination = (index * 73) % 198
        name = f'{COMPANY_FIRST[combination // 11]} {COMPANY_SECOND[combination % 11]}'
        rows.append((tenant_id, created, plan, status, name))
    assert len(rows) == 198 and len({r[4] for r in rows}) == 198
    return rows


def person_name(index):
    group = index % len(PEOPLE)
    sequence = index // len(PEOPLE)
    given, family = PEOPLE[group]
    first_idx = (sequence * 7 + group * 3) % 24
    last_idx = ((sequence // 24) * 5 + group * 7) % 24
    first = given[first_idx]
    last = family[last_idx]
    if last == first:
        last = family[(last_idx + 1) % 24]
    layer = sequence // (24 * 24)
    if layer < 2:
        return f'{first} {last}'
    middle_idx = (first_idx // 12) * 12 + ((first_idx % 12 + 1 + (layer - 2) % 11) % 12)
    while given[middle_idx] in (first, last):
        middle_idx = (first_idx // 12) * 12 + ((middle_idx % 12 + 1) % 12)
    return f'{first} {given[middle_idx]} {last}'


def users():
    rng = random.Random(42)
    for index in range(USER_COUNT):
        status = 'active' if index < 198 else rng.choices(['active', 'disabled'], weights=[97, 3])[0]
        yield (10001 + index, BASE + timedelta(minutes=index * 5), status, person_name(index))


def email_for(user_id, name):
    return f"{name.lower().replace(' ', '.')}.{user_id}@people.example.test"


def inserts(table, columns, rows, batch=1000):
    output = []
    for offset in range(0, len(rows), batch):
        values = ',\n'.join('  (' + ', '.join(quote(v) if isinstance(v, str) else str(v) for v in row) + ')' for row in rows[offset:offset + batch])
        output.append(f'INSERT INTO {table} ({columns}) VALUES\n{values};\n')
    return '\n'.join(output)


DB_GUARD = """@matjari_target_database IS NOT NULL
  AND BINARY DATABASE() = BINARY @matjari_target_database
  AND LOCATE('bench', LOWER(DATABASE())) = 0
  AND LOWER(DATABASE()) NOT IN ('matjari_test', 'shopdb')"""

TENANT_GUARDS = """t.id = x.tenant_id AND t.created_at = x.created_at
  AND BINARY t.name = BINARY CONCAT('Lab Business ', x.tenant_id)
  AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
  AND BINARY t.plan = BINARY x.plan AND BINARY t.status = BINARY x.status"""

USER_COMMON = """u.id = x.user_id AND u.created_at = x.created_at
  AND BINARY u.email = BINARY CONCAT('lab-user-', x.user_id, '@example.test')
  AND BINARY u.password_hash = BINARY 'TEST_ONLY'
  AND BINARY u.platform_role = BINARY 'customer'
  AND BINARY u.status = BINARY x.status"""


def header(label, extra=''):
    return f'''-- REVIEW-ONLY PROPOSAL: {label}. No SQL has been executed.
-- Use ONE fresh SQL session and execute sections individually, NEVER as a batch.
-- Start on a disposable restored copy. Coordinate a maintenance window, verify
-- backups, select the intended non-benchmark database, and verify the seed provenance.
-- Two session-local temporary tables are used; they survive ROLLBACK until session end.
-- The target variable and confirmation flag default to NULL/0, so no target rows
-- can be updated accidentally. No COMMIT is included. Automatic updated_at changes.
-- Exact matching current values cannot prove a record was never edited and restored.
{extra}-- Set the target only after verifying SELECT DATABASE(), server and backups:
SET @matjari_target_database = NULL;
-- SET @matjari_target_database = '<explicit-reviewed-database-name>';
SET @matjari_identity_confirm = 0;

'''


def seed_table(kind):
    if kind == 'tenant':
        values = [(i, d.isoformat(sep=' '), plan, status, name) for i, d, plan, status, name in tenants()]
        return '''CREATE TEMPORARY TABLE matjari_identity_seed (
  tenant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  created_at DATETIME(3) NOT NULL,
  plan VARCHAR(20) NOT NULL,
  status VARCHAR(12) NOT NULL,
  proposed_name VARCHAR(180) NOT NULL
) ENGINE=InnoDB;
''' + inserts('matjari_identity_seed', 'tenant_id, created_at, plan, status, proposed_name', values)
    values = [(i, d.isoformat(sep=' '), status, name) for i, d, status, name in users()]
    return '''CREATE TEMPORARY TABLE matjari_identity_seed (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  created_at DATETIME(3) NOT NULL,
  status VARCHAR(12) NOT NULL,
  proposed_name VARCHAR(160) NOT NULL
) ENGINE=InnoDB;
''' + inserts('matjari_identity_seed', 'user_id, created_at, status, proposed_name', values)


def make_tenant_sql():
    extra = '''-- IMPORTANT: complete store classification and store renaming BEFORE tenant
-- renaming; both store proposals require the original Lab Business tenant names.
-- SET @matjari_store_proposals_complete = 1; only after reviewing their outcomes.
SET @matjari_store_proposals_complete = 0;
'''
    return header('198 synthetic tenant names', extra) + seed_table('tenant') + f'''
CREATE TEMPORARY TABLE matjari_identity_review (
  tenant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  proposed_name VARCHAR(180) NOT NULL
) ENGINE=InnoDB;
SELECT COUNT(*) AS expected_tenants FROM matjari_identity_seed;
START TRANSACTION;
INSERT INTO matjari_identity_review (tenant_id, proposed_name)
SELECT x.tenant_id, x.proposed_name FROM matjari_identity_seed x
JOIN tenants t ON t.id = x.tenant_id
WHERE {DB_GUARD} AND {TENANT_GUARDS};

-- Preview ALL eligible rows and separately inspect every excluded seed identity.
SELECT r.tenant_id, t.name AS original_name, t.slug, t.plan, t.status,
       t.created_at, r.proposed_name FROM matjari_identity_review r
JOIN tenants t ON t.id = r.tenant_id ORDER BY r.tenant_id;
SELECT COUNT(*) AS reviewed_tenants, COUNT(DISTINCT proposed_name) AS distinct_proposed_names
FROM matjari_identity_review;
SELECT x.tenant_id, t.name, t.slug, t.created_at, t.plan, t.status
FROM matjari_identity_seed x LEFT JOIN tenants t ON t.id=x.tenant_id
LEFT JOIN matjari_identity_review r ON r.tenant_id=x.tenant_id
WHERE r.tenant_id IS NULL ORDER BY x.tenant_id;
-- Inspect proposed-name collisions with other tenants; names are not unique keys.
SELECT r.tenant_id, r.proposed_name, t.id AS existing_tenant_id
FROM matjari_identity_review r JOIN tenants t ON t.name = r.proposed_name
WHERE t.id <> r.tenant_id ORDER BY r.tenant_id;

-- Lock and recheck exact reviewed rows. The returned count must equal reviewed_tenants.
SELECT r.tenant_id FROM matjari_identity_review r
JOIN matjari_identity_seed x ON x.tenant_id=r.tenant_id
JOIN tenants t ON t.id=x.tenant_id
WHERE {DB_GUARD} AND {TENANT_GUARDS}
  AND BINARY r.proposed_name = BINARY x.proposed_name ORDER BY r.tenant_id FOR UPDATE;
-- STOP. Review every candidate, exclusion, collision and locked-row count.
-- Only when store classification/renaming are complete and review passes, run:
-- SET @matjari_store_proposals_complete = 1;
-- SET @matjari_identity_confirm = 1;
UPDATE tenants t JOIN matjari_identity_review r ON r.tenant_id=t.id
JOIN matjari_identity_seed x ON x.tenant_id=r.tenant_id
SET t.name = r.proposed_name
WHERE @matjari_identity_confirm = 1 AND @matjari_store_proposals_complete = 1
  AND {DB_GUARD} AND {TENANT_GUARDS}
  AND BINARY r.proposed_name = BINARY x.proposed_name;
SET @matjari_identity_updated = ROW_COUNT();
SELECT @matjari_identity_updated AS updated_tenants, COUNT(*) AS reviewed_tenants FROM matjari_identity_review;
SELECT COUNT(*) AS mismatches FROM matjari_identity_review r
JOIN matjari_identity_seed x ON x.tenant_id=r.tenant_id
LEFT JOIN tenants t ON t.id=r.tenant_id
WHERE t.id IS NULL OR NOT (BINARY t.name = BINARY r.proposed_name)
  OR NOT (t.created_at = x.created_at AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
          AND BINARY t.plan = BINARY x.plan AND BINARY t.status = BINARY x.status);
-- STOP. Require updated_tenants = reviewed_tenants and mismatches = 0.
-- Inspect the result, then choose ONE manually: COMMIT; or ROLLBACK;
'''


def make_user_sql(email=False):
    label = 'OPTIONAL email update for 99,998 confirmed synthetic users' if email else '99,998 confirmed synthetic user names'
    extra = '''-- OPTIONAL: run only after the user-name proposal and explicit dependency review.
-- Email is a login identifier, may be referenced by external systems, and is unique.
-- Verify other integrations, copied data, and collisions before enabling the update.
-- SET @matjari_email_dependencies_reviewed = 1; only after that review.
SET @matjari_email_dependencies_reviewed = 0;
''' if email else ''
    original_name_guard = "BINARY u.full_name = BINARY x.proposed_name" if email else "BINARY u.full_name = BINARY CONCAT('Lab User ', x.user_id)"
    guard = USER_COMMON + '\n  AND ' + original_name_guard
    proposed = "CONCAT(REPLACE(LOWER(x.proposed_name), ' ', '.'), '.', x.user_id, '@people.example.test')" if email else 'x.proposed_name'
    col = 'email' if email else 'full_name'
    size = 254 if email else 160
    collision = '''-- STOP if proposed addresses duplicate each other or if any is already
-- assigned to another user. Review external dependencies separately; the
-- unique key also rejects collisions.
SELECT proposed_value, COUNT(*) AS proposed_count FROM matjari_identity_review
GROUP BY proposed_value HAVING COUNT(*) > 1;
SELECT r.user_id, r.proposed_value, other.id AS conflicting_user_id
FROM matjari_identity_review r JOIN users other ON other.email = r.proposed_value
WHERE other.id <> r.user_id ORDER BY r.user_id;
''' if email else ''
    flag = ' AND @matjari_email_dependencies_reviewed = 1' if email else ''
    extra_set = '-- SET @matjari_email_dependencies_reviewed = 1;\n' if email else ''
    after = "BINARY u.full_name = BINARY x.proposed_name" if email else "BINARY u.email = BINARY CONCAT('lab-user-', x.user_id, '@example.test')"
    return header(label, extra) + seed_table('user') + f'''
CREATE TEMPORARY TABLE matjari_identity_review (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  proposed_value VARCHAR({size}) NOT NULL
) ENGINE=InnoDB;
SELECT COUNT(*) AS expected_seed_users FROM matjari_identity_seed;
START TRANSACTION;
INSERT INTO matjari_identity_review (user_id, proposed_value)
SELECT x.user_id, {proposed} FROM matjari_identity_seed x
JOIN users u ON u.id = x.user_id
WHERE {DB_GUARD} AND {guard};

-- Preview ALL eligible rows; export the result if needed. Separately inspect
-- excluded seed IDs. The seed contains 99,998 users, not the baseline accounts.
SELECT r.user_id, u.full_name AS current_name, u.email AS current_email,
       u.status, u.created_at, r.proposed_value
FROM matjari_identity_review r JOIN users u ON u.id=r.user_id ORDER BY r.user_id;
SELECT COUNT(*) AS reviewed_users, COUNT(DISTINCT proposed_value) AS distinct_proposed_values
FROM matjari_identity_review;
SELECT x.user_id, u.full_name, u.email, u.status, u.created_at
FROM matjari_identity_seed x LEFT JOIN users u ON u.id=x.user_id
LEFT JOIN matjari_identity_review r ON r.user_id=x.user_id
WHERE r.user_id IS NULL ORDER BY x.user_id;
{collision}
-- Lock and recheck exact reviewed rows. The returned count must equal reviewed_users.
SELECT r.user_id FROM matjari_identity_review r
JOIN matjari_identity_seed x ON x.user_id=r.user_id
JOIN users u ON u.id=x.user_id
WHERE {DB_GUARD} AND {guard}
  AND BINARY r.proposed_value = BINARY {proposed} ORDER BY r.user_id FOR UPDATE;
-- STOP. Review candidates, exclusions, any collisions and locked-row count.
{extra_set}-- SET @matjari_identity_confirm = 1; -- only after the entire review succeeds
UPDATE users u JOIN matjari_identity_review r ON r.user_id=u.id
JOIN matjari_identity_seed x ON x.user_id=r.user_id
SET u.{col} = r.proposed_value
WHERE @matjari_identity_confirm = 1{flag} AND {DB_GUARD} AND {guard}
  AND BINARY r.proposed_value = BINARY {proposed};
SET @matjari_identity_updated = ROW_COUNT();
SELECT @matjari_identity_updated AS updated_users, COUNT(*) AS reviewed_users FROM matjari_identity_review;
SELECT COUNT(*) AS mismatches FROM matjari_identity_review r
JOIN matjari_identity_seed x ON x.user_id=r.user_id
LEFT JOIN users u ON u.id=r.user_id
WHERE u.id IS NULL OR NOT (BINARY u.{col} = BINARY r.proposed_value)
  OR NOT (u.created_at=x.created_at AND BINARY u.password_hash = BINARY 'TEST_ONLY'
          AND BINARY u.platform_role = BINARY 'customer' AND BINARY u.status = BINARY x.status
          AND {after});
-- STOP. Require updated_users = reviewed_users, zero mismatches and, for email,
-- zero collisions. On ANY error or failed check, ROLLBACK. Only then manually
-- choose ONE: COMMIT; or ROLLBACK; Close the session before retrying.
'''


def main():
    assert all(len(given) == 24 and len(family) == 24 for given, family in PEOPLE)
    records = list(users())
    assert len(records) == USER_COUNT
    emails = [email_for(user_id, name) for user_id, _, _, name in records]
    assert len(set(emails)) == USER_COUNT and all(len(email) <= 254 for email in emails)
    PROPOSALS.mkdir(exist_ok=True)
    for path, content in (
        ('rename_synthetic_tenants.sql', make_tenant_sql()),
        ('rename_synthetic_users.sql', make_user_sql()),
        ('optional_synthetic_user_emails.sql', make_user_sql(email=True)),
    ):
        (PROPOSALS / path).write_text(content, encoding='utf-8')
        print(f'Wrote {PROPOSALS / path} (review only).')


if __name__ == '__main__':
    main()
