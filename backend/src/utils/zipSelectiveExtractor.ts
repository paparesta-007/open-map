import { Readable } from 'node:stream';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CD_FILE_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;

export interface ZipCentralEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function decompressEntryData(data: Buffer, method: number): string {
  if (method === 0) {
    return data.toString('utf8');
  }
  if (method === 8) {
    return zlib.inflateRawSync(data).toString('utf8');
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
    if (!wantedNames.has(entry.name)) continue;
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
      entry.name,
      decompressEntryData(zipBuf.subarray(dataStart, dataEnd), entry.compressionMethod),
    );
  }

  return result;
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
        return await fetchViaHttpRanges(url, totalSize, wanted, baseHeaders, timeoutMs);
      }
    }

    // Server ignored Range and returned 200 full stream: parse stream on the fly & abort early!
    if (probe.ok && probe.body) {
      const extracted = await extractFromReadableStream(probe.body, wanted, probeCtrl);
      clearTimeout(probeTimer);
      return extracted;
    }
  } finally {
    clearTimeout(probeTimer);
  }

  return new Map();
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
    (e) => wanted.has(e.name) && e.uncompressedSize <= 35_000_000,
  );

  await Promise.all(
    entries.map(async (entry) => {
      // Add 256 bytes margin for variable-length filename + extra fields in local file header
      const rangeEnd = Math.min(
        totalSize - 1,
        entry.localHeaderOffset + 30 + 256 + entry.compressedSize,
      );
      const entryRes = await fetch(url, {
        headers: { ...headers, Range: `bytes=${entry.localHeaderOffset}-${rangeEnd}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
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

          if (!wanted.has(baseName) || uncompSize > 35_000_000) {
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
  let remainder = '';
  let lineIdx = 0;

  for await (const chunk of textStream) {
    const str = remainder + Buffer.from(chunk as Uint8Array).toString('utf8');
    let start = 0;
    for (let i = 0; i < str.length; i++) {
      if (str.charCodeAt(i) === 10) {
        let end = i;
        if (end > start && str.charCodeAt(end - 1) === 13) end--;
        if (end > start) {
          const keepGoing = onLine(str.slice(start, end), lineIdx++);
          if (keepGoing === false) {
            onAbort?.();
            return true;
          }
        }
        start = i + 1;
      }
    }
    remainder = str.slice(start);
  }

  if (remainder.length > 0) {
    const trimmed = remainder.endsWith('\r') ? remainder.slice(0, -1) : remainder;
    if (trimmed.length > 0) onLine(trimmed, lineIdx);
  }
  return true;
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
            } finally {
              compressedStream.push(null);
            }
          })();

          const textStream: NodeJS.ReadableStream =
            method === 0 ? compressedStream : compressedStream.pipe(zlib.createInflateRaw());

          const ok = await consumeTextLines(textStream, onLine, () => {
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
        return await streamEntryFromHttp200(probe.body, entryName, onLine, probeCtrl);
      }
      await probe.arrayBuffer().catch(() => {});
      return false;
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

    const entry = parseCentralDirectoryEntries(cdBuf).find((e) => e.name === entryName);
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
    const textStream: NodeJS.ReadableStream =
      entry.compressionMethod === 0
        ? compressedStream
        : compressedStream.pipe(zlib.createInflateRaw());

    return await consumeTextLines(textStream, onLine, () => compressedStream.destroy());
  } catch {
    return false;
  } finally {
    clearTimeout(probeTimer);
  }
}
