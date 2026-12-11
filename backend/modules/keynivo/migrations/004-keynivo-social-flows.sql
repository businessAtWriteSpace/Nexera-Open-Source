CREATE TABLE IF NOT EXISTS KeynivoSocialFlows (
  flow_hash BINARY(32) NOT NULL,
  code_challenge BINARY(32) NOT NULL,
  provider ENUM('google', 'apple') NOT NULL,
  intent ENUM('login', 'signup') NOT NULL,
  status ENUM('pending', 'processing', 'ready', 'failed', 'consumed') NOT NULL DEFAULT 'pending',
  provider_subject VARCHAR(255) COLLATE utf8mb4_bin NULL,
  provider_email VARCHAR(254) NULL,
  display_name VARCHAR(120) NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (flow_hash),
  KEY idx_keynivo_social_flow_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
