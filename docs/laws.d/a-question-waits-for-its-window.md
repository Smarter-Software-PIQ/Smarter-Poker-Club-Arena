# tests/a-question-waits-for-its-window.law.test.tsx

The confirm window and the tournament sign-up window load after the first screen. `ConfirmHost` itself stays in the first download, so `isConfirmHostMounted`, which the duplicate-send guard reads, is true from the first render. A question asked before its window is here waits for it and is then shown; one that loses its host, or never gets one within ten seconds, is answered no, and for a sign-up the player is told nothing was charged. It is never answered yes.
