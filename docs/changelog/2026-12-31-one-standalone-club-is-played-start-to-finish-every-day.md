# One standalone club is played from start to finish every day

On December 30 nobody could say whether a club outside a union works. The daily
rabbit hunt certificate did deal five hands in one each day, but both players
only folded, and no check had an owner create a tournament, count the chips
after a cash game, or open the owner's financial screen.

The same daily run now has a second step, on the same timer and the same test
accounts. In a private club funded by its own opening chips:

- the owner opens a cash game, two players sit, three hands are played to a
  showdown, both leave, and their wallets hold what they brought less exactly
  the recorded rake;
- the owner creates a tournament with no approval step, three players pay to
  enter, the engine starts it, it is played to the end, and one winner gets the
  whole prize pool;
- the owner creates a Heads Up, which must open with exactly one waiting table;
  both players take a seat, the engine starts it and pays it, and nothing is
  left in escrow. A Spin must open with its table too, and the owner closes it
  unplayed. Until #15344 is installed this part says UNKNOWN;
- the club lobby and Club Financials open for the owner without an error, in a
  club that has never held a Diamond.

Each part reports on its own, so a failed run names what failed. Two failed
days in a row reach the operational inbox, as that certificate already does.

The test club is retired afterwards by a new service-only database door,
`fn_ca_retire_standalone_fixture`. It refuses unless the bank plus every chip
retired as rake and fees equals the whole opening grant. Until that door is
installed the step creates nothing and says so.

**Not covered.** Approving a cashier Cash Out Request. It leaves the owner an
agent wallet and a request the retirement count reads as open forever, so the
test club could never be retired.
