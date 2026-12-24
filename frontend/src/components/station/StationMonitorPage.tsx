import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Clock3,
  Info,
  MapPin,
  RefreshCw,
  Search,
  TrainFront,
  X,
} from 'lucide-react';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';

interface RfiStationEntry {
  id: number;
  name: string;
}

interface RfiTrainStop {
  stazione: string;
  orario: string | null;
}

interface RfiTrainEntry {
  vettore: string;
  categoria: string;
  numero: string;
  destinazione: string;
  orario: string;
  ritardo: string | null;
  binario: string | null;
  inPartenza: boolean;
  fermate: RfiTrainStop[];
  note: string | null;
}

interface RfiBoardResult {
  placeId: number;
  stationName: string;
  arrivals: boolean;
  updatedAt: string | null;
  fetchedAt: number;
  avvisi?: string[];
  count: number;
  trains: RfiTrainEntry[];
}

interface StationMonitorPageProps {
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}

const CLIENT_BOARD_TTL_MS = 20_000;
const AUTO_REFRESH_MS = 30_000;
const MAX_CLIENT_BOARD_CACHE = 12;
const SEARCH_DEBOUNCE_MS = 500;

function getInitialStationFromUrl(): { placeId: number | null; arrivals: boolean } {
  const pathMatch = /^\/stazione\/(\d+)/.exec(window.location.pathname);
  const sp = new URLSearchParams(window.location.search);
  const qId = Number(sp.get('placeId') ?? sp.get('id'));
  const placeId = pathMatch
    ? Number(pathMatch[1])
    : Number.isInteger(qId) && qId > 0
      ? qId
      : null;
  const arr = sp.get('arrivals') === 'true' || sp.get('arrivals') === '1' || sp.get('arrivi') === '1';
  return { placeId, arrivals: arr };
}

function getOperatorLogo(vettore: string, categoria: string): { src: string; alt: string } | null {
  const vet = vettore.toUpperCase();
  const cat = categoria.toUpperCase();
  if (vet.includes('ITALO')) return { src: '/icons/operators/italo.png', alt: 'Italo' };
  if (vet.includes('TRENORD')) return { src: '/icons/operators/trenord.png', alt: 'Trenord' };
  if (vet.includes('FRECCIAROSSA') || cat === 'FR') {
    return { src: '/icons/operators/frecciarossa.png', alt: 'Frecciarossa' };
  }
  if (vet.includes('SNCF') || cat === 'TGV') return { src: '/icons/operators/sncf.png', alt: 'SNCF' };
  if (vet.includes('OUIGO')) return { src: '/icons/operators/ouigo.png', alt: 'OUIGO' };
  if (vet.includes('LYRIA')) return { src: '/icons/operators/lyria.png', alt: 'Lyria' };
  if (vet.includes('OBB') || vet.includes('ÖBB')) return { src: '/icons/operators/obb.png', alt: 'ÖBB' };
  if (vet.includes('SBB') || vet.includes('CFF') || vet.includes('FFS')) {
    return { src: '/icons/operators/sbb.png', alt: 'SBB' };
  }
  if (vet.includes('DB') || vet.includes('DEUTSCHE')) return { src: '/icons/operators/db.png', alt: 'DB' };
  if (cat === 'IC' || cat === 'ICN') return { src: '/icons/operators/intercity.png', alt: 'Intercity' };
  if (vet.includes('TRENITALIA')) return { src: '/icons/operators/trenitalia.png', alt: 'Trenitalia' };
  if (cat === 'REG' || cat === 'RV' || cat === 'RE') {
    return { src: '/icons/operators/regionale.png', alt: 'Regionale' };
  }
  return null;
}

function getCategoryStyle(categoria: string, vettore: string): { bg: string; text: string; label: string } {
  const cat = categoria.toUpperCase();
  const vet = vettore.toUpperCase();
  if (vet.includes('ITALO') || cat.includes('ALTA VELOCITA')) {
    return { bg: 'bg-[#8f1024]', text: 'text-white', label: vet.includes('ITALO') ? 'AV ITALO' : cat || 'AV' };
  }
  if (cat === 'FR' || vet.includes('FRECCIAROSSA')) {
    return { bg: 'bg-[#c8102e]', text: 'text-white', label: 'FR' };
  }
  if (cat === 'FA') return { bg: 'bg-[#475569]', text: 'text-white', label: 'FA' };
  if (cat === 'FB') return { bg: 'bg-[#0f172a]', text: 'text-white', label: 'FB' };
  if (cat === 'IC' || cat === 'ICN' || cat === 'EC' || cat === 'EN') {
    return { bg: 'bg-[#1d4ed8]', text: 'text-white', label: cat };
  }
  if (cat.startsWith('S') || cat.startsWith('FM')) {
    return { bg: 'bg-[#0d9488]', text: 'text-white', label: cat };
  }
  if (cat === 'RV' || cat === 'RE') {
    return { bg: 'bg-[#1959ee]', text: 'text-white', label: cat };
  }
  return { bg: 'bg-[#334155]', text: 'text-white', label: cat || 'REG' };
}

function parseDelayMinutes(ritardo: string | null): number | null {
  if (!ritardo) return null;
  const m = ritardo.match(/(-?\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export function StationMonitorPage({ onNavigate }: StationMonitorPageProps) {
  const initial = useMemo(() => getInitialStationFromUrl(), []);
  const [selectedPlaceId, setSelectedPlaceId] = useState<number | null>(initial.placeId);
  const [arrivals, setArrivals] = useState<boolean>(initial.arrivals);

  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<RfiStationEntry[]>([]);
  const [featuredStations, setFeaturedStations] = useState<RfiStationEntry[]>([]);
  const [totalStations, setTotalStations] = useState<number | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);

  const [board, setBoard] = useState<RfiBoardResult | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [trainFilter, setTrainFilter] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const boardCacheRef = useRef<Map<string, RfiBoardResult>>(new Map());
  const searchAbortRef = useRef<AbortController | null>(null);
  const boardAbortRef = useRef<AbortController | null>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  // Load featured stations once on mount
  useEffect(() => {
    const ac = new AbortController();
    fetch(`${API_HTTP_BASE}/api/rfi/stations?limit=12`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: { total: number; stations: RfiStationEntry[] }) => {
        setFeaturedStations(data.stations || []);
        if (typeof data.total === 'number') setTotalStations(data.total);
      })
      .catch(() => {
        setFeaturedStations([
          { id: 2876, name: 'TORINO PORTA NUOVA' },
          { id: 3163, name: 'TORINO PORTA SUSA' },
          { id: 2855, name: 'TORINO LINGOTTO' },
          { id: 1728, name: 'MILANO CENTRALE' },
          { id: 1715, name: 'MILANO PORTA GARIBALDI' },
          { id: 2417, name: 'ROMA TERMINI' },
          { id: 467, name: 'BOLOGNA CENTRALE' },
        ]);
      });
    return () => ac.abort();
  }, []);

  // Debounced station autocomplete (0.5s)
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions(featuredStations);
      setSearchLoading(false);
      return;
    }

    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      fetch(
        `${API_HTTP_BASE}/api/rfi/stations?q=${encodeURIComponent(trimmed)}&limit=24`,
        { signal: ac.signal },
      )
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data: { total: number; stations: RfiStationEntry[] }) => {
          setSuggestions(data.stations || []);
          if (typeof data.total === 'number') setTotalStations(data.total);
          setActiveIdx(-1);
        })
        .catch((err) => {
          if (err?.name !== 'AbortError') setSuggestions([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setSearchLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [query, featuredStations]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, []);

  const fetchBoard = useCallback(async (placeId: number, isArrivals: boolean, force = false) => {
    const cacheKey = `${placeId}:${isArrivals ? '1' : '0'}`;
    const cached = boardCacheRef.current.get(cacheKey);
    if (!force && cached && Date.now() - cached.fetchedAt < CLIENT_BOARD_TTL_MS) {
      setBoard(cached);
      setBoardError(null);
      setBoardLoading(false);
      return;
    }

    boardAbortRef.current?.abort();
    const ac = new AbortController();
    boardAbortRef.current = ac;
    setBoardLoading(true);
    setBoardError(null);

    try {
      const refreshParam = force ? '&refresh=1' : '';
      const res = await fetch(
        `${API_HTTP_BASE}/api/rfi/monitor?placeId=${placeId}&arrivals=${isArrivals ? 'true' : 'false'}${refreshParam}`,
        { signal: ac.signal },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Errore server (${res.status})`);
      }
      const data: RfiBoardResult = await res.json();
      const cache = boardCacheRef.current;
      if (cache.has(cacheKey)) cache.delete(cacheKey);
      cache.set(cacheKey, data);
      while (cache.size > MAX_CLIENT_BOARD_CACHE) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      setBoard(data);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setBoardError(err instanceof Error ? err.message : 'Impossibile caricare il tabellone');
    } finally {
      if (!ac.signal.aborted) setBoardLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedPlaceId) return;
    fetchBoard(selectedPlaceId, arrivals);

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchBoard(selectedPlaceId, arrivals, true);
      }
    }, AUTO_REFRESH_MS);

    return () => window.clearInterval(interval);
  }, [selectedPlaceId, arrivals, fetchBoard]);

  useEffect(() => {
    if (!selectedPlaceId) return;
    const sp = new URLSearchParams();
    sp.set('placeId', String(selectedPlaceId));
    if (arrivals) sp.set('arrivals', '1');
    const nextUrl = `/stazione?${sp.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.replaceState({}, '', nextUrl);
    }
  }, [selectedPlaceId, arrivals]);

  useEffect(() => {
    if (board?.stationName) {
      document.title = `${board.stationName} · Tabellone Live | Movia`;
    } else {
      document.title = 'Stazioni Live · Movia';
    }
  }, [board?.stationName]);

  const selectStation = (station: RfiStationEntry) => {
    setSelectedPlaceId(station.id);
    setQuery(station.name);
    setDropdownOpen(false);
    setExpandedKey(null);
    setTrainFilter('');
  };

  const resetToSearch = () => {
    setSelectedPlaceId(null);
    setBoard(null);
    setBoardError(null);
    setQuery('');
    setTrainFilter('');
    setExpandedKey(null);
    window.history.replaceState({}, '', '/stazione');
  };

  const filteredTrains = useMemo(() => {
    const list = board?.trains || [];
    const q = trainFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (t) =>
        t.numero.toLowerCase().includes(q) ||
        t.destinazione.toLowerCase().includes(q) ||
        t.categoria.toLowerCase().includes(q) ||
        t.vettore.toLowerCase().includes(q) ||
        t.fermate.some((f) => f.stazione.toLowerCase().includes(q)),
    );
  }, [board?.trains, trainFilter]);

  return (
    <div
      className="h-dvh w-full overflow-y-auto bg-white text-[#121212]"
      style={{ fontFamily: "'Manrope Variable', 'Inter Variable', 'Plus Jakarta Sans', system-ui, sans-serif" }}
    >
      {/* Movia-style top bar */}
      <header className="sticky top-0 z-30 border-b border-[#e8e8e8] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-4 py-3.5 sm:px-8">
          <div className="flex items-center gap-6 min-w-0">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="inline-flex items-center gap-2 text-[26px] font-extrabold tracking-[-0.06em] text-[#121212] shrink-0"
            >
              <svg width="36" height="30" viewBox="0 0 42 36" fill="none" aria-hidden>
                <path
                  d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
                  stroke="#1959ee"
                  strokeWidth="6.5"
                  strokeLinecap="round"
                />
              </svg>
              <span>Movia</span>
            </a>
            <nav className="hidden md:flex items-center gap-6 text-[14px] font-semibold text-[#56585e]">
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/');
                }}
                className="hover:text-[#121212] transition-colors"
              >
                Home
              </a>
              <span className="text-[#1959ee] font-bold">Stazioni Live</span>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {selectedPlaceId !== null && (
              <button
                type="button"
                onClick={resetToSearch}
                className="inline-flex items-center gap-1.5 rounded-[11px] border border-[#e8e8e8] bg-white px-3.5 py-2 text-[13px] font-semibold text-[#121212] hover:border-[#1959ee]/40 hover:text-[#1959ee] transition-colors cursor-pointer"
              >
                <ArrowLeft size={15} />
                <span className="hidden sm:inline">Cambia stazione</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('/map')}
              className="inline-flex items-center gap-2 rounded-[11px] bg-[#121212] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#1959ee] transition-colors cursor-pointer"
            >
              Apri mappa
              <ArrowUpRight size={16} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-8 sm:py-8">
        {/* Search block */}
        <section
          className={
            selectedPlaceId === null
              ? 'mx-auto max-w-3xl pt-6 pb-10 sm:pt-14'
              : 'mb-6'
          }
        >
          {selectedPlaceId === null && (
            <div className="mb-8 text-center">
              <span className="inline-flex items-center gap-2 rounded-full border border-[#1959ee]/20 bg-[#eff5ff] px-3.5 py-1.5 text-[13px] font-bold text-[#1959ee]">
                <span className="h-2 w-2 rounded-full bg-[#1959ee] animate-pulse" />
                Tabelloni RFI in diretta · {totalStations ? `${totalStations.toLocaleString('it-IT')} stazioni` : 'Tutta Italia'}
              </span>
              <h1 className="mt-4 text-[34px] sm:text-[52px] font-extrabold tracking-[-0.045em] leading-[1.03] text-[#121212]">
                Partenze e arrivi{' '}
                <span className="text-[#1959ee]">in tempo reale.</span>
              </h1>
              <p className="mt-3 text-[16px] sm:text-[18px] text-[#56585e]">
                Cerca qualsiasi stazione italiana per vedere binari, ritardi, avvisi e fermate successive di Trenitalia, Italo e Trenord.
              </p>
            </div>
          )}

          <div ref={searchBoxRef} className="relative">
            <div className="flex items-center gap-3 rounded-2xl border border-[#e8e8e8] bg-[#f8fafc] px-4 py-3.5 focus-within:border-[#1959ee] focus-within:bg-white focus-within:ring-4 focus-within:ring-[#1959ee]/10 transition-all">
              <Search size={19} className="shrink-0 text-[#56585e]" />
              <input
                type="text"
                value={query}
                onFocus={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (!dropdownOpen || suggestions.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.min(suggestions.length - 1, i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const pick = suggestions[activeIdx >= 0 ? activeIdx : 0];
                    if (pick) selectStation(pick);
                  } else if (e.key === 'Escape') {
                    setDropdownOpen(false);
                  }
                }}
                placeholder="Cerca stazione (es. Torino Porta Nuova, Milano Porta Garibaldi, Roma Termini...)"
                aria-label="Cerca stazione ferroviaria"
                className="w-full bg-transparent text-[15px] sm:text-[16px] font-semibold text-[#121212] placeholder:text-[#8b909a] outline-none"
              />
              {searchLoading && (
                <RefreshCw size={16} className="shrink-0 animate-spin text-[#1959ee]" />
              )}
              {query && (
                <button
                  type="button"
                  aria-label="Svuota ricerca"
                  onClick={() => {
                    setQuery('');
                    setDropdownOpen(true);
                  }}
                  className="rounded-full p-1 text-[#56585e] hover:bg-black/5 cursor-pointer"
                >
                  <X size={16} />
                </button>
              )}
            </div>

            {dropdownOpen && suggestions.length > 0 && (
              <ul
                role="listbox"
                className="absolute left-0 right-0 z-40 mt-2 max-h-80 overflow-y-auto rounded-2xl border border-[#e8e8e8] bg-white p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.12)]"
              >
                {suggestions.map((s, idx) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => selectStation(s)}
                      className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-[14px] font-semibold transition-colors cursor-pointer ${
                        idx === activeIdx
                          ? 'bg-[#eff5ff] text-[#1959ee]'
                          : 'text-[#121212] hover:bg-[#f5f7fb]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <MapPin size={15} className="text-[#1959ee] shrink-0" />
                        {s.name}
                      </span>
                      <span className="text-[11px] font-mono text-[#8b909a]">#{s.id}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedPlaceId === null && featuredStations.length > 0 && (
            <div className="mt-6">
              <div className="mb-3 text-[12px] font-bold uppercase tracking-wider text-[#56585e]">
                Stazioni principali
              </div>
              <div className="flex flex-wrap gap-2.5">
                {featuredStations.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectStation(s)}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#e8e8e8] bg-white px-4 py-2.5 text-[13px] font-bold text-[#121212] hover:border-[#1959ee] hover:bg-[#eff5ff] hover:text-[#1959ee] transition-all cursor-pointer"
                  >
                    <TrainFront size={15} className="text-[#1959ee]" />
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Full-width live station board */}
        {selectedPlaceId !== null && (
          <section className="w-full rounded-3xl border border-[#e8e8e8] bg-white shadow-[0_6px_30px_rgba(15,23,42,0.04)] overflow-hidden">
            {/* Station header */}
            <div className="border-b border-[#e8e8e8] bg-white px-4 py-5 sm:px-7 sm:py-6">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ecfdf3] px-3 py-1 text-[11px] font-extrabold tracking-wide text-[#15803d]">
                      <span className="h-2 w-2 rounded-full bg-[#16a34a] animate-pulse" />
                      MONITOR LIVE RFI
                    </span>
                    {board?.updatedAt && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#56585e]">
                        <Clock3 size={14} />
                        Aggiornato {board.updatedAt}
                      </span>
                    )}
                  </div>
                  <h1 className="mt-2 text-[26px] sm:text-[36px] font-extrabold tracking-[-0.04em] leading-tight text-[#121212]">
                    {board?.stationName || 'Caricamento stazione...'}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex rounded-xl border border-[#e8e8e8] bg-[#f5f7fb] p-1">
                    <button
                      type="button"
                      onClick={() => setArrivals(false)}
                      className={`rounded-lg px-4 py-2 text-[13px] font-bold transition-all cursor-pointer ${
                        !arrivals
                          ? 'bg-[#1959ee] text-white shadow-xs'
                          : 'text-[#56585e] hover:text-[#121212]'
                      }`}
                    >
                      Partenze
                    </button>
                    <button
                      type="button"
                      onClick={() => setArrivals(true)}
                      className={`rounded-lg px-4 py-2 text-[13px] font-bold transition-all cursor-pointer ${
                        arrivals
                          ? 'bg-[#1959ee] text-white shadow-xs'
                          : 'text-[#56585e] hover:text-[#121212]'
                      }`}
                    >
                      Arrivi
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => fetchBoard(selectedPlaceId, arrivals, true)}
                    disabled={boardLoading}
                    aria-label="Aggiorna tabellone"
                    className="inline-flex items-center gap-2 rounded-xl border border-[#e8e8e8] bg-white px-4 py-2.5 text-[13px] font-bold text-[#121212] hover:border-[#1959ee]/40 hover:text-[#1959ee] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <RefreshCw size={15} className={boardLoading ? 'animate-spin text-[#1959ee]' : ''} />
                    <span>Aggiorna</span>
                  </button>
                </div>
              </div>

              {/* Yellow station alerts (Avvisi RFI) */}
              {board?.avvisi && board.avvisi.length > 0 && (
                <div className="mt-4 rounded-2xl border border-[#f5c400] bg-[#ffdf00] px-4 py-3 text-[#121212]">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[#121212]" />
                    <div className="space-y-1 text-[13px] font-bold leading-snug">
                      <div className="text-[11px] uppercase tracking-wider opacity-80">Avvisi di stazione</div>
                      {board.avvisi.map((msg, i) => (
                        <p key={i}>{msg}</p>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Filter bar */}
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative flex-1 max-w-lg">
                  <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8b909a]" />
                  <input
                    type="text"
                    value={trainFilter}
                    onChange={(e) => setTrainFilter(e.target.value)}
                    placeholder={`Filtra ${arrivals ? 'arrivi' : 'partenze'} per treno, fermata, destinazione o vettore...`}
                    className="w-full rounded-xl border border-[#e8e8e8] bg-[#f8fafc] py-2.5 pl-10 pr-9 text-[13px] font-semibold text-[#121212] placeholder:text-[#8b909a] focus:border-[#1959ee] focus:bg-white outline-none transition-colors"
                  />
                  {trainFilter && (
                    <button
                      type="button"
                      onClick={() => setTrainFilter('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8b909a] hover:text-[#121212] cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="text-[13px] font-semibold text-[#56585e]">
                  {board ? `${filteredTrains.length} di ${board.count} treni` : ''}
                </div>
              </div>
            </div>

            {boardError && (
              <div className="m-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-[14px] font-semibold text-red-700">
                {boardError}
              </div>
            )}

            {boardLoading && !board && (
              <div className="divide-y divide-[#e8e8e8] p-6">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="flex items-center justify-between py-4 animate-pulse">
                    <div className="flex items-center gap-4">
                      <div className="h-6 w-14 rounded-md bg-slate-200" />
                      <div className="h-7 w-24 rounded-md bg-slate-200" />
                      <div className="h-5 w-52 rounded-md bg-slate-200" />
                    </div>
                    <div className="h-8 w-14 rounded-lg bg-slate-200" />
                  </div>
                ))}
              </div>
            )}

            {!boardLoading && board && filteredTrains.length === 0 && (
              <div className="px-6 py-14 text-center text-[15px] font-medium text-[#56585e]">
                Nessun treno trovato per i filtri attuali.
              </div>
            )}

            {/* Full-width table header */}
            {filteredTrains.length > 0 && (
              <div className="hidden lg:grid lg:grid-cols-[88px_190px_250px_1fr_104px_88px_34px] items-center gap-4 border-b border-[#e8e8e8] bg-[#eef2f8] px-7 py-3 text-[11px] font-extrabold uppercase tracking-wider text-[#56585e]">
                <div>Orario</div>
                <div>Servizio & Treno</div>
                <div>{arrivals ? 'Provenienza' : 'Destinazione'}</div>
                <div>Informazioni & Fermate</div>
                <div className="text-right">Ritardo</div>
                <div className="text-center">Binario</div>
                <div />
              </div>
            )}

            {/* Alternating zebra rows */}
            <div className="divide-y divide-[#e8e8e8]">
              {filteredTrains.map((t, idx) => {
                const rowKey = `${t.numero}-${t.orario}-${idx}`;
                const isExpanded = expandedKey === rowKey;
                const cat = getCategoryStyle(t.categoria, t.vettore);
                const logo = getOperatorLogo(t.vettore, t.categoria);
                const delayMin = parseDelayMinutes(t.ritardo);
                const isCancelled = Boolean(t.ritardo && /cancell|soppr/i.test(t.ritardo));
                const hasDetails = t.fermate.length > 0 || Boolean(t.note);
                const zebraBg = isCancelled
                  ? 'bg-red-50/70'
                  : idx % 2 === 1
                    ? 'bg-[#f4f7fc]'
                    : 'bg-white';

                return (
                  <div key={rowKey} className={`${zebraBg} transition-colors hover:bg-[#eaf1ff]/65`}>
                    <button
                      type="button"
                      onClick={() => hasDetails && setExpandedKey(isExpanded ? null : rowKey)}
                      className={`w-full px-4 py-3.5 sm:px-7 text-left ${hasDetails ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex flex-col gap-2.5 lg:grid lg:grid-cols-[88px_190px_250px_1fr_104px_88px_34px] lg:items-center lg:gap-4">
                        {/* Orario */}
                        <div className="flex items-center justify-between lg:block">
                          <div className="flex items-center gap-2">
                            <span className="text-[18px] font-extrabold tabular-nums tracking-tight text-[#121212]">
                              {t.orario}
                            </span>
                            {t.inPartenza && (
                              <span
                                title={arrivals ? 'In arrivo' : 'In partenza'}
                                className="inline-block h-2.5 w-2.5 rounded-full bg-[#16a34a] animate-pulse"
                              />
                            )}
                          </div>
                          {/* Mobile Delay + Binario */}
                          <div className="flex items-center gap-2 lg:hidden">
                            {isCancelled ? (
                              <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                                Cancellato
                              </span>
                            ) : delayMin !== null && delayMin > 0 ? (
                              <span className="rounded-md bg-red-100 px-2 py-0.5 text-[12px] font-bold text-red-700 tabular-nums">
                                +{delayMin}&apos;
                              </span>
                            ) : t.ritardo ? (
                              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[12px] font-bold text-amber-800">
                                {t.ritardo}
                              </span>
                            ) : null}
                            <span
                              className={`inline-flex min-w-[54px] items-center justify-center rounded-lg px-2.5 py-1 text-[12px] font-extrabold tabular-nums ${
                                t.binario
                                  ? 'bg-[#121212] text-white'
                                  : 'border border-[#dcdcdc] bg-white text-[#8b909a]'
                              }`}
                            >
                              {t.binario ? `Bin. ${t.binario}` : 'Bin. —'}
                            </span>
                          </div>
                        </div>

                        {/* Servizio (logo + categoria + numero) */}
                        <div className="flex items-center gap-2.5 min-w-0">
                          {logo ? (
                            <img
                              src={logo.src}
                              alt={logo.alt}
                              className="h-6 w-6 shrink-0 rounded-md object-contain bg-white border border-black/[0.06] p-0.5"
                            />
                          ) : null}
                          <span
                            className={`inline-flex shrink-0 items-center justify-center rounded-lg px-2 py-0.5 text-[11px] font-extrabold tracking-wide ${cat.bg} ${cat.text}`}
                          >
                            {cat.label}
                          </span>
                          <span className="text-[15px] font-extrabold tabular-nums text-[#121212]">
                            {t.numero}
                          </span>
                          {!logo && t.vettore && (
                            <span className="truncate text-[11px] font-semibold uppercase text-[#56585e]">
                              {t.vettore}
                            </span>
                          )}
                        </div>

                        {/* Destinazione / Provenienza */}
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span
                            className={`truncate text-[15px] sm:text-[16px] font-extrabold tracking-tight ${
                              isCancelled ? 'line-through text-red-700/70' : 'text-[#121212]'
                            }`}
                          >
                            {t.destinazione}
                          </span>
                          {hasDetails && (
                            <span className="lg:hidden text-[#56585e] shrink-0">
                              {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                            </span>
                          )}
                        </div>

                        {/* Visible Informazioni & Fermate column */}
                        <div className="min-w-0 space-y-1">
                          {t.note && (
                            <div className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-[#eff5ff] px-2 py-0.5 text-[11px] font-bold text-[#1959ee]">
                              <Info size={12} className="shrink-0" />
                              <span className="truncate">{t.note}</span>
                            </div>
                          )}
                          {t.fermate.length > 0 ? (
                            <p className="truncate text-[12px] font-medium text-[#56585e]">
                              <span className="font-bold text-[#121212]/70">Ferma a: </span>
                              {t.fermate.map((f) => (f.orario ? `${f.stazione} (${f.orario})` : f.stazione)).join(' · ')}
                            </p>
                          ) : !t.note ? (
                            <span className="text-[12px] text-[#9aa0a6]">—</span>
                          ) : null}
                        </div>

                        {/* Desktop Ritardo */}
                        <div className="hidden lg:flex lg:justify-end">
                          {isCancelled ? (
                            <span className="rounded-lg bg-red-100 px-2.5 py-1 text-[12px] font-bold text-red-700">
                              Cancellato
                            </span>
                          ) : delayMin !== null && delayMin > 0 ? (
                            <span className="rounded-lg bg-red-100 px-2.5 py-1 text-[13px] font-bold text-red-700 tabular-nums">
                              +{delayMin} min
                            </span>
                          ) : t.ritardo ? (
                            <span className="rounded-lg bg-amber-100 px-2.5 py-1 text-[12px] font-bold text-amber-800">
                              {t.ritardo}
                            </span>
                          ) : (
                            <span className="text-[12px] font-bold text-[#15803d]">
                              In orario
                            </span>
                          )}
                        </div>

                        {/* Desktop Binario */}
                        <div className="hidden lg:flex lg:justify-center">
                          <span
                            className={`inline-flex min-w-[48px] items-center justify-center rounded-xl px-2.5 py-1 text-[14px] font-extrabold tabular-nums ${
                              t.binario
                                ? 'bg-[#121212] text-white'
                                : 'border border-[#dcdcdc] bg-white text-[#8b909a]'
                            }`}
                          >
                            {t.binario || '—'}
                          </span>
                        </div>

                        {/* Desktop Expand icon */}
                        <div className="hidden lg:flex lg:justify-end text-[#56585e]">
                          {hasDetails && (isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />)}
                        </div>
                      </div>
                    </button>

                    {/* Expanded full stops & notes */}
                    {isExpanded && hasDetails && (
                      <div className="border-t border-[#e8e8e8] bg-white/85 px-4 py-4 sm:px-7">
                        {t.note && (
                          <div className="mb-3 inline-flex items-center gap-2 rounded-xl border border-[#1959ee]/20 bg-[#eff5ff] px-3 py-1.5 text-[12px] font-bold text-[#1959ee]">
                            <Info size={14} className="shrink-0" />
                            <span>{t.note}</span>
                          </div>
                        )}
                        {t.fermate.length > 0 && (
                          <div>
                            <div className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-[#56585e]">
                              {arrivals ? 'Fermate effettuate' : 'Tutte le fermate successive'} ({t.fermate.length})
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {t.fermate.map((f, fIdx) => (
                                <span
                                  key={`${f.stazione}-${fIdx}`}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#e8e8e8] bg-white px-2.5 py-1 text-[12px] font-semibold text-[#121212]"
                                >
                                  <span>{f.stazione}</span>
                                  {f.orario && (
                                    <span className="font-mono text-[11px] font-bold text-[#1959ee]">{f.orario}</span>
                                  )}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
