/**
 * How often an open union page re-reads a union that another operator, or a
 * settlement, may have changed. public.unions is not in the realtime
 * publication (its row is rewritten by every settlement), so this read is the
 * delivery path, not a net behind one.
 */
export const UNION_REREAD_MS = 60_000;
