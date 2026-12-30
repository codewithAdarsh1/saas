import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import type { PlatformMetadata } from '../types';
import type {
  AIProviderChoice,
  ChannelProfile,
  PinSearchResult,
  QueueItem,
} from '../types/studio';
import { buildScheduleSlots } from '../utils/channelProfiles';
import { sanitizeDownloadFilename } from '../utils/pinterestParser';

type StepState = 'pending' | 'running' | 'done' | 'error';

interface BatchEntry {
  video: PinSearchResult;
  scheduledFor: string;
  seoState: StepState;
  mp4State: StepState;
  queueState: StepState;
  seoTitle: string;
  seoHook: string;
  seoDescription: string;
  seoTags: string;
  seoCategory: string;
  viralReason: string;
  bestPostingTip: string;
  platformCopy?: PlatformMetadata;
  mp4BlobUrl?: string;
  mp4Filename?: string;
  watermarkApplied?: boolean;
  error?: string;
}

interface OneClickBatchModalProps {
  videos: PinSearchResult[];
  channel: ChannelProfile;
  aiProvider: AIProviderChoice;
  onClose: () => void;
  onQueueCreated: (items: QueueItem[]) => void;
  onOpenQueue: () => void;
  onMarkDownloaded: (ids: string[]) => void;
}

export const OneClickBatchModal: React.FC<OneClickBatchModalProps> = ({
  videos,
  channel,
  aiProvider,
  onClose,
  onQueueCreated,
  onOpenQueue,
  onMarkDownloaded,
}) => {
  const [entries, setEntries] = useState<BatchEntry[]>(() => {
    const slots = buildScheduleSlots(videos.length, channel.automation.postingTimes);
    return videos.map((video, idx) => ({
      video,
      scheduledFor: slots[idx] || new Date(Date.now() + (idx + 1) * 86_400_000).toISOString().slice(0, 16),
      seoState: 'pending',
      mp4State: 'pending',
      queueState: 'pending',
      seoTitle: video.seoTitle || video.title,
      seoHook: video.seoHook || '',
      seoDescription: video.seoDescription || video.description || '',
      seoTags: video.seoTags || '',
      seoCategory: video.seoCategory || 'Entertainment',
      viralReason: '',
      bestPostingTip: '',
    }));
  });
  const [finished, setFinished] = useState(false);
  const [oauthConnectedCount, setOauthConnectedCount] = useState<number>(0);
  const startedRef = useRef(false);
  const blobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      blobUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const triggerDownload = (url: string, filename: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    let cancelled = false;
    const runPipeline = async () => {
      try {
        const authResp = await fetch('/api/auth/status', { credentials: 'include' });
        if (authResp.ok) {
          const authData = await authResp.json();
          if (!cancelled && Array.isArray(authData?.connected)) {
            setOauthConnectedCount(authData.connected.length);
          }
        }
      } catch {
        // Ignore auth probe error
      }

      const slots = buildScheduleSlots(videos.length, channel.automation.postingTimes);
      const queuedItems: QueueItem[] = [];
      const downloadedIds: string[] = [];

      for (let i = 0; i < videos.length; i++) {
        if (cancelled) break;
        const video = videos[i];
        const scheduledFor = slots[i] || new Date(Date.now() + (i + 1) * 86_400_000).toISOString().slice(0, 16);

        let seoTitle = video.seoTitle || video.title;
        let seoHook = video.seoHook || '';
        let seoDescription = video.seoDescription || video.description || '';
        let seoTags = video.seoTags || '';
        let seoCategory = video.seoCategory || 'Entertainment';
        let viralReason = '';
        let bestPostingTip = '';
        let platformCopy: PlatformMetadata | undefined;

        // Step 1: Analytical Channel-Trained Multi-Platform SEO
        setEntries((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, seoState: 'running' } : row)),
        );
        try {
          const seoResp = await fetch('/api/ai/analytical-metadata', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              video,
              channelName: channel.name,
              channelHandle: channel.handle,
              nicheQuery: channel.nicheQuery,
              language: channel.language,
              contentMode: channel.contentMode,
              examples: channel.examples,
              learnedInsights: channel.learnedInsights,
              postingTimes: channel.automation.postingTimes,
              provider: aiProvider,
            }),
          });
          if (seoResp.ok) {
            const data = await seoResp.json();
            if (data?.ok && data.seo) {
              seoTitle = data.seo.seoTitle || seoTitle;
              seoHook = data.seo.seoHook || seoHook;
              seoDescription = data.seo.seoDescription || seoDescription;
              seoTags = data.seo.seoTags || seoTags;
              seoCategory = data.seo.seoCategory || seoCategory;
              viralReason = data.seo.viralReason || '';
              bestPostingTip = data.seo.bestPostingTip || '';
              if (data.seo.platformCopy) platformCopy = data.seo.platformCopy as PlatformMetadata;
            }
          }
          setEntries((prev) =>
            prev.map((row, idx) =>
              idx === i
                ? {
                    ...row,
                    seoState: 'done',
                    seoTitle,
                    seoHook,
                    seoDescription,
                    seoTags,
                    seoCategory,
                    viralReason,
                    bestPostingTip,
                    platformCopy,
                  }
                : row,
            ),
          );
        } catch {
          setEntries((prev) =>
            prev.map((row, idx) => (idx === i ? { ...row, seoState: 'error' } : row)),
          );
        }

        if (cancelled) break;

        // Step 2: Real MP4 Download + Scrub Metadata + Burn Subtle Bottom Watermark
        let watermarkApplied = false;
        let mp4BlobUrl: string | undefined;
        let mp4Filename: string | undefined;
        let mp4Error: string | undefined;

        if (video.videoUrl) {
          setEntries((prev) =>
            prev.map((row, idx) => (idx === i ? { ...row, mp4State: 'running' } : row)),
          );
          try {
            const processEndpoint =
              video.source === 'tiktok' ? '/api/tiktok/process-video' : '/api/pinterest/process-video';
            const procResp = await fetch(processEndpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                videoUrl: video.videoUrl,
                title: seoTitle,
                metadata: {
                  title: seoTitle,
                  description: seoDescription,
                  tags: seoTags,
                  artist: channel.handle || channel.name,
                  genre: seoCategory,
                },
                watermark: channel.watermark,
              }),
            });
            if (!procResp.ok) {
              const errJson = await procResp.json().catch(() => ({ error: 'MP4 watermarking failed.' }));
              throw new Error(errJson.error || 'MP4 watermarking failed.');
            }
            const blob = await procResp.blob();
            mp4BlobUrl = URL.createObjectURL(blob);
            blobUrlsRef.current.push(mp4BlobUrl);
            mp4Filename = sanitizeDownloadFilename(seoTitle, 'mp4');
            watermarkApplied = procResp.headers.get('X-Watermark-Applied') === 'true';
            downloadedIds.push(video.id);

            if (channel.automation.autoDownloadMp4) {
              triggerDownload(mp4BlobUrl, mp4Filename);
            }

            setEntries((prev) =>
              prev.map((row, idx) =>
                idx === i
                  ? {
                      ...row,
                      mp4State: 'done',
                      mp4BlobUrl,
                      mp4Filename,
                      watermarkApplied,
                    }
                  : row,
              ),
            );
          } catch (err) {
            mp4Error = err instanceof Error ? err.message : 'MP4 processing failed.';
            setEntries((prev) =>
              prev.map((row, idx) =>
                idx === i ? { ...row, mp4State: 'error', error: mp4Error } : row,
              ),
            );
          }
        } else {
          mp4Error = 'Source pin has no direct MP4/HLS video stream URL.';
          setEntries((prev) =>
            prev.map((row, idx) =>
              idx === i ? { ...row, mp4State: 'error', error: mp4Error } : row,
            ),
          );
        }

        if (cancelled) break;

        // Step 3: Schedule into channel queue
        const qItem: QueueItem = {
          id: `q_${video.id}_${Date.now()}_${i}`,
          title: seoTitle,
          sourceUrl: video.pinUrl,
          streamUrl: video.videoUrl,
          thumbnailUrl: video.thumbnailUrl,
          tags: seoTags,
          description: seoDescription,
          category: seoCategory,
          durationSec: video.durationSec,
          viralScore: video.viralScore,
          reactions: video.reactions,
          platforms: channel.automation.targetPlatforms,
          scheduledFor,
          status: 'ready',
          platformCopy,
          createdAt: new Date().toISOString(),
          channelId: channel.id,
          channelName: channel.name,
          seoHook,
          viralReason,
          bestPostingTip,
          language: channel.language,
          watermarkApplied,
          watermarkText: watermarkApplied ? channel.watermark.text : undefined,
          processStatus: watermarkApplied ? 'watermarked' : 'staged',
          sourcePlatform: video.source === 'tiktok' ? 'tiktok' : 'pinterest',
        };
        queuedItems.push(qItem);
        setEntries((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, queueState: 'done' } : row)),
        );
      }

      if (!cancelled) {
        if (queuedItems.length > 0) onQueueCreated(queuedItems);
        if (downloadedIds.length > 0) onMarkDownloaded(downloadedIds);
        setFinished(true);
      }
    };

    runPipeline();
    return () => {
      cancelled = true;
    };
  }, [videos, channel, aiProvider, onQueueCreated, onMarkDownloaded]);

  const formatSlot = (isoLocal: string) => {
    const dt = new Date(isoLocal);
    if (Number.isNaN(dt.getTime())) return isoLocal.replace('T', ' ');
    return dt.toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const renderBadge = (state: StepState, label: string) => {
    if (state === 'running') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
          <Loader2 className="h-3 w-3 animate-spin" />
          {label}
        </span>
      );
    }
    if (state === 'done') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700">
          <CheckCircle2 className="h-3 w-3" />
          {label}
        </span>
      );
    }
    if (state === 'error') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600">
          <AlertCircle className="h-3 w-3" />
          {label}
        </span>
      );
    }
    return <span className="text-[11px] text-slate-400">{label}</span>;
  };

  const doneCount = entries.filter((e) => e.queueState === 'done').length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Running 2-click automation pipeline"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {finished ? 'Pipeline Complete' : 'Processing Selected Reels…'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {channel.name} ({channel.handle}) · {doneCount}/{entries.length} scheduled ·{' '}
              {channel.watermark.enabled ? `Watermark: ${channel.watermark.text}` : 'No watermark'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close progress window"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Rows */}
        <div className="flex-1 divide-y divide-slate-100 overflow-y-auto px-6">
          {entries.map((entry) => (
            <div key={entry.video.id} className="py-4 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-900">
                    {entry.seoTitle}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {renderBadge(entry.seoState, 'Analytical SEO')}
                    {renderBadge(
                      entry.mp4State,
                      entry.watermarkApplied ? 'Watermarked MP4' : 'Video MP4',
                    )}
                    {renderBadge(entry.queueState, `Scheduled ${formatSlot(entry.scheduledFor)}`)}
                  </div>
                </div>
                {entry.mp4BlobUrl && entry.mp4Filename && (
                  <button
                    type="button"
                    onClick={() => triggerDownload(entry.mp4BlobUrl!, entry.mp4Filename!)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Save MP4
                  </button>
                )}
              </div>

              {entry.seoHook && (
                <p className="text-xs text-slate-600">
                  <span className="font-medium text-slate-800">Hook: </span>
                  {entry.seoHook}
                </p>
              )}
              {entry.viralReason && (
                <p className="text-[11px] text-slate-500">{entry.viralReason}</p>
              )}
              {entry.seoTags && (
                <p className="line-clamp-1 font-mono text-[11px] text-indigo-700">{entry.seoTags}</p>
              )}
              {entry.platformCopy && (
                <p className="text-[11px] text-teal-700">
                  Tailored copy ready for IG · TikTok · YT Shorts · Facebook · X · Pinterest
                </p>
              )}
              {entry.error && <p className="text-xs text-red-600">{entry.error}</p>}
            </div>
          ))}
        </div>

        {/* Honest OAuth status note & Footer */}
        <div className="border-t border-slate-200 bg-slate-50/70 px-6 py-4 space-y-3">
          <p className="text-[11px] text-slate-600">
            {oauthConnectedCount > 0
              ? `${oauthConnectedCount} platform OAuth account(s) connected. Videos are staged in your queue with watermarked MP4s and scheduled posting slots.`
              : 'No social OAuth accounts connected yet — your watermarked MP4 videos and fresh analytical captions are staged and scheduled in Publish Queue for 1-click download and posting. Add platform secrets in Settings > Secrets for direct OAuth publishing.'}
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {finished ? 'Stay in Discover' : 'Run in Background'}
            </button>
            <button
              type="button"
              onClick={onOpenQueue}
              disabled={doneCount === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              Open Publish Queue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
