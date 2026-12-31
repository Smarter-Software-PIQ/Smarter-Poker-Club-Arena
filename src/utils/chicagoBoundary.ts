/**
 * Leaderboard rounds open and close at 00:00 UTC, which is the evening before
 * in Chicago (6:00 PM in winter, 7:00 PM in summer). Players are told the time
 * on their own clock, never the UTC date.
 */
export function chicagoBoundary(date: string | Date): string {
  const at = typeof date === 'string' ? new Date(`${date}T00:00:00Z`) : date;
  if (Number.isNaN(at.getTime())) return typeof date === 'string' ? date : '';
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...options }).format(at);
  return `${part({ weekday: 'long', month: 'short', day: 'numeric' })} At ${part({ hour: 'numeric', minute: '2-digit' })}`;
}

/** The hour a UTC-midnight round turns over on a Chicago clock, today's season. */
export function chicagoTurnover(now: Date = new Date()): string {
  const boundary = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + ((7 - now.getUTCDay()) % 7)
    )
  );
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  }).format(boundary);
}
