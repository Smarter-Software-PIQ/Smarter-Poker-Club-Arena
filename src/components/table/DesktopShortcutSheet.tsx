/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP SHORTCUT CHEAT SHEET & ERGONOMICS PREFERENCES OVERLAY
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Opened via '?' hotkey or Table Menu -> View -> Desktop Shortcuts And Controls.
 * Strictly lazy/table-chunk resident (never imported from src/main.tsx).
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  cycleDesktopFontScale,
  DEFAULT_DESKTOP_HOTKEYS,
  DESKTOP_FONT_SCALE_LABELS,
  getDesktopPreferences,
  resetAllDesktopPreferences,
  sanitizeCustomPresets,
  sanitizeHotkeyValue,
  subscribeDesktopPreferences,
  updateDesktopPreferences,
  type DesktopHotkeys,
  type DesktopPreferredSeats,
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
  {
    keys: 'F / C (Pre-Turn)',
    desc: 'Toggle Pre-Action Check Or Fold / Call Current (Never Call Any)',
  },
  { keys: 'T', desc: 'Activate Manual Time Bank On Your Turn' },
  { keys: 'Shift+B / B', desc: 'Toggle Stack Display Chips Or BB (Rabbit Hunt Wins When Active)' },
  { keys: 'Space (Opt-In)', desc: 'Check Or Fold On Your Turn When Enabled In Controls' },
  { keys: 'Mouse Wheel', desc: 'Adjust Bet By One Step (Hold Shift For One BB)' },
  { keys: 'Mouse Back / Forward', desc: 'Switch Previous Or Next Table When Enabled In Controls' },
  { keys: 'Right-Click Seat', desc: 'Open Quick Player Note For Opponent' },
  { keys: 'Hover Or Focus Plate', desc: 'Quick-Inspect Full Name, Stack In BB, And Bounty' },
  { keys: 'Tab / Shift+Tab', desc: 'Cycle Open Tables From Felt, Or Move Focus Inside Controls' },
  { keys: 'Alt+Shift+Arrow Left / Right', desc: 'Reorder Active Table Tab' },
  { keys: 'Alt+U', desc: 'Jump To Most Urgent Waiting Table' },
  { keys: 'Alt+T', desc: 'Toggle Tournament Info Dock' },
  { keys: 'Alt+B', desc: 'Minimize Or Expand Tournament Break Screen' },
  { keys: 'Alt+0', desc: 'Fix Display And Reset View Without Reloading' },
  {
    keys: 'M / Shift+M / Shift+L',
    desc: 'Mute Active Table / Mute All Sound / Log Last Hand',
  },
  { keys: 'Esc', desc: 'Disarm Pre-Action, Dismiss Raise Panel, Or Close Active Dialog' },
];

const PREFERRED_SEAT_RINGS: readonly { ring: keyof DesktopPreferredSeats; label: string }[] = [
  { ring: 6, label: '6-Max' },
  { ring: 8, label: '8-Max' },
  { ring: 9, label: '9-Max' },
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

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

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const shortcutsTabRef = useRef<HTMLButtonElement | null>(null);
  const controlsTabRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    if (!isOpen) {
      setCapturing(null);
      setCaptureError(null);
      setPresetMessage(null);
      const prev = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
      return;
    }
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    const raf = window.requestAnimationFrame(() => {
      const target =
        (tabRef.current === 'shortcuts' ? shortcutsTabRef.current : controlsTabRef.current) ??
        dialogRef.current;
      target?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen]);

  // WCAG 2.1 AA dialog focus trap: keeps Tab / Shift+Tab cycling strictly within the dialog.
  useEffect(() => {
    if (!isOpen) return;
    const onTrapKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || capturing) return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === root || !root.contains(active) || !focusables.includes(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onTrapKeyDown, true);
    return () => window.removeEventListener('keydown', onTrapKeyDown, true);
  }, [isOpen, capturing]);

  useEffect(() => {
    setPreflopDraft((prefs.customPreflopPresets ?? [2.5, 3, 3.5, 4]).join(', '));
    setPostflopDraft((prefs.customPostflopPresets ?? [33, 50, 75, 100]).join(', '));
  }, [prefs.customPreflopPresets, prefs.customPostflopPresets, userId, isOpen]);

  useEffect(() => {
    if (!isOpen || capturing) return;
    const cheatKey = (prefs.hotkeys.cheatSheet || '?').toLowerCase();
    const onCloseKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (
        typeof e.key === 'string' &&
        e.key.toLowerCase() === cheatKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat &&
        !e.isComposing
      ) {
        const t = e.target as HTMLElement | null;
        if (
          t &&
          (t.tagName === 'INPUT' ||
            t.tagName === 'TEXTAREA' ||
            t.tagName === 'SELECT' ||
            t.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onCloseKey, true);
    return () => window.removeEventListener('keydown', onCloseKey, true);
  }, [isOpen, capturing, prefs.hotkeys.cheatSheet, onClose]);

  useEffect(() => {
    if (!isOpen || !capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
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

  const switchTab = (nextTab: 'shortcuts' | 'controls') => {
    setCapturing(null);
    setCaptureError(null);
    setTab(nextTab);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const nextTab: 'shortcuts' | 'controls' =
        e.key === 'Home'
          ? 'shortcuts'
          : e.key === 'End'
            ? 'controls'
            : tab === 'shortcuts'
              ? 'controls'
              : 'shortcuts';
      switchTab(nextTab);
      (nextTab === 'shortcuts' ? shortcutsTabRef.current : controlsTabRef.current)?.focus();
    }
  };

  const handleApplyPresets = () => {
    const parseFourStrict = (raw: string, allowPercent: boolean): number[] | null => {
      const parts = raw.split(',').map((s) => s.trim());
      if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
      if (parts.length !== 4) return null;
      const parsed: number[] = [];
      for (const part of parts) {
        if (!part) return null;
        const cleaned = allowPercent ? part.replace(/%$/, '').trim() : part;
        if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
        const n = Number(cleaned);
        if (!Number.isFinite(n)) return null;
        parsed.push(n);
      }
      return parsed;
    };
    const preParsed = parseFourStrict(preflopDraft, false);
    const postParsed = parseFourStrict(postflopDraft, true);
    const validPre = preParsed ? sanitizeCustomPresets(preParsed, 'preflop') : null;
    const validPost = postParsed ? sanitizeCustomPresets(postParsed, 'postflop') : null;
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
    setCapturing(null);
    setCaptureError(null);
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
        ref={dialogRef}
        className="desktop-shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Desktop Shortcuts And Controls"
        tabIndex={-1}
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
          <div
            className="desktop-shortcut-sheet__tabs"
            role="tablist"
            aria-label="Desktop Shortcuts And Controls Sections"
          >
            <button
              ref={shortcutsTabRef}
              id="desktop-sheet-tab-shortcuts"
              type="button"
              role="tab"
              aria-selected={tab === 'shortcuts'}
              aria-controls="desktop-sheet-panel-shortcuts"
              tabIndex={tab === 'shortcuts' ? 0 : -1}
              className={`desktop-shortcut-sheet__tab${tab === 'shortcuts' ? ' desktop-shortcut-sheet__tab--active' : ''}`}
              onClick={() => switchTab('shortcuts')}
              onKeyDown={handleTabKeyDown}
            >
              Shortcuts
            </button>
            <button
              ref={controlsTabRef}
              id="desktop-sheet-tab-controls"
              type="button"
              role="tab"
              aria-selected={tab === 'controls'}
              aria-controls="desktop-sheet-panel-controls"
              tabIndex={tab === 'controls' ? 0 : -1}
              className={`desktop-shortcut-sheet__tab${tab === 'controls' ? ' desktop-shortcut-sheet__tab--active' : ''}`}
              onClick={() => switchTab('controls')}
              onKeyDown={handleTabKeyDown}
            >
              Controls And Presets
            </button>
          </div>

          {tab === 'shortcuts' ? (
            <div
              id="desktop-sheet-panel-shortcuts"
              role="tabpanel"
              aria-labelledby="desktop-sheet-tab-shortcuts"
              tabIndex={0}
              className="desktop-shortcut-sheet__body"
            >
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
            <div
              id="desktop-sheet-panel-controls"
              role="tabpanel"
              aria-labelledby="desktop-sheet-tab-controls"
              tabIndex={0}
              className="desktop-shortcut-sheet__body"
            >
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
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore=""
                    data-lpignore="true"
                    data-bwignore="true"
                    data-gramm="false"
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
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore=""
                    data-lpignore="true"
                    data-bwignore="true"
                    data-gramm="false"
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
                  Preferred Seat Auto-Rotation
                </span>
                <div className="desktop-shortcut-sheet__seat-grid">
                  {PREFERRED_SEAT_RINGS.map(({ ring, label }) => {
                    const currentSlot = prefs.preferredSeats[ring] ?? 0;
                    return (
                      <label key={ring} className="desktop-shortcut-sheet__seat-field">
                        <span className="desktop-shortcut-sheet__field-label">{label}</span>
                        <select
                          className="desktop-shortcut-sheet__select"
                          aria-label={`Preferred Seat For ${label}`}
                          value={String(currentSlot)}
                          onChange={(e) => {
                            const nextSlot = Number(e.target.value);
                            updateDesktopPreferences(
                              {
                                preferredSeats: {
                                  ...prefs.preferredSeats,
                                  [ring]: nextSlot,
                                },
                              },
                              userId
                            );
                          }}
                        >
                          <option value="0">Auto (Bottom)</option>
                          {Array.from({ length: ring - 1 }, (_, i) => i + 1).map((slot) => (
                            <option key={slot} value={String(slot)}>
                              Seat {slot + 1}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="desktop-shortcut-sheet__section">
                <span className="desktop-shortcut-sheet__section-title">
                  Desktop Display And Ergonomics
                </span>
                <div className="desktop-shortcut-sheet__toggle-list">
                  <button
                    type="button"
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { desktopFontScale: cycleDesktopFontScale(prefs.desktopFontScale) },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">Desktop Text Size</span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.desktopFontScale !== 'standard' ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {DESKTOP_FONT_SCALE_LABELS[prefs.desktopFontScale]}
                    </span>
                  </button>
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
                    aria-checked={prefs.spacebarCheckFold}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { spacebarCheckFold: !prefs.spacebarCheckFold },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Spacebar Check Or Fold
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.spacebarCheckFold ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.spacebarCheckFold ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.mouseSideButtonSwitch}
                    className="desktop-shortcut-sheet__toggle-row"
                    onClick={() =>
                      updateDesktopPreferences(
                        { mouseSideButtonSwitch: !prefs.mouseSideButtonSwitch },
                        userId
                      )
                    }
                  >
                    <span className="desktop-shortcut-sheet__toggle-label">
                      Mouse Side Buttons Switch Tables
                    </span>
                    <span
                      className={`desktop-shortcut-sheet__toggle-pill${prefs.mouseSideButtonSwitch ? ' desktop-shortcut-sheet__toggle-pill--on' : ''}`}
                    >
                      {prefs.mouseSideButtonSwitch ? 'On' : 'Off'}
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
