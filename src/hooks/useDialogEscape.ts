import { useLayoutEffect } from 'react';

/**
 * Close the top-level dialog with Escape while leaving nested dialogs in control.
 * Runs in capture phase so Escape never leaks through to window-level table
 * hotkeys or fires twice through React bubble handlers. When `locked` is true,
 * Escape is still swallowed (preventing underlying panels from closing) without
 * invoking `onClose`.
 */
export function useDialogEscape(
  isOpen: boolean,
  onClose: () => void,
  suspended = false,
  locked = false
): void {
  // Layout, not passive: a passive effect runs after the dialog is on screen, and
  // an Escape pressed in between was dropped.
  useLayoutEffect(() => {
    if (!isOpen || suspended) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (!locked) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose, suspended, locked]);
}
