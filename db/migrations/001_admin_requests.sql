-- Adds the admin access request table to an existing Where 2 database.
-- Run once against the live database, e.g.:
--   mysql -h <host> -P <port> -u <user> -p where2 < db/migrations/001_admin_requests.sql

CREATE TABLE IF NOT EXISTS admin_requests (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      INT UNSIGNED NOT NULL,
  reason       VARCHAR(500) NULL,
  status       ENUM('pending','approved','denied') NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by  INT UNSIGNED NULL,
  reviewed_at  TIMESTAMP NULL,
  -- NULL unless pending, so the unique key allows only one pending request per user
  pending_user_id INT UNSIGNED GENERATED ALWAYS AS (IF(status = 'pending', user_id, NULL)) STORED,
  CONSTRAINT uq_admin_request_one_pending UNIQUE (pending_user_id),
  CONSTRAINT fk_admin_request_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_admin_request_reviewer FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_admin_requests_status (status, created_at),
  INDEX idx_admin_requests_user (user_id, created_at)
) ENGINE=InnoDB;
