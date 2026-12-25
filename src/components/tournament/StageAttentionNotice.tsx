/**
 * TABLE MANAGEMENT: NEEDS ATTENTION (20261217215729).
 *
 * Mounted beside a running tournament row on the club's table-management
 * board. A multi-day day whose bag was refused by a proof only a fix can
 * clear is held as `blocked` in the database; this asks
 * fn_operator_stage_attention (club operators only, live session) once when
 * the row is running and prints which day is held and why. It renders nothing
 * for an event that needs nothing, for a non-operator, and for a read it could
 * not complete: an unreadable answer is never shown as "all clear" or as an
 * alarm.
 */
import { useEffect, useState } from 'react';
import {
  readStageAttention,
  stageBlockMessage,
  type StageAttention,
} from '../../services/TournamentStageService';
import './StageAttentionNotice.css';

export default function StageAttentionNotice({
  tournamentId,
  status,
}: {
  tournamentId: string;
  status: string | null | undefined;
}) {
  const running = String(status ?? '').toUpperCase() === 'RUNNING';
  const [attention, setAttention] = useState<StageAttention | null>(null);

  useEffect(() => {
    if (!running) {
      setAttention(null);
      return;
    }
    let live = true;
    void readStageAttention(tournamentId).then((read) => {
      if (!live) return;
      setAttention(read.status === 'ok' && read.attention.needsAttention ? read.attention : null);
    });
    return () => {
      live = false;
    };
  }, [tournamentId, running]);

  if (!running || !attention || attention.dayNo === null) return null;
  return (
    <div className="md-attention" role="status">
      <strong className="md-attention__title">Needs Attention</strong>
      <span className="md-attention__body">
        Day {attention.dayNo.toLocaleString()} Is Held: {stageBlockMessage(attention.reason)}
      </span>
    </div>
  );
}
