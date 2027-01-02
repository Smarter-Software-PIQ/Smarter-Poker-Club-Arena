# The selector and the cutover ask one question (2027-01-01)

The 10:00 AM engine update was selected at 9:31 and refused itself at 10:00 (run 53159134100). Why its certificate left out a
migration its copy held is in `2027-01-01-a-certificate-names-every-migration-its-copy-holds.md`. This is the other half.

- **Why it was selected.** The selector compared the copy's rows with production's. The cutover holds only the digest the
  certificate names. Nobody asked about that digest until the break had started.
- **Now** the selector and the readiness report ask the cutover's own function (`cutover_answer`) about it. A certificate that
  would be refused is passed over, so an older good build can be chosen.
- **A refusal names the versions** and the side that has them. The 10:00 AM line would have read "production holds and the
  certificate does not name 20270101090559; engine-inert, not counted: 20270101081506, 20270101085800, 20270101113055". The
  names are looked for after the verdict and cannot change it.
- **What counts as harmless did not change**, and neither did what the cutover accepts.
- **Still true.** With more than ten engine-inert files newer than the build, a copy that lacks one from the middle cannot be
  recognised from a digest. The cutover would refuse it; the selector now passes it over and says so.
