/**
 * Public Poker Arena pages a signed-out visitor and a crawler can read.
 *
 * Round 2 discoverability (2026-12-27). Each entry is the answer-first copy,
 * facts, FAQ and internal links for one indexable route. The live app still
 * owns the signed-in surface at the same path; AuthGuard shows this page only
 * when there is no session. The prerender renders the same words.
 *
 * Copy rules: Title Case headings, no hyphens between words, no em dashes,
 * no 18+, no "play chips", no BB amounts, no "no real money" (use
 * "No Buy In Necessary"), dollar signs for stakes, Club Commander is not
 * free for rooms, diamonds line is exact.
 *
 * Titles and descriptions live in publicPageMeta.ts so the entry chunk can
 * name every public route without downloading this catalog.
 */

import { PUBLIC_PAGE_META } from './publicPageMeta';

export interface PublicFaq {
  question: string;
  answer: string;
}

export interface PublicFact {
  label: string;
  value: string;
}

export interface PublicLink {
  label: string;
  to: string;
}

export interface PublicPageContent {
  path: string;
  title: string;
  description: string;
  heading: string;
  answer: string;
  facts: PublicFact[];
  faqs: PublicFaq[];
  links: PublicLink[];
}

const SHARED_LINKS: PublicLink[] = [
  { label: 'Poker Arena Home', to: '/' },
  { label: 'Help Center', to: '/help' },
  { label: 'Fair Gaming', to: '/legal/fair-gaming' },
  { label: 'Legal Center', to: '/legal' },
];

function page(
  path: string,
  title: string,
  description: string,
  heading: string,
  answer: string,
  facts: PublicFact[],
  faqs: PublicFaq[],
  extraLinks: PublicLink[] = []
): PublicPageContent {
  return {
    path,
    title,
    description,
    heading,
    answer,
    facts,
    faqs,
    links: [...extraLinks, ...SHARED_LINKS.filter((link) => link.to !== path)],
  };
}

export const PUBLIC_PAGES: Record<string, PublicPageContent> = {
  '/features': page(
    '/features',
    'Poker Arena Tools And Features',
    'Every Public Poker Arena Tool In One Place: Clubs, Cash Games, Tournaments, Cashier, Stats, VIP, Rewards, Unions, HUD And Fair Gaming.',
    'Poker Arena Tools And Features',
    'Poker Arena Is The Private Club Poker Product On Smarter.Poker. Every Tool Below Has Its Own Public Page A Visitor Can Read Before Signing In.',
    [
      { label: 'Product', value: 'Poker Arena On Smarter.Poker' },
      { label: 'Account', value: 'Every Player Gets 500+ Free Diamonds When They Sign Up' },
      { label: 'Play', value: 'No Buy In Necessary To Create An Account And Read The Rules' },
      { label: 'Rooms', value: 'Club Commander Is Not Free For Rooms' },
    ],
    [
      {
        question: 'What Can I Open Without Signing In?',
        answer:
          'The Home Page, Help Center, Legal Documents, This Features Index, And Every Tool Page Linked Here. Live Tables, Wallets And Club Dashboards Stay Private.',
      },
      {
        question: 'Does A Signed In Player See These Pages?',
        answer:
          'No. A Signed In Player Still Gets The Live App At The Same Address. These Words Are For Visitors And Crawlers.',
      },
    ],
    [
      { label: 'Cash Games', to: '/play' },
      { label: 'Tournaments', to: '/tournaments' },
      { label: 'Find Clubs', to: '/search' },
    ]
  ),
  '/play': page(
    '/play',
    'Poker Arena Cash Games',
    'Play Real Time Cash Games In A Private Poker Club: Hold Them, Omaha, Short Deck And Pineapple, With Club Stakes Such As 2/5.',
    'Poker Arena Cash Games',
    'Cash Games In Poker Arena Run In Real Time Inside A Private Club. A Club Sets Its Own Stakes, Such As 2/5, And Players Sit From A Browser Or The Mobile App.',
    [
      { label: 'Games', value: "Hold'em, Omaha, Short Deck And Pineapple" },
      { label: 'Stakes', value: 'Club Stakes Are Written As 2/5' },
      { label: 'Tables', value: 'Live Tables Stay Private To Seated Players' },
    ],
    [
      {
        question: 'How Do I Join A Cash Game?',
        answer:
          'Sign In, Open Your Club Lobby, Choose A Cash Table And Take A Seat. The Public Page Explains The Game; The Live Table Needs An Account.',
      },
      {
        question: 'Can I Review A Hand After It Ends?',
        answer:
          'Yes. Hand History Records Completed Hands And Opens The Replayer When Replay Data Is Available.',
      },
    ],
    [
      { label: 'Tournaments', to: '/tournaments' },
      { label: 'Hand History', to: '/hand-history' },
    ]
  ),
  '/tournaments': page(
    '/tournaments',
    'Poker Arena Tournaments',
    'Schedule And Play Multi Table Tournaments In A Private Poker Club, With Custom Blind Structures, Rebuys, Bounties And Automatic Payouts.',
    'Poker Arena Tournaments',
    'A Club Schedules Multi Table Tournaments With Its Own Blind Structure. Players Register From The Tournament Lobby When Registration Is Open.',
    [
      { label: 'Format', value: 'Multi Table Tournaments Inside A Private Club' },
      { label: 'Lobby', value: 'Live Tournament Lists Stay Behind Sign In' },
      { label: 'Results', value: 'Finished Events Publish Results To Club Members' },
    ],
    [
      {
        question: 'How Do I Join A Tournament?',
        answer:
          'Open Tournaments, Select An Event, Review Its Structure And Entry Requirements, Then Choose Register When Registration Is Open.',
      },
      {
        question: 'Are Tournament Pages Public?',
        answer:
          'This Public Page Explains Tournaments. A Specific Live Event, Seat Or Result Board Stays Private To Signed In Club Members.',
      },
    ],
    [{ label: 'Cash Games', to: '/play' }]
  ),
  '/leaderboard': page(
    '/leaderboard',
    'Poker Arena Leaderboards',
    'Club Leaderboards Rank Players From Recorded Hands. The Public Page Explains How Ranking Works; Live Boards Stay With Signed In Members.',
    'Poker Arena Leaderboards',
    'Leaderboards Rank Club Play From Recorded Hands. A Visitor Can Read How Ranking Works Here; The Live Board Opens After Sign In.',
    [
      { label: 'Source', value: 'Recorded Hands And Club Play' },
      { label: 'Access', value: 'Live Boards Need A Signed In Club Member' },
    ],
    [
      {
        question: 'Who Appears On A Leaderboard?',
        answer:
          'Players Who Sat In Recorded Club Hands. Horses Count The Same Way Human Players Do.',
      },
    ],
    [{ label: 'Player Stats', to: '/stats' }]
  ),
  '/hand-history': page(
    '/hand-history',
    'Poker Arena Hand History',
    'Every Completed Poker Arena Hand Is Recorded. Review The Action, Open The Replayer When Replay Data Exists, And Share A Hand Link.',
    'Poker Arena Hand History',
    'Hand History Is The Record Of Completed Hands. A Signed In Player Opens A Hand, Reads The Action And Launches The Replayer When Replay Data Is Available.',
    [
      { label: 'Record', value: 'Completed Hands, Not Live Hole Cards' },
      { label: 'Replay', value: 'The Replayer Opens When Replay Data Is Available' },
    ],
    [
      {
        question: 'Where Can I Review A Hand?',
        answer:
          'Open Hand History To Find Completed Hands, Inspect The Action Record, And Launch The Hand Replayer When Replay Data Is Available.',
      },
    ],
    [{ label: 'Cash Games', to: '/play' }]
  ),
  '/stats': page(
    '/stats',
    'Poker Arena Player Stats',
    'Player Statistics In Poker Arena Come From Recorded Hands. Study Volume, Results And Club Play After You Sign In.',
    'Poker Arena Player Stats',
    'Stats Summarise Recorded Club Play. The Public Page Explains What The Tools Cover; A Player Record Opens After Sign In.',
    [
      { label: 'Source', value: 'Recorded Hands' },
      { label: 'Privacy', value: 'A Named Player Record Stays Behind Sign In' },
    ],
    [
      {
        question: 'Can A Visitor See Another Player Stats?',
        answer: 'No. Public Pages Explain The Tools. Live Statistics Need A Signed In Session.',
      },
    ],
    [{ label: 'Leaderboards', to: '/leaderboard' }]
  ),
  '/vip': page(
    '/vip',
    'Poker Arena VIP Membership',
    'VIP Membership On Smarter.Poker Adds Member Benefits Across Poker Arena. Every Player Gets 500+ Free Diamonds When They Sign Up.',
    'Poker Arena VIP Membership',
    'VIP Is The Membership Track On Smarter.Poker. Every Player Gets 500+ Free Diamonds When They Sign Up. Live VIP Status Opens After Sign In.',
    [
      { label: 'Signup', value: 'Every Player Gets 500+ Free Diamonds When They Sign Up' },
      { label: 'Prices', value: 'VIP Prices Are 1 And 20' },
    ],
    [
      {
        question: 'Do New Players Receive Diamonds?',
        answer: 'Every Player Gets 500+ Free Diamonds When They Sign Up.',
      },
    ],
    [{ label: 'Rewards Center', to: '/rewards' }]
  ),
  '/rewards': page(
    '/rewards',
    'Poker Arena Rewards Center',
    'Rewards Center Holds Wallet Balances, VIP Status, Rakeback, Promotions, Bonuses, Achievements And Challenges For A Signed In Player.',
    'Poker Arena Rewards Center',
    'Rewards Center Is The Signed In Home For Wallet, VIP, Rakeback, Promotions, Bonuses, Achievements And Challenges. This Public Page Explains Each Door.',
    [
      { label: 'Signup', value: 'Every Player Gets 500+ Free Diamonds When They Sign Up' },
      { label: 'Access', value: 'Live Balances Need A Signed In Session' },
    ],
    [
      {
        question: 'Where Can I See My Rewards?',
        answer:
          'Open Rewards Center For Wallet Balances, Transactions, VIP Status, Rakeback, Promotions, Bonuses, Achievements And Challenges.',
      },
    ],
    [
      { label: 'VIP Membership', to: '/vip' },
      { label: 'Rakeback', to: '/rakeback' },
      { label: 'Bonuses', to: '/bonuses' },
    ]
  ),
  '/cashier': page(
    '/cashier',
    'Poker Arena Club Cashier',
    'The Club Cashier Records Chip Movements, Agent Activity And Settlement For A Private Poker Club. Live Cashier Tools Need Club Authority.',
    'Poker Arena Club Cashier',
    'The Cashier Is How A Club Records Chip Movements. The Public Page Explains The Tool; Live Balances And Member Lists Stay Behind Club Authority.',
    [
      { label: 'Role', value: 'Club Chip Ledger And Settlement' },
      { label: 'Access', value: 'Live Cashier Needs Confirmed Club Authority' },
    ],
    [
      {
        question: 'Can A Visitor Move Chips?',
        answer: 'No. Cashier Actions Need A Signed In Operator With The Right Club Role.',
      },
    ],
    [{ label: 'Club Management Features', to: '/features' }]
  ),
  '/search': page(
    '/search',
    'Find Poker Arena Clubs',
    'Find Players And Clubs On Poker Arena. Some Clubs Accept Requests At Once; Private Clubs Need Approval Or An Invite.',
    'Find Poker Arena Clubs',
    'Search Helps A Signed In Player Find Clubs And Players. This Public Page Explains How Joining Works Before You Create An Account.',
    [
      { label: 'Join', value: 'Open Request, Approval Or Invite, Depending On The Club' },
      { label: 'Account', value: 'A Free Smarter.Poker Account Opens Search' },
    ],
    [
      {
        question: 'How Do I Find Or Join A Club?',
        answer:
          'Use Find Players And Clubs From The Menu. Some Clubs Accept Requests Immediately; Private Clubs Require Approval Or An Invite.',
      },
    ],
    [{ label: 'Club Directory', to: '/clubs-list' }]
  ),
  '/clubs-list': page(
    '/clubs-list',
    'Poker Arena Club Directory',
    'The Club Directory Lists Clubs A Signed In Player Can Browse. Public Club Identity Pages Stay Separate From Private Member Data.',
    'Poker Arena Club Directory',
    'The Directory Helps A Player Browse Clubs. Live Membership, Wallets And Tables Stay Private. Public Club Identity, When A Club Publishes It, Never Indexes Member Data.',
    [
      { label: 'Directory', value: 'Browse Clubs After Sign In' },
      { label: 'Privacy', value: 'Member Lists And Wallets Are Never Public' },
    ],
    [
      {
        question: 'Is Every Club Public?',
        answer:
          'No. Private Clubs Require Approval Or An Invite. Only A Club That Publishes Identity Shares A Public Card.',
      },
    ],
    [{ label: 'Find Clubs', to: '/search' }]
  ),
  '/unions': page(
    '/unions',
    'Poker Arena Club Unions',
    'A Union Links Private Poker Clubs So Members Can Share Tables And Tournaments While Each Club Keeps Its Own Cashier.',
    'Poker Arena Club Unions',
    'Unions Let Several Clubs Share Play. Each Club Keeps Its Own Cashier. Live Union Operations Stay With Signed In Overseers.',
    [
      { label: 'Purpose', value: 'Shared Tables And Tournaments Across Clubs' },
      { label: 'Cashier', value: 'Each Club Keeps Its Own Chip Ledger' },
    ],
    [
      {
        question: 'Can Multiple Clubs Form A Union?',
        answer:
          'Yes. Clubs In A Union Share Tables And Tournaments, And Each Club Keeps Its Own Cashier.',
      },
    ],
    [{ label: 'Features', to: '/features' }]
  ),
  '/community': page(
    '/community',
    'Poker Arena Community',
    'Community Tools Cover Friends, Messages And Club Conversation Inside Poker Arena. Live Inboxes Stay Private To The Signed In Player.',
    'Poker Arena Community',
    'Community Pages Cover Friends And Club Conversation. This Public Page Explains The Tools; Message Contents Never Appear Without Sign In.',
    [
      { label: 'Tools', value: 'Friends, Messages And Club Conversation' },
      { label: 'Privacy', value: 'Inboxes And Profiles Stay Behind Sign In' },
    ],
    [
      {
        question: 'Are Messages Public?',
        answer: 'No. Messages, Friend Lists And Conversation Pages Are Private Account Surfaces.',
      },
    ]
  ),
  '/advertise': page(
    '/advertise',
    'Advertise On Poker Arena',
    'Sponsors Can Book A Reviewed Picture That Sends Players To Their Own Site. Club Commander Is Not Free For Rooms.',
    'Advertise On Poker Arena',
    'An Outside Sponsor, Signed In, Books A Picture That Sends Players To Their Own Site. The House Reviews Every Flight. Club Commander Is Not Free For Rooms.',
    [
      { label: 'Review', value: 'The House Reviews Every Flight' },
      { label: 'Rooms', value: 'Club Commander Is Not Free For Rooms' },
    ],
    [
      {
        question: 'Can Anyone Publish An Ad At Once?',
        answer:
          'No. A Signed In Sponsor Books A Flight And The House Reviews It Before Players See It.',
      },
    ]
  ),
  '/smarter-hud': page(
    '/smarter-hud',
    'Poker Arena Smarter HUD',
    'The Smarter HUD Explains Table Readouts A Player Can Use During Club Play. Live HUD Data Opens After Sign In.',
    'Poker Arena Smarter HUD',
    'The Smarter HUD Is The Table Readout For Club Play. This Public Page Explains What It Shows; Live Numbers Appear Only At A Signed In Table.',
    [
      { label: 'Place', value: 'Table Readouts During Club Play' },
      { label: 'Access', value: 'Live HUD Data Needs A Signed In Session' },
    ],
    [
      {
        question: 'Does The HUD Show Hidden Cards?',
        answer: 'No. The HUD Uses Public Table Information And The Player Own Record.',
      },
    ],
    [{ label: 'Cash Games', to: '/play' }]
  ),
  '/achievements': page(
    '/achievements',
    'Poker Arena Achievements',
    'Achievements Record Club Play Milestones For A Signed In Player. The Public Page Explains The Feature.',
    'Poker Arena Achievements',
    'Achievements Mark Play Milestones. Live Progress Opens After Sign In.',
    [{ label: 'Access', value: 'Live Progress Needs A Signed In Session' }],
    [
      {
        question: 'Where Do Achievements Appear?',
        answer: 'Open Achievements From Rewards Center After You Sign In.',
      },
    ],
    [{ label: 'Rewards Center', to: '/rewards' }]
  ),
  '/challenges': page(
    '/challenges',
    'Poker Arena Daily Challenges',
    'Daily Challenges Give Signed In Players Club Play Goals. The Public Page Explains The Feature; Live Progress Stays Private.',
    'Poker Arena Daily Challenges',
    'Daily Challenges Are Play Goals For A Signed In Player. This Public Page Explains Them; Live Progress Needs An Account.',
    [{ label: 'Access', value: 'Live Challenge Progress Needs Sign In' }],
    [
      {
        question: 'Can A Visitor Complete A Challenge?',
        answer:
          'No. Challenges Track A Signed In Player. Read The Bankroll Challenge Rules On Their Own Public Page.',
      },
    ],
    [{ label: 'Bankroll Challenge', to: '/bankroll-challenge' }]
  ),
  '/promotions': page(
    '/promotions',
    'Poker Arena Club Promotions',
    'Club Promotions, Bonuses And Jackpots Follow The Published Promotion Rules. Live Offers Open After Sign In.',
    'Poker Arena Club Promotions',
    'Promotions Are Club Offers Governed By The Public Promotion Rules. Live Claim Tools Open After Sign In.',
    [
      { label: 'Rules', value: 'Read Poker Arena Promotion Rules Before You Claim' },
      { label: 'Access', value: 'Live Offers Need A Signed In Session' },
    ],
    [
      {
        question: 'Where Are Promotion Rules?',
        answer: 'Open Poker Arena Promotion Rules And Promo Chip Rules In The Legal Center.',
      },
    ],
    [{ label: 'Promotion Rules', to: '/legal/promotions' }]
  ),
  '/rakeback': page(
    '/rakeback',
    'Poker Arena Rakeback',
    'Rakeback Returns A Share Of Club Rake According To The Live Club Record. Rates Can Change; Review The Current Offer After Sign In.',
    'Poker Arena Rakeback',
    'Rakeback Is A Club Reward Tied To Recorded Play. The Public Page Explains It; Live Rates Open After Sign In.',
    [{ label: 'Source', value: 'The Live Club Or Rakeback Record' }],
    [
      {
        question: 'Why Can A Rakeback Rate Change?',
        answer:
          'Reward Amounts Come From The Live Offer, Club, Or Rakeback Record. Review The Current Promotion And Claim Terms Before Participating.',
      },
    ],
    [{ label: 'Rewards Center', to: '/rewards' }]
  ),
  '/bonuses': page(
    '/bonuses',
    'Poker Arena Bonuses',
    'Bonuses Follow The Live Offer And Club Record. Every Player Gets 500+ Free Diamonds When They Sign Up.',
    'Poker Arena Bonuses',
    'Bonuses Are Club And Platform Offers. Every Player Gets 500+ Free Diamonds When They Sign Up. Live Claim Tools Open After Sign In.',
    [
      { label: 'Signup', value: 'Every Player Gets 500+ Free Diamonds When They Sign Up' },
      { label: 'Play', value: 'No Buy In Necessary To Create An Account' },
    ],
    [
      {
        question: 'Do New Players Receive Diamonds?',
        answer: 'Every Player Gets 500+ Free Diamonds When They Sign Up.',
      },
    ],
    [{ label: 'Rewards Center', to: '/rewards' }]
  ),
  '/bankroll-challenge': page(
    '/bankroll-challenge',
    'Poker Arena Bankroll Challenge',
    'The Bankroll Challenge Publishes Its Rules For Everyone. Progress Opens After Sign In. No Buy In Necessary To Read The Rules.',
    'Poker Arena Bankroll Challenge',
    'The Bankroll Challenge Rules Are Public. A Signed Out Visitor Can Read Them Here. Progress And Enrollment Open After Sign In. No Buy In Necessary To Read The Rules.',
    [
      { label: 'Rules', value: 'Public On This Page' },
      { label: 'Progress', value: 'Opens After Sign In' },
      { label: 'Play', value: 'No Buy In Necessary To Read The Rules' },
    ],
    [
      {
        question: 'Can I Read The Rules Without An Account?',
        answer: 'Yes. The Rules Are Public. Enrollment And Progress Ask You To Sign In.',
      },
    ],
    [{ label: 'Daily Challenges', to: '/challenges' }]
  ),
};

export { DISCOVERABLE_APP_PATHS, isDiscoverableAppPath } from './publicPageMeta';

export function publicPageFor(path: string): PublicPageContent | undefined {
  return PUBLIC_PAGES[path];
}

for (const path of Object.keys(PUBLIC_PAGES)) {
  const page = PUBLIC_PAGES[path];
  const meta = PUBLIC_PAGE_META[path];
  if (
    !meta ||
    meta.title !== page.title ||
    meta.description !== page.description ||
    meta.heading !== page.heading
  ) {
    throw new Error(`public page meta drifted from the discover catalog at ${path}`);
  }
}
for (const path of Object.keys(PUBLIC_PAGE_META)) {
  if (!(path in PUBLIC_PAGES)) {
    throw new Error(`public page meta names ${path} with no discover catalog entry`);
  }
}
