# tests/a-runs-jobs-are-read-one-way.law.test.ts

A script that reads the jobs of a CI run reads them through `scripts/ci/lib/run-jobs.mjs`: thirty at a time, and the list must be whole by GitHub's own count. GitHub gives up after about ten seconds, and a hundred jobs of a run that was started again take nearly that, so such a run answered 502 to every try. The law lists the files that ask for more and only ever read small runs; a new one fails it.
