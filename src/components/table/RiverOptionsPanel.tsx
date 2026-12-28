import React, { useState } from 'react';
import {
  readRiverOptions,
  saveRiverOptions,
  riverDurations,
  type RiverOptions,
} from './riverPreferences';
import { RiverPractice } from './CommunityCards';

export function RiverOptionsPanel({ tableId }: { tableId?: string }) {
  const [options, setOptions] = useState(() => readRiverOptions(tableId));
  const [saved, setSaved] = useState(true);
  const [practice, start] = useState(false);
  const update = (change: Partial<RiverOptions>) => {
    const next = { ...options, ...change };
    setSaved(saveRiverOptions(next, tableId));
    setOptions(next);
  };
  return (
    <details
      className="river-options"
      onToggle={(event) => {
        if (!event.currentTarget.open) start(false);
      }}
    >
      <summary>River peel · {tableId ? 'This table' : 'Defaults'}</summary>
      <p>
        Drag from either edge or tap to reveal. A short drag rolls back. The timer always opens the
        card for you.
      </p>
      <label>
        Start from
        <select
          value={options.edge}
          onChange={(e) => update({ edge: e.target.value === 'right' ? 'right' : 'left' })}
        >
          <option value="left">Left edge →</option>
          <option value="right">Right edge ←</option>
        </select>
      </label>
      <label>
        Peel speed
        <select
          value={options.speed}
          onChange={(e) => update({ speed: e.target.value as RiverOptions['speed'] })}
        >
          {Object.entries(riverDurations).map(([name, ms]) => (
            <option key={name} value={name}>
              {name}
              {ms ? ' · ' + ms / 1000 + 's' : ''}
            </option>
          ))}
        </select>
      </label>
      {options.speed === 'Dramatic' && <p>Start slowly and accelerate as you drag.</p>}
      {(
        [
          ['sound', 'Reveal sound'],
          ['vibration', 'Haptic feedback'],
          ['guide', 'Show tip on next peel'],
        ] as const
      ).map(([field, label]) => (
        <label key={field}>
          {label}
          <input
            type="checkbox"
            checked={options[field]}
            onChange={(e) => update({ [field]: e.target.checked })}
          />
        </label>
      ))}
      {!saved && <p role="alert">This browser blocked saving your preferences.</p>}
      {practice ? (
        <RiverPractice options={options} close={() => start(false)} />
      ) : (
        <button type="button" onClick={() => start(true)}>
          Practice a peel
        </button>
      )}
    </details>
  );
}
