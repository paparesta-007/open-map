import { useLayoutEffect, useRef } from 'react';
import gsap from 'gsap';
import { ArrowUpRight, Radio } from 'lucide-react';

export function Arrivals({
  lines,
  show,
}: {
  lines: { name: string; dir: string; stop: string; time: number; color: string }[];
  show: (i: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from(ref.current!.querySelectorAll('.flap'), {
        scrollTrigger: {
          trigger: ref.current,
          start: 'top 77%',
          toggleActions: 'play none none reset',
        },
        rotateX: -95,
        transformOrigin: '50% 50%',
        duration: 0.56,
        stagger: 0.022,
        ease: 'back.out(1.4)',
      });
    });
    return () => media.revert();
  }, []);
  return (
    <section className="section wrap departures" ref={ref}>
      <span className="label">
        <Radio size={18} />
        Arrivi · Dati simulati
      </span>
      <h2>Il prossimo passa tra…</h2>
      {lines.map(({ name, dir, stop, time, color }, i) => (
        <button
          key={name}
          onClick={() => show(i)}
          aria-label={`${name} verso ${dir}, ${stop} tra ${time} minuti. Apri mappa`}
        >
          <b style={{ color }}>{name}</b>
          <span className="stop-name">
            {stop}
            <small>Direzione {dir}</small>
          </span>
          <span className="flaps" aria-hidden>
            {`${String(time).padStart(2, '0')} MIN`.split('').map((c, j) =>
              c === ' ' ? (
                <span key={j} />
              ) : (
                <span className="flap" key={j}>
                  {c}
                </span>
              ),
            )}
          </span>
          <ArrowUpRight />
        </button>
      ))}
    </section>
  );
}

export function Doors({ open }: { open: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const scene = ref.current!;
      gsap
        .timeline({
          scrollTrigger: {
            trigger: scene,
            start: () =>
              scene.offsetHeight > window.innerHeight ? 'center center' : 'bottom bottom',
            toggleActions: 'play none none reverse',
          },
        })
        .to(
          scene.querySelectorAll('.door'),
          {
            xPercent: (i) => (i ? 101 : -101),
            duration: 1.3,
            ease: 'power3.inOut',
          },
          0.55,
        );
    });
    return () => media.revert();
  }, []);
  return (
    <section ref={ref} className="doors section">
      <h2>Si parte?</h2>
      <button className="primary" onClick={open}>
        Apri la mappa <ArrowUpRight size={19} />
      </button>
      {[0, 1].map((i) => (
        <div key={i} aria-hidden className="door">
          <div />
        </div>
      ))}
    </section>
  );
}
