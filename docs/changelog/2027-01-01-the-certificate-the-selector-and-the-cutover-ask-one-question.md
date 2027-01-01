# The certificate, the selector and the cutover ask one question (2027-01-01)

The 10:00 AM engine update refused itself after it had been selected (run 53159134100): production's installed migrations
`8ce74ae2d7ee` were "not the set the Backup copy was certified with (`aa49d0934c56`)". It named no migration.

- **Which ones.** Both digests were recomputed from production's rows and git. The certificate lacked exactly
  `20270101081506`, `20270101085800`, `20270101090559` and `20270101113055`. Three are engine-inert; `20270101090559` is not,
  and it decided the refusal. World Hub's migrations and `20270101130925` played no part.
- **Why.** A version no Club Arena tree ships is left out as another repository's. The certificate read only the tree of the
  commit its own run started from, the target. The four files merged in the three minutes after it, so the certificate called
  them foreign even if the copy held them. The cutover reads a later tree, which ships them.
- **Why it was selected.** The selector compared the copy's rows with production's, by one later tree on both sides. It never
  looked at the digest the cutover would be held to.
- **Now** the certificate also reads main as it is when the certificate is written, and leaves out engine-inert files as the
  cutover does. The selector and the readiness report ask the cutover's own function (`cutover_answer`) about the certificate's
  digest, so a certificate that would be refused is passed over for an older good one.
- **A refusal names the versions** and the side that has them. The names are looked for after the verdict and cannot change it.
- **What counts as harmless did not change.** A copy that lacks a file the engine may use is refused by both, as before.
