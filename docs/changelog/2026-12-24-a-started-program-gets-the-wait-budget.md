# A test that starts a program gives it time to start

2026-12-24. A required engine check failed on a pull request with no engine change: a test gave a command 5,000 ms, and starting it took 5,070 ms on a busy runner. The same trap was in 24 places in 11 test files. They now use the suite's shared wait budget, and a law fails on a new one. Tests only; nothing that ships changes.
