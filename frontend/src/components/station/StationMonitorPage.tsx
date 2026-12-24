import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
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
  count: number;
  trains: RfiTrainEntry[];
}

interface StationMonitorPageProps {
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}

const CLIENT_BOARD_TTL_MS = 15_000;
const AUTO_REFRESH_MS = 25_000;
const MAX_CLIENT_BOARD_CACHE = 12;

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

function getCategoryStyle(categoria: string, vettore: string): { bg: string; text: string; label: string } {
  const cat = categoria.toUpperCase();
  const vet = vettore.toUpperCase();
  if (vet.includes('ITALO') || cat.includes('ALTA VELOCITA')) {
    return { bg: 'bg-[#8f1024]', text: 'text-white', label: vet.includes('ITALO') ? 'ITALO' : cat || 'AV' };
  }
  if (cat === 'FR' || cat.includes('FRECCIAROSSA')) {
    return { bg: 'bg-[#c8102e]', text: 'text-white', label: 'FR' };
  }
  if (cat === 'FA' || cat.includes('FRECCIARGENTO')) {
    return { bg: 'bg-[#64748b]', text: 'text-white', label: 'FA' };
  }
  if (cat === 'FB' || cat.includes('FRECCIABIANCA')) {
    return { bg: 'bg-[#0f172a]', text: 'text-white', label: 'FB' };
  }
  if (cat === 'IC' || cat === 'ICN' || cat === 'EC' || cat === 'EN') {
    return { bg: 'bg-[#1d4ed8]', text: 'text-white', label: cat };
  }
  if (cat.startsWith('FM') || cat.startsWith('SFM') || cat === 'S') {
    return { bg: 'bg-[#0d9488]', text: 'text-white', label: cat };
  }
  if (cat === 'RV') {
    return { bg: 'bg-[#1959ee]', text: 'text-white', label: 'RV' };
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
        // Fallback quick hubs if backend is waking up
        setFeaturedStations([
          { id: 2876, name: 'TORINO PORTA NUOVA' },
          { id: 3163, name: 'TORINO PORTA SUSA' },
          { id: 2855, name: 'TORINO LINGOTTO' },
          { id: 1728, name: 'MILANO CENTRALE' },
          { id: 2417, name: 'ROMA TERMINI' },
          { id: 467, name: 'BOLOGNA CENTRALE' },
        ]);
      });
    return () => ac.abort();
  }, []);

  // Debounced station autocomplete
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions(featuredStations);
      setSearchLoading(false);
      return;
    }

    const timer = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      setSearchLoading(true);
      fetch(
        `${API_HTTP_BASE}/api/rfi/stations?q=${encodeURIComponent(trimmed)}&limit=20`,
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
    }, 160);

    return () => window.clearTimeout(timer);
  }, [query, featuredStations]);

  // Close dropdown on outside click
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
      const res = await fetch(
        `${API_HTTP_BASE}/api/rfi/monitor?placeId=${placeId}&arrivals=${isArrivals ? 'true' : 'false'}`,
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

  // Fetch board on station or mode change + auto-refresh when tab visible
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

  // Sync URL with selected station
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
      document.title = `${board.stationName} · Tabellone Stazione | Movia`;
    } else {
      document.title = 'Tabellone Stazioni RFI · Movia';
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
        t.vettore.toLowerCase().includes(q),
    );
  }, [board?.trains, trainFilter]);

  return (
    <div className="h-dvh w-full overflow-y-auto bg-[#f7f8fa] text-[#111318]">
      {/* Top sticky header */}
      <header className="sticky top-0 z-30 border-b border-black/[0.08] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="inline-flex items-center gap-2 font-extrabold tracking-tight text-[20px] text-[#111318] shrink-0"
            >
              <svg width="28" height="24" viewBox="0 0 42 36" fill="none" aria-hidden>
                <path
                  d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
                  stroke="#1959ee"
                  strokeWidth="6.5"
                  strokeLinecap="round"
                />
              </svg>
              <span>Movia</span>
            </a>
            <span className="hidden sm:inline-block h-4 w-px bg-black/10" />
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[13px] font-medium text-[#56585e]">
              <TrainFront size={15} className="text-[#1959ee]" />
              Tabellone Stazioni RFI
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {selectedPlaceId !== null && (
              <button
                type="button"
                onClick={resetToSearch}
                className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-white px-3 py-1.5 text-[13px] font-semibold text-[#111318] hover:bg-[#f2f4f7] transition-colors cursor-pointer"
              >
                <ArrowLeft size={14} />
                <span className="hidden xs:inline">Tutte le stazioni</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('/map')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#111318] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[#1959ee] transition-colors cursor-pointer"
            >
              Mappa live
              <ArrowUpRight size={14} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {/* Search bar (hero when no station selected, compact bar when station is open) */}
        <section
          className={
            selectedPlaceId === null
              ? 'mx-auto max-w-2xl pt-4 pb-8 sm:pt-10'
              : 'mb-5'
          }
        >
          {selectedPlaceId === null && (
            <div className="mb-6 text-center">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#1959ee]/20 bg-[#eff5ff] px-3 py-1 text-[12px] font-semibold text-[#1959ee]">
                <span className="h-2 w-2 rounded-full bg-[#1959ee] animate-pulse" />
                Live RFI · {totalStations ? `${totalStations.toLocaleString('it-IT')} stazioni` : 'Rete nazionale'}
              </span>
              <h1 className="mt-3 text-[28px] sm:text-[40px] font-extrabold tracking-[-0.035em] leading-[1.08] text-[#111318]">
                Tabellone partenze e arrivi
              </h1>
              <p className="mt-2.5 text-[15px] sm:text-[16px] text-[#56585e]">
                Cerca una stazione italiana per vedere binari assegnati, ritardi, Trenitalia e Italo in diretta.
              </p>
            </div>
          )}

          <div ref={searchBoxRef} className="relative">
            <div className="flex items-center gap-2.5 rounded-2xl border border-black/[0.12] bg-white px-4 py-3 shadow-[0_2px_12px_rgba(15,23,42,0.04)] focus-within:border-[#1959ee] focus-within:ring-3 focus-within:ring-[#1959ee]/12 transition-all">
              <Search size={18} className="shrink-0 text-[#636366]" />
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
                placeholder="Cerca stazione (es. Torino Porta Nuova, Milano Centrale, Roma Termini...)"
                aria-label="Cerca stazione ferroviaria"
                className="w-full bg-transparent text-[15px] font-medium text-[#111318] placeholder:text-[#8e8e93] outline-none"
              />
              {searchLoading && (
                <RefreshCw size={15} className="shrink-0 animate-spin text-[#1959ee]" />
              )}
              {query && (
                <button
                  type="button"
                  aria-label="Svuota ricerca"
                  onClick={() => {
                    setQuery('');
                    setDropdownOpen(true);
                  }}
                  className="rounded-full p-1 text-[#636366] hover:bg-black/5 cursor-pointer"
                >
                  <X size={15} />
                </button>
              )}
            </div>

            {dropdownOpen && suggestions.length > 0 && (
              <ul
                role="listbox"
                className="absolute left-0 right-0 z-40 mt-2 max-h-72 overflow-y-auto rounded-2xl border border-black/[0.1] bg-white p-1.5 shadow-[0_14px_34px_rgba(15,23,42,0.12)]"
              >
                {suggestions.map((s, idx) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => selectStation(s)}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-[14px] font-semibold transition-colors cursor-pointer ${
                        idx === activeIdx
                          ? 'bg-[#eff5ff] text-[#1959ee]'
                          : 'text-[#111318] hover:bg-[#f5f6f8]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <MapPin size={15} className="text-[#1959ee] shrink-0" />
                        {s.name}
                      </span>
                      <span className="text-[11px] font-mono text-[#8e8e93]">#{s.id}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Quick-pick chips before a station is selected */}
          {selectedPlaceId === null && featuredStations.length > 0 && (
            <div className="mt-5">
              <div className="mb-2.5 text-[12px] font-semibold uppercase tracking-wider text-[#636366]">
                Stazioni principali
              </div>
              <div className="flex flex-wrap gap-2">
                {featuredStations.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectStation(s)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-white px-3.5 py-2 text-[13px] font-semibold text-[#111318] shadow-[0_1px_3px_rgba(15,23,42,0.03)] hover:border-[#1959ee]/40 hover:bg-[#eff5ff] hover:text-[#1959ee] transition-colors cursor-pointer"
                  >
                    <TrainFront size={14} className="text-[#1959ee]" />
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Full-width live station board once a station is selected */}
        {selectedPlaceId !== null && (
          <section className="rounded-3xl border border-black/[0.08] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.04)] overflow-hidden">
            {/* Station header & controls */}
            <div className="border-b border-black/[0.07] p-4 sm:p-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ecfdf3] px-2.5 py-0.5 text-[11px] font-bold text-[#15803d]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#16a34a] animate-pulse" />
                      MONITOR LIVE RFI
                    </span>
                    {board?.updatedAt && (
                      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#636366]">
                        <Clock3 size={13} />
                        Aggiornato {board.updatedAt}
                      </span>
                    )}
                  </div>
                  <h1 className="mt-1.5 text-[24px] sm:text-[32px] font-extrabold tracking-[-0.03em] text-[#111318]">
                    {board?.stationName || 'Caricamento stazione...'}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Segmented Partenze / Arrivi */}
                  <div className="inline-flex rounded-xl border border-black/[0.09] bg-[#f5f6f8] p-1">
                    <button
                      type="button"
                      onClick={() => setArrivals(false)}
                      className={`rounded-lg px-3.5 py-1.5 text-[13px] font-bold transition-all cursor-pointer ${
                        !arrivals
                          ? 'bg-white text-[#111318] shadow-xs'
                          : 'text-[#56585e] hover:text-[#111318]'
                      }`}
                    >
                      Partenze
                    </button>
                    <button
                      type="button"
                      onClick={() => setArrivals(true)}
                      className={`rounded-lg px-3.5 py-1.5 text-[13px] font-bold transition-all cursor-pointer ${
                        arrivals
                          ? 'bg-white text-[#111318] shadow-xs'
                          : 'text-[#56585e] hover:text-[#111318]'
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
                    className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.09] bg-white px-3 py-2 text-[13px] font-semibold text-[#111318] hover:bg-[#f5f6f8] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw size={14} className={boardLoading ? 'animate-spin text-[#1959ee]' : ''} />
                    <span className="hidden sm:inline">Aggiorna</span>
                  </button>
                </div>
              </div>

              {/* Filter inside board */}
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative flex-1 max-w-md">
                  <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8e8e93]" />
                  <input
                    type="text"
                    value={trainFilter}
                    onChange={(e) => setTrainFilter(e.target.value)}
                    placeholder={`Filtra ${arrivals ? 'arrivi' : 'partenze'} per numero, località o vettore...`}
                    className="w-full rounded-xl border border-black/[0.09] bg-[#f8f9fb] py-2 pl-9 pr-8 text-[13px] font-medium text-[#111318] placeholder:text-[#8e8e93] focus:border-[#1959ee] focus:bg-white outline-none"
                  />
                  {trainFilter && (
                    <button
                      type="button"
                      onClick={() => setTrainFilter('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8e8e93] hover:text-[#111318] cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="text-[12px] font-semibold text-[#636366]">
                  {board ? `${filteredTrains.length} di ${board.count} treni` : ''}
                </div>
              </div>
            </div>

            {/* Error state */}
            {boardError && (
              <div className="m-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-[14px] font-medium text-red-700">
                {boardError}
              </div>
            )}

            {/* Loading skeleton */}
            {boardLoading && !board && (
              <div className="divide-y divide-black/[0.05] p-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center justify-between py-4 animate-pulse">
                    <div className="flex items-center gap-3">
                      <div className="h-6 w-14 rounded-md bg-slate-200" />
                      <div className="h-6 w-20 rounded-md bg-slate-200" />
                      <div className="h-5 w-44 rounded-md bg-slate-200" />
                    </div>
                    <div className="h-8 w-12 rounded-lg bg-slate-200" />
                  </div>
                ))}
              </div>
            )}

            {/* Empty state */}
            {!boardLoading && board && filteredTrains.length === 0 && (
              <div className="px-6 py-12 text-center text-[15px] text-[#636366]">
                Nessun treno trovato per i filtri attuali.
              </div>
            )}

            {/* Desktop column labels */}
            {filteredTrains.length > 0 && (
              <div className="hidden md:grid md:grid-cols-[84px_170px_1fr_110px_88px_36px] items-center gap-3 border-b border-black/[0.06] bg-[#f8f9fb] px-6 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[#636366]">
                <div>Orario</div>
                <div>Treno</div>
                <div>{arrivals ? 'Provenienza' : 'Destinazione'}</div>
                <div className="text-right">Ritardo</div>
                <div className="text-center">Binario</div>
                <div />
              </div>
            )}

            {/* Train rows */}
            <div className="divide-y divide-black/[0.06]">
              {filteredTrains.map((t, idx) => {
                const rowKey = `${t.numero}-${t.orario}-${idx}`;
                const isExpanded = expandedKey === rowKey;
                const cat = getCategoryStyle(t.categoria, t.vettore);
                const delayMin = parseDelayMinutes(t.ritardo);
                const isCancelled = Boolean(t.ritardo && /cancell|soppr/i.test(t.ritardo));
                const hasDetails = t.fermate.length > 0 || Boolean(t.note);

                return (
                  <div key={rowKey} className={isCancelled ? 'bg-red-50/40' : 'hover:bg-[#f9fafc] transition-colors'}>
                    <button
                      type="button"
                      onClick={() => hasDetails && setExpandedKey(isExpanded ? null : rowKey)}
                      className={`w-full px-4 py-3.5 sm:px-6 text-left ${hasDetails ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      {/* Desktop grid + Mobile responsive flex */}
                      <div className="flex flex-col gap-2 md:grid md:grid-cols-[84px_170px_1fr_110px_88px_36px] md:items-center md:gap-3">
                        {/* Time + Mobile Binario/Delay */}
                        <div className="flex items-center justify-between md:block">
                          <div className="flex items-center gap-2">
                            <span className="text-[18px] font-extrabold tabular-nums tracking-tight text-[#111318]">
                              {t.orario}
                            </span>
                            {t.inPartenza && (
                              <span
                                title={arrivals ? 'In arrivo' : 'In partenza'}
                                className="inline-block h-2.5 w-2.5 rounded-full bg-[#16a34a] animate-pulse"
                              />
                            )}
                          </div>
                          {/* Mobile badges */}
                          <div className="flex items-center gap-2 md:hidden">
                            {isCancelled ? (
                              <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                                Cancellato
                              </span>
                            ) : delayMin !== null && delayMin > 0 ? (
                              <span className="rounded-md bg-red-50 px-2 py-0.5 text-[12px] font-bold text-red-600 tabular-nums">
                                +{delayMin}&apos;
                              </span>
                            ) : t.ritardo ? (
                              <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[12px] font-bold text-amber-700">
                                {t.ritardo}
                              </span>
                            ) : null}
                            <span
                              className={`inline-flex min-w-[44px] items-center justify-center rounded-lg px-2 py-1 text-[12px] font-extrabold tabular-nums ${
                                t.binario
                                  ? 'bg-[#111318] text-white'
                                  : 'border border-black/10 bg-[#f5f6f8] text-[#8e8e93]'
                              }`}
                            >
                              {t.binario ? `Bin. ${t.binario}` : 'Bin. —'}
                            </span>
                          </div>
                        </div>

                        {/* Operator + Category + Number */}
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`inline-flex shrink-0 items-center justify-center rounded-lg px-2 py-0.5 text-[11px] font-extrabold tracking-wide ${cat.bg} ${cat.text}`}
                          >
                            {cat.label}
                          </span>
                          <span className="text-[15px] font-bold tabular-nums text-[#111318]">
                            {t.numero}
                          </span>
                          {t.vettore && (
                            <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-[#636366]">
                              {t.vettore}
                            </span>
                          )}
                        </div>

                        {/* Destination / Origin */}
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span
                            className={`truncate text-[15px] sm:text-[16px] font-bold tracking-tight ${
                              isCancelled ? 'line-through text-red-700/70' : 'text-[#111318]'
                            }`}
                          >
                            {t.destinazione}
                          </span>
                          {hasDetails && (
                            <span className="md:hidden text-[#636366]">
                              {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                            </span>
                          )}
                        </div>

                        {/* Desktop Delay */}
                        <div className="hidden md:flex md:justify-end">
                          {isCancelled ? (
                            <span className="rounded-lg bg-red-100 px-2.5 py-1 text-[12px] font-bold text-red-700">
                              Cancellato
                            </span>
                          ) : delayMin !== null && delayMin > 0 ? (
                            <span className="rounded-lg bg-red-50 px-2.5 py-1 text-[13px] font-bold text-red-600 tabular-nums">
                              +{delayMin} min
                            </span>
                          ) : t.ritardo ? (
                            <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-[12px] font-bold text-amber-700">
                              {t.ritardo}
                            </span>
                          ) : (
                            <span className="text-[12px] font-semibold text-[#15803d]">
                              In orario
                            </span>
                          )}
                        </div>

                        {/* Desktop Platform */}
                        <div className="hidden md:flex md:justify-center">
                          <span
                            className={`inline-flex min-w-[44px] items-center justify-center rounded-xl px-2.5 py-1 text-[14px] font-extrabold tabular-nums ${
                              t.binario
                                ? 'bg-[#111318] text-white'
                                : 'border border-black/10 bg-[#f5f6f8] text-[#8e8e93]'
                            }`}
                          >
                            {t.binario || '—'}
                          </span>
                        </div>

                        {/* Desktop Expand icon */}
                        <div className="hidden md:flex md:justify-end text-[#636366]">
                          {hasDetails && (isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />)}
                        </div>
                      </div>
                    </button>

                    {/* Expanded stops & notes */}
                    {isExpanded && hasDetails && (
                      <div className="border-t border-black/[0.05] bg-[#f8f9fb] px-4 py-3.5 sm:px-6">
                        {t.note && (
                          <div className="mb-3 inline-flex items-center gap-2 rounded-xl border border-[#1959ee]/20 bg-[#eff5ff] px-3 py-1.5 text-[12px] font-semibold text-[#1959ee]">
                            <Info size={14} className="shrink-0" />
                            <span>{t.note}</span>
                          </div>
                        )}
                        {t.fermate.length > 0 && (
                          <div>
                            <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#636366]">
                              {arrivals ? 'Fermate effettuate' : 'Fermate successive'} ({t.fermate.length})
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {t.fermate.map((f, fIdx) => (
                                <span
                                  key={`${f.stazione}-${fIdx}`}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1 text-[12px] font-semibold text-[#111318]"
                                >
                                  <span>{f.stazione}</span>
                                  {f.orario && (
                                    <span className="font-mono text-[11px] text-[#1959ee]">{f.orario}</span>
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
