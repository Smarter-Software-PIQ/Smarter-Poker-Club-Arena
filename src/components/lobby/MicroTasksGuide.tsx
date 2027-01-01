import { APP_BASE_URL } from '../../lib/appBase';
import './MicroTasksGuide.css';

const STEPS = [
  ['Pick A Task', 'Easy Ones Come First'],
  ['Finish It', 'Do What The Card Says'],
  ['Get Paid', 'When The Partner Confirms'],
] as const;

/** Three steps, behind the How It Works key. */
export function HowItWorks() {
  return (
    <section className="micro-guide" aria-label="How It Works">
      <h3>Geeves Explains Micro Tasks</h3>
      <video
        controls
        playsInline
        preload="metadata"
        aria-label="Geeves Explains Micro Tasks"
        src={APP_BASE_URL + 'micro-tasks-geeves.mp4'}
      >
        <track
          kind="captions"
          srcLang="en"
          label="English"
          src={APP_BASE_URL + 'micro-tasks-geeves.vtt'}
        />
      </video>
      <ol className="micro-guide__steps">
        {STEPS.map(([title, line], index) => (
          <li key={title}>
            <b aria-hidden="true">{index + 1}</b>
            <strong>{title}</strong>
            <small>{line}</small>
          </li>
        ))}
      </ol>
    </section>
  );
}
