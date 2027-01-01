import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Modal from '../common/Modal';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  type MemberLocationTrailRow,
  readMemberLocationTrail,
} from '../../lib/memberLocationTrail';
import {
  TRAIL_EMPTY,
  TRAIL_FAILED,
  TRAIL_HIDDEN,
  arrivedLabel,
  stayLabel,
  trailLine,
} from '../../lib/memberTrailView';
import { reportError } from '../../utils/errorReporter';
import './MemberTrailDialog.css';

/**
 * ACTIVITY TRAIL (2027-01-01): where one member has been in the last 24
 * hours, opened from the Trail key on a Player Management card. A dialog, so
 * it wears the console (#ClubArenaConsole) on the shared Modal, the same way
 * the repo's other read-only notices do; it draws no chrome of its own.
 *
 * Read only. One request when it opens (src/lib/memberLocationTrail.ts), and
 * the database decides who may read whose trail. Every member reads the same
 * here: nothing in the answer or on this screen says what kind of account it is.
 */

type Phase =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'hidden' }
  | { kind: 'ready'; rows: MemberLocationTrailRow[] };

export default function MemberTrailDialog({
  clubId,
  userId,
  name,
  online,
  onClose,
}: {
  clubId: string;
  userId: string;
  name: string;
  /** The member is online now: their newest row reads Here Now. */
  online: boolean;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const titleId = useId();
  const asked = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    setPhase({ kind: 'loading' });
    readMemberLocationTrail(clubId, userId)
      .then((trail) => {
        if (mine !== asked.current) return;
        setPhase(trail.showLocations ? { kind: 'ready', rows: trail.rows } : { kind: 'hidden' });
      })
      .catch((error) => {
        if (mine !== asked.current) return;
        reportError(error, 'MemberTrailDialog.read');
        setPhase({ kind: 'failed' });
      });
  }, [clubId, userId]);
  useEffect(() => {
    load();
    return () => {
      asked.current += 1;
    };
  }, [load]);

  const now = Date.now();
  const rows = phase.kind === 'ready' ? phase.rows : [];
  return (
    <Modal
      isOpen
      onClose={onClose}
      size="small"
      showCloseButton={false}
      popupChassis="none"
      ariaLabel={`Activity Trail, ${name}`}
      className="member-trail-dialog"
    >
      <SpadeConsole
        eyebrow={name}
        title="Activity Trail"
        titleId={titleId}
        subtitle="Last 24 Hours"
        onClose={onClose}
        plates={{
          ...(phase.kind === 'failed' ? { secondary: { label: 'Try Again', onClick: load } } : {}),
          primary: { label: 'Close', onClick: onClose },
        }}
      >
        {phase.kind === 'loading' && (
          <p className="member-trail__state sc-copy sc-copy--center" role="status">
            Loading Trail
          </p>
        )}
        {phase.kind === 'failed' && (
          <p className="member-trail__state sc-copy sc-copy--center sc-ink--red" role="alert">
            {TRAIL_FAILED}
          </p>
        )}
        {phase.kind === 'hidden' && (
          <p className="member-trail__state sc-copy sc-copy--center" role="status">
            {TRAIL_HIDDEN}
          </p>
        )}
        {phase.kind === 'ready' && rows.length === 0 && (
          <p className="member-trail__state sc-copy sc-copy--center" role="status">
            {TRAIL_EMPTY}
          </p>
        )}
        {rows.length > 0 && (
          <ol className="member-trail__rows" aria-label={`Pages ${name} Visited, Newest First`}>
            {rows.map((row, index) => (
              <li key={`${row.at}-${index}`} className="member-trail__row">
                <time
                  className="member-trail__at sc-label sc-ink--blue"
                  dateTime={new Date(row.at).toISOString()}
                >
                  {arrivedLabel(row.at, now)}
                </time>
                <span className="member-trail__where sc-copy">{trailLine(row)}</span>
                <span className="member-trail__stay sc-label sc-ink--muted">
                  {row.seconds !== null
                    ? stayLabel(row.seconds)
                    : index === 0 && online
                      ? 'Here Now'
                      : 'Last Page'}
                </span>
              </li>
            ))}
          </ol>
        )}
      </SpadeConsole>
    </Modal>
  );
}
