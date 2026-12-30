import React from 'react';
import { Download, Loader2, Play, Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type { TikTokResolvedVideo } from '../types/studio';
import { sanitizeDownloadFilename } from '../utils/pinterestParser';
import { formatCompact, formatDuration } from '../utils/videoScoring';

interface TikTokGrabberCardProps {
  video: TikTokResolvedVideo;
  onClose?: () => void;
  onWatermarkAndQueue?: (video: TikTokResolvedVideo) => void;
  onOpenStudio?: (video: TikTokResolvedVideo) => void;
  onDownloaded?: (video: TikTokResolvedVideo) => void;
  watermarkLabel?: string;
}

export const TikTokGrabberCard: React.FC<TikTokGrabberCardProps> = ({
  video,
  onClose,
  onWatermarkAndQueue,
  onOpenStudio,
  onDownloaded,
  watermarkLabel,
}) => {
  const [downloading, setDownloading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = React.useState(false);

  const bestUrl = video.hdPlayUrl || video.playUrl;
  const filename = sanitizeDownloadFilename(video.title || `tiktok-${video.id}`, 'mp4');
  const downloadHref = `/api/tiktok/download?url=${encodeURIComponent(bestUrl)}&filename=${encodeURIComponent(filename)}`;

  const handleDirectDownload = async () => {
    setDownloading(true);
    setError(null);
    try {
      const resp = await fetch(downloadHref);
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'Download failed.' }));
        throw new Error(err.error || 'Could not download TikTok video.');
      }
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
      onDownloaded?.(video);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'TikTok download failed.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section
      data-testid="tiktok-grabber-card"
      className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-900">TikTok No-Watermark Downloader</span>
          <span className="text-slate-400">·</span>
          <span className="font-medium text-teal-700">
            {video.isHd ? 'HD Original MP4' : 'Clean MP4'} · No login required
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close TikTok downloader"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-col gap-4 p-4 sm:flex-row">
        {/* Preview / Cover */}
        <div className="relative aspect-[9/16] w-full max-w-[160px] shrink-0 overflow-hidden rounded-lg bg-slate-950 self-center sm:self-start">
          {previewPlaying ? (
            <video
              src={downloadHref}
              poster={video.coverUrl}
              controls
              autoPlay
              playsInline
              className="h-full w-full object-cover"
            />
          ) : (
            <>
              {video.coverUrl && (
                <img
                  src={video.coverUrl}
                  alt={video.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              )}
              <button
                type="button"
                onClick={() => setPreviewPlaying(true)}
                aria-label="Preview TikTok video"
                className="absolute inset-0 flex items-center justify-center bg-black/25 hover:bg-black/40 transition-colors cursor-pointer"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow">
                  <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                </span>
              </button>
              <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums">
                {formatDuration(video.durationSec)}
              </span>
            </>
          )}
        </div>

        {/* Details & Actions */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 line-clamp-2">{video.title}</h3>
            <p className="mt-1 text-xs text-slate-500">
              @{video.authorHandle}
              {video.musicTitle ? ` · ${video.musicTitle}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-700">
            <span>{formatCompact(video.views)} views</span>
            <span>{formatCompact(video.likes)} likes</span>
            <span>{formatCompact(video.comments)} comments</span>
            <span>{formatCompact(video.shares)} shares</span>
            {video.saves > 0 && <span>{formatCompact(video.saves)} saves</span>}
          </div>

          {video.hashtags.length > 0 && (
            <p className="line-clamp-2 text-[11px] font-mono text-indigo-700">
              {video.hashtags.join(' ')}
            </p>
          )}

          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-1.5 text-xs text-red-700">{error}</p>
          )}

          <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleDirectDownload}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {downloading ? 'Downloading HD...' : video.isHd ? 'Download HD (No Watermark)' : 'Download MP4 (No Watermark)'}
            </button>

            {onWatermarkAndQueue && (
              <button
                type="button"
                onClick={() => onWatermarkAndQueue(video)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {watermarkLabel ? `SEO, WM ${watermarkLabel} & Schedule` : 'AI SEO & Schedule'}
              </button>
            )}

            {onOpenStudio && (
              <button
                type="button"
                onClick={() => onOpenStudio(video)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Open in Studio
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            <Plus className="inline h-3 w-3 mr-0.5 -mt-0.5" />
            Original TikTok watermark is removed automatically. Only your channel watermark is added if you choose SEO &amp; Schedule.
          </p>
        </div>
      </div>
    </section>
  );
};
