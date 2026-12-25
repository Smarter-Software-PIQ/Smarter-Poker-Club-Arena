// reshove20 (copied from the reraise20 fit): dump the engine's 169x169 class equity table and class labels (read-only helper, not committed)
const D: any = await import(`${process.argv[2]}/server/src/engine/HorseHoldemTournamentRaiseDefence.ts`);
const A: any = await import(`${process.argv[2]}/server/src/engine/HorseHoldemTournamentAllInCall.ts`);
const eq: number[] = [];
for (let h = 0; h < 169; h++) for (let v = 0; v < 169; v++) eq.push(D.classVsClassEquity(h, v));
console.log(JSON.stringify({ classes: A.HOLDEM_CLASSES, order: A.STRENGTH_ORDER, eq }));
