import { liftJsx } from '../helpers/liftJsx';
import { describe, expect, it, vi } from 'vitest';

/* THE REAL MARKUP RUNS (2026-12-24): four strings in one stretch of source also
   matched a Buy button that opened nothing. */
describe('live-table Diamond Store wiring', () => {
  it('Buy in the wallet history opens the real top-up checkout, and closing it closes it', () => {
    let topUpOpen = false;
    const setShowDiamondTopUp = vi.fn((open: boolean) => (topUpOpen = open));
    const onCloseDiamondWallet = vi.fn();
    const props = (tag: string) =>
      liftJsx('src/components/table/TableModalsLayer.tsx', tag, {
        showDiamondWallet: true,
        showDiamondTopUp: topUpOpen,
        setShowDiamondTopUp,
        onCloseDiamondWallet,
      });

    expect(props('DiamondTopUpModal').rendered).toBe(false);
    props('DiamondWalletModal').props.onBuyClick();
    expect(onCloseDiamondWallet).toHaveBeenCalledOnce();

    const store = props('DiamondTopUpModal');
    expect(store.rendered).toBe(true);
    expect(store.props.isOpen).toBe(true);
    store.props.onClose();
    expect(props('DiamondTopUpModal').rendered).toBe(false);
  });
});
