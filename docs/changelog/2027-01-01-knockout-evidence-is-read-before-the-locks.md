# Knockout evidence is read before the finish takes its locks (2027-01-01)

When a mystery bounty event finishes it proves every knockout from before the bounties opened. At Prime Time that was 1,148 old hands: about 4.2 seconds from disk, 0.6 once read. It was done while other players' rows were held, and a bounty pick and a reveal failed waiting (alert 467018). The engine's request right before the finish now reads the same evidence first, holding nothing. The finish still proves everything itself. Migration `20270101101947`.
