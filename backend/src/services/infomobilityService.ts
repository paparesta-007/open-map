import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { ServiceAlertNotice, VehicleType } from '../types.js';

export type InfomobilityFeedFormat = 'viaggiatreno-json' | 'rss' | 'gtfs-rt-alerts';

export interface InfomobilitySourceConfig {
  id: string;
  name: string;
  format: InfomobilityFeedFormat;
  url: string;
  feedIds?: string[];
  operators?: string[];
  cities?: string[];
  vehicleTypes?: VehicleType[];
  enabled?: boolean;
}

export interface InfomobilityConfigFile {
  version: number;
  cacheTtlMs?: number;
  sources: InfomobilitySourceConfig[];
}

export interface InfomobilityQuery {
  feedId?: string;
  line?: string;
  operator?: string;
  city?: string;
  vehicleType?: VehicleType;
}

interface ParsedAlert extends ServiceAlertNotice {
  sourceId: string;
  affectedLines: string[];
  isNetworkWide?: boolean;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const ERROR_CACHE_TTL_MS = 2 * 60_000;
const FETCH_TIMEOUT_MS = 3_500;
const MAX_ALERTS_PER_SOURCE = 40;
const MAX_GTFS_RT_ALERTS_PER_SOURCE = 500;

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&agrave;': 'à',
  '&egrave;': 'è',
  '&eacute;': 'é',
  '&igrave;': 'ì',
  '&ograve;': 'ò',
  '&ugrave;': 'ù',
  '&rsquo;': '’',
  '&lsquo;': '‘',
  '&ldquo;': '“',
  '&rdquo;': '”',
  '&ndash;': '–',
  '&mdash;': '—',
};

function cleanText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi, (ent) => {
      const lower = ent.toLowerCase();
      if (HTML_ENTITY_MAP[lower]) return HTML_ENTITY_MAP[lower];
      if (lower.startsWith('&#x')) {
        const code = parseInt(lower.slice(3, -1), 16);
        return Number.isFinite(code) ? String.fromCharCode(code) : ' ';
      }
      if (lower.startsWith('&#')) {
        const code = parseInt(lower.slice(2, -1), 10);
        return Number.isFinite(code) ? String.fromCharCode(code) : ' ';
      }
      return ent;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLinesFromText(text: string): string[] {
  const found = new Set<string>();
  // Match "linea 4", "linee 4, 15, 68", "metro M1", "tram 9", "bus 55", "SFM 3", "REG 26973"
  const groupRe =
    /\b(?:line[ae]|tram|bus|metro|sfm|treno|treni)\s+([a-z]?\d{1,5}[a-z]?(?:\s*(?:,|\/|e|ed|-)\s*[a-z]?\d{1,5}[a-z]?)*)/gi;
  let m: RegExpExecArray | null;
  while ((m = groupRe.exec(text)) !== null) {
    const tokens = m[1].split(/\s*(?:,|\/|\be\b|\bed\b|-)\s*/i);
    for (const tok of tokens) {
      const norm = tok.trim().toUpperCase();
      if (norm && norm.length <= 8) found.add(norm);
    }
  }
  const metroRe = /\b(M[1-5]|ME[ABC])\b/g;
  while ((m = metroRe.exec(text)) !== null) {
    found.add(m[1].toUpperCase());
  }
  if (/\b(?:metropolitana|metro)\b/i.test(text) && !/\b(?:M[1-5]|ME[ABC])\b/i.test(text)) {
    found.add('METRO');
  }
  return Array.from(found);
}

function normalizeLineCode(line?: string): string {
  if (!line) return '';
  return line
    .trim()
    .toUpperCase()
    .replace(/^(?:LINEA|TRAM|BUS|METRO)\s+/i, '')
    .trim();
}

export function parseViaggiatrenoNewsJson(
  payload: unknown,
  source: Pick<InfomobilitySourceConfig, 'id' | 'name'>,
): ParsedAlert[] {
  if (!Array.isArray(payload)) return [];
  const alerts: ParsedAlert[] = [];
  for (const row of payload as Array<Record<string, unknown>>) {
    const title = typeof row.titolo === 'string' ? cleanText(row.titolo) : '';
    const body = typeof row.testo === 'string' ? cleanText(row.testo) : '';
    if (!title && !body) continue;
    // Skip generic boilerplate banner with empty body
    if (title.toLowerCase() === 'trenitalia informa' && !body) continue;
    const isPriority = row.primoPiano === true || row.primoPiano === 'true';
    const tsRaw = Number(row.data ?? NaN);
    const timestampMs =
      Number.isFinite(tsRaw) && tsRaw > 1_000_000_000_000 ? tsRaw : undefined;
    const combined = `${title} ${body}`;
    const affectedLines = extractLinesFromText(combined);
    alerts.push({
      sourceId: source.id,
      source: source.name,
      title: title || source.name,
      text: body || title,
      timestampMs,
      priority: isPriority ? 'high' : 'normal',
      affectedLines,
      isNetworkWide: isPriority || affectedLines.length === 0,
    });
    if (alerts.length >= MAX_ALERTS_PER_SOURCE) break;
  }
  return alerts;
}

export function parseRssFeedXml(
  xml: string,
  source: Pick<InfomobilitySourceConfig, 'id' | 'name'>,
): ParsedAlert[] {
  if (!xml || xml.length < 20) return [];
  const alerts: ParsedAlert[] = [];
  const itemRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let match: RegExpExecArray | null;

  const readTag = (block: string, tag: string): string => {
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = re.exec(block);
    return m?.[1] ? cleanText(m[1]) : '';
  };

  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const title = readTag(block, 'title');
    const desc = readTag(block, 'description') || readTag(block, 'summary') || readTag(block, 'content');
    let url = readTag(block, 'link');
    if (!url) {
      const hrefMatch = /<link\b[^>]*\bhref=["']([^"']+)["']/i.exec(block);
      if (hrefMatch?.[1]) url = hrefMatch[1].trim();
    }
    const pubDateStr = readTag(block, 'pubDate') || readTag(block, 'updated') || readTag(block, 'published');
    const parsedDate = pubDateStr ? Date.parse(pubDateStr) : NaN;
    const timestampMs = Number.isFinite(parsedDate) ? parsedDate : undefined;

    if (!title && !desc) continue;
    const combined = `${title} ${desc}`;
    const affectedLines = extractLinesFromText(combined);
    const isUrgent = /sciopero|sospes|interrott|chiusur|deviazion|soppress|rallentament/i.test(
      combined,
    );
    alerts.push({
      sourceId: source.id,
      source: source.name,
      title: title || source.name,
      text: desc && desc !== title ? desc.slice(0, 320) : title,
      url: /^https?:\/\//i.test(url) ? url : undefined,
      timestampMs,
      priority: isUrgent ? 'high' : 'normal',
      affectedLines,
      isNetworkWide: affectedLines.length === 0 && isUrgent,
    });
    if (alerts.length >= MAX_ALERTS_PER_SOURCE) break;
  }
  return alerts;
}

function pickLocalizedText(
  translated: {
    translation?: Array<{ text?: string | null; language?: string | null }> | null;
  } | null | undefined,
): string {
  const list = translated?.translation;
  if (!Array.isArray(list) || list.length === 0) return '';
  const it = list.find((t) => t.language?.toLowerCase().startsWith('it') && t.text);
  return cleanText((it?.text || list[0]?.text || '') as string);
}

export function parseGtfsRtAlerts(
  buffer: Uint8Array,
  source: Pick<InfomobilitySourceConfig, 'id' | 'name'>,
): ParsedAlert[] {
  try {
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
    const nowSec = Math.floor(Date.now() / 1000);
    const alerts: ParsedAlert[] = [];
    for (const entity of feed.entity || []) {
      const a = entity.alert;
      if (!a) continue;
      // Check active period if specified
      if (Array.isArray(a.activePeriod) && a.activePeriod.length > 0) {
        const activeNow = a.activePeriod.some((p) => {
          const start = Number(p.start ?? 0);
          const end = Number(p.end ?? 0);
          return (!start || nowSec >= start - 3600) && (!end || nowSec <= end);
        });
        if (!activeNow) continue;
      }
      const title = pickLocalizedText(a.headerText);
      const body = pickLocalizedText(a.descriptionText);
      const url = pickLocalizedText(a.url);
      if (!title && !body) continue;

      const lines = new Set<string>();
      for (const ie of a.informedEntity || []) {
        if (ie.routeId) {
          const norm = normalizeLineCode(ie.routeId);
          if (norm) {
            lines.add(norm);
            // Strip GTT/Italian urban suffixes like "67U" -> "67", "67F" -> "67"
            const stripped = norm.replace(/^(\d+[A-Z]?)[UF]$/, '$1');
            if (stripped && stripped !== norm) lines.add(stripped);
          }
        }
      }
      for (const l of extractLinesFromText(`${title} ${body}`)) {
        lines.add(l);
        const stripped = l.replace(/^(\d+)[UF]$/, '$1');
        if (stripped && stripped !== l) lines.add(stripped);
      }
      const affectedLines = Array.from(lines);
      const tsSec = Number(a.activePeriod?.[0]?.start ?? feed.header?.timestamp ?? 0);
      alerts.push({
        sourceId: source.id,
        source: source.name,
        title: title || source.name,
        text: (body || title).slice(0, 800),
        url: /^https?:\/\//i.test(url) ? url : undefined,
        timestampMs: tsSec > 1_000_000_000 ? tsSec * 1000 : undefined,
        priority: affectedLines.length > 0 ? 'high' : 'normal',
        affectedLines,
        isNetworkWide: affectedLines.length === 0,
      });
      if (alerts.length >= MAX_GTFS_RT_ALERTS_PER_SOURCE) break;
    }
    return alerts;
  } catch {
    return [];
  }
}

export function matchAlertsToQuery(
  alerts: ParsedAlert[],
  query: InfomobilityQuery,
  limit = 6,
): ServiceAlertNotice[] {
  const normLine = normalizeLineCode(query.line);
  const lineDigits = normLine.replace(/\D/g, '');
  const scored: Array<{ alert: ParsedAlert; score: number }> = [];

  for (const alert of alerts) {
    let score = 0;
    if (normLine) {
      const exactLine = alert.affectedLines.some(
        (l) =>
          l === normLine ||
          (lineDigits.length >= 2 && l === lineDigits) ||
          (query.vehicleType === 'metro' && l === 'METRO'),
      );
      if (exactLine) {
        score = alert.sourceId.includes('gtfsrt') || alert.sourceId.includes('alerts') ? 115 : 100;
      } else if (
        lineDigits.length >= 3 &&
        new RegExp(`\\b${lineDigits}\\b`).test(`${alert.title} ${alert.text}`)
      ) {
        score = 90;
      } else if (alert.isNetworkWide && alert.priority === 'high') {
        score = 40;
      }
    } else {
      score = alert.priority === 'high' ? 60 : 30;
    }

    if (score > 0) {
      scored.push({ alert, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.alert.timestampMs ?? 0) - (a.alert.timestampMs ?? 0);
  });

  const seen = new Set<string>();
  const out: ServiceAlertNotice[] = [];
  for (const { alert } of scored) {
    const key = `${alert.title}|${alert.text}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      source: alert.source,
      title: alert.title,
      text: alert.text,
      url: alert.url,
      timestampMs: alert.timestampMs,
      priority: alert.priority,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function loadInfomobilityConfig(customPath?: string): InfomobilityConfigFile {
  const candidates: string[] = [];
  if (customPath) candidates.push(customPath);
  const here = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(here, '../config/infomobility.json'),
    path.resolve(process.cwd(), 'src/config/infomobility.json'),
    path.resolve(process.cwd(), 'dist/config/infomobility.json'),
  );
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as InfomobilityConfigFile;
        if (Array.isArray(parsed.sources)) return parsed;
      }
    } catch {
      // try next path
    }
  }
  return { version: 1, cacheTtlMs: DEFAULT_CACHE_TTL_MS, sources: [] };
}

export class InfomobilityService {
  private readonly config: InfomobilityConfigFile;
  private readonly cache = new Map<string, { alerts: ParsedAlert[]; expiresAt: number }>();
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;

  constructor(options?: {
    config?: InfomobilityConfigFile;
    configPath?: string;
    fetchFn?: typeof fetch;
    enabled?: boolean;
  }) {
    this.config = options?.config ?? loadInfomobilityConfig(options?.configPath);
    this.fetchImpl = options?.fetchFn ?? fetch;
    this.enabled = options?.enabled ?? !process.env.VITEST;
  }

  getSources(): InfomobilitySourceConfig[] {
    return this.config.sources.filter((s) => s.enabled !== false);
  }

  private selectSources(query: InfomobilityQuery): InfomobilitySourceConfig[] {
    const feedLower = query.feedId?.trim().toLowerCase() || '';
    const opLower = query.operator?.trim().toLowerCase() || '';
    const cityLower = query.city?.trim().toLowerCase() || '';

    return this.getSources().filter((s) => {
      if (query.vehicleType && s.vehicleTypes?.length && !s.vehicleTypes.includes(query.vehicleType)) {
        return false;
      }
      if (!feedLower && !opLower && !cityLower) return true;
      if (feedLower && s.feedIds?.some((f) => f.toLowerCase() === feedLower)) return true;
      if (opLower && s.operators?.some((o) => opLower.includes(o.toLowerCase()))) return true;
      if (cityLower && s.cities?.some((c) => cityLower.includes(c.toLowerCase()))) return true;
      return false;
    });
  }

  private async fetchSource(source: InfomobilitySourceConfig): Promise<ParsedAlert[]> {
    if (!this.enabled) return [];
    const now = Date.now();
    const cached = this.cache.get(source.id);
    if (cached && cached.expiresAt > now) {
      return cached.alerts;
    }

    const ttl = this.config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    try {
      const res = await this.fetchImpl(source.url, {
        headers: {
          Accept:
            source.format === 'viaggiatreno-json'
              ? 'application/json'
              : source.format === 'rss'
                ? 'application/rss+xml, application/xml, text/xml, */*'
                : 'application/octet-stream, */*',
          'User-Agent': 'Mozilla/5.0',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.cache.set(source.id, { alerts: [], expiresAt: now + ERROR_CACHE_TTL_MS });
        return [];
      }

      let alerts: ParsedAlert[] = [];
      if (source.format === 'viaggiatreno-json') {
        alerts = parseViaggiatrenoNewsJson(await res.json().catch(() => null), source);
      } else if (source.format === 'rss') {
        alerts = parseRssFeedXml(await res.text(), source);
      } else if (source.format === 'gtfs-rt-alerts') {
        const buf = new Uint8Array(await res.arrayBuffer());
        alerts = parseGtfsRtAlerts(buf, source);
      }

      this.cache.set(source.id, { alerts, expiresAt: now + ttl });
      return alerts;
    } catch {
      this.cache.set(source.id, { alerts: [], expiresAt: now + ERROR_CACHE_TTL_MS });
      return [];
    }
  }

  async getAlertsForService(query: InfomobilityQuery, limit = 6): Promise<ServiceAlertNotice[]> {
    const sources = this.selectSources(query);
    if (sources.length === 0) return [];
    const lists = await Promise.all(sources.map((s) => this.fetchSource(s)));
    return matchAlertsToQuery(lists.flat(), query, limit);
  }
}
