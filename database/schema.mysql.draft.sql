-- DRAFT ONLY: MySQL 8.0+ schema conversion for NEXORA SMM.
-- NOT production-ready until server/index.js query/transaction conversion and data migration are completed.
-- UUIDs are stored as CHAR(36) to preserve existing PostgreSQL UUID values during export/import.
-- Use InnoDB for foreign keys and transactions; utf8mb4 for user text.

CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(32) NOT NULL UNIQUE,
  email VARCHAR(254) NOT NULL UNIQUE,
  phone VARCHAR(24),
  password_hash TEXT NOT NULL,
  role VARCHAR(16) NOT NULL DEFAULT 'user',
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  referral_code VARCHAR(32) UNIQUE,
  referred_by CHAR(36),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT users_referred_by_fk FOREIGN KEY (referred_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT users_role_chk CHECK (role IN ('user','admin')),
  CONSTRAINT users_status_chk CHECK (status IN ('active','blocked'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX sessions_user_idx(user_id),
  INDEX sessions_expiry_idx(expires_at),
  CONSTRAINT sessions_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS referral_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE,
  commission_percent DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT referral_settings_id_chk CHECK (id = TRUE),
  CONSTRAINT referral_settings_percent_chk CHECK (commission_percent >= 0 AND commission_percent <= 50)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_accounts (
  user_id CHAR(36) PRIMARY KEY,
  balance_minor BIGINT NOT NULL DEFAULT 0,
  total_spent_minor BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT wallet_accounts_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT wallet_balance_chk CHECK (balance_minor >= 0),
  CONSTRAINT wallet_spent_chk CHECK (total_spent_minor >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS commission_accounts (
  user_id CHAR(36) PRIMARY KEY,
  balance_minor BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT commission_accounts_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT commission_balance_chk CHECK (balance_minor >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  amount_minor BIGINT NOT NULL,
  entry_type VARCHAR(24) NOT NULL,
  reference_id CHAR(36),
  note TEXT,
  created_by CHAR(36),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX wallet_ledger_user_date_idx(user_id, created_at),
  CONSTRAINT wallet_ledger_user_fk FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT wallet_ledger_creator_fk FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT wallet_ledger_amount_chk CHECK (amount_minor <> 0),
  CONSTRAINT wallet_ledger_type_chk CHECK (entry_type IN ('deposit','order_charge','refund','admin_adjustment','commission','withdrawal'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS services (
  id CHAR(36) PRIMARY KEY,
  category VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT,
  price_per_1000_minor BIGINT NOT NULL,
  cost_per_1000_minor BIGINT NOT NULL DEFAULT 0,
  supplier_rate_usd_per_1000 DECIMAL(18,8) NOT NULL DEFAULT 0,
  min_quantity INT NOT NULL DEFAULT 1,
  max_quantity INT NOT NULL DEFAULT 1000000,
  provider_service_id VARCHAR(120),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT services_price_chk CHECK (price_per_1000_minor >= 0),
  CONSTRAINT services_cost_chk CHECK (cost_per_1000_minor >= 0),
  CONSTRAINT services_rate_chk CHECK (supplier_rate_usd_per_1000 >= 0),
  CONSTRAINT services_quantity_chk CHECK (min_quantity > 0 AND max_quantity >= min_quantity),
  CONSTRAINT services_category_chk CHECK (category IN ('facebook','tiktok','instagram','youtube','telegram','free_fire','pubg_mobile','mlbb'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  service_id CHAR(36) NOT NULL,
  target TEXT NOT NULL,
  quantity INT NOT NULL,
  charge_minor BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  provider_order_id VARCHAR(160),
  provider_error TEXT,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX orders_user_date_idx(user_id, created_at),
  INDEX orders_service_id_idx(service_id),
  CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT orders_service_fk FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT orders_quantity_chk CHECK (quantity > 0),
  CONSTRAINT orders_charge_chk CHECK (charge_minor >= 0),
  CONSTRAINT orders_status_chk CHECK (status IN ('pending','processing','completed','canceled','refunded'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS money_requests (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  request_type VARCHAR(12) NOT NULL,
  method VARCHAR(20) NOT NULL,
  amount_minor BIGINT NOT NULL,
  trx_id VARCHAR(120),
  account_number VARCHAR(120),
  crypto_amount DECIMAL(20,8),
  conversion_rate DECIMAL(12,4),
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  reviewed_by CHAR(36),
  review_note TEXT,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reviewed_at DATETIME(3),
  INDEX money_requests_user_date_idx(user_id, created_at),
  CONSTRAINT money_requests_user_fk FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT money_requests_reviewer_fk FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT money_requests_amount_chk CHECK (amount_minor > 0),
  CONSTRAINT money_requests_type_chk CHECK (request_type IN ('deposit','withdrawal')),
  CONSTRAINT money_requests_method_chk CHECK (method IN ('bkash','nagad','rocket','upay','usdt_bep20','binance_pay')),
  CONSTRAINT money_requests_status_chk CHECK (status IN ('pending','approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_tickets (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  subject VARCHAR(180) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX support_tickets_user_updated_idx(user_id, updated_at),
  CONSTRAINT support_tickets_user_fk FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT support_tickets_status_chk CHECK (status IN ('open','in_progress','answered','resolved','closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ticket_messages (
  id CHAR(36) PRIMARY KEY,
  ticket_id CHAR(36) NOT NULL,
  sender_id CHAR(36) NOT NULL,
  message TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX ticket_messages_ticket_date_idx(ticket_id, created_at),
  CONSTRAINT ticket_messages_ticket_fk FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
  CONSTRAINT ticket_messages_sender_fk FOREIGN KEY (sender_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_attachments (
  id CHAR(36) PRIMARY KEY,
  message_id CHAR(36) NOT NULL,
  public_id VARCHAR(255) NOT NULL UNIQUE,
  secure_url TEXT NOT NULL,
  format VARCHAR(20) NOT NULL,
  bytes BIGINT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  data LONGBLOB,
  mime_type VARCHAR(40),
  CONSTRAINT support_attachments_message_fk FOREIGN KEY (message_id) REFERENCES ticket_messages(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS announcements (
  id CHAR(36) PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  body TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by CHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT announcements_creator_fk FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id CHAR(36) PRIMARY KEY,
  actor_id CHAR(36),
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id CHAR(36),
  details JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT audit_logs_actor_fk FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS currency_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE,
  usd_to_bdt_rate DECIMAL(12,4) NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_by CHAR(36),
  CONSTRAINT currency_settings_id_chk CHECK (id = TRUE),
  CONSTRAINT currency_settings_rate_chk CHECK (usd_to_bdt_rate >= 0),
  CONSTRAINT currency_settings_user_fk FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS crypto_payment_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE,
  bep20_address VARCHAR(120) NOT NULL DEFAULT '',
  binance_pay_id VARCHAR(80) NOT NULL DEFAULT '',
  usdt_bdt_rate DECIMAL(12,4) NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_by CHAR(36),
  CONSTRAINT crypto_payment_settings_id_chk CHECK (id = TRUE),
  CONSTRAINT crypto_payment_settings_rate_chk CHECK (usdt_bdt_rate >= 0),
  CONSTRAINT crypto_payment_settings_user_fk FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS money_request_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE,
  minimum_deposit_bdt INT NOT NULL DEFAULT 100,
  minimum_withdrawal_bdt INT NOT NULL DEFAULT 100,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_by CHAR(36),
  CONSTRAINT money_request_settings_id_chk CHECK (id = TRUE),
  CONSTRAINT money_request_settings_deposit_chk CHECK (minimum_deposit_bdt BETWEEN 1 AND 50000),
  CONSTRAINT money_request_settings_withdrawal_chk CHECK (minimum_withdrawal_bdt BETWEEN 1 AND 50000),
  CONSTRAINT money_request_settings_user_fk FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO money_request_settings(id) VALUES(TRUE)
ON DUPLICATE KEY UPDATE id = VALUES(id);

CREATE TABLE IF NOT EXISTS user_api_keys (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  key_hash VARCHAR(255) NOT NULL UNIQUE,
  key_prefix VARCHAR(24) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_used_at DATETIME(3),
  revoked_at DATETIME(3),
  INDEX user_api_keys_user_active_idx(user_id, created_at),
  CONSTRAINT user_api_keys_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
