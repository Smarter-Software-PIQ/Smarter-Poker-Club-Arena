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
      <summary>River Peel · {tableId ? 'This Table' : 'Defaults'}</summary>
      <p>
        Drag From Either Edge Or Tap To Reveal. A Short Drag Rolls Back. The Card Opens When Time
        Runs Out. Use The Arrow Keys To Peel And Enter Or Space To Reveal.
      </p>
      <label>
        Start From
        <select
          value={options.edge}
          onChange={(e) => update({ edge: e.target.value === 'right' ? 'right' : 'left' })}
        >
          <option value="left">Left Edge →</option>
          <option value="right">Right Edge ←</option>
        </select>
      </label>
      <label>
        Peel Speed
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
      {options.speed === 'Quick' && <p>Open With A Shorter Drag.</p>}
      {options.speed === 'Dramatic' && <p>Start Slowly And Accelerate As You Drag.</p>}
      {(
        [
          ['sound', 'Reveal Sound'],
          ['vibration', 'Haptic Feedback'],
          ['guide', 'Show Tip On Next Peel'],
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
      {!saved && <p role="alert">This Browser Blocked Saving Your Preferences.</p>}
      {practice ? (
        <RiverPractice options={options} close={() => start(false)} />
      ) : (
        <button type="button" onClick={() => start(true)}>
          Practice A Peel
        </button>
      )}
    </details>
  );
}
