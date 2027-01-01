# A credential is watched before it dies

**What broke.** The Supabase service key in the agents' `.env` was refused for 15 days before anyone acted, and the World Hub's Vercel and Printful tokens died unnoticed. On December 25, 15 `.env` files in the two shared checkouts could be read by every account on the Mac.

**Why.** Only Supabase's two keys were ever asked about. Nothing looked at file modes.

**What changed.** The Mac's heartbeat runs `operations/ops-mac/credential_watch.py` once per Chicago day.

- It asks GitHub, Hetzner, Vercel, Anthropic and Twilio whether they still accept the credential in `~/Documents/club-arena/.env`. GitHub and Vercel say when one ends, so those warn 14 days ahead (`CredentialNeedsRenewal`).
- It lists untracked `.env*` files in both checkouts that group or others can read (`EnvFileReadableByOthers`): names and modes, never contents.
- Each problem is one open row, closed by the first check that finds it gone. A timeout changes nothing. A healthy credential writes nothing.

The World Hub's own copies are asked by its provider account watch, on the schedule that already existed. A migration puts both sources in `security_access`, so they are not escalated as unknown.

**Pinned by** `operations/ops-mac/test_credential_watch.py`, in Incident class proofs with `test_env_credentials.py`, which no workflow ran before.
