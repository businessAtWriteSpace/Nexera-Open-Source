CREATE TABLE IF NOT EXISTS KeynivoWatchGrants (
  parent_session_hash BINARY(32) NOT NULL,
  enrollment_id BINARY(16) NOT NULL,
  token_hash BINARY(32) NOT NULL,
  nonce BINARY(32) NOT NULL,
  revoked_at DATETIME(3) NULL,
  PRIMARY KEY (parent_session_hash, enrollment_id),
  UNIQUE KEY uniq_keynivo_watch_token (token_hash),
  CONSTRAINT fk_keynivo_watch_session FOREIGN KEY (parent_session_hash)
    REFERENCES KeynivoSessions(token_hash) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
