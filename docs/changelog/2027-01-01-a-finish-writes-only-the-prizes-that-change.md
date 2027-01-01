# A finish writes only the prizes that change (2027-01-01)

When a large tournament finishes, other players wait on rows it holds (alerts 467018 and 467130). Part of that time was spent writing every player's prize to 0 and then writing each paid place again: 726 writes for 545 players, about 2.1 seconds, for values that were already right. `fn_settle_tournament_places` now writes a prize only when it differs. Amounts, ranks, payments and refusals are the same. Migration `20270101101312`.
