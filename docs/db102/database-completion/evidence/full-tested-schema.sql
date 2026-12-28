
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

CREATE DATABASE /*!32312 IF NOT EXISTS*/ `matjari_completion_lab` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci */ /*!80016 DEFAULT ENCRYPTION='N' */;

USE `matjari_completion_lab`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `audit_logs` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `actor_user_id` bigint unsigned DEFAULT NULL,
  `tenant_id` bigint unsigned DEFAULT NULL,
  `entity_type` varchar(60) NOT NULL,
  `entity_id` bigint unsigned DEFAULT NULL,
  `action` varchar(70) NOT NULL,
  `details` json DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_audit_tenant_time` (`tenant_id`,`created_at`),
  KEY `ix_audit_actor_time` (`actor_user_id`,`created_at`),
  KEY `ix_audit_time_id` (`created_at`,`id`),
  CONSTRAINT `fk_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_audit_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cart_items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `cart_id` bigint unsigned NOT NULL,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `quantity` int unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cart_product` (`cart_id`,`product_id`),
  KEY `ix_cart_items_product_scope` (`tenant_id`,`store_id`,`product_id`),
  CONSTRAINT `fk_cart_items_cart` FOREIGN KEY (`cart_id`) REFERENCES `carts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cart_items_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_cart_quantity` CHECK ((`quantity` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `carts` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `customer_id` bigint unsigned NOT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_carts_customer` (`customer_id`),
  CONSTRAINT `fk_carts_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `categories` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `name` varchar(120) NOT NULL,
  `slug` varchar(140) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_categories_scope_id` (`tenant_id`,`store_id`,`id`),
  UNIQUE KEY `uq_categories_store_slug` (`store_id`,`slug`),
  CONSTRAINT `fk_categories_store` FOREIGN KEY (`tenant_id`, `store_id`) REFERENCES `stores` (`tenant_id`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB AUTO_INCREMENT=201 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `checkout_requests` (
  `customer_id` bigint unsigned NOT NULL,
  `idempotency_key` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `request_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `response_json` json NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`customer_id`,`idempotency_key`),
  CONSTRAINT `fk_checkout_requests_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `customer_addresses` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `customer_id` bigint unsigned NOT NULL,
  `label` varchar(60) DEFAULT NULL,
  `recipient_name` varchar(160) NOT NULL,
  `line1` varchar(255) NOT NULL,
  `line2` varchar(255) DEFAULT NULL,
  `city` varchar(120) NOT NULL,
  `country` varchar(120) NOT NULL,
  `postal_code` varchar(30) DEFAULT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `ix_addresses_customer` (`customer_id`),
  CONSTRAINT `fk_addresses_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=50001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `customers` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_customers_user` (`user_id`),
  CONSTRAINT `fk_customers_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB AUTO_INCREMENT=50001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned DEFAULT NULL,
  `store_id` bigint unsigned DEFAULT NULL,
  `customer_id` bigint unsigned DEFAULT NULL,
  `event_type` varchar(70) NOT NULL,
  `event_time` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `metadata` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_events_time` (`event_time`),
  KEY `ix_events_tenant_time` (`tenant_id`,`event_time`),
  KEY `ix_events_store_time` (`tenant_id`,`store_id`,`event_time`),
  KEY `ix_events_customer_time` (`customer_id`,`event_time`),
  CONSTRAINT `fk_events_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_events_store` FOREIGN KEY (`tenant_id`, `store_id`) REFERENCES `stores` (`tenant_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_events_store_tenant` CHECK (((`store_id` is null) or (`tenant_id` is not null)))
) ENGINE=InnoDB AUTO_INCREMENT=800001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `inventory` (
  `product_id` bigint unsigned NOT NULL,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `quantity_on_hand` int unsigned NOT NULL DEFAULT '0',
  `reserved_quantity` int unsigned NOT NULL DEFAULT '0',
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`product_id`),
  KEY `ix_inventory_scope` (`tenant_id`,`store_id`,`product_id`),
  CONSTRAINT `fk_inventory_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_inventory_reserved` CHECK ((`reserved_quantity` <= `quantity_on_hand`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `inventory_adjustment_requests` (
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `actor_user_id` bigint unsigned NOT NULL,
  `idempotency_key` varbinary(128) NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `request_fingerprint` binary(32) NOT NULL,
  `response_body` json NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`tenant_id`,`store_id`,`actor_user_id`,`idempotency_key`),
  KEY `ix_adjustment_requests_product` (`tenant_id`,`store_id`,`product_id`),
  KEY `ix_adjustment_requests_actor` (`actor_user_id`),
  CONSTRAINT `fk_adjustment_requests_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_adjustment_requests_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_adjustment_requests_body` CHECK ((json_type(`response_body`) = _latin1'OBJECT')),
  CONSTRAINT `chk_adjustment_requests_key` CHECK ((length(`idempotency_key`) between 1 and 128))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `inventory_movements` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `actor_user_id` bigint unsigned DEFAULT NULL,
  `movement_type` enum('restock','sale','adjustment','return') NOT NULL,
  `quantity_delta` bigint NOT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_movements_product_time` (`product_id`,`created_at`),
  KEY `ix_movements_scope_time` (`tenant_id`,`store_id`,`created_at`),
  KEY `fk_movements_product` (`tenant_id`,`store_id`,`product_id`),
  KEY `fk_movements_actor` (`actor_user_id`),
  CONSTRAINT `fk_movements_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_movements_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_movements_nonzero` CHECK ((`quantity_delta` <> 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `order_items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` bigint unsigned NOT NULL,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `product_name_snapshot` varchar(220) NOT NULL,
  `sku_snapshot` varchar(80) NOT NULL,
  `unit_price` decimal(13,2) NOT NULL,
  `currency` char(3) NOT NULL,
  `quantity` int unsigned NOT NULL,
  `line_total` decimal(15,2) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_order_items_order` (`tenant_id`,`store_id`,`order_id`),
  KEY `ix_order_items_product` (`tenant_id`,`store_id`,`product_id`),
  CONSTRAINT `fk_order_items_order` FOREIGN KEY (`tenant_id`, `store_id`, `order_id`) REFERENCES `orders` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_order_items_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_order_items_values` CHECK (((`unit_price` >= 0) and (`quantity` > 0) and (`line_total` >= 0)))
) ENGINE=InnoDB AUTO_INCREMENT=400000 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `orders` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `checkout_reference` char(36) NOT NULL,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `customer_id` bigint unsigned NOT NULL,
  `status` enum('pending','confirmed','processing','shipped','delivered','cancelled') NOT NULL DEFAULT 'pending',
  `payment_status` enum('unpaid','paid','failed','refunded') NOT NULL DEFAULT 'unpaid',
  `currency` char(3) NOT NULL,
  `subtotal` decimal(15,2) NOT NULL,
  `shipping_amount` decimal(15,2) NOT NULL DEFAULT '0.00',
  `total_amount` decimal(15,2) NOT NULL,
  `shipping_name` varchar(160) DEFAULT NULL,
  `shipping_address` text,
  `placed_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_orders_scope_id` (`tenant_id`,`store_id`,`id`),
  KEY `ix_orders_customer_time` (`customer_id`,`placed_at`),
  KEY `ix_orders_store_time` (`tenant_id`,`store_id`,`placed_at`),
  KEY `ix_orders_checkout_ref` (`checkout_reference`),
  CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_orders_store` FOREIGN KEY (`tenant_id`, `store_id`) REFERENCES `stores` (`tenant_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_orders_totals` CHECK (((`subtotal` >= 0) and (`shipping_amount` >= 0) and (`total_amount` >= 0)))
) ENGINE=InnoDB AUTO_INCREMENT=200001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `payments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` bigint unsigned NOT NULL,
  `method` enum('demo','cash_on_delivery','manual') NOT NULL DEFAULT 'demo',
  `status` enum('pending','succeeded','failed','refunded') NOT NULL DEFAULT 'pending',
  `amount` decimal(15,2) NOT NULL,
  `currency` char(3) NOT NULL,
  `reference_code` varchar(120) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ix_payments_order` (`order_id`),
  CONSTRAINT `fk_payments_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_payments_amount` CHECK ((`amount` >= 0))
) ENGINE=InnoDB AUTO_INCREMENT=200001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_media` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `position` tinyint unsigned NOT NULL,
  `content_type` varchar(32) NOT NULL,
  `image_data` mediumblob NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_media_scope_position` (`tenant_id`,`store_id`,`product_id`,`position`),
  CONSTRAINT `fk_product_media_product` FOREIGN KEY (`tenant_id`, `store_id`, `product_id`) REFERENCES `products` (`tenant_id`, `store_id`, `id`) ON DELETE CASCADE,
  CONSTRAINT `chk_product_media_position` CHECK ((`position` between 1 and 5)),
  CONSTRAINT `chk_product_media_size` CHECK ((length(`image_data`) between 1 and 262144)),
  CONSTRAINT `chk_product_media_type` CHECK ((cast(`content_type` as char charset binary) = _binary'image/webp'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `product_search_outbox` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `product_id` bigint unsigned NOT NULL,
  `revision` bigint unsigned NOT NULL,
  `event_type` enum('upsert','tombstone') NOT NULL,
  `payload_version` smallint unsigned NOT NULL DEFAULT '1',
  `payload` json NOT NULL,
  `state` enum('pending','leased','delivered','dead') NOT NULL DEFAULT 'pending',
  `attempt_count` int unsigned NOT NULL DEFAULT '0',
  `available_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lease_token` binary(16) DEFAULT NULL,
  `lease_expires_at` datetime(3) DEFAULT NULL,
  `last_error_code` varchar(64) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `delivered_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_search_revision` (`tenant_id`,`store_id`,`product_id`,`revision`),
  KEY `ix_product_search_ready` (`state`,`available_at`,`id`),
  KEY `ix_product_search_leases` (`state`,`lease_expires_at`,`id`),
  KEY `ix_product_search_retention` (`state`,`delivered_at`,`id`),
  CONSTRAINT `chk_product_search_delivery` CHECK ((((`state` = _latin1'delivered') and (`delivered_at` is not null)) or ((`state` <> _latin1'delivered') and (`delivered_at` is null)))),
  CONSTRAINT `chk_product_search_lease` CHECK ((((`state` = _latin1'leased') and (`lease_token` is not null) and (`lease_expires_at` is not null)) or ((`state` <> _latin1'leased') and (`lease_token` is null) and (`lease_expires_at` is null)))),
  CONSTRAINT `chk_product_search_payload` CHECK ((json_type(`payload`) = _latin1'OBJECT')),
  CONSTRAINT `chk_product_search_revision` CHECK (((`revision` > 0) and (`payload_version` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `products` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `category_id` bigint unsigned DEFAULT NULL,
  `sku` varchar(80) NOT NULL,
  `name` varchar(220) NOT NULL,
  `description` text,
  `image_url` varchar(1000) DEFAULT NULL,
  `price` decimal(13,2) NOT NULL,
  `currency` char(3) NOT NULL DEFAULT 'USD',
  `active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `search_revision` bigint unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_products_scope_id` (`tenant_id`,`store_id`,`id`),
  UNIQUE KEY `uq_products_store_sku` (`store_id`,`sku`),
  KEY `ix_products_store_active` (`tenant_id`,`store_id`,`active`),
  KEY `ix_products_category` (`tenant_id`,`store_id`,`category_id`),
  KEY `ix_products_store_active_newest` (`tenant_id`,`store_id`,`active`,`created_at` DESC,`id` DESC),
  CONSTRAINT `fk_products_category` FOREIGN KEY (`tenant_id`, `store_id`, `category_id`) REFERENCES `categories` (`tenant_id`, `store_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_products_store` FOREIGN KEY (`tenant_id`, `store_id`) REFERENCES `stores` (`tenant_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_products_active` CHECK ((`active` in (0,1))),
  CONSTRAINT `chk_products_price` CHECK ((`price` >= 0)),
  CONSTRAINT `chk_products_sku_format` CHECK (((char_length(`sku`) between 1 and 80) and (not(regexp_like(`sku`,_utf8mb4'[^A-Z0-9_-]',_latin1'c')))))
) ENGINE=InnoDB AUTO_INCREMENT=12001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `store_categories` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(120) NOT NULL,
  `slug` varchar(140) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_store_categories_slug` (`slug`)
) ENGINE=InnoDB AUTO_INCREMENT=10 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `store_media` (
  `tenant_id` bigint unsigned NOT NULL,
  `store_id` bigint unsigned NOT NULL,
  `content_type` varchar(32) NOT NULL,
  `image_data` mediumblob NOT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`tenant_id`,`store_id`),
  CONSTRAINT `fk_store_media_store` FOREIGN KEY (`tenant_id`, `store_id`) REFERENCES `stores` (`tenant_id`, `id`) ON DELETE CASCADE,
  CONSTRAINT `chk_store_media_size` CHECK ((length(`image_data`) <= 262144)),
  CONSTRAINT `chk_store_media_type` CHECK ((`content_type` = _latin1'image/webp'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `stores` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tenant_id` bigint unsigned NOT NULL,
  `name` varchar(180) NOT NULL,
  `slug` varchar(190) NOT NULL,
  `description` text,
  `currency` char(3) NOT NULL DEFAULT 'USD',
  `status` enum('active','suspended') NOT NULL DEFAULT 'active',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `store_category_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stores_slug` (`slug`),
  UNIQUE KEY `uq_stores_tenant_id` (`tenant_id`,`id`),
  KEY `ix_stores_tenant_status` (`tenant_id`,`status`),
  KEY `ix_stores_category_status` (`store_category_id`,`status`,`id`),
  KEY `ix_stores_status_name_id` (`status`,`name`,`id`),
  CONSTRAINT `fk_stores_store_category` FOREIGN KEY (`store_category_id`) REFERENCES `store_categories` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_stores_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB AUTO_INCREMENT=201 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `tenant_memberships` (
  `tenant_id` bigint unsigned NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `role` enum('owner','seller') NOT NULL DEFAULT 'seller',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`tenant_id`,`user_id`),
  KEY `ix_memberships_user` (`user_id`),
  CONSTRAINT `fk_memberships_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_memberships_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `tenants` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(180) NOT NULL,
  `slug` varchar(190) NOT NULL,
  `plan` enum('starter','business','enterprise') NOT NULL DEFAULT 'starter',
  `status` enum('active','suspended') NOT NULL DEFAULT 'active',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenants_slug` (`slug`)
) ENGINE=InnoDB AUTO_INCREMENT=201 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `full_name` varchar(160) NOT NULL,
  `email` varchar(254) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `platform_role` enum('customer','platform_admin') NOT NULL DEFAULT 'customer',
  `status` enum('active','disabled') NOT NULL DEFAULT 'active',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB AUTO_INCREMENT=50201 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

