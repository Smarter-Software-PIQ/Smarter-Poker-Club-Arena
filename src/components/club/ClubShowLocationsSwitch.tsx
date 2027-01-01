import { useEffect, useRef, useState } from 'react';
import { useToast } from '../common/Toast';
import { recheckClubLiveSeats } from '../../lib/clubLiveSeats';
import {
  SHOW_LOCATIONS_LABEL,
  readClubShowLocations,
  saveClubShowLocations,
} from '../../lib/clubShowLocations';

/**
 * Club Settings, owner only: whether Player Management and the Agent Desk
 * show where this club's members are. It saves on the tap through its own
 * door, like the Club Card Activity switch, and a save the database refuses
 * puts the switch back and says so.
 */
export default function ClubShowLocationsSwitch({ clubId }: { clubId: string }) {
  const toast = useToast();
  const [shown, setShown] = useState<boolean | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let live = true;
    setShown(null);
    setUnreadable(false);
    void readClubShowLocations(clubId).then((answer) => {
      if (!live) return;
      setShown(answer);
      setUnreadable(answer === null);
    });
    return () => {
      live = false;
    };
  }, [clubId]);

  const toggle = async () => {
    if (savingRef.current || shown === null) return;
    const previous = shown;
    const next = !previous;
    savingRef.current = true;
    setSaving(true);
    setShown(next);
    const answer = await saveClubShowLocations(clubId, next);
    savingRef.current = false;
    setSaving(false);
    if (answer.ok) {
      setShown(answer.showLocations);
      recheckClubLiveSeats(clubId);
      toast.success(
        answer.showLocations ? 'Member Locations Are Now Shown' : 'Member Locations Are Now Hidden'
      );
    } else {
      setShown(previous);
      toast.error(answer.message);
    }
  };

  return (
    <section className="settings-section arena-case arena-ops-case">
      <h3 id="settings-member-locations" className="arena-section-title">
        Member Locations
      </h3>
      <div className="toggle-row">
        <div className="toggle-info">
          <span className="toggle-label">{SHOW_LOCATIONS_LABEL}</span>
          <span className="toggle-desc">
            {unreadable
              ? 'The Current Setting Could Not Be Read. Reload To Try Again.'
              : shown === null
                ? 'Checking Current Setting'
                : shown
                  ? 'Player Management And The Agent Desk Show Which Page Each Online Member Is On'
                  : 'No Member Location Is Shown To Anyone In This Club'}
          </span>
        </div>
        <div className="arena-switch settings-toggle">
          <button
            type="button"
            role="switch"
            aria-checked={shown === true}
            aria-label={SHOW_LOCATIONS_LABEL}
            className={shown === true ? 'toggle-btn active' : 'toggle-btn'}
            onClick={() => void toggle()}
            disabled={shown === null || saving}
          >
            {shown === null ? '...' : shown ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
    </section>
  );
}
