import { supabase } from '../lib/supabase';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { enumToTitleCase } from '../utils/titleCase';
import { formatWalletChips } from '../utils/format';
import { toCsv } from '../utils/downloadCsv';

export const statementSections = {
  grants: 'Promo History',
  activity: 'Chip Activity',
  fees: 'Fee History',
  withdrawals: 'Withdrawals',
  audit: 'Override Audit',
} as const;
export type StatementSection = keyof typeof statementSections;
export type StatementRequest = { section: StatementSection; page: number; asOf: string | null };
export interface StatementLine {
  at: string;
  kind: string;
  state?: string;
  amount?: number | null;
  target?: number;
  before?: number | null;
  remaining?: number | null;
  credit?: number;
  lost?: number;
  spent?: number;
  multiplier?: number;
  issuer?: string | null;
  expiry?: string | null;
  ref?: string | null;
  version?: string | null;
  rules?: Record<string, number> | null;
  actor?: string | null;
  actor_id?: string | null;
  reason?: string | null;
  tournament?: string | null;
}
export interface StatementPage {
  as_of: string;
  section: StatementSection;
  page: number;
  rows: StatementLine[];
  more: boolean;
  audit: boolean;
  withdrawals: boolean;
}

function validLine(value: unknown, section: StatementSection): value is StatementLine {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  if (
    typeof row.at !== 'string' ||
    !Number.isFinite(Date.parse(row.at)) ||
    typeof row.kind !== 'string' ||
    !row.kind
  )
    return false;
  if (
    [
      'state',
      'issuer',
      'expiry',
      'ref',
      'version',
      'actor',
      'actor_id',
      'reason',
      'tournament',
    ].some((k) => row[k] != null && typeof row[k] !== 'string')
  )
    return false;
  if (
    ['amount', 'target', 'multiplier', 'before', 'remaining', 'credit', 'lost', 'spent'].some(
      (k) => row[k] != null && !Number.isFinite(row[k])
    )
  )
    return false;
  if (
    row.rules != null &&
    (typeof row.rules !== 'object' ||
      Array.isArray(row.rules) ||
      Object.values(row.rules).some((n) => !Number.isFinite(n)))
  )
    return false;
  if (section !== 'audit' && (row.actor_id != null || row.reason != null || row.actor != null))
    return false;
  if (section === 'fees') return Number.isFinite(row.credit);
  if (section === 'grants')
    return (
      Number.isFinite(row.amount) && Number.isFinite(row.multiplier) && Number.isFinite(row.target)
    );
  return section !== 'withdrawals' || Number.isFinite(row.amount);
}

export function parseStatement(value: unknown, request: StatementRequest): StatementPage {
  const v = value as StatementPage & { success?: boolean };
  if (
    !v ||
    v.success !== true ||
    v.section !== request.section ||
    v.page !== request.page ||
    typeof v.as_of !== 'string' ||
    !Number.isFinite(Date.parse(v.as_of)) ||
    typeof v.more !== 'boolean' ||
    typeof v.audit !== 'boolean' ||
    typeof v.withdrawals !== 'boolean' ||
    (v.section === 'audit' && !v.audit) ||
    (v.section === 'withdrawals' && !v.withdrawals) ||
    !Array.isArray(v.rows) ||
    v.rows.length > 50 ||
    v.rows.some((row) => !validLine(row, request.section))
  )
    throw new Error('Promo Statement Unavailable');
  return v;
}

export async function readPromoStatement(
  clubId: string,
  userId: string,
  request: StatementRequest,
  signal: AbortSignal
) {
  const club = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
  if (!club || !isUUID(userId)) throw new Error('Choose A Club Member');
  const { data, error } = await runWithRequestDeadline(
    (s) =>
      supabase
        .rpc('fn_ca_promo_statement', {
          p_club_id: club,
          p_user_id: userId,
          p_section: request.section,
          p_page: request.page,
          p_as_of: request.asOf,
        })
        .setHeader('x-ca-promo-request', 'explicit')
        .abortSignal(s),
    { signal }
  );
  if (error) throw error;
  return parseStatement(data, request);
}

export const sectionNotes: Record<StatementSection, string> = {
  grants:
    'Grant Amounts And Recorded Restrictions At The Selected Time. Older Balances And Policies May Be Unrecorded.',
  activity:
    'Recorded Grant Changes, Returns And Releases. Hand Activity Covers The Previous 31 Days. Activity Lines Can Describe The Same Chips.',
  fees: 'Previous 31 Days By Earned Time. Credits Reflect Current Refund And Reversal Records. Fees At The Same Instant Are Grouped.',
  withdrawals:
    'Completed Club Withdrawals From All Funds. A Withdrawal Does Not Identify Which Grant Paid It.',
  audit:
    'Released Amounts Apply To The Recorded Restriction Only. Other Fees, Age Rules And Source Reviews Can Still Apply.',
};

export function statementFields(row: StatementLine, section: StatementSection): [string, string][] {
  const fields: [string, string][] = [];
  const chips = (label: string, amount: number | null | undefined) => {
    if (amount !== undefined)
      fields.push([label, amount === null ? 'Not Recorded' : formatWalletChips(amount)]);
  };
  chips(section === 'grants' ? 'Received' : section === 'fees' ? 'Charged' : 'Chips', row.amount);
  if (row.issuer) fields.push(['Issued By', row.issuer]);
  if (row.multiplier != null) fields.push(['Grant Multiplier', String(row.multiplier) + 'x']);
  chips('Grant Fee Target', row.target);
  chips('Qualifying Fees', row.credit);
  chips('Fees Applied', row.spent);
  chips('Lost', row.lost);
  chips('Restricted Before', row.before);
  chips(section === 'grants' ? 'Remaining' : 'Restricted After', row.remaining);
  if (section === 'audit') {
    chips('Released', row.before);
    fields.push(
      ['Reviewed By', row.actor || 'Not Recorded'],
      ['Administrator ID', row.actor_id || 'Not Recorded'],
      ['Reason', row.reason || 'Not Recorded']
    );
  }
  if (section === 'grants') {
    fields.push(
      ['Recorded Expiry', row.expiry || 'None Recorded'],
      ['Policy Version', row.version || 'Not Recorded']
    );
    if (row.rules)
      for (const [key, value] of Object.entries(row.rules))
        fields.push([enumToTitleCase(key), String(value)]);
  }
  if (row.ref) fields.push(['Reference', row.ref]);
  return fields;
}

// Fetch only on explicit export. Keep the same cutoff throughout and never append staff-only
// override notes to a player's statement. Large statements can still be saved page by page.
export async function collectStatement(
  read: (request: StatementRequest, signal: AbortSignal) => Promise<StatementPage>,
  asOf: string | null,
  signal: AbortSignal
): Promise<StatementPage[]> {
  const pages: StatementPage[] = [];
  const sections: StatementSection[] = ['grants', 'activity', 'fees', 'withdrawals'];
  for (const section of sections) {
    if (section === 'withdrawals' && !pages[0].withdrawals) continue;
    for (let index = 0; ; index++) {
      if (signal.aborted) throw new Error('Statement Cancelled');
      if (pages.length >= 24) throw new RangeError('Statement Too Large');
      const page = await read({ section, page: index, asOf: pages[0]?.as_of ?? asOf }, signal);
      if (
        pages.length &&
        (page.as_of !== pages[0].as_of ||
          page.withdrawals !== pages[0].withdrawals ||
          page.audit !== pages[0].audit)
      )
        throw new Error('Statement Scope Changed');
      pages.push(page);
      if (!page.more) break;
    }
  }
  return pages;
}

export function statementCsv(input: StatementPage | StatementPage[], club: string, member: string) {
  const pages = Array.isArray(input) ? input : [input];
  const entries = pages.flatMap((page) =>
    page.rows.map((row) => ({ page, row, fields: statementFields(row, page.section) }))
  );
  const keys = Array.from(new Set(entries.flatMap((entry) => entry.fields.map(([key]) => key))));
  return toCsv(
    [
      'Club',
      'Member',
      'As Of',
      'Section',
      'Page',
      'Scope',
      'Recorded At',
      'Type',
      'Status',
      ...keys,
    ],
    entries.map(({ page, row, fields }) => {
      const values = Object.fromEntries(fields);
      return [
        club,
        member,
        page.as_of,
        statementSections[page.section],
        page.page + 1,
        sectionNotes[page.section],
        row.at,
        row.kind,
        row.state,
        ...keys.map((key) => values[key]?.replace(/[\r\n\t]/g, ' ')),
      ];
    })
  );
}
