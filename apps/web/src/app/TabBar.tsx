import { hrefFor, type Tab } from "./router.ts";

const TABS: { tab: Tab; label: string; icon: string }[] = [
  // 24 px line icons drawn on a 24 grid, stroke only, so they read as one family.
  { tab: "play", label: "Play", icon: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18ZM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9M12 3C9.5 5.6 8.2 8.6 8.2 12s1.3 6.4 3.8 9" },
  { tab: "board", label: "Board", icon: "M5 20V11M12 20V5M19 20v-6" },
  { tab: "stats", label: "Stats", icon: "M4 17l5-5 4 3 7-8M4 20h16" },
  { tab: "you", label: "You", icon: "M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8ZM4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" },
];

export function TabBar({ active }: { active: Tab }) {
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(({ tab, label, icon }) => (
        <a key={tab} className="tab" href={hrefFor(tab)} aria-current={tab === active ? "page" : undefined}>
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden>
            <path d={icon} />
          </svg>
          <span>{label}</span>
        </a>
      ))}
    </nav>
  );
}
