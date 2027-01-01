# Horses In Club Settings

2027-01-01. Club Settings has a Horses section for the owner and co-owners of a club outside every union: on or off, the most Horses at once (1 to 12), the most chips at risk, and what the club bank has out right now. It says plainly that the bank pays and can lose chips.

Every figure and every refusal comes from `fn_club_horses_state` and `fn_club_horses_set` (migration 20270101163949). The section draws nothing for anybody the database does not offer it to, which includes every union club and, at the first stage, every real club. Turning Horses off never depends on what is typed in the limits. The figures refresh every 20 seconds while Horses are on or still leaving, and never type over the owner.
