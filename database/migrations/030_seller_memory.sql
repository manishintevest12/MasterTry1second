-- 030_seller_memory
--
-- OWNER 5 Dec 2026 (production log: "DB 2223 MB EMERGENCY -> 2226 MB, 23648 rows removed",
-- largest table seller_memory 1744.3 MB / 32823 rows):
--
-- This table was created at runtime by server/search/sellerMemory.ts and never appeared in the
-- migrations, so it was invisible to schema parity checks and, more importantly, to retention:
-- nothing ever pruned it and it was not compactable. It grew to 1.7 GB inside a 2.2 GB database,
-- which kept the host quota permanently in EMERGENCY and made the emergency branch rebuild the
-- small tables over and over.
--
-- The DDL is identical to the runtime one (CREATE TABLE IF NOT EXISTS, so both paths are safe):
-- a fresh database gets it here, an existing one keeps its rows.
CREATE TABLE IF NOT EXISTS seller_memory (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  vertical VARCHAR(32) NOT NULL,
  route_key VARCHAR(255) NOT NULL,
  date_key VARCHAR(32) NOT NULL,
  seller VARCHAR(160) NOT NULL,
  source_id VARCHAR(160) NULL,
  rows_json MEDIUMTEXT NOT NULL,
  row_count INT NOT NULL DEFAULT 0,
  fetched_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_seller_memory (vertical, route_key, date_key, seller),
  KEY idx_seller_memory_route (vertical, route_key),
  -- The retention DELETE filters on fetched_at, and it is the only column that can be indexed
  -- cheaply here (rows_json is a MEDIUMTEXT blob); without this the prune is a full scan.
  KEY idx_seller_memory_fetched (fetched_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
