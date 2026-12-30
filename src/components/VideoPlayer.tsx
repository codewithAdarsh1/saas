import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { ExternalLink, Loader2, RotateCcw } from 'lucide-react';

interface VideoPlayerProps {
  videoUrl?: string;
  posterUrl?: string;
  sourceUrl?: string;
  title: string;
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
  className?: string;
  onError?: (message: string) => void;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  videoUrl,
  posterUrl,
  sourceUrl,
  title,
  autoPlay = true,
  muted = false,
  loop = true,
  className = '',
  onError,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [loading, setLoading] = useState<boolean>(Boolean(videoUrl));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState<number>(0);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !videoUrl) {
      setLoading(false);
      setErrorMsg('No direct video stream URL available.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    const isHls = /\.m3u8(\?|$)/i.test(videoUrl);
    const proxiedSrc = `/api/pinterest/hls-proxy?url=${encodeURIComponent(videoUrl)}`;
    let hls: Hls | null = null;
    let cancelled = false;

    const handleCanPlay = () => {
      if (cancelled) return;
      setLoading(false);
      if (autoPlay) {
        videoEl.play().catch(() => {
          // Browser autoplay policy may block unmuted autoplay; retry muted
          videoEl.muted = true;
          videoEl.play().catch(() => undefined);
        });
      }
    };

    const handleMediaError = () => {
      if (cancelled) return;
      const msg = 'Unable to play this stream inside the browser.';
      setLoading(false);
      setErrorMsg(msg);
      onErrorRef.current?.(msg);
    };

    videoEl.addEventListener('canplay', handleCanPlay);
    videoEl.addEventListener('error', handleMediaError);

    if (isHls && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 15,
      });
      hls.loadSource(proxiedSrc);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        setLoading(false);
        if (autoPlay) {
          videoEl.play().catch(() => {
            videoEl.muted = true;
            videoEl.play().catch(() => undefined);
          });
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (cancelled || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          const msg = 'Stream failed to load (network or expired link).';
          setLoading(false);
          setErrorMsg(msg);
          onErrorRef.current?.(msg);
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls?.recoverMediaError();
        } else {
          const msg = 'Video codec could not be decoded.';
          setLoading(false);
          setErrorMsg(msg);
          onErrorRef.current?.(msg);
        }
      });
    } else if (isHls && videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari native HLS
      videoEl.src = proxiedSrc;
    } else {
      // Direct MP4 via CORS-safe proxy
      videoEl.src = proxiedSrc;
    }

    return () => {
      cancelled = true;
      videoEl.removeEventListener('canplay', handleCanPlay);
      videoEl.removeEventListener('error', handleMediaError);
      if (hls) {
        hls.destroy();
      } else {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    };
  }, [videoUrl, autoPlay, retryKey]);

  return (
    <div className={`relative h-full w-full overflow-hidden bg-black ${className}`}>
      <video
        ref={videoRef}
        poster={posterUrl}
        controls
        playsInline
        muted={muted}
        loop={loop}
        preload="metadata"
        aria-label={`Play video: ${title}`}
        className="h-full w-full object-contain bg-black"
      />

      {loading && !errorMsg && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black/45 text-white">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="mt-2 text-xs font-medium">Loading stream...</span>
        </div>
      )}

      {errorMsg && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/90 px-4 text-center text-white">
          <p className="text-xs font-medium text-slate-200">{errorMsg}</p>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setRetryKey((k) => k + 1)}
              className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/25 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </button>
            {sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/25 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Source
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
