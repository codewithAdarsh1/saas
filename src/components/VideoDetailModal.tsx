import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  Layers,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { PinSearchResult } from '../types/studio';
import { buildFfmpegCommand, sanitizeDownloadFilename } from '../utils/pinterestParser';
import { classifyOrientation, formatCompact, formatDuration } from '../utils/videoScoring';
import { VideoPlayer } from './VideoPlayer';

interface VideoDetailModalProps {
  video: PinSearchResult;
  topicHint?: string;
  onClose: () => void;
  onToggleSave: (id: string) => void;
  onQueueVideo: (video: PinSearchResult) => void;
  onQueueSeries?: (parts: PinSearchResult[]) => void;
  onBlockCreator?: (creator: string) => void;
  onAddExample?: (video: PinSearchResult) => void;
  onDownloadMp4: (video: PinSearchResult) => void;
  downloading: boolean;
  onOpenStudio: (video: PinSearchResult) => void;
  onNotify: (title: string, message: string) => void;
}

export const VideoDetailModal: React.FC<VideoDetailModalProps> = ({
  video,
  topicHint,
  onClose,
  onToggleSave,
  onQueueVideo,
  onQueueSeries,
  onBlockCreator,
  onAddExample,
  onDownloadMp4,
  downloading,
  onOpenStudio,
  onNotify,
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [activeVideo, setActiveVideo] = useState<PinSearchResult>(video);
  const [seriesParts, setSeriesParts] = useState<PinSearchResult[]>([]);
  const [hasSearchedSeries, setHasSearchedSeries] = useState(false);
  const [findingSeries, setFindingSeries] = useState(false);
  const [mergingSeries, setMergingSeries] = useState(false);
  const [seriesError, setSeriesError] = useState<string | null>(null);

  useEffect(() => {
    setActiveVideo(video);
    setSeriesParts([]);
    setHasSearchedSeries(false);
    setSeriesError(null);
  }, [video.id]);

  // Keep saved/downloaded state in sync when parent updates the primary video
  useEffect(() => {
    if (activeVideo.id === video.id) {
      setActiveVideo((prev) => ({
        ...prev,
        saved: video.saved,
        downloaded: video.downloaded,
        aiAnalysis: video.aiAnalysis ?? prev.aiAnalysis,
      }));
    }
  }, [video.saved, video.downloaded, video.aiAnalysis, video.id, activeVideo.id]);

  const orient = classifyOrientation(activeVideo.width, activeVideo.height);
  const dur = activeVideo.durationSec ?? 0;
  const isMonetizable60 = dur >= 60;
  const sb = activeVideo.scoreBreakdown;
  const ffmpegCmd = activeVideo.videoUrl
    ? buildFfmpegCommand(activeVideo.videoUrl, activeVideo.seoTitle || activeVideo.title, activeVideo.seoTags || '')
    : '';
  const isPrimaryVideo = activeVideo.id === video.id;

  const copyCommand = async () => {
    if (!ffmpegCmd) return;
    try {
      await navigator.clipboard.writeText(ffmpegCmd);
      setCopiedCmd(true);
      onNotify('Copied command', 'Paste into your terminal to download and scrub metadata.');
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      onNotify('Copy failed', 'Select and copy the command manually.');
    }
  };

  const handleFindSeriesParts = async () => {
    setFindingSeries(true);
    setSeriesError(null);
    try {
      const resp = await fetch('/api/pinterest/find-series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video,
          topicHint: topicHint || '',
          minDuration: 15,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Could not locate related series parts.');
      }
      const found: PinSearchResult[] = Array.isArray(data.parts) ? data.parts : [];
      setSeriesParts(found);
      setHasSearchedSeries(true);
      if (found.length <= 1) {
        onNotify('No extra parts found', 'Only the current episode matched this series title or creator.');
      } else {
        onNotify('Series parts loaded', `Found ${found.length} episodes ordered from Part 1 onward.`);
      }
    } catch (err) {
      setSeriesError(err instanceof Error ? err.message : 'Unable to search for series parts.');
    } finally {
      setFindingSeries(false);
    }
  };

  const handleMergeSeries = async () => {
    const stitchable = seriesParts.filter((p) => Boolean(p.videoUrl));
    if (stitchable.length < 2) {
      setSeriesError('Need at least 2 episodes with stream URLs to stitch into one MP4.');
      return;
    }
    setMergingSeries(true);
    setSeriesError(null);
    const seriesTitle = video.seriesBaseTitle || video.seoTitle || video.title || 'Full-Series';
    try {
      const resp = await fetch('/api/pinterest/merge-series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seriesTitle,
          parts: stitchable.slice(0, 6).map((p) => ({
            videoUrl: p.videoUrl,
            title: p.title,
            partNumber: p.seriesPartNumber,
          })),
        }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({ error: 'MP4 stitching failed.' }));
        throw new Error(errData.error || 'MP4 stitching failed.');
      }
      const blob = await resp.blob();
      const filename = sanitizeDownloadFilename(`${seriesTitle}-full-series`, 'mp4');
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      onNotify('Full series ready', `Stitched ${Math.min(stitchable.length, 6)} parts into ${filename}.`);
    } catch (err) {
      setSeriesError(err instanceof Error ? err.message : 'Could not stitch series into MP4.');
    } finally {
      setMergingSeries(false);
    }
  };

  const formatPartBadge = (item: PinSearchResult) => {
    if (item.seriesPartNumber === undefined) return 'Clip';
    return item.seriesTotalParts
      ? `Part ${item.seriesPartNumber}/${item.seriesTotalParts}`
      : `Part ${item.seriesPartNumber}`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect ${activeVideo.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-slate-900">
              {activeVideo.seoTitle || activeVideo.title}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span>{activeVideo.creator ? `@${activeVideo.creator}` : 'Creator unknown'}</span>
              {activeVideo.creator && onBlockCreator && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onBlockCreator(activeVideo.creator!)}
                    className="font-medium text-red-600 hover:text-red-800 hover:underline cursor-pointer"
                  >
                    Block creator
                  </button>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatDuration(activeVideo.durationSec)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {activeVideo.width && activeVideo.height ? `${activeVideo.width}×${activeVideo.height}` : 'Adaptive'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{orient.label}</span>
              {activeVideo.seriesPartNumber !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-indigo-700">{formatPartBadge(activeVideo)}</span>
                </>
              )}
              {isMonetizable60 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-teal-700">60s+ Rewards Eligible</span>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close video details"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 md:grid-cols-12">
          {/* Left media preview */}
          <div className="md:col-span-5 space-y-4">
            <div className="relative aspect-[9/14] w-full overflow-hidden rounded-lg border border-slate-200 bg-black">
              {activeVideo.videoUrl ? (
                <VideoPlayer
                  key={activeVideo.id}
                  videoUrl={activeVideo.videoUrl}
                  posterUrl={activeVideo.thumbnailUrl}
                  sourceUrl={activeVideo.pinUrl}
                  title={activeVideo.seoTitle || activeVideo.title}
                  autoPlay
                  loop
                />
              ) : activeVideo.thumbnailUrl ? (
                <>
                  <img
                    src={activeVideo.thumbnailUrl}
                    alt={activeVideo.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent p-3.5 text-white">
                    <div className="flex items-center justify-between font-mono text-xs tabular-nums">
                      <span>{formatDuration(activeVideo.durationSec)}</span>
                      <span>Score {activeVideo.viralScore ?? 0}/100</span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 text-slate-400">
                  <Film className="h-8 w-8 mb-2" />
                  <span className="text-xs">No preview image</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onDownloadMp4(activeVideo)}
                disabled={downloading || !activeVideo.videoUrl}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                Download MP4
              </button>
              <button
                type="button"
                onClick={() => onQueueVideo(activeVideo)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add to Queue
              </button>
              {isPrimaryVideo ? (
                <button
                  type="button"
                  onClick={() => onToggleSave(video.id)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  {video.saved ? <BookmarkCheck className="h-3.5 w-3.5 text-indigo-600" /> : <Bookmark className="h-3.5 w-3.5" />}
                  {video.saved ? 'Saved' : 'Save Pick'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveVideo(video)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Back to Pick
                </button>
              )}
              <a
                href={activeVideo.pinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Source
              </a>
              {onAddExample && (
                <button
                  type="button"
                  onClick={() => onAddExample(activeVideo)}
                  className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs font-medium text-indigo-800 hover:bg-indigo-100 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Use as Example for Channel
                </button>
              )}
            </div>
          </div>

          {/* Right metrics + breakdown + Series + AI analysis */}
          <div className="md:col-span-7 space-y-5">
            {/* Real engagement stats strip */}
            <div className="grid grid-cols-2 gap-4 border-b border-slate-200 pb-4 sm:grid-cols-4">
              <div>
                <div className="text-xs text-slate-500">Reactions</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {formatCompact(activeVideo.reactions)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Followers</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {activeVideo.creatorFollowers !== undefined ? formatCompact(activeVideo.creatorFollowers) : '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Outlier Ratio</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-indigo-700 tabular-nums">
                  {activeVideo.outlierRatio !== undefined ? `${activeVideo.outlierRatio}x` : '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Velocity / Day</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {activeVideo.reactionsPerDay !== undefined ? formatCompact(activeVideo.reactionsPerDay) : '—'}
                </div>
              </div>
            </div>

            {/* Multi-Part Series Manager */}
            <div
              data-testid="series-manager-panel"
              className={`rounded-lg border p-3.5 space-y-3 ${
                video.seriesPartNumber !== undefined
                  ? 'border-amber-200/80 bg-amber-50/40'
                  : 'border-slate-200 bg-slate-50/50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Layers className="h-3.5 w-3.5 text-indigo-600" />
                    {video.seriesPartNumber !== undefined
                      ? `Multi-Part Series — ${video.seriesBaseTitle || 'Episode Detected'}`
                      : 'Multi-Part Series Lookup'}
                  </h3>
                  {video.hasMissingPart1 && !hasSearchedSeries && (
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-800">
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      {formatPartBadge(video)} detected without Part 1 in this batch — find missing episodes before posting.
                    </p>
                  )}
                  {!video.hasMissingPart1 && (
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Hunt down Part 1, Part 2, and Part 3 from this creator, preview in order, queue day-by-day, or stitch into 1 MP4.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleFindSeriesParts}
                  disabled={findingSeries || mergingSeries}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {findingSeries ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5 text-indigo-600" />
                  )}
                  {findingSeries ? 'Searching...' : hasSearchedSeries ? 'Refresh Parts' : 'Find Missing Parts'}
                </button>
              </div>

              {seriesError && (
                <p className="text-xs text-red-700">{seriesError}</p>
              )}

              {seriesParts.length > 0 && (
                <div className="space-y-2">
                  <div className="divide-y divide-slate-200/80 overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {seriesParts.map((part) => {
                      const isCurrent = part.id === activeVideo.id;
                      return (
                        <button
                          key={part.id}
                          type="button"
                          onClick={() => setActiveVideo(part)}
                          className={`flex w-full items-center gap-3 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                            isCurrent ? 'bg-indigo-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="relative h-12 w-9 shrink-0 overflow-hidden rounded bg-slate-900">
                            {part.thumbnailUrl ? (
                              <img
                                src={part.thumbnailUrl}
                                alt={part.title}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <Film className="m-auto mt-3.5 h-4 w-4 text-slate-400" />
                            )}
                            {isCurrent && (
                              <div className="absolute inset-0 flex items-center justify-center bg-indigo-950/45 text-white">
                                <Play className="h-3.5 w-3.5 fill-current" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-semibold text-indigo-700 tabular-nums shrink-0">
                                {formatPartBadge(part)}
                              </span>
                              <span className="truncate font-medium text-slate-900">
                                {part.seoTitle || part.title}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                              {formatDuration(part.durationSec)} · {formatCompact(part.reactions)} rx
                              {part.creator ? ` · @${part.creator}` : ''}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] font-medium text-slate-500">
                            {isCurrent ? 'Playing' : 'Watch'}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {seriesParts.length >= 2 && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {onQueueSeries && (
                        <button
                          type="button"
                          onClick={() => onQueueSeries(seriesParts)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Queue Full Series ({seriesParts.length})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleMergeSeries}
                        disabled={mergingSeries}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {mergingSeries ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Film className="h-3.5 w-3.5" />
                        )}
                        {mergingSeries
                          ? 'Stitching MP4...'
                          : `Stitch into 1 MP4 (${Math.min(seriesParts.length, 6)})`}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {hasSearchedSeries && seriesParts.length <= 1 && (
                <p className="text-[11px] text-slate-500">
                  No additional matching episodes were found on Pinterest yet. Try searching the series title directly.
                </p>
              )}
            </div>

            {/* AI Trend Match */}
            {(activeVideo.trendMatchScore !== undefined || activeVideo.matchedTrend) && (
              <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-indigo-900">
                    {activeVideo.matchedTrend || 'AI Trend Match'}
                  </span>
                  {activeVideo.trendMatchScore !== undefined && (
                    <span className="font-mono font-semibold text-indigo-700 tabular-nums">
                      {activeVideo.trendMatchScore}% match
                    </span>
                  )}
                </div>
                {activeVideo.trendReason && (
                  <p className="text-xs text-slate-700">{activeVideo.trendReason}</p>
                )}
              </div>
            )}

            {/* Viral Score Breakdown */}
            {sb && (
              <div className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">Viral Potential Breakdown</h3>
                  <span className="font-mono text-sm font-semibold text-indigo-700 tabular-nums">
                    {sb.total} / 100
                  </span>
                </div>
                <div className="space-y-2">
                  {[
                    { label: 'Engagement Volume', val: sb.engagement, max: 35 },
                    { label: 'Creator Outlier Ratio', val: sb.outlier, max: 20 },
                    { label: 'Retention Duration (30s+)', val: sb.retentionDuration, max: 20 },
                    { label: 'HD Quality & Vertical Format', val: sb.qualityFormat, max: 15 },
                    { label: 'Freshness & Momentum', val: sb.momentum, max: 10 },
                  ].map((row) => (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span>{row.label}</span>
                        <span className="font-mono tabular-nums">
                          {row.val}/{row.max}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-indigo-600 transition-all"
                          style={{ width: `${Math.min(100, (row.val / row.max) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Deep AI Analysis if generated */}
            {activeVideo.aiAnalysis && (
              <div className="space-y-2.5 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                    <Sparkles className="h-4 w-4 text-indigo-600" />
                    AI Retention &amp; Monetization Audit
                  </h3>
                  <span className="font-mono text-xs text-slate-600 tabular-nums">
                    Hook {activeVideo.aiAnalysis.hookScore}/100 · {activeVideo.aiAnalysis.retentionTier} Retention
                  </span>
                </div>
                <dl className="grid grid-cols-1 gap-2 text-xs text-slate-700">
                  <div>
                    <dt className="font-medium text-slate-500">Opening 0–3s Hook Script</dt>
                    <dd className="mt-0.5 text-slate-900">{activeVideo.aiAnalysis.openingHook}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-slate-500">Why It Gains Views</dt>
                    <dd className="mt-0.5">{activeVideo.aiAnalysis.whyItWorks}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-slate-500">Monetization Fit</dt>
                    <dd className="mt-0.5">{activeVideo.aiAnalysis.monetizationFit}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-slate-500">Pitfall to Avoid</dt>
                    <dd className="mt-0.5 text-amber-800">{activeVideo.aiAnalysis.avoidPitfall}</dd>
                  </div>
                </dl>
              </div>
            )}

            {/* Generated SEO metadata / Visual annotations */}
            <div className="space-y-2 border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Metadata &amp; Description</h3>
                <button
                  type="button"
                  onClick={() => onOpenStudio(activeVideo)}
                  className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                >
                  Edit in Studio
                </button>
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                {activeVideo.seoDescription || activeVideo.description || 'No description provided on source pin.'}
              </p>
              {(activeVideo.seoTags || (activeVideo.visualTags && activeVideo.visualTags.length > 0)) && (
                <p className="text-xs text-slate-500">
                  {activeVideo.seoTags || activeVideo.visualTags?.join(' · ')}
                </p>
              )}
            </div>

            {/* FFmpeg scrub command */}
            {ffmpegCmd && (
              <div className="space-y-1.5 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">Local ffmpeg Download &amp; Scrub Command</span>
                  <button
                    type="button"
                    onClick={copyCommand}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    {copiedCmd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedCmd ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                  {ffmpegCmd}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

