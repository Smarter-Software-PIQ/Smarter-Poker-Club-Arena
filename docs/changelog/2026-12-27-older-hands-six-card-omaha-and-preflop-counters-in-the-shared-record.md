# The shared record of a player: older hands, six-card Omaha, and how he enters a pot

Three additions to the platform's one lifetime record of every player. No Horse decision changes: the record is
handed to a decision only while a listed reader option is on, and none is added here.

- Older hands. A new operator mode (`opponent-hud-build.ts --merge-sections`, workflow input `scope: merge-sections`)
  adds each player's older hands to the by-situation part of his stored row and changes nothing else in it. It can be
  stopped and run again. Hand history records the speed of a hand (table or Lightning) only from about November 8
  2026, so older hands cannot be filed by situation.
- Six-card Omaha. Its lifetime record was stored and no decision could be handed it. The road is built (a six-card
  decision carries the record, starting from people's own six-card rates: 4,020 hands of 21 people, November 14 to
  December 13 2026; fold to a re-raise was too thin and uses the five-card rate) and stays closed: its reader list is
  empty until the older law that forbids a six-card packet is amended by the lane lead.
- How he enters a pot. The record now counts, per situation, his opens, limps, raises and all-ins by size, and his
  answers to a raise and to an all-in, in a section of its own (`pf`).
- Omaha tournaments. The packet with the by-size counters (how often he bets when checked to and how big, how often
  he folds to a bet by its size, how many of his shown bets were strong) could reach Omaha decisions in cash games
  only. Tournament decisions (heads-up Sit & Go, Spin, multi-table) now have their own reader list for it; it is empty
  until the first tournament price option is registered.
- Who is handed what. One table lists, for every game and format, which reader options attach the record or why
  nothing is handed, and a law runs every row. The engine counts deliveries by game and format and raises an alert
  when a reader is on and nothing arrives, or when hands are applied and none is filed by situation.
