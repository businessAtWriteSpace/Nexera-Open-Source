CREATE TABLE IF NOT EXISTS KeynivoCredentialChallenges (
  challenge_hash BINARY(32) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  purpose ENUM('email_change', 'password_reset') NOT NULL,
  session_hash BINARY(32) NULL,
  requested_email VARCHAR(254) COLLATE utf8mb4_bin NULL,
  code_salt BINARY(16) NOT NULL,
  failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (challenge_hash),
  KEY idx_keynivo_credential_challenge_rate (user_id, purpose, created_at),
  KEY idx_keynivo_credential_challenge_created (created_at),
  CONSTRAINT fk_keynivo_credential_challenge_user FOREIGN KEY (user_id)
    REFERENCES KeynivoUsers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
