import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, TrainFront, MapPin, Clock3, ChevronDown } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

const start = {
  name: 'Torino Lingotto',
  line: 'Metro',
  image: 'metro',
  time: '07:30',
  action: 'Partenza',
  copy: 'Entra alla fermata Lingotto e prendi la metro in direzione Fermi. Scendi a Porta Susa alle 07:45.',
};
const train = {
  name: 'Torino Porta Susa',
  line: 'Frecciarossa',
  image: 'frecciarossa',
  time: '08:05',
  action: '20 min per il cambio',
  copy: 'Segui le indicazioni per i treni, controlla il binario e sali sul Frecciarossa per Modena. Arrivo alle 10:35.',
};
const journeys = [
  {
    to: 'Maranello',
    duration: '4 h 15 min',
    stops: [
      start,
      train,
      {
        name: 'Modena',
        line: 'Pullman',
        image: 'coach',
        time: '11:00',
        action: '25 min per il cambio',
        copy: 'Esci dalla stazione e raggiungi la fermata dei pullman. Cerca la corsa per Maranello e sali a bordo.',
      },
      {
        name: 'Maranello',
        line: 'Pullman',
        image: 'coach',
        time: '11:45',
        action: 'Arrivo',
        copy: 'Scendi al terminal di Maranello. Da qui puoi proseguire a piedi verso il centro.',
      },
    ],
  },
  {
    to: 'Modena',
    duration: '3 h 05 min',
    stops: [
      start,
      train,
      {
        name: 'Modena',
        line: 'Frecciarossa',
        image: 'frecciarossa',
        time: '10:35',
        action: 'Arrivo',
        copy: 'Scendi dal treno e segui le indicazioni per l’uscita verso piazza Dante.',
      },
    ],
  },
  {
    to: 'Milano Duomo',
    duration: '1 h 55 min',
    stops: [
      start,
      {
        ...train,
        copy: 'Raggiungi i binari dell’alta velocità e prendi il Frecciarossa per Milano Centrale. Arrivo alle 09:05.',
      },
      {
        name: 'Milano Centrale',
        line: 'Metro',
        image: 'metro',
        time: '09:15',
        action: '10 min per il cambio',
        copy: 'Segui le indicazioni per la linea gialla e sali sul treno in direzione San Donato.',
      },
      {
        name: 'Duomo',
        line: 'Metro',
        image: 'metro',
        time: '09:25',
        action: 'Arrivo',
        copy: 'Scendi a Duomo e segui l’uscita per piazza del Duomo.',
      },
    ],
  },
  {
    to: 'Bologna Centrale',
    duration: '2 h 55 min',
    stops: [
      start,
      {
        ...train,
        copy: 'Controlla il binario sul tabellone e sali sul Frecciarossa diretto a Bologna Centrale.',
      },
      {
        name: 'Bologna Centrale',
        line: 'Frecciarossa',
        image: 'frecciarossa',
        time: '10:25',
        action: 'Arrivo',
        copy: 'Segui le indicazioni per piazza delle Medaglie d’Oro per uscire verso il centro.',
      },
    ],
  },
];

export default function MoviaJourney() {
  const [index, choose] = useState(0);
  const [selectOpen, setSelectOpen] = useState(false);
  const selectWrapRef = useRef<HTMLDivElement>(null);
  const { stops, duration } = journeys[index];
  const route = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    if (!selectOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (selectWrapRef.current && !selectWrapRef.current.contains(e.target as Node)) {
        setSelectOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [selectOpen]);

  useLayoutEffect(() => {
    const list = route.current!;
    list.style.setProperty('--progress', '0');
    const trigger = ScrollTrigger.create({
      trigger: list,
      start: 'top 55%',
      end: 'bottom 55%',
      onUpdate: ({ progress }) => {
        list.style.setProperty('--progress', String(progress));
        setCurrent(Math.round(progress * (stops.length - 1)));
      },
    });
    ScrollTrigger.refresh();
    return () => trigger.kill();
  }, [stops]);
  const stop = stops[current];
  return (
    <section id="viaggio" className="journey section">
      <div className="wrap">
        <span className="label">
          <MapPin size={18} /> Viaggio dal finestrino
        </span>
        <h2>Dove vuoi andare?</h2>
      </div>
      <div className="route-layout wrap">
        <div className="window-scene">
          {/* Keep Partenza / Destinazione / Summary sticky WITH the vehicle scene */}
          <div className="w-full mb-4">
            <div className="route-select !gap-4">
              <div>
                <small>Partenza</small>
                <span className="block text-[clamp(18px,1.6vw,26px)] font-bold tracking-[-0.03em]">
                  Torino Lingotto
                </span>
              </div>
              <ArrowRight aria-hidden="true" className="!h-5 !w-5 shrink-0" />
              <div ref={selectWrapRef} className="relative">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={selectOpen}
                  onClick={() => setSelectOpen((o) => !o)}
                  className="flex min-w-[185px] items-center justify-between gap-3 rounded-2xl bg-[#eff5ff] px-4 py-2.5 text-left text-[#1959ee] hover:bg-[#e3eeff] cursor-pointer"
                >
                  <span>
                    <small className="!m-0 block text-[12px] font-medium text-[#56585e]">
                      Destinazione
                    </small>
                    <span className="block text-[clamp(18px,1.6vw,26px)] font-bold tracking-[-0.03em] leading-tight">
                      {journeys[index].to}
                    </span>
                  </span>
                  <ChevronDown
                    size={20}
                    className={`shrink-0 transition-transform duration-200 ${selectOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {selectOpen && (
                  <div
                    role="listbox"
                    aria-label="Scegli destinazione"
                    className="absolute left-0 top-[calc(100%+8px)] z-50 min-w-[248px] overflow-hidden rounded-2xl border border-[#e5e7eb] bg-white p-1.5 shadow-[0_14px_38px_rgba(15,23,42,0.14)]"
                  >
                    {journeys.map((j, i) => {
                      const active = i === index;
                      const changes = j.stops.length === 3 ? '1 cambio' : '2 cambi';
                      return (
                        <button
                          key={j.to}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            choose(i);
                            setCurrent(0);
                            setSelectOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left cursor-pointer ${
                            active
                              ? 'bg-[#eff5ff] text-[#1959ee]'
                              : 'text-[#111] hover:bg-black/[0.04]'
                          }`}
                        >
                          <span>
                            <span className="block text-[15px] font-semibold leading-tight">
                              {j.to}
                            </span>
                            <span className="mt-0.5 block text-[12px] font-medium text-[#56585e]">
                              {j.duration} · {changes}
                            </span>
                          </span>
                          {active && <Check size={16} className="shrink-0 text-[#1959ee]" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            <div className="trip-summary !mt-3 !text-[14px]" aria-live="polite">
              <Clock3 size={15} />
              {duration} · {stops.length === 3 ? '1 cambio' : '2 cambi'}
              <span>Itinerario e orari dimostrativi</span>
            </div>
          </div>

          <div className="relative flex w-full flex-1 flex-col items-center justify-end min-h-[260px] overflow-hidden rounded-3xl border border-[#e8e8e8] pb-3">
            <img
              key={`bg-${stop.image}`}
              src={
                stop.image === 'metro'
                  ? '/vehicles/bg_metro.jpg'
                  : stop.image === 'frecciarossa'
                    ? '/vehicles/bg_rail.jpg'
                    : '/vehicles/bg_highway.jpg'
              }
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover object-bottom opacity-70"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/25 via-transparent to-white/60"
            />
            <img
              key={stop.line}
              className="ride relative z-[1] mb-[-4px]"
              src={`/${stop.image}.webp`}
              alt={stop.line}
            />
            <div className="destination relative z-[2] rounded-full bg-white/92 px-3 py-1 shadow-sm">
              <b>{stop.line}</b>
              <span key={stop.name}>{stop.name}</span>
            </div>
          </div>
        </div>
        <div ref={route} className="itinerary">
          <div className="track-bar" aria-hidden="true">
            <span />
            <i>
              <MapPin size={22} />
            </i>
          </div>
          <ol>
            {stops.map(({ name, time, action, copy, line }, i) => (
              <li key={name} aria-current={current === i ? 'step' : undefined}>
                <div className="station-copy">
                  <span className="leg">
                    <time>{time}</time>
                    {action}
                  </span>
                  <h3>{name}</h3>
                  <p>
                    <b>{line}.</b> {copy}
                  </p>
                </div>
              </li>
            ))}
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
