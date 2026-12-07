-- 001_init: venues, purchase requests, items, audit trail.
-- All money is bigint in SGD minor units (cents). Upper bound = Number.MAX_SAFE_INTEGER
-- so the API can safely return int8 as a JS number.

CREATE TABLE venues (
  id                     text        PRIMARY KEY,
  tenant_id              text        NOT NULL,
  name                   text        NOT NULL,
  currency               char(3)     NOT NULL DEFAULT 'SGD' CHECK (currency = 'SGD'),
  remaining_budget_minor bigint      NOT NULL
    CHECK (remaining_budget_minor >= 0 AND remaining_budget_minor <= 9007199254740991),
  -- Target for the composite FK below: a request can only point at a venue of its own tenant.
  CONSTRAINT venues_id_tenant_uq UNIQUE (id, tenant_id)
);

CREATE TABLE purchase_requests (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      text        NOT NULL,
  venue_id       text        NOT NULL,
  created_by     text        NOT NULL,
  status         text        NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')),
  currency       char(3)     NOT NULL DEFAULT 'SGD' CHECK (currency = 'SGD'),
  total_minor    bigint      NOT NULL CHECK (total_minor >= 0 AND total_minor <= 9007199254740991),
  decision_note  text        CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  decided_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  submitted_at   timestamptz,
  decided_at     timestamptz,

  CONSTRAINT purchase_requests_venue_tenant_fk
    FOREIGN KEY (venue_id, tenant_id) REFERENCES venues (id, tenant_id),
  -- Second line of defence for business rules enforced in the service.
  CONSTRAINT purchase_requests_no_self_decision
    CHECK (decided_by IS NULL OR decided_by <> created_by),
  CONSTRAINT purchase_requests_decided_fields
    CHECK ((status IN ('APPROVED', 'REJECTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT purchase_requests_submitted_fields
    CHECK (status = 'DRAFT' OR submitted_at IS NOT NULL)
);

-- Venue summary: GROUP BY status within one tenant+venue, served from the index alone.
CREATE INDEX purchase_requests_summary_idx
  ON purchase_requests (tenant_id, venue_id, status) INCLUDE (total_minor);
-- Requester-scoped summary / visibility: "my requests in this venue".
CREATE INDEX purchase_requests_creator_venue_idx
  ON purchase_requests (created_by, venue_id);

CREATE TABLE purchase_request_items (
  id               uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id       uuid    NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  line_no          int     NOT NULL CHECK (line_no > 0),
  description      text    NOT NULL CHECK (length(trim(description)) > 0),
  quantity         int     NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint  NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor bigint  NOT NULL CHECK (line_total_minor = quantity * unit_price_minor),
  CONSTRAINT purchase_request_items_line_uq UNIQUE (request_id, line_no)
);

CREATE TABLE request_audit_events (
  id          bigserial   PRIMARY KEY,
  request_id  uuid        NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  actor_id    text        NOT NULL,
  from_status text        CHECK (from_status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')),
  to_status   text        NOT NULL CHECK (to_status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Last line of defence: a request can enter each status at most once,
  -- so a second APPROVED event fails in the DB even if the service has a bug.
  CONSTRAINT request_audit_events_once_per_status UNIQUE (request_id, to_status)
);
