import '../lobby/ArenaWorkspace.css';
import './ClubOwnerStart.css';
import haptic from '../../services/HapticService';

/** One line under the first steps: this club may have Horses. It is never one of the steps and nothing waits for it. */
export default function ClubHorsesNews({
  onOpen,
  onNotNow,
}: {
  onOpen: () => void;
  onNotNow: () => void;
}) {
  return (
    <section className="arena-workspace club-owner-start" aria-label="Horses">
      <div className="arena-case club-owner-start__news">
        <button
          type="button"
          className="club-owner-start__key"
          onClick={() => {
            haptic.selection();
            onOpen();
          }}
        >
          Nobody To Play With? Add Horses
        </button>
        <button type="button" className="club-owner-start__key" onClick={onNotNow}>
          Not Now
        </button>
      </div>
    </section>
  );
}
