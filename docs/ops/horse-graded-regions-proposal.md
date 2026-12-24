# Proposal: Grade The Region An Option Reads, Not The Whole Shared File

Status: PROPOSED 2026-12-24 (worker harden28). Nothing in this file is built. It needs the lane lead's ruling, because it changes what the evidence of an ON option is pinned to.

## The problem

An authority file that claims "Evidence MET" pins the code its grade ran on with one Graded-Code line. `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (ON since audit #297) pins seven whole files. Four of them are the option's own small modules. One is not: `server/src/services/TournamentBrainContext.ts` is 2,438 lines, the tournament context of every tournament decision, and was changed by 9 commits in the 30 days before the grade. The option reads a few dozen of those lines (the pricing figures: `committedPrizePoolOfRow`, `dueAddOnPricingOfRow`, `finalPoolPerChipOfRow` and the three fields they fill).

So every pull request that adds one line anywhere in that file stales the grade of a live option. On 2026-12-24 #14042 did (one `unitCents` line) and had to be redesigned; the next tournament context change will do the same. The choices today are to keep the shared file frozen for as long as the option is on, or to re-issue evidence for a change that did not touch what was graded. Neither is right.

## What already exists

The line already takes regions (`scripts/ops/horse-option-graded-code-lib.mjs`, 2026-12-08): an item `<path>#<region>` covers only the lines between `// graded-region:<region>:begin` and `// graded-region:<region>:end`, each marker once, the region not empty. Comments and formatting never count. The law and the early check (`scripts/ci/graded-code-touch.mjs`) both read regions today. No authority file uses one: there is no `graded-region:` marker in `server/src`.

## What is proposed

1. **A rule for new lines.** A Graded-Code line names a whole file only when the file is the option's own module (its name carries the option's subject, or the option's declaration lists it as its change site). A shared file (the tournament context, `HorseLogic.ts`, a pricing module read by more than one option) is named by region. `scripts/ops/horse-option-graded-code.mjs` would refuse a whole-file item for a file on a short list of shared files, and the option preflight (`scripts/ops/horse-option-preflight.sh`) would say so before the first push.
2. **A region is closed under what it calls.** A region that calls a function of the same file outside the region does not pin the decision. The generator would list the same-file identifiers a region uses that are defined outside every region of that line, and the author either widens the region or names a second one. This is the part that makes a region safe to trust, and it is the part that does not exist yet.
3. **Moving the ON option to regions is a re-issue, done once, by the lead.** For the knockout head option: mark the pricing block of `TournamentBrainContext.ts` (the three `...OfRow` functions, `tournamentPurchaseQuote` which they call, and the three context fields), and replace the whole-file item by the region item. The proof that nothing graded changed is mechanical: at the graded commit `fec9c87bf793`, the normalised text of the region plus the six unchanged items is computed with markers added as comments only (the normalisation drops comment lines, so adding markers does not change any hashed text of the other items), and the same region text is shown identical on main. The line changes, so the file's sha256 changes: the evidence row is recorded again (`ready` prints the statement) with an ACCEPT that reads exactly that proof. No grade is re-run, because no graded code changed.
4. **Order.** Rule 1 and the generator's closure listing first (new options stop pinning shared files whole). The ON option's re-issue second, at a quiet hour, with the switch untouched: the database's authority check is on `set`, and no `set` is made.

## What it does not solve

- A change inside the region is a change to graded code. It stays a stop, and should.
- A region cannot follow code that moves to another file; the item fails ("region not found") and the line is re-issued by the lead.
- Data files (`*.data.ts`) are pinned whole and should stay so: a changed table is a changed option.

## Until it is ruled

The early check names the option, its state and the choices within the first minutes of a pull request. An addition to a shared graded file goes in its own module (choice 1 of the check).
