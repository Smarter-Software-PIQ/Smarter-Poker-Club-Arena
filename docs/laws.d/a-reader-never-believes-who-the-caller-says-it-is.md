# tests/a-reader-never-believes-who-the-caller-says-it-is.law.test.ts

A SECURITY DEFINER function that a browser role can execute, that has a parameter
naming who is asking (`p_actor`, `p_caller`, `p_viewer`, `p_requester`,
`p_operator`) and never consults `auth.uid()` is refused on the pull request, also
when it only reads. No allowlist. `fn_notice_cashout_card` stays closed to browsers.
