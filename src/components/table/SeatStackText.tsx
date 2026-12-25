import { useFitText } from '../lobby/game-cards/useFitText';
import './SeatSlot.css';

/** Keep formatted stack readouts (including BB values and large tournament totals) on one line inside the plate. */
export function SeatStackText({
  text,
  className,
  pending,
}: {
  text: string;
  className: string;
  pending?: boolean;
}) {
  const ref = useFitText<HTMLSpanElement>(text, 1, 0.05);
  return (
    <span className={className} translate="no" aria-busy={!!pending}>
      <span ref={ref} className="seat__stack-text">
        {text}
      </span>
    </span>
  );
}
