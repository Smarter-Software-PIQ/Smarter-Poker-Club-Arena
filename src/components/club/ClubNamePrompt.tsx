import { useRef, useState } from 'react';
import '../lobby/ArenaWorkspace.css';
import './ClubOwnerStart.css';
import { masterBus } from '../../core/MasterBus';
import { useIsMounted } from '../../hooks/useIsMounted';
import haptic from '../../services/HapticService';
import { ClubsService } from '../../services/ClubsService';
import { CLUB_NAME_MAX, clubNameProblem } from '../../utils/clubName';
import { reportError } from '../../utils/errorReporter';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { sanitizeInput } from '../../utils/sanitizeInput';
import { useToast } from '../common/Toast';

interface Props {
  clubId: string;
  onNamed: (name: string) => void;
}

/**
 * Shown to the owner of a club that still carries a name Create A Club made up
 * before January 1, 2027. Nothing renames it for the owner. The page stops
 * rendering this as soon as the club has a name of its own.
 */
export default function ClubNamePrompt({ clubId, onNamed }: Props) {
  const toast = useToast();
  const isMounted = useIsMounted();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const cleaned = sanitizeInput(name);
  const problem = clubNameProblem(cleaned);

  const save = async () => {
    if (problem || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (!(await ClubsService.checkNameAvailability(cleaned)))
        throw new Error('That Club Name Is Already Taken');
      const club = await ClubsService.update(clubId, { name: cleaned });
      haptic.success();
      toast.success('Club Name Saved');
      masterBus.emit('CLUB_UPDATED', { clubId });
      masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId });
      if (isMounted.current) onNamed(club.name);
    } catch (error) {
      reportError(error, 'ClubNamePrompt.save');
      if (isMounted.current) toast.error(safeErrorMessage(error, 'Club Name Could Not Be Saved'));
    } finally {
      savingRef.current = false;
      if (isMounted.current) setSaving(false);
    }
  };

  return (
    <section className="arena-workspace club-owner-start" aria-labelledby="club-name-prompt-title">
      <form
        className="arena-case"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 className="arena-section-title" id="club-name-prompt-title">
          Name Your Club
        </h2>
        <p className="club-owner-start__note">
          Your Club Still Has A Placeholder Name. Players See It When They Search.
        </p>
        <div className="club-owner-start__name">
          <input
            type="text"
            aria-label="Club Name"
            placeholder="Your Club Name"
            value={name}
            maxLength={CLUB_NAME_MAX}
            autoComplete="off"
            disabled={saving}
            onChange={(event) => setName(event.target.value)}
          />
          <button
            type="submit"
            className="club-owner-start__key club-owner-start__key--lit"
            disabled={Boolean(problem) || saving}
          >
            {saving ? 'Saving' : 'Save Name'}
          </button>
        </div>
        {name.trim() && problem && (
          <p className="club-owner-start__note" role="status">
            {problem}
          </p>
        )}
      </form>
    </section>
  );
}
