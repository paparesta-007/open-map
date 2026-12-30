// @refresh reset
import {
  type PointerEvent as ReactPointerEvent,
  type TransitionEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  useLocalIcons?: boolean;
}

function resolveLocalVettoreIcon(vettore: string, categoria: string): string | null {
  const v = vettore.trim().toLowerCase();
  const c = categoria.trim().toLowerCase().replace(/['’`]/g, '');

  if (v.includes('frecciarossa') || c === 'fr' || c === 'frecciarossa') return '/icons/rfi/vettori/frecciarossa-red.png';
  if (v.includes('frecciargento') || c === 'fa' || c === 'frecciargento') return '/icons/rfi/vettori/frecciargento.png';
  if (v.includes('frecciabianca') || c === 'fb' || c === 'frecciabianca') return '/icons/rfi/vettori/frecciabianca.png';
  if (v.includes('italo') || v.includes('ntv')) return '/icons/rfi/vettori/italo.svg';
  if (v.includes('intercity notte') || c === 'icn' || c.includes('intercitynotte') || (v.includes('intercity') && c.includes('notte'))) {
    return '/icons/rfi/vettori/intercity-notte.png';
  }
  if (v.includes('intercity') || c === 'ic' || c.startsWith('intercity')) return '/icons/rfi/vettori/intercity.png';
  if (v.includes('tgv') || v.includes('inoui')) return '/icons/rfi/vettori/tgv-inoui.png';
  if (v.includes('sncf')) return c === 'tgv' ? '/icons/rfi/vettori/tgv-inoui.png' : '/icons/rfi/vettori/sncf.png';
  if (v.includes('tper') || v.includes('trenitalia tper') || v.includes('trenitalia-tper')) return '/icons/rfi/vettori/trenitalia-tper.svg';
  if (v.includes('trenord')) return '/icons/rfi/vettori/trenord.svg';
  if (v.includes('sud est') || v.includes('fse')) return '/icons/rfi/vettori/fse.svg';
  if (v.includes('sad')) return '/icons/rfi/vettori/sad.svg';
  if (v.includes('tilo')) return '/icons/rfi/vettori/tilo.svg';
  if (v.includes('busitalia')) return '/icons/rfi/vettori/busitalia.svg';
  if (v.includes('arenaways')) return '/icons/rfi/vettori/arenaways.svg';
  if (v.includes('sbb') || v.includes('cff') || v.includes('ffs')) return '/icons/rfi/vettori/sbb.svg';
  if (v.includes('öbb') || v.includes('oebb') || v.includes('railjet') || v.includes('nightjet')) return '/icons/rfi/vettori/obb.svg';
  if (v.includes('deutsche bahn') || /\bdb\b/.test(v)) return '/icons/rfi/vettori/db.svg';
  if (v.includes('slovenske') || /\bsz\b/.test(v)) return '/icons/rfi/vettori/sz.svg';
  if (v.includes('leonardo express')) return '/icons/rfi/vettori/regionale.png';
  if (
    v.includes('regionale') ||
    (v.includes('trenitalia') && /^(r|rv|reg|re|arl|s\d*|s?fm\d*)$/.test(c))
  ) {
    return '/icons/rfi/vettori/regionale.png';
  }
  if (v.includes('trenitalia') && c === 'bus') return '/icons/rfi/vettori/busitalia.svg';
  if (v.includes('trenitalia')) return '/icons/rfi/vettori/trenitalia.svg';
  if (/^(s?fm\d*|rv|reg|arl)$/.test(c)) return '/icons/rfi/vettori/regionale.png';
  return null;
}

function resolveLocalCategoriaIcon(categoria: string): string | null {
  const c = categoria
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\s+/g, '');
  const map: Record<string, string> = {
    av: '/icons/rfi/categorie/cat-av.png',
    altavelocita: '/icons/rfi/categorie/cat-av.png',
    'altavelocità': '/icons/rfi/categorie/cat-av.png',
    fr: '/icons/rfi/categorie/cat-fr.svg',
    frecciarossa: '/icons/rfi/categorie/cat-fr.svg',
    fa: '/icons/rfi/categorie/cat-fa.svg',
    frecciargento: '/icons/rfi/categorie/cat-fa.svg',
    fb: '/icons/rfi/categorie/cat-fb.svg',
    frecciabianca: '/icons/rfi/categorie/cat-fb.svg',
    ic: '/icons/rfi/categorie/cat-ic.svg',
    intercity: '/icons/rfi/categorie/cat-ic.svg',
    icn: '/icons/rfi/categorie/cat-icn.png',
    intercitynotte: '/icons/rfi/categorie/cat-icn.png',
    exp: '/icons/rfi/categorie/cat-exp.svg',
    espresso: '/icons/rfi/categorie/cat-exp.svg',
    ec: '/icons/rfi/categorie/cat-ec.png',
    eurocity: '/icons/rfi/categorie/cat-ec.png',
    en: '/icons/rfi/categorie/cat-en.svg',
    euronight: '/icons/rfi/categorie/cat-en.svg',
    nj: '/icons/rfi/categorie/cat-nj.svg',
    rj: '/icons/rfi/categorie/cat-rj.svg',
    tgv: '/icons/rfi/categorie/cat-tgv.svg',
    r: '/icons/rfi/categorie/cat-r.svg',
    reg: '/icons/rfi/categorie/cat-r.svg',
    regionale: '/icons/rfi/categorie/cat-r.svg',
    arl: '/icons/rfi/categorie/cat-r.svg',
    rv: '/icons/rfi/categorie/cat-rv.svg',
    regionaleveloce: '/icons/rfi/categorie/cat-rv.svg',
    re: '/icons/rfi/categorie/cat-re.png',
    regioexpress: '/icons/rfi/categorie/cat-re.png',
    s: '/icons/rfi/categorie/cat-s.svg',
    sfm: '/icons/rfi/categorie/cat-sfm.svg',
    fm: '/icons/rfi/categorie/cat-sfm.svg',
    sfm1: '/icons/rfi/categorie/cat-sfm1.svg',
    fm1: '/icons/rfi/categorie/cat-sfm1.svg',
    sfm2: '/icons/rfi/categorie/cat-sfm2.svg',
    fm2: '/icons/rfi/categorie/cat-sfm2.svg',
    sfm3: '/icons/rfi/categorie/cat-sfm3.svg',
    fm3: '/icons/rfi/categorie/cat-sfm3.svg',
    sfm4: '/icons/rfi/categorie/cat-sfm4.svg',
    fm4: '/icons/rfi/categorie/cat-sfm4.svg',
    sfm5: '/icons/rfi/categorie/cat-sfm5.svg',
    fm5: '/icons/rfi/categorie/cat-sfm5.svg',
    sfm6: '/icons/rfi/categorie/cat-sfm6.svg',
    fm6: '/icons/rfi/categorie/cat-sfm6.svg',
    sfm7: '/icons/rfi/categorie/cat-sfm7.svg',
    fm7: '/icons/rfi/categorie/cat-sfm7.svg',
    fl: '/icons/rfi/categorie/cat-fl.svg',
    met: '/icons/rfi/categorie/cat-met.svg',
    mxp: '/icons/rfi/categorie/cat-mxp.svg',
    leo: '/icons/rfi/categorie/cat-leo.svg',
    bus: '/icons/rfi/categorie/cat-bus.png',
  };
  return map[c] ?? null;
}

interface DemoStationConfig {
  id: number;
  name: string;
  label: string;
}

interface MiniDemoTrain {
  vettore: string;
  vettoreImg?: string | null;
  categoria: string;
  numero: string;
  destinazione: string;
  binario: string | null;
  ritardo: string | null;
}

interface DemoBoardState {
  status: 'loading' | 'ready' | 'error';
  trains: MiniDemoTrain[];
}

const CLIENT_BOARD_TTL_MS = 45_000;
const CLIENT_BOARD_SWR_MAX_MS = 5 * 60_000;
const AUTO_REFRESH_MS = 30_000;
const CAROUSEL_INTERVAL_MS = 5_500;
const DEMO_ROWS_COUNT = 6;
const MAX_CLIENT_BOARD_CACHE = 16;
const SEARCH_DEBOUNCE_MS = 500;
const TRAINS_PER_PAGE = 12;

const LOWERCASE_WORDS = new Set([
  'di',
  'del',
  'della',
  'dello',
  'dei',
  'degli',
  'delle',
  'da',
  'a',
  'in',
  'su',
  'sul',
  'sulla',
  'e',
  'al',
  'alla',
]);
const ACRONYMS = new Set(['FS', 'AV', 'FN', 'M1', 'M2', 'M3', 'M4', 'M5', 'SBB', 'CFF', 'FFS', 'DB', 'SNCF']);

const DEMO_STATIONS: ReadonlyArray<DemoStationConfig> = [
  { id: 1728, name: 'MILANO CENTRALE', label: 'Milano Centrale' },
  { id: 2876, name: 'TORINO PORTA NUOVA', label: 'Torino Porta Nuova' },
  { id: 2416, name: 'ROMA TERMINI', label: 'Roma Termini' },
  { id: 1888, name: 'NAPOLI CENTRALE', label: 'Napoli Centrale' },
  { id: 3009, name: 'VENEZIA S.LUCIA', label: 'Venezia Santa Lucia' },
  { id: 683, name: 'BOLOGNA CENTRALE', label: 'Bologna Centrale' },
  { id: 116, name: 'REGGIO DI CALABRIA CENTRALE', label: 'Reggio di Calabria C.le' },
];

const CAROUSEL_SLIDES: ReadonlyArray<{ key: string; station: DemoStationConfig }> = [
  { key: 'clone-last', station: DEMO_STATIONS[DEMO_STATIONS.length - 1]! },
  ...DEMO_STATIONS.map((station) => ({ key: `slide-${station.id}`, station })),
  { key: 'clone-first', station: DEMO_STATIONS[0]! },
];

const clientBoardCache = new Map<string, RfiBoardResult>();

function getCachedBoard(cacheKey: string): RfiBoardResult | undefined {
  return clientBoardCache.get(cacheKey);
}

function setCachedBoard(cacheKey: string, data: RfiBoardResult) {
  const normalized: RfiBoardResult =
    typeof data.fetchedAt === 'number' ? data : { ...data, fetchedAt: Date.now() };
  if (clientBoardCache.has(cacheKey)) clientBoardCache.delete(cacheKey);
  clientBoardCache.set(cacheKey, normalized);
  while (clientBoardCache.size > MAX_CLIENT_BOARD_CACHE) {
    const oldest = clientBoardCache.keys().next().value;
    if (oldest === undefined) break;
    clientBoardCache.delete(oldest);
  }
}

function normalizeStationCompare(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/\bS\.\s*/g, 'SANTA ')
    .replace(/\bC\.LE\b/g, 'CENTRALE')
    .replace(/\bDI\b/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

function isDepartingAwayFromStation(train: RfiTrainEntry, stationNames: string[]): boolean {
  const dest = train.destinazione?.trim();
  if (!dest) return false;
  if (/capolinea/i.test(dest)) return false;

  const normDest = normalizeStationCompare(dest);
  if (!normDest) return false;

  for (const rawName of stationNames) {
    const normStation = normalizeStationCompare(rawName);
    if (!normStation) continue;
    if (normDest === normStation) return false;
    if (normDest.startsWith(normStation) && normDest.length - normStation.length <= 4) {
      return false;
    }
  }
  return true;
}

function toMiniDemoTrains(
  trains: RfiTrainEntry[] | undefined,
  stationNames: string[],
  limit = DEMO_ROWS_COUNT,
): MiniDemoTrain[] {
  if (!Array.isArray(trains)) return [];
  return trains
    .filter((t) => isDepartingAwayFromStation(t, stationNames))
    .slice(0, limit)
    .map((t) => ({
      vettore: t.vettore,
      vettoreImg: t.vettoreImg ?? null,
      categoria: t.categoria,
      numero: t.numero,
      destinazione: t.destinazione,
      binario: t.binario,
      ritardo: t.ritardo,
    }));
}

function formatOperatorLabel(vettore: string): string {
  const v = vettore.trim().toUpperCase();
  if (!v) return 'Treno';
  if (v.includes('FRECCIAROSSA')) return 'Frecciarossa';
  if (v.includes('FRECCIARGENTO')) return 'Frecciargento';
  if (v.includes('FRECCIABIANCA')) return 'Frecciabianca';
  if (v.includes('ITALO')) return 'Italo';
  if (v.includes('TRENORD')) return 'Trenord';
  if (v.includes('TPER')) return 'Trenitalia Tper';
  if (v.includes('INTERCITY')) return 'Intercity';
  if (v.includes('SNCF')) return 'SNCF';
  if (v.includes('TRENITALIA')) return 'Trenitalia';
  if (v.includes('REGIONALE')) return 'Regionale';
  return formatStationName(vettore);
}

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
  if (vet.includes('TRENITALIA') || vet.includes('INTERCITY')) {
    return { src: '/icons/rfi/trenitalia-colors.png', alt: formatOperatorLabel(vettore), isWide: true };
  }
  return null;
}

/**
 * Stili semantici per le categorie treno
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
 * Emblema mezzo con fallback pulito su icona vettoriale
 */
function OperatorEmblem({
  vettore,
  categoria,
  vettoreImg,
}: {
  vettore: string;
  categoria: string;
  vettoreImg?: string | null;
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
    <span className="inline-flex items-center gap-1.5 text-[12px] font-bold">
      <TrainFront size={15} strokeWidth={2.2} aria-hidden="true" />
      <span className="truncate">{formatOperatorLabel(vettore)}</span>
    </span>
  );
}

/**
 * Vettore per mini-tabellone demo: nessun background aggiunto, lascia gestire al logo stesso.
 */
function MiniOperatorBadge({
  vettore,
  categoria,
  vettoreImg,
}: {
  vettore: string;
  categoria: string;
  vettoreImg?: string | null;
}) {
  const logo = getOperatorLogo(vettore, categoria, vettoreImg);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logo?.src]);

  if (logo && !failed) {
    return (
      <div className="relative flex h-6 w-[78px] shrink-0 items-center justify-start overflow-hidden rounded-[5px]">
        <img
          src={logo.src}
          alt={logo.alt}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain object-left"
        />
      </div>
    );
  }

  return (
    <span className="block max-w-[78px] truncate text-[11px] font-extrabold tracking-tight">
      {formatOperatorLabel(vettore)}
    </span>
  );
}

/**
 * Contenitore cliccabile per la mappa isolata: apre la mappa live al click
 * ignorando eventuali trascinamenti o click su controlli interni.
 */
function ClickableTrainMap({
  trainNumber,
  vehicle,
  route,
  onNavigate,
}: {
  trainNumber: string;
  vehicle: IsolatedTrainVehicle;
  route: IsolatedTrainRoute | null;
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}) {
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);
  const mapUrl = `/map?train=${encodeURIComponent(trainNumber)}`;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointerOriginRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, [role="button"]')) return;

    const origin = pointerOriginRef.current;
    pointerOriginRef.current = null;
    if (origin) {
      const dx = Math.abs(e.clientX - origin.x);
      const dy = Math.abs(e.clientY - origin.y);
      if (dx > 6 || dy > 6) return;
    }

    onNavigate(mapUrl);
  };

  return (
    <div className="min-w-0 lg:sticky lg:top-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#475569]">
          Posizione in tempo reale
        </span>
      </div>
      <div
        onPointerDown={handlePointerDown}
        onClick={handleClick}
        title="Clicca per aprire la mappa live"
        className="cursor-pointer overflow-hidden rounded-[12px]"
      >
        <IsolatedTrainMap
          vehicle={vehicle}
          route={route}
          onOpenMap={(u) => onNavigate(u)}
        />
      </div>
    </div>
  );
}

function MiniDemoBoard({
  label,
  state,
  onOpen,
}: {
  label: string;
  state: DemoBoardState;
  onOpen: () => void;
}) {
  const isLoading = state.status === 'loading';
  const isError = state.status === 'error';
  const visibleTrains = state.trains.slice(0, DEMO_ROWS_COUNT);

  return (
    <div className="overflow-hidden rounded-[13px]">
      {/* Intestazione stazione in colore tema tabellone RFI */}
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center justify-between gap-2 bg-[#2b2e33] px-4 py-3 text-left transition-colors hover:bg-[#353940] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#f6d200] cursor-pointer"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              isLoading
                ? 'bg-white/40 motion-safe:animate-pulse'
                : isError
                  ? 'bg-[#ef4444]'
                  : 'bg-[#22c55e] motion-safe:animate-pulse'
            }`}
            aria-hidden="true"
          />
          <span
            className="truncate text-[16px] font-extrabold tracking-[-0.025em] text-[#fce87b] group-hover:text-white"
            style={{ fontFamily: "'Manrope Variable', sans-serif" }}
          >
            {label}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 shrink-0 text-[12px] font-bold text-[#fce87b]/85 group-hover:text-white">
          <span>Apri</span>
          <ArrowUpRight
            size={15}
            aria-hidden="true"
            className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
          />
        </span>
      </button>

      {/* Header colonne stile RFI */}
      <div
        aria-hidden="true"
        className="grid grid-cols-[80px_50px_minmax(0,1fr)_66px_62px] items-center gap-2 bg-[#f6d200] px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.06em] text-[#111111]"
      >
        <div>Vettore</div>
        <div>N°</div>
        <div>Destinazione</div>
        <div className="text-center">Bin.</div>
        <div className="text-right">Ritardo</div>
      </div>

      {/* Skeleton placeholder mentre carica */}
      {isLoading ? (
        <div
          aria-busy="true"
          aria-label={`Caricamento partenze ${label}`}
          className="divide-y divide-black/15"
        >
          {Array.from({ length: DEMO_ROWS_COUNT }).map((_, i) => (
            <div
              key={i}
              className={`grid grid-cols-[80px_50px_minmax(0,1fr)_66px_62px] items-center gap-2 px-3.5 py-2.5 motion-safe:animate-pulse ${
                i % 2 === 1 ? 'bg-[#4a4d52]' : 'bg-[#fce87b]'
              }`}
            >
              <div className={`h-[20px] w-[70px] rounded ${i % 2 === 1 ? 'bg-white/15' : 'bg-black/10'}`} />
              <div className={`h-[14px] w-10 rounded ${i % 2 === 1 ? 'bg-white/15' : 'bg-black/10'}`} />
              <div className={`h-[15px] w-28 max-w-full rounded ${i % 2 === 1 ? 'bg-white/15' : 'bg-black/10'}`} />
              <div className={`mx-auto h-[16px] w-7 rounded ${i % 2 === 1 ? 'bg-white/15' : 'bg-black/10'}`} />
              <div className={`ml-auto h-[15px] w-11 rounded ${i % 2 === 1 ? 'bg-white/15' : 'bg-black/10'}`} />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="bg-[#fce87b] px-4 py-10 text-center text-[13px] font-semibold text-[#141414]">
          Anteprima non disponibile · Clicca per aprire il tabellone
        </div>
      ) : visibleTrains.length === 0 ? (
        <div className="bg-[#fce87b] px-4 py-10 text-center text-[13px] font-semibold text-[#141414]">
          Nessuna partenza in programma
        </div>
      ) : (
        <ul className="divide-y divide-black/15">
          {visibleTrains.map((t, idx) => {
            const delayMin = parseDelayMinutes(t.ritardo);
            const isCancelled = Boolean(t.ritardo && /cancell|soppr/i.test(t.ritardo));
            const isGreyRow = idx % 2 === 1;
            const isLongPlatform = Boolean(t.binario && t.binario.length > 3);

            const rowBg = isGreyRow
              ? 'bg-[#4a4d52] text-[#fce87b]'
              : 'bg-[#fce87b] text-[#141414]';

            return (
              <li
                key={`${t.numero}-${idx}`}
                className={`grid grid-cols-[80px_50px_minmax(0,1fr)_66px_62px] items-center gap-2 px-3.5 py-2 ${rowBg}`}
              >
                <div className="min-w-0">
                  <MiniOperatorBadge
                    vettore={t.vettore}
                    categoria={t.categoria}
                    vettoreImg={t.vettoreImg}
                  />
                </div>

                <div className="text-[12.5px] font-extrabold tabular-nums">
                  {t.numero}
                </div>

                <div
                  className={`truncate text-[13.5px] font-extrabold tracking-[-0.015em] ${
                    isCancelled ? 'line-through' : ''
                  }`}
                  style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                >
                  {formatStationName(t.destinazione)}
                </div>

                {/* Binario: solo testo normale, nessun badge */}
                <div className="flex justify-center">
                  <span
                    className={`whitespace-nowrap font-extrabold tabular-nums leading-none ${
                      isLongPlatform ? 'text-[10.5px]' : 'text-[12.5px]'
                    } ${
                      t.binario
                        ? ''
                        : isGreyRow
                          ? 'text-white/50'
                          : 'text-black/40'
                    }`}
                  >
                    {t.binario || '—'}
                  </span>
                </div>

                {/* Ritardo: badge solo se Cancellato (emergenza), altrimenti testo in contrasto col tema riga */}
                <div className="flex justify-end">
                  {isCancelled ? (
                    <span className="inline-flex rounded-[5px] bg-[#dc2626] px-1.5 py-0.5 text-[10px] font-bold text-white">
                      Canc.
                    </span>
                  ) : delayMin !== null && delayMin > 0 ? (
                    <span
                      className={`whitespace-nowrap text-[12px] font-extrabold tabular-nums ${
                        isGreyRow ? 'text-[#fce87b]' : 'text-[#4a4d52]'
                      }`}
                    >
                      +{delayMin}'
                    </span>
                  ) : (
                    <span
                      className={`whitespace-nowrap text-[11px] font-semibold ${
                        isGreyRow ? 'text-white/80' : 'text-[#4a4d52]'
                      }`}
                    >
                      In orario
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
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
  const [highContrast, setHighContrast] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('movia.station.highContrast') === '1';
    } catch {
      return false;
    }
  });
  const toggleHighContrast = useCallback(() => {
    setHighContrast((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('movia.station.highContrast', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const isLightMode = !highContrast;
  const initial = useMemo(() => getInitialStationFromUrl(), []);
  const [selectedPlaceId, setSelectedPlaceId] = useState<number | null>(initial.placeId);
  const [selectedStationName, setSelectedStationName] = useState<string | null>(null);
  const [arrivals, setArrivals] = useState<boolean>(initial.arrivals);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<RfiStationEntry[]>([]);
  const [featuredStations, setFeaturedStations] = useState<RfiStationEntry[]>([]);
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

  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : false,
  );
  // Carosello infinito: indice 1..N = stazioni reali, 0 = clone ultima, N+1 = clone prima
  const [trackIdx, setTrackIdx] = useState(1);
  const [transitionEnabled, setTransitionEnabled] = useState(true);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [demoBoards, setDemoBoards] = useState<Record<number, DemoBoardState>>(() =>
    Object.fromEntries(
      DEMO_STATIONS.map((st) => [st.id, { status: 'loading', trains: [] }]),
    ),
  );

  const trackAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const boardAbortRef = useRef<AbortController | null>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const demoControllersRef = useRef<Map<number, AbortController>>(new Map());
  const demoBatchDoneRef = useRef(false);

  const listboxId = useId();
  const searchInputId = useId();

  const stationCount = DEMO_STATIONS.length;
  const activeCarouselIdx = ((trackIdx - 1) % stationCount + stationCount) % stationCount;

  const goNextSlide = useCallback(() => {
    setTransitionEnabled(true);
    setTrackIdx((i) => Math.min(stationCount + 1, i + 1));
  }, [stationCount]);

  const goPrevSlide = useCallback(() => {
    setTransitionEnabled(true);
    setTrackIdx((i) => Math.max(0, i - 1));
  }, []);

  const goToSlide = useCallback((idx: number) => {
    setTransitionEnabled(true);
    setTrackIdx(idx + 1);
  }, []);

  const handleTrackTransitionEnd = useCallback(
    (e: TransitionEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if (trackIdx === 0) {
        setTransitionEnabled(false);
        setTrackIdx(stationCount);
      } else if (trackIdx === stationCount + 1) {
        setTransitionEnabled(false);
        setTrackIdx(1);
      }
    },
    [trackIdx, stationCount],
  );

  // Riabilita la transizione CSS dopo lo snap silenzioso del loop infinito
  useEffect(() => {
    if (transitionEnabled) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setTransitionEnabled(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [transitionEnabled]);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Carica le stazioni principali all'avvio
  useEffect(() => {
    const ac = new AbortController();
    fetch(`${API_HTTP_BASE}/api/rfi/stations?limit=12`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: { total: number; stations: RfiStationEntry[] }) => {
        setFeaturedStations(data.stations || []);
      })
      .catch(() => {
        setFeaturedStations([
          { id: 2876, name: 'TORINO PORTA NUOVA' },
          { id: 3163, name: 'TORINO PORTA SUSA' },
          { id: 2855, name: 'TORINO LINGOTTO' },
          { id: 1728, name: 'MILANO CENTRALE' },
          { id: 1715, name: 'MILANO PORTA GARIBALDI' },
          { id: 2416, name: 'ROMA TERMINI' },
          { id: 683, name: 'BOLOGNA CENTRALE' },
        ]);
      });
    return () => ac.abort();
  }, []);

  // Auto-avanzamento carosello infinito (in pausa al passaggio del mouse, reduced-motion o se la slide attiva è ancora in loading)
  const activeStationId = DEMO_STATIONS[activeCarouselIdx]?.id;
  const isActiveSlideLoading = activeStationId ? demoBoards[activeStationId]?.status === 'loading' : false;
  useEffect(() => {
    if (selectedPlaceId !== null || !isDesktop || carouselPaused || isActiveSlideLoading) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const timer = window.setInterval(() => {
      goNextSlide();
    }, CAROUSEL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [selectedPlaceId, isDesktop, carouselPaused, isActiveSlideLoading, goNextSlide]);

  // Pulizia chiamate demo all'uscita dalla schermata iniziale
  useEffect(() => {
    if (selectedPlaceId === null && isDesktop) return;
    const ctrls = demoControllersRef.current;
    ctrls.forEach((ac) => ac.abort());
    ctrls.clear();
  }, [selectedPlaceId, isDesktop]);

  useEffect(() => {
    const ctrls = demoControllersRef.current;
    return () => {
      ctrls.forEach((ac) => ac.abort());
      ctrls.clear();
    };
  }, []);

  // Idratazione istantanea in un'unica chiamata batch dal backend prewarmato
  useEffect(() => {
    if (selectedPlaceId !== null || !isDesktop || demoBatchDoneRef.current) return;
    demoBatchDoneRef.current = true;
    const ac = new AbortController();
    fetch(`${API_HTTP_BASE}/api/rfi/demo-boards`, { signal: ac.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ boards?: Record<string, RfiBoardResult> }>) : null))
      .then((payload) => {
        if (ac.signal.aborted || !payload?.boards) return;
        const updates: Record<number, DemoBoardState> = {};
        for (const st of DEMO_STATIONS) {
          const b = payload.boards[String(st.id)];
          if (!b || !Array.isArray(b.trains)) continue;
          setCachedBoard(`${st.id}:0`, b);
          updates[st.id] = {
            status: 'ready',
            trains: toMiniDemoTrains(b.trains, [st.name, b.stationName], DEMO_ROWS_COUNT),
          };
        }
        if (Object.keys(updates).length > 0) {
          setDemoBoards((prev) => ({ ...prev, ...updates }));
        }
      })
      .catch(() => {
        // Fallback silenzioso ai fetch per singola stazione
      });
    return () => ac.abort();
  }, [selectedPlaceId, isDesktop]);

  // Fetch prioritario della slide attiva, seguito da prefetch lazy della sola slide successiva
  useEffect(() => {
    if (selectedPlaceId !== null || !isDesktop) return;

    const loadStationDemo = (idx: number) => {
      const st = DEMO_STATIONS[idx];
      if (!st) return;

      const cached = getCachedBoard(`${st.id}:0`);
      const cacheAge = cached ? Date.now() - cached.fetchedAt : Infinity;
      if (cached && cacheAge < CLIENT_BOARD_SWR_MAX_MS) {
        const filtered = toMiniDemoTrains(cached.trains, [st.name, cached.stationName], DEMO_ROWS_COUNT);
        setDemoBoards((prev) =>
          prev[st.id]?.status === 'ready'
            ? prev
            : { ...prev, [st.id]: { status: 'ready', trains: filtered } },
        );
        if (cacheAge < CLIENT_BOARD_TTL_MS) return;
      }

      const ctrls = demoControllersRef.current;
      if (ctrls.has(st.id)) return;

      const ac = new AbortController();
      ctrls.set(st.id, ac);

      if (!cached || cacheAge >= CLIENT_BOARD_SWR_MAX_MS) {
        setDemoBoards((prev) =>
          prev[st.id]?.status === 'ready'
            ? prev
            : { ...prev, [st.id]: { status: 'loading', trains: [] } },
        );
      }

      void (async () => {
        try {
          const res = await fetch(
            `${API_HTTP_BASE}/api/rfi/monitor?placeId=${st.id}&arrivals=false`,
            { signal: ac.signal },
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data: RfiBoardResult = await res.json();
          if (ac.signal.aborted) return;

          setCachedBoard(`${st.id}:0`, data);
          setDemoBoards((prev) => ({
            ...prev,
            [st.id]: {
              status: 'ready',
              trains: toMiniDemoTrains(data.trains, [st.name, data.stationName], DEMO_ROWS_COUNT),
            },
          }));
        } catch (err) {
          if ((err as Error)?.name === 'AbortError' || ac.signal.aborted) return;
          setDemoBoards((prev) =>
            prev[st.id]?.status === 'ready'
              ? prev
              : { ...prev, [st.id]: { status: 'error', trains: [] } },
          );
        } finally {
          if (ctrls.get(st.id) === ac) {
            ctrls.delete(st.id);
          }
        }
      })();
    };

    loadStationDemo(activeCarouselIdx);
    const prefetchTimer = window.setTimeout(() => {
      loadStationDemo((activeCarouselIdx + 1) % stationCount);
    }, 600);

    return () => window.clearTimeout(prefetchTimer);
  }, [selectedPlaceId, isDesktop, activeCarouselIdx, stationCount]);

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
    const cached = getCachedBoard(cacheKey);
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
      setCachedBoard(cacheKey, data);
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
    const activeName =
      board && board.placeId === selectedPlaceId
        ? formatStationName(board.stationName)
        : selectedStationName;
    if (activeName) {
      document.title = `${activeName} · Tabellone Live | Movia`;
    } else {
      document.title = 'Stazioni Live · Movia';
    }
  }, [board, selectedPlaceId, selectedStationName]);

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
    const formatted = formatStationName(station.name);
    const cacheKey = `${station.id}:${arrivals ? '1' : '0'}`;
    const cached = getCachedBoard(cacheKey);
    const hasFreshCache = Boolean(cached && Date.now() - cached.fetchedAt < CLIENT_BOARD_TTL_MS);

    setSelectedPlaceId(station.id);
    setSelectedStationName(formatted);
    setQuery(formatted);
    setDropdownOpen(false);
    setActiveIdx(-1);
    setExpandedKey(null);
    setExpandedTrainNum(null);
    setPage(0);
    setBoardError(null);

    if (hasFreshCache && cached) {
      setBoard(cached);
      setBoardLoading(false);
    } else {
      // Pulisce subito il tabellone precedente così compare lo skeleton di caricamento
      setBoard(null);
      setBoardLoading(true);
    }
  };

  const resetToSearch = () => {
    setSelectedPlaceId(null);
    setSelectedStationName(null);
    setBoard(null);
    setBoardError(null);
    setQuery('');
    setExpandedKey(null);
    setExpandedTrainNum(null);
    setPage(0);
    window.history.replaceState({}, '', '/stazione');
  };

  const isBoardMatchingSelection = Boolean(
    selectedPlaceId !== null &&
      board &&
      board.placeId === selectedPlaceId &&
      board.arrivals === arrivals,
  );
  const showBoardSkeleton =
    selectedPlaceId !== null && !isBoardMatchingSelection && !boardError;

  const activeBoard = isBoardMatchingSelection ? board : null;
  const allTrains = activeBoard?.trains || [];
  const totalPages = Math.max(1, Math.ceil(allTrains.length / TRAINS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * TRAINS_PER_PAGE;
  const pagedTrains = allTrains.slice(pageStart, pageStart + TRAINS_PER_PAGE);

  const displayStationName = activeBoard?.stationName
    ? formatStationName(activeBoard.stationName)
    : selectedStationName || 'Caricamento stazione…';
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
        {/* Stato 1: Ricerca stazione (2 colonne su desktop con carosello infinito singolo a destra) */}
        <section
          aria-label="Ricerca stazione ferroviaria"
          className={selectedPlaceId === null ? 'py-10 sm:py-16' : 'border-b border-[#e8e8e8] py-5'}
          style={
            selectedPlaceId === null && isDesktop
              ? {
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) minmax(440px, 0.96fr)',
                  alignItems: 'start',
                  gap: '3rem',
                }
              : undefined
          }
        >
          <div className="min-w-0">
            {selectedPlaceId === null && (
              <div className="mb-9">
                <h1
                  className="text-[clamp(36px,4.5vw,64px)] font-extrabold leading-[1.03] tracking-[-0.055em] text-[#111111]"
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

                <p className="mt-6 max-w-[34em] text-[clamp(16px,1.15vw,18px)] leading-[1.6] tracking-[-0.015em] text-[#56585e]">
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

            {/* Stazioni principali */}
            {selectedPlaceId === null && featuredStations.length > 0 && (
              <div className="mt-10">
                <h2 className="mb-4 text-[13px] font-semibold uppercase tracking-[0.1em] text-[#56585e]">
                  Stazioni principali
                </h2>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-0 border-t border-[#e8e8e8]">
                  {featuredStations.map((s) => (
                    <li key={s.id} className="border-b border-[#e8e8e8]">
                      <button
                        type="button"
                        onClick={() => selectStation(s)}
                        className="group flex min-h-[54px] w-full items-center justify-between gap-3 py-2.5 text-left transition-colors hover:text-[#1959ee] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1959ee] cursor-pointer"
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <span
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#eff5ff] text-[#1959ee] transition-colors group-hover:bg-[#1959ee] group-hover:text-white"
                            aria-hidden="true"
                          >
                            <TrainFront size={16} />
                          </span>
                          <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-[#111111] group-hover:text-[#1959ee]">
                            {formatStationName(s.name)}
                          </span>
                        </span>
                        <ArrowUpRight
                          size={16}
                          aria-hidden="true"
                          className="shrink-0 text-[#56585e] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#1959ee]"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Colonna destra solo Web PC: carosello orizzontale infinito singolo stile Prime Video */}
          {selectedPlaceId === null && isDesktop && (
            <aside
              aria-label="Anteprima tabelloni principali"
              aria-roledescription="carousel"
              onMouseEnter={() => setCarouselPaused(true)}
              onMouseLeave={() => setCarouselPaused(false)}
              onFocusCapture={() => setCarouselPaused(true)}
              onBlurCapture={() => setCarouselPaused(false)}
              className="min-w-0 pt-1"
            >
              <div className="relative flex items-center gap-2">
                {/* Freccia sinistra stile Prime Video */}
                <button
                  type="button"
                  aria-label="Stazione precedente"
                  onClick={goPrevSlide}
                  className="inline-flex h-10 w-8 shrink-0 items-center justify-center rounded-[10px] text-[#56585e] transition-colors hover:bg-[#f4f6fa] hover:text-[#111111] focus-visible:outline-2 focus-visible:outline-[#1959ee] cursor-pointer"
                >
                  <ChevronLeft size={22} strokeWidth={2.2} aria-hidden="true" />
                </button>

                {/* Viewport singolo elemento a scorrimento orizzontale infinito */}
                <div className="min-w-0 flex-1 overflow-hidden rounded-[13px]">
                  <div
                    onTransitionEnd={handleTrackTransitionEnd}
                    className={`flex ${
                      transitionEnabled
                        ? 'transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none'
                        : ''
                    }`}
                    style={{ transform: `translateX(-${trackIdx * 100}%)` }}
                  >
                    {CAROUSEL_SLIDES.map(({ key, station }, slidePosition) => {
                      const isCurrent = slidePosition === trackIdx;
                      return (
                        <div
                          key={key}
                          aria-hidden={!isCurrent}
                          className="w-full shrink-0"
                        >
                          <MiniDemoBoard
                            label={station.label}
                            state={demoBoards[station.id] ?? { status: 'loading', trains: [] }}
                            onOpen={() => selectStation({ id: station.id, name: station.name })}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Freccia destra stile Prime Video */}
                <button
                  type="button"
                  aria-label="Stazione successiva"
                  onClick={goNextSlide}
                  className="inline-flex h-10 w-8 shrink-0 items-center justify-center rounded-[10px] text-[#56585e] transition-colors hover:bg-[#f4f6fa] hover:text-[#111111] focus-visible:outline-2 focus-visible:outline-[#1959ee] cursor-pointer"
                >
                  <ChevronRight size={22} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>

              {/* Pallini indicatori stile Prime Video */}
              <div
                role="tablist"
                aria-label="Seleziona stazione nell'anteprima"
                className="mt-4 flex items-center justify-center gap-2"
              >
                {DEMO_STATIONS.map((st, idx) => {
                  const active = idx === activeCarouselIdx;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={st.label}
                      title={st.label}
                      onClick={() => goToSlide(idx)}
                      className={`h-2 rounded-full transition-all duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer ${
                        active
                          ? 'w-6 bg-[#1959ee]'
                          : 'w-2 bg-[#cbd5e1] hover:bg-[#94a3b8]'
                      }`}
                    />
                  );
                })}
              </div>
            </aside>
          )}
        </section>

        {/* Stato 2: Tabellone Live Stazione */}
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
                  {showBoardSkeleton ? (
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[#56585e]">
                      <RefreshCw size={14} className="text-[#1959ee] motion-safe:animate-spin" aria-hidden="true" />
                      Caricamento tabellone…
                    </span>
                  ) : (
                    activeBoard?.updatedAt && (
                      <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[#56585e]">
                        <Clock3 size={15} aria-hidden="true" />
                        Aggiornato alle <time className="tabular-nums font-semibold text-[#111111]">{activeBoard.updatedAt}</time>
                      </span>
                    )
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

              {/* Controlli Partenze / Arrivi (primario) + Alto contrasto + Aggiorna */}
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
                      setExpandedKey(null);
                      setExpandedTrainNum(null);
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
                      setExpandedKey(null);
                      setExpandedTrainNum(null);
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
                  role="switch"
                  aria-checked={highContrast}
                  onClick={toggleHighContrast}
                  title="Attiva o disattiva la modalità alto contrasto giallo/grigio RFI"
                  className={`inline-flex min-h-[46px] items-center gap-2 rounded-[12px] border px-3.5 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1959ee] cursor-pointer ${
                    highContrast
                      ? 'border-[#111111] bg-[#f6d200] text-[#111111] hover:bg-[#fae05c]'
                      : 'border-[#d6dae2] bg-[#f5f7fb] text-[#334155] hover:bg-[#e9edf5]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-2.5 w-2.5 rounded-full border ${
                      highContrast
                        ? 'border-[#111111] bg-[#111111]'
                        : 'border-[#94a3b8] bg-white'
                    }`}
                  />
                  <span>Modalità alto contrasto</span>
                </button>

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

            {/* Errore caricamento (emergenza) */}
            {boardError && (
              <div
                role="alert"
                className="mt-6 mb-6 rounded-[14px] border border-[#b91c1c] bg-[#fef2f2] px-5 py-4 text-[15px] font-semibold text-[#991b1b]"
              >
                {boardError}
              </div>
            )}

            {/* Skeleton immediato al caricamento iniziale o al cambio stazione */}
            {showBoardSkeleton && (
              <div className="mt-6" aria-busy="true" aria-label={`Caricamento tabellone ${displayStationName}`}>
                <div
                  aria-hidden="true"
                  className={`hidden lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(200px,1fr)_84px_96px_84px_220px_28px] items-center gap-3 rounded-t-[12px] px-3.5 py-2 text-[11px] font-extrabold uppercase tracking-[0.06em] ${
                    isLightMode
                      ? 'bg-[#eef2f6] text-[#1e293b] border-x border-t border-black/10'
                      : 'bg-[#f6d200] text-[#111111]'
                  }`}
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

                <div className="divide-y divide-black/10 overflow-hidden rounded-b-[12px] rounded-t-[12px] lg:rounded-t-none border border-black/10">
                  {Array.from({ length: 8 }).map((_, i) => {
                    const isGrey = i % 2 === 1;
                    const rowClass = isLightMode
                      ? isGrey
                        ? 'bg-[#f4f6fa]'
                        : 'bg-white'
                      : isGrey
                        ? 'bg-[#4a4d52]'
                        : 'bg-[#fce87b]';
                    const barClass = isLightMode
                      ? 'bg-[#e2e8f0]'
                      : isGrey
                        ? 'bg-white/15'
                        : 'bg-black/10';

                    return (
                      <div
                        key={i}
                        className={`px-3.5 py-3 motion-safe:animate-pulse ${rowClass}`}
                      >
                        <div className="flex items-center justify-between gap-3 lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(200px,1fr)_84px_96px_84px_220px_28px] lg:items-center">
                          <div className={`h-5 w-14 rounded ${barClass}`} />
                          <div className={`h-6 w-20 rounded ${barClass}`} />
                          <div className={`hidden lg:block mx-auto h-4 w-8 rounded ${barClass}`} />
                          <div className={`hidden lg:block h-4 w-12 rounded ${barClass}`} />
                          <div className={`h-5 w-44 max-w-full rounded ${barClass}`} />
                          <div className={`hidden lg:block mx-auto h-4 w-10 rounded ${barClass}`} />
                          <div className={`h-5 w-10 lg:mx-auto rounded ${barClass}`} />
                          <div className={`hidden lg:block mx-auto h-3 w-3 rounded-full ${barClass}`} />
                          <div className={`hidden lg:block h-3.5 w-44 rounded ${barClass}`} />
                          <div className="hidden lg:block" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Stato vuoto */}
            {!showBoardSkeleton && activeBoard && allTrains.length === 0 && (
              <div className="border-y border-[#e8e8e8] py-16 text-center">
                <p className="text-[17px] font-semibold text-[#111111]">
                  Nessun treno in programma al momento
                </p>
              </div>
            )}

            {/* Intestazione colonne desktop */}
            {!showBoardSkeleton && pagedTrains.length > 0 && (
              <div
                aria-hidden="true"
                className={`mt-6 hidden lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(200px,1fr)_84px_96px_84px_220px_28px] items-center gap-3 rounded-t-[12px] px-3.5 py-2 text-[11px] font-extrabold uppercase tracking-[0.06em] ${
                  isLightMode
                    ? 'bg-[#eef2f6] text-[#1e293b] border-x border-t border-black/10'
                    : 'bg-[#f6d200] text-[#111111]'
                }`}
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

            {/* Lista treni slim */}
            {!showBoardSkeleton && pagedTrains.length > 0 && (
              <ul className="mt-6 lg:mt-0 divide-y divide-black/15 overflow-hidden rounded-[12px] lg:rounded-t-none border border-black/15">
                {pagedTrains.map((t, idx) => {
                  const rowKey = `${t.numero}-${t.orario}-${pageStart + idx}`;
                  const panelId = `train-details-${pageStart + idx}`;
                  const isExpanded = expandedKey === rowKey;
                  const cat = getCategoryStyle(t.categoria, t.vettore);
                  const delayMin = parseDelayMinutes(t.ritardo);
                  const isCancelled = Boolean(t.ritardo && /cancell|soppr/i.test(t.ritardo));
                  const hasDetails = t.fermate.length > 0 || Boolean(t.note) || Boolean(t.numero);
                  const destinationFormatted = formatStationName(t.destinazione);
                  const isGreyRow = idx % 2 === 1;
                  const isLongPlatform = Boolean(t.binario && t.binario.length > 3);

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

                  const rowBg = isCancelled && isLightMode
                    ? 'bg-[#fee2e2] text-[#7f1d1d]'
                    : isLightMode
                      ? isGreyRow
                        ? 'bg-[#f4f6fa] text-[#111827] hover:bg-[#eaedf3]'
                        : 'bg-white text-[#111827] hover:bg-[#f8fafc]'
                      : isGreyRow
                        ? 'bg-[#4a4d52] text-[#fce87b] hover:bg-[#565a60]'
                        : 'bg-[#fce87b] text-[#141414] hover:bg-[#fae05c]';

                  const mutedText = isCancelled && isLightMode
                    ? 'text-[#7f1d1d]/85'
                    : isLightMode
                      ? 'text-[#475569]'
                      : isGreyRow
                        ? 'text-white/90'
                        : 'text-[#2b2b2b]';

                  // Emergenza (Cancellato) = badge; Ritardo = solo testo rosso in light mode, testo invertito in alto contrasto
                  const delayDisplay = isCancelled ? (
                    <span className="inline-flex items-center rounded-[6px] bg-[#dc2626] px-2 py-0.5 text-[11px] font-bold text-white">
                      Cancellato
                    </span>
                  ) : delayMin !== null && delayMin > 0 ? (
                    <span
                      className={`text-[13.5px] font-extrabold tabular-nums ${
                        isLightMode
                          ? 'text-[#dc2626]'
                          : isGreyRow
                            ? 'text-[#fce87b]'
                            : 'text-[#4a4d52]'
                      }`}
                    >
                      +{delayMin}'
                    </span>
                  ) : t.ritardo ? (
                    <span
                      className={`text-[12.5px] font-bold ${
                        isLightMode
                          ? 'text-[#dc2626]'
                          : isGreyRow
                            ? 'text-[#fce87b]'
                            : 'text-[#4a4d52]'
                      }`}
                    >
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
                          !isLightMode && isGreyRow
                            ? 'bg-[#fce87b] ring-2 ring-[#fce87b]/35'
                            : 'bg-[#16a34a] ring-2 ring-[#16a34a]/30'
                        }`}
                      />
                    </span>
                  ) : null;

                  const localCatImg = isLightMode ? resolveLocalCategoriaIcon(t.categoria) : null;
                  const resolvedCatImg = localCatImg ?? t.categoriaImg;
                  const isMonoCat =
                    isLightMode &&
                    Boolean(localCatImg) &&
                    /cat-(av|re|ec)\.png$/i.test(localCatImg ?? '');
                  const categoryDisplay = resolvedCatImg ? (
                    <img
                      src={resolvedCatImg}
                      alt={t.categoria || cat.label}
                      className={`h-5 w-auto max-w-[54px] object-contain${isMonoCat ? ' brightness-0' : ''}`}
                    />
                  ) : (
                    <span className="text-[12.5px] font-extrabold tracking-wide">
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
                        <div className="flex flex-col gap-1.5 lg:grid lg:grid-cols-[68px_112px_62px_68px_minmax(200px,1fr)_84px_96px_84px_220px_28px] lg:items-center lg:gap-3">
                          {/* 1. ORARIO */}
                          <div className="flex items-center justify-between gap-2 lg:block">
                            <time
                              className="block text-[17px] sm:text-[18px] font-extrabold leading-none tabular-nums tracking-[-0.02em]"
                              style={{ fontFamily: "'Manrope Variable', sans-serif" }}
                            >
                              {t.orario}
                            </time>

                            {/* Mobile: In partenza + Ritardo + Binario (testo normale) */}
                            <div className="flex items-center gap-3 lg:hidden">
                              {departingDot}
                              {delayDisplay}
                              <span
                                aria-label={
                                  t.binario ? `Binario ${t.binario}` : 'Binario non assegnato'
                                }
                                className={`whitespace-nowrap font-extrabold tabular-nums ${
                                  isLongPlatform ? 'text-[12px]' : 'text-[13px]'
                                } ${t.binario ? '' : 'opacity-50'}`}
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
                              vettoreImg={
                                isLightMode
                                  ? resolveLocalVettoreIcon(t.vettore, t.categoria) ?? t.vettoreImg
                                  : t.vettoreImg
                              }
                            />
                            <div className="flex items-center gap-2 lg:hidden">
                              {categoryDisplay}
                              <span className="text-[15px] font-extrabold tabular-nums">
                                {t.numero}
                              </span>
                            </div>
                          </div>

                          {/* 3. CATEGORIA DESKTOP */}
                          <div className="hidden lg:flex lg:items-center lg:justify-center">
                            {categoryDisplay}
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
                          <div className="hidden lg:flex lg:justify-center">{delayDisplay}</div>

                          {/* 7. BINARIO DESKTOP (testo normale, nessun badge) */}
                          <div className="hidden lg:flex lg:justify-center">
                            <span
                              aria-label={
                                t.binario ? `Binario ${t.binario}` : 'Binario non assegnato'
                              }
                              className={`whitespace-nowrap font-extrabold tabular-nums leading-none ${
                                isLongPlatform ? 'text-[12.5px]' : 'text-[15px]'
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

                          {/* 9. COLONNA INFORMAZIONI */}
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

                      {/* Dettaglio espanso: SX Fermate (testo pulito, zero badge), DX Mappa cliccabile */}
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
                                <div className="border-t border-black/10 bg-white px-4 py-4 text-[#111111] sm:px-5 sm:py-5">
                                  <div
                                    className={`grid items-start gap-6 ${
                                      showTrackMap ? 'lg:grid-cols-[minmax(0,1fr)_460px]' : 'grid-cols-1'
                                    }`}
                                  >
                                    {/* Sinistra: Riepilogo testuale + Note + Timeline cronologica fermate */}
                                    <div className="flex min-w-0 flex-col gap-3">
                                      {(t.note || trackInfo?.route?.lastDetectedStopName || overallDelayMin !== null) && (
                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px]">
                                          {overallDelayMin !== null && (
                                            <span
                                              className={`font-extrabold tabular-nums ${
                                                overallDelayMin > 0
                                                  ? 'text-[#dc2626]'
                                                  : overallDelayMin < 0
                                                    ? 'text-[#1959ee]'
                                                    : 'text-[#15803d]'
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
                                            <span className="font-medium text-[#475569]">
                                              Ultimo rilevamento:{' '}
                                              <strong className="font-semibold text-[#0f172a]">
                                                {formatStationName(trackInfo.route.lastDetectedStopName)}
                                              </strong>
                                            </span>
                                          )}
                                          {t.note && (
                                            <span className="inline-flex items-center gap-1.5 font-medium text-[#1e293b]">
                                              <Info size={14} className="shrink-0 text-[#1959ee]" aria-hidden="true" />
                                              <span>{t.note}</span>
                                            </span>
                                          )}
                                        </div>
                                      )}

                                      {totalStops > 0 && (
                                        <div className="flex-1">
                                          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[#e5e9f0] pb-2">
                                            <h3 className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#475569]">
                                              {useVtStops
                                                ? 'Percorso e orari ViaggiaTreno'
                                                : arrivals
                                                  ? 'Fermate effettuate'
                                                  : 'Fermate successive'}
                                            </h3>
                                            <span className="text-[12px] font-semibold tabular-nums text-[#64748b]">
                                              {totalStops} {totalStops === 1 ? 'fermata' : 'fermate'}
                                            </span>
                                          </div>

                                          {useVtStops ? (
                                            <ol className="relative max-h-[420px] overflow-y-auto pr-1.5">
                                              {vtStops!.map((s, sIdx) => {
                                                const isFirst = sIdx === 0;
                                                const isLast = sIdx === vtStops!.length - 1;
                                                const fallbackDelayMin =
                                                  overallDelayMin !== null && !s.isPassed ? overallDelayMin : null;
                                                const rawStopDelayMin =
                                                  typeof s.delaySec === 'number' && Number.isFinite(s.delaySec) && s.delaySec !== 0
                                                    ? Math.round(s.delaySec / 60)
                                                    : null;
                                                const effectiveDelayMin = rawStopDelayMin ?? fallbackDelayMin;

                                                const applyFallbackDelay = (
                                                  schedMs: number | undefined,
                                                  realMs: number | undefined,
                                                ) => {
                                                  if (realMs !== undefined && schedMs !== undefined && realMs !== schedMs) {
                                                    return realMs;
                                                  }
                                                  if (
                                                    schedMs !== undefined &&
                                                    !s.isPassed &&
                                                    effectiveDelayMin !== null &&
                                                    effectiveDelayMin !== 0
                                                  ) {
                                                    return schedMs + effectiveDelayMin * 60_000;
                                                  }
                                                  return realMs ?? schedMs;
                                                };

                                                const arrSchedMs = isFirst ? undefined : (s.scheduledArrivalMs ?? s.scheduledTimeMs);
                                                const arrRealMs = isFirst
                                                  ? undefined
                                                  : applyFallbackDelay(arrSchedMs, s.realArrivalMs ?? s.arrivalTimeMs ?? s.realTimeMs);
                                                const arrSchedStr = formatStopTimeMs(arrSchedMs);
                                                const arrRealStr = formatStopTimeMs(arrRealMs);
                                                const arrDiff = Boolean(arrSchedStr && arrRealStr && arrSchedStr !== arrRealStr);

                                                const depSchedMs = isLast ? undefined : (s.scheduledDepartureMs ?? s.scheduledTimeMs);
                                                const depRealMs = isLast
                                                  ? undefined
                                                  : applyFallbackDelay(depSchedMs, s.realDepartureMs ?? s.realTimeMs);
                                                const depSchedStr = formatStopTimeMs(depSchedMs);
                                                const depRealStr = formatStopTimeMs(depRealMs);
                                                const depDiff = Boolean(depSchedStr && depRealStr && depSchedStr !== depRealStr);

                                                const isLate = effectiveDelayMin !== null && effectiveDelayMin > 0;
                                                const isEarly = effectiveDelayMin !== null && effectiveDelayMin < 0;
                                                const realColor = isLate
                                                  ? 'text-[#dc2626]'
                                                  : isEarly
                                                    ? 'text-[#1959ee]'
                                                    : 'text-[#0f766e]';

                                                const renderDetailBlock = (
                                                  kind: 'arr' | 'dep',
                                                  sched: string | null,
                                                  real: string | null,
                                                  diff: boolean,
                                                ) => {
                                                  if (!sched && !real) return null;
                                                  const isArr = kind === 'arr';
                                                  const schedLabel = isArr ? 'Arrivo programmato' : 'Partenza programmata';
                                                  const liveLabel = s.isPassed
                                                    ? isArr
                                                      ? 'Arrivo effettivo'
                                                      : 'Partenza effettiva'
                                                    : isArr
                                                      ? 'Arrivo stimato'
                                                      : 'Partenza stimata';

                                                  return (
                                                    <div className="my-0.5 ml-0.5 flex flex-col gap-0.5 border-l-2 border-dashed border-[#cbd5e1] pl-3 py-0.5 text-[12px]">
                                                      <div className="flex items-center justify-between gap-4 text-[#64748b]">
                                                        <span className="font-normal">{schedLabel}</span>
                                                        <span
                                                          className={`font-mono tabular-nums ${
                                                            diff ? 'text-[#94a3b8] line-through' : 'font-medium text-[#475569]'
                                                          }`}
                                                        >
                                                          {sched ?? real}
                                                        </span>
                                                      </div>
                                                      {real && (diff || s.isPassed) && (
                                                        <div className="flex items-center justify-between gap-4 text-[#334155]">
                                                          <span className="font-medium text-[#475569]">{liveLabel}</span>
                                                          <span className="font-mono font-semibold tabular-nums text-[#0f172a]">
                                                            {real}
                                                          </span>
                                                        </div>
                                                      )}
                                                    </div>
                                                  );
                                                };

                                                return (
                                                  <li key={`${s.id}-${sIdx}`} className="relative flex gap-3">
                                                    {/* Barra verticale continua della linea */}
                                                    <div className="relative flex w-4 shrink-0 flex-col items-center">
                                                      <span
                                                        aria-hidden="true"
                                                        className={`w-[3px] flex-1 ${
                                                          isFirst
                                                            ? 'bg-transparent'
                                                            : s.isPassed || s.isNext
                                                              ? 'bg-[#1959ee]'
                                                              : 'bg-[#e2e8f0]'
                                                        }`}
                                                      />
                                                      <span
                                                        className={`relative z-10 shrink-0 rounded-full ${
                                                          s.isNext
                                                            ? 'h-3 w-3 bg-[#1959ee] ring-4 ring-[#1959ee]/20'
                                                            : isFirst || isLast
                                                              ? 'h-2.5 w-2.5 bg-[#0f172a]'
                                                              : s.isPassed
                                                                ? 'h-2 w-2 bg-[#1959ee]'
                                                                : 'h-2.5 w-2.5 border-2 border-[#cbd5e1] bg-white'
                                                        }`}
                                                      />
                                                      <span
                                                        aria-hidden="true"
                                                        className={`w-[3px] flex-1 ${
                                                          isLast
                                                            ? 'bg-transparent'
                                                            : s.isPassed
                                                              ? 'bg-[#1959ee]'
                                                              : 'bg-[#e2e8f0]'
                                                        }`}
                                                      />
                                                    </div>

                                                    {/* Contenuto fermata: gerarchia netta Stazione > Orari */}
                                                    <div className="min-w-0 flex-1 py-1">
                                                      {!isFirst && renderDetailBlock('arr', arrSchedStr, arrRealStr, arrDiff)}

                                                      <div
                                                        className={`flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 ${
                                                          s.isNext ? 'bg-[#eff5ff]' : ''
                                                        }`}
                                                      >
                                                        <span className="truncate text-[15px] font-bold tracking-[-0.01em] text-[#0f172a]">
                                                          {formatStationName(s.name)}
                                                        </span>
                                                        <div className="flex shrink-0 items-center gap-2.5">
                                                          {effectiveDelayMin !== null && effectiveDelayMin !== 0 && (arrDiff || depDiff) && (
                                                            <span
                                                              className={`text-[12.5px] font-extrabold tabular-nums ${
                                                                effectiveDelayMin > 0
                                                                  ? 'text-[#dc2626]'
                                                                  : 'text-[#1959ee]'
                                                              }`}
                                                            >
                                                              {effectiveDelayMin > 0 ? `+${effectiveDelayMin}'` : `${effectiveDelayMin}'`}
                                                            </span>
                                                          )}
                                                          {s.platformLabel && (
                                                            <span
                                                              className={`rounded-[7px] border px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.03em] ${
                                                                s.isPassed
                                                                  ? 'border-[#e2e8f0] bg-[#f1f5f9] text-[#475569]'
                                                                  : 'border-[#cbd5e1] bg-white text-[#1e293b]'
                                                              }`}
                                                            >
                                                              {s.platformLabel}
                                                            </span>
                                                          )}
                                                        </div>
                                                      </div>

                                                      {!isLast && renderDetailBlock('dep', depSchedStr, depRealStr, depDiff)}
                                                    </div>
                                                  </li>
                                                );
                                              })}
                                            </ol>
                                          ) : (
                                            <ol className="relative max-h-[420px] overflow-y-auto pr-1.5 space-y-0.5">
                                              {t.fermate.map((f, fIdx) => {
                                                const isFirst = fIdx === 0;
                                                const isLast = fIdx === t.fermate.length - 1;
                                                return (
                                                  <li
                                                    key={`${f.stazione}-${fIdx}`}
                                                    className="relative flex items-center gap-3 rounded-[9px] px-2.5 py-2 text-[13px] hover:bg-[#f8fafc]"
                                                  >
                                                    {f.orario ? (
                                                      <time className="w-[44px] shrink-0 font-mono text-[12.5px] font-bold tabular-nums text-[#1346c4]">
                                                        {f.orario}
                                                      </time>
                                                    ) : (
                                                      <span className="w-[44px] shrink-0" />
                                                    )}
                                                    <div className="relative flex w-4 shrink-0 items-center justify-center self-stretch">
                                                      {!isFirst && (
                                                        <span
                                                          aria-hidden="true"
                                                          className="absolute -top-2 bottom-1/2 w-[2px] bg-[#1959ee]/30"
                                                        />
                                                      )}
                                                      {!isLast && (
                                                        <span
                                                          aria-hidden="true"
                                                          className="absolute top-1/2 -bottom-2 w-[2px] bg-[#1959ee]/30"
                                                        />
                                                      )}
                                                      <span
                                                        className={`relative z-10 shrink-0 rounded-full ${
                                                          isFirst || isLast
                                                            ? 'h-2.5 w-2.5 bg-[#0f172a]'
                                                            : 'h-2.5 w-2.5 border-2 border-[#1959ee] bg-white'
                                                        }`}
                                                      />
                                                    </div>
                                                    <span
                                                      className={`truncate text-[#0f172a] ${
                                                        isFirst || isLast ? 'font-bold' : 'font-medium'
                                                      }`}
                                                    >
                                                      {formatStationName(f.stazione)}
                                                    </span>
                                                  </li>
                                                );
                                              })}
                                            </ol>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Destra: Mappa isolata cliccabile */}
                                    {showTrackMap && trackInfo?.vehicle && (
                                      <ClickableTrainMap
                                        trainNumber={t.numero}
                                        vehicle={trackInfo.vehicle}
                                        route={trackInfo.route ?? null}
                                        onNavigate={onNavigate}
                                      />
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
            {!showBoardSkeleton && allTrains.length > 0 && (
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

            {/* Avvisi di stazione RFI in fondo (emergenza) */}
            {!showBoardSkeleton && activeBoard?.avvisi && activeBoard.avvisi.length > 0 && (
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
                    {activeBoard.avvisi.map((msg, i) => (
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
