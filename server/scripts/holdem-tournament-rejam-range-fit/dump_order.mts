const A: any = await import(`${process.argv[2]}/server/src/engine/HorseHoldemTournamentAllInCall.ts`);
const out: Record<string, number> = {}; let cum = 0;
for (const i of A.STRENGTH_ORDER) { const c = A.HOLDEM_CLASSES[i]; const n = A.holdemClassComboCount(c); out[c] = (cum + n / 2) / 1326; cum += n; }
console.log(JSON.stringify(out));
