-- REVIEW-ONLY PROPOSAL: 198 synthetic tenant names. No SQL has been executed.
-- Use ONE fresh SQL session and execute sections individually, NEVER as a batch.
-- Start on a disposable restored copy. Coordinate a maintenance window, verify
-- backups, select the intended non-benchmark database, and verify the seed provenance.
-- Two session-local temporary tables are used; they survive ROLLBACK until session end.
-- The target variable and confirmation flag default to NULL/0, so no target rows
-- can be updated accidentally. No COMMIT is included. Automatic updated_at changes.
-- Exact matching current values cannot prove a record was never edited and restored.
-- IMPORTANT: complete store classification and store renaming BEFORE tenant
-- renaming; both store proposals require the original Lab Business tenant names.
-- SET @matjari_store_proposals_complete = 1; only after reviewing their outcomes.
SET @matjari_store_proposals_complete = 0;
-- Set the target only after verifying SELECT DATABASE(), server and backups:
SET @matjari_target_database = NULL;
-- SET @matjari_target_database = '<explicit-reviewed-database-name>';
SET @matjari_identity_confirm = 0;

CREATE TEMPORARY TABLE matjari_identity_seed (
  tenant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  created_at DATETIME(3) NOT NULL,
  plan VARCHAR(20) NOT NULL,
  status VARCHAR(12) NOT NULL,
  proposed_name VARCHAR(180) NOT NULL
) ENGINE=InnoDB;
INSERT INTO matjari_identity_seed (tenant_id, created_at, plan, status, proposed_name) VALUES
  (1001, '2025-01-01 00:00:00', 'starter', 'active', 'Alder Vale Trading'),
  (1002, '2025-01-02 00:00:00', 'starter', 'active', 'Cedar Bay Studio'),
  (1003, '2025-01-04 00:00:00', 'starter', 'suspended', 'Hazel Grove Company'),
  (1004, '2025-01-06 00:00:00', 'business', 'active', 'Amber Point Holdings'),
  (1005, '2025-01-10 00:00:00', 'starter', 'active', 'Copper Stone Ventures'),
  (1006, '2025-01-13 00:00:00', 'starter', 'active', 'Laurel Harbor Goods'),
  (1007, '2025-01-14 00:00:00', 'starter', 'active', 'Atlas Oak Merchants'),
  (1008, '2025-01-16 00:00:00', 'starter', 'active', 'Elm Lane Partners'),
  (1009, '2025-01-17 00:00:00', 'starter', 'active', 'Olive Ridge Collective'),
  (1010, '2025-01-17 00:00:00', 'starter', 'active', 'Briar Meadow Enterprises'),
  (1011, '2025-01-23 00:00:00', 'starter', 'active', 'Hearth Field Supply'),
  (1012, '2025-01-24 00:00:00', 'starter', 'active', 'Amber Vale Trading'),
  (1013, '2025-01-25 00:00:00', 'starter', 'active', 'Clover Bay Studio'),
  (1014, '2025-01-29 00:00:00', 'starter', 'active', 'Juniper Grove Company'),
  (1015, '2025-01-30 00:00:00', 'starter', 'active', 'Arbor Point Holdings'),
  (1016, '2025-02-02 00:00:00', 'business', 'active', 'Dune Stone Ventures'),
  (1017, '2025-02-03 00:00:00', 'starter', 'active', 'Maple Harbor Goods'),
  (1018, '2025-02-05 00:00:00', 'starter', 'active', 'Birch Oak Merchants'),
  (1019, '2025-02-05 00:00:00', 'starter', 'active', 'Fern Lane Partners'),
  (1020, '2025-02-06 00:00:00', 'starter', 'active', 'Alder Ridge Collective'),
  (1021, '2025-02-10 00:00:00', 'business', 'active', 'Cedar Meadow Enterprises'),
  (1022, '2025-02-10 00:00:00', 'starter', 'active', 'Hazel Field Supply'),
  (1023, '2025-02-10 00:00:00', 'starter', 'active', 'Arbor Vale Trading'),
  (1024, '2025-02-13 00:00:00', 'business', 'active', 'Copper Bay Studio'),
  (1025, '2025-02-14 00:00:00', 'starter', 'active', 'Laurel Grove Company'),
  (1026, '2025-02-16 00:00:00', 'starter', 'active', 'Atlas Point Holdings'),
  (1027, '2025-02-17 00:00:00', 'starter', 'active', 'Elm Stone Ventures'),
  (1028, '2025-02-17 00:00:00', 'starter', 'active', 'Olive Harbor Goods'),
  (1029, '2025-02-19 00:00:00', 'business', 'active', 'Briar Oak Merchants'),
  (1030, '2025-02-21 00:00:00', 'starter', 'active', 'Hearth Lane Partners'),
  (1031, '2025-02-22 00:00:00', 'starter', 'active', 'Amber Ridge Collective'),
  (1032, '2025-02-22 00:00:00', 'business', 'active', 'Clover Meadow Enterprises'),
  (1033, '2025-02-24 00:00:00', 'starter', 'active', 'Juniper Field Supply'),
  (1034, '2025-02-26 00:00:00', 'business', 'active', 'Atlas Vale Trading'),
  (1035, '2025-02-27 00:00:00', 'starter', 'active', 'Dune Bay Studio'),
  (1036, '2025-02-27 00:00:00', 'starter', 'active', 'Maple Grove Company'),
  (1037, '2025-02-27 00:00:00', 'business', 'active', 'Birch Point Holdings'),
  (1038, '2025-02-28 00:00:00', 'starter', 'active', 'Fern Stone Ventures'),
  (1039, '2025-03-05 00:00:00', 'business', 'active', 'Alder Harbor Goods'),
  (1040, '2025-03-06 00:00:00', 'starter', 'active', 'Cedar Oak Merchants'),
  (1041, '2025-03-07 00:00:00', 'starter', 'active', 'Hazel Lane Partners'),
  (1042, '2025-03-12 00:00:00', 'business', 'active', 'Arbor Ridge Collective'),
  (1043, '2025-03-13 00:00:00', 'starter', 'active', 'Copper Meadow Enterprises'),
  (1044, '2025-03-13 00:00:00', 'starter', 'active', 'Laurel Field Supply'),
  (1045, '2025-03-15 00:00:00', 'starter', 'active', 'Birch Vale Trading'),
  (1046, '2025-03-20 00:00:00', 'starter', 'active', 'Elm Bay Studio'),
  (1047, '2025-03-20 00:00:00', 'starter', 'active', 'Olive Grove Company'),
  (1048, '2025-03-21 00:00:00', 'business', 'active', 'Briar Point Holdings'),
  (1049, '2025-03-22 00:00:00', 'business', 'active', 'Hearth Stone Ventures'),
  (1050, '2025-03-23 00:00:00', 'starter', 'active', 'Amber Harbor Goods'),
  (1051, '2025-03-23 00:00:00', 'starter', 'active', 'Clover Oak Merchants'),
  (1052, '2025-03-24 00:00:00', 'starter', 'active', 'Juniper Lane Partners'),
  (1053, '2025-03-25 00:00:00', 'starter', 'active', 'Atlas Ridge Collective'),
  (1054, '2025-03-25 00:00:00', 'starter', 'active', 'Dune Meadow Enterprises'),
  (1055, '2025-03-29 00:00:00', 'starter', 'active', 'Maple Field Supply'),
  (1056, '2025-04-02 00:00:00', 'starter', 'active', 'Briar Vale Trading'),
  (1057, '2025-04-09 00:00:00', 'business', 'active', 'Fern Bay Studio'),
  (1058, '2025-04-12 00:00:00', 'starter', 'active', 'Alder Grove Company'),
  (1059, '2025-04-12 00:00:00', 'starter', 'active', 'Cedar Point Holdings'),
  (1060, '2025-04-18 00:00:00', 'starter', 'active', 'Hazel Stone Ventures'),
  (1061, '2025-04-19 00:00:00', 'starter', 'active', 'Arbor Harbor Goods'),
  (1062, '2025-04-19 00:00:00', 'starter', 'active', 'Copper Oak Merchants'),
  (1063, '2025-04-21 00:00:00', 'starter', 'active', 'Laurel Lane Partners'),
  (1064, '2025-04-22 00:00:00', 'starter', 'suspended', 'Birch Ridge Collective'),
  (1065, '2025-04-23 00:00:00', 'business', 'active', 'Elm Meadow Enterprises'),
  (1066, '2025-04-23 00:00:00', 'starter', 'active', 'Olive Field Supply'),
  (1067, '2025-04-23 00:00:00', 'business', 'active', 'Cedar Vale Trading'),
  (1068, '2025-04-25 00:00:00', 'business', 'active', 'Hearth Bay Studio'),
  (1069, '2025-04-27 00:00:00', 'business', 'active', 'Amber Grove Company'),
  (1070, '2025-04-28 00:00:00', 'starter', 'active', 'Clover Point Holdings'),
  (1071, '2025-04-30 00:00:00', 'starter', 'active', 'Juniper Stone Ventures'),
  (1072, '2025-04-30 00:00:00', 'starter', 'active', 'Atlas Harbor Goods'),
  (1073, '2025-05-03 00:00:00', 'starter', 'active', 'Dune Oak Merchants'),
  (1074, '2025-05-04 00:00:00', 'business', 'active', 'Maple Lane Partners'),
  (1075, '2025-05-06 00:00:00', 'starter', 'active', 'Briar Ridge Collective'),
  (1076, '2025-05-06 00:00:00', 'starter', 'active', 'Fern Meadow Enterprises'),
  (1077, '2025-05-07 00:00:00', 'starter', 'suspended', 'Alder Field Supply'),
  (1078, '2025-05-09 00:00:00', 'starter', 'active', 'Clover Vale Trading'),
  (1079, '2025-05-15 00:00:00', 'business', 'active', 'Hazel Bay Studio'),
  (1080, '2025-05-15 00:00:00', 'starter', 'active', 'Arbor Grove Company'),
  (1081, '2025-05-16 00:00:00', 'starter', 'active', 'Copper Point Holdings'),
  (1082, '2025-05-16 00:00:00', 'starter', 'active', 'Laurel Stone Ventures'),
  (1083, '2025-05-17 00:00:00', 'starter', 'active', 'Birch Harbor Goods'),
  (1084, '2025-05-17 00:00:00', 'starter', 'active', 'Elm Oak Merchants'),
  (1085, '2025-05-18 00:00:00', 'business', 'suspended', 'Olive Lane Partners'),
  (1086, '2025-05-19 00:00:00', 'starter', 'active', 'Cedar Ridge Collective'),
  (1087, '2025-05-21 00:00:00', 'starter', 'active', 'Hearth Meadow Enterprises'),
  (1088, '2025-05-23 00:00:00', 'starter', 'active', 'Amber Field Supply'),
  (1089, '2025-05-23 00:00:00', 'business', 'suspended', 'Copper Vale Trading'),
  (1090, '2025-05-23 00:00:00', 'business', 'active', 'Juniper Bay Studio'),
  (1091, '2025-05-29 00:00:00', 'starter', 'active', 'Atlas Grove Company'),
  (1092, '2025-05-31 00:00:00', 'business', 'active', 'Dune Point Holdings'),
  (1093, '2025-05-31 00:00:00', 'starter', 'active', 'Maple Stone Ventures'),
  (1094, '2025-06-02 00:00:00', 'business', 'active', 'Briar Harbor Goods'),
  (1095, '2025-06-07 00:00:00', 'starter', 'active', 'Fern Oak Merchants'),
  (1096, '2025-06-11 00:00:00', 'business', 'active', 'Alder Lane Partners'),
  (1097, '2025-06-11 00:00:00', 'starter', 'active', 'Clover Ridge Collective'),
  (1098, '2025-06-15 00:00:00', 'starter', 'active', 'Hazel Meadow Enterprises'),
  (1099, '2025-06-16 00:00:00', 'starter', 'active', 'Arbor Field Supply'),
  (1100, '2025-06-22 00:00:00', 'business', 'active', 'Dune Vale Trading'),
  (1101, '2025-06-24 00:00:00', 'business', 'active', 'Laurel Bay Studio'),
  (1102, '2025-06-24 00:00:00', 'starter', 'active', 'Birch Grove Company'),
  (1103, '2025-06-26 00:00:00', 'starter', 'active', 'Elm Point Holdings'),
  (1104, '2025-07-01 00:00:00', 'starter', 'active', 'Olive Stone Ventures'),
  (1105, '2025-07-03 00:00:00', 'starter', 'active', 'Cedar Harbor Goods'),
  (1106, '2025-07-05 00:00:00', 'starter', 'active', 'Hearth Oak Merchants'),
  (1107, '2025-07-05 00:00:00', 'starter', 'active', 'Amber Lane Partners'),
  (1108, '2025-07-05 00:00:00', 'business', 'active', 'Copper Ridge Collective'),
  (1109, '2025-07-06 00:00:00', 'starter', 'suspended', 'Juniper Meadow Enterprises'),
  (1110, '2025-07-09 00:00:00', 'starter', 'active', 'Atlas Field Supply'),
  (1111, '2025-07-11 00:00:00', 'starter', 'active', 'Elm Vale Trading'),
  (1112, '2025-07-13 00:00:00', 'starter', 'suspended', 'Maple Bay Studio'),
  (1113, '2025-07-14 00:00:00', 'starter', 'active', 'Briar Grove Company'),
  (1114, '2025-07-14 00:00:00', 'starter', 'active', 'Fern Point Holdings'),
  (1115, '2025-07-14 00:00:00', 'starter', 'active', 'Alder Stone Ventures'),
  (1116, '2025-07-15 00:00:00', 'business', 'active', 'Clover Harbor Goods'),
  (1117, '2025-07-17 00:00:00', 'business', 'active', 'Hazel Oak Merchants'),
  (1118, '2025-07-22 00:00:00', 'starter', 'active', 'Arbor Lane Partners'),
  (1119, '2025-07-24 00:00:00', 'business', 'active', 'Dune Ridge Collective'),
  (1120, '2025-07-25 00:00:00', 'starter', 'active', 'Laurel Meadow Enterprises'),
  (1121, '2025-08-03 00:00:00', 'starter', 'active', 'Birch Field Supply'),
  (1122, '2025-08-05 00:00:00', 'starter', 'active', 'Fern Vale Trading'),
  (1123, '2025-08-05 00:00:00', 'starter', 'active', 'Olive Bay Studio'),
  (1124, '2025-08-05 00:00:00', 'starter', 'active', 'Cedar Grove Company'),
  (1125, '2025-08-08 00:00:00', 'starter', 'active', 'Hearth Point Holdings'),
  (1126, '2025-08-11 00:00:00', 'business', 'active', 'Amber Stone Ventures'),
  (1127, '2025-08-18 00:00:00', 'starter', 'active', 'Copper Harbor Goods'),
  (1128, '2025-08-21 00:00:00', 'business', 'active', 'Juniper Oak Merchants'),
  (1129, '2025-08-21 00:00:00', 'starter', 'active', 'Atlas Lane Partners'),
  (1130, '2025-08-23 00:00:00', 'starter', 'active', 'Elm Ridge Collective'),
  (1131, '2025-08-24 00:00:00', 'starter', 'active', 'Maple Meadow Enterprises'),
  (1132, '2025-08-25 00:00:00', 'starter', 'active', 'Briar Field Supply'),
  (1133, '2025-08-28 00:00:00', 'enterprise', 'active', 'Hearth Vale Trading'),
  (1134, '2025-09-06 00:00:00', 'starter', 'active', 'Alder Bay Studio'),
  (1135, '2025-09-08 00:00:00', 'starter', 'active', 'Clover Grove Company'),
  (1136, '2025-09-10 00:00:00', 'starter', 'suspended', 'Hazel Point Holdings'),
  (1137, '2025-09-13 00:00:00', 'starter', 'active', 'Arbor Stone Ventures'),
  (1138, '2025-09-14 00:00:00', 'business', 'active', 'Dune Harbor Goods'),
  (1139, '2025-09-16 00:00:00', 'starter', 'suspended', 'Laurel Oak Merchants'),
  (1140, '2025-09-17 00:00:00', 'starter', 'active', 'Birch Lane Partners'),
  (1141, '2025-09-17 00:00:00', 'starter', 'active', 'Fern Ridge Collective'),
  (1142, '2025-09-18 00:00:00', 'starter', 'active', 'Olive Meadow Enterprises'),
  (1143, '2025-09-28 00:00:00', 'starter', 'active', 'Cedar Field Supply'),
  (1144, '2025-09-29 00:00:00', 'starter', 'active', 'Hazel Vale Trading'),
  (1145, '2025-09-30 00:00:00', 'business', 'active', 'Amber Bay Studio'),
  (1146, '2025-10-01 00:00:00', 'business', 'active', 'Copper Grove Company'),
  (1147, '2025-10-02 00:00:00', 'starter', 'active', 'Juniper Point Holdings'),
  (1148, '2025-10-02 00:00:00', 'starter', 'active', 'Atlas Stone Ventures'),
  (1149, '2025-10-03 00:00:00', 'starter', 'active', 'Elm Harbor Goods'),
  (1150, '2025-10-04 00:00:00', 'starter', 'active', 'Maple Oak Merchants'),
  (1151, '2025-10-07 00:00:00', 'starter', 'active', 'Briar Lane Partners'),
  (1152, '2025-10-07 00:00:00', 'starter', 'active', 'Hearth Ridge Collective'),
  (1153, '2025-10-10 00:00:00', 'business', 'active', 'Alder Meadow Enterprises'),
  (1154, '2025-10-11 00:00:00', 'business', 'active', 'Clover Field Supply'),
  (1155, '2025-10-13 00:00:00', 'starter', 'active', 'Juniper Vale Trading'),
  (1156, '2025-10-15 00:00:00', 'starter', 'active', 'Arbor Bay Studio'),
  (1157, '2025-10-15 00:00:00', 'business', 'active', 'Dune Grove Company'),
  (1158, '2025-10-18 00:00:00', 'business', 'active', 'Laurel Point Holdings'),
  (1159, '2025-10-18 00:00:00', 'starter', 'active', 'Birch Stone Ventures'),
  (1160, '2025-10-23 00:00:00', 'starter', 'active', 'Fern Harbor Goods'),
  (1161, '2025-10-26 00:00:00', 'starter', 'active', 'Olive Oak Merchants'),
  (1162, '2025-10-27 00:00:00', 'starter', 'active', 'Cedar Lane Partners'),
  (1163, '2025-10-29 00:00:00', 'business', 'active', 'Hazel Ridge Collective'),
  (1164, '2025-10-30 00:00:00', 'starter', 'active', 'Amber Meadow Enterprises'),
  (1165, '2025-11-02 00:00:00', 'starter', 'active', 'Copper Field Supply'),
  (1166, '2025-11-02 00:00:00', 'starter', 'active', 'Laurel Vale Trading'),
  (1167, '2025-11-03 00:00:00', 'starter', 'active', 'Atlas Bay Studio'),
  (1168, '2025-11-05 00:00:00', 'business', 'active', 'Elm Grove Company'),
  (1169, '2025-11-06 00:00:00', 'business', 'active', 'Maple Point Holdings'),
  (1170, '2025-11-08 00:00:00', 'starter', 'active', 'Briar Stone Ventures'),
  (1171, '2025-11-08 00:00:00', 'starter', 'active', 'Hearth Harbor Goods'),
  (1172, '2025-11-13 00:00:00', 'business', 'active', 'Alder Oak Merchants'),
  (1173, '2025-11-17 00:00:00', 'starter', 'active', 'Clover Lane Partners'),
  (1174, '2025-11-18 00:00:00', 'business', 'active', 'Juniper Ridge Collective'),
  (1175, '2025-11-18 00:00:00', 'business', 'active', 'Arbor Meadow Enterprises'),
  (1176, '2025-11-22 00:00:00', 'business', 'active', 'Dune Field Supply'),
  (1177, '2025-11-22 00:00:00', 'starter', 'active', 'Maple Vale Trading'),
  (1178, '2025-11-24 00:00:00', 'starter', 'active', 'Birch Bay Studio'),
  (1179, '2025-11-24 00:00:00', 'business', 'active', 'Fern Grove Company'),
  (1180, '2025-11-24 00:00:00', 'business', 'active', 'Olive Point Holdings'),
  (1181, '2025-11-25 00:00:00', 'enterprise', 'active', 'Cedar Stone Ventures'),
  (1182, '2025-11-26 00:00:00', 'business', 'active', 'Hazel Harbor Goods'),
  (1183, '2025-11-28 00:00:00', 'starter', 'active', 'Amber Oak Merchants'),
  (1184, '2025-11-29 00:00:00', 'starter', 'active', 'Copper Lane Partners'),
  (1185, '2025-12-02 00:00:00', 'starter', 'active', 'Laurel Ridge Collective'),
  (1186, '2025-12-05 00:00:00', 'starter', 'active', 'Atlas Meadow Enterprises'),
  (1187, '2025-12-10 00:00:00', 'starter', 'active', 'Elm Field Supply'),
  (1188, '2025-12-13 00:00:00', 'starter', 'suspended', 'Olive Vale Trading'),
  (1189, '2025-12-15 00:00:00', 'starter', 'active', 'Briar Bay Studio'),
  (1190, '2025-12-15 00:00:00', 'starter', 'active', 'Hearth Grove Company'),
  (1191, '2025-12-16 00:00:00', 'starter', 'suspended', 'Alder Point Holdings'),
  (1192, '2025-12-16 00:00:00', 'starter', 'active', 'Clover Stone Ventures'),
  (1193, '2025-12-17 00:00:00', 'enterprise', 'active', 'Juniper Harbor Goods'),
  (1194, '2025-12-19 00:00:00', 'starter', 'active', 'Arbor Oak Merchants'),
  (1195, '2025-12-24 00:00:00', 'business', 'active', 'Dune Lane Partners'),
  (1196, '2025-12-26 00:00:00', 'starter', 'active', 'Maple Ridge Collective'),
  (1197, '2025-12-26 00:00:00', 'starter', 'active', 'Birch Meadow Enterprises'),
  (1198, '2025-12-27 00:00:00', 'starter', 'active', 'Fern Field Supply');

CREATE TEMPORARY TABLE matjari_identity_review (
  tenant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  proposed_name VARCHAR(180) NOT NULL
) ENGINE=InnoDB;
SELECT COUNT(*) AS expected_tenants FROM matjari_identity_seed;
START TRANSACTION;
INSERT INTO matjari_identity_review (tenant_id, proposed_name)
SELECT x.tenant_id, x.proposed_name FROM matjari_identity_seed x
JOIN tenants t ON t.id = x.tenant_id
WHERE @matjari_target_database IS NOT NULL
  AND BINARY DATABASE() = BINARY @matjari_target_database
  AND LOCATE('bench', LOWER(DATABASE())) = 0
  AND LOWER(DATABASE()) NOT IN ('matjari_test', 'shopdb') AND t.id = x.tenant_id AND t.created_at = x.created_at
  AND BINARY t.name = BINARY CONCAT('Lab Business ', x.tenant_id)
  AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
  AND BINARY t.plan = BINARY x.plan AND BINARY t.status = BINARY x.status;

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
WHERE @matjari_target_database IS NOT NULL
  AND BINARY DATABASE() = BINARY @matjari_target_database
  AND LOCATE('bench', LOWER(DATABASE())) = 0
  AND LOWER(DATABASE()) NOT IN ('matjari_test', 'shopdb') AND t.id = x.tenant_id AND t.created_at = x.created_at
  AND BINARY t.name = BINARY CONCAT('Lab Business ', x.tenant_id)
  AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
  AND BINARY t.plan = BINARY x.plan AND BINARY t.status = BINARY x.status
  AND BINARY r.proposed_name = BINARY x.proposed_name ORDER BY r.tenant_id FOR UPDATE;
-- STOP. Review every candidate, exclusion, collision and locked-row count.
-- Only when store classification/renaming are complete and review passes, run:
-- SET @matjari_store_proposals_complete = 1;
-- SET @matjari_identity_confirm = 1;
UPDATE tenants t JOIN matjari_identity_review r ON r.tenant_id=t.id
JOIN matjari_identity_seed x ON x.tenant_id=r.tenant_id
SET t.name = r.proposed_name
WHERE @matjari_identity_confirm = 1 AND @matjari_store_proposals_complete = 1
  AND @matjari_target_database IS NOT NULL
  AND BINARY DATABASE() = BINARY @matjari_target_database
  AND LOCATE('bench', LOWER(DATABASE())) = 0
  AND LOWER(DATABASE()) NOT IN ('matjari_test', 'shopdb') AND t.id = x.tenant_id AND t.created_at = x.created_at
  AND BINARY t.name = BINARY CONCAT('Lab Business ', x.tenant_id)
  AND BINARY t.slug = BINARY CONCAT('lab-tenant-', x.tenant_id)
  AND BINARY t.plan = BINARY x.plan AND BINARY t.status = BINARY x.status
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
