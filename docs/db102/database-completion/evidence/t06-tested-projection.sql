
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

CREATE DATABASE /*!32312 IF NOT EXISTS*/ `matjari_completion_analysis` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci */ /*!80016 DEFAULT ENCRYPTION='N' */;

USE `matjari_completion_analysis`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `events_partitioned` (
  `id` bigint unsigned NOT NULL,
  `event_time` datetime(3) NOT NULL,
  `tenant_id` bigint unsigned DEFAULT NULL,
  `store_id` bigint unsigned DEFAULT NULL,
  `customer_id` bigint unsigned DEFAULT NULL,
  `event_type` varchar(70) NOT NULL,
  PRIMARY KEY (`id`,`event_time`),
  KEY `ix_time_type` (`event_time`,`event_type`),
  KEY `ix_scope_time_type` (`tenant_id`,`store_id`,`event_time`,`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
/*!50500 PARTITION BY RANGE  COLUMNS(event_time)
(PARTITION p_before VALUES LESS THAN ('2026-01-01') ENGINE = InnoDB,
 PARTITION p01 VALUES LESS THAN ('2026-02-01') ENGINE = InnoDB,
 PARTITION p02 VALUES LESS THAN ('2026-03-01') ENGINE = InnoDB,
 PARTITION p03 VALUES LESS THAN ('2026-04-01') ENGINE = InnoDB,
 PARTITION p04 VALUES LESS THAN ('2026-05-01') ENGINE = InnoDB,
 PARTITION p05 VALUES LESS THAN ('2026-06-01') ENGINE = InnoDB,
 PARTITION p06 VALUES LESS THAN ('2026-07-01') ENGINE = InnoDB,
 PARTITION p07 VALUES LESS THAN ('2026-08-01') ENGINE = InnoDB,
 PARTITION p08 VALUES LESS THAN ('2026-09-01') ENGINE = InnoDB,
 PARTITION p09 VALUES LESS THAN ('2026-10-01') ENGINE = InnoDB,
 PARTITION p10 VALUES LESS THAN ('2026-11-01') ENGINE = InnoDB,
 PARTITION p11 VALUES LESS THAN ('2026-12-01') ENGINE = InnoDB,
 PARTITION p12 VALUES LESS THAN ('2027-01-01') ENGINE = InnoDB,
 PARTITION p_future VALUES LESS THAN (MAXVALUE) ENGINE = InnoDB) */;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `events_plain` (
  `id` bigint unsigned NOT NULL,
  `event_time` datetime(3) NOT NULL,
  `tenant_id` bigint unsigned DEFAULT NULL,
  `store_id` bigint unsigned DEFAULT NULL,
  `customer_id` bigint unsigned DEFAULT NULL,
  `event_type` varchar(70) NOT NULL,
  PRIMARY KEY (`id`,`event_time`),
  KEY `ix_time_type` (`event_time`,`event_type`),
  KEY `ix_scope_time_type` (`tenant_id`,`store_id`,`event_time`,`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

