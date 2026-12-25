// HOW TO READ A CHEAP CALL THAT KEEPS LOSING (PLO lead-26 worker riverbet31, 2026-12-25).
//
// A call at a small price (a bet of a tenth of the pot asks for 1 win in 11) loses most of the time when it is exactly
// right. On Dec 24 the lane booked "equity 0 in 10 of 10, -33.4 +/- 6.9 bb" as a measured leak for 10 river calls made at
// a mean price of 0.09: ten losses in ten at that price happen 4 times in 10 to a break-even call, and the standard error
// was the spread of ten losses, with the rare win that pays for them not in the sample. The re-count on 17 decisions held
// one win of 357 bb and read -9.7 +/- 23.4. docs/horse-root-causes.d/a-cheap-call-that-lost-every-time-was-read-as-a-leak.md.
//
// The read that fits a cheap call is on WINS: how many it won against how many a break-even call wins at its price, and
// against the win share the rule that made the call claimed. Pure arithmetic, no data read.

function count(name, v) {
  if (!Number.isInteger(v) || v < 0)
    throw new Error(`${name} must be a whole number >= 0, got ${v}`);
  return v;
}
function share(name, v) {
  if (!Number.isFinite(v) || v <= 0 || v >= 1)
    throw new Error(`${name} must be a number between 0 and 1, got ${v}`);
  return v;
}

/** P(X <= k) for X ~ Binomial(n, p), summed exactly in log space. */
export function binomialAtMost(k, n, p) {
  count('k', k);
  count('n', n);
  share('p', p);
  if (k >= n) return 1;
  let logTerm = n * Math.log(1 - p);
  let sum = Math.exp(logTerm);
  for (let i = 1; i <= k; i++) {
    logTerm += Math.log((n - i + 1) / i) + Math.log(p / (1 - p));
    sum += Math.exp(logTerm);
  }
  return Math.min(1, sum);
}

/** The fewest calls at which winning NONE says the true win share is under `price` (one-sided `alpha`). */
export function callsBeforeNoWinMeansLosing(price, alpha = 0.025) {
  share('price', price);
  share('alpha', alpha);
  return Math.ceil(Math.log(alpha) / Math.log(1 - price));
}

/**
 * The read of `n` calls made at a mean price `price` (to call / (pot + to call)) of which `wins` won.
 *  - breakEven: the chance a call that wins exactly `price` of the time wins `wins` or fewer of `n`;
 *    losing = that chance is under `alpha` (the calls win less often than their price).
 *  - claimed (optional): the win share the rule that made the calls priced them on; claimRefuted = a call that won
 *    that often would win `wins` or fewer of `n` with chance under `alpha`.
 * verdict: 'losing' | 'claim refuted, loss not shown' | 'not shown'.
 */
export function cheapCallRead({ n, wins, price, claimed, alpha = 0.025 }) {
  count('n', n);
  count('wins', wins);
  if (n === 0) throw new Error('n must be at least 1');
  if (wins > n) throw new Error(`wins (${wins}) cannot exceed n (${n})`);
  share('price', price);
  share('alpha', alpha);
  const breakEven = binomialAtMost(wins, n, price);
  const losing = breakEven < alpha;
  const out = {
    n,
    wins,
    winShare: wins / n,
    price,
    breakEven,
    losing,
    noWinNeeds: callsBeforeNoWinMeansLosing(price, alpha),
  };
  if (claimed !== undefined) {
    share('claimed', claimed);
    out.claimed = claimed;
    out.atClaim = binomialAtMost(wins, n, claimed);
    out.claimRefuted = out.atClaim < alpha;
  }
  out.verdict = losing
    ? 'losing'
    : out.claimRefuted
      ? 'claim refuted, loss not shown'
      : 'not shown';
  out.text =
    `${wins} won of ${n} at a mean price ${price}: a break-even call wins that few ${(100 * breakEven).toFixed(1)}% of the time` +
    (claimed !== undefined
      ? `; a call that wins ${claimed} of the time, ${(100 * out.atClaim).toFixed(1)}%`
      : '') +
    `. ${out.verdict.toUpperCase()}` +
    (wins === 0 && !losing ? ` (no win says losing only from ${out.noWinNeeds} calls)` : '');
  return out;
}
