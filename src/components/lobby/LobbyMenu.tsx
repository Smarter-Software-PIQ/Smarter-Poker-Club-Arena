import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './LobbyStreamlinedControls.css';

interface LobbyMenuProps {
  /** What the closed key reads, e.g. "All Tables" or "Sort: Stakes". */
  label: ReactNode;
  /** Names the list, as "<ariaLabel> Options"; the key is named by what it reads. */
  ariaLabel: string;
  /** Extra class on the trigger key. */
  triggerClassName?: string;
  /** Which edge of the key the list hangs from. */
  align?: 'start' | 'end';
  /** Close after a choice (single choice lists). Multi-select lists stay open. */
  closeOnSelect?: boolean;
  /** Lights the key when the list holds a choice other than its default. */
  active?: boolean;
  children: ReactNode;
}

/**
 * One dropdown key for the streamlined lobby deck (owner design, December 2,
 * 2026): the status choices and Sort each fold into a single key instead of a
 * row of chips. The list is ordinary DOM under the key, so the existing chip
 * buttons keep their handlers and their pressed state.
 */
export default function LobbyMenu({
  label,
  ariaLabel,
  triggerClassName = '',
  align = 'start',
  closeOnSelect = false,
  active = false,
  children,
}: LobbyMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>('.lobby-menu__trigger')?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`lobby-menu lobby-menu--${align}`} ref={rootRef} data-open={open}>
      <button
        type="button"
        className={`lobby-menu__trigger ${active ? 'is-set' : ''} ${triggerClassName}`.trim()}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="lobby-menu__label">{label}</span>
        <span className="lobby-menu__caret" aria-hidden="true" />
      </button>
      <div
        id={listId}
        className="lobby-menu__list"
        role="group"
        aria-label={`${ariaLabel} Options`}
        hidden={!open}
        onClick={(event) => {
          if (closeOnSelect && (event.target as HTMLElement).closest('button')) setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}
