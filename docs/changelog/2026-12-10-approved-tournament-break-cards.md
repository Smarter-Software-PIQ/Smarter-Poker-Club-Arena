# Approved Tournament Break Cards And Readable My Players

## Scope And Authority

The owner approved replacing and publishing the regular tournament-break and
add-on-break designs shown in chat, then explicitly included the small card
that remains on the table after closing the popup. The earlier My Players
request requires its names, details and avatars to match Ranking.

This is a Club Arena client change. It does not change tournament timing,
purchase eligibility, prices, wallet operations, engine behavior or database
schema. Other dialogs retain their existing design.

## Cause And Change

The table-wide smarterdesign console provider replaced the break card's
previous painted presentation with the generic thin console. The break card
now owns the specifically approved Smarter.Poker chrome and blue frame, so
its design does not depend on the global console skin. The same frame is used
for the full popup, minimized regular break, minimized add-on break and live-hand
waiting notice. All values, labels and controls remain live DOM content.

Close, Escape and View Table minimize the card. Its on-table card reopens it.
The add-on count remains subscribed while minimized and the Add On control
remains reachable beneath the active add-on timer. The live-hand notice remains
noninteractive and the full card still waits for this table's hand to finish.
The committed deadline, authoritative blind values, field totals, prize pool,
five chip leaders and entrant-only hourly statistics retain their original
read and refresh paths. Only the glass body scrolls on a short screen.

My Players previously inherited 11px names and 10px status text with a 28px
avatar, while Ranking used 20px names, 14px details and 36px avatars. Both
sections now use shared 20/14/36 sizing tokens. Status sits below the alias,
summary controls occupy a separate row and Watch moves below the identity
when the actual card width is narrow. Presence, notes and roster behavior remain.

## Verification

Local focused behavior, sizing and visual evidence is recorded by the owning
task. Protected delivery must run the current required checks on the final PR
head. Publication is complete only after the existing Publish Club Arena
workflow succeeds and both production build-info endpoints identify its SHA.

Policy read: version 2.9, manifest SHA-256
`dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`,
2026-12-10 05:16:35 UTC. Authoring base:
`1cc72a366f67e633a9139a830297933de116986d`.
