import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Radio } from 'lucide-react';

export interface LiveArrivalRow {
  line: string;
  name: string;
  color: string;
  stopId?: string;
  stop: string;
  dir: string;
  time: number | null;
  isLive: boolean;
  liveVehiclesCount?: number;
}

export function Arrivals({
  lines,
  loading,
  show,
}: {
  lines: LiveArrivalRow[];
  loading?: boolean;
  show: (row: LiveArrivalRow) => void;
}) {
  const anyLive = lines.some((l) => l.isLive);

  return (
    <section className="section wrap departures">
      <span className="label">
        <span className={anyLive ? 'arrival-live-dot' : 'arrival-idle-dot'} aria-hidden="true" />
        <Radio size={17} />
        {anyLive ? 'Arrivi live · GTT Torino' : 'Arrivi · GTT Torino'}
      </span>
      <h2>Il prossimo passa tra…</h2>
      {lines.map((row) => {
        const displayText =
          row.time === null
            ? '-- MIN'
            : row.time === 0
              ? 'ORA   '
              : `${String(Math.min(99, row.time)).padStart(2, '0')} MIN`;
        const accessibleTime =
          row.time === null
            ? 'orario in caricamento'
            : row.time === 0
              ? 'in arrivo ora'
              : `tra ${row.time} minuti`;

        return (
          <button
            key={row.line}
            type="button"
            onClick={() => show(row)}
            aria-label={`${row.name} verso ${row.dir}, ${row.stop}, ${accessibleTime}. Apri orari`}
          >
            <b style={{ color: row.color }}>{row.name}</b>
            <span className="stop-name">
              {row.stop}
              <small className="arrival-sub">
                <span>{row.dir ? `Direzione ${row.dir}` : 'GTT Torino'}</span>
                {row.isLive ? (
                  <span className="arrival-live-pill">Live</span>
                ) : loading ? (
                  <span className="arrival-sched-pill">Carico…</span>
                ) : row.time !== null ? (
                  <span className="arrival-sched-pill">Orario</span>
                ) : null}
              </small>
            </span>
            <span className="flaps" aria-hidden="true">
              {displayText.split('').map((c, j) =>
                c === ' ' ? (
                  <span className="flap-spacer" key={j} />
                ) : (
                  <span className="flap" key={`${j}-${c}`}>
                    {c}
                  </span>
                ),
              )}
            </span>
            <ArrowUpRight />
          </button>
        );
      })}
    </section>
  );
}

export function Doors({ open }: { open: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setOpened(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setOpened(true);
          io.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section
      ref={ref}
      className={`doors section${opened ? ' is-open' : ''}`}
      onClick={() => {
        if (!opened) setOpened(true);
      }}
    >
      <h2>Si parte?</h2>
      <button type="button" className="primary" onClick={open}>
        Apri la mappa <ArrowUpRight size={19} />
      </button>
      <div aria-hidden="true" className="door door-left">
        <div />
      </div>
      <div aria-hidden="true" className="door door-right">
        <div />
      </div>
    </section>
  );
}
