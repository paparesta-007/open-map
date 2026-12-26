import { Camera, ExternalLink, MapPin, X } from 'lucide-react';
import type { WebcamRecord } from '../types';
import { ResponsiveSheet } from './ResponsiveSheet';

interface WebcamCardProps {
  webcam: WebcamRecord;
  onUpdateWebcam?: (updated: WebcamRecord) => void;
  onClose: () => void;
}

export function WebcamCard({ webcam, onClose }: WebcamCardProps) {
  const sourceLabel =
    webcam.source === 'windy'
      ? 'Windy Webcams'
      : webcam.source === 'torinometeo'
        ? 'TorinoMeteo'
        : webcam.source === 'opendatahub'
          ? 'OpenDataHub'
          : webcam.source === 'live-streams'
            ? 'Live Environment'
            : 'Italia Live';

  const targetLink = webcam.externalUrl || webcam.playerUrl || webcam.previewUrl;

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Webcam live">
      <div
        data-sheet-header
        className="px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-sky-900">
                <Camera className="h-3 w-3 text-[#007AFF]" />
                Webcam Live
              </span>
              {webcam.category && (
                <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium text-[#6E6E73]">
                  {webcam.category}
                </span>
              )}
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700">
                {sourceLabel}
              </span>
            </div>

            <h3 className="mt-2.5 text-[16px] font-semibold tracking-tight text-[#1D1D1F]">
              {webcam.title}
            </h3>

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
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {targetLink && (
          <a
            href={targetLink}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#007AFF] px-4 py-2.5 text-[13.5px] font-semibold text-white shadow-xs transition hover:bg-[#0066D6] active:scale-[0.99]"
          >
            <span>Apri webcam</span>
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>
    </ResponsiveSheet>
  );
}
