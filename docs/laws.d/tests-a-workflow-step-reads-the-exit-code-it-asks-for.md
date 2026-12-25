# tests/a-workflow-step-reads-the-exit-code-it-asks-for.law.test.ts

GitHub runs a step under `bash -e`, so a bare command that answers with a non-zero exit code ends the step before `$?` is read. Every step that reads `$?` turns errexit off first or uses `|| code=$?`; a suite that reached no verdict is not failed again by its own coverage contract; and the client job's summary names every exit code that can turn it red.
