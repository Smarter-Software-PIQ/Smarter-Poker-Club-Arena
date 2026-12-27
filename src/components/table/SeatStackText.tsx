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
  /** The action replaces the amount for the duration of the all-in. */
  allIn?: boolean;
  className: string;
  pending?: boolean;
}) {
  const ref = useFitText<HTMLSpanElement>(text, 1, 0.05);
  return (
    <span className={className} translate="no" aria-busy={!!pending}>
      <span ref={ref} className={allIn ? 'seat__stack-text seat__stack-allin' : 'seat__stack-text'}>
        {text}
      </span>
    </span>
  );
}
