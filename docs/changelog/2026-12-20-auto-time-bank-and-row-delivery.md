# Auto Time Bank and club row delivery

In production run 50624269358 the settings check waited for a wildcard read after the client started naming its columns. The response also omitted the account ID required by the check. The hook and browser now share one explicit column list including the owner. The check rejects partial reads and malformed choices, checks both saves against the authenticated user and still reloads to prove the off setting.

Both club views received updates, but the observer counted two table focus changes as gameplay. The engine uses these messages to adjust delivery for an existing subscription. The shared guard admits only the three fields the client sends with a table UUID and boolean focus. Gameplay and unknown operations stay blocked. Both subscriptions must be present and receiving updates before closing one. The retained subscription must receive another update.

Regression tests use the settings hook projection and the actual messages from the client socket multiplexer. Both checks failed before the fix. No engine or database changes are needed.
