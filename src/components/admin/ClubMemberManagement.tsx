import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import { formatWalletChips } from '../../utils/format';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB MEMBER MANAGEMENT — Admin Panel for Members
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { CLUB_ROLES, ROLE_LABEL, normaliseRole, type ClubRole } from '../../types/clubRoles';
import { roleColor } from '../club/RoleBadge';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { MembershipService } from '../../services/MembershipService';
import { useToast } from '../common/Toast';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { liveSeatTableIds } from '../../services/IntegrityActionService';
import { confirmDialog } from '../common/confirmDialog';
import './ClubMemberManagement.css';
import { reportError } from '../../utils/errorReporter';
import { reportSlowLoadIfNeeded } from '../../utils/slowLoadMonitor';
import { getAvatarWithFallback } from '../../utils/avatarGenerator';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { PLAYER_NAME_COLUMNS, playerDisplayName } from '../../utils/playerDisplayName';

interface ClubMemberManagementProps {
  clubId: string;
  isAdmin: boolean;
}

interface Member {
  id: string;
  /** The arena name: the alias first, never the raw username. */
  name: string;
  avatarUrl: string;
  role: ClubRole;
  balance: number;
  /**
   * Everything a club_members row carries that a hard DELETE would destroy:
   * chip_balance + held_chips + locked_chips + promo_balance, plus any credit
   * drawn. Removal is refused while this is above zero.
   */
  chipsAtRisk: number;
  totalRake: number;
  handsPlayed: number;
  joinedAt: Date;
  isBanned: boolean;
  /** Removed by club staff, who can bring them back. Anybody else who left is not listed. */
  removed: boolean;
}

/** The chips a membership row holds. Exported so the refusal is testable. */
export function chipsHeldByMembership(row: {
  chip_balance?: number | string | null;
  held_chips?: number | string | null;
  locked_chips?: number | string | null;
  promo_balance?: number | string | null;
  credit_used?: number | string | null;
}): number {
  const n = (v: unknown) => Number(v) || 0;
  return (
    n(row.chip_balance) +
    n(row.held_chips) +
    n(row.locked_chips) +
    n(row.promo_balance) +
    n(row.credit_used)
  );
}

// The canonical colour and label for all seven roles live in RoleBadge and
// clubRoles. The local map this replaces knew four names, one of which
// ('member') is not a role, so a co-owner, super agent or sub agent rendered
// with no colour at all.
//
// Only the roles that carry no rate are offered here. An agent tier needs a
// commission and a rakeback percentage chosen at the same moment (the server
// refuses one without them), and Member Management is the screen that asks.
const ASSIGNABLE_HERE: ClubRole[] = ['co_owner', 'admin', 'player'];

/** Rows past this index appear together rather than one every 60 ms. */
const STAGGER_CAP = 12;

export function ClubMemberManagement({ clubId, isAdmin }: ClubMemberManagementProps) {
  const toast = useToast();

  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  // A failed read is its own state. It used to fall through to an empty
  // list, which reads as "this club has no members".
  const [loadError, setLoadError] = useState(false);
  const isMounted = useIsMounted();
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = usePlayerPreference<string>(
    'clubMemberManagement.roleFilter',
    'all',
    clubId
  );
  const [sortBy, setSortBy] = usePlayerPreference<'name' | 'balance' | 'rake' | 'joined'>(
    'clubMemberManagement.sort',
    'name',
    clubId
  );
  // Keyed by member id, not list index: the rendered list is searched,
  // filtered and sorted, so an index into the unfiltered array named a
  // different row and a search left survivors stuck at opacity 0.
  const [visibleIds, setVisibleIds] = useState<Set<string>>(new Set());
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const loadAbortRef = useRef<AbortController | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Cleanup stagger timers and any in-flight member load on unmount
  useEffect(() => {
    return () => {
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
      loadAbortRef.current?.abort();
    };
  }, []);

  const loadMembers = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;

    setLoading(true);
    setLoadError(false);
    const loadStartedAtMs = Date.now();
    try {
      const resolvedId = await resolveClubUUID(clubId, signal);
      if (signal.aborted || !isMounted.current) return;
      const { data, error } = await supabase
        .from('club_members')
        .select(
          'user_id, role, chip_balance, held_chips, locked_chips, promo_balance, credit_used, hands_played, created_at, status, membership_lifecycle_status, departure_reason, total_rake:total_rake_paid, listed:ca_listed_profiles!user_id!inner()'
        )
        .eq('club_id', resolvedId)
        // Members, and the players staff removed. This used to ask for every row, so a removed
        // player stayed in the list as a member and everybody who ever left was counted.
        .or('membership_lifecycle_status.eq.active,departure_reason.eq.Removed By Club Staff')
        .order('created_at', { ascending: true })
        .limit(500)
        .abortSignal(signal);

      if (error) throw error;
      if (!data || signal.aborted || !isMounted.current) return;

      // Fetch the current profile fields in 100-ID chunks
      // to prevent PostgREST URL-length overflow on large clubs.
      const cmUserIds = data.map((m: any) => m.user_id);
      const cmProfileMap: Record<string, any> = {};
      const PROFILE_CHUNK_SIZE = 100;
      for (let i = 0; i < cmUserIds.length; i += PROFILE_CHUNK_SIZE) {
        if (signal.aborted || !isMounted.current) return;
        const chunk = cmUserIds.slice(i, i + PROFILE_CHUNK_SIZE);
        const { data: cmProfiles, error: profilesError } = await supabase
          .from('ca_listed_profiles')
          .select(`id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url`)
          .in('id', chunk)
          .abortSignal(signal);
        if (profilesError) throw profilesError;
        if (cmProfiles) {
          for (const p of cmProfiles) cmProfileMap[p.id] = p;
        }
      }
      if (signal.aborted || !isMounted.current) return;
      setMembers(
        data
          .filter((m) => cmProfileMap[m.user_id])
          .map((m: any) => {
            const profile = cmProfileMap[m.user_id];
            const name = playerDisplayName(profile);
            return {
              id: m.user_id,
              name,
              avatarUrl: getAvatarWithFallback(profile?.avatar_url, m.user_id, name, 40),
              role: m.role || 'player',
              balance: Number(m.chip_balance) || 0,
              chipsAtRisk: chipsHeldByMembership(m),
              totalRake: Number(m.total_rake) || 0,
              handsPlayed: Number(m.hands_played) || 0,
              joinedAt: new Date(m.created_at),
              isBanned: m.status === 'banned',
              removed: m.membership_lifecycle_status === 'departed',
            };
          })
      );
      reportSlowLoadIfNeeded('ClubMemberManagement.loadMembers', loadStartedAtMs, undefined, {
        clubId: resolvedId,
        memberCount: data.length,
      });
    } catch (err) {
      if (signal.aborted) return;
      reportError(err, 'ClubMemberManagement.loadMembers');
      if (isMounted.current) {
        setMembers([]);
        setLoadError(true);
        toast.error('The Member List Could Not Be Loaded');
      }
    }
    if (isMounted.current) setLoading(false);
  }, [clubId, isMounted, toast]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  // This wrote club_members.role directly, which trg_club_members_role_guard
  // refuses outright, so the select has been failing into the catch below and
  // toasting "Failed to update role" for every choice. Route through the one
  // write path, and show the reason the server gives rather than a generic one.
  const updateRole = async (memberId: string, newRole: ClubRole) => {
    try {
      await MembershipService.updateRole(clubId, memberId, newRole);
      if (isMounted.current) toast.success(`Role Updated To ${ROLE_LABEL[newRole]}`);
      loadMembers();
    } catch (err) {
      reportError(err, 'ClubMemberManagement.updateRole');
      if (isMounted.current) toast.error(safeErrorMessage(err, 'Failed To Update Role'));
    }
  };

  // club_members.status is server owned (trg_club_members_status_guard refuses
  // a browser write), so Ban and Unban go through the one status door,
  // fn_club_set_member_status via MembershipService.updateStatus. It resolves
  // only when the server confirms the member now has the status asked for, and
  // otherwise throws the server's refusal, which is what the toast shows.
  const toggleBan = async (memberId: string, currentlyBanned: boolean) => {
    if (busyId) return;
    setBusyId(memberId);
    try {
      await MembershipService.updateStatus(clubId, memberId, currentlyBanned ? 'active' : 'banned');

      if (isMounted.current) toast.success(currentlyBanned ? 'Member Unbanned' : 'Member Banned');
      loadMembers();
    } catch (err) {
      reportError(err, 'ClubMemberManagement.toggleBan');
      if (isMounted.current) toast.error(safeErrorMessage(err, 'Failed To Update Ban Status'));
    } finally {
      if (isMounted.current) setBusyId(null);
    }
  };

  /**
   * The quick checks below explain obvious blockers before confirmation. The
   * authoritative decision is still made by fn_remove_settled_club_member in
   * the same transaction as the departure; balances or seats can change between
   * this screen's read and the click, and the browser is never allowed to
   * DELETE a wallet-bearing membership directly.
   */
  const kickMember = async (member: Member) => {
    if (busyId) return;
    if (member.chipsAtRisk > 0) {
      toast.error(
        `${member.name} Holds Or Owes ${member.chipsAtRisk.toLocaleString()} Chips In This Club. Settle Them Before Marking The Membership Departed.`
      );
      return;
    }
    setBusyId(member.id);
    try {
      const resolvedId = await resolveClubUUID(clubId);
      const seats = await liveSeatTableIds(resolvedId, member.id);
      if (seats.length > 0) {
        toast.error(
          `${member.name} Is Seated At ${seats.length} ${seats.length === 1 ? 'Table' : 'Tables'}. Remove Them From Play First.`
        );
        return;
      }
      const confirmed = await confirmDialog({
        title: 'Mark Member Departed',
        message: `Mark ${member.name} As Departed From The Club? Access Ends, While Their Membership And Role History Stay Retained.`,
        confirmText: 'Mark Departed',
        variant: 'danger',
      });
      if (!confirmed) return;

      await MembershipService.removeMember(resolvedId, member.id);

      if (isMounted.current)
        toast.success(`${member.name} Was Removed. Bring Back Is At The Top Of This List.`);
      loadMembers();
    } catch (err) {
      reportError(err, 'ClubMemberManagement.kickMember');
      if (isMounted.current) toast.error(safeErrorMessage(err, 'Failed To Mark Member Departed'));
    } finally {
      if (isMounted.current) setBusyId(null);
    }
  };

  /** One tap, no question: it gives back what removing took, and can be removed again. */
  const bringBack = async (member: Member) => {
    if (busyId) return;
    setBusyId(member.id);
    try {
      await MembershipService.bringBackMember(clubId, member.id);
      if (isMounted.current) toast.success(`${member.name} Is Back In The Club`);
      loadMembers();
    } catch (err) {
      reportError(err, 'ClubMemberManagement.bringBack');
      if (isMounted.current)
        toast.error(safeErrorMessage(err, 'This Player Could Not Be Brought Back'));
    } finally {
      if (isMounted.current) setBusyId(null);
    }
  };

  const current = members.filter((m) => !m.removed);
  const removed = members.filter((m) => m.removed);

  let filteredMembers = current.filter((m) =>
    m.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (roleFilter !== 'all') {
    filteredMembers = filteredMembers.filter((m) => m.role === roleFilter);
  }

  filteredMembers.sort((a, b) => {
    switch (sortBy) {
      case 'balance':
        return b.balance - a.balance;
      case 'rake':
        return b.totalRake - a.totalRake;
      case 'joined':
        return b.joinedAt.getTime() - a.joinedAt.getTime();
      default:
        return a.name.localeCompare(b.name);
    }
  });

  // Stagger only the rows actually rendered, by id, whenever the rendered
  // set changes. Rows already shown stay shown. The delay is capped: with
  // 417 members, an uncapped i * 60 left the last row invisible for 25
  // seconds.
  const renderedSignature = filteredMembers.map((m) => m.id).join('|');
  useEffect(() => {
    staggerTimersRef.current.forEach((t) => clearTimeout(t));
    const ids = renderedSignature ? renderedSignature.split('|') : [];
    staggerTimersRef.current = ids
      .filter((id) => !visibleIds.has(id))
      .map((id, i) =>
        setTimeout(
          () => {
            if (isMounted.current) setVisibleIds((prev) => new Set(prev).add(id));
          },
          Math.min(i, STAGGER_CAP) * 60
        )
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderedSignature]);

  if (loading) {
    return <div className="member-management loading">Loading...</div>;
  }

  if (loadError) {
    return (
      <div className="member-management">
        <p className="member-management__error">The Member List Could Not Be Loaded.</p>
        <button type="button" className="member-management__retry" onClick={() => loadMembers()}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="member-management">
      <div className="member-management__header">
        <h3>Members ({current.length.toLocaleString()})</h3>
        <input
          type="text"
          placeholder="Search..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
        />
      </div>

      {removed.length > 0 && (
        <section className="member-management__removed" aria-label="Removed Players">
          <h4>Removed Players ({removed.length.toLocaleString()})</h4>
          {removed.map((member) => (
            <div key={member.id} className="member-row">
              <span className="avatar" aria-hidden="true">
                <img src={member.avatarUrl} alt="" loading="lazy" />
              </span>
              <div className="info">
                <span className="name">{member.name}</span>
                <span className="stats">
                  Comes Back As {ROLE_LABEL[normaliseRole(member.role)]}, With Their History
                </span>
              </div>
              {isAdmin && (
                <div className="arena-switch">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    aria-label={`Bring Back ${member.name}`}
                    onClick={() => bringBack(member)}
                  >
                    Bring Back
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      <div className="member-management__filters">
        <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
          <option value="all">All Roles</option>
          {CLUB_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value as any)}>
          <option value="name">Sort By Name</option>
          <option value="balance">Sort By Balance</option>
          <option value="rake">Sort By Rake</option>
          <option value="joined">Sort By Joined</option>
        </select>
      </div>

      <div className="member-management__list">
        {filteredMembers.length === 0 && (
          <p className="member-management__empty">
            {searchTerm || roleFilter !== 'all' ? 'No Members Match' : 'No Members Yet'}
          </p>
        )}
        {filteredMembers.map((member) => (
          <div
            key={member.id}
            className={`member-row ${member.isBanned ? 'banned' : ''}`}
            style={{
              opacity: visibleIds.has(member.id) ? 1 : 0,
              transform: visibleIds.has(member.id) ? 'translateY(0)' : 'translateY(8px)',
              transition: 'all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
            }}
          >
            {/* The avatar is a picture, not the text of its URL. */}
            <span className="avatar" aria-hidden="true">
              <img src={member.avatarUrl} alt="" loading="lazy" />
            </span>
            <div className="info">
              <span className="name">
                {member.name}
                <span className="role" style={{ color: roleColor(member.role) }}>
                  {ROLE_LABEL[normaliseRole(member.role)]}
                </span>
              </span>
              <span className="stats">
                Balance: {formatWalletChips(member.balance)} • Rake:{' '}
                {member.totalRake.toLocaleString()}
                {member.chipsAtRisk > member.balance && (
                  <> • Held {(member.chipsAtRisk - member.balance).toLocaleString()}</>
                )}
              </span>
            </div>
            {isAdmin && member.role !== 'owner' && (
              <div className="actions arena-switch">
                <select
                  value={
                    ASSIGNABLE_HERE.includes(normaliseRole(member.role))
                      ? normaliseRole(member.role)
                      : ''
                  }
                  onChange={(e) => updateRole(member.id, e.target.value as ClubRole)}
                >
                  {/* An agent tier is not offered: it needs a rate chosen with it. */}
                  {!ASSIGNABLE_HERE.includes(normaliseRole(member.role)) && (
                    <option value="" disabled>
                      {ROLE_LABEL[normaliseRole(member.role)]}
                    </option>
                  )}
                  {ASSIGNABLE_HERE.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={member.isBanned ? 'unban' : 'ban'}
                  disabled={busyId !== null}
                  onClick={() => toggleBan(member.id, member.isBanned)}
                >
                  {member.isBanned ? 'Unban' : 'Ban'}
                </button>
                <button
                  type="button"
                  className="kick"
                  disabled={busyId !== null}
                  aria-label={`Remove ${member.name} From The Club`}
                  title={
                    member.chipsAtRisk > 0
                      ? 'Holds Or Owes Chips In This Club. Settle Before Removing.'
                      : 'Remove From Club'
                  }
                  onClick={() => kickMember(member)}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default ClubMemberManagement;
