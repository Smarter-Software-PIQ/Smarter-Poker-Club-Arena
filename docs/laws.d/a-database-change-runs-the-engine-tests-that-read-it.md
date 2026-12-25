# tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts

A pull request that changes nothing under server/ runs only the engine tests that open files outside it, never all eight shards and never none: the set is derived from the test files, a test outside it that reads the repository fails and is told to add `@reads-repository`, and Server Engine refuses when neither the shards nor those tests passed.
