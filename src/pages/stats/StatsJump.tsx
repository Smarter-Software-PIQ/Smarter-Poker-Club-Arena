/** Keep the current time window, tab and form state when navigating a long
 * report. The destinations are inside this tab, including in a printed dossier. */
export default function StatsJump({ links }: { links: readonly [string, string][] }) {
  return (
    <nav className="stats-jump arena-switch" aria-label="Jump To Section">
      {links.map(([label, selector]) => (
        <button
          key={label}
          type="button"
          onClick={(event) => {
            const destination = event.currentTarget
              .closest('.stats-workbench')
              ?.querySelector<HTMLElement>(selector);
            if (!destination) return;
            destination.tabIndex = -1;
            destination.focus({ preventScroll: true });
            destination.scrollIntoView({ block: 'start' });
          }}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
