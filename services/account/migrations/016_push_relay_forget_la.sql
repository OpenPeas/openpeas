-- 016: deleting a live activity token also notifies the push relay.
-- The push relay now also stores live activity tokens (services/push-relay/README.md section 4.4), so deleting a live_activity_tokens row is also recorded in push_relay_forget,
-- sharing one trigger function with push_tokens from migration 015. Before deleting at the relay, check whether this device has neither kind of token left; only then delete (the relay deletes both kinds together).
CREATE TRIGGER live_activity_tokens_relay_forget AFTER DELETE ON live_activity_tokens
  FOR EACH ROW EXECUTE FUNCTION push_relay_forget_queue();
