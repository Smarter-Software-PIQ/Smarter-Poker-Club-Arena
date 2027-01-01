import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

const date = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hour: 'numeric',
  minute: '2-digit',
});
type Meeting = { invited: boolean; booked?: string; slots?: string[]; taken?: boolean };

export default function MeetingToTalk({ userId }: { userId: string }) {
  const [meeting, setMeeting] = useState<Meeting>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);

  const load = useCallback(
    async (slot?: string) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setFailed(false);
      try {
        const { data, error } = await supabase.rpc('fn_kings_meeting_to_talk', {
          p_account: userId,
          p_slot: slot ?? null,
        });
        if (error) throw error;
        if (
          typeof data?.invited !== 'boolean' ||
          (data.invited && !data.booked && !Array.isArray(data.slots))
        ) {
          throw new Error('Invalid meeting response');
        }
        if (mounted.current) {
          setMeeting(data);
          setSelected('');
        }
      } catch (cause) {
        reportError(cause, 'MeetingToTalk');
        if (mounted.current) setFailed(true);
      } finally {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [userId]
  );
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const slots = meeting?.slots ?? [];
  const days = [...new Set(slots.map((slot) => date.format(new Date(slot))))];
  return (
    <section className="vip-panel rb-opt" aria-label="Meeting To Talk" aria-busy={busy}>
      <h2>Meeting To Talk</h2>
      {failed ? (
        <div role="alert">
          We Couldn’t Confirm Your Booking. Check Before Choosing Another Time.
          <button type="button" onClick={() => void load()}>
            Check Booking
          </button>
        </div>
      ) : !meeting ? (
        <p role="status">Checking Availability…</p>
      ) : !meeting.invited ? (
        <p>This Invitation Is For A Newly Promoted KINGS CLUB Agent.</p>
      ) : meeting.booked ? (
        <p role="status">
          Booked For {date.format(new Date(meeting.booked))} At{' '}
          {time.format(new Date(meeting.booked))} Central. Meet The Club Owner In Messenger For 15
          Minutes.
        </p>
      ) : (
        <>
          <p>
            Choose A 15-Minute Chat With The Club Owner In Messenger. Today Or Tomorrow, 10 AM To 10
            PM Central.
          </p>
          {meeting.taken && (
            <p role="alert">That Time Is No Longer Available. Choose Another Time.</p>
          )}
          {slots.length ? (
            <>
              <select
                aria-label="Chat Time In Central Time"
                disabled={busy}
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Choose A Time</option>
                {days.map((day) => (
                  <optgroup key={day} label={day}>
                    {slots
                      .filter((slot) => date.format(new Date(slot)) === day)
                      .map((slot) => (
                        <option key={slot} value={slot}>
                          {day} · {time.format(new Date(slot))}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                disabled={!selected || busy}
                onClick={() => void load(selected)}
              >
                {busy ? 'Booking…' : 'Book My Chat'}
              </button>
            </>
          ) : (
            <>
              <p>No Times Are Open Today Or Tomorrow.</p>
              <button type="button" disabled={busy} onClick={() => void load()}>
                Check Availability
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
