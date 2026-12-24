import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock3,
  Info,
  MapPin,
  Menu,
  Radio,
  RefreshCw,
  Search,
  TrainFront,
  X,
} from 'lucide-react';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import {
  IsolatedTrainMap,
  type IsolatedTrainRoute,
  type IsolatedTrainVehicle,
} from './IsolatedTrainMap';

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
  vettoreImg?: string | null;
  categoria: string;
  categoriaImg?: string | null;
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

interface RfiTrainTrackResponse {
  found: boolean;
  vehicle?: IsolatedTrainVehicle;
  route?: IsolatedTrainRoute | null;
}

interface StationMonitorPageProps {
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}

const CLIENT_BOARD_TTL_MS = 20_000;
const AUTO_REFRESH_MS = 30_000;
const MAX_CLIENT_BOARD_CACHE = 12;
const SEARCH_DEBOUNCE_MS = 500;
const TRAINS_PER_PAGE = 12;

const LOWERCASE_WORDS = new Set(['di', 'del', 'della', 'dello', 'dei', 'degli', 'delle', 'da', 'a', 'in', 'su', 'sul', 'sulla', 'e', 'al', 'alla']);
const ACRONYMS = new Set(['FS', 'AV', 'FN', 'M1', 'M2', 'M3', 'M4', 'M5', 'SBB', 'CFF', 'FFS', 'DB', 'SNCF']);

function formatStationName(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return '';
  // Applica title-case solo se la stringa arriva interamente in maiuscolo da RFI
  if (cleaned !== cleaned.toUpperCase()) return cleaned;
  return cleaned
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      const upper = word.toUpperCase();
      if (ACRONYMS.has(upper)) return upper;
      if (idx > 0 && LOWERCASE_WORDS.has(word)) return word;
      return word.replace(/(^|['’.-])([a-zàèéìòù])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
    })
    .join(' ');
}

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

function getOperatorLogo(
  vettore: string,
  categoria: string,
  rfiVettoreImg?: string | null,
): { src: string; alt: string; isWide?: boolean } | null {
  if (rfiVettoreImg) {
    return { src: rfiVettoreImg, alt: vettore || 'Operatore', isWide: true };
  }
  const vet = vettore.toUpperCase();
  const cat = categoria.toUpperCase();
  if (vet.includes('FRECCIAROSSA') || cat === 'FR') {
    return { src: '/icons/rfi/frecciarossa.png', alt: 'Frecciarossa', isWide: true };
  }
  if (vet.includes('ITALO')) {
    return { src: '/icons/rfi/italo.png', alt: 'Italo', isWide: true };
  }
  if (vet.includes('TRENORD')) {
    return { src: '/icons/rfi/trenord.png', alt: 'Trenord', isWide: true };
  }
  if (vet.includes('REGIONALE') || (vet.includes('TRENITALIA') && (cat === 'REG' || cat === 'RV'))) {
    return { src: '/icons/rfi/regionale.jpg', alt: 'Regionale', isWide: true };
  }
  if (vet.includes('TPER')) {
    return { src: '/icons/rfi/trenitalia-colors.png', alt: vettore || 'Tper', isWide: true };
  }
  if (vet.includes('SNCF') || cat === 'TGV') {
    return { src: '/icons/rfi/sncf.png', alt: 'SNCF', isWide: true };
  }
  if (vet.includes('TRENITALIA')) {
    return { src: '/icons/rfi/trenitalia-colors.png', alt: 'Trenitalia', isWide: true };
  }
  return null;
}

/**
 * Tutti i badge garantiscono contrasto WCAG AA/AAA (>= 5.4:1 con testo bianco)
 */
function getCategoryStyle(
  categoria: string,
  vettore: string,
): { bg: string; accent: string; text: string; label: string; fullName: string } {
  const cat = categoria.toUpperCase();
  const vet = vettore.toUpperCase();
  if (vet.includes('ITALO') || cat.includes('ALTA VELOCITA')) {
    return {
      bg: 'bg-[#8f1024]',
      accent: '#8f1024',
      text: 'text-white',
      label: vet.includes('ITALO') ? 'ITALO' : cat || 'AV',
      fullName: vet.includes('ITALO') ? 'Italo Alta Velocità' : 'Alta Velocità',
    };
  }
  if (cat === 'FR' || vet.includes('FRECCIAROSSA')) {
    return {
      bg: 'bg-[#b90e2b]',
      accent: '#b90e2b',
      text: 'text-white',
      label: 'FR',
      fullName: 'Frecciarossa',
    };
  }
  if (cat === 'FA') {
    return {
      bg: 'bg-[#475569]',
      accent: '#475569',
      text: 'text-white',
      label: 'FA',
      fullName: 'Frecciargento',
    };
  }
  if (cat === 'FB') {
    return {
      bg: 'bg-[#111827]',
      accent: '#111827',
      text: 'text-white',
      label: 'FB',
      fullName: 'Frecciabianca',
    };
  }
  if (cat === 'IC' || cat === 'ICN' || cat === 'EC' || cat === 'EN') {
    return {
      bg: 'bg-[#1d4ed8]',
      accent: '#1d4ed8',
      text: 'text-white',
      label: cat,
      fullName: cat === 'EC' ? 'EuroCity' : cat === 'EN' ? 'EuroNight' : 'Intercity',
    };
  }
  if (cat.startsWith('S') || cat.startsWith('FM')) {
    return {
      bg: 'bg-[#0f766e]',
      accent: '#0f766e',
      text: 'text-white',
      label: cat,
      fullName: 'Servizio Suburbano',
    };
  }
  if (cat === 'RV' || cat === 'RE') {
    return {
      bg: 'bg-[#1959ee]',
      accent: '#1959ee',
      text: 'text-white',
      label: cat,
      fullName: cat === 'RV' ? 'Regionale Veloce' : 'RegioExpress',
    };
  }
  return {
    bg: 'bg-[#1f2937]',
    accent: '#1f2937',
    text: 'text-white',
    label: cat || 'REG',
    fullName: 'Regionale',
  };
}

function parseDelayMinutes(ritardo: string | null): number | null {
  if (!ritardo) return null;
  const m = ritardo.match(/(-?\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function formatStopTimeMs(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Emblema mezzo ad alta visibilità (48px mobile / 56px desktop)
 * con fallback sicuro su icona vettoriale se il logo manca o fallisce il caricamento.
 */
function OperatorEmblem({
  vettore,
  categoria,
  vettoreImg,
  bgClass,
}: {
  vettore: string;
  categoria: string;
  vettoreImg?: string | null;
  bgClass: string;
}) {
  const logo = getOperatorLogo(vettore, categoria, vettoreImg);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logo?.src]);

  if (logo && !failed) {
    return (
      <div className="relative flex h-7 w-24 shrink-0 items-center justify-center overflow-hidden rounded-[6px]">
        <img
          src={logo.src}
          alt={logo.alt}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      </div>
    );
  }

  return (
    <div
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${bgClass} text-white`}
      aria-hidden="true"
    >
      <TrainFront size={16} strokeWidth={2.2} />
    </div>
  );
}

function MoviaLogo({ onNavigate }: { onNavigate: (to: string) => void }) {
  return (
    <a
      href="/"
      onClick={(e) => {
        e.preventDefault();
        onNavigate('/');
      }}
      className="inline-flex items-center gap-2 text-[26px] sm:text-[31px] font-extrabold tracking-[-0.065em] text-[#111111] transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1959ee] rounded-md shrink-0"
      style={{ fontFamily: "'Manrope Variable', sans-serif" }}
    >
      <svg width="38" height="32" viewBox="0 0 42 36" fill="none" aria-hidden="true">
        <path
          d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
          stroke="#1959ee"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
      </svg>
      <span>Movia</span>
    </a>
  );
}

export function StationMonitorPage({ onNavigate }: StationMonitorPageProps) {
  const initial = useMemo(() => getInitialStationFromUrl(), []);
  const [selectedPlaceId, setSelectedPlaceId] = useState<number | null>(initial.placeId);
  const [arrivals, setArrivals] = useState<boolean>(initial.arrivals);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
  const [page, setPage] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [expandedTrainNum, setExpandedTrainNum] = useState<string | null>(null);
  const [trackState, setTrackState] = useState<Record<string, RfiTrainTrackResponse>>({});

  const boardCacheRef = useRef<Map<string, RfiBoardResult>>(new Map());
  const trackAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const boardAbortRef = useRef<AbortController | null>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  const listboxId = useId();
  const searchInputId = useId();

  // Carica le stazioni principali all'avvio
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

  // Autocomplete stazioni con debounce (500ms)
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
      document.title = `${formatStationName(board.stationName)} · Tabellone Live | Movia`;
    } else {
      document.title = 'Stazioni Live · Movia';
    }
  }, [board?.stationName]);

  useEffect(() => {
    const num = expandedTrainNum?.trim();
    if (!num) return;
    if (trackState[num]) return;

    trackAbortRef.current?.abort();
    const ac = new AbortController();
    trackAbortRef.current = ac;

    fetch(`${API_HTTP_BASE}/api/rfi/train-track?numero=${encodeURIComponent(num)}`, {
      signal: ac.signal,
    })
      .then((r) => (r.ok ? r.json() : { found: false }))
      .then((data: RfiTrainTrackResponse) => {
        setTrackState((prev) => ({ ...prev, [num]: data }));
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setTrackState((prev) => ({ ...prev, [num]: { found: false } }));
        }
      });

    return () => ac.abort();
  }, [expandedTrainNum, trackState]);

  const selectStation = (station: RfiStationEntry) => {
    setSelectedPlaceId(station.id);
    setQuery(formatStationName(station.name));
    setDropdownOpen(false);
    setActiveIdx(-1);
    setExpandedKey(null);
    setExpandedTrainNum(null);
    setPage(0);
  };

  const resetToSearch = () => {
    setSelectedPlaceId(null);
    setBoard(null);
    setBoardError(null);
    setQuery('');
    setExpandedKey(null);
    setExpandedTrainNum(null);
    setPage(0);
    window.history.replaceState({}, '', '/stazione');
  };

  const allTrains = board?.trains || [];
  const totalPages = Math.max(1, Math.ceil(allTrains.length / TRAINS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * TRAINS_PER_PAGE;
  const pagedTrains = allTrains.slice(pageStart, pageStart + TRAINS_PER_PAGE);

  const displayStationName = board?.stationName ? formatStationName(board.stationName) : 'Caricamento stazione…';
  const showDropdown = dropdownOpen && suggestions.length > 0;

  return (
    <div
      className="h-dvh w-full overflow-y-auto bg-white text-[#111111] antialiased selection:bg-[#eff5ff] selection:text-[#1959ee]"
      style={{ fontFamily: "'Inter Variable', system-ui, -apple-system, sans-serif", colorScheme: 'light' }}
    >
      {/* Skip link per navigazione da tastiera (WCAG 2.4.1) */}
      <a
        href="#contenuto-stazione"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[11px] focus:bg-[#1959ee] focus:px-4 focus:py-2.5 focus:text-[14px] focus:font-semibold focus:text-white focus:outline-2 focus:outline-offset-2 focus:outline-[#111111]"
      >
        Salta al contenuto principale
      </a>

      {/* Header allineato alla Landing Movia */}
      <header className="sticky top-0 z-30 border-b border-[#e8e8e8] bg-white">
        <div className="mx-auto flex h-[70px] sm:h-[86px] w-[min(91%,1410px)] items-center justify-between gap-4">
          <MoviaLogo onNavigate={onNavigate} />

          <nav aria-label="Navigazione principale" className="hidden md:flex items-center gap-10 text-[15px] font-medium text-[#222222]">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="py-2 transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1959ee] rounded"
            >
              Home
            </a>
            <a
              href="/itinerario"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/itinerario');
              }}
              className="py-2 transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1959ee] rounded"
            >
              Itinerari
            </a>
            <a
              href="/orari"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/orari');
              }}
              className="py-2 transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1959ee] rounded"
            >
              Orari
            </a>
            <a
              href="/stazione"
              aria-current="page"
              onClick={(e) => {
                e.preventDefault();
                resetToSearch();
              }}
              className="py-2 font-semibold text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1959ee] rounded"
            >
              Stazioni
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('/map')}
              className="inline-flex min-h-[44px] items-center gap-2.5 rounded-[11px] bg-[#121212] px-5 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer"
            >
              <span>Apri mappa</span>
              <ArrowUpRight size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-[11px] border border-[#cfd4dc] text-[#111111] md:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer"
              aria-label={mobileMenuOpen ? 'Chiudi menu' : 'Apri menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav
            aria-label="Menu mobile"
            className="border-t border-[#e8e8e8] bg-white px-[4.5%] py-5 md:hidden"
          >
            <ul className="flex flex-col gap-1 text-[16px] font-medium">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/');
                  }}
                  className="block py-2.5 text-[#111111] hover:text-[#1959ee]"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/itinerario"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/itinerario');
                  }}
                  className="block py-2.5 text-[#111111] hover:text-[#1959ee]"
                >
                  Itinerari
                </a>
              </li>
              <li>
                <a
                  href="/orari"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/orari');
                  }}
                  className="block py-2.5 text-[#111111] hover:text-[#1959ee]"
                >
                  Orari
                </a>
              </li>
              <li>
                <a
                  href="/stazione"
                  aria-current="page"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    resetToSearch();
                  }}
                  className="block py-2.5 font-semibold text-[#1959ee]"
                >
                  Stazioni
                </a>
              </li>
              <li>
                <a
                  href="/map"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/map');
                  }}
                  className="block py-2.5 text-[#111111] hover:text-[#1959ee]"
                >
                  Mappa live
                </a>
              </li>
            </ul>
          </nav>
        )}
      </header>

      <main id="contenuto-stazione" className="mx-auto w-[min(91%,1410px)] pb-20">
        {/* Stato 1: Ricerca stazione (layout editoriale in stile Movia Landing) */}
        <section
          aria-label="Ricerca stazione ferroviaria"
          className={
            selectedPlaceId === null
              ? 'py-12 sm:py-20 max-w-[820px]'
              : 'border-b border-[#e8e8e8] py-5'
          }
        >
          {selectedPlaceId === null && (
            <div className="mb-10">
              <p className="inline-flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.1em] text-[#1959ee]">
                <Radio size={16} aria-hidden="true" />
                <span>
                  Tabelloni RFI in diretta ·{' '}
                  {totalStations ? `${totalStations.toLocaleString('it-IT')} stazioni` : 'Tutta Italia'}
                </span>
              </p>

              <h1
                className="mt-4 text-[clamp(36px,4.8vw,70px)] font-extrabold leading-[1.03] tracking-[-0.055em] text-[#111111]"
                style={{ fontFamily: "'Manrope Variable', sans-serif" }}
              >
                Partenze e arrivi.
                <br />
                <em className="relative not-italic text-[#1959ee] whitespace-nowrap">
                  In tempo reale.
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 500 22"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute left-0 top-[97%] h-[20%] w-full"
                  >
                    <path
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="6"
                      strokeLinecap="round"
                      d="M5 18 Q175 -4 494 11 Q420 10 300 18"
                    />
                  </svg>
                </em>
              </h1>

              <p className="mt-6 max-w-[36em] text-[clamp(16px,1.25vw,19px)] leading-[1.6] tracking-[-0.015em] text-[#56585e]">
                Cerca qualsiasi stazione italiana per consultare binari, ritardi, avvisi e fermate
                di Trenitalia, Italo, Trenord e servizi regionali.
              </p>
            </div>
          )}

          {/* Combobox accessibile WCAG senza sfondi grigi né ombre */}
          <div ref={searchBoxRef} className={selectedPlaceId === null ? 'relative' : 'relative max-w-[640px]'}>
            <label htmlFor={searchInputId} className="sr-only">
              Cerca stazione ferroviaria
            </label>
            <div className="flex min-h-[54px] items-center gap-3 rounded-[14px] border border-[#8a909e] bg-white px-4 transition-colors focus-within:border-[#1959ee] focus-within:ring-2 focus-within:ring-[#1959ee]/25">
              <Search size={19} className="shrink-0 text-[#56585e]" aria-hidden="true" />
              <input
                id={searchInputId}
                type="text"
                role="combobox"
                aria-expanded={showDropdown}
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={activeIdx >= 0 ? `${listboxId}-opt-${activeIdx}` : undefined}
                value={query}
                onFocus={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setDropdownOpen(true);
                  setActiveIdx(-1);
                }}
                onKeyDown={(e) => {
                  if (!showDropdown) return;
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
                placeholder="Cerca una stazione (es. Torino Porta Nuova, Milano Centrale, Roma Termini…)"
                className="w-full bg-transparent py-3 text-[16px] font-medium text-[#111111] placeholder:text-[#56585e] outline-none"
              />
              {searchLoading && (
                <RefreshCw
                  size={17}
                  className="shrink-0 text-[#1959ee] motion-safe:animate-spin"
                  aria-label="Ricerca in corso"
                />
              )}
              {query && (
                <button
                  type="button"
                  aria-label="Cancella ricerca stazione"
                  onClick={() => {
                    setQuery('');
                    setDropdownOpen(true);
                    setActiveIdx(-1);
                  }}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#56585e] transition-colors hover:bg-[#eff5ff] hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-[#1959ee] cursor-pointer"
                >
                  <X size={17} aria-hidden="true" />
                </button>
              )}
            </div>

            {showDropdown && (
              <ul
                id={listboxId}
                role="listbox"
                aria-label="Stazioni ferroviarie suggerite"
                className="absolute left-0 right-0 z-40 mt-2 max-h-80 overflow-y-auto rounded-[14px] border border-[#8a909e] bg-white p-1.5"
              >
                {suggestions.map((s, idx) => {
                  const isActive = idx === activeIdx;
                  return (
                    <li
                      key={s.id}
                      id={`${listboxId}-opt-${idx}`}
                      role="option"
                      aria-selected={isActive}
                    >
                      <button
                        type="button"
                        tabIndex={-1}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectStation(s)}
                        className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[10px] px-3.5 py-2.5 text-left text-[15px] font-medium transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[#eff5ff] text-[#1346c4] font-semibold'
                            : 'text-[#111111] hover:bg-[#eff5ff] hover:text-[#1346c4]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <MapPin size={16} className="shrink-0 text-[#1959ee]" aria-hidden="true" />
                          <span className="truncate">{formatStationName(s.name)}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[12px] text-[#56585e]">
                          #{s.id}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Stazioni principali (stile editoriale a griglia pulita senza ombre) */}
          {selectedPlaceId === null && featuredStations.length > 0 && (
            <div className="mt-12 border-t border-[#e8e8e8] pt-8">
              <h2
                className="mb-5 text-[13px] font-semibold uppercase tracking-[0.1em] text-[#56585e]"
              >
                Stazioni principali
              </h2>
              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-0 border-t border-[#e8e8e8]">
                {featuredStations.map((s) => (
                  <li key={s.id} className="border-b border-[#e8e8e8]">
                    <button
                      type="button"
                      onClick={() => selectStation(s)}
                      className="group flex min-h-[56px] w-full items-center justify-between gap-3 py-3 text-left transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1959ee] cursor-pointer"
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <span
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#eff5ff] text-[#1959ee] transition-colors group-hover:bg-[#1959ee] group-hover:text-white"
                          aria-hidden="true"
                        >
                          <TrainFront size={18} />
                        </span>
                        <span className="truncate text-[16px] font-semibold tracking-[-0.02em] text-[#111111] group-hover:text-[#1959ee]">
                          {formatStationName(s.name)}
                        </span>
                      </span>
                      <ArrowUpRight
                        size={17}
                        aria-hidden="true"
                        className="shrink-0 text-[#56585e] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#1959ee]"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* Stato 2: Tabellone Live Stazione (bianco puro, zero card/ombre, gerarchia forte) */}
        {selectedPlaceId !== null && (
          <section aria-labelledby="station-board-heading" className="pt-8 sm:pt-10">
            {/* Intestazione stazione + controlli principali */}
            <div className="flex flex-col gap-6 pb-8 border-b border-[#e8e8e8] lg:flex-row lg:items-end lg:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  <span className="inline-flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.1em] text-[#116b34]">
                    <span
                      className="h-2.5 w-2.5 rounded-full bg-[#116b34] motion-safe:animate-pulse"
                      aria-hidden="true"
                    />
                    Monitor Live RFI
                  </span>
                  {board?.updatedAt && (
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[#56585e]">
                      <Clock3 size={15} aria-hidden="true" />
                      Aggiornato alle <time className="tabular-nums font-semibold text-[#111111]">{board.updatedAt}</time>
                    </span>
                  )}
                </div>

                <h1
                  id="station-board-heading"
                  className="mt-3 text-[clamp(30px,4vw,54px)] font-extrabold leading-[1.04] tracking-[-0.05em] text-[#111111]"
                  style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                >
                  {displayStationName}
                </h1>
              </div>

              {/* Controlli Partenze / Arrivi (primario) + Aggiorna (secondario discreto) */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div
                  role="group"
                  aria-label="Seleziona partenze o arrivi"
                  className="inline-flex rounded-[12px] border border-[#d6dae2] bg-[#f5f7fb] p-1"
                >
                  <button
                    type="button"
                    aria-pressed={!arrivals}
                    onClick={() => {
                      setArrivals(false);
                      setPage(0);
                    }}
                    className={`min-h-[38px] rounded-[9px] px-5 text-[14px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer ${
                      !arrivals
                        ? 'bg-[#1959ee] text-white shadow-xs'
                        : 'text-[#56585e] hover:text-[#111111]'
                    }`}
                  >
                    Partenze
                  </button>
                  <button
                    type="button"
                    aria-pressed={arrivals}
                    onClick={() => {
                      setArrivals(true);
                      setPage(0);
                    }}
                    className={`min-h-[38px] rounded-[9px] px-5 text-[14px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer ${
                      arrivals
                        ? 'bg-[#1959ee] text-white shadow-xs'
                        : 'text-[#56585e] hover:text-[#111111]'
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
                  title="Aggiorna tabellone"
                  className="inline-flex h-[46px] w-[46px] items-center justify-center rounded-[12px] text-[#56585e] transition-colors hover:bg-[#eff5ff] hover:text-[#1959ee] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer"
                >
                  <RefreshCw
                    size={18}
                    aria-hidden="true"
                    className={boardLoading ? 'text-[#1959ee] motion-safe:animate-spin' : ''}
                  />
                </button>
              </div>
            </div>

            {/* Errore caricamento */}
            {boardError && (
              <div
                role="alert"
                className="mb-6 rounded-[14px] border border-[#b91c1c] bg-[#fef2f2] px-5 py-4 text-[15px] font-semibold text-[#991b1b]"
              >
                {boardError}
              </div>
            )}

            {/* Skeleton minimale */}
            {boardLoading && !board && (
              <div className="divide-y divide-[#e8e8e8] border-y border-[#e8e8e8]" aria-busy="true">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center justify-between gap-4 py-6 motion-safe:animate-pulse">
                    <div className="flex items-center gap-5">
                      <div className="h-7 w-16 rounded-md bg-[#e8e8e8]" />
                      <div className="h-14 w-14 rounded-[14px] bg-[#e8e8e8]" />
                      <div className="space-y-2">
                        <div className="h-5 w-48 rounded-md bg-[#e8e8e8]" />
                        <div className="h-4 w-32 rounded-md bg-[#f0f1f4]" />
                      </div>
                    </div>
                    <div className="h-11 w-14 rounded-[10px] bg-[#e8e8e8]" />
                  </div>
                ))}
              </div>
            )}

            {/* Stato vuoto */}
            {!boardLoading && board && allTrains.length === 0 && (
              <div className="border-y border-[#e8e8e8] py-16 text-center">
                <p className="text-[17px] font-semibold text-[#111111]">
                  Nessun treno in programma al momento
                </p>
              </div>
            )}

            {/* Intestazione colonne desktop stile RFI (slim, giallo/grigio) */}
            {pagedTrains.length > 0 && (
              <div
                aria-hidden="true"
                className="hidden lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(220px,1fr)_88px_68px_92px_240px_28px] items-center gap-3 rounded-t-[12px] bg-[#f6d200] px-3.5 py-2 text-[11px] font-extrabold uppercase tracking-[0.06em] text-[#111111]"
              >
                <div>Orario</div>
                <div>Vettore</div>
                <div className="text-center">Cat.</div>
                <div>Treno</div>
                <div>{arrivals ? 'Provenienza' : 'Destinazione'}</div>
                <div className="text-center">Ritardo</div>
                <div className="text-center">Binario</div>
                <div className="text-center">{arrivals ? 'In arrivo' : 'In partenza'}</div>
                <div>Informazioni</div>
                <div />
              </div>
            )}

            {/* Lista treni slim (righe alternate giallo RFI / grigio scuro RFI) */}
            {pagedTrains.length > 0 && (
              <ul className="divide-y divide-black/15 overflow-hidden rounded-b-[12px] border border-black/15">
                {pagedTrains.map((t, idx) => {
                  const rowKey = `${t.numero}-${t.orario}-${pageStart + idx}`;
                  const panelId = `train-details-${pageStart + idx}`;
                  const isExpanded = expandedKey === rowKey;
                  const cat = getCategoryStyle(t.categoria, t.vettore);
                  const delayMin = parseDelayMinutes(t.ritardo);
                  const isCancelled = Boolean(t.ritardo && /cancell|soppr/i.test(t.ritardo));
                  const hasDetails = t.fermate.length > 0 || Boolean(t.note);
                  const destinationFormatted = formatStationName(t.destinazione);
                  const isGreyRow = idx % 2 === 1;

                  const stopsLine = t.fermate
                    .map((f) =>
                      f.orario
                        ? `${formatStationName(f.stazione)} (${f.orario})`
                        : formatStationName(f.stazione),
                    )
                    .join(' · ');
                  const tickerParts = [
                    t.note ? t.note : '',
                    stopsLine ? `${arrivals ? 'Via: ' : 'Ferma a: '}${stopsLine}` : '',
                  ].filter(Boolean);
                  const tickerText = tickerParts.join(' · ');
                  const tickerDurationSec = Math.max(12, Math.round(tickerText.length * 0.24));

                  const rowBg = isCancelled
                    ? 'bg-[#fee2e2] text-[#7f1d1d]'
                    : isGreyRow
                      ? 'bg-[#4a4d52] text-[#fce87b] hover:bg-[#565a60]'
                      : 'bg-[#fce87b] text-[#141414] hover:bg-[#fae05c]';

                  const mutedText = isCancelled
                    ? 'text-[#7f1d1d]/85'
                    : isGreyRow
                      ? 'text-white/90'
                      : 'text-[#2b2b2b]';

                  // Se in orario -> vuoto; se ritardo -> +X' o Cancellato
                  const delayBadge = isCancelled ? (
                    <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#dc2626] px-2 py-0.5 text-[11px] font-bold text-white">
                      Cancellato
                    </span>
                  ) : delayMin !== null && delayMin > 0 ? (
                    <span className="inline-flex items-center rounded-[6px] bg-[#dc2626] px-2 py-0.5 text-[12px] font-bold tabular-nums text-white">
                      +{delayMin}&apos;
                    </span>
                  ) : t.ritardo ? (
                    <span className="inline-flex items-center rounded-[6px] bg-[#111111]/80 px-2 py-0.5 text-[11px] font-bold text-[#fce87b]">
                      {t.ritardo}
                    </span>
                  ) : null;

                  const departingDot = t.inPartenza ? (
                    <span
                      title={arrivals ? 'In arrivo' : 'In partenza'}
                      aria-label={arrivals ? 'In arrivo' : 'In partenza'}
                      className="inline-flex items-center justify-center"
                    >
                      <span
                        className={`h-3 w-3 rounded-full motion-safe:animate-pulse ${
                          isGreyRow ? 'bg-[#fce87b] ring-2 ring-[#fce87b]/35' : 'bg-[#16a34a] ring-2 ring-[#16a34a]/30'
                        }`}
                      />
                    </span>
                  ) : null;

                  const categoryBadge = t.categoriaImg ? (
                    <img
                      src={t.categoriaImg}
                      alt={t.categoria || cat.label}
                      className="h-5 w-auto max-w-[54px] object-contain"
                    />
                  ) : (
                    <span
                      className={`inline-flex shrink-0 items-center rounded-[6px] px-1.5 py-0.5 text-[11px] font-extrabold tracking-wide ${cat.bg} ${cat.text}`}
                    >
                      {cat.label}
                    </span>
                  );

                  const trackInfo = trackState[t.numero];
                  const showTrackMap = Boolean(trackInfo?.found && trackInfo.vehicle);

                  return (
                    <li key={rowKey} className={`${rowBg} transition-colors`}>
                      <button
                        type="button"
                        aria-expanded={hasDetails ? isExpanded : undefined}
                        aria-controls={hasDetails ? panelId : undefined}
                        onClick={() => {
                          if (!hasDetails) return;
                          const nextExpanded = isExpanded ? null : rowKey;
                          setExpandedKey(nextExpanded);
                          setExpandedTrainNum(nextExpanded ? t.numero : null);
                        }}
                        className={`w-full px-3 sm:px-3.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1959ee] ${
                          hasDetails ? 'cursor-pointer' : 'cursor-default'
                        }`}
                      >
                        <div className="flex flex-col gap-1.5 lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(220px,1fr)_88px_68px_92px_240px_28px] lg:items-center lg:gap-3">
                          {/* 1. ORARIO */}
                          <div className="flex items-center justify-between gap-2 lg:block">
                            <time
                              className="block text-[17px] sm:text-[18px] font-extrabold leading-none tabular-nums tracking-[-0.02em]"
                              style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                            >
                              {t.orario}
                            </time>

                            {/* Mobile: In partenza + Ritardo + Binario */}
                            <div className="flex items-center gap-2 lg:hidden">
                              {departingDot}
                              {delayBadge}
                              <span
                                aria-label={
                                  t.binario ? `Binario ${t.binario}` : 'Binario non assegnato'
                                }
                                className={`inline-flex h-7 min-w-[44px] items-center justify-center rounded-[7px] px-2 text-[12px] font-extrabold tabular-nums ${
                                  t.binario
                                    ? isGreyRow
                                      ? 'bg-[#fce87b] text-[#111111]'
                                      : 'bg-[#111111] text-[#fce87b]'
                                    : isGreyRow
                                      ? 'border border-white/30 text-white/70'
                                      : 'border border-black/25 text-black/50'
                                }`}
                              >
                                {t.binario ? `Bin. ${t.binario}` : '—'}
                              </span>
                            </div>
                          </div>

                          {/* 2. VETTORE */}
                          <div className="flex items-center justify-between gap-2 lg:block">
                            <OperatorEmblem
                              vettore={t.vettore}
                              categoria={t.categoria}
                              vettoreImg={t.vettoreImg}
                              bgClass={cat.bg}
                            />
                            <div className="flex items-center gap-2 lg:hidden">
                              {categoryBadge}
                              <span className="text-[15px] font-extrabold tabular-nums">
                                {t.numero}
                              </span>
                            </div>
                          </div>

                          {/* 3. CATEGORIA DESKTOP */}
                          <div className="hidden lg:flex lg:items-center lg:justify-center">
                            {categoryBadge}
                          </div>

                          {/* 4. NUMERO TRENO DESKTOP */}
                          <div className="hidden lg:block">
                            <span className="text-[15px] font-extrabold tabular-nums">
                              {t.numero}
                            </span>
                          </div>

                          {/* 5. DESTINAZIONE / PROVENIENZA */}
                          <div className="flex items-center justify-between gap-2 min-w-0">
                            <span
                              className={`truncate text-[15px] sm:text-[16px] font-extrabold tracking-[-0.02em] ${
                                isCancelled ? 'line-through' : ''
                              }`}
                              style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                            >
                              {destinationFormatted}
                            </span>
                            {hasDetails && (
                              <span
                                aria-hidden="true"
                                className="inline-flex items-center gap-1 text-[12px] font-bold lg:hidden shrink-0"
                              >
                                <span>{isExpanded ? 'Chiudi' : 'Info'}</span>
                                {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                              </span>
                            )}
                          </div>

                          {/* 6. RITARDO DESKTOP (vuoto se in orario) */}
                          <div className="hidden lg:flex lg:justify-center">{delayBadge}</div>

                          {/* 7. BINARIO DESKTOP */}
                          <div className="hidden lg:flex lg:justify-center">
                            <span
                              aria-label={
                                t.binario ? `Binario ${t.binario}` : 'Binario non assegnato'
                              }
                              className={`inline-flex h-7 min-w-[36px] items-center justify-center rounded-[7px] px-2 text-[14px] font-extrabold tabular-nums ${
                                t.binario
                                  ? isGreyRow
                                    ? 'bg-[#fce87b] text-[#111111]'
                                    : 'bg-[#111111] text-[#fce87b]'
                                  : ''
                              }`}
                              style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                            >
                              {t.binario || ''}
                            </span>
                          </div>

                          {/* 8. COLONNA IN PARTENZA / IN ARRIVO DESKTOP */}
                          <div className="hidden lg:flex lg:items-center lg:justify-center">
                            {departingDot}
                          </div>

                          {/* 9. COLONNA INFORMAZIONI (Carosello orizzontale note + fermate dopo Binario/In partenza) */}
                          <div className="min-w-0">
                            {tickerText ? (
                              <div className="station-ticker w-full">
                                <div
                                  className="station-ticker-track"
                                  style={{ animationDuration: `${tickerDurationSec}s` }}
                                >
                                  <span className={`whitespace-nowrap text-[12.5px] font-semibold ${mutedText}`}>
                                    {tickerText}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className={`station-ticker-dup whitespace-nowrap text-[12.5px] font-semibold ${mutedText}`}
                                  >
                                    {tickerText}
                                  </span>
                                </div>
                              </div>
                            ) : null}
                          </div>

                          {/* 10. CHEVRON ESPANSIONE DESKTOP */}
                          <div className="hidden lg:flex lg:justify-end">
                            {hasDetails && (
                              <span
                                aria-hidden="true"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-transform"
                              >
                                {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      {/* Dettaglio espanso con transizione fluida: SX Fermate (ViaggiaTreno + ritardi/anticipi), DX Mappa isolata */}
                      {hasDetails && (
                        <div
                          id={panelId}
                          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
                            isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                          }`}
                        >
                          <div className="overflow-hidden">
                            {isExpanded && (() => {
                              const vtStops = trackInfo?.found ? trackInfo.route?.allStops : undefined;
                              const useVtStops = Boolean(vtStops && vtStops.length > 0);
                              const totalStops = useVtStops ? vtStops!.length : t.fermate.length;
                              const overallDelayMin =
                                typeof trackInfo?.route?.delaySec === 'number' && Number.isFinite(trackInfo.route.delaySec)
                                  ? Math.round(trackInfo.route.delaySec / 60)
                                  : null;

                              return (
                                <div className="border-t border-black/15 bg-white px-4 py-4 text-[#111111] sm:px-5">
                                  <div
                                    className={`grid items-start gap-5 ${
                                      showTrackMap ? 'lg:grid-cols-[minmax(0,1.15fr)_480px]' : 'grid-cols-1'
                                    }`}
                                  >
                                    {/* Sinistra: Riepilogo ViaggiaTreno + Note + Griglia compatta fermate */}
                                    <div className="min-w-0">
                                      {(t.note || trackInfo?.route?.lastDetectedStopName || overallDelayMin !== null) && (
                                        <div className="mb-3 flex flex-wrap items-center gap-2">
                                          {overallDelayMin !== null && (
                                            <span
                                              className={`inline-flex items-center rounded-[8px] px-2.5 py-1 text-[12px] font-extrabold tabular-nums ${
                                                overallDelayMin > 0
                                                  ? 'bg-[#fef2f2] text-[#b91c1c]'
                                                  : overallDelayMin < 0
                                                    ? 'bg-[#eff5ff] text-[#1959ee]'
                                                    : 'bg-[#ecfdf3] text-[#15803d]'
                                              }`}
                                            >
                                              {overallDelayMin > 0
                                                ? `+${overallDelayMin} min ritardo`
                                                : overallDelayMin < 0
                                                  ? `${overallDelayMin} min anticipo`
                                                  : 'In orario'}
                                            </span>
                                          )}
                                          {trackInfo?.route?.lastDetectedStopName && (
                                            <span className="inline-flex items-center gap-1.5 rounded-[8px] border border-[#e8e8e8] bg-[#f8fafc] px-2.5 py-1 text-[12px] font-semibold text-[#56585e]">
                                              Ultimo rilevamento:{' '}
                                              <strong className="text-[#111111]">
                                                {formatStationName(trackInfo.route.lastDetectedStopName)}
                                              </strong>
                                            </span>
                                          )}
                                          {t.note && (
                                            <span className="inline-flex items-center gap-1.5 rounded-[8px] border border-[#e8e8e8] bg-[#f8fafc] px-2.5 py-1 text-[12px] font-semibold text-[#111111]">
                                              <Info size={14} className="shrink-0 text-[#1959ee]" aria-hidden="true" />
                                              {t.note}
                                            </span>
                                          )}
                                        </div>
                                      )}

                                      {totalStops > 0 && (
                                        <div>
                                          <h3 className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.09em] text-[#56585e]">
                                            {useVtStops
                                              ? `Percorso e orari ViaggiaTreno (${totalStops})`
                                              : `${arrivals ? 'Fermate effettuate' : 'Fermate successive'} (${totalStops})`}
                                          </h3>

                                          {useVtStops ? (
                                            <ol
                                              className={`grid gap-x-5 gap-y-1.5 ${
                                                vtStops!.length > 8 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                                              }`}
                                            >
                                              {vtStops!.map((s, sIdx) => {
                                                const schedStr = formatStopTimeMs(s.scheduledTimeMs ?? s.arrivalTimeMs);
                                                const stopDelayMin =
                                                  typeof s.delaySec === 'number' && Number.isFinite(s.delaySec)
                                                    ? Math.round(s.delaySec / 60)
                                                    : null;
                                                return (
                                                  <li
                                                    key={`${s.id}-${sIdx}`}
                                                    className={`flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1 text-[13px] ${
                                                      s.isNext
                                                        ? 'bg-[#eff5ff] font-bold text-[#111111]'
                                                        : s.isPassed
                                                          ? 'text-[#64748b]'
                                                          : 'text-[#111111]'
                                                    }`}
                                                  >
                                                    <div className="flex items-center gap-2 min-w-0">
                                                      <span
                                                        className={`h-2 w-2 shrink-0 rounded-full ${
                                                          s.isNext
                                                            ? 'bg-[#1959ee]'
                                                            : s.isPassed
                                                              ? 'bg-[#cbd5e1]'
                                                              : 'border-2 border-[#1959ee] bg-white'
                                                        }`}
                                                      />
                                                      {schedStr && (
                                                        <time className="font-mono text-[12px] font-bold tabular-nums text-[#1346c4] shrink-0">
                                                          {schedStr}
                                                        </time>
                                                      )}
                                                      <span className="truncate font-medium">
                                                        {formatStationName(s.name)}
                                                      </span>
                                                    </div>

                                                    <div className="flex items-center gap-1.5 shrink-0">
                                                      {s.platformLabel && (
                                                        <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 text-[10.5px] font-bold text-[#334155]">
                                                          {s.platformLabel}
                                                        </span>
                                                      )}
                                                      {stopDelayMin !== null && stopDelayMin !== 0 && (
                                                        <span
                                                          className={`rounded px-1.5 py-0.5 text-[11px] font-extrabold tabular-nums ${
                                                            stopDelayMin > 0
                                                              ? 'bg-[#fef2f2] text-[#b91c1c]'
                                                              : 'bg-[#eff5ff] text-[#1959ee]'
                                                          }`}
                                                        >
                                                          {stopDelayMin > 0 ? `+${stopDelayMin}'` : `${stopDelayMin}'`}
                                                        </span>
                                                      )}
                                                    </div>
                                                  </li>
                                                );
                                              })}
                                            </ol>
                                          ) : (
                                            <ol
                                              className={`grid gap-x-5 gap-y-1.5 ${
                                                t.fermate.length > 8 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                                              }`}
                                            >
                                              {t.fermate.map((f, fIdx) => (
                                                <li
                                                  key={`${f.stazione}-${fIdx}`}
                                                  className="flex items-center gap-2 px-2 py-1 text-[13px]"
                                                >
                                                  <span className="h-2 w-2 shrink-0 rounded-full border-2 border-[#1959ee] bg-white" />
                                                  {f.orario && (
                                                    <time className="font-mono text-[12px] font-bold tabular-nums text-[#1346c4] shrink-0">
                                                      {f.orario}
                                                    </time>
                                                  )}
                                                  <span className="truncate font-medium text-[#111111]">
                                                    {formatStationName(f.stazione)}
                                                  </span>
                                                </li>
                                              ))}
                                            </ol>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Destra: Mappa isolata con segnaposti stazione + solo questo treno */}
                                    {showTrackMap && trackInfo?.vehicle && (
                                      <div className="min-w-0 lg:sticky lg:top-4">
                                        <IsolatedTrainMap
                                          vehicle={trackInfo.vehicle}
                                          route={trackInfo.route ?? null}
                                          onOpenMap={(u) => onNavigate(u)}
                                        />
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Paginazione in basso a destra */}
            {allTrains.length > 0 && (
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium text-[#56585e] tabular-nums">
                  {pageStart + 1}–{Math.min(pageStart + TRAINS_PER_PAGE, allTrains.length)} di{' '}
                  {allTrains.length} {arrivals ? 'arrivi' : 'partenze'}
                </span>

                {totalPages > 1 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPage((p) => Math.max(0, p - 1));
                        setExpandedKey(null);
                      }}
                      disabled={safePage === 0}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[11px] border border-[#d6dae2] bg-white px-3.5 text-[13.5px] font-semibold text-[#111111] transition-colors hover:border-[#1959ee] hover:text-[#1959ee] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                    >
                      <ChevronLeft size={16} aria-hidden="true" />
                      <span>Indietro</span>
                    </button>

                    <span className="min-w-[54px] text-center text-[13.5px] font-bold tabular-nums text-[#111111]">
                      {safePage + 1} / {totalPages}
                    </span>

                    <button
                      type="button"
                      onClick={() => {
                        setPage((p) => Math.min(totalPages - 1, p + 1));
                        setExpandedKey(null);
                      }}
                      disabled={safePage >= totalPages - 1}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[11px] border border-[#d6dae2] bg-white px-3.5 text-[13.5px] font-semibold text-[#111111] transition-colors hover:border-[#1959ee] hover:text-[#1959ee] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                    >
                      <span>Avanti</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Avvisi di stazione RFI in fondo */}
            {board?.avvisi && board.avvisi.length > 0 && (
              <div
                role="alert"
                className="mt-7 rounded-[14px] border border-[#f59e0b]/45 bg-[#fffbeb] px-5 py-4 text-[#111111]"
              >
                <div className="flex items-start gap-3">
                  <AlertTriangle size={20} className="mt-0.5 shrink-0 text-[#b45309]" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#92400e]">
                      Avvisi di stazione
                    </div>
                    {board.avvisi.map((msg, i) => (
                      <p key={i} className="text-[14px] font-medium leading-relaxed text-[#111111]">
                        {msg}
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
