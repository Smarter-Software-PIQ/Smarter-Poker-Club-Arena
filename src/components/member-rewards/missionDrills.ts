import { LEAK_RULES } from '../../services/playerHud/leaks/detectLeaks';

// Numbered campaigns from World Hub src/data/TRAINING_LIBRARY.js.
// Keep this list explicit. A database identifier must never become an arbitrary external link.
export const campaigns = [
  { id: 'mtt-001', title: 'Push/Fold Mastery', focus: 'Short Stack All-In Ranges' },
  { id: 'mtt-002', title: 'ICM Fundamentals', focus: 'Independent Chip Model Basics' },
  { id: 'mtt-003', title: 'Bubble Pressure', focus: 'Pre-Money Survival Tactics' },
  { id: 'mtt-004', title: 'Final Table ICM', focus: 'Pay Jump Optimization' },
  { id: 'mtt-005', title: 'PKO Bounty Hunter', focus: 'Bounty Chip Calculations' },
  { id: 'mtt-006', title: 'Satellite Survival', focus: 'Extreme ICM Discipline' },
  { id: 'mtt-007', title: 'Deep Stack MTT', focus: 'Early Tournament Strategy' },
  { id: 'mtt-008', title: 'Short Stack Ninja', focus: '10-20BB Mastery' },
  { id: 'mtt-009', title: 'Resteal Wars', focus: '3-Bet Shove Defense' },
  { id: 'mtt-010', title: 'Squeeze Master', focus: 'Multi-Way Pressure Plays' },
  { id: 'mtt-011', title: 'Ante Theft', focus: 'BB Ante Exploitation' },
  { id: 'mtt-012', title: 'Big Stack Bully', focus: 'Covering Stack Pressure' },
  { id: 'mtt-013', title: 'Ladder Jump', focus: 'Pay Jump Patience' },
  { id: 'mtt-014', title: '3-Max Blitz', focus: 'Final 3 Aggression' },
  { id: 'mtt-015', title: 'Heads Up Duel', focus: '1V1 Tournament Finale' },
  { id: 'mtt-016', title: 'Chip & Chair', focus: 'Micro-Stack Comeback' },
  { id: 'mtt-017', title: 'Blind Defense MTT', focus: 'Tournament BB Play' },
  { id: 'mtt-018', title: 'Button Warfare', focus: 'Button Opening And Defense' },
  { id: 'mtt-019', title: 'Stop & Go', focus: 'Delayed Shove Tactics' },
  { id: 'mtt-020', title: 'Multi-Way Bounty', focus: 'PKO Pot Odds Overlay' },
  { id: 'mtt-021', title: 'Check-Shove Power', focus: 'Postflop Aggression' },
  { id: 'mtt-022', title: 'Clock Management', focus: 'Time Bank Strategy' },
  { id: 'mtt-023', title: 'Registration Edge', focus: 'Late Reg Advantages' },
  { id: 'mtt-024', title: 'Triple Barrel', focus: 'MTT Bluff Sequences' },
  { id: 'mtt-025', title: 'Level 10: MTT Champion', focus: 'Full Tourney Simulation' },
  { id: 'cash-001', title: 'Preflop Blueprint', focus: '6-Max Opening Ranges' },
  { id: 'cash-002', title: 'C-Bet Academy', focus: 'Continuation Bet Sizing' },
  { id: 'cash-003', title: 'Defense Matrix', focus: 'Facing Aggression' },
  { id: 'cash-004', title: 'Value Extractor', focus: 'Thin Value Betting' },
  { id: 'cash-005', title: 'Bluff Catcher', focus: 'Hero Call Decisions' },
  { id: 'cash-006', title: 'Position Power', focus: 'Playing In And Out Of Position' },
  { id: 'cash-007', title: '3-Bet Pots', focus: 'Elevated Pot Strategy' },
  { id: 'cash-008', title: '4-Bet Wars', focus: 'Pre-Flop Escalation' },
  { id: 'cash-009', title: 'Deep Stack Cash', focus: '200BB+ Strategy' },
  { id: 'cash-010', title: 'Short Stack Decisions', focus: 'Playing With 40 Big Blinds' },
  { id: 'cash-011', title: 'Donk Defense', focus: 'Facing Lead Bets' },
  { id: 'cash-012', title: 'River Decisions', focus: 'Final Street Mastery' },
  { id: 'cash-013', title: 'Probe Betting', focus: 'Taking The Initiative' },
  { id: 'cash-014', title: 'Check-Raise Art', focus: 'Aggression Tactics' },
  { id: 'cash-015', title: 'Overbetting', focus: 'Polarized Big Bets' },
  { id: 'cash-016', title: 'Multi-Way Pots', focus: '3+ Player Dynamics' },
  { id: 'cash-017', title: 'Rake Awareness', focus: 'Rake-Adjusted Strategy' },
  { id: 'cash-018', title: 'Blind Vs Blind', focus: 'SB Vs BB Warfare' },
  { id: 'cash-019', title: 'Straddle Games', focus: 'Extended Pot Dynamics' },
  { id: 'cash-020', title: 'Table Selection', focus: 'Finding Soft Spots' },
  { id: 'cash-021', title: 'Mixed Strategies', focus: 'Frequency Execution' },
  { id: 'cash-022', title: 'Texture Reading', focus: 'Board Analysis' },
  { id: 'cash-023', title: 'Equity Denial', focus: 'Protection Betting' },
  { id: 'cash-024', title: 'Pot Control', focus: 'Medium Strength Hands' },
  { id: 'cash-025', title: 'Level 10: Cash King', focus: 'Full Session Grind' },
  { id: 'spins-001', title: 'Hyper Opener', focus: '3-Max Early Game' },
  { id: 'spins-002', title: 'Jackpot Pressure', focus: 'High Multiplier Play' },
  { id: 'spins-003', title: 'Button Limp', focus: 'Trap Strategies' },
  { id: 'spins-004', title: 'SNG Endgame', focus: 'Final 2 Battles' },
  { id: 'spins-005', title: 'Phase Shifting', focus: 'Stack Depth Transitions' },
  { id: 'spins-006', title: 'Limp Trap', focus: 'Limp-Call Lines' },
  { id: 'spins-007', title: '50/50 Survival', focus: 'Extreme ICM' },
  { id: 'spins-008', title: 'Aggression Mode', focus: 'Constant Pressure' },
  { id: 'spins-009', title: 'Chip Lead Lock', focus: 'Protecting The Lead' },
  { id: 'spins-010', title: 'Level 10: Spin Master', focus: 'Full Spin Simulation' },
  { id: 'psy-001', title: 'Tilt Control', focus: 'Emotional Regulation' },
  { id: 'psy-002', title: 'Timing Discipline', focus: 'Consistent Action Speed' },
  { id: 'psy-003', title: 'Cooler Cage', focus: 'Bad Beat Resilience' },
  { id: 'psy-004', title: 'Pressure Chamber', focus: 'High Stakes Decisions' },
  { id: 'psy-005', title: 'Patience Master', focus: 'Waiting For Spots' },
  { id: 'psy-006', title: 'Focus Flow', focus: 'Concentration Drills' },
  { id: 'psy-007', title: 'Result Detachment', focus: 'Process Over Outcome' },
  { id: 'psy-008', title: 'Confidence Builder', focus: 'Trust Your Reads' },
  { id: 'psy-009', title: 'Fear Eraser', focus: 'Bold Decision Making' },
  { id: 'psy-010', title: 'Review Your Decisions', focus: 'Humble Learning' },
  { id: 'psy-011', title: 'Session Stamina', focus: 'Long Session Focus' },
  { id: 'psy-012', title: 'Snap Decision', focus: 'Instinct Training' },
  { id: 'psy-013', title: 'Tell Blindness', focus: 'Ignoring False Reads' },
  { id: 'psy-014', title: 'Bankroll Mind', focus: 'Money Management' },
  { id: 'psy-015', title: 'Winners Tilt', focus: 'Staying Sharp Ahead' },
  { id: 'psy-016', title: 'Variance Zen', focus: 'Accepting Swings' },
  { id: 'psy-017', title: 'Study Habits', focus: 'Effective Learning' },
  { id: 'psy-018', title: 'Table Image', focus: 'Perception Awareness' },
  { id: 'psy-019', title: 'Autopilot Escape', focus: 'Staying Present' },
  { id: 'psy-020', title: 'Level 10: Mind Master', focus: 'Full Mental Game' },
  { id: 'adv-001', title: 'Solver Mimicry', focus: 'GTO Execution' },
  { id: 'adv-002', title: 'Blocker Logic', focus: 'Card Removal Effects' },
  { id: 'adv-003', title: 'Node Locking', focus: 'Exploitative Trees' },
  { id: 'adv-004', title: 'Range Construction', focus: 'Building Strategies' },
  { id: 'adv-005', title: 'Frequency Math', focus: 'Mixed Strategy %' },
  { id: 'adv-006', title: 'EV Calculations', focus: 'Expected Value Math' },
  { id: 'adv-007', title: 'Indifference Theory', focus: 'Making Villains Neutral' },
  { id: 'adv-008', title: 'Range Advantage', focus: 'Equity Distribution' },
  { id: 'adv-009', title: 'Nut Advantage', focus: 'Polarization Spots' },
  { id: 'adv-010', title: 'Board Coverage', focus: 'Range Composition' },
  { id: 'adv-011', title: 'SPR Mastery', focus: 'Stack-To-Pot Ratios' },
  { id: 'adv-012', title: 'MDF Defender', focus: 'Minimum Defense' },
  { id: 'adv-013', title: 'Combo Counting', focus: 'Hand Combinations' },
  { id: 'adv-014', title: 'Bet Sizing Theory', focus: 'Geometric Sizing' },
  { id: 'adv-015', title: 'Population Reads', focus: 'Pool Tendencies' },
  { id: 'adv-016', title: 'Exploit Ladder', focus: 'Deviation Strategy' },
  { id: 'adv-017', title: 'Capped Ranges', focus: 'Playing Condensed' },
  { id: 'adv-018', title: 'Polarity Index', focus: 'Range Splitting' },
  { id: 'adv-019', title: 'Solver Scripts', focus: 'Sim Interpretation' },
  { id: 'adv-020', title: 'Level 10: GTO Apex', focus: 'Ultimate Theory Test' },
] as const;
export const categories = [
  ['mix', 'Daily Mix'],
  ['cash', 'Cash'],
  ['mtt', 'Tournaments'],
  ['spins', 'Spins'],
  ['psy', 'Mental Game'],
  ['adv', 'Advanced'],
  ['trivia', 'Trivia'],
] as const;

export type ConnectedTask = {
  connected?: Record<string, { score: number }>;
  linked?: string | null;
  /** The drill the server matched to a measured weakness, with the numbers behind it. */
  focus?: {
    leak: string;
    game: string;
    value: number;
    typical: number;
    against?: number;
    sample: number;
  } | null;
};

/** The plain reason a drill was picked, in the Smarter HUD's own words. Null when nothing was measured. */
export function pickedDrill(focus: ConnectedTask['focus']) {
  const drill = campaigns.find(({ id }) => id === focus?.game);
  const rule = LEAK_RULES.find(({ id }) => id === focus?.leak);
  if (!focus || !drill || !rule) return null;
  const rate = (n: number) => n.toFixed(1) + '%';
  return {
    drill,
    reason: rule.describe({
      value: rate(focus.value),
      typical: rate(focus.typical),
      against: focus.against === undefined ? null : rate(focus.against),
    }),
  };
}

export const trivia = {
  id: 'trivia',
  title: 'Poker Trivia',
  focus: 'Finish A Graded Session With At Least One Answer',
};
export const allDrills = [...campaigns, trivia];

export function dailyDrills(member: string, date: string, category: string) {
  const pool =
    category === 'mix' ? allDrills : allDrills.filter((d) => d.id.split('-')[0] === category);
  if (!pool.length) return [];
  // Walk every game before repeating one. Use the reward date, never the device's local day.
  const seed = Array.from(member).reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) >>> 0, 0);
  // 37 is coprime to every group size and skips across categories in the mix.
  const offset = (seed + 37 * Math.floor(Date.parse(date) / 86400000)) % pool.length;
  return pool.slice(offset).concat(pool.slice(0, offset));
}

export function missionTarget(id: string) {
  return id === trivia.id ? 1 : 3;
}
