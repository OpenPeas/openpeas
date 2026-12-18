-- Privileges of the database role that runs the account service on the three admin tables (BE-54).
-- Not needed for deployments using deploy/compose.yaml: src/db-app-role.ts does the same after every migration (runtime role pp_app).
-- If you do not use compose and create the runtime role yourself, run the statements below.
-- Run as the table owner (the role that runs migrations) at deploy time; replace pp_app with the database role your account service uses:
--   psql "$OWNER_DATABASE_URL" -v app_role=pp_app -f src/admin/db-grants.sql
-- The role that runs the account service must not be the table owner (an owner can grant privileges back to itself).

REVOKE ALL ON admin_audit FROM :"app_role";
GRANT SELECT, INSERT ON admin_audit TO :"app_role";
GRANT USAGE ON SEQUENCE admin_audit_id_seq TO :"app_role";

GRANT SELECT, INSERT, UPDATE, DELETE ON admins, admin_sessions TO :"app_role";
