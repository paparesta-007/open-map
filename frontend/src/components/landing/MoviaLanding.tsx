import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ArrowRight,
  BusFront,
  TrainFront,
  TramFront,
  Menu,
  X,
  Plus,
  Sparkles,
  Route,
  ChevronRight,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import MoviaJourney, { Network } from './MoviaJourney';
import { MoviaMiniMap } from './MoviaMiniMap';
import MoviaOperators from './MoviaOperators';
import { Arrivals, Doors, type LiveArrivalRow } from './MoviaScrollScenes';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import './movia.css';

gsap.registerPlugin(ScrollTrigger);

const GTT_SHOWCASE_LINES: ReadonlyArray<{ line: string; name: string; color: string }> = [
  { line: '9', name: 'Tram 9', color: '#cc4b0b' },
  { line: '67', name: 'Bus 67', color: '#1756ec' },
  { line: '10', name: 'Tram 10', color: '#07804c' },
];

const INITIAL_ARRIVALS: LiveArrivalRow[] = GTT_SHOWCASE_LINES.map((cfg) => ({
  line: cfg.line,
  name: cfg.name,
  color: cfg.color,
  stop: 'GTT Torino',
  dir: 'In aggiornamento…',
  time: null,
  isLive: false,
}));

function toTitleCaseClean(raw: string): string {
  const stripped = raw
    .replace(/^(?:fermata|stop|palina)\s+\d+\s*[-–:]?\s*/i, '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!stripped) return '';
  return stripped
    .toLowerCase()
    .replace(/(^|[\s\-\/(',])([a-zàèéìòù])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

interface TimetableApiTrip {
  targetStopMs?: number;
  realTimeDepartureMs?: number;
  scheduledDepartureMs?: number;
  isLive?: boolean;
}

interface TimetableApiDirection {
  headsign?: string;
  stops?: Array<{ stopId: string; stopName: string }>;
  trips?: TimetableApiTrip[];
}

interface TimetableApiResponse {
  liveVehiclesCount?: number;
  directions?: TimetableApiDirection[];
}

async function fetchLiveGttRow(
  cfg: { line: string; name: string; color: string },
  signal: AbortSignal,
): Promise<LiveArrivalRow> {
  const baseUrl = `${API_HTTP_BASE}/api/lines/timetable?feedId=torino-gtt&line=${encodeURIComponent(cfg.line)}`;
  const res = await fetch(baseUrl, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as TimetableApiResponse;
  const dirs = Array.isArray(data.directions) ? data.directions : [];
  const nowMs = Date.now();

  for (const d of dirs.slice(0, 4)) {
    const stops = Array.isArray(d.stops) ? d.stops : [];
    if (stops.length < 4) continue;
    const mid = stops[Math.floor(stops.length * 0.55)];
    if (!mid?.stopId) continue;

    const rStop = await fetch(`${baseUrl}&stopId=${encodeURIComponent(mid.stopId)}`, { signal });
    if (!rStop.ok) continue;
    const stopData = (await rStop.json()) as TimetableApiResponse;
    const matchingDir =
      (stopData.directions || []).find((x) => x.headsign === d.headsign) || stopData.directions?.[0];
    const upcoming = (matchingDir?.trips || [])
      .map((t) => ({
        isLive: Boolean(t.isLive),
        ms: t.targetStopMs ?? t.realTimeDepartureMs ?? t.scheduledDepartureMs,
      }))
      .filter((t): t is { isLive: boolean; ms: number } => typeof t.ms === 'number' && t.ms >= nowMs - 30_000)
      .sort((a, b) => a.ms - b.ms);

    if (upcoming.length > 0) {
      const next = upcoming[0];
      const mins = Math.max(0, Math.round((next.ms - nowMs) / 60_000));
      return {
        line: cfg.line,
        name: cfg.name,
        color: cfg.color,
        stopId: mid.stopId,
        stop: toTitleCaseClean(mid.stopName) || mid.stopName,
        dir: toTitleCaseClean(d.headsign || ''),
        time: mins,
        isLive: next.isLive,
        liveVehiclesCount: data.liveVehiclesCount,
      };
    }
  }

  return {
    line: cfg.line,
    name: cfg.name,
    color: cfg.color,
    stop: 'GTT Torino',
    dir: toTitleCaseClean(dirs[0]?.headsign || '') || 'Nessuna corsa imminente',
    time: null,
    isLive: false,
    liveVehiclesCount: data.liveVehiclesCount,
  };
}

const features = [
  {
    title: 'Mezzi in diretta',
    text: 'Segui bus, tram e metro sulla mappa. Seleziona un mezzo per vedere la direzione e la prossima fermata.',
  },
  {
    title: 'Arrivi alla fermata',
    text: 'Controlla quanti minuti mancano al passaggio e decidi quando uscire di casa.',
  },
  {
    title: 'Percorsi intelligenti',
    text: 'Confronta il tempo di viaggio e i cambi per trovare il percorso più adatto a te.',
  },
];

const trips = [
  ['Centrale', 'Duomo', 'Metro M3', 'Tram 9 + M1', 10, 22],
  ['Garibaldi', 'Navigli', 'Metro M2', 'Tram 10', 16, 31],
  ['San Babila', 'Linate', 'Metro M4', 'Bus 54 + 73', 13, 36],
] as const;

const faqs = [
  [
    'I dati sulla mappa sono reali?',
    'Sì: la sezione arrivi mostra già dati live GTT Torino per Tram 9, Bus 67 e Tram 10. Aprendo la mappa live accedi a mezzi, fermate, orari e percorsi reali in tempo reale in tutta Italia.',
  ],
  [
    'Quali mezzi posso seguire?',
    'Puoi seguire autobus, tram, metropolitane, treni regionali e alta velocità, pullman intercity, navi e voli sulla stessa mappa.',
  ],
  [
    'Come viene consigliato un percorso?',
    'Il pianificatore confronta durata, cambi, ritardi in diretta e alternative tra alta velocità, regionali, metro, tram e pullman.',
  ],
];

function Logo() {
  return (
    <a href="#inizio" className="logo flex items-center gap-2">
      <svg width="42" height="36" viewBox="0 0 42 36" fill="none" aria-hidden>
        <path
          d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
          stroke="var(--blue)"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
      </svg>
      Movia
    </a>
  );
}

function Planner() {
  const [trip, set] = useState(0);
  const [, , fast, slow, a, b] = trips[trip];
  const comparison = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const results = comparison.current!;
      gsap.from(results.querySelectorAll('.travel-time'), {
        scrollTrigger: { trigger: results, start: 'top 85%', once: true },
        scaleX: 0,
        transformOrigin: 'left',
        duration: (i) => (i ? 1.5 : (1.5 * a) / b),
        ease: 'none',
      });
    });
    return () => media.revert();
  }, [a, b]);
  return (
    <section id="come" className="wrap section grid md:grid-cols-2 items-center gap-12">
      <div>
        <span className="label">
          <Route size={17} />
          Come funziona
        </span>
        <h2>
          Quale mezzo
          <br />
          ti conviene?
        </h2>
        <p>
          Scegli un tragitto di esempio. Movia confronta le alternative e ti mostra quanto tempo
          puoi risparmiare.
        </p>
      </div>
      <div className="planner">
        <label htmlFor="trip">Tragitto a Milano</label>
        <select id="trip" value={trip} onChange={(e) => set(+e.target.value)}>
          {trips.map(([from, to], i) => (
            <option key={from} value={i}>
              {from} → {to}
            </option>
          ))}
        </select>
        <div key={trip} ref={comparison} className="results" aria-live="polite">
          <div>
            <TrainFront />
            {fast}
            <b>{a} min</b>
            <i className="travel-time" style={{ width: `${(100 * a) / b}%` }} />
          </div>
          <div>
            <TramFront />
            {slow}
            <b>{b} min</b>
            <i className="travel-time" />
          </div>
          <span className="flex items-center gap-2">
            <Sparkles size={18} />
            Con {fast} risparmi {b - a} minuti.
          </span>
        </div>
      </div>
    </section>
  );
}

export function MoviaLanding({ onNavigate }: { onNavigate: (to: string) => void }) {
  const [menu, setMenu] = useState(false);
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [arrivalRows, setArrivalRows] = useState<LiveArrivalRow[]>(INITIAL_ARRIVALS);
  const [arrivalsLoading, setArrivalsLoading] = useState(true);
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    fetch(`${API_HTTP_BASE}/api/stats`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { total?: number } | null) => {
        if (json && typeof json.total === 'number' && json.total > 0) {
          setLiveCount(json.total);
        }
      })
      .catch(() => {
        // Silent fallback when offline
      });
    return () => ac.abort();
  }, []);

  useEffect(() => {
    let activeAc: AbortController | null = null;
    let cancelled = false;

    const load = async () => {
      activeAc?.abort();
      const ac = new AbortController();
      activeAc = ac;
      try {
        const results = await Promise.allSettled(
          GTT_SHOWCASE_LINES.map((cfg) => fetchLiveGttRow(cfg, ac.signal)),
        );
        if (cancelled || ac.signal.aborted) return;
        setArrivalRows((prev) =>
          results.map((res, i) => (res.status === 'fulfilled' ? res.value : prev[i])),
        );
      } finally {
        if (!cancelled && !ac.signal.aborted) setArrivalsLoading(false);
      }
    };

    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30_000);

    return () => {
      cancelled = true;
      activeAc?.abort();
      window.clearInterval(timer);
    };
  }, []);

  const openArrivalRow = (row: LiveArrivalRow) => {
    setMenu(false);
    if (row.stopId) {
      onNavigate(
        `/orari?city=Torino&stopId=${encodeURIComponent(row.stopId)}&feedId=torino-gtt`,
      );
      return;
    }
    onNavigate(`/orari?city=Torino&line=${encodeURIComponent(row.line)}&feedId=torino-gtt`);
  };

  const openMap = () => {
    setMenu(false);
    onNavigate('/map');
  };

  useEffect(() => {
    document.documentElement.classList.add('movia-page-active');
    document.body.classList.add('movia-page-active');
    return () => {
      document.documentElement.classList.remove('movia-page-active');
      document.body.classList.remove('movia-page-active');
    };
  }, []);

  useLayoutEffect(() => {
    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from('.movia-landing .intro > *', {
        y: 22,
        opacity: 0,
        stagger: 0.095,
        duration: 0.75,
        ease: 'power3.out',
      });
      gsap.from('.movia-landing .drawing', {
        x: 48,
        opacity: 0,
        duration: 0.92,
        ease: 'power3.out',
      });
      gsap.from('.movia-landing .arrival', {
        scale: 0,
        rotation: 9,
        delay: 0.58,
        duration: 0.54,
        ease: 'back.out(1.65)',
      });
      gsap.fromTo(
        '.movia-landing em path',
        { strokeDasharray: 1, strokeDashoffset: 1 },
        { strokeDashoffset: 0, delay: 0.4, duration: 0.7 },
      );
      gsap.from('.movia-landing .sample', {
        scrollTrigger: { trigger: '#funzioni', start: 'top 95%' },
        y: 24,
        opacity: 0,
        stagger: 0.12,
        duration: 0.5,
      });
    });
    return () => mm.revert();
  }, []);

  return (
    <main id="inizio" className="movia-landing">
      <header>
        <div className="wrap flex justify-between items-center">
          <Logo />
          <nav className={menu ? 'show' : ''} onClick={() => setMenu(false)}>
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onNavigate('/');
              }}
            >
              Home
            </a>
            <a
              href="/itinerario"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onNavigate('/itinerario');
              }}
            >
              Itinerari
            </a>
            <a
              href="/orari"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onNavigate('/orari');
              }}
            >
              Orari
            </a>
            <a
              href="/stazione"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onNavigate('/stazione');
              }}
            >
              Stazioni
            </a>
          </nav>
          <button className="small-btn" onClick={openMap}>
            Apri mappa <ArrowUpRight size={18} />
          </button>
          <button
            className="md:hidden"
            aria-label="Menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X /> : <Menu />}
          </button>
        </div>
      </header>

      <section className="hero wrap">
        <div className="intro">
          <h1>
            Ogni mezzo.
            <br />
            Ogni fermata.
            <br />
            <em>
              In tempo reale.
              <svg aria-hidden="true" viewBox="0 0 500 22" preserveAspectRatio="none">
                <path
                  pathLength="1"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                  d="M5 18 Q175 -4 494 11 Q420 10 300 18"
                />
              </svg>
            </em>
          </h1>
          <p>
            Segui bus, tram e metro in diretta a Torino e in tutta Italia, controlla gli arrivi e
            trova il percorso migliore.
            {liveCount !== null ? (
              <span className="mt-2.5 flex items-center gap-2 text-[13px] font-semibold text-[#15803D]">
                <span className="h-2 w-2 rounded-full bg-[#15803D]" />
                {liveCount.toLocaleString('it-IT')} mezzi live attivi ora
              </span>
            ) : null}
          </p>
          <div className="actions flex items-center">
            <button className="primary" onClick={openMap}>
              Esplora la mappa <ArrowRight size={20} />
            </button>
            <a href="#come" className="flex items-center gap-2">
              Come funziona <ChevronRight size={17} />
            </a>
          </div>
        </div>
        <div className="scene">
          <img
            className="drawing"
            width="1280"
            height="960"
            src="/tram.webp"
            alt="Un tram blu attraversa Milano davanti al Duomo"
          />
          <button className="arrival" onClick={openMap}>
            <span>
              <TramFront size={23} />
            </span>
            <span>
              <b>Tram 9</b>
              <small>Porta Genova</small>
            </span>
            <strong>5 min</strong>
          </button>
        </div>
      </section>

      <section id="funzioni" aria-label="Funzionalità" className="wrap grid md:grid-cols-3 gap-5">
        {features.map(({ title, text }, i) => (
          <article key={title}>
            <button
              className="sample"
              aria-label={title}
              onClick={() => {
                if (i === 2) {
                  document.getElementById('come')?.scrollIntoView();
                  return;
                }
                openMap();
              }}
            >
              {i === 0 ? (
                <>
                  <svg viewBox="0 0 360 160" className="road" preserveAspectRatio="none">
                    <path
                      d="M-5 127H75Q88 127 100 115L165 50Q175 40 190 40H370"
                      fill="none"
                      stroke="#205df4"
                      strokeWidth="5"
                    />
                    {[
                      [55, 127],
                      [125, 90],
                      [276, 40],
                    ].map(([x, y]) => (
                      <circle
                        key={x}
                        cx={x}
                        cy={y}
                        r="7"
                        fill="white"
                        stroke="#205df4"
                        strokeWidth="4"
                      />
                    ))}
                  </svg>
                  <div className="bus">
                    <BusFront size={26} />
                  </div>
                  <b className="bus-tag">Bus 61</b>
                </>
              ) : i === 1 ? (
                <div className="board">
                  <div>
                    <b>M2</b> Lanza <strong>2 min</strong>
                  </div>
                  <div>
                    <b>61</b> San Babila <strong>3 min</strong>
                  </div>
                </div>
              ) : (
                <div className="tip">
                  <Sparkles size={27} />
                  <span>
                    <b>Prendi la M3</b>
                    <small>Risparmi 12 minuti</small>
                  </span>
                </div>
              )}
            </button>
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
      </section>

      <MoviaJourney />
      <MoviaMiniMap />
      <Planner />
      <Network />
      <MoviaOperators />
      <Arrivals lines={arrivalRows} loading={arrivalsLoading} show={openArrivalRow} />

      <section id="faq" className="wrap section grid md:grid-cols-2 gap-10">
        <h2>
          Domande
          <br />
          frequenti.
        </h2>
        <div className="faq-list">
          {faqs.map(([q, a], idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={q} className={`faq-item${isOpen ? ' is-open' : ''}`}>
                <button
                  type="button"
                  className="faq-trigger"
                  aria-expanded={isOpen}
                  aria-controls={`faq-panel-${idx}`}
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                >
                  <span>{q}</span>
                  <Plus size={19} aria-hidden="true" />
                </button>
                {isOpen && (
                  <div id={`faq-panel-${idx}`} className="faq-panel" role="region">
                    <p>{a}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <Doors open={openMap} />

      <footer className="wrap flex items-center justify-between">
        <Logo />
        <button onClick={openMap} className="small-btn">
          Apri mappa <ArrowUpRight size={18} />
        </button>
      </footer>
    </main>
  );
}
