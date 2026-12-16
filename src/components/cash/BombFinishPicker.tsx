import { BOMB_FINISHES, DEFAULT_FINISH, finishImage, type BombFinish } from '../../lib/bombFinish';
import styles from './BombFinishPicker.module.css';

export function BombFinishPicker({
  value,
  onChange,
  disabled,
}: {
  value: BombFinish;
  onChange: (id: BombFinish) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className={styles.picker} disabled={disabled}>
      <legend>Bomb Pot Design</legend>
      <div className={styles.choices}>
        {BOMB_FINISHES.map(([id, name]) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
            <img src={finishImage(id)} width="88" height="88" alt="" />
            {name}
            {id === DEFAULT_FINISH && <small>Default</small>}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
