import type { CreateClubRescueDefaults, CreatedRescueClubReceipt } from '../../utils/rainoutRescue';

interface RescueModeBadgeProps {
  isWarmup: boolean;
  className?: string;
}

export function CreateClubRescueModeBadge({ isWarmup, className }: RescueModeBadgeProps) {
  return (
    <span className={className}>
      {isWarmup ? 'Year-Round Warmup Ready' : 'Rainout Rescue Ready'}
    </span>
  );
}

interface RescueReceiptBodyProps {
  styles: Record<string, string>;
  receipt: CreatedRescueClubReceipt;
  isWarmupPreset: boolean;
  rescueInviteAutoCopied: boolean;
  onCopyInvite: (inviteUrl: string) => void;
}

export function CreateClubRescueReceiptBody({
  styles,
  receipt,
  isWarmupPreset,
  rescueInviteAutoCopied,
  onCopyInvite,
}: RescueReceiptBodyProps) {
  return (
    <div className={styles.scrollBody}>
      <section className={styles.rescueBroadcastPanel} aria-label="Broadcast Online Club">
        <span
          className={`sc-label sc-ink--green ${styles.sectionLabel}`}
          data-testid="rainout-rescue-receipt-heading"
        >
          {isWarmupPreset
            ? 'Online Warmup Club Ready - Share With Your Players'
            : receipt.tableCode
              ? `Club Ready - Broadcast To Table ${receipt.tableCode}`
              : 'Club Ready - Share Your Rescue Invite Link'}
        </span>
        {rescueInviteAutoCopied && (
          <span
            className={`sc-label sc-ink--green ${styles.rescueAutoCopiedBadge}`}
            data-testid="rainout-rescue-auto-copied-badge"
            role="status"
          >
            Invite Link Copied Automatically
          </span>
        )}
        <p className={`sc-copy ${styles.copy}`}>
          {isWarmupPreset
            ? receipt.tableCode
              ? `${receipt.name} (Club Code ${receipt.clubCode}) Is Live For Year-Round Warmups And Off-Night Play. Broadcast Your Online Club Link To Table ${receipt.tableCode} Players Or Copy Your Invite Link Below.`
              : `${receipt.name} (Club Code ${receipt.clubCode}) Is Live For Year-Round Warmups And Off-Night Play. Copy Your Online Club Invite Link And Share It With Your Players.`
            : receipt.tableCode
              ? `${receipt.name} (Club Code ${receipt.clubCode}) Is Live. Broadcast Your Online Club Link Back To Checked-In Players At Table ${receipt.tableCode} In One Tap.`
              : `${receipt.name} (Club Code ${receipt.clubCode}) Is Live. Copy Your Online Club Invite Link And Share It With Your Players.`}
        </p>
        <div className={styles.rescueBroadcastActions}>
          {receipt.broadcastUrl && receipt.tableCode && (
            <a
              href={receipt.broadcastUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.rescueBroadcastLink}
              data-testid="rainout-rescue-broadcast-return"
            >
              {`Broadcast Online Club To Table ${receipt.tableCode} Players`}
            </a>
          )}
          <button
            type="button"
            className={`${styles.word} sc-ink--blue`}
            data-testid="rainout-rescue-copy-invite"
            onClick={() => onCopyInvite(receipt.inviteUrl)}
          >
            Copy Club Invite Link
          </button>
        </div>
      </section>
    </div>
  );
}

interface RescuePresetStripProps {
  styles: Record<string, string>;
  rescueDefaults: CreateClubRescueDefaults;
  isWarmupPreset: boolean;
  disabled: boolean;
  isCreating: boolean;
  onInstantLaunch: () => void;
}

export function CreateClubRescuePresetStrip({
  styles,
  rescueDefaults,
  isWarmupPreset,
  disabled,
  isCreating,
  onInstantLaunch,
}: RescuePresetStripProps) {
  return (
    <section
      className={styles.rescuePresetStrip}
      data-testid="rainout-rescue-modal-preset"
      data-arrival-mode={rescueDefaults.mode ?? 'rescue'}
      aria-label={
        isWarmupPreset ? 'Online Warmup Club Preset Applied' : 'Rainout Rescue Preset Applied'
      }
    >
      <div className={styles.rescuePresetHeader}>
        <span className={`sc-label sc-ink--blue ${styles.sectionLabel}`}>
          {isWarmupPreset ? 'Online Warmup Club Preset Applied' : 'Rainout Rescue Preset Applied'}
        </span>
        {rescueDefaults.tableCode && (
          <span className="sc-label sc-ink--silver">{`Table ${rescueDefaults.tableCode}`}</span>
        )}
      </div>
      <div className={styles.rescuePresetSpecs}>
        <span className={styles.rescuePresetChip}>{`Format: ${rescueDefaults.gameFormat}`}</span>
        <span
          className={styles.rescuePresetChip}
        >{`Seats: ${rescueDefaults.playerCount}-Max`}</span>
        {rescueDefaults.fillWithHorses && (
          <span className={`${styles.rescuePresetChip} ${styles.rescuePresetChipHorses}`}>
            AI Horses Ready
          </span>
        )}
      </div>
      <div className={styles.rescueOneTapPanel} data-testid="rainout-rescue-one-tap-panel">
        <p className={styles.rescueOneTapDisclosure}>
          {
            'By Tapping Instant Launch, You Agree To The Club Arena Organizer Terms & Fair-Play Rules.'
          }
        </p>
        <button
          type="button"
          className={styles.rescueOneTapButton}
          data-testid="rainout-rescue-one-tap-launch"
          disabled={disabled}
          aria-busy={isCreating || undefined}
          onClick={onInstantLaunch}
        >
          {isWarmupPreset
            ? '1-Tap Instant Launch Warmup Club & Copy Invite Link'
            : '1-Tap Instant Launch Online Table & Copy Invite Link'}
        </button>
      </div>
    </section>
  );
}
