# The money and Messenger screens carry no yellow

Owner, 2026-12-31: "change all yellow font to another color".

Why it broke: each union, agent, wallet, cashier and statement screen picked its
own amber or gold by hand, and no test read a colour there. Waiting is now ice
blue, problems are red. Law: `tests/money-screens-carry-no-yellow.law.test.ts`.
