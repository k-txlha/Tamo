ALTER TABLE item_assets ADD COLUMN pin_order INTEGER
  CHECK (pin_order IS NULL OR pin_order >= 0);
