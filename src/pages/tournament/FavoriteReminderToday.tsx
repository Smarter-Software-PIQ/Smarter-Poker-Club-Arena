/**
 * The "Not Today" control on a starred tournament's page (owner, 2026-12-31).
 * The decision is favoriteReminderToday.ts; this file reads and draws.
 *
 * The star comes from the lobby's own favorites door (lobbyFavorites.ts), the
 * same read and the same queued taps the lobby star uses, so the page and the
 * lobby cannot disagree about whether this event is starred. The skipped
 * editions come from fn_my_favorite_reminder_options, asked only for a starred
 * event. Nothing is drawn until both are known.
 *
 * #SmarterDesign: a chrome ledger row with one chrome-stat key, the workspace's
 * own art and inks (ArenaWorkspace.css), beside the page's other notices.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../components/common/Toast';
import {
  LOBBY_FAVORITES_CHANGED,
  fetchLobbyFavorites,
  pendingFavoriteStates,
} from '../../components/lobby/lobbyFavorites';
import { STAR_REMINDER_BELL } from '../../components/lobby/starReminderArt';
import { mediaUrl } from '../../utils/mediaBase';
import {
  REMINDER_OPTIONS_RPC,
  REMINDER_SKIP_RPC,
  readReminderOptions,
  readSkipAnswer,
  reminderTodayView,
  reminderTodayWords,
  skipOutcomeEffect,
  type ReminderOptionsRead,
  type ReminderTodayView,
  type RpcReply,
} from './favoriteReminderToday';
import './FavoriteReminderToday.css';

interface Props {
  tournamentId: string;
  userId: string | null | undefined;
  scheduledMtt: boolean;
  started: boolean;
}

async function rpc(name: string, args?: Record<string, unknown>): Promise<RpcReply> {
  try {
    const { data, error } = await (args ? supabase.rpc(name, args) : supabase.rpc(name));
    return { data, error };
  } catch {
    return { data: null, error: { code: 'client', message: 'request failed' } };
  }
}

export default function FavoriteReminderToday({
  tournamentId,
  userId,
  scheduledMtt,
  started,
}: Props) {
  const toast = useToast();
  const [starred, setStarred] = useState<boolean | null>(null);
  const [options, setOptions] = useState<ReminderOptionsRead | null>(null);
  /* What the server last confirmed for a tap on this page; outranks the read. */
  const [confirmed, setConfirmed] = useState<ReminderTodayView | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const eligible = Boolean(userId) && scheduledMtt && !started;

  useEffect(() => {
    setStarred(null);
    setOptions(null);
    setConfirmed(null);
    if (!eligible || !userId) return;
    let alive = true;
    const load = async () => {
      const favorites = await fetchLobbyFavorites();
      if (!alive) return;
      if (!favorites.ok) {
        setStarred(null);
        return;
      }
      /* A star tapped on this device and not accepted yet counts as the
         player's choice, exactly as the lobby draws it. */
      const pending = pendingFavoriteStates(userId)[tournamentId];
      const isStarred = pending ?? favorites.ids.includes(tournamentId);
      setStarred(isStarred);
      if (!isStarred) return;
      const read = readReminderOptions(await rpc(REMINDER_OPTIONS_RPC));
      if (alive) setOptions(read);
    };
    void load();
    const onChanged = () => void load();
    window.addEventListener(LOBBY_FAVORITES_CHANGED, onChanged);
    return () => {
      alive = false;
      window.removeEventListener(LOBBY_FAVORITES_CHANGED, onChanged);
    };
  }, [eligible, userId, tournamentId]);

  const read = reminderTodayView({
    tournamentId,
    signedIn: Boolean(userId),
    scheduledMtt,
    started,
    starred,
    options,
  });
  const view: ReminderTodayView = read === 'hidden' ? 'hidden' : (confirmed ?? read);

  const change = useCallback(async () => {
    if (busyRef.current || (view !== 'on' && view !== 'skipped')) return;
    const wantSkip = view === 'on';
    busyRef.current = true;
    setBusy(true);
    try {
      const outcome = readSkipAnswer(
        await rpc(REMINDER_SKIP_RPC, { p_tournament_id: tournamentId, p_skip: wantSkip }),
        wantSkip
      );
      const effect = skipOutcomeEffect(outcome, view);
      setConfirmed(effect.view);
      toast.showToast(effect.message, effect.tone);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [view, tournamentId, toast]);

  if (view === 'hidden') return null;
  const words = reminderTodayWords(view);
  return (
    <div
      className="arena-ledger-row tournament-reminder-today"
      role="group"
      aria-label="Favorite Reminder"
      data-testid="favorite-reminder-today"
      data-state={view}
    >
      <img
        className="tournament-reminder-today__bell"
        src={mediaUrl(STAR_REMINDER_BELL)}
        width={22}
        height={23}
        alt=""
      />
      <p className="tournament-reminder-today__line" role="status">
        {words.line}
      </p>
      {words.key && (
        <div className="arena-switch tournament-reminder-today__keys">
          <button
            type="button"
            data-testid="favorite-reminder-today-key"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void change()}
          >
            {words.key}
          </button>
        </div>
      )}
    </div>
  );
}
