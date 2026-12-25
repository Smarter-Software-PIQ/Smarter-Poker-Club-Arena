import styles from './GameStanding.module.css';

/**
 * WHAT A DIAMOND SPINS PAGE SAYS WHILE IT LOOKS AFTER ITSELF (owner ruling
 * 2026-12-22: "it needs to self heal and auto refresh"; and 2026-09-21: no
 * game may require a player to check anything).
 *
 * Two standings, one notice, laid over the game so the layout under it never
 * moves:
 *
 *  - `resuming`: a read, a ticket or a saved round is being retried by the
 *    page. The lamp runs. Nothing is asked of the player.
 *  - `paused`: the game cannot be played right now (the maintenance break, a
 *    closed game, a connection the page could not mend). The reason is said
 *    plainly, the lamp rests, and the page keeps trying by itself.
 *
 * There is no button here on purpose. #SmarterDesign: the thin chrome case of
 * the arena workspace over dark glass, never a painted console frame.
 */
export default function GameStanding({
  tone,
  title,
  detail,
}: {
  tone: 'resuming' | 'paused';
  title: string;
  detail: string;
}) {
  return (
    // Spans on purpose: the consoles size every <div> they are handed as a
    // scene ("playfield > div"), and this is laid over the scene, not one.
    <span className={styles.veil} data-game-standing={tone}>
      <span className={styles.notice} role="status" aria-live="polite">
        <span className={styles.lamp} aria-hidden="true" />
        <strong className={styles.title}>{title}</strong>
        <span className={styles.detail}>{detail}</span>
        <span className={styles.track} aria-hidden="true">
          <i />
        </span>
      </span>
    </span>
  );
}
