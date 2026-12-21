// How often the floating dock saves and re-reads messenger continuity (the
// draft and the reading position of a conversation). One place for every
// delay; nothing else in the dock may hold a save or re-read delay of its own
// (tests/messenger-dock-sync-is-quiet.law.test.ts).
//
// SERVER-SIDE COUNTERPART: World Hub's `src/lib/messenger/continuityBudget.mjs`.
// This dock has no messenger API of its own; it calls World Hub's
// `/api/messenger/continuity` and `/api/messenger/send-message`. World Hub
// computes its caps for that route (saves and reads a minute per session) from
// the FASTEST surface that calls it. Until 2026-12-20 that was this dock: a
// draft save 600 ms after each pause in typing and a reading-position save
// 400 ms after each scroll. World Hub's "Too many requests / Retry" strip came
// from surfaces saving faster than the server accepted. The values below are
// slower than those, which is always safe for the server. Making any of them
// FASTER than World Hub's `DRAFT_SAVE_DELAY_MS` / `POSITION_SAVE_DELAY_MS`
// needs the World Hub constants changed first.

// A draft is saved to the account this long after typing pauses. It is on the
// device from the first keystroke either way.
export const DOCK_DRAFT_SAVE_DELAY_MS = 1500;

// The reading position has no timer at all: it is saved when the person
// leaves the conversation (closing or minimising the chat, hiding the tab,
// leaving the page). `null` means "wait for the next flush".
export const DOCK_POSITION_SAVE_DELAY_MS = null;

// Save notices from the account's other surfaces (another tab, World Hub's
// messenger) are answered with one re-read per conversation per this delay.
export const PEER_REREAD_DELAY_MS = 750;
