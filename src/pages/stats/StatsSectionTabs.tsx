import { mediaUrl } from '../../utils/mediaBase';
import { TAB_LABELS, type StatCategory } from './playerStatsPageModel';
const sectionArt: Record<StatCategory, string> = {
  overview: 'boardlayout',
  performance: 'watch',
  positions: 'positionpin',
  hands: 'cobaltdeck',
  tournaments: 'medal',
  analysis: 'positionnotes',
  trophies: 'royalbutton',
  rake: 'diamonds',
  workspace: 'studypack',
};

interface Props {
  tabs: StatCategory[];
  category: StatCategory;
  changeCategory: (category: StatCategory) => void;
  expanded: boolean;
  setMoreOpen: (expanded: boolean) => void;
  reveal: (category: StatCategory) => void;
}
export default function StatsSectionTabs({
  tabs: TABS,
  category,
  changeCategory,
  expanded,
  setMoreOpen,
  reveal,
}: Props) {
  return (
    <div className="stats-pill-tabs">
      <div
        id="stats-sections"
        className="vip-tiles"
        role="tablist"
        aria-label="Statistics Sections"
        onKeyDown={(e) => {
          // The selected tab owns the only tab stop. If the destination was
          // collapsed, the page focuses it once React has revealed it.
          if (e.target instanceof HTMLElement && e.target.getAttribute('role') !== 'tab') return;
          const KEYS = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
          if (!KEYS.includes(e.key)) return;
          e.preventDefault();
          const i = TABS.indexOf(category);
          const next =
            e.key === 'Home'
              ? TABS[0]
              : e.key === 'End'
                ? TABS[TABS.length - 1]
                : e.key === 'ArrowRight'
                  ? TABS[(i + 1) % TABS.length]
                  : TABS[(i - 1 + TABS.length) % TABS.length];
          if (TABS.indexOf(next) >= 3 && !expanded) reveal(next);
          changeCategory(next);
          document.getElementById(`stats-tab-${next}`)?.focus();
        }}
      >
        {TABS.map((cat, index) => (
          <button
            key={cat}
            hidden={!expanded && index >= 3 && category !== cat}
            role="tab"
            id={`stats-tab-${cat}`}
            aria-selected={category === cat}
            aria-controls={`stats-panel-${cat}`}
            tabIndex={category === cat ? 0 : -1}
            className={category === cat ? 'vip-tile active' : 'vip-tile'}
            onClick={() => changeCategory(cat)}
          >
            <img alt="" src={mediaUrl(`rewards/daily-v2/${sectionArt[cat]}.webp`)} />
            {TAB_LABELS[cat]}
          </button>
        ))}
      </div>
      {TABS.length > 3 && (
        <button
          type="button"
          className="stats-show-more vip-control"
          aria-controls="stats-sections"
          aria-expanded={expanded}
          onClick={() => {
            setMoreOpen(!expanded);
          }}
        >
          {expanded ? 'Less' : 'More'}
        </button>
      )}
    </div>
  );
}
