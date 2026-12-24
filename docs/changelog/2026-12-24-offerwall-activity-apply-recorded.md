# Offerwall Activity Apply Recorded

Production ran `20261223003425_offerwall_user_activity` at 6:34 PM Chicago on December 22, 2026,
before any Club Arena pull request. A code search of the organization found no file carrying it, and
once its 24 hour grace ended `Installed and merged migrations agree` failed on main and on every pull
request.

`supabase/migrations/20261223003425_offerwall_user_activity.sql` is production's SQL byte for byte
(md5 `4bbd31c387f5d6107c3491b03661f745`), with its row in `scripts/ci/recorded-migrations.manifest.json`. Nothing is
replayed and the offerwall itself is unchanged.
