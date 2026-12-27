import { useFitText } from '../lobby/game-cards/useFitText';
import './SeatSlot.css';

/** Keep formatted stack readouts (including BB values and large tournament totals) on one line inside the plate. */
export function SeatStackText({
  text,
  allIn = false,
  className,
  pending,
}: {
  text: string;
  /** Mark the zero remaining stack while the hand runs out. */
  allIn?: boolean;
  className: string;
  pending?: boolean;
}) {
  const ref = useFitText<HTMLSpanElement>(allIn ? `all-in ${text}` : text, 1, 0.05);
  return (
    <span className={className} translate="no" aria-busy={!!pending}>
      <span ref={ref} className="seat__stack-text">
        {allIn && (
          <span className="seat__stack-allin">
            All <span>In</span>{' '}
          </span>
        )}
        {text}
      </span>
    </span>
  );
}
