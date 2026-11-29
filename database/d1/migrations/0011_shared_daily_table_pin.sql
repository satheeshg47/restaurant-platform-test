ALTER TABLE restaurant_profiles
  ADD COLUMN shared_table_pin_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (shared_table_pin_enabled IN (0,1));
