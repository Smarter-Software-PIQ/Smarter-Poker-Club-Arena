export function projection(terms: { free: number; vip: number }, free: number, vip: number) {
  if (![free, vip].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1000000)) return null;
  return terms.free * free + terms.vip * vip;
}
