# tests/every-publish-gets-a-verdict.law.test.ts

Every client publish whose origin job landed is covered by a complete Post-Deploy E2E client verdict (its own run, or the newer run that superseded its replaced lane); the hourly production integrity audit names that verdict and fails when a publish has none after six hours or when it cannot read the answer.
