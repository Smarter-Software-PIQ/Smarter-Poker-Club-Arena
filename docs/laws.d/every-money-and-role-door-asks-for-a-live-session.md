# tests/every-money-and-role-door-asks-for-a-live-session.law.test.ts

Every Club Arena money and role door listed in 20261211015845 asks public.fn_caller_session_is_live() as its first statement and refuses a signed-out token with SQLSTATE 28000 (SESSION_REVOKED); the migration proves it before commit, leaves alone the doors other work owns, and no later migration may redefine one of those doors without the guard.
