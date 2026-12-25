# tests/production-only-specs-have-pre-merge-guards.law.test.ts

Every contract a production-only browser spec asserts (tests/e2e/production-spec-guards.json) names its sources and at least one existing guard that runs on a pull request, a new production-only spec cannot arrive unmapped, the unmapped list only shrinks, and .husky/pre-push runs the guards of every touched contract.
