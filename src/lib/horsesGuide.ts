/**
 * HORSES, IN PLAIN WORDS (owner order, 2027-01-02). Folded under its own key in the Horses section, for
 * the owner who is deciding: a "?" bubble was tried and covered the setting it explains. Every sentence is what the database does (20270101202711, 20270101212629, fn_horse_cash_game_allowed);
 * tests/the-horses-guide-says-what-the-database-does.law.test.ts reads the same definitions, so a rule that changes
 * there without changing here fails.
 */
export const horsesGuide = (
  /** The days a loss counts for, or null from a database that counts since Horses were turned on. */
  limitDays: number | null,
  /** Whether this club may also have them in Sit & Gos and tournaments. */
  events = false
): readonly { title: string; lines: readonly string[] }[] => [
  {
    title: 'What They Are',
    lines: [
      'Horses Are Players Run By Smarter.Poker. They Play By The Same Rules And Pay The Same Rake As Everybody Else.',
    ],
  },
  {
    title: 'Whose Chips',
    lines: [
      'Your Club Bank Lends Each Horse Its Buy-In, Always The Most The Table Allows. No Other Club Pays For It.',
      'When It Leaves, Every Chip It Has Goes Back To Your Bank. If It Won, The Bank Is Up. If It Lost, The Bank Is Down.',
    ],
  },
  {
    title: 'Where They Play',
    lines: [
      `${events ? 'At A Cash Table, Only' : 'Only At A Cash Table'} Where A Person Is Playing. When The Last Person Leaves, They Leave Too.`,
      "Blinds Up To 1/2 In Hold'em And Omaha, 5/10 In Fixed Limit, And 0.50/1 In Every Other Game, Omaha Hi-Lo Included.",
      events
        ? 'Never In Lightning Games, Private Tables Or Tables Where You Approve Buy-Ins.'
        : 'Never In Tournaments, Sit & Gos, Spins, Lightning Games, Private Tables Or Tables Where You Approve Buy-Ins.',
      'The First Comes A Minute Or Two After Somebody Sits Down, If One Is Free. The Next Ones Come A Few Minutes Apart.',
      'If A Person Is Waiting For A Full Table, A Horse Gives Up Its Seat After Its Hand.',
      ...(events
        ? [
            'With The Second Switch On, They Also Fill A Sit & Go, Heads Up Or Spin A Person Has Entered, And Bring A Tournament Up To Its Minimum Just Before It Starts. Never A Satellite, A Free Event, A Multi-Day Event Or A Private One.',
          ]
        : []),
    ],
  },
  {
    title: 'The Two Limits',
    lines: [
      'Most Horses At Once Counts Every Table In Your Club Together, From 1 To 12.',
      limitDays === null
        ? 'Most Chips At Risk Counts The Chips Out Now Plus What Horses Have Lost Since You Turned Them On. Turning Them Off And On Starts That Count Over.'
        : `Most Chips At Risk Counts The Chips Out Now Plus What Horses Lost In The Last ${limitDays} Days. Turning Them Off And On Does Not Start It Again.`,
      'At The Limit The Bank Lends No More, And The Horses Already Playing May Stay. Winnings Never Raise It.',
    ],
  },
  {
    title: 'Turning Them Off',
    lines: [
      'No New Horse Sits Down From That Moment. Each One Playing Finishes Its Hand, Leaves, And Its Chips Go Back To The Bank.',
      ...(events
        ? [
            'In An Event That Has Not Started, The Entry Is Refunded To The Bank. One That Has Started Is Played To Its End.',
          ]
        : []),
      'Asking To Join A Union Turns Them Off Too.',
    ],
  },
];
