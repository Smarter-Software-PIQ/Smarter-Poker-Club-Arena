# A second event with the same name is numbered, not dropped

The owner of POW poker saved two daily tournaments with one name, "NLH
0.05/0.10", at the same time: one with a 20 chip entry, one with 5. Only the 20
chip event ever appeared. The index that stops a schedule from putting one
occurrence on the board twice reads the name and the start time, so the second
schedule's event was refused every minute, logged as "already live", and the
owner was told nothing.

Migration `20261231005323` numbers the later event " #2", as satellites into one
target have been numbered since November 8. It applies to an event from another
schedule and to one a person creates by hand. The index is unchanged and still
refuses the same schedule's occurrence twice, and an unscheduled event a server
job writes twice. No existing row is written; the missing event appears on the
spawner's next pass.
