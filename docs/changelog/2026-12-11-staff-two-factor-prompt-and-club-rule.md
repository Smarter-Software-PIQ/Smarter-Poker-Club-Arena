# Staff two-factor: a daily prompt, the owner's readiness count and the club rule (2026-12-11)

Security wave 2. Club staff got authenticator-app enrolment and step-up in
#13212, but every `ca_` row in `public.staff_second_factor_policy` is OFF and
no club owner, co-owner or admin is enrolled, so the doors guarded by
`fn_ca_require_second_factor()` never ask anyone.

- **Prompt.** An owner, co-owner or admin with no verified factor who opens a
  staff area (Settings, Operations, Finance, Control, Members, Cashier, Data,
  Applicants, Agents, Table Management, Change History, Roster Export,
  Settlement, Admin) sees "Protect Your Club: Turn On Two-Factor" once per
  Chicago day, non-blocking, with Turn On (the existing enrolment dialog) and
  Later. `src/components/security/StaffTwoFactorPrompt*.tsx`, lazy-loaded only
  on staff paths.
- **Readiness.** Club Settings (owner only) shows "Staff With Two-Factor: N Of
  M" from `fn_ca_club_staff_second_factor_readiness` (counts only).
- **The club rule.** The owner can turn "Require Two-Factor For Staff" on for
  their own club only when every owner, co-owner and admin is enrolled
  (`fn_ca_set_club_staff_second_factor_rule`, aal2 required, refused with the
  count otherwise, audited). `fn_ca_second_factor_required()` honours it beside
  the global rows. Migration `20261211234043`; native proof
  `tests/sql/club-staff-second-factor-rule-2026-12-11/run.sh`; law
  `tests/a-club-owner-can-require-two-factor-for-staff.law.test.ts`.

No policy row is switched on and no club rule is written by this change.
