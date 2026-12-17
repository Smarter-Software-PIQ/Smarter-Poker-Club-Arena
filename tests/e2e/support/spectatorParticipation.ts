/**
 * spectatorParticipation.ts - the requests a watching spectator must never
 * send: an action, a seat, a buy-in, a registration, a rebuy, a waitlist join
 * or a wallet write. A production layout proof watches a live game; it must
 * never take part in it. Same rule as production-live-table-realtime.spec.ts.
 */
export function isSpectatorParticipationMutation(method: string, rawUrl: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const path = new URL(rawUrl).pathname.toLowerCase().replace(/\/+$/, '');
  return (
    /\/(?:action|leave|post-bb|rabbit-hunt)$/.test(path) ||
    /\/rest\/v1\/(?:table_seats|tournament_players|wallet_transactions)$/.test(path) ||
    /\/rpc\/(?:fn_take_seat_and_buy_in|fn_register_for_tournament|fn_unregister_from_tournament|fn_leave_seat_and_refund|atomic_table_rebuy|process_tournament_rebuy|fn_join_waitlist)$/.test(
      path
    )
  );
}
