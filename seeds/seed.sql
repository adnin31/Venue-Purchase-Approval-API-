-- Idempotent seed: wipes workflow data and resets venue budgets.
TRUNCATE request_audit_events, purchase_request_items, purchase_requests, venues RESTART IDENTITY CASCADE;

INSERT INTO venues (id, tenant_id, name, currency, remaining_budget_minor) VALUES
  ('A1', 'A', 'Venue A1', 'SGD', 10000),
  ('A2', 'A', 'Venue A2', 'SGD', 10000),  -- assumption: brief leaves other fixtures free
  ('B1', 'B', 'Venue B1', 'SGD', 10000);  -- assumption: brief leaves other fixtures free
