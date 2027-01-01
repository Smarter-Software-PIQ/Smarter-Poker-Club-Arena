import React from 'react';
import { soundService } from '../../services/SoundService';
// Whole-number tournament money (Dan 2026-08-20): "Sit and Go and any
// tournament buy-ins must never be decimal buy-ins, whole numbers only."
// This file used to define its own money() that FORCED two decimals.
import { money, moneyExact } from '../../utils/buyIn';
import DiamondsToChipsButton from '../games/DiamondsToChipsButton';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useDialogEscape } from '../../hooks/useDialogEscape';
import { PurchaseConsole, PurchaseText } from './PurchaseConsole';
import { formatEntryRefusalCopy } from '../../lib/entryRefusalCopy';
import './RebuyModal.css';

interface RebuyModalProps {
  isOpen: boolean;
  /** Canonical funding asset; tournament playing stacks always remain Chips. */
  arenaAsset?: 'chips' | 'diamonds';
  /** Base rebuy cost - the part that feeds the prize pool. */
  rebuyCost: number;
  /**
   * House fee charged ON TOP of rebuyCost (10% by default). Before 2026-08-20
   * the modal did not know this existed: it printed the base cost and enabled
   * Confirm whenever the wallet covered the base, so a player holding
   * base <= balance < base + fee was invited to press a button the server was
   * guaranteed to reject with "Insufficient chips".
   */
  rebuyFee?: number;
  rebuyChips: number;
  /**
   * The spendable balance, or null when it could not be read. Unknown is not
   * zero (launch audit 2026-10-05): a failed read used to arrive here as 0,
   * print "Insufficient", disable Rebuy, and the player was eliminated when
   * the window closed with the chips to stay in. An unknown balance lets the
   * attempt through; the server, which debits, decides.
   */
  walletBalance: number | null;
  onConfirm: () => void;
  onClose: () => void;
  isProcessing: boolean;
  /** A prior submission needs its original receipt, not a new purchase. */
  purchaseUnconfirmed?: boolean;
  /** Visible refusal or failure message so a denied rebuy never bounces silently. */
  errorMessage?: string | null;
  /**
   * The club whose host runs the Diamond Games (Dan 2026-09-10: a player who
   * cannot cover a rebuy is offered the diamonds-to-chips door rather than a
   * dead end). Omitted, the door is simply not offered.
   */
  diamondGamesClubId?: string | null;
  /** Leave the table for the games. The parent decides what closing means. */
  onPlayDiamonds?: (path: string) => void;
}

const RebuyModal: React.FC<RebuyModalProps> = ({
  isOpen,
  arenaAsset,
  rebuyCost,
  rebuyFee = 0,
  rebuyChips,
  walletBalance,
  onConfirm,
  onClose,
  isProcessing,
  purchaseUnconfirmed = false,
  errorMessage = null,
  diamondGamesClubId,
  onPlayDiamonds,
}) => {
  const dialogRef = useFocusTrap(isOpen, '#rebuy-modal-title');
  const submittingRef = React.useRef(false);
  const [optimisticSubmitting, setOptimisticSubmitting] = React.useState(false);
  const prevProcessingRef = React.useRef(isProcessing);
  React.useEffect(() => {
    if (!isOpen) {
      submittingRef.current = false;
      setOptimisticSubmitting(false);
    } else if (prevProcessingRef.current && !isProcessing) {
      submittingRef.current = false;
      setOptimisticSubmitting(false);
    }
    prevProcessingRef.current = isProcessing;
  }, [isOpen, isProcessing]);
  const effectiveProcessing = isProcessing || optimisticSubmitting;
  const dismiss = () => {
    if (effectiveProcessing || submittingRef.current || purchaseUnconfirmed) return;
    onClose();
  };
  useDialogEscape(isOpen, dismiss, false, effectiveProcessing || purchaseUnconfirmed);
  if (!isOpen) return null;

  // The advertised total is whole, but its prize/fee split is cent-accurate.
  // Rounding both halves independently turned 13.50 + 1.50 into a fictional
  // 16-chip charge. Add first, then round only the whole advertised price.
  const totalCost = Math.round((Number(rebuyCost) + Number(rebuyFee)) * 100) / 100;
  // Gate on the TOTAL - this is the number the server debits.
  const balanceUnknown = walletBalance === null || !Number.isFinite(walletBalance);
  const fundingUnit =
    arenaAsset === 'diamonds' ? 'Diamonds' : arenaAsset === 'chips' ? 'Chips' : null;
  const canAfford =
    fundingUnit !== null && (balanceUnknown || (walletBalance as number) >= totalCost);
  const canConfirm = purchaseUnconfirmed || canAfford;
  const primaryLabel = effectiveProcessing
    ? 'Working'
    : purchaseUnconfirmed
      ? 'Retry Confirmation'
      : !fundingUnit
        ? 'Rebuy Unavailable'
        : `Rebuy ${money(totalCost)}`;

  return (
    <div className="rebuy-modal__overlay addon-console__overlay" onClick={dismiss}>
      <div
        className="addon-console"
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebuy-modal-title"
        aria-busy={effectiveProcessing || undefined}
      >
        <PurchaseConsole
          title="Rebuy Available"
          titleId="rebuy-modal-title"
          subtitle="Add Chips To Continue Playing"
          status={
            <>
              <strong>
                <PurchaseText>
                  {effectiveProcessing
                    ? 'Working'
                    : purchaseUnconfirmed
                      ? 'Pending'
                      : !fundingUnit
                        ? 'Unavailable'
                        : canAfford
                          ? 'Ready'
                          : 'Balance Low'}
                </PurchaseText>
              </strong>
              <span>{purchaseUnconfirmed ? 'Confirmation Needed' : 'Rebuy Status'}</span>
            </>
          }
          rows={[
            <React.Fragment key="cost">
              <span>Rebuy Cost</span>
              <strong>
                <PurchaseText>
                  {fundingUnit ? `${money(totalCost)} ${fundingUnit}` : 'Unavailable'}
                </PurchaseText>
              </strong>
            </React.Fragment>,
            <React.Fragment key="chips">
              <span>Chips Received</span>
              <strong>
                <PurchaseText>{`+${rebuyChips.toLocaleString()} Chips`}</PurchaseText>
              </strong>
            </React.Fragment>,
            <React.Fragment key="balance">
              <span>Wallet Balance</span>
              <strong>
                <PurchaseText>
                  {balanceUnknown || !fundingUnit
                    ? '--'
                    : `${moneyExact(walletBalance as number)} ${fundingUnit}`}
                </PurchaseText>
              </strong>
            </React.Fragment>,
          ]}
          secondary={{
            label: 'Decline',
            onClick: dismiss,
            disabled: effectiveProcessing || purchaseUnconfirmed,
            'aria-label': 'Decline Rebuy',
          }}
          primary={{
            label: primaryLabel,
            onClick: () => {
              if (!canConfirm || effectiveProcessing || submittingRef.current) return;
              submittingRef.current = true;
              setOptimisticSubmitting(true);
              soundService.playBuyInConfirm();
              try {
                const res = onConfirm() as unknown;
                if (res && typeof (res as Promise<unknown>).finally === 'function') {
                  void (res as Promise<unknown>).finally(() => {
                    submittingRef.current = false;
                    setOptimisticSubmitting(false);
                  });
                } else if (!isProcessing) {
                  queueMicrotask(() => {
                    if (!prevProcessingRef.current) {
                      submittingRef.current = false;
                      setOptimisticSubmitting(false);
                    }
                  });
                }
              } catch (err) {
                submittingRef.current = false;
                setOptimisticSubmitting(false);
                throw err;
              }
            },
            disabled: !canConfirm || effectiveProcessing,
          }}
          onClose={dismiss}
          closeDisabled={effectiveProcessing || purchaseUnconfirmed}
          messages={
            <>
              {errorMessage && <p role="alert">{formatEntryRefusalCopy(errorMessage)}</p>}
              {purchaseUnconfirmed && (
                <p role="alert">Rebuy Not Confirmed. Retry To Check The Same Purchase.</p>
              )}
              {!fundingUnit && !purchaseUnconfirmed && (
                <p role="alert">Tournament Currency Unavailable. Cannot Purchase Right Now.</p>
              )}
              {fundingUnit && !canAfford && !purchaseUnconfirmed && (
                <p role="alert">Insufficient Balance. You Need {money(totalCost)} To Rebuy.</p>
              )}
              {!canAfford && arenaAsset === 'chips' && onPlayDiamonds && (
                <DiamondsToChipsButton
                  clubId={diamondGamesClubId}
                  enabled={isOpen && !effectiveProcessing}
                  size="compact"
                  onGo={onPlayDiamonds}
                />
              )}
            </>
          }
        />
      </div>
    </div>
  );
};

export default RebuyModal;
