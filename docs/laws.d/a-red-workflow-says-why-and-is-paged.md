# tests/a-red-workflow-says-why-and-is-paged.law.test.ts

A workflow that fails on main alarms after six hours, or after five failures in a row
over an hour, with the job, the step and the error line. One that keeps starting and
never answers (three or more runs ended early for six hours, by event, with its jobs
finished by no other run) alarms the same way; ordinary superseding does not. Each one
the detector names is a `WorkflowRedOnMain` production alert within the same hourly
audit, open until it is green and raised again a day after somebody closes it early.
