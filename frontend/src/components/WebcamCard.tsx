import { useEffect, useState } from 'react';
import { Camera, ExternalLink, MapPin, Play, RefreshCw, X } from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { WebcamRecord } from '../types';

interface WebcamCardProps {
  webcam: WebcamRecord;
  onUpdateWebcam?: (updated: WebcamRecord) => void;
  onClose: () => void;
}

export function WebcamCard({ webcam, onUpdateWebcam, onClose }: WebcamCardProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [cacheBust, setCacheBust] = useState<number>(() => Date.now());
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setShowPlayer(false);
    setImgError(false);
    setCacheBust(Date.now());
  }, [webcam.id]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setImgError(false);
    try {
      const res = await fetch(`${API_HTTP_BASE}/api/webcams/${encodeURIComponent(webcam.id)}`);
      if (res.ok) {
        const fresh = (await res.json()) as WebcamRecord;
        onUpdateWebcam?.(fresh);
      }
    } catch {
      // Fallback to local cache-bust refresh
    } finally {
      setCacheBust(Date.now());
      setRefreshing(false);
    }
  };

  const previewSrc = webcam.previewUrl
    ? `${webcam.previewUrl}${webcam.previewUrl.includes('?') ? '&' : '?'}t=${cacheBust}`
    : undefined;

  const sourceLabel =
    webcam.source === 'windy'
      ? 'Windy Webcams'
      : webcam.source === 'live-streams'
        ? 'Live Environment'
        : 'Italia Live';

  return (
    <aside className="pointer-events-auto fixed bottom-14 left-4 z-20 w-[372px] max-w-[calc(100vw-2rem)] max-h-[68vh] flex flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-lg shadow-black/5">
      {/* Header */}
      <div className="border-b border-neutral-200 px-3.5 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900">
                <Camera className="h-3 w-3 text-sky-600" />
                Webcam Live
              </span>
              <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600">
                {webcam.category}
              </span>
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                {sourceLabel}
              </span>
            </div>
            <h3 className="mt-1 truncate text-sm font-semibold text-neutral-900">{webcam.title}</h3>
            {(webcam.city || webcam.region) && (
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-neutral-500">
                <MapPin className="h-3 w-3 shrink-0 text-neutral-400" />
                <span className="truncate">
                  {[webcam.city, webcam.region, webcam.country].filter(Boolean).join(' · ')}
                </span>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi webcam"
            className="rounded-lg p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Media Area */}
      <div className="p-3">
        <div className="relative overflow-hidden rounded-xl border border-neutral-200 bg-neutral-950 aspect-video">
          {showPlayer && webcam.playerUrl ? (
            <iframe
              src={webcam.playerUrl}
              title={webcam.title}
              className="h-full w-full border-0"
              allow="autoplay; fullscreen"
              loading="lazy"
            />
          ) : previewSrc && !imgError ? (
            <img
              src={previewSrc}
              alt={webcam.title}
              onError={() => setImgError(true)}
              className="h-full w-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-neutral-300">
              <Camera className="h-7 w-7 text-sky-400" />
              <p className="text-xs font-medium">
                Anteprima diretta non incorporabile per questa cam.
              </p>
              {webcam.externalUrl && (
                <a
                  href={webcam.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-sky-500"
                >
                  Apri stream esterno
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              Aggiorna
            </button>
            {webcam.playerUrl && (
              <button
                type="button"
                onClick={() => setShowPlayer((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  showPlayer
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'
                }`}
              >
                <Play className="h-3 w-3" />
                {showPlayer ? 'Mostra foto' : 'Player Live'}
              </button>
            )}
          </div>

          {webcam.externalUrl && (
            <a
              href={webcam.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 hover:text-sky-900"
            >
              Apri sito
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    </aside>
  );
}
