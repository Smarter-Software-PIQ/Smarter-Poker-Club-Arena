/**
 * Unique titles for discoverable Poker Arena tool pages.
 *
 * Loaded with the discover catalog after first paint. src/lib/seo.ts keeps
 * only the path list in src/lib/seo.ts so the entry chunk does
 * not download these titles or the full answer, facts, FAQ and links.
 */

export interface PublicPageMeta {
  path: string;
  title: string;
  description: string;
  heading: string;
}

export const PUBLIC_PAGE_META: Record<string, PublicPageMeta> = {
  '/features': {
    path: '/features',
    title: 'Poker Arena Tools And Features',
    description:
      'Every Public Poker Arena Tool In One Place: Clubs, Cash Games, Tournaments, Cashier, Stats, VIP, Rewards, Unions, HUD And Fair Gaming.',
    heading: 'Poker Arena Tools And Features',
  },
  '/play': {
    path: '/play',
    title: 'Poker Arena Cash Games',
    description:
      'Play Real Time Cash Games In A Private Poker Club: Hold Them, Omaha, Short Deck And Pineapple, With Club Stakes Such As 2/5.',
    heading: 'Poker Arena Cash Games',
  },
  '/tournaments': {
    path: '/tournaments',
    title: 'Poker Arena Tournaments',
    description:
      'Schedule And Play Multi Table Tournaments In A Private Poker Club, With Custom Blind Structures, Rebuys, Bounties And Automatic Payouts.',
    heading: 'Poker Arena Tournaments',
  },
  '/leaderboard': {
    path: '/leaderboard',
    title: 'Poker Arena Leaderboards',
    description:
      'Club Leaderboards Rank Players From Recorded Hands. The Public Page Explains How Ranking Works; Live Boards Stay With Signed In Members.',
    heading: 'Poker Arena Leaderboards',
  },
  '/hand-history': {
    path: '/hand-history',
    title: 'Poker Arena Hand History',
    description:
      'Every Completed Poker Arena Hand Is Recorded. Review The Action, Open The Replayer When Replay Data Exists, And Share A Hand Link.',
    heading: 'Poker Arena Hand History',
  },
  '/stats': {
    path: '/stats',
    title: 'Poker Arena Player Stats',
    description:
      'Player Statistics In Poker Arena Come From Recorded Hands. Study Volume, Results And Club Play After You Sign In.',
    heading: 'Poker Arena Player Stats',
  },
  '/vip': {
    path: '/vip',
    title: 'Poker Arena VIP Membership',
    description:
      'VIP Membership On Smarter.Poker Adds Member Benefits Across Poker Arena. Every Player Gets 500+ Free Diamonds When They Sign Up.',
    heading: 'Poker Arena VIP Membership',
  },
  '/rewards': {
    path: '/rewards',
    title: 'Poker Arena Rewards Center',
    description:
      'Rewards Center Holds Wallet Balances, VIP Status, Rakeback, Promotions, Bonuses, Achievements And Challenges For A Signed In Player.',
    heading: 'Poker Arena Rewards Center',
  },
  '/cashier': {
    path: '/cashier',
    title: 'Poker Arena Club Cashier',
    description:
      'The Club Cashier Records Chip Movements, Agent Activity And Settlement For A Private Poker Club. Live Cashier Tools Need Club Authority.',
    heading: 'Poker Arena Club Cashier',
  },
  '/search': {
    path: '/search',
    title: 'Find Poker Arena Clubs',
    description:
      'Find Players And Clubs On Poker Arena. Some Clubs Accept Requests At Once; Private Clubs Need Approval Or An Invite.',
    heading: 'Find Poker Arena Clubs',
  },
  '/clubs-list': {
    path: '/clubs-list',
    title: 'Poker Arena Club Directory',
    description:
      'The Club Directory Lists Clubs A Signed In Player Can Browse. Public Club Identity Pages Stay Separate From Private Member Data.',
    heading: 'Poker Arena Club Directory',
  },
  '/unions': {
    path: '/unions',
    title: 'Poker Arena Club Unions',
    description:
      'A Union Links Private Poker Clubs So Members Can Share Tables And Tournaments While Each Club Keeps Its Own Cashier.',
    heading: 'Poker Arena Club Unions',
  },
  '/community': {
    path: '/community',
    title: 'Poker Arena Community',
    description:
      'Community Tools Cover Friends, Messages And Club Conversation Inside Poker Arena. Live Inboxes Stay Private To The Signed In Player.',
    heading: 'Poker Arena Community',
  },
  '/advertise': {
    path: '/advertise',
    title: 'Advertise On Poker Arena',
    description:
      'Sponsors Can Book A Reviewed Picture That Sends Players To Their Own Site. Club Commander Is Not Free For Rooms.',
    heading: 'Advertise On Poker Arena',
  },
  '/smarter-hud': {
    path: '/smarter-hud',
    title: 'Poker Arena Smarter HUD',
    description:
      'The Smarter HUD Explains Table Readouts A Player Can Use During Club Play. Live HUD Data Opens After Sign In.',
    heading: 'Poker Arena Smarter HUD',
  },
  '/achievements': {
    path: '/achievements',
    title: 'Poker Arena Achievements',
    description:
      'Achievements Record Club Play Milestones For A Signed In Player. The Public Page Explains The Feature.',
    heading: 'Poker Arena Achievements',
  },
  '/challenges': {
    path: '/challenges',
    title: 'Poker Arena Daily Challenges',
    description:
      'Daily Challenges Give Signed In Players Club Play Goals. The Public Page Explains The Feature; Live Progress Stays Private.',
    heading: 'Poker Arena Daily Challenges',
  },
  '/promotions': {
    path: '/promotions',
    title: 'Poker Arena Club Promotions',
    description:
      'Club Promotions, Bonuses And Jackpots Follow The Published Promotion Rules. Live Offers Open After Sign In.',
    heading: 'Poker Arena Club Promotions',
  },
  '/rakeback': {
    path: '/rakeback',
    title: 'Poker Arena Rakeback',
    description:
      'Rakeback Returns A Share Of Club Rake According To The Live Club Record. Rates Can Change; Review The Current Offer After Sign In.',
    heading: 'Poker Arena Rakeback',
  },
  '/bonuses': {
    path: '/bonuses',
    title: 'Poker Arena Bonuses',
    description:
      'Bonuses Follow The Live Offer And Club Record. Every Player Gets 500+ Free Diamonds When They Sign Up.',
    heading: 'Poker Arena Bonuses',
  },
  '/bankroll-challenge': {
    path: '/bankroll-challenge',
    title: 'Poker Arena Bankroll Challenge',
    description:
      'The Bankroll Challenge Publishes Its Rules For Everyone. Progress Opens After Sign In. No Buy In Necessary To Read The Rules.',
    heading: 'Poker Arena Bankroll Challenge',
  },
};

export const DISCOVERABLE_APP_PATHS: readonly string[] = Object.keys(PUBLIC_PAGE_META);

export function isDiscoverableAppPath(path: string): boolean {
  return path in PUBLIC_PAGE_META;
}
