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

export async function fetchBufferWithFallback(
  feedCfg: TransitFeedConfig,
  accept = 'application/x-protobuf, application/octet-stream',
  timeoutMs = 14000,
): Promise<{ buffer: ArrayBuffer; usedUrl: string }> {
  const urls = feedCfg.fallbackUrl ? [feedCfg.url, feedCfg.fallbackUrl] : [feedCfg.url];
  let lastErr: unknown;

  for (const targetUrl of urls) {
    try {
      const res = await fetch(targetUrl, {
        headers: buildHeadersForUrl(targetUrl, feedCfg.headers, accept),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buffer = await res.arrayBuffer();
      return { buffer, usedUrl: targetUrl };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
