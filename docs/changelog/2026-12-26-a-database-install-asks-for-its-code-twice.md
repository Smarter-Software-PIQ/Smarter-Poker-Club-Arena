# A database install asks for its code twice

The second try for a hung code download now also covers the workflows that install a merged
database change and the ones that prove a release live: 21 checkouts in
`apply-merged-migration.yml`, `dispatch-merged-migrations.yml` and `post-deploy-e2e.yml`.
A hang there used to end an install that then waited three hours for its next window.

Seven downloads have hung since the second try went live this morning. Six recovered by
themselves. In the seventh both tries hung on the same machine and a person started it again.

Law: `tests/a-required-check-never-waits-on-a-silent-download.law.test.ts`.
