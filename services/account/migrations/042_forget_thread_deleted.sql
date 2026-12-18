-- 042: the visitor deleted the conversation themselves (G3; api-account.md 2.16).
-- thread_deleted: when the owner's devices are told to "forget them" it carries reason = thread_deleted, and the owner's phone conversation keeps a line saying the other side deleted the conversation;
--   false when the clone is merely asked to forget them and the conversation remains.
ALTER TABLE web_forget_outbox ADD COLUMN thread_deleted boolean NOT NULL DEFAULT false;
