-- Preserve the PostgreSQL partial active-key lookup with a MySQL composite index.
-- MySQL DDL auto-commits, so guard index creation for safe retries.
SET @nexora_active_idx_exists = (
  SELECT COUNT(*)
  FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'user_api_keys'
    AND index_name = 'user_api_keys_active_lookup_idx'
);
SET @nexora_active_idx_sql = IF(
  @nexora_active_idx_exists = 0,
  'CREATE INDEX user_api_keys_active_lookup_idx ON user_api_keys (user_id, revoked_at, created_at DESC)',
  'SELECT 1'
);
PREPARE nexora_active_idx_stmt FROM @nexora_active_idx_sql;
EXECUTE nexora_active_idx_stmt;
DEALLOCATE PREPARE nexora_active_idx_stmt;
