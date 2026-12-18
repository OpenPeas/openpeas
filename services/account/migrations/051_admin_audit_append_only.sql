-- 051: the admin action log can only be appended to, never changed or deleted (BE-54).
-- Two layers:
--   1. Trigger: UPDATE, DELETE and TRUNCATE all raise an error. Even if the account service connects as the table owner it cannot delete or modify.
--      (A superuser can disable the trigger; this does not stop someone who obtains the database superuser.)
--   2. Privileges: revoke change and delete rights from PUBLIC; the database account running the account service gets only SELECT and INSERT, see src/admin/db-grants.sql.

CREATE FUNCTION admin_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit is append-only, cannot %', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER admin_audit_no_update_delete
  BEFORE UPDATE OR DELETE ON admin_audit
  FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only();

CREATE TRIGGER admin_audit_no_truncate
  BEFORE TRUNCATE ON admin_audit
  FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_append_only();

REVOKE UPDATE, DELETE, TRUNCATE ON admin_audit FROM PUBLIC;
