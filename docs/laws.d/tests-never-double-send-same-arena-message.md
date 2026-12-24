# tests/never-double-send-same-arena-message.law.test.ts

smarter_private.deliver_arena_message skips delivery (already_sent_same_message) whenever the same sender has already sent an identical non-deleted message body in that conversation.
