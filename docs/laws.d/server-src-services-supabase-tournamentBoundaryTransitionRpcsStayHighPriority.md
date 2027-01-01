# server/src/services/supabase/tournamentBoundaryTransitionRpcsStayHighPriority.law.test.ts

Tournament balancer-board, final-table transition, add-on close, and hand-for-hand recording RPCs stay in `EVENT_DB_HIGH_PRIORITY_RPCS` so parked tables never queue behind non-high traffic.
