-- 031: which code a contact was added with, when added by scanning (architecture-people.md 2.2, 2.4, protocol-people 8.4).
-- The scanning phone gets the fingerprint of the other account's key from the code, and after the add it must compare it with the key it receives; a phone may have scanned several codes over time, so it needs to know which one.
-- Returned only to the scanner (by_code in GET /v1/contacts); they already hold this code. All nullable, old data untouched.
ALTER TABLE contact_requests ADD COLUMN code text CHECK (code ~ '^[a-z0-9]{22}$');
ALTER TABLE contacts ADD COLUMN by_code text CHECK (by_code ~ '^[a-z0-9]{22}$');
