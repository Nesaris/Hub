-- Since when a service has its current status: how long an outage lasted, and
-- « offline for 12 min » on the pages. Unknown until its next change.
ALTER TABLE instances ADD COLUMN status_since INTEGER;
