CREATE TABLE IF NOT EXISTS KeynivoDeletionRequests (
  challenge_hash BINARY(32) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  session_hash BINARY(32) NULL,
  failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (challenge_hash),
  KEY idx_keynivo_deletion_account_rate (user_id, created_at),
  KEY idx_keynivo_deletion_request_created (created_at),
  CONSTRAINT fk_keynivo_deletion_request_user FOREIGN KEY (user_id)
    REFERENCES KeynivoUsers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS KeynivoDeletionFences (
  identity_hash BINARY(32) NOT NULL,
  deleted_at DATETIME(3) NOT NULL,
  PRIMARY KEY (identity_hash),
  KEY idx_keynivo_deletion_fence_time (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
