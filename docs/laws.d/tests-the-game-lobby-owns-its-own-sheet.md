# tests/the-game-lobby-owns-its-own-sheet.law.test.ts

The Must Move / Game Lobby is styled by MustMoveLobbyModal.css alone and shares no sheet or class with the tournament popup, its body scrolls and its tables never shrink, and no on-demand table popup overrides a sheet another on-demand popup also loads (load order between two sheets is not a promise).
