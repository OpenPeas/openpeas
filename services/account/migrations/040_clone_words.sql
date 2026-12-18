-- 040: the clone speaks the other side's language, and when every message awaits the owner's nod the other side sees "thinking how to reply" (clone and contacts G2; api-account.md 2.15, 2.16).
-- can_help_by_lang: the "I can help" lines on the web opening page in six languages (keys zh-CN, en, ja, ko, fr, es), uploaded together by the computer; the web page picks by visitor language;
--   empty = an old computer uploaded only can_help, and that is used. Lines the owner wrote themselves are the same in every language, not translated.
-- left_seq: how many messages the visitor had said when the owner tapped "don't send": messages before that no longer say "thinking how to reply" but "{owner} saw it and will reply".
ALTER TABLE clone_settings ADD COLUMN can_help_by_lang jsonb;
ALTER TABLE web_threads ADD COLUMN left_seq bigint NOT NULL DEFAULT 0;
