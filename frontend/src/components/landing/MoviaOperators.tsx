import { useState } from 'react';

const logos = [
  ['atm.webp', 'ATM Milano'],
  ['trenitalia.svg', 'Trenitalia'],
  ['italo.svg', 'Italo'],
  ['gtt.webp', 'GTT Torino'],
  ['flixbus.svg', 'FlixBus'],
  ['atac.webp', 'ATAC Roma'],
  ['trenord.svg', 'Trenord'],
  ['anm.svg', 'ANM Napoli'],
  ['tper.svg', 'TPER'],
];

export default function MoviaOperators() {
  const [paused, setPaused] = useState(false);
  return (
    <section id="operatori" aria-label="Aziende di trasporto in Italia" className="operators">
      <button
        type="button"
        aria-label={paused ? 'Riprendi scorrimento loghi' : 'Ferma scorrimento loghi'}
        aria-pressed={paused}
        onClick={() => setPaused(!paused)}
      >
        <span className="logo-belt">
          {[0, 1].map((copy) => (
            <span key={copy} aria-hidden={copy === 1}>
              {logos.map(([file, name]) => (
                <img key={name} src={`/operators/${file}`} alt={name} />
              ))}
            </span>
          ))}
        </span>
      </button>
    </section>
  );
}
