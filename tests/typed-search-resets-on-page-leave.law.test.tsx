/**
 * LAW: TYPED SEARCH INPUTS RESET TO EMPTY WHENEVER LEAVING A PAGE OR MODAL
 * ═══════════════════════════════════════════════════════════════════════════
 * Registry: docs/laws.d/tests-typed-search-resets-on-page-leave.md
 *
 * Owner direction (2026-12-21):
 *   "when you are inside of player management, or the cashier and manually type
 *    a name, then leave the page, and go back, that same name is still in the
 *    search box, if you leave that page, any and all previously typed characters
 *    need to reset to nothing. change that functionality globally, its super
 *    annoying."
 *
 * Enforces four permanent layers:
 *   1. Full-codebase TypeScript AST scan over every `src/**\/*.{ts,tsx}` file:
 *      - Zero `usePlayerPreference` calls may use a search preference key.
 *      - Zero `<input type="search">` or search-labelled `<input>` elements may
 *        bind `value` to a state variable backed by `usePlayerPreference`,
 *        `localStorage`, or `sessionStorage`.
 *   2. Runtime source guard in `usePlayerPreference`: calling it with any
 *      search preference key throws immediately in dev/test.
 *   3. Legacy storage & account preference purge in `rosterWorkspace`: existing
 *      rows in `user_page_preferences` and `sessionStorage` containing legacy
 *      non-empty `search` strings always decode/load/save/return with
 *      `search === ''` while preserving `filter`, `sort`, and `columns`.
 *   4. Behavioral router navigation proof: typing into Player Management or a
 *      modal search box, leaving the route (or opening a player record and
 *      navigating Back, or closing the modal), and returning resets the search
 *      input to `""`.
 */
import '@testing-library/jest-dom/vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  actor: { user: { id: 'viewer-search-law' } },
  toast: { success: vi.fn(), error: vi.fn() },
  page: vi.fn(),
  summary: vi.fn(),
  exportRoster: vi.fn(),
  remoteRows: new Map<string, { value: unknown; revision: number }>(),
}));

vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => fx.actor }));
vi.mock('../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => false }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: () => {},
  useMasterBusSubscription: () => {},
}));
vi.mock('../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: () => {} }));
vi.mock('../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: () => {},
}));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => fx.toast }));
vi.mock('../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000099',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../src/services/ClubRosterService', () => ({
  default: {
    getRosterPage: fx.page,
    getSummary: fx.summary,
    exportRoster: fx.exportRoster,
  },
  mapRosterRow: (row: unknown) => row,
  MemberAccessDeniedError: class extends Error {},
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => {
        const terms: Record<string, string> = {};
        const query = {
          eq: (col: string, val: string) => {
            terms[col] = val;
            return query;
          },
          maybeSingle: async () => ({
            data: fx.remoteRows.get(`${terms.user_id}/${terms.preference_key}`) ?? null,
            error: null,
          }),
        };
        return query;
      },
    }),
    rpc: async (_fn: string, args?: { p_changes?: Array<{ field: string; value: unknown }> }) => ({
      data: {
        ok: true,
        results: (args?.p_changes ?? []).map((c) => ({
          field: c.field,
          status: 'applied',
          revision: 2,
          value: c.value,
        })),
      },
      error: null,
    }),
  },
}));

import {
  isForbiddenSearchPreferenceKey,
  usePlayerPreference,
} from '../src/hooks/usePlayerPreference';
import {
  defaultRosterWorkspace,
  loadRosterWorkspace,
  readRosterWorkspace,
  rosterPositionKey,
  rosterWorkspaceKey,
  takeRosterReturnPosition,
  writeRosterReturnPosition,
  writeRosterWorkspace,
} from '../src/lib/rosterWorkspace';
import { rosterSearchKey } from '../src/lib/rosterCache';
import ClubMembersPage from '../src/pages/ClubMembersPage';
import { FAQPanel } from '../src/components/support/FAQPanel';

const ROOT = join(__dirname, '..');
const SRC_ROOT = join(ROOT, 'src');

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

describe('LAW: typed search inputs reset to empty on page leave and never persist', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    fx.remoteRows.clear();
    vi.clearAllMocks();
    fx.page.mockResolvedValue({
      items: [
        {
          user_id: 'member-1',
          alias: 'Johnny Aces',
          username: 'johnnyaces',
          role: 'player',
          can_view_financials: true,
          can_view_notes: false,
          downline_total: 0,
          total_fees: 0,
          downline_fees: 0,
          chip_balance: 500,
          player_wallet: 500,
          agent_wallet: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      filtered_total: 1,
    });
    fx.summary.mockResolvedValue({
      viewer_role: 'owner',
      capabilities: {
        can_view_financials: true,
        can_export: true,
        can_manage_members: true,
        can_view_notes: true,
      },
      counts: { total: 1, online: 1, seated: 0, agents: 0, admins: 0 },
      data_version: null,
      page_size: 80,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('AST scan: zero usePlayerPreference calls or search <input> bindings across src/ persist typed search queries', () => {
    const files = collectSourceFiles(SRC_ROOT);
    const forbiddenPreferenceCalls: string[] = [];
    const persistedSearchInputs: string[] = [];

    for (const fullPath of files) {
      const relPath = relative(ROOT, fullPath).replace(/\\/g, '/');
      const code = readFileSync(fullPath, 'utf8');
      const sf = ts.createSourceFile(
        relPath,
        code,
        ts.ScriptTarget.Latest,
        true,
        fullPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      );

      // Track every variable initialized from usePlayerPreference, localStorage.getItem, or sessionStorage.getItem
      const persistedVars = new Map<string, string>();

      const visitDeclarations = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText(sf);
          if (callee === 'usePlayerPreference' && node.arguments.length > 0) {
            const firstArg = node.arguments[0];
            if (ts.isStringLiteralLike(firstArg)) {
              if (isForbiddenSearchPreferenceKey(firstArg.text)) {
                forbiddenPreferenceCalls.push(
                  `${relPath}: usePlayerPreference("${firstArg.text}")`
                );
              }
            } else if (ts.isTemplateExpression(firstArg)) {
              const tail = firstArg.templateSpans.at(-1)?.literal.text ?? '';
              if (isForbiddenSearchPreferenceKey(tail)) {
                forbiddenPreferenceCalls.push(
                  `${relPath}: usePlayerPreference(${firstArg.getText(sf)})`
                );
              }
            }
          }
        }

        if (ts.isVariableDeclaration(node) && node.initializer) {
          const initText = node.initializer.getText(sf);
          const isPersistedInit =
            (ts.isCallExpression(node.initializer) &&
              node.initializer.expression.getText(sf) === 'usePlayerPreference') ||
            /\b(?:localStorage|sessionStorage)\.getItem\s*\(/.test(initText);

          if (isPersistedInit) {
            if (ts.isArrayBindingPattern(node.name)) {
              const first = node.name.elements[0];
              if (first && ts.isBindingElement(first) && ts.isIdentifier(first.name)) {
                persistedVars.set(first.name.text, initText);
              }
            } else if (ts.isIdentifier(node.name)) {
              persistedVars.set(node.name.text, initText);
            }
          }
        }
        ts.forEachChild(node, visitDeclarations);
      };

      visitDeclarations(sf);

      const inspectJsx = (node: ts.Node) => {
        if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
          if (node.tagName.getText(sf) === 'input') {
            let isSearchInput = false;
            let valueExpr: ts.Expression | null = null;

            for (const prop of node.attributes.properties) {
              if (!ts.isJsxAttribute(prop) || !prop.initializer) continue;
              const attrName = prop.name.getText(sf);
              const rawVal = prop.initializer.getText(sf);

              if (attrName === 'type' && /^['"]search['"]$/i.test(rawVal)) {
                isSearchInput = true;
              }
              if (attrName === 'role' && /^['"]searchbox['"]$/i.test(rawVal)) {
                isSearchInput = true;
              }
              if (
                (attrName === 'placeholder' || attrName === 'aria-label') &&
                /\bsearch\b/i.test(rawVal)
              ) {
                isSearchInput = true;
              }
              if (
                attrName === 'value' &&
                ts.isJsxExpression(prop.initializer) &&
                prop.initializer.expression
              ) {
                valueExpr = prop.initializer.expression;
              }
            }

            if (isSearchInput && valueExpr) {
              const rootIdent = ts.isIdentifier(valueExpr)
                ? valueExpr.text
                : ts.isPropertyAccessExpression(valueExpr) && ts.isIdentifier(valueExpr.expression)
                  ? valueExpr.expression.text
                  : null;
              if (rootIdent && persistedVars.has(rootIdent)) {
                persistedSearchInputs.push(
                  `${relPath}: <input value={${valueExpr.getText(sf)}}> backed by ${persistedVars.get(rootIdent)}`
                );
              }
            }
          }
        }
        ts.forEachChild(node, inspectJsx);
      };

      if (fullPath.endsWith('.tsx')) inspectJsx(sf);
    }

    expect(forbiddenPreferenceCalls).toEqual([]);
    expect(persistedSearchInputs).toEqual([]);
  });

  it('runtime hook guard refuses forbidden search keys in usePlayerPreference', () => {
    const forbiddenKeys = [
      'CashierTradePage:search',
      'CashierTradePage:recordQuery',
      'ClubDetailPage:memberSearch',
      'AgentDashboardPage:playerSearch',
      'UnionDashboardPage:rosterSearch',
      'clubData:searchInput',
      'SearchPage:query',
      'tableStudio.assetSearch',
      'findPlayer.search',
    ];
    for (const key of forbiddenKeys) {
      expect(isForbiddenSearchPreferenceKey(key), key).toBe(true);
      expect(() => renderHook(() => usePlayerPreference(key, ''))).toThrow(
        /forbidden: typed search inputs must use transient state/i
      );
    }
    expect(isForbiddenSearchPreferenceKey('CashierTradePage:roleFilter')).toBe(false);
    expect(isForbiddenSearchPreferenceKey('SearchPage:recentSearches')).toBe(false);
    expect(isForbiddenSearchPreferenceKey('SearchPage:category')).toBe(false);
  });

  it('purges legacy persisted search values from user_page_preferences and sessionStorage while keeping filter, sort, and columns', async () => {
    const viewer = 'viewer-search-law';
    const club = '00000000-0000-0000-0000-000000000099';

    // Seed both legacy sessionStorage keys and a preexisting server row containing old search strings
    sessionStorage.setItem(rosterSearchKey(viewer, club), JSON.stringify('StaleTabSearch'));
    sessionStorage.setItem(
      rosterWorkspaceKey(viewer, club),
      JSON.stringify({
        version: 3,
        search: 'StaleSessionSearch',
        filter: 'agents',
        sort: 'fees',
        columns: ['fees', 'wallets'],
      })
    );
    fx.remoteRows.set(`${viewer}/roster:workspace:${club}`, {
      value: {
        version: 3,
        search: 'StaleServerSearch',
        filter: 'online',
        sort: 'wallet',
        columns: ['fees', 'activity'],
      },
      revision: 4,
    });

    const syncRead = readRosterWorkspace(viewer, club);
    expect(syncRead?.search).toBe('');
    expect(syncRead?.filter).toBe('agents');
    expect(sessionStorage.getItem(rosterSearchKey(viewer, club))).toBeNull();

    const loaded = await loadRosterWorkspace(viewer, club);
    expect(loaded).toEqual({
      search: '',
      filter: 'online',
      sort: 'wallet',
      columns: ['fees', 'activity'],
    });

    writeRosterWorkspace(viewer, club, {
      ...defaultRosterWorkspace(),
      search: 'MustNeverPersist',
      filter: 'seated',
    });
    expect(readRosterWorkspace(viewer, club)?.search).toBe('');

    writeRosterReturnPosition(viewer, club, {
      version: 1,
      entryKey: 'entry-1',
      workspace: { ...defaultRosterWorkspace(), search: 'MustNotRestore' },
      viewportTop: 300,
      windowTop: 0,
    });
    expect(sessionStorage.getItem(rosterPositionKey(viewer, club))).not.toContain('MustNotRestore');
    expect(takeRosterReturnPosition(viewer, club, 'entry-1')?.workspace.search).toBe('');
  });

  it('behavioral navigation: typing in Player Management or a modal and leaving/closing resets the search box to nothing on return', async () => {
    vi.useFakeTimers();

    function NavigationHarness() {
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate('/cashier')}>
            Go To Cashier
          </button>
          <button type="button" onClick={() => navigate('/clubs/kings-club/members')}>
            Go To Members
          </button>
          <Routes>
            <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
            <Route
              path="/clubs/:clubId/members/:userId"
              element={
                <button type="button" onClick={() => navigate(-1)}>
                  Back From Member
                </button>
              }
            />
            <Route path="/cashier" element={<div>Cashier Destination</div>} />
          </Routes>
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
        <NavigationHarness />
      </MemoryRouter>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    const input = screen.getByRole('searchbox', { name: 'Search Club Members' });
    fireEvent.change(input, { target: { value: 'Johnny' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(input).toHaveValue('Johnny');

    // Case A: open a player record and press Back -> search resets to ""
    fireEvent.click(screen.getByRole('button', { name: /^Open Johnny Aces/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Back From Member' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByRole('searchbox', { name: 'Search Club Members' })).toHaveValue('');

    // Case B: type again, navigate to Cashier, then navigate back to Player Management -> search resets to ""
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
      target: { value: 'Johnny' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByRole('searchbox', { name: 'Search Club Members' })).toHaveValue('Johnny');

    fireEvent.click(screen.getByRole('button', { name: 'Go To Cashier' }));
    expect(screen.getByText('Cashier Destination')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Go To Members' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByRole('searchbox', { name: 'Search Club Members' })).toHaveValue('');

    // Case C: closing a mounted modal resets its typed search when reopened
    const { rerender } = render(<FAQPanel isOpen={true} onClose={() => {}} />);
    const faqInput = screen.getByPlaceholderText('Search For Answers...');
    fireEvent.change(faqInput, { target: { value: 'Jackpot' } });
    expect(faqInput).toHaveValue('Jackpot');
    rerender(<FAQPanel isOpen={false} onClose={() => {}} />);
    rerender(<FAQPanel isOpen={true} onClose={() => {}} />);
    expect(screen.getByPlaceholderText('Search For Answers...')).toHaveValue('');
  });

  it('production-club-members.spec.ts and production-spec-guards.json enforce transient search across leave and second device', () => {
    const repoRoot = join(__dirname, '..');
    const prodSpec = readFileSync(
      join(repoRoot, 'tests/e2e/production-club-members.spec.ts'),
      'utf8'
    );
    expect(prodSpec).not.toContain("search: 'Preference Proof'");
    expect(prodSpec).not.toContain("toHaveValue('Preference Proof')");
    expect(prodSpec).not.toContain('expect(search).toHaveValue(alias)');
    expect(prodSpec).toContain("{ search: '', filter: 'online', sort: 'name' }");
    expect(prodSpec).toContain("expect(restoredSearch).toHaveValue('')");

    const guardsManifest = JSON.parse(
      readFileSync(join(repoRoot, 'tests/e2e/production-spec-guards.json'), 'utf8')
    ) as {
      specs: Record<string, { contracts: Array<{ sources: string[]; guards: string[] }> }>;
      unmapped: string[];
    };
    expect(guardsManifest.unmapped).not.toContain('tests/e2e/production-club-members.spec.ts');
    const entry = guardsManifest.specs['tests/e2e/production-club-members.spec.ts'];
    expect(entry).toBeDefined();
    expect(
      entry.contracts.some(
        (c) =>
          c.sources.includes('src/lib/rosterWorkspace.ts') &&
          c.sources.includes('src/pages/ClubMembersPage.tsx') &&
          c.guards.includes('tests/typed-search-resets-on-page-leave.law.test.tsx')
      )
    ).toBe(true);
  });
});
