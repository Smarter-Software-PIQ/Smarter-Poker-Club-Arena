# tests/a-workflow-step-under-test-gets-gnu-date.law.test.ts

A test that runs a slice of a workflow's bash holding GNU `date -d` provides GNU date (tests/helpers/gnuDate.ts links gdate as date on macOS), because BSD date expands it to nothing and the step silently takes another branch.
