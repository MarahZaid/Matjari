# Synthetic tenant and user identity proposals

These files are **review proposals only**. No SQL has been executed and no target database has been inspected. Generate them deterministically from the repository root with:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 database/generators/generate_synthetic_person_tenant_identity.py
```

| Proposal | Scope and explicitly updated column |
| --- | --- |
| [`rename_synthetic_tenants.sql`](rename_synthetic_tenants.sql) | 198 reconstructed lab tenants; `tenants.name` |
| [`rename_synthetic_users.sql`](rename_synthetic_users.sql) | 99,998 reconstructed lab users; `users.full_name` |
| [`optional_synthetic_user_emails.sql`](optional_synthetic_user_emails.sql) | Optional, after user-name update and dependency review; `users.email` |

The checked-in original user generator produces **99,998**, IDs 10001–109998. Two additional baseline/manually created accounts have no matching seed provenance and are excluded. Names combine curated, geographically varied fictional names; duplicates are possible. Tenant names are unique within the generated 198, but are not checked against real-world names or existing database rows. Generated email addresses use `people.example.test`, a reserved `.test` domain, and include the generated user ID to distinguish them. No email changes are part of either name proposal.

## Guards and limits

Tenant proposals match the original ID, name, slug, plan, status and creation timestamp. User proposals match the original ID, placeholder name and email, exact `TEST_ONLY` password hash, default `customer` platform role, status and creation timestamp. The optional email proposal requires the deterministic proposed user name instead of the placeholder name, so run the user-name proposal first if both are desired. Accounts with real password hashes, a changed role, changed guarded values, or unverified IDs are skipped. Matching current values cannot prove a record was never edited and restored or manually created to be identical; independently verify provenance and exclusions before use.

Only the named columns are assigned. IDs, slugs, relationships, memberships, roles, plans, statuses, creation timestamps, and password hashes are not assigned; `updated_at` may automatically change. Existing audit-log rows are not modified by these SQL statements, though applications that join current user or tenant names may display the new names beside older entries. Before execution, inspect the actual target schema and any triggers or external integrations; repository inspection cannot establish what a live database or another team has added. Direct SQL does not create API audit entries, so record the operator, approved scope and result separately. Take a restorable backup and preserve before/after snapshots for verification.

## Email dependency review

Repository inspection found that `users.email` is a unique key in `001_create_matjari.sql`; the API uses it for login and registration and the admin user page uses it for display/search. The original lab generator emits `lab-user-<id>@example.test` with `TEST_ONLY`; the current API rejects that marker as a login password hash. Relationships in the checked-in schema reference user IDs rather than email. The separate loading benchmark reads `benchmark_users.tsv` and loads its own benchmark tables; its input and benchmark databases must remain untouched. No checked-in consumer of the exact lab email pattern was found outside the generator, but external scripts, shared databases, triggers, exports, authentication systems and team workflows were not inspected. Confirm those dependencies with their owners before considering the optional email proposal. It deliberately defaults its dependency-confirmation variable to zero and previews conflicts against the actual `users.email` unique key. Confirm the temporary review column and the actual email column use compatible collations so the collision query reflects the target unique index; stop on any error or conflict.

## Execution order and manual verification

1. Agree on scope with the team. Test only on a disposable restored copy first; verify server, schema, triggers, SQL mode, character set/collations and backup. **Do not use a benchmark database.** The proposals have no `USE` statement, require an explicitly entered matching database name, and reject database names containing `bench` as well as `matjari_test` and `shopdb`. These name checks cannot identify every possible benchmark database; the operator must verify the target independently.
2. Complete and verify **store classification → store renaming → tenant renaming**, in that order. Both existing store proposals compare the original `Lab Business <id>` tenant name; changing tenant names first causes them to skip rows. The tenant proposal requires a separate manual confirmation that store work is complete. Investigate skipped/edited rows; do not weaken guards to reach a target count.
3. Review the user-name proposal independently. Run the optional email proposal only after user names have been applied and after external dependency and collision checks have passed. Existing login and manually created accounts must be outside the candidate set.
4. For each proposal, use a **fresh session**, execute sections individually, set the exact target database variable only after verifying the selected non-benchmark database, and review every eligible row and exclusion. Check proposed tenant names or emails for collisions, compare the locked-row count to the reviewed count, and arm the confirmation flag only after review. The email proposal additionally requires the dependency-review flag. Temporary tables survive rollback until the session ends.
5. After the guarded update, compare the affected count to the reviewed count and require zero mismatches. On any error, collision, count discrepancy or unexpected change, `ROLLBACK`; only manually `COMMIT` after all checks succeed. Confirm the snapshots and relationships, unchanged creation timestamps/statuses/roles/password hashes, unchanged audit-log rows, and expected `updated_at` behavior. Large user transactions may lock many rows and need a coordinated maintenance window.

The offline tests validate reconstruction and proposal generation only. They do not parse or execute SQL, prove provenance of live rows, verify external dependencies, or test MySQL syntax, locking or rollback. Execute nothing against a shared or benchmark database until the owner has reviewed and tested the proposals on a disposable copy.
