# tests/desktop-p4b-cardbacks-wings-export.law.test.ts

Enforces Phase 4B Club Arena desktop invariants:

1. Complete opponent face-down card-back visibility strictly outboard across 2–10 max rings and fine-pointer multi-DPI laptops (`360–500px` viewport height at `>= 769px` width), including universal `--vh-corner-drop`, 9/10-max top-cap fan clearance, live in-hand `z-index: 11` layering (below revealed showdown cards at `14`), and Post-It markers kept on their approved inboard shoulder.
2. Pure-CSS `container-type: size` / `100cqh` stage height matching inside `.table-page--desktop-stage` so ultrawide monitors, manual size presets, and width-bound `1x3` multi-table panes have zero dead vertical gap without adding JS-written variables or state selectors to the felt reserve graph.
3. Zero-overlap desktop side wings: `<TableChat>` mounts outside `.table-page__stage` so Auto-Fit transforms never shrink docked chat; tiled multi-table grid panes suppress non-modal wing docking; `DesktopLeftDock` offsets cleanly below Bad Beat Jackpot plaques; landscape ovals clear open left/right wings; and docked right-wing `Chat | Hands` enforces mutual exclusion with a 1-click switcher while keeping widescreen dock rules before `(display-mode: standalone)`.
4. 1-click "Copy PT4 / PS" in `HandHistoryPanel` delegates strictly to `toPokerStarsHand()` and single-door `copyText(..., 'HandHistoryPanel.copy_pt4_ps')` with zero `navigator.clipboard` usage and honest refusal of unfaithful formats.
5. `DesktopLeftDock` renders Effective Stack (BB) and server-authoritative Tournament Level / Next Level / `serverNow()` Countdown / Players Left / Rank / Avg Stack / Hero M-Ratio telemetry without duplicating Supabase reads or bloating `src/main.tsx`.
