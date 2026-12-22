# server/src/engine/presentation/potWinProfitIsTheWinnersStackGain.law.test.ts

On a real hand driven through HandController and the engine's own WINNERS handler, every pot_win winner entry carries `invested`, one entry per winner, and `amount - invested` equals that winner's final stack minus their starting stack: an uncalled bet returned to the winner is not counted as their own chips, and a side-pot winner's award is every pot share summed. This is the profit the table's 25 BB confetti shower reads (Dan 2026-12-17: "ONLY WHEN THE USER WINS 25 OR MORE BB (NOT INCLUDING THERE OWN CHIPS)").
