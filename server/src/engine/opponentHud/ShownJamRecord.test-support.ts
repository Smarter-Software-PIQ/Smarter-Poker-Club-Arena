/** Test rows for the shown re-jam record: one Hold'em tournament hand, as hand_history stores it. */
export const SJ_U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const SJ_H = (n: number) => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const SJ_T0 = 1_800_000_000_000;
const card = (text: string) => ({
  rank: text[0]!,
  suit: { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' }[text[1]!]!,
});
export interface JamHandOptions {
  id?: number;
  at?: number;
  /** the jammer's cards as shown ('7h', '2c'); null = he mucked */
  shown?: [string, string] | null;
  /** jam over a 3-bet instead of a re-jam over one raise */
  over3?: boolean;
  /** the jammer's total chips */
  jamTotal?: number;
  aof?: boolean | 'absent';
  tournament?: boolean;
  /** the hand as the hands page returns it: each node holds the actor's own seat row only */
  page?: boolean;
  variant?: string;
  bombPot?: boolean;
  called?: boolean;
}
/**
 * Seat 1 (small blind) jams: over seat 3's open (re-jam), or over seat 2's 3-bet of seat 3's open (over-3-bet).
 * Big blind 100; seats 2 and 3 hold 3,000 each.
 */
export function jamHand(o: JamHandOptions = {}) {
  const id = o.id ?? 1;
  const at = o.at ?? SJ_T0 + id * 1000;
  const jam = o.jamTotal ?? 1500;
  const aof = o.aof ?? false;
  const totals: Record<number, number> = { 1: jam, 2: 3000, 3: 3000 };
  const committed: Record<number, number> = { 1: 50, 2: 100, 3: 0 };
  const acts: Record<string, unknown>[] = [
    { seat: 1, userId: SJ_U(1), stage: 'preflop', action: 'sb', amount: 50 },
    { seat: 2, userId: SJ_U(2), stage: 'preflop', action: 'bb', amount: 100 },
  ];
  let currentBet = 100;
  let pot = 150;
  const act = (seat: number, action: string, to: number) => {
    const all = [1, 2, 3].map((s) => [s, totals[s]! - committed[s]!, committed[s]!]);
    const node = {
      pot,
      toCall: Math.max(0, currentBet - committed[seat]!),
      currentBet,
      seats: o.page ? all.filter((r) => r[0] === seat) : all,
      ...(aof === 'absent' ? {} : { allInOrFold: aof }),
    };
    const amount = action === 'call' ? to - committed[seat]! : action === 'fold' ? 0 : to;
    acts.push({ seat, userId: SJ_U(seat), stage: 'preflop', action, amount, publicNode: node });
    if (action !== 'fold') {
      pot += to - committed[seat]!;
      committed[seat] = to;
      currentBet = Math.max(currentBet, to);
    }
  };
  act(3, 'raise', 250);
  if (o.over3) {
    act(1, 'fold', 0);
    // seat 2 three-bets, seat 3 jams over it: the jammer is then seat 3
    act(2, 'raise', 750);
    act(3, 'all_in', totals[3]!);
    if (o.called !== false) act(2, 'call', totals[3]!);
    else act(2, 'fold', 0);
  } else {
    act(1, 'all_in', jam);
    act(2, 'fold', 0);
    if (o.called !== false) act(3, 'call', Math.min(jam, totals[3]!));
    else act(3, 'fold', 0);
  }
  const jammer = o.over3 ? 3 : 1;
  const caller = o.over3 ? 2 : 3;
  const called = o.called !== false;
  const hole: Record<string, unknown> = {};
  const showdown: Record<string, unknown>[] = [];
  if (called) {
    showdown.push({ seat: caller, user_id: SJ_U(caller), mucked: false, hand_name: 'Pair' });
    hole[SJ_U(caller)] = [card('Ah'), card('Ad')];
    showdown.push({
      seat: jammer,
      user_id: SJ_U(jammer),
      mucked: o.shown === null,
      hand_name: o.shown === null ? null : 'High Card',
    });
    if (o.shown !== null) hole[SJ_U(jammer)] = (o.shown ?? ['7h', '2c']).map(card);
  }
  return {
    id: SJ_H(id),
    created_at: new Date(at).toISOString(),
    game_variant: o.variant ?? 'nlh',
    tournament_id: o.tournament === false ? null : '40000000-0000-4000-8000-000000000001',
    big_blind: 100,
    button_seat: 3,
    ...(o.bombPot ? { bomb_pot: { ante: 100, board_count: 1 } } : {}),
    players: [1, 2, 3].map((s) => ({ seat: s, userId: SJ_U(s), stack: totals[s]! })),
    actions: acts,
    community_cards: called ? ['Ks', '9d', '4c', '3h', '8s'] : [],
    showdown: called ? showdown : null,
    hole_cards: Object.keys(hole).length ? hole : null,
    winners: [{ userId: SJ_U(called ? caller : jammer), amount: pot }],
  };
}
