import type { TransitFeedConfig } from '../config/transitFeeds.js';

const BUSONE_HEADERS: Record<string, string> = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
};

export function buildHeadersForUrl(
  targetUrl: string,
  configuredHeaders?: Record<string, string>,
  accept = 'application/x-protobuf, application/octet-stream',
): Record<string, string> {
  const isBusone = targetUrl.includes('busone.app');
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'GlobalTransit3D/1.0',
  };

  if (configuredHeaders) {
    for (const [k, v] of Object.entries(configuredHeaders)) {
      // Never leak BusOne-specific headers to direct municipal/proprietary endpoints
      if (!isBusone && k.toLowerCase().startsWith('x-busone-')) continue;
      headers[k] = v;
    }
  }

  if (isBusone) {
    Object.assign(headers, BUSONE_HEADERS);
  }

  return headers;
}

const MAX_BODY_BYTES = 15 * 1024 * 1024;
const MAX_ETAG_ENTRIES = 80;
const etagCache = new Map<
  string,
  { etag?: string; lastModified?: string; buffer: ArrayBuffer }
>();

export async function fetchBufferWithFallback(
  feedCfg: TransitFeedConfig,
  accept = 'application/x-protobuf, application/octet-stream',
  timeoutMs = 14000,
): Promise<{ buffer: ArrayBuffer; usedUrl: string }> {
  const urls = feedCfg.fallbackUrl ? [feedCfg.url, feedCfg.fallbackUrl] : [feedCfg.url];
  let lastErr: unknown;

  for (const targetUrl of urls) {
    try {
      const headers = buildHeadersForUrl(targetUrl, feedCfg.headers, accept);
      const cached = etagCache.get(targetUrl);
      if (cached?.etag) headers['If-None-Match'] = cached.etag;
      if (cached?.lastModified) headers['If-Modified-Since'] = cached.lastModified;

      const res = await fetch(targetUrl, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 304 && cached) {
        etagCache.delete(targetUrl);
        etagCache.set(targetUrl, cached);
        return { buffer: cached.buffer, usedUrl: targetUrl };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_BODY_BYTES) {
        throw new Error(`Body too large (${contentLen} bytes)`);
      }
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength > MAX_BODY_BYTES) {
        throw new Error(`Body too large (${buffer.byteLength} bytes)`);
      }
      const etag = res.headers.get('etag') ?? undefined;
      const lastModified = res.headers.get('last-modified') ?? undefined;
      if (etag || lastModified) {
        if (etagCache.has(targetUrl)) etagCache.delete(targetUrl);
        else if (etagCache.size >= MAX_ETAG_ENTRIES) {
          const oldest = etagCache.keys().next().value;
          if (oldest !== undefined) etagCache.delete(oldest);
        }
        etagCache.set(targetUrl, { etag, lastModified, buffer });
      }
      return { buffer, usedUrl: targetUrl };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
