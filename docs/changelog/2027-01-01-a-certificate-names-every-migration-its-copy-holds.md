# A certificate names every migration its copy holds

**What happened.** The 10:00 Chicago engine cutover of January 1, 2027 was refused (receiver run 53159134100):
`INSTALLED MIGRATIONS CHANGED AFTER CERTIFICATION ... (8ce74ae2d7ee, 6804 rows) are not the set the Backup copy was
certified with (aa49d0934c56)`. The serving engine kept running and no player was affected beyond the break.

**It was not an install during the cutover.** The first suspect was 20270101130925 (#15702). Its install run was
created at 10:04:16 Chicago; the refusal was already in the receiver's log at 10:00:10. The last install before the
cutover finished at 07:22. Production had not changed for two and a half hours.

**The cause.** Target `95aa79098cf0` was certified by its own push run, so its control commit was itself. The copy was
restored later and already held two migrations merged after the target: 20270101090559 and 20270101113055.
`certified-digest` leaves out a version that neither the target's nor the control's tree ships, because World Hub shares
the history table. Given the older tree, it left those two out as if they were World Hub's. The selector compared the
copy's full evidence with main's tree and accepted it. The cutover has only the digest: it read main's tree, counted
20270101090559 (the retired Diamond buy-in, not engine-inert), and refused.

**Proof.** From the retained `schema-evidence.json` of Backup run 53143391839:

| Set                                                                 | Rows | Digest         |
| ------------------------------------------------------------------- | ---- | -------------- |
| The copy, named with the target's tree (what the certificate said)  | 6800 | `aa49d0934c56` |
| The copy, named with the cutover's tree                             | 6802 | `dadb5f16dcb9` |
| That plus the two inert files installed by 07:22 (what was refused) | 6804 | `8ce74ae2d7ee` |

With the certificate named `dadb5f16dcb9`, the same check leaves out 20270101081506 and 20270101085800 as engine-inert
and answers READY.

**The fix.** Both certify steps of `backup-engine.yml` now name the digest with main as read after the soak
(`backup-step-helpers.py digest-control`). A file merges before it installs, so that tree lists every Club Arena version
the copy can hold. If main cannot be read after three tries, the run warns and uses its control commit as before; the
cutover may then refuse, and never accepts more. The cutover's own check is unchanged.

**Why no install waits for a cutover.** A hold was considered and not added. A file merged after the release controls
were chosen (about 30 minutes before the cycle) is in neither tree the cutover compares, and an engine-inert file is left
out, so an ordinary install cannot cause this refusal. Engine migrations are already held by the merge window.

**How often.** Of the cutover refusals on #11599 since November 24 and the failed receiver runs since November 10 whose
log names a cause, this is the only one with this reason.

**What prevents it returning.** `tests/a-certificate-names-every-migration-its-copy-holds.law.test.ts` runs the two real
workflow fragments against a real git remote and then the real cutover check.

**Still true.** A certificate written before this change keeps its old name and can be refused the same way until the
next certification replaces it.
