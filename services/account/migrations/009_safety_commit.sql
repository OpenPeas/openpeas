-- 009: the check number becomes 6 digits, committed before it is revealed.
-- Each access request goes through this once: phone submits commitment phone_commit (SHA-256, 32 bytes) -> computer submits random pc_nonce (16 bytes)
-- -> phone reveals random phone_nonce (16 bytes; the server checks it matches the commitment). All stored as standard base64, NULL until submitted.
-- The server does not compute the 6 digits; it only receives each value once, in order.
ALTER TABLE access_requests ADD COLUMN phone_commit text;
ALTER TABLE access_requests ADD COLUMN pc_nonce text;
ALTER TABLE access_requests ADD COLUMN phone_nonce text;
-- The order is also locked in the database: no computer nonce without a commitment, no phone nonce without a computer nonce
ALTER TABLE access_requests ADD CONSTRAINT access_requests_safety_order CHECK (
  (pc_nonce IS NULL OR phone_commit IS NOT NULL) AND (phone_nonce IS NULL OR pc_nonce IS NOT NULL)
);
