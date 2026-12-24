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
import { Arrivals, Doors } from './MoviaScrollScenes';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import './movia.css';

gsap.registerPlugin(ScrollTrigger);

const lines = [
  {
    name: 'Bus 61',
    color: '#1756ec',
    icon: BusFront,
    dir: 'Largo Murani',
    stop: 'San Babila',
    time: 3,
  },
  {
    name: 'Metro M2',
    color: '#07804c',
    icon: TrainFront,
    dir: 'Abbiategrasso',
    stop: 'Lanza',
    time: 2,
  },
  {
    name: 'Tram 9',
    color: '#cc4b0b',
    icon: TramFront,
    dir: 'Porta Genova',
    stop: 'Porta Romana',
    time: 5,
  },
];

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
    'Questa anteprima mostra esempi illustrativi. Aprendo la mappa live accedi a mezzi, fermate, orari e percorsi reali in tempo reale.',
  ],
  [
    'Quali mezzi posso seguire?',
    'Puoi seguire autobus, tram, metropolitane, treni regionali e alta velocità, pullman intercity, navi e voli sulla stessa mappa.',
  ],
  [
    'Come viene consigliato un percorso?',
    'Il pianificatore confronta durata, cambi, ritardi in diretta e alternative tra alta velocità, regionali e pullman.',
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
      <Arrivals lines={lines} show={openMap} />

      <section id="faq" className="wrap section grid md:grid-cols-2 gap-10">
        <h2>
          Domande
          <br />
          frequenti.
        </h2>
        <div>
          {faqs.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <Plus size={19} />
              </summary>
              <p>{a}</p>
            </details>
          ))}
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
