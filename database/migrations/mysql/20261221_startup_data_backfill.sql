-- NEXORA MySQL startup data parity migration.
-- Run only after database/schema.mysql.draft.sql on an isolated/verified MySQL 8 database.
-- Safe to rerun: existing referral codes and existing Free Fire service rows are preserved.
-- This file does not archive legacy supplier services or modify user balances/orders.

UPDATE users
SET referral_code = CONCAT(
  'NX',
  UPPER(CONCAT(SUBSTRING(id, 1, 8), SUBSTRING(id, 10, 2)))
)
WHERE referral_code IS NULL;

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '25 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       80000, 0, 25, 25, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('25 Diamonds')
);

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '50 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       80000, 0, 50, 50, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('50 Diamonds')
);

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '100 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       80000, 0, 100, 100, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('100 Diamonds')
);

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '210 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       76190, 0, 210, 210, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('210 Diamonds')
);

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '530 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       75471, 0, 530, 530, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('530 Diamonds')
);

INSERT INTO services
  (id, category, name, description, price_per_1000_minor, cost_per_1000_minor,
   min_quantity, max_quantity, provider_service_id, enabled)
SELECT UUID(), 'free_fire', '1,060 Diamonds',
       'Fixed-price Free Fire diamond package. Supplier fulfilment is not yet enabled.',
       75471, 0, 1060, 1060, NULL, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM services
  WHERE category = 'free_fire' AND LOWER(name) = LOWER('1,060 Diamonds')
);
