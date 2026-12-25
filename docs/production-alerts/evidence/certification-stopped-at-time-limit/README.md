# Evidence: certification stopped at its time limit (read 2026-12-23, 16:05 to 16:15Z)

The newest 300 Backup Engine runs (back to 2026-12-18T19:10Z) were listed. Of
those that ended cancelled or failed, these certify jobs were cancelled:

| run | certify job | minutes |
|---|---|---|
| 50398928236 | 155503996830 | 90 |
| 50733889950 | 156560157030 | 87 |
| 50983343574 | 157397610507 | 85 |

Job 157397610507: last certify output 05:45:21Z (soak chosen: 900 s), then
nothing until `The operation was canceled.` at 07:09:52Z. The verdict step then
published "failed before certifying (provider, dispatch proof or checkout)".

Job 158332904940 (run 51256224468, 83 minutes) finished and kept its log:

| UTC | stage |
|---|---|
| 05:49:30 | live |
| 05:56:59 | rollback rehearsal ok, 449 s |
| 06:10:06 | forward passed but the test player's seat left; rehearse once more |
| 06:43:37 | forward rehearsal ok, 2,798 s in all |
| 07:00:38 | tournament-freeze qualification starts |
| 07:05:10 | qualification ok |

Test on the old workflow: 3 of 5 cases fail. On the new one: 5 of 5 pass.
