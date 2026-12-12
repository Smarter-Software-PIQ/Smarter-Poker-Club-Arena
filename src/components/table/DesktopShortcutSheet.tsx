/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP SHORTCUT CHEAT SHEET & ERGONOMICS PREFERENCES OVERLAY
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Opened via '?' hotkey or Table Menu -> View -> Desktop Shortcuts And Controls.
 * Strictly lazy/table-chunk resident (never imported from src/main.tsx).
 */

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  DEFAULT_DESKTOP_HOTKEYS,
  getDesktopPreferences,
  resetAllDesktopPreferences,
  sanitizeCustomPresets,
  sanitizeHotkeyValue,
  subscribeDesktopPreferences,
  updateDesktopPreferences,
  type DesktopHotkeys,
} from '../../lib/desktopPreferences';
import './DesktopShortcutSheet.css';

export interface DesktopShortcutSheetProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string | null;
  onResetComplete?: () => void;
}

type BindableAction = keyof DesktopHotkeys;

const BINDABLE_LABELS: readonly { key: BindableAction; label: string }[] = [
  { key: 'fold', label: 'Fold' },
  { key: 'call', label: 'Check Or Call' },
  { key: 'raise', label: 'Raise Or Bet' },
  { key: 'allIn', label: 'All In (Two-Step)' },
  { key: 'cheatSheet', label: 'Shortcut Sheet' },
];

const REFERENCE_SHORTCUTS: readonly { keys: string; desc: string }[] = [
  { keys: '1 - 4', desc: 'Bet Sizing Presets (While Raise Panel Is Open) Or Switch Tables' },
  { keys: '0, 5 - 9, Numpad, =', desc: 'Type Exact Bet Amount Directly While Raising' },
  { keys: 'Mouse Wheel', desc: 'Adjust Bet By One Step (Hold Shift For One BB)' },
  { keys: 'Right-Click Seat', desc: 'Open Quick Player Note For Opponent' },
  { keys: 'Hover Nameplate', desc: 'Quick-Inspect Full Name, Stack In BB, And Bounty' },
  { keys: 'Tab / Shift+Tab', desc: 'Cycle Between Open Tables' },
  { keys: 'Alt+Shift+Arrow Left / Right', desc: 'Reorder Active Table Tab' },
  { keys: 'Alt+U', desc: 'Jump To Most Urgent Waiting Table' },
  {
    keys: 'M / Shift+M / B / Shift+L',
    desc: 'Mute Active Table / Mute All Sound / Rabbit Hunt / Log Last Hand',
  },
  { keys: 'Esc', desc: 'Dismiss Raise Panel, Blur Chat, Or Close Active Dialog' },
];

export function DesktopShortcutSheet({
  isOpen,
  onClose,
  userId,
  onResetComplete,
}: DesktopShortcutSheetProps) {
  const prefs = useSyncExternalStore(
    subscribeDesktopPreferences,
    () => getDesktopPreferences(userId),
    () => getDesktopPreferences(null)
  );
  const [tab, setTab] = useState<'shortcuts' | 'controls'>('shortcuts');
  const [capturing, setCapturing] = useState<BindableAction | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const [preflopDraft, setPreflopDraft] = useState<string>(() =>
    (prefs.customPreflopPresets ?? [2.5, 3, 3.5, 4]).join(', ')
  );
  const [postflopDraft, setPostflopDraft] = useState<string>(() =>
    (prefs.customPostflopPresets ?? [33, 50, 75, 100]).join(', ')
  );
  const [presetMessage, setPresetMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setCapturing(null);
      setCaptureError(null);
      setPresetMessage(null);
    }
  }, [isOpen]);

  useEffect(() => {
    setPreflopDraft((prefs.customPreflopPresets ?? [2.5, 3, 3.5, 4]).join(', '));
    setPostflopDraft((prefs.customPostflopPresets ?? [33, 50, 75, 100]).join(', '));
  }, [prefs.customPreflopPresets, prefs.customPostflopPresets]);

  useEffect(() => {
    if (!isOpen || capturing) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [isOpen, capturing, onClose]);

  useEffect(() => {
    if (!isOpen || !capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturing(null);
        setCaptureError(null);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        setCaptureError('Use A Single Key Without Ctrl, Alt, Or Command');
        return;
      }
      const nextChar = sanitizeHotkeyValue(e.key, '');
      if (!nextChar) {
        setCaptureError('Key Is Reserved Or Unsupported, Choose Another Letter');
        return;
      }
      const nextHotkeys: DesktopHotkeys = { ...prefs.hotkeys, [capturing]: nextChar };
      const unique = new Set(Object.values(nextHotkeys));
      if (unique.size !== 5) {
        setCaptureError('That Key Is Already Assigned To Another Action');
        return;
      }
      updateDesktopPreferences({ hotkeys: nextHotkeys }, userId);
      setCapturing(null);
      setCaptureError(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, capturing, prefs.hotkeys, userId]);

  if (!isOpen) return null;

  const handleApplyPresets = () => {
    const preParsed = preflopDraft
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    const postParsed = postflopDraft
      .split(',')
      .map((s) => Number(s.trim().replace(/%$/, '')))
      .filter((n) => Number.isFinite(n));
    const validPre = preParsed.length === 4 ? sanitizeCustomPresets(preParsed, 'preflop') : null;
    const validPost =
      postParsed.length === 4 ? sanitizeCustomPresets(postParsed, 'postflop') : null;
    if (!validPre || !validPost) {
      setPresetMessage('Enter Four Valid Values (Preflop 1 To 100 BB, Postflop 1 To 1000 Percent)');
      return;
    }
    updateDesktopPreferences(
      { customPreflopPresets: validPre, customPostflopPresets: validPost },
      userId
    );
    setPresetMessage('Custom Bet Presets Saved');
  };

  const handleClearPresets = () => {
    updateDesktopPreferences({ customPreflopPresets: null, customPostflopPresets: null }, userId);
    setPresetMessage('Default Bet Presets Restored');
  };

  const handleResetAll = () => {
    resetAllDesktopPreferences(userId);
    setPresetMessage('Desktop Layout And Controls Reset To Auto');
    onResetComplete?.();
  };

  return (
    <div
      className="desktop-shortcut-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="desktop-shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Desktop Shortcuts And Controls"
      >
        <SpadeConsole
          onClose={onClose}
          as="div"
          eyebrow="Desktop Table"
          title="Desktop Shortcuts And Controls"
          crest="flat"
          pill={tab === 'shortcuts' ? 'Keys' : 'Controls'}
          pillInk="blue"
          foot="foot"
        >
          <div className="desktop-shortcut-sheet__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'shortcuts'}
              className={`desktop-shortcut-sheet__tab${tab === 'shortcuts' ? ' desktop-shortcut-sheet__tab--active' : ''}`}
              onClick={() => setTab('shortcuts')}
            >
              Shortcuts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'controls'}
              className={`desktop-shortcut-sheet__tab${tab === 'controls' ? ' desktop-shortcut-sheet__tab--active' : ''}`}
              onClick={() => setTab('controls')}
            >
              Controls And Presets
            </button>
          </div>

          {tab === 'shortcuts' ? (
            <div className="desktop-shortcut-sheet__body">
              <div className="desktop-shortcut-sheet__section">
                <div className="desktop-shortcut-sheet__section-head">
                  <span className="desktop-shortcut-sheet__section-title">
                    Custom Action Hotkeys
                  </span>
                  <button
                    type="button"
                    className="desktop-shortcut-sheet__ghost-btn"
                    onClick={() => {
                      setCapturing(null);
                      setCaptureError(null);
                      updateDesktopPreferences({ hotkeys: DEFAULT_DESKTOP_HOTKEYS }, userId);
                    }}
                  >
                    Reset Keys
                  </button>
                </div>
                {captureError && (
                  <div className="desktop-shortcut-sheet__notice" role="status">
                    {captureError}
                  </div>
                )}
                <div className="desktop-shortcut-sheet__bind-list">
                  {BINDABLE_LABELS.map((item) => {
                    const isWaiting = capturing === item.key;
                    const bound = prefs.hotkeys[item.key];
                    return (
                      <div key={item.key} className="desktop-shortcut-sheet__bind-row">
                        <span className="desktop-shortcut-sheet__bind-label">{item.label}</span>
                        <button
                          type="button"
                          className={`desktop-shortcut-sheet__keycap-btn${isWaiting ? ' desktop-shortcut-sheet__keycap-btn--capturing' : ''}`}
                          onClick={() => {
                            setCaptureError(null);
                            setCapturing(isWaiting ? null : item.key);
                          }}
                        >
                          {isWaiting ? 'Press A Key' : bound.toUpperCase()}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="desktop-shortcut-sheet__section">
                <span className="desktop-shortcut-sheet__section-title">
                  Mouse And Keyboard Reference
                </span>
                <div className="desktop-shortcut-sheet__ref-list">
                  {REFERENCE_SHORTCUTS.map((row) => (
                    <div key={row.keys} className="desktop-shortcut-sheet__ref-row">
                      <span className="desktop-shortcut-sheet__ref-keys">{row.keys}</span>
                      <span className="desktop-shortcut-sheet__ref-desc">{row.desc}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="desktop-shortcut-sheet__body">
              <div className="desktop-shortcut-sheet__section">
                <span className="desktop-shortcut-sheet__section-title">Custom Bet Presets</span>
                <label className="desktop-shortcut-sheet__field">
                  <span className="desktop-shortcut-sheet__field-label">
                    Preflop Multipliers (Four BB Values)
                  </span>
                  <input
                    type="text"
                    className="desktop-shortcut-sheet__input"
                    value={preflopDraft}
                    onChange={(e) => setPreflopDraft(e.target.value)}
                    aria-label="Preflop Bet Multipliers"
                  />
                </label>
                <label className="desktop-shortcut-sheet__field">
                  <span className="desktop-shortcut-sheet__field-label">
                    Postflop Pot Percentages (Four Values)
                  </span>
                  <input
                    type="text"
                    className="desktop-shortcut-sheet__input"
                    value={postflopDraft}
                    onChange={(e) => setPostflopDraft(e.target.value)}
                    aria-label="Postflop Pot Percentages"
                  />
                </label>
                <div className="desktop-shortcut-sheet__btn-row">
                  <button
                    type="button"
                    className="desktop-shortcut-sheet__primary-btn"
                    onClick={handleApplyPresets}
                  >
                    Apply Presets
                  </button>
                  <button
                    type="button"
                    className="desktop-shortcut-sheet__ghost-btn"
                    onClick={handleClearPresets}
                  >
                    Use Default Presets
                  </button>
                </div>
                {presetMessage && (
                  <div className="desktop-shortcut-sheet__notice" role="status">
                    {presetMessage}
                  </div>
                )}
              </div>

              <div className="desktop-shortcut-sheet__section">
                <span className="desktop-shortcut-sheet__section-title">
                  Desktop Display Options
                </span>
                <div className="desktop-shortcut-sheet__toggle-list">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.showPotOddsAndSpr}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { showPotOddsAndSpr: !prefs.showPotOddsAndSpr },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Inline Pot Odds And SPR
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.showPotOddsAndSpr ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.showPotOddsAndSpr ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.actOnHoveredTable}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { actOnHoveredTable: !prefs.actOnHoveredTable },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Act On Hovered Table
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.actOnHoveredTable ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.actOnHoveredTable ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.highContrastDeck}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { highContrastDeck: !prefs.highContrastDeck },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      High-Contrast Desktop Deck
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.highContrastDeck ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.highContrastDeck ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.landscapeMode}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences({ landscapeMode: !prefs.landscapeMode }, userId)
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Widescreen Landscape Felt
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.landscapeMode ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.landscapeMode ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.leftDockOpen}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences({ leftDockOpen: !prefs.leftDockOpen }, userId)
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Left Wing Info Dock
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.leftDockOpen ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.leftDockOpen ? 'On' : 'Off'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="desktop-shortcut-sheet__footer">
                <button
                  type="button"
                  className="desktop-shortcut-sheet__danger-btn"
                  onClick={handleResetAll}
                >
                  Reset Desktop Layout
                </button>
              </div>
            </div>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}

export default DesktopShortcutSheet;
