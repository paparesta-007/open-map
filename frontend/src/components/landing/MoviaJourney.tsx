import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BusFront,
  ChevronDown,
  Clock3,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  TrainFront,
  TrainFrontTunnel,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

interface JourneyStop {
  name: string;
  line: string;
  mode: 'metro' | 'train' | 'bus';
  time: string;
  action: string;
  copy: string;
}

interface JourneyPreset {
  to: string;
  duration: string;
  durationMin: number;
  stops: JourneyStop[];
}

const start: JourneyStop = {
  name: 'Torino Lingotto',
  line: 'Metro M1',
  mode: 'metro',
  time: '07:30',
  action: 'Partenza',
  copy: 'Entra alla fermata Lingotto e prendi la metro in direzione Fermi. Scendi a Porta Susa alle 07:45.',
};

const train: JourneyStop = {
  name: 'Torino Porta Susa',
  line: 'Frecciarossa',
  mode: 'train',
  time: '08:05',
  action: '20 min per il cambio',
  copy: 'Segui le indicazioni per i treni, controlla il binario e sali sul Frecciarossa per Modena. Arrivo alle 10:35.',
};

const journeys: JourneyPreset[] = [
  {
    to: 'Maranello',
    duration: '4 h 15 min',
    durationMin: 255,
    stops: [
      start,
      train,
      {
        name: 'Modena',
        line: 'Pullman',
        mode: 'bus',
        time: '11:00',
        action: '25 min per il cambio',
        copy: 'Esci dalla stazione e raggiungi la fermata dei pullman. Cerca la corsa per Maranello e sali a bordo.',
      },
      {
        name: 'Maranello',
        line: 'Pullman',
        mode: 'bus',
        time: '11:45',
        action: 'Arrivo',
        copy: 'Scendi al terminal di Maranello. Da qui puoi proseguire a piedi verso il centro.',
      },
    ],
  },
  {
    to: 'Modena',
    duration: '3 h 05 min',
    durationMin: 185,
    stops: [
      start,
      train,
      {
        name: 'Modena',
        line: 'Frecciarossa',
        mode: 'train',
        time: '10:35',
        action: 'Arrivo',
        copy: 'Scendi dal treno e segui le indicazioni per l’uscita verso piazza Dante.',
      },
    ],
  },
  {
    to: 'Milano Duomo',
    duration: '1 h 55 min',
    durationMin: 115,
    stops: [
      start,
      {
        ...train,
        copy: 'Raggiungi i binari dell’alta velocità e prendi il Frecciarossa per Milano Centrale. Arrivo alle 09:05.',
      },
      {
        name: 'Milano Centrale',
        line: 'Metro M3',
        mode: 'metro',
        time: '09:15',
        action: '10 min per il cambio',
        copy: 'Segui le indicazioni per la linea gialla e sali sul treno in direzione San Donato.',
      },
      {
        name: 'Duomo',
        line: 'Metro M3',
        mode: 'metro',
        time: '09:25',
        action: 'Arrivo',
        copy: 'Scendi a Duomo e segui l’uscita per piazza del Duomo.',
      },
    ],
  },
  {
    to: 'Bologna Centrale',
    duration: '2 h 55 min',
    durationMin: 175,
    stops: [
      start,
      {
        ...train,
        copy: 'Controlla il binario sul tabellone e sali sul Frecciarossa diretto a Bologna Centrale.',
      },
      {
        name: 'Bologna Centrale',
        line: 'Frecciarossa',
        mode: 'train',
        time: '10:25',
        action: 'Arrivo',
        copy: 'Segui le indicazioni per piazza delle Medaglie d’Oro per uscire verso il centro.',
      },
    ],
  },
];

const MODE_COLORS: Record<JourneyStop['mode'], string> = {
  metro: '#dc2626',
  train: '#0f766e',
  bus: '#1959ee',
};

const ROUTE_PATH_D = 'M 64 252 C 168 252, 180 156, 286 156 C 384 156, 404 92, 576 92';
const ROUTE_VIEWBOX = { w: 640, h: 330 };

const PLAYBACK_DURATION_MS = 16_000;

function formatElapsed(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
}

function ModeGlyph({ mode, size = 16 }: { mode: JourneyStop['mode']; size?: number }) {
  if (mode === 'metro') return <TrainFrontTunnel size={size} aria-hidden="true" />;
  if (mode === 'bus') return <BusFront size={size} aria-hidden="true" />;
  return <TrainFront size={size} aria-hidden="true" />;
}

export default function MoviaJourney() {
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [inView, setInView] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const sectionRef = useRef<HTMLElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const userPausedRef = useRef(false);
  const lastFrameRef = useRef<number | null>(null);
  const progressRef = useRef(0);
  progressRef.current = progress;

  const { stops, duration, durationMin } = journeys[index];

  // Respect prefers-reduced-motion
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReducedMotion(mq.matches);
    apply();
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, []);

  // Auto-play when section enters viewport, pause when offscreen
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        setInView(visible);
        if (visible && !reducedMotion && !userPausedRef.current) {
          setPlaying(true);
        } else if (!visible) {
          setPlaying(false);
        }
      },
      { threshold: 0.2 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reducedMotion]);

  // Smooth requestAnimationFrame loop (~16s full journey, seamless loop)
  useEffect(() => {
    if (!playing || !inView || reducedMotion) {
      lastFrameRef.current = null;
      return;
    }
    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      }
      const dt = Math.min(80, now - lastFrameRef.current);
      lastFrameRef.current = now;
      const next = (progressRef.current + dt / PLAYBACK_DURATION_MS) % 1;
      setProgress(next);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, inView, reducedMotion]);

  // Precompute SVG node positions along the route curve
  const [totalLength, setTotalLength] = useState(640);
  const nodeCoords = useMemo(() => {
    const pathEl = pathRef.current;
    const count = stops.length;
    if (!pathEl || totalLength <= 0) {
      return stops.map((_, i) => {
        const t = count > 1 ? i / (count - 1) : 0;
        return { x: 64 + (576 - 64) * t, y: 252 - (252 - 92) * t };
      });
    }
    return stops.map((_, i) => {
      const t = count > 1 ? i / (count - 1) : 0;
      const pt = pathEl.getPointAtLength(totalLength * t);
      return { x: pt.x, y: pt.y };
    });
  }, [stops, totalLength]);

  useLayoutEffect(() => {
    if (pathRef.current) {
      setTotalLength(pathRef.current.getTotalLength());
    }
  }, [index]);

  // Current animated marker position along the curve
  const markerPos = useMemo(() => {
    const pathEl = pathRef.current;
    if (!pathEl || totalLength <= 0) {
      return { x: 64 + (576 - 64) * progress, y: 252 - (252 - 92) * progress };
    }
    const pt = pathEl.getPointAtLength(totalLength * Math.max(0, Math.min(1, progress)));
    return { x: pt.x, y: pt.y };
  }, [progress, totalLength]);

  const activeStepIdx = Math.min(
    stops.length - 1,
    Math.max(0, Math.floor(progress * (stops.length - 1) + 0.35)),
  );
  const activeStop = stops[activeStepIdx];
  const activeColor = MODE_COLORS[activeStop.mode];
  const elapsedMin = Math.round(progress * durationMin);
  const remainingMin = Math.max(0, durationMin - elapsedMin);

  const togglePlay = () => {
    if (playing) {
      userPausedRef.current = true;
      setPlaying(false);
    } else {
      userPausedRef.current = false;
      setPlaying(true);
    }
  };

  const restart = () => {
    userPausedRef.current = false;
    setProgress(0);
    setPlaying(true);
  };

  const seekToStep = (i: number) => {
    const next = stops.length > 1 ? i / (stops.length - 1) : 0;
    setProgress(next);
  };

  const changesCount = stops.length === 3 ? '1 cambio' : '2 cambi';

  return (
    <section ref={sectionRef} id="viaggio" className="journey section">
      <div className="wrap">
        <span className="label">
          <MapPin size={18} /> Anteprima itinerario
        </span>
        <div className="journey-header">
          <h2>Dove vuoi andare?</h2>
          <div className="journey-picker">
            <div className="journey-origin">
              <small>Partenza</small>
              <span>Torino Lingotto</span>
            </div>
            <ArrowRight aria-hidden="true" className="h-5 w-5 shrink-0 text-[#1959ee]" />
            <label className="journey-dest">
              <small>Destinazione</small>
              <span className="journey-dest-select-wrap">
                <select
                  aria-label="Scegli destinazione"
                  value={index}
                  onChange={(e) => {
                    setIndex(Number(e.target.value));
                    setProgress(0);
                    userPausedRef.current = false;
                    if (!reducedMotion) setPlaying(true);
                  }}
                >
                  {journeys.map((j, i) => (
                    <option key={j.to} value={i}>
                      {j.to} ({j.duration})
                    </option>
                  ))}
                </select>
                <ChevronDown size={18} aria-hidden="true" />
              </span>
            </label>
          </div>
        </div>
        <div className="trip-summary journey-meta" aria-live="polite">
          <Clock3 size={15} />
          {duration} · {changesCount}
          <span>Simulazione animata del percorso</span>
        </div>

        <div className="journey-player">
          {/* Left: Video-style animated itinerary stage */}
          <div className="journey-stage">
            <div className="journey-stage-top">
              <span className="journey-mode-pill" style={{ backgroundColor: activeColor }}>
                <ModeGlyph mode={activeStop.mode} size={14} />
                {activeStop.line}
              </span>
              <span className="journey-clock">
                <span className="journey-live-dot" aria-hidden="true" />
                {activeStop.time} · -{formatElapsed(remainingMin)}
              </span>
            </div>

            <div className="journey-canvas">
              <svg
                viewBox={`0 0 ${ROUTE_VIEWBOX.w} ${ROUTE_VIEWBOX.h}`}
                className="journey-route-svg"
                role="img"
                aria-label={`Percorso animato verso ${journeys[index].to}, tappa attuale ${activeStop.name}`}
              >
                <defs>
                  <pattern id="movia-grid" width="32" height="32" patternUnits="userSpaceOnUse">
                    <path
                      d="M 32 0 L 0 0 0 32"
                      fill="none"
                      stroke="rgba(15,23,42,0.045)"
                      strokeWidth="1"
                    />
                  </pattern>
                  <linearGradient id="movia-route-grad" x1="0%" y1="100%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#dc2626" />
                    <stop offset="48%" stopColor="#0f766e" />
                    <stop offset="100%" stopColor="#1959ee" />
                  </linearGradient>
                  <filter id="movia-glow" x="-30%" y="-30%" width="160%" height="160%">
                    <feDropShadow dx="0" dy="4" stdDeviation="6" floodColor={activeColor} floodOpacity="0.35" />
                  </filter>
                </defs>

                {/* Stylized map backdrop */}
                <rect width={ROUTE_VIEWBOX.w} height={ROUTE_VIEWBOX.h} fill="url(#movia-grid)" />
                <path
                  d="M 0 112 Q 180 76, 350 175 T 640 142"
                  fill="none"
                  stroke="rgba(59,130,246,0.08)"
                  strokeWidth="22"
                  strokeLinecap="round"
                />
                <path
                  d="M 110 0 Q 210 140, 180 330"
                  fill="none"
                  stroke="rgba(15,23,42,0.05)"
                  strokeWidth="6"
                />
                <path
                  d="M 420 0 Q 370 155, 495 330"
                  fill="none"
                  stroke="rgba(15,23,42,0.05)"
                  strokeWidth="6"
                />

                {/* Base route track */}
                <path
                  ref={pathRef}
                  d={ROUTE_PATH_D}
                  fill="none"
                  stroke="#dbe4f3"
                  strokeWidth="10"
                  strokeLinecap="round"
                />

                {/* Animated active route progress */}
                <path
                  d={ROUTE_PATH_D}
                  fill="none"
                  stroke="url(#movia-route-grad)"
                  strokeWidth="10"
                  strokeLinecap="round"
                  pathLength={1}
                  strokeDasharray="1"
                  strokeDashoffset={1 - progress}
                />

                {/* Stop nodes */}
                {stops.map((st, i) => {
                  const pt = nodeCoords[i];
                  const reached = progress >= (stops.length > 1 ? i / (stops.length - 1) - 0.02 : 0);
                  const isActive = i === activeStepIdx;
                  const labelAbove = i % 2 === 1;
                  const labelY = labelAbove ? pt.y - 24 : pt.y + 30;
                  const anchor = i === 0 ? 'start' : i === stops.length - 1 ? 'end' : 'middle';
                  return (
                    <g
                      key={st.name}
                      style={{ cursor: 'pointer' }}
                      onClick={() => seekToStep(i)}
                    >
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isActive ? 14 : 9}
                        fill={reached ? '#ffffff' : '#f1f5f9'}
                        stroke={reached ? MODE_COLORS[st.mode] : '#94a3b8'}
                        strokeWidth={isActive ? 5 : 3.5}
                      />
                      <text
                        x={pt.x}
                        y={labelY}
                        textAnchor={anchor}
                        className="journey-node-label"
                        fill={isActive ? '#0f172a' : '#475569'}
                      >
                        {st.name}
                      </text>
                      <text
                        x={pt.x}
                        y={labelAbove ? labelY - 15 : labelY + 15}
                        textAnchor={anchor}
                        className="journey-node-time"
                        fill="#64748b"
                      >
                        {st.time}
                      </text>
                    </g>
                  );
                })}

                {/* Moving vehicle marker */}
                <g transform={`translate(${markerPos.x}, ${markerPos.y})`} filter="url(#movia-glow)">
                  <circle r="20" fill={activeColor} opacity="0.2" className="journey-pulse-ring" />
                  <circle r="13" fill={activeColor} stroke="#ffffff" strokeWidth="3.5" />
                  <circle r="3.5" fill="#ffffff" />
                </g>
              </svg>
            </div>

            {/* Active leg status overlay card */}
            <div className="journey-now-card" aria-live="polite">
              <div className="journey-now-badge" style={{ color: activeColor, backgroundColor: `${activeColor}15` }}>
                <ModeGlyph mode={activeStop.mode} size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="journey-now-title">
                  {activeStop.name} <span>· {activeStop.action}</span>
                </div>
                <p className="journey-now-copy">{activeStop.copy}</p>
              </div>
            </div>

            {/* Video-style transport bar */}
            <div className="journey-controls">
              <button
                type="button"
                className="journey-ctrl-btn"
                onClick={togglePlay}
                aria-label={playing ? 'Metti in pausa anteprima itinerario' : 'Riproduci anteprima itinerario'}
              >
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <button
                type="button"
                className="journey-ctrl-btn journey-ctrl-ghost"
                onClick={restart}
                aria-label="Ricomincia anteprima itinerario"
              >
                <RotateCcw size={15} />
              </button>
              <div className="journey-scrub-wrap">
                <input
                  type="range"
                  min={0}
                  max={1000}
                  value={Math.round(progress * 1000)}
                  aria-label="Posizione nell'itinerario"
                  className="journey-scrub"
                  onChange={(e) => {
                    const val = Number(e.target.value) / 1000;
                    setProgress(val);
                  }}
                />
                <div className="journey-scrub-ticks" aria-hidden="true">
                  {stops.map((st, i) => {
                    const pct = stops.length > 1 ? (i / (stops.length - 1)) * 100 : 0;
                    return <span key={st.name} style={{ left: `${pct}%` }} />;
                  })}
                </div>
              </div>
              <span className="journey-timecode">
                {formatElapsed(elapsedMin)} / {formatElapsed(durationMin)}
              </span>
            </div>
          </div>

          {/* Right: Synchronized clickable step list */}
          <ol className="journey-steps" style={{ ['--progress' as string]: String(progress) }}>
            {stops.map(({ name, time, action, copy, line, mode }, i) => {
              const isActive = activeStepIdx === i;
              const isPassed = progress >= (stops.length > 1 ? i / (stops.length - 1) : 1);
              return (
                <li
                  key={name}
                  className={`journey-step${isActive ? ' is-active' : ''}${isPassed ? ' is-passed' : ''}`}
                  aria-current={isActive ? 'step' : undefined}
                >
                  <button
                    type="button"
                    className="journey-step-btn"
                    onClick={() => seekToStep(i)}
                  >
                    <span
                      className="journey-step-dot"
                      style={isActive || isPassed ? { borderColor: MODE_COLORS[mode], backgroundColor: isActive ? MODE_COLORS[mode] : '#fff' } : undefined}
                      aria-hidden="true"
                    />
                    <span className="journey-step-meta">
                      <time>{time}</time>
                      <span>{action}</span>
                    </span>
                    <span className="journey-step-title">{name}</span>
                    <span className="journey-step-desc">
                      <b>{line}.</b> {copy}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}

const network = [
  {
    color: '#d92332',
    name: 'Rossa',
    path: 'M25 170 H175 L235 235 L300 300 H480 L585 195 V35',
    changes: 'A Cadorna trovi la M2, a Duomo la M3 e a San Babila la M4.',
  },
  {
    color: '#008459',
    name: 'Verde',
    path: 'M115 485 V355 L235 235 V155 L300 90 H490 L570 10',
    changes: 'A Cadorna trovi la M1, a Garibaldi la M5 e a Centrale la M3.',
  },
  {
    color: '#efad00',
    name: 'Gialla',
    path: 'M275 15 H365 L440 90 V160 L350 250 V350 L490 490',
    changes: 'A Centrale trovi la M2 e a Duomo la M1.',
  },
  {
    color: '#1959ee',
    name: 'Blu',
    path: 'M10 450 L110 350 H315 L365 400 H450 V280 L510 220 H635',
    changes: 'A Sant’Ambrogio trovi la M2 e a San Babila la M1.',
  },
  {
    color: '#9961c9',
    name: 'Lilla',
    path: 'M10 265 H85 L175 170 H270 L350 90 V10',
    changes: 'A Lotto trovi la M1, a Garibaldi la M2.',
  },
];
const junctions: [number, number, string, number[], number, number][] = [
  [235, 235, 'Cadorna', [0, 1], -105, 8],
  [350, 300, 'Duomo', [0, 2], -71, 30],
  [450, 300, 'San Babila', [0, 3], 20, 32],
  [350, 90, 'Garibaldi', [1, 4], -110, -22],
  [440, 90, 'Centrale', [1, 2], 15, 36],
  [120, 350, 'Sant’Ambrogio', [1, 3], 15, 38],
  [175, 170, 'Lotto', [0, 4], -55, -22],
];

export function Network() {
  const [active, set] = useState(0);
  const diagram = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const map = diagram.current!;
      gsap
        .timeline({ scrollTrigger: { trigger: map, start: 'top 80%', once: true } })
        .from(map.querySelectorAll('path:not(.highlight)'), {
          strokeDasharray: 1,
          strokeDashoffset: 1,
          duration: 0.8,
          stagger: 0.09,
        })
        .from(
          map.querySelectorAll('circle'),
          { scale: 0, transformOrigin: 'center', stagger: 0.07, ease: 'back.out(2)' },
          0.35,
        );
    });
    return () => media.revert();
  }, []);
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(
        diagram.current!.querySelector('.highlight'),
        { strokeDashoffset: 1 },
        { strokeDashoffset: 0, duration: 0.75, ease: 'power2.out' },
      );
    });
    return () => media.revert();
  }, [active]);
  return (
    <section className="wrap section network" id="metro">
      <div>
        <span className="label">
          <TrainFront size={18} />
          Metropolitana
        </span>
        <h2>Dove si cambia?</h2>
        <p>Scegli una linea per vedere i principali punti di scambio a Milano.</p>
        <div className="lines">
          {network.map(({ color, name }, i) => (
            <button
              key={name}
              aria-label={`M${i + 1} ${name}`}
              aria-pressed={active === i}
              style={{ background: color }}
              onClick={() => set(i)}
            >
              M{i + 1}
            </button>
          ))}
        </div>
        <p aria-live="polite">
          <b>
            M{active + 1} · {network[active].name}
          </b>
          <br />
          {network[active].changes}
        </p>
      </div>
      <svg
        ref={diagram}
        viewBox="-10 -10 665 525"
        role="img"
        aria-label={`Schema semplificato degli interscambi della linea ${network[active].name}`}
      >
        {network.map(({ color, path }, i) => (
          <path
            key={color}
            pathLength="1"
            stroke={color}
            opacity={i === active ? 0.25 : 0.16}
            d={path}
            onClick={() => set(i)}
          />
        ))}
        <path
          className="highlight"
          stroke={network[active].color}
          pathLength="1"
          strokeDasharray="1"
          d={network[active].path}
        />
        {junctions.map(([x, y, name, ids, dx, dy]) => (
          <g
            key={name}
            transform={`translate(${x} ${y})`}
            opacity={ids.includes(active) ? 1 : 0.42}
          >
            <circle r="11" fill="white" stroke="#111" strokeWidth="5" />
            <text x={dx} y={dy}>
              {name}
            </text>
          </g>
        ))}
      </svg>
    </section>
  );
}
