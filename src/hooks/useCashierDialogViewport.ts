import { useLayoutEffect, type RefObject } from 'react';

const KEYBOARD_VIEWPORT_ATTRIBUTE = 'data-keyboard-viewport';
const VIEWPORT_TOP = '--cashier-viewport-top';
const VIEWPORT_HEIGHT = '--cashier-viewport-height';
const VIEWPORT_BOTTOM_GAP = '--cashier-viewport-bottom-gap';
const EDITABLE_FIELDS =
  'textarea, input:is(:not([type]), [type="text"], [type="search"], [type="number"])';

/**
 * On iOS and other browsers that resize only the visual viewport, a fixed
 * dialog keeps the full layout height behind the keyboard. Fit the open dialog
 * to the visible area while editing and reveal the focused field within it.
 */
export function useCashierDialogViewport(
  dialogRef: RefObject<HTMLDivElement | null>,
  open: boolean
) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;

    let activeOverlay: HTMLElement | null = null;
    let frame = 0;

    function clearViewport() {
      if (!activeOverlay) return;
      activeOverlay.removeAttribute(KEYBOARD_VIEWPORT_ATTRIBUTE);
      activeOverlay.style.removeProperty(VIEWPORT_TOP);
      activeOverlay.style.removeProperty(VIEWPORT_HEIGHT);
      activeOverlay.style.removeProperty(VIEWPORT_BOTTOM_GAP);
      activeOverlay = null;
    }

    function fitDialog() {
      frame = 0;
      const dialog = dialogRef.current;
      const overlay = dialog?.parentElement;
      if (overlay !== activeOverlay) clearViewport();
      if (!dialog || !overlay || !viewport) return;

      const top = Math.max(0, viewport.offsetTop);
      const height = viewport.height;
      const obscuredHeight = window.innerHeight - height;
      // Address-bar movement and pinch zoom should retain the normal layout.
      if (Math.abs(viewport.scale - 1) > 0.01 || height <= 0 || obscuredHeight < 80) {
        clearViewport();
        return;
      }

      const focused = document.activeElement;
      const editing =
        focused instanceof HTMLElement &&
        dialog.contains(focused) &&
        focused.matches(EDITABLE_FIELDS) &&
        !focused.matches(':disabled, [readonly], [inputmode="none"]');
      // Keep the dialog fitted if focus moves while the keyboard animates away.
      if (!editing && overlay !== activeOverlay) return;

      activeOverlay = overlay;
      overlay.style.setProperty(VIEWPORT_TOP, `${top}px`);
      overlay.style.setProperty(VIEWPORT_HEIGHT, `${height}px`);
      overlay.style.setProperty(VIEWPORT_BOTTOM_GAP, `${Math.max(0, obscuredHeight - top)}px`);
      overlay.setAttribute(KEYBOARD_VIEWPORT_ATTRIBUTE, 'true');

      if (!editing) return;
      const fieldBounds = focused.getBoundingClientRect();
      const dialogBounds = dialog.getBoundingClientRect();
      if (fieldBounds.bottom > dialogBounds.bottom) {
        dialog.scrollTop += fieldBounds.bottom - dialogBounds.bottom + 8;
      } else if (fieldBounds.top < dialogBounds.top) {
        dialog.scrollTop -= dialogBounds.top - fieldBounds.top + 8;
      }
    }

    function scheduleFit() {
      if (!frame) frame = window.requestAnimationFrame(fitDialog);
    }

    viewport.addEventListener('resize', scheduleFit);
    viewport.addEventListener('scroll', scheduleFit);
    document.addEventListener('focusin', scheduleFit);
    scheduleFit();
    return () => {
      viewport.removeEventListener('resize', scheduleFit);
      viewport.removeEventListener('scroll', scheduleFit);
      document.removeEventListener('focusin', scheduleFit);
      if (frame) window.cancelAnimationFrame(frame);
      clearViewport();
    };
  }, [dialogRef, open]);
}
