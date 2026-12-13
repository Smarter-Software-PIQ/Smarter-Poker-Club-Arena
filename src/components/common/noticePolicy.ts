/** Retired even if a background event or an older server sends the copy again.
 * Match the notice title only. A failure to close a table still needs attention.
 */
export function isRetiredNotice(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  const title = message.trim().replace(/\s+/g, ' ');
  return (
    /^(?:slow connection|(?:your |the )?connection (?:is |may be )?slow|(?:daily )?challenge completed?|milestone unlocked|achievement unlocked)\b/i.test(
      title
    ) ||
    /^(?:(?:this |that |the |your |a )?table (?:(?:has |is |was )?closed|is no longer (?:open|running))|closed (?:a|\d+) tables? you are no longer seated at)\b/i.test(
      title
    )
  );
}
