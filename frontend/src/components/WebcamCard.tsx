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
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[416px] max-w-[100vw] flex-col border-l border-neutral-200/80 bg-white/95 text-[#1D1D1F] shadow-xl backdrop-blur-md">
      {/* Header */}
      <div className="border-b border-neutral-100 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-sky-900">
                <Camera className="h-3 w-3 text-[#007AFF]" />
                Webcam Live
              </span>
              <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium text-[#6E6E73]">
                {webcam.category}
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700">
                {sourceLabel}
              </span>
            </div>
            <h3 className="mt-2 truncate text-[16px] font-semibold tracking-tight text-[#1D1D1F]">{webcam.title}</h3>
            {(webcam.city || webcam.region) && (
              <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-[#6E6E73]">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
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
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#6E6E73] transition hover:bg-neutral-100 hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Media Area */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="relative overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-950 aspect-video">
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
              <p className="text-[12.5px] font-medium">
                Anteprima diretta non incorporabile per questa cam.
              </p>
              {webcam.externalUrl && (
                <a
                  href={webcam.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-[#007AFF] px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#0066D6]"
                >
                  Apri stream esterno
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-[12.5px] font-medium text-[#1D1D1F] transition hover:bg-neutral-100 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Aggiorna
            </button>
            {webcam.playerUrl && (
              <button
                type="button"
                onClick={() => setShowPlayer((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
                  showPlayer
                    ? 'border-[#007AFF] bg-[#007AFF] text-white'
                    : 'border-neutral-200 bg-white text-[#1D1D1F] hover:bg-neutral-50'
                }`}
              >
                <Play className="h-3.5 w-3.5" />
                {showPlayer ? 'Mostra foto' : 'Player Live'}
              </button>
            )}
          </div>

          {webcam.externalUrl && (
            <a
              href={webcam.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#007AFF] hover:underline"
            >
              Apri sito
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>
    </aside>
  );
}
