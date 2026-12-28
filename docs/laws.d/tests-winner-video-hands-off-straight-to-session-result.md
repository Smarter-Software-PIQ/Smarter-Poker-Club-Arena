# tests/winner-video-hands-off-straight-to-session-result.law.test.ts

Owner order December 28, 2026: once the Winners video starts for a Sit & Go or Spin, it must never take the player back to the table. As soon as the video ends playing or is skipped, `Cinema` fires `onEnded`/`close`, `TournamentWinnerOverlay` invokes `onDismiss` immediately without a 500ms fade-out, and `TablePage` flushes the pending Session Result card handoff while keeping the overlay up until the table closes.
