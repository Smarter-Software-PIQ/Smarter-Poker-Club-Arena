/**
 * Self-contained Bad Beat Jackpot info modal for any club surface.
 *
 * Subscribes to the shared club BBJ pool and mini feeds only while open, so
 * pages like Promotions, Cashier and Club Financials can open the live
 * Bad Beat Jackpot modal (current pool, recent winners, qualifying hands and
 * rake schedule) without navigating away or maintaining idle background polls.
 */

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { watchBbjPool } from '../../lib/bbjPoolFeed';
import { watchBbjMini, type BbjMiniSnapshot } from '../../lib/bbjMiniFeed';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { reportError } from '../../utils/errorReporter';
import BBJInfoModal from './BBJInfoModal';

export interface ClubBBJModalProps {
  isOpen: boolean;
  onClose: () => void;
  clubId?: string | null;
  currentUserId?: string | null;
}

export default function ClubBBJModal({
  isOpen,
  onClose,
  clubId,
  currentUserId,
}: ClubBBJModalProps) {
  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);
  const [unionId, setUnionId] = useState<string | null>(null);
  const [poolId, setPoolId] = useState<string | null>(null);
  // Null until the pool has been read. A zero here printed "0" as the jackpot.
  const [poolAmount, setPoolAmount] = useState<number | null>(null);
  const [poolUnread, setPoolUnread] = useState(false);
  const [mini, setMini] = useState<BbjMiniSnapshot | null>(null);

  useEffect(() => {
    if (!isOpen || !clubId) return;
    let alive = true;
    let stopPool: (() => void) | null = null;
    let stopMini: (() => void) | null = null;

    setResolvedClubId(null);
    setUnionId(null);
    setPoolId(null);
    setPoolAmount(null);
    setPoolUnread(false);
    setMini(null);

    void (async () => {
      try {
        const uuid = await resolveClubUUID(clubId);
        if (!alive) return;
        if (!uuid) {
          setPoolUnread(true);
          return;
        }
        setResolvedClubId(uuid);

        stopPool = watchBbjPool(
          uuid,
          (snap) => {
            if (!alive) return;
            setPoolId(snap.poolId);
            setPoolAmount(snap.mainBalance);
          },
          () => {
            if (alive) setPoolUnread(true);
          }
        );
        stopMini = watchBbjMini(uuid, (snap) => {
          if (!alive) return;
          setMini(snap);
        });

        const { data, error } = await supabase
          .from('clubs')
          .select('union_id')
          .eq('id', uuid)
          .maybeSingle();
        if (error) {
          reportError(error, 'ClubBBJModal.union_lookup');
        } else if (alive) {
          setUnionId(data?.union_id ?? null);
        }
      } catch (err) {
        reportError(err, 'ClubBBJModal.init');
        if (alive) setPoolUnread(true);
      }
    })();

    return () => {
      alive = false;
      stopPool?.();
      stopMini?.();
    };
  }, [isOpen, clubId]);

  if (!isOpen) return null;

  return (
    <BBJInfoModal
      isOpen={isOpen}
      onClose={onClose}
      clubId={resolvedClubId ?? undefined}
      unionId={unionId}
      poolId={poolId}
      poolAmount={poolAmount}
      poolUnread={poolUnread}
      mini={mini}
      currentUserId={currentUserId}
    />
  );
}
