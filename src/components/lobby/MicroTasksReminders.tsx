import { useEffect, useState } from 'react';
import {
  readMicroTasksRemindersStopped,
  setMicroTasksComebackOptOut,
} from '../../lib/microTasksPlayer';

/** World Hub reminds a player about a task they started. This stops those, or starts them again. */
export default function MicroTasksReminders() {
  const [stopped, setStopped] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    void readMicroTasksRemindersStopped().then((answer) => current && setStopped(answer));
    return () => {
      current = false;
    };
  }, []);
  if (stopped === null) return null;
  return (
    <>
      <div className="arena-switch">
        <button
          type="button"
          aria-pressed={stopped}
          onClick={() => {
            void setMicroTasksComebackOptOut(!stopped).then((answer) => {
              setError(answer.error);
              if (answer.ok) setStopped(!stopped);
            });
          }}
        >
          {stopped ? 'Task Reminders Are Stopped' : 'Stop Task Reminders'}
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </>
  );
}
