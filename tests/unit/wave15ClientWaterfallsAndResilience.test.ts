import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 15A: client hot-path waterfalls, query bounds, and abort hygiene', () => {
  it('ClubMemberManagement.tsx bounds club_members, chunks profile fetches, and aborts in-flight loads', () => {
    const src = readSrc('src/components/admin/ClubMemberManagement.tsx');
    expect(src).toContain('loadAbortRef = useRef<AbortController | null>(null)');
    expect(src).toContain('.limit(500)');
    expect(src).toContain('PROFILE_CHUNK_SIZE = 100');
    expect(src).toContain('.abortSignal(signal)');
  });

  it('ClubHomePage.tsx bounds union_clubs and reuses liveMemberCountPromise instead of duplicating the RPC', () => {
    const src = readSrc('src/pages/ClubHomePage.tsx');
    const unionBlockStart = src.indexOf(
      "supabase.from('union_clubs').select('club_id').eq('union_id', unionId).limit(200)"
    );
    expect(unionBlockStart).toBeGreaterThan(-1);
    const unionBlockEnd = src.indexOf(']);', unionBlockStart);
    expect(unionBlockEnd).toBeGreaterThan(unionBlockStart);
    const unionSlice = src.slice(unionBlockStart, unionBlockEnd);
    expect(unionSlice).toContain('liveMemberCountPromise');
    expect(unionSlice).not.toContain("supabase.rpc('fn_get_club_realtime_member_count'");
  });

  it('TournamentDetails.tsx fetches standings and tables in Promise.all with a bounded limit', () => {
    const src = readSrc('src/pages/tournament/TournamentDetails.tsx');
    expect(src).toContain('const [standingsRes, tablesRes] = await Promise.all([');
    const start = src.indexOf('const [standingsRes, tablesRes] = await Promise.all([');
    const end = src.indexOf('const { data: playersData, error } = standingsRes;', start);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);
    expect(block).toContain('readTournamentStandings(');
    expect(block).toContain(".from('tables')");
    expect(block).toContain('.limit(200)');
  });

  it('TournamentLobbyPage.tsx bounds activeQuery, pinnedQuery, and registrationsPromise', () => {
    const src = readSrc('src/pages/tournament/TournamentLobbyPage.tsx');
    const activeStart = src.indexOf('let activeQuery = supabase');
    const pinnedStart = src.indexOf('let pinnedQuery = supabase', activeStart);
    const completedStart = src.indexOf('let completedQuery = supabase', pinnedStart);
    expect(src.slice(activeStart, pinnedStart)).toContain('.limit(200)');
    expect(src.slice(pinnedStart, completedStart)).toContain('.limit(50)');

    const regStart = src.indexOf('const registrationsPromise = user?.id');
    const regEnd = src.indexOf('registrationsPromise?.catch(', regStart);
    expect(src.slice(regStart, regEnd)).toContain('.limit(500)');
  });
});
