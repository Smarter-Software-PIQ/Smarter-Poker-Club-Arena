import type { TableInfo } from '../types.js';

type Database = typeof import('../services/supabase/client.js').supabase;

// The runner opens one private cash table, plays the target and observes
// the next deal. A user-chosen table/club label alone cannot limit play.
export function riverCertificationCandidate(table: TableInfo): boolean {
  return (
    table.name === 'Cert RH' &&
    table.arena?.kind === 'chip_club' &&
    table.arena.id === table.club_id &&
    table.union_id == null &&
    table.tournament_id == null &&
    table.game_type !== 'tournament'
  );
}

/**
 * Startup only. The owner grant is immutable service-only evidence: the RPC
 * checks the reserved Auth namespace before recording it. A rebuilt fixture
 * with any prior play (including a prepared cash manifest) is cleanup-only.
 * Never replenish its budget from a new process or a global hand number.
 */
export async function readRiverCertificationLimit(
  db: Database,
  table: TableInfo,
  priorPlay: boolean
): Promise<0 | 2 | null> {
  if (!riverCertificationCandidate(table)) return null;
  const { data: club, error } = await db
    .from('clubs')
    .select('id,name,owner_id,description,is_public,asset,is_platform,union_id,is_union')
    .eq('id', table.club_id)
    .maybeSingle();
  if (error) throw error;
  if (!club || club.id !== table.club_id) throw new Error('Missing certification club identity');
  if (
    !/^Cert RH [0-9]{8}$/.test(club.name) ||
    club.description !== 'River Peel certification club (reserved certification accounts only)' ||
    club.asset !== 'chips' ||
    club.is_public !== false ||
    club.is_platform !== false ||
    club.union_id !== null ||
    club.is_union ||
    !club.owner_id
  )
    return null;

  const { data: grant, error: grantError } = await db
    .from('ca_certification_vip_grants')
    .select('user_id,operator,ended_at,expires_at')
    .eq('op_id', 'rh-cert-vip-' + club.owner_id)
    .maybeSingle();
  if (grantError) throw grantError;
  if (
    !grant ||
    grant.user_id !== club.owner_id ||
    grant.operator !== 'Club Arena river certification'
  )
    return null;
  if (priorPlay || grant.ended_at !== null || !(Date.parse(grant.expires_at) > Date.now()))
    return 0;

  const { data, error: manifestError } = await db
    .from('cash_hand_participant_manifests')
    .select('hand_number')
    .eq('table_id', table.id)
    .limit(1);
  if (manifestError) throw manifestError;
  if (!Array.isArray(data)) throw new Error('Missing certification hand provenance');
  return data.length === 0 ? 2 : 0;
}
