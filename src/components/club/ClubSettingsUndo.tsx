import type { SettingsSave } from '../../hooks/useClubSettingsUndo';
import { formatDateTime } from '../../utils/format';
import './ClubSettingsUndo.css';

/** How many saves are offered. An older one is in Activity, at the foot of the page. */
const SHOWN = 3;

interface Props {
  saves: SettingsSave[];
  busy: boolean;
  onPutBack: (save: SettingsSave) => void;
}

/** The last saves of this club's settings, each one tap from being as it was. */
export default function ClubSettingsUndo({ saves, busy, onPutBack }: Props) {
  if (saves.length === 0) return null;
  return (
    <section className="settings-section arena-case arena-ops-case" aria-label="Last Changes">
      <h3 id="settings-undo" className="arena-section-title">
        Last Changes
      </h3>
      {saves.slice(0, SHOWN).map((save) => {
        const names = save.changes.map((c) => c.label).join(', ');
        return (
          <div key={save.id} className="settings-undo">
            <div className="settings-undo__what">
              {save.changes.map((c) => (
                <p key={c.field}>
                  <strong>{c.label}</strong> Was {c.was}, Now {c.now}
                </p>
              ))}
              <small>{formatDateTime(save.at)}</small>
            </div>
            <div className="arena-switch">
              <button
                type="button"
                disabled={busy}
                aria-label={`Put Back ${names}`}
                onClick={() => onPutBack(save)}
              >
                Put Back
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
