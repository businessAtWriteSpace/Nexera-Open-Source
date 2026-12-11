-- Test database migration for the first encrypted cloud storage milestone.
-- Apply through the guarded test runner. This SQL is separate from startup and deployment.
CREATE TABLE IF NOT EXISTS KeynivoVaults (
  vault_id BINARY(16) PRIMARY KEY,
  owner_tenant_user_id BIGINT NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  bundle_format_version SMALLINT UNSIGNED NOT NULL,
  encrypted_bundle MEDIUMBLOB NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uniq_keynivo_vault_owner (owner_tenant_user_id),
  CONSTRAINT fk_keynivo_vault_owner FOREIGN KEY (owner_tenant_user_id)
    REFERENCES TenantUsers(tenant_user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
