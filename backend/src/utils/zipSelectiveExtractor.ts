import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CD_FILE_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const SMALL_ZIP_THRESHOLD_BYTES = 8_000_000;
const SMALL_ZIP_CACHE_TTL_MS = 45_000;

interface CachedSmallZip {
  buf: Buffer;
  expiresAt: number;
}

const smallZipCache = new Map<string, CachedSmallZip>();

function getCachedSmallZip(url: string): Buffer | null {
  const now = Date.now();
  for (const [k, v] of smallZipCache) {
    if (v.expiresAt <= now) smallZipCache.delete(k);
  }
  const hit = smallZipCache.get(url);
  return hit ? hit.buf : null;
}

function setCachedSmallZip(url: string, buf: Buffer): void {
  if (buf.length > SMALL_ZIP_THRESHOLD_BYTES) return;
  while (smallZipCache.size >= 2) {
    const oldestKey = smallZipCache.keys().next().value;
    if (oldestKey === undefined) break;
    smallZipCache.delete(oldestKey);
  }
  smallZipCache.set(url, { buf, expiresAt: Date.now() + SMALL_ZIP_CACHE_TTL_MS });
}

async function consumeEntryFromZipBuffer(
  zipBuf: Buffer,
  entryName: string,
  onLine: (line: string, lineIndex: number) => void | boolean,
): Promise<boolean> {
  const tailLen = Math.min(zipBuf.length, 131_072);
  const tailStart = zipBuf.length - tailLen;
  const eocd = parseCentralDirectoryTail(zipBuf.subarray(tailStart), tailStart);
  if (!eocd) return false;
  const cdBuf = zipBuf.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
  const entry = parseCentralDirectoryEntries(cdBuf).find(
    (e) => (e.name.split('/').pop() || e.name) === entryName,
  );
  if (!entry) return false;
  const lhOffset = entry.localHeaderOffset;
  if (lhOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(lhOffset) !== LOCAL_FILE_SIGNATURE) {
    return false;
  }
  const nLen = zipBuf.readUInt16LE(lhOffset + 26);
  const xLen = zipBuf.readUInt16LE(lhOffset + 28);
  const dStart = lhOffset + 30 + nLen + xLen;
  const dEnd = dStart + entry.compressedSize;
  if (dEnd > zipBuf.length) return false;
  return await consumeCompressedEntryStream(
    Readable.from([zipBuf.subarray(dStart, dEnd)]),
    entry.compressionMethod,
    onLine,
  );
}

export interface ZipCentralEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function decodeSmartText(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  return utf8.includes('\uFFFD') ? buf.toString('latin1') : utf8;
}

function decompressEntryData(data: Buffer, method: number): string {
  if (method === 0) {
    return decodeSmartText(data);
  }
  if (method === 8) {
    return decodeSmartText(zlib.inflateRawSync(data));
  }
  throw new Error(`Unsupported ZIP compression method: ${method}`);
}

export function parseCentralDirectoryTail(
  tailBuf: Buffer,
  tailStartOffset: number,
): { cdOffset: number; cdSize: number } | null {
  for (let i = tailBuf.length - 22; i >= 0; i--) {
    if (tailBuf.readUInt32LE(i) === EOCD_SIGNATURE) {
      const cdSize = tailBuf.readUInt32LE(i + 12);
      const cdOffset = tailBuf.readUInt32LE(i + 16);
      if (cdOffset === 0xffffffff || cdSize === 0xffffffff) return null;
      return { cdOffset, cdSize };
    }
  }
  void tailStartOffset;
  return null;
}

export function parseCentralDirectoryEntries(cdBuf: Buffer): ZipCentralEntry[] {
  const entries: ZipCentralEntry[] = [];
  let ptr = 0;

  while (ptr + 46 <= cdBuf.length && cdBuf.readUInt32LE(ptr) === CD_FILE_SIGNATURE) {
    const compressionMethod = cdBuf.readUInt16LE(ptr + 10);
    const compressedSize = cdBuf.readUInt32LE(ptr + 20);
    const uncompressedSize = cdBuf.readUInt32LE(ptr + 24);
    const nameLen = cdBuf.readUInt16LE(ptr + 28);
    const extraLen = cdBuf.readUInt16LE(ptr + 30);
    const commentLen = cdBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(ptr + 42);

    const rawName = cdBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    const baseName = rawName.split('/').pop() || rawName;

    entries.push({
      name: baseName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Extracts wanted files directly from an in-memory ZIP buffer (used in tests and small archives).
 */
export function extractFromZipBuffer(
  zipBuf: Buffer,
  wantedNames: Set<string>,
): Map<string, string> {
  const result = new Map<string, string>();
  const tailLen = Math.min(zipBuf.length, 65_557);
  const tailStart = zipBuf.length - tailLen;
  const eocd = parseCentralDirectoryTail(zipBuf.subarray(tailStart), tailStart);
  if (!eocd) return result;

  const cdBuf = zipBuf.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
  const entries = parseCentralDirectoryEntries(cdBuf);

  for (const entry of entries) {
    const baseName = entry.name.split('/').pop() || entry.name;
    if (!wantedNames.has(baseName)) continue;
    const lhOffset = entry.localHeaderOffset;
    if (lhOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(lhOffset) !== LOCAL_FILE_SIGNATURE) {
      continue;
    }
    const nameLen = zipBuf.readUInt16LE(lhOffset + 26);
    const extraLen = zipBuf.readUInt16LE(lhOffset + 28);
    const dataStart = lhOffset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > zipBuf.length) continue;

    result.set(
      baseName,
      decompressEntryData(zipBuf.subarray(dataStart, dataEnd), entry.compressionMethod),
    );
  }

  return result;
}

async function fetchZipBufferWithLimit(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes = 32_000_000,
): Promise<Buffer | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok || !res.body) return null;
    const cl = Number(res.headers.get('content-length'));
    if (Number.isFinite(cl) && cl > maxBytes) {
      ctrl.abort();
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        ctrl.abort();
        reader.releaseLock();
        return null;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads ONLY specific files (e.g. routes.txt, stops.txt, trips.txt, shapes.txt) from a remote
 * GTFS .zip archive, completely skipping huge files like stop_times.txt (100+ MB).
 * Uses HTTP 206 Range requests when supported, with a zero-bloat streaming fallback for HTTP 200.
 */
export async function fetchSelectiveZipEntries(
  url: string,
  wantedFiles: string[],
  headers: Record<string, string> = {},
  timeoutMs = 20_000,
): Promise<Map<string, string>> {
  const wanted = new Set(wantedFiles);
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'GlobalTransit3D/1.0',
    ...headers,
  };

  // Probe byte 0 to detect HTTP 206 Range support & total file size
  const probeCtrl = new AbortController();
  const probeTimer = setTimeout(() => probeCtrl.abort(), timeoutMs);
  try {
    const probe = await fetch(url, {
      headers: { ...baseHeaders, Range: 'bytes=0-0' },
      signal: probeCtrl.signal,
    });

    const contentRange = probe.headers.get('content-range');
    if (probe.status === 206 && contentRange) {
      await probe.arrayBuffer().catch(() => {});
      clearTimeout(probeTimer);
      const totalSize = Number(contentRange.split('/')[1]);
      if (Number.isFinite(totalSize) && totalSize > 22) {
        // Small archives (e.g. de-db-fv 313KB, eu-eurostar 660KB, fr-sncf 5.6MB):
        // download once instead of 8-12 Range bursts that trigger CDN 403 rate limits
        if (totalSize <= SMALL_ZIP_THRESHOLD_BYTES) {
          const fullBuf = await fetchZipBufferWithLimit(url, baseHeaders, timeoutMs);
          if (fullBuf) {
            setCachedSmallZip(url, fullBuf);
            return extractFromZipBuffer(fullBuf, wanted);
          }
        }
        return await fetchViaHttpRanges(url, totalSize, wanted, baseHeaders, timeoutMs);
      }
    }

    // Rate-limited on Range probe: brief cooldown before clean single GET fallback
    if (probe.status === 403 || probe.status === 429 || probe.status === 503) {
      await probe.arrayBuffer().catch(() => {});
      clearTimeout(probeTimer);
      await new Promise((r) => setTimeout(r, 900));
    } else if (probe.ok && probe.body) {
      // Server ignored Range and returned 200 full stream: parse stream on the fly & abort early!
      const extracted = await extractFromReadableStream(probe.body, wanted, probeCtrl);
      clearTimeout(probeTimer);
      const coreWanted = ['stops.txt', 'routes.txt', 'trips.txt'].filter((f) => wanted.has(f));
      const hasCore =
        coreWanted.length > 0 ? coreWanted.every((f) => extracted.has(f)) : extracted.size > 0;
      if (hasCore) return extracted;
    } else {
      await probe.arrayBuffer().catch(() => {});
      clearTimeout(probeTimer);
    }

    // Fallback for servers rejecting/throttling Range (e.g. HTTP 403/406) or data descriptors (flag 0x08)
    const fullBuf = await fetchZipBufferWithLimit(url, baseHeaders, timeoutMs);
    if (fullBuf) {
      setCachedSmallZip(url, fullBuf);
      return extractFromZipBuffer(fullBuf, wanted);
    }

    // Large HTTP 200 archives (> 32 MB, e.g. FlixBus 43 MB / Toscana 176 MB) without HTTP Range:
    // stream to temp disk file so V8 heap stays near 0 MB, extract wanted entries, and unlink.
    const diskExtracted = await fetchLargeZipViaDisk(url, wanted, baseHeaders, Math.max(timeoutMs, 90_000));
    if (diskExtracted.size > 0) return diskExtracted;
  } catch {
    return new Map();
  } finally {
    clearTimeout(probeTimer);
  }

  return new Map();
}

async function fetchLargeZipViaDisk(
  url: string,
  wanted: Set<string>,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
  const tmpPath = path.join(os.tmpdir(), `gtfs_dl_${process.pid}_${hash}_${Date.now()}.zip`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok || !res.body) return result;
    const cl = Number(res.headers.get('content-length'));
    if (Number.isFinite(cl) && cl > 350_000_000) {
      ctrl.abort();
      return result;
    }

    const ws = fs.createWriteStream(tmpPath);
    const reader = res.body.getReader();
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 350_000_000) {
          ctrl.abort();
          throw new Error('ZIP exceeds 350 MB safety cap');
        }
        if (!ws.write(value)) {
          await new Promise<void>((resolve, reject) => {
            ws.once('drain', resolve);
            ws.once('error', reject);
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.end(() => resolve());
        ws.once('error', reject);
      });
    } finally {
      reader.releaseLock();
      ws.destroy();
    }

    const fh = await fsp.open(tmpPath, 'r');
    try {
      const st = await fh.stat();
      const totalSize = st.size;
      if (totalSize < 22) return result;

      const tailLen = Math.min(totalSize, 131_072);
      const tailStart = totalSize - tailLen;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await fh.read(tailBuf, 0, tailLen, tailStart);

      const eocd = parseCentralDirectoryTail(tailBuf, tailStart);
      if (!eocd) return result;

      let cdBuf: Buffer;
      if (eocd.cdOffset >= tailStart && eocd.cdOffset + eocd.cdSize <= totalSize) {
        const rel = eocd.cdOffset - tailStart;
        cdBuf = tailBuf.subarray(rel, rel + eocd.cdSize);
      } else {
        cdBuf = Buffer.allocUnsafe(eocd.cdSize);
        await fh.read(cdBuf, 0, eocd.cdSize, eocd.cdOffset);
      }

      const entries = parseCentralDirectoryEntries(cdBuf).filter(
        (e) => wanted.has(e.name) && e.uncompressedSize <= 45_000_000,
      );

      for (const entry of entries) {
        const hdr = Buffer.allocUnsafe(30);
        await fh.read(hdr, 0, 30, entry.localHeaderOffset);
        if (hdr.readUInt32LE(0) !== LOCAL_FILE_SIGNATURE) continue;
        const nameLen = hdr.readUInt16LE(26);
        const extraLen = hdr.readUInt16LE(28);
        const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
        const compBuf = Buffer.allocUnsafe(entry.compressedSize);
        await fh.read(compBuf, 0, entry.compressedSize, dataOffset);
        try {
          result.set(entry.name, decompressEntryData(compBuf, entry.compressionMethod));
        } catch {
          // Skip corrupt or unsupported entry
        }
      }
    } finally {
      await fh.close().catch(() => undefined);
    }
    return result;
  } catch {
    return result;
  } finally {
    clearTimeout(timer);
    await fsp.unlink(tmpPath).catch(() => undefined);
  }
}

async function fetchViaHttpRanges(
  url: string,
  totalSize: number,
  wanted: Set<string>,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const tailLen = Math.min(totalSize, 131_072);
  const tailStart = totalSize - tailLen;

  const tailRes = await fetch(url, {
    headers: { ...headers, Range: `bytes=${tailStart}-${totalSize - 1}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (tailRes.status !== 206) return result;

  const tailBuf = Buffer.from(await tailRes.arrayBuffer());
  const eocd = parseCentralDirectoryTail(tailBuf, tailStart);
  if (!eocd) return result;

  let cdBuf: Buffer;
  if (eocd.cdOffset >= tailStart && eocd.cdOffset + eocd.cdSize <= totalSize) {
    const rel = eocd.cdOffset - tailStart;
    cdBuf = tailBuf.subarray(rel, rel + eocd.cdSize);
  } else {
    const cdRes = await fetch(url, {
      headers: {
        ...headers,
        Range: `bytes=${eocd.cdOffset}-${eocd.cdOffset + eocd.cdSize - 1}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (cdRes.status !== 206) return result;
    cdBuf = Buffer.from(await cdRes.arrayBuffer());
  }

  const entries = parseCentralDirectoryEntries(cdBuf).filter(
    (e) => wanted.has(e.name) && e.uncompressedSize <= 45_000_000,
  );

  // Batch 2 Range GETs at a time with one retry so CDNs do not rate-limit parallel bursts
  for (let i = 0; i < entries.length; i += 2) {
    const batch = entries.slice(i, i + 2);
    await Promise.all(
      batch.map(async (entry) => {
        // Add 256 bytes margin for variable-length filename + extra fields in local file header
        const rangeEnd = Math.min(
          totalSize - 1,
          entry.localHeaderOffset + 30 + 256 + entry.compressedSize,
        );
        let entryRes = await fetch(url, {
          headers: { ...headers, Range: `bytes=${entry.localHeaderOffset}-${rangeEnd}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (entryRes.status !== 206) {
          await entryRes.arrayBuffer().catch(() => {});
          await new Promise((r) => setTimeout(r, 350));
          entryRes = await fetch(url, {
            headers: { ...headers, Range: `bytes=${entry.localHeaderOffset}-${rangeEnd}` },
            signal: AbortSignal.timeout(timeoutMs),
          });
        }
        if (entryRes.status !== 206) return;

        const buf = Buffer.from(await entryRes.arrayBuffer());
        if (buf.length < 30 || buf.readUInt32LE(0) !== LOCAL_FILE_SIGNATURE) return;
        const nameLen = buf.readUInt16LE(26);
        const extraLen = buf.readUInt16LE(28);
        const dataStart = 30 + nameLen + extraLen;
        const dataEnd = dataStart + entry.compressedSize;
        if (dataEnd > buf.length) return;

        result.set(
          entry.name,
          decompressEntryData(buf.subarray(dataStart, dataEnd), entry.compressionMethod),
        );
      }),
    );
  }

  return result;
}

async function extractFromReadableStream(
  body: ReadableStream<Uint8Array>,
  wanted: Set<string>,
  abortCtrl: AbortController,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const reader = body.getReader();
  let buffer = Buffer.alloc(0);
  let skipBytesRemaining = 0;

  try {
    while (true) {
      // Fast discard of skipped entry payload (e.g. huge stop_times.txt) without buffering
      if (skipBytesRemaining > 0 && buffer.length > 0) {
        const drop = Math.min(skipBytesRemaining, buffer.length);
        buffer = buffer.subarray(drop);
        skipBytesRemaining -= drop;
      }

      if (skipBytesRemaining === 0) {
        let progressed = true;
        while (progressed && buffer.length >= 30) {
          progressed = false;
          const sig = buffer.readUInt32LE(0);
          if (sig !== LOCAL_FILE_SIGNATURE) {
            // Reached Central Directory at end of archive
            abortCtrl.abort();
            return result;
          }

          const flags = buffer.readUInt16LE(6);
          if ((flags & 0x08) !== 0) {
            // Streaming data-descriptor archives require Central Directory; stop safely
            abortCtrl.abort();
            return result;
          }

          const method = buffer.readUInt16LE(8);
          const compSize = buffer.readUInt32LE(18);
          const uncompSize = buffer.readUInt32LE(22);
          const nameLen = buffer.readUInt16LE(26);
          const extraLen = buffer.readUInt16LE(28);
          const headerTotal = 30 + nameLen + extraLen;

          if (buffer.length < headerTotal) break;

          const rawName = buffer.subarray(30, 30 + nameLen).toString('utf8');
          const baseName = rawName.split('/').pop() || rawName;

          if (!wanted.has(baseName) || uncompSize > 45_000_000) {
            // Advance past header and skip compressed payload on the fly
            buffer = buffer.subarray(headerTotal);
            const immediateDrop = Math.min(compSize, buffer.length);
            buffer = buffer.subarray(immediateDrop);
            skipBytesRemaining = compSize - immediateDrop;
            progressed = skipBytesRemaining === 0;
            continue;
          }

          if (buffer.length < headerTotal + compSize) {
            // Need more chunks to complete this wanted file
            break;
          }

          const payload = buffer.subarray(headerTotal, headerTotal + compSize);
          result.set(baseName, decompressEntryData(payload, method));
          buffer = buffer.subarray(headerTotal + compSize);
          progressed = true;

          if (result.size >= wanted.size) {
            abortCtrl.abort();
            return result;
          }
        }
      }

      const { done, value } = await reader.read();
      if (done) break;

      const chunk = Buffer.from(value);
      if (skipBytesRemaining > 0) {
        if (chunk.length <= skipBytesRemaining) {
          skipBytesRemaining -= chunk.length;
          continue;
        }
        const leftover = chunk.subarray(skipBytesRemaining);
        skipBytesRemaining = 0;
        buffer = buffer.length === 0 ? leftover : Buffer.concat([buffer, leftover]);
      } else {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      }
    }
  } catch {
    // Aborted intentionally once all wanted files were collected
  } finally {
    reader.releaseLock();
  }

  return result;
}

async function consumeTextLines(
  textStream: NodeJS.ReadableStream,
  onLine: (line: string, lineIndex: number) => void | boolean,
  onAbort?: () => void,
): Promise<boolean> {
  let remainder: Buffer = Buffer.alloc(0);
  let lineIdx = 0;

  for await (const rawChunk of textStream) {
    const chunk = Buffer.from(rawChunk as Uint8Array);
    const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
    let start = 0;
    for (let i = 0; i < combined.length; i++) {
      if (combined[i] === 0x0a) {
        let end = i;
        if (end > start && combined[end - 1] === 0x0d) end--;
        if (end > start) {
          const line = decodeSmartText(combined.subarray(start, end));
          const keepGoing = onLine(line, lineIdx++);
          if (keepGoing === false) {
            onAbort?.();
            return true;
          }
        }
        start = i + 1;
      }
    }
    remainder = start < combined.length ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
  }

  if (remainder.length > 0) {
    let end = remainder.length;
    if (remainder[end - 1] === 0x0d) end--;
    if (end > 0) {
      onLine(decodeSmartText(remainder.subarray(0, end)), lineIdx);
    }
  }
  return true;
}

/**
 * Consumes compressed or uncompressed entry bytes line by line while forwarding errors from
 * both the upstream Readable and the inflate transform so aborted fetches never crash Node.
 */
async function consumeCompressedEntryStream(
  compressedStream: Readable,
  compressionMethod: number,
  onLine: (line: string, lineIndex: number) => void | boolean,
  onAbort?: () => void,
): Promise<boolean> {
  const inflateStream = compressionMethod === 0 ? null : zlib.createInflateRaw();
  const textStream: NodeJS.ReadableStream = inflateStream
    ? compressedStream.pipe(inflateStream)
    : compressedStream;

  let streamError: unknown = null;
  compressedStream.on('error', (err) => {
    streamError = err;
    if (inflateStream && !inflateStream.destroyed) {
      inflateStream.destroy(err);
    }
  });
  inflateStream?.on('error', (err) => {
    streamError = err;
  });

  try {
    const ok = await consumeTextLines(textStream, onLine, () => {
      compressedStream.destroy();
      inflateStream?.destroy();
      onAbort?.();
    });
    return streamError ? false : ok;
  } catch {
    return false;
  } finally {
    if (!compressedStream.destroyed) compressedStream.destroy();
    if (inflateStream && !inflateStream.destroyed) inflateStream.destroy();
  }
}

async function streamEntryFromHttp200(
  body: ReadableStream<Uint8Array>,
  entryName: string,
  onLine: (line: string, lineIndex: number) => void | boolean,
  abortCtrl: AbortController,
): Promise<boolean> {
  const reader = body.getReader();
  let buffer = Buffer.alloc(0);
  let skipBytesRemaining = 0;

  try {
    while (true) {
      if (skipBytesRemaining > 0 && buffer.length > 0) {
        const drop = Math.min(skipBytesRemaining, buffer.length);
        buffer = buffer.subarray(drop);
        skipBytesRemaining -= drop;
      }

      if (skipBytesRemaining === 0 && buffer.length >= 30) {
        const sig = buffer.readUInt32LE(0);
        if (sig !== LOCAL_FILE_SIGNATURE) {
          abortCtrl.abort();
          return false;
        }
        const flags = buffer.readUInt16LE(6);
        if ((flags & 0x08) !== 0) {
          abortCtrl.abort();
          return false;
        }

        const method = buffer.readUInt16LE(8);
        const compSize = buffer.readUInt32LE(18);
        const nameLen = buffer.readUInt16LE(26);
        const extraLen = buffer.readUInt16LE(28);
        const headerTotal = 30 + nameLen + extraLen;
        if (buffer.length >= headerTotal) {
          const rawName = buffer.subarray(30, 30 + nameLen).toString('utf8');
          const baseName = rawName.split('/').pop() || rawName;

          if (baseName !== entryName) {
            buffer = buffer.subarray(headerTotal);
            const drop = Math.min(compSize, buffer.length);
            buffer = buffer.subarray(drop);
            skipBytesRemaining = compSize - drop;
            continue;
          }

          // Stream exact compressed bytes of `entryName` incrementally into InflateRaw
          let remainingComp = compSize;
          const compressedStream = new Readable({ read() {} });
          const firstChunk = buffer.subarray(headerTotal, Math.min(buffer.length, headerTotal + remainingComp));
          if (firstChunk.length > 0) {
            compressedStream.push(firstChunk);
            remainingComp -= firstChunk.length;
          }

          const feedLoop = (async () => {
            try {
              while (remainingComp > 0) {
                const { done, value } = await reader.read();
                if (done || !value) break;
                const chunk = Buffer.from(value);
                const slice = chunk.length > remainingComp ? chunk.subarray(0, remainingComp) : chunk;
                compressedStream.push(slice);
                remainingComp -= slice.length;
              }
            } catch {
              // Aborted or stream ended prematurely
            } finally {
              if (!compressedStream.destroyed) {
                compressedStream.push(null);
              }
            }
          })();

          const ok = await consumeCompressedEntryStream(compressedStream, method, onLine, () => {
            remainingComp = 0;
            abortCtrl.abort();
          });
          await feedLoop.catch(() => {});
          abortCtrl.abort();
          return ok;
        }
      }

      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (skipBytesRemaining > 0) {
        if (chunk.length <= skipBytesRemaining) {
          skipBytesRemaining -= chunk.length;
          continue;
        }
        const leftover = chunk.subarray(skipBytesRemaining);
        skipBytesRemaining = 0;
        buffer = buffer.length === 0 ? leftover : Buffer.concat([buffer, leftover]);
      } else {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
  return false;
}

/**
 * Streams a single possibly huge ZIP entry (e.g. `stop_times.txt`, 50–150 MB uncompressed)
 * line by line via HTTP Range + `InflateRaw` (or HTTP 200 streaming fallback) without buffering in RAM.
 */
export async function streamZipEntryLines(
  url: string,
  entryName: string,
  onLine: (line: string, lineIndex: number) => void | boolean,
  headers: Record<string, string> = {},
  timeoutMs = 35_000,
): Promise<boolean> {
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'GlobalTransit3D/1.0',
    ...headers,
  };

  const cachedZip = getCachedSmallZip(url);
  if (cachedZip) {
    smallZipCache.delete(url);
    return await consumeEntryFromZipBuffer(cachedZip, entryName, onLine);
  }

  const probeCtrl = new AbortController();
  const probeTimer = setTimeout(() => probeCtrl.abort(), timeoutMs);

  try {
    const probe = await fetch(url, {
      headers: { ...baseHeaders, Range: 'bytes=0-0' },
      signal: probeCtrl.signal,
    });

    const contentRange = probe.headers.get('content-range');
    if (probe.status !== 206 || !contentRange) {
      if (probe.ok && probe.body) {
        clearTimeout(probeTimer);
        const streamed = await streamEntryFromHttp200(probe.body, entryName, onLine, probeCtrl);
        if (streamed) return true;
      } else {
        await probe.arrayBuffer().catch(() => {});
        clearTimeout(probeTimer);
      }
      const fullBuf = await fetchZipBufferWithLimit(url, baseHeaders, timeoutMs);
      if (fullBuf) {
        return await consumeEntryFromZipBuffer(fullBuf, entryName, onLine);
      }
      return await streamLargeZipEntryViaDisk(
        url,
        entryName,
        onLine,
        baseHeaders,
        Math.max(timeoutMs, 90_000),
      );
    }
    await probe.arrayBuffer().catch(() => {});
    clearTimeout(probeTimer);

    const totalSize = Number(contentRange.split('/')[1]);
    if (!Number.isFinite(totalSize) || totalSize <= 22) return false;

    const tailLen = Math.min(totalSize, 131_072);
    const tailStart = totalSize - tailLen;
    const tailRes = await fetch(url, {
      headers: { ...baseHeaders, Range: `bytes=${tailStart}-${totalSize - 1}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (tailRes.status !== 206) return false;
    const tailBuf = Buffer.from(await tailRes.arrayBuffer());
    const eocd = parseCentralDirectoryTail(tailBuf, tailStart);
    if (!eocd) return false;

    let cdBuf: Buffer;
    if (eocd.cdOffset >= tailStart && eocd.cdOffset + eocd.cdSize <= totalSize) {
      const rel = eocd.cdOffset - tailStart;
      cdBuf = tailBuf.subarray(rel, rel + eocd.cdSize);
    } else {
      const cdRes = await fetch(url, {
        headers: {
          ...headers,
          ...baseHeaders,
          Range: `bytes=${eocd.cdOffset}-${eocd.cdOffset + eocd.cdSize - 1}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (cdRes.status !== 206) return false;
      cdBuf = Buffer.from(await cdRes.arrayBuffer());
    }

    const entry = parseCentralDirectoryEntries(cdBuf).find(
      (e) => (e.name.split('/').pop() || e.name) === entryName,
    );
    if (!entry) return false;

    const lhRes = await fetch(url, {
      headers: {
        ...baseHeaders,
        Range: `bytes=${entry.localHeaderOffset}-${Math.min(totalSize - 1, entry.localHeaderOffset + 30 + 256)}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (lhRes.status !== 206) return false;
    const lhBuf = Buffer.from(await lhRes.arrayBuffer());
    if (lhBuf.length < 30 || lhBuf.readUInt32LE(0) !== LOCAL_FILE_SIGNATURE) return false;
    const nameLen = lhBuf.readUInt16LE(26);
    const extraLen = lhBuf.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const dataEnd = Math.min(totalSize - 1, dataStart + entry.compressedSize - 1);

    const dataRes = await fetch(url, {
      headers: { ...baseHeaders, Range: `bytes=${dataStart}-${dataEnd}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (dataRes.status !== 206 || !dataRes.body) return false;

    const compressedStream = Readable.fromWeb(
      dataRes.body as unknown as import('node:stream/web').ReadableStream,
    );
    return await consumeCompressedEntryStream(
      compressedStream,
      entry.compressionMethod,
      onLine,
    );
  } catch {
    return false;
  } finally {
    clearTimeout(probeTimer);
  }
}

async function streamLargeZipEntryViaDisk(
  url: string,
  entryName: string,
  onLine: (line: string, lineIndex: number) => void | boolean,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<boolean> {
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
  const tmpPath = path.join(os.tmpdir(), `gtfs_st_${process.pid}_${hash}_${Date.now()}.zip`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok || !res.body) return false;
    const cl = Number(res.headers.get('content-length'));
    if (Number.isFinite(cl) && cl > 350_000_000) {
      ctrl.abort();
      return false;
    }

    const ws = fs.createWriteStream(tmpPath);
    const reader = res.body.getReader();
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 350_000_000) {
          ctrl.abort();
          throw new Error('ZIP exceeds 350 MB safety cap');
        }
        if (!ws.write(value)) {
          await new Promise<void>((resolve, reject) => {
            ws.once('drain', resolve);
            ws.once('error', reject);
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.end(() => resolve());
        ws.once('error', reject);
      });
    } finally {
      reader.releaseLock();
      ws.destroy();
    }

    const fh = await fsp.open(tmpPath, 'r');
    let entryInfo: { dataStart: number; dataEnd: number; compressionMethod: number } | null = null;
    try {
      const st = await fh.stat();
      const totalSize = st.size;
      if (totalSize < 22) return false;

      const tailLen = Math.min(totalSize, 131_072);
      const tailStart = totalSize - tailLen;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await fh.read(tailBuf, 0, tailLen, tailStart);

      const eocd = parseCentralDirectoryTail(tailBuf, tailStart);
      if (!eocd) return false;

      let cdBuf: Buffer;
      if (eocd.cdOffset >= tailStart && eocd.cdOffset + eocd.cdSize <= totalSize) {
        const rel = eocd.cdOffset - tailStart;
        cdBuf = tailBuf.subarray(rel, rel + eocd.cdSize);
      } else {
        cdBuf = Buffer.allocUnsafe(eocd.cdSize);
        await fh.read(cdBuf, 0, eocd.cdSize, eocd.cdOffset);
      }

      const entry = parseCentralDirectoryEntries(cdBuf).find(
        (e) => (e.name.split('/').pop() || e.name) === entryName,
      );
      if (!entry) return false;

      const hdr = Buffer.allocUnsafe(30);
      await fh.read(hdr, 0, 30, entry.localHeaderOffset);
      if (hdr.readUInt32LE(0) !== LOCAL_FILE_SIGNATURE) return false;
      const nameLen = hdr.readUInt16LE(26);
      const extraLen = hdr.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
      const dataEnd = dataStart + entry.compressedSize - 1;
      if (dataEnd >= totalSize || dataEnd < dataStart) return false;

      entryInfo = { dataStart, dataEnd, compressionMethod: entry.compressionMethod };
    } finally {
      await fh.close().catch(() => undefined);
    }

    if (!entryInfo) return false;
    const readStream = fs.createReadStream(tmpPath, {
      start: entryInfo.dataStart,
      end: entryInfo.dataEnd,
    });
    return await consumeCompressedEntryStream(readStream, entryInfo.compressionMethod, onLine);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    await fsp.unlink(tmpPath).catch(() => undefined);
  }
}
