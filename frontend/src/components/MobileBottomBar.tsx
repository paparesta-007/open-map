import { CalendarClock, Home, Map as MapIcon, Route, TrainFront } from 'lucide-react';
import type { AppRouteView } from '../utils/urlRouting';

interface MobileBottomBarProps {
  activeView: AppRouteView;
  onNavigate: (to: string) => void;
}

const TABS: Array<{
  id: 'home' | 'map' | 'routes' | 'stations' | 'timetables';
  label: string;
  href: string;
  Icon: typeof Home;
  matches: AppRouteView[];
}> = [
  { id: 'home', label: 'Home', href: '/', Icon: Home, matches: ['landing'] },
  { id: 'map', label: 'Mappa', href: '/map', Icon: MapIcon, matches: ['map'] },
  { id: 'routes', label: 'Percorsi', href: '/itinerario', Icon: Route, matches: ['itinerary'] },
  {
    id: 'stations',
    label: 'Stazioni',
    href: '/stazione',
    Icon: TrainFront,
    matches: ['station', 'station-v2'],
  },
  { id: 'timetables', label: 'Orari', href: '/orari', Icon: CalendarClock, matches: ['schedules'] },
];

export function MobileBottomBar({ activeView, onNavigate }: MobileBottomBarProps) {
  const activeIdx = TABS.findIndex((t) => t.matches.includes(activeView));

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-40 md:hidden">
      <nav
        aria-label="Navigazione mobile"
        className="liquid-glass-floating pointer-events-auto relative grid grid-cols-5 items-center rounded-full p-1"
      >
        <span
          aria-hidden="true"
          className={`liquid-glass-active-seg pointer-events-none absolute top-1 bottom-1 left-1 rounded-full transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            activeIdx >= 0 ? 'opacity-100 scale-100' : 'opacity-0 scale-95'
          }`}
          style={{
            width: 'calc((100% - 0.5rem) / 5)',
            transform: `translateX(${Math.max(0, activeIdx) * 100}%)`,
          }}
        />
        {TABS.map(({ id, label, href, Icon, matches }) => {
          const active = matches.includes(activeView);
          return (
            <a
              key={id}
              href={href}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                if (!active) onNavigate(href);
              }}
              aria-current={active ? 'page' : undefined}
              className={`relative z-10 flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 text-[10.5px] leading-tight transition-colors duration-150 active:scale-95 focus:outline-none ${
                active ? 'font-semibold text-[#007AFF]' : 'font-medium text-[#636366]'
              }`}
            >
              <Icon className="h-[17px] w-[17px]" strokeWidth={active ? 2.25 : 1.85} />
              <span>{label}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
