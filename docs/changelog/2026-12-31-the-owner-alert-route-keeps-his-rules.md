# The owner alert route keeps his clubs only rules (2026-12-31)

The tests for "only games in his own clubs" replay the migrations that installed each rule. A later migration that replaced the whole function could drop one and every test would still pass; an open pull request did exactly that with the slow hand rule. A law now reads every whole replacement and names the rule it leaves out. It checks every file rather than the newest by number, because a lower number can be installed later.
