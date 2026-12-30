import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart2,
  CalendarDays,
  Check,
  Copy,
  Download,
  ExternalLink,
  List,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SocialPlatform } from '../types';
import type {
  AIProviderChoice,
  ChannelProfile,
  PostPerformanceMetrics,
  QueueItem,
} from '../types/studio';
import { filterQueueByChannel } from '../utils/channelProfiles';
import { computeEngagementRate } from '../utils/performanceLoop';
import { sanitizeDownloadFilename } from '../utils/pinterestParser';
import { PLATFORM_SPECS, formatPlatformPost } from '../utils/platformSeo';
import { PlatformIcon } from '../components/PlatformIcon';
import { formatCompact, formatDuration } from '../utils/videoScoring';

interface OAuthPlatformInfo {
  platform: SocialPlatform;
  label: string;
  configured: boolean;
  requiredEnvVars: string[];
  scope: string;
}

interface ConnectedAccount {
  platform: SocialPlatform;
  accountName: string;
  handle: string;
  permissionsStatus: string;
  connectedAt: string;
}

const COPY_PLATFORMS: SocialPlatform[] = [
  'instagram',
  'tiktok',
  'youtube',
  'facebook',
  'twitter',
  'pinterest',
];

interface PublishHubViewProps {
  queue: QueueItem[];
  activeChannel: ChannelProfile;
  aiProvider?: AIProviderChoice;
  onUpdateQueueItem: (id: string, patch: Partial<QueueItem>) => void;
  onRemoveQueueItem: (id: string) => void;
  onExportWorkspace?: () => void;
  onImportWorkspace?: (file: File) => void;
  onGoDiscover: () => void;
  onNotify: (title: string, message: string) => void;
}

export const PublishHubView: React.FC<PublishHubViewProps> = ({
  queue,
  activeChannel,
  aiProvider = 'auto',
  onUpdateQueueItem,
  onRemoveQueueItem,
  onExportWorkspace,
  onImportWorkspace,
  onGoDiscover,
  onNotify,
}) => {
  const [oauthInfo, setOauthInfo] = useState<{
    redirectUri: string;
    platforms: OAuthPlatformInfo[];
  } | null>(null);
  const [connected, setConnected] = useState<ConnectedAccount[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<'channel' | 'all'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>('list');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [selectedPlatformByItem, setSelectedPlatformByItem] = useState<Record<string, SocialPlatform>>({});
  const [expandedCopyId, setExpandedCopyId] = useState<string | null>(null);
  const [generatingCopyId, setGeneratingCopyId] = useState<string | null>(null);
  const [editingMetricsId, setEditingMetricsId] = useState<string | null>(null);
  const [metricsDraft, setMetricsDraft] = useState<{
    views: string;
    likes: string;
    comments: string;
    shares: string;
    saves: string;
  }>({ views: '', likes: '', comments: '', shares: '', saves: '' });
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadOAuthState = () => {
    fetch('/api/oauth/config', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setOauthInfo(data);
      })
      .catch(() => undefined);
    fetch('/api/auth/status', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setConnected(Array.isArray(data?.connected) ? data.connected : []);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    loadOAuthState();
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        loadOAuthState();
        onNotify('Account connected', `Connected ${event.data.platform} via OAuth.`);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        onNotify('Connection failed', event.data.error || 'Could not complete sign-in.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onNotify]);

  const handleCopyPlatformText = async (item: QueueItem, platform: SocialPlatform) => {
    const formatted = formatPlatformPost(platform, item.platformCopy, item);
    try {
      await navigator.clipboard.writeText(formatted.fullText);
      const key = `${item.id}:${platform}`;
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      onNotify(
        `Copied ${PLATFORM_SPECS[platform].shortLabel} post`,
        `${PLATFORM_SPECS[platform].label} title, caption, and hashtags copied.`,
      );
    } catch {
      onNotify('Copy failed', 'Unable to access clipboard.');
    }
  };

  const handleGenerateSixPlatformCopy = async (item: QueueItem) => {
    setGeneratingCopyId(item.id);
    try {
      const resp = await fetch('/api/ai/analytical-metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          channelName: activeChannel.name,
          channelHandle: activeChannel.handle,
          nicheQuery: activeChannel.nicheQuery,
          language: item.language || activeChannel.language,
          contentMode: activeChannel.contentMode,
          examples: activeChannel.examples,
          postingTimes: activeChannel.automation.postingTimes,
          learnedInsights: activeChannel.learnedInsights,
          video: {
            title: item.title,
            description: item.description,
            durationSec: item.durationSec ?? 0,
            reactions: item.reactions ?? 0,
          },
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.data?.platformCopy) {
        throw new Error(data?.error || 'Could not generate 6-platform copy.');
      }
      const d = data.data;
      onUpdateQueueItem(item.id, {
        title: d.seoTitle || item.title,
        description: d.seoDescription || item.description,
        tags: d.seoTags || item.tags,
        seoHook: d.seoHook || item.seoHook,
        viralReason: d.viralReason || item.viralReason,
        bestPostingTip: d.bestPostingTip || item.bestPostingTip,
        platformCopy: d.platformCopy,
      });
      setExpandedCopyId(item.id);
      onNotify('6-Platform Copy ready', 'Generated tailored copy for IG, TikTok, YT, Facebook, X & Pinterest.');
    } catch (err) {
      onNotify('Copy generation failed', err instanceof Error ? err.message : 'Unable to reach AI.');
    } finally {
      setGeneratingCopyId(null);
    }
  };

  const openMetricsEditor = (item: QueueItem) => {
    if (editingMetricsId === item.id) {
      setEditingMetricsId(null);
      return;
    }
    setMetricsDraft({
      views: item.metrics?.views ? String(item.metrics.views) : '',
      likes: item.metrics?.likes ? String(item.metrics.likes) : '',
      comments: item.metrics?.comments ? String(item.metrics.comments) : '',
      shares: item.metrics?.shares ? String(item.metrics.shares) : '',
      saves: item.metrics?.saves ? String(item.metrics.saves) : '',
    });
    setEditingMetricsId(item.id);
  };

  const handleSaveMetrics = (item: QueueItem) => {
    const parseCount = (raw: string) => Math.max(0, Math.round(Number(raw.replace(/[^\d]/g, '')) || 0));
    const views = parseCount(metricsDraft.views);
    if (views <= 0) {
      onNotify('Enter views', 'Add a view count above 0 so AI can learn from this post.');
      return;
    }
    const metrics: PostPerformanceMetrics = {
      views,
      likes: parseCount(metricsDraft.likes),
      comments: parseCount(metricsDraft.comments),
      shares: parseCount(metricsDraft.shares),
      saves: parseCount(metricsDraft.saves),
      loggedAt: new Date().toISOString(),
    };
    onUpdateQueueItem(item.id, { status: 'posted', metrics });
    setEditingMetricsId(null);
    onNotify(
      'Metrics saved & learned',
      `AI updated ${activeChannel.name}'s winning hooks, duration, and hashtags from ${formatCompact(views)} views.`,
    );
  };

  const handleExportQueueJson = () => {
    const blob = new Blob([JSON.stringify(queue, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflow-publish-queue-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('Exported queue', `Downloaded ${queue.length} queued items.`);
  };

  const handleDownloadWatermarkedMp4 = async (item: QueueItem) => {
    if (!item.streamUrl) {
      onNotify('No video stream', 'Open the source link to download this reel.');
      return;
    }
    setDownloadingId(item.id);
    try {
      const endpoint =
        item.sourcePlatform === 'tiktok'
          ? '/api/tiktok/process-video'
          : '/api/pinterest/process-video';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoUrl: item.streamUrl,
          title: item.title,
          metadata: {
            title: item.title,
            description: item.description,
            tags: item.tags,
            artist: item.watermarkText || activeChannel.handle,
            genre: item.category || 'Entertainment',
          },
          watermark: {
            enabled: activeChannel.watermark.enabled,
            text: item.watermarkText || activeChannel.watermark.text || activeChannel.handle,
            position: activeChannel.watermark.position,
            opacity: activeChannel.watermark.opacity,
          },
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'MP4 download failed.' }));
        throw new Error(err.error || 'MP4 download failed.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const filename = sanitizeDownloadFilename(item.title, 'mp4');
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onUpdateQueueItem(item.id, {
        watermarkApplied: resp.headers.get('X-Watermark-Applied') === 'true',
        processStatus: 'watermarked',
      });
      onNotify('MP4 downloaded', `Saved ${filename}.`);
    } catch (err) {
      onNotify('Download failed', err instanceof Error ? err.message : 'Unable to process MP4.');
    } finally {
      setDownloadingId(null);
    }
  };

  const visibleQueue = filterQueueByChannel(queue, scopeFilter === 'channel' ? activeChannel.id : 'all');
  const readyCount = visibleQueue.filter((q) => q.status === 'ready').length;
  const postedCount = visibleQueue.filter((q) => q.status === 'posted').length;
  const learned = activeChannel.learnedInsights;

  const calendarDays = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const days: Array<{ key: string; label: string; subLabel: string; items: QueueItem[] }> = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'short' });
      const subLabel = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const items = visibleQueue
        .filter((q) => (q.scheduledFor || '').startsWith(key))
        .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
      days.push({ key, label, subLabel, items });
    }
    return days;
  }, [visibleQueue]);

  const unscheduledInWindowCount = useMemo(() => {
    const dayKeys = new Set(calendarDays.map((d) => d.key));
    return visibleQueue.filter((q) => !dayKeys.has((q.scheduledFor || '').slice(0, 10))).length;
  }, [calendarDays, visibleQueue]);

  const formatSlot = (iso: string) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso.replace('T', ' ');
    return dt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const formatTimeOnly = (iso: string) => {
    const m = iso.match(/T(\d{2}:\d{2})/);
    if (m) return m[1];
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Publish Queue &amp; Connections</h1>
          <p className="mt-1 text-sm text-slate-600">
            {readyCount} ready · {postedCount} posted · Tailored copy for IG, TikTok, YT Shorts, Facebook, X &amp; Pinterest.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onImportWorkspace && (
            <>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onImportWorkspace(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                Import Backup
              </button>
            </>
          )}
          {onExportWorkspace && (
            <button
              type="button"
              onClick={onExportWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Export Backup
            </button>
          )}
          {queue.length > 0 && (
            <button
              type="button"
              onClick={handleExportQueueJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Queue JSON
            </button>
          )}
        </div>
      </div>

      {/* AI Winner Learning Banner */}
      {learned && learned.sampleCount > 0 ? (
        <section className="rounded-xl border border-indigo-200 bg-indigo-50/60 px-5 py-3.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900">
              <Sparkles className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
              AI Winner Learning active for {activeChannel.name} ({learned.sampleCount} tracked {learned.sampleCount === 1 ? 'post' : 'posts'})
            </div>
            <p className="mt-1 text-xs text-indigo-800/90 leading-relaxed">
              Avg <span className="font-mono font-semibold tabular-nums">{formatCompact(learned.avgViews)}</span> views ·{' '}
              <span className="font-mono font-semibold tabular-nums">{learned.avgEngagementRate}%</span> engagement ·
              Winning length <span className="font-semibold">{learned.bestDurationBucket}</span> ·
              Best slot <span className="font-mono font-semibold">{learned.bestPostingTime}</span>
              {learned.winningHashtags.length > 0 ? ` · Top tags ${learned.winningHashtags.slice(0, 4).join(' ')}` : ''}
            </p>
          </div>
          <span className="text-[11px] font-medium text-indigo-700 shrink-0">
            Auto-applied to Discover &amp; SEO
          </span>
        </section>
      ) : (
        visibleQueue.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              After publishing a reel, click <span className="font-semibold text-slate-900">Log Views</span> on the card so AI learns your winning lengths, times, and hashtags.
            </span>
          </div>
        )
      )}

      {/* Queue List / 7-Day Calendar */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-900 whitespace-nowrap">Queued Videos ({visibleQueue.length})</h2>
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap ${
                  viewMode === 'list' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                List
              </button>
              <button
                type="button"
                onClick={() => setViewMode('calendar')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap ${
                  viewMode === 'calendar' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <CalendarDays className="h-3.5 w-3.5" />
                7-Day Calendar
              </button>
            </div>
          </div>

          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setScopeFilter('channel')}
              className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                scopeFilter === 'channel' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {activeChannel.name}
            </button>
            <button
              type="button"
              onClick={() => setScopeFilter('all')}
              className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                scopeFilter === 'all' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Channels
            </button>
          </div>
        </div>

        {visibleQueue.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-900">Your publish queue is empty</p>
            <p className="mt-1 text-xs text-slate-500">
              Select high-engagement 30s+ videos in Discover (or paste a TikTok link) and schedule them here.
            </p>
            <button
              type="button"
              onClick={onGoDiscover}
              className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 cursor-pointer"
            >
              Browse 30s+ Videos
            </button>
          </div>
        ) : viewMode === 'calendar' ? (
          <div className="p-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7">
              {calendarDays.map((day) => (
                <div
                  key={day.key}
                  className={`rounded-lg border p-2.5 min-h-[150px] flex flex-col ${
                    day.items.length > 0 ? 'border-slate-200 bg-white' : 'border-dashed border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-baseline justify-between border-b border-slate-100 pb-1.5 mb-2">
                    <span className="text-xs font-semibold text-slate-900">{day.label}</span>
                    <span className="text-[11px] font-mono text-slate-400">{day.subLabel}</span>
                  </div>
                  {day.items.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center py-4">
                      <span className="text-[11px] text-slate-400">Open slot</span>
                      <button
                        type="button"
                        onClick={onGoDiscover}
                        className="mt-1 text-[11px] font-medium text-indigo-600 hover:underline cursor-pointer"
                      >
                        + Find reel
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {day.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setViewMode('list');
                            setExpandedCopyId(item.id);
                          }}
                          className={`w-full text-left rounded-md border p-2 transition-colors cursor-pointer ${
                            item.status === 'posted'
                              ? 'border-teal-200 bg-teal-50/60 hover:bg-teal-50'
                              : 'border-indigo-100 bg-indigo-50/40 hover:bg-indigo-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-slate-500">
                            <span>{formatTimeOnly(item.scheduledFor) || '—'}</span>
                            <span className={item.status === 'posted' ? 'text-teal-700 font-semibold' : 'text-indigo-700'}>
                              {item.status === 'posted' ? 'Posted' : 'Ready'}
                            </span>
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] font-medium text-slate-900 leading-snug">
                            {item.title}
                          </div>
                          {item.metrics?.views ? (
                            <div className="mt-1 text-[10px] font-mono text-teal-700">
                              {formatCompact(item.metrics.views)} views
                            </div>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {unscheduledInWindowCount > 0 && (
              <p className="text-xs text-slate-500">
                {unscheduledInWindowCount} older or later {unscheduledInWindowCount === 1 ? 'item is' : 'items are'} outside the next 7 days — switch to List view to manage all posts.
              </p>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleQueue.map((item) => {
              const activePlatform: SocialPlatform = selectedPlatformByItem[item.id] ?? 'instagram';
              const formattedCopy = formatPlatformPost(activePlatform, item.platformCopy, item);
              const isCopyOpen = expandedCopyId === item.id;
              const isMetricsOpen = editingMetricsId === item.id;
              const engRate = item.metrics ? computeEngagementRate(item) : 0;
              const isCopied = copiedKey === `${item.id}:${activePlatform}`;

              return (
                <div key={item.id} className="px-5 py-4 space-y-3">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex min-w-0 items-start gap-3.5">
                      {item.thumbnailUrl ? (
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-16 w-12 shrink-0 rounded-md object-cover bg-slate-200"
                        />
                      ) : (
                        <div className="h-16 w-12 shrink-0 rounded-md bg-slate-100" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-900">{item.title}</div>
                        <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                          {item.channelName ? `${item.channelName} · ` : ''}
                          {item.sourcePlatform === 'tiktok' ? 'TikTok · ' : ''}
                          {formatSlot(item.scheduledFor)}
                          {item.durationSec ? ` · ${formatDuration(item.durationSec)}` : ''}
                          {item.reactions !== undefined && item.reactions > 0 ? ` · ${formatCompact(item.reactions)} rx` : ''}
                          {item.watermarkApplied ? ` · WM ${item.watermarkText || ''}` : ''}
                          {` · ${item.status === 'posted' ? 'Posted' : 'Ready'}`}
                        </p>
                        {item.metrics?.views ? (
                          <p className="mt-0.5 text-[11px] font-mono text-teal-700 tabular-nums">
                            Real results: {formatCompact(item.metrics.views)} views · {formatCompact(item.metrics.likes)} likes · {engRate}% eng
                          </p>
                        ) : null}
                        {item.seoHook && (
                          <p className="mt-1 line-clamp-1 text-xs text-slate-700">
                            <span className="font-medium text-slate-900">Hook: </span>
                            {item.seoHook}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {item.streamUrl && (
                        <button
                          type="button"
                          onClick={() => handleDownloadWatermarkedMp4(item)}
                          disabled={downloadingId === item.id}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          {downloadingId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          MP4
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedCopyId(isCopyOpen ? null : item.id)}
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                          isCopyOpen
                            ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        6-Platform Copy
                      </button>
                      <button
                        type="button"
                        onClick={() => openMetricsEditor(item)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                          isMetricsOpen || item.metrics?.views
                            ? 'border-teal-500 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <BarChart2 className="h-3.5 w-3.5" />
                        {item.metrics?.views ? 'Update Views' : 'Log Views'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateQueueItem(item.id, {
                            status: item.status === 'posted' ? 'ready' : 'posted',
                          })
                        }
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                          item.status === 'posted'
                            ? 'border-teal-600 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {item.status === 'posted' ? 'Posted' : 'Mark Posted'}
                      </button>
                      {item.sourceUrl && (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open source for ${item.title}`}
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveQueueItem(item.id)}
                        aria-label={`Remove ${item.title}`}
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Expandable 6-Platform Tailored Copy Panel */}
                  {isCopyOpen && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-white p-0.5 border border-slate-200">
                          {COPY_PLATFORMS.map((p) => {
                            const spec = PLATFORM_SPECS[p];
                            const selected = activePlatform === p;
                            return (
                              <button
                                key={p}
                                type="button"
                                onClick={() =>
                                  setSelectedPlatformByItem((prev) => ({ ...prev, [item.id]: p }))
                                }
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                                  selected
                                    ? 'bg-indigo-600 text-white'
                                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                                }`}
                              >
                                <PlatformIcon platform={p} className="h-3.5 w-3.5" />
                                {spec.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-[11px] font-mono tabular-nums ${
                              formattedCopy.charCount > formattedCopy.charLimit
                                ? 'text-red-600 font-semibold'
                                : 'text-slate-500'
                            }`}
                          >
                            {formattedCopy.charCount}/{formattedCopy.charLimit} chars
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyPlatformText(item, activePlatform)}
                            className="inline-flex items-center gap-1 rounded-md bg-white border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                          >
                            {isCopied ? (
                              <Check className="h-3.5 w-3.5 text-teal-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            Copy {PLATFORM_SPECS[activePlatform].shortLabel}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5 text-xs">
                        {formattedCopy.title && (
                          <div>
                            <span className="font-semibold text-slate-700">Title: </span>
                            <span className="text-slate-900">{formattedCopy.title}</span>
                          </div>
                        )}
                        <p className="whitespace-pre-wrap text-slate-800 leading-relaxed">
                          {formattedCopy.body || 'No caption generated yet.'}
                        </p>
                        {formattedCopy.hashtags.length > 0 && (
                          <p className="text-indigo-700 font-medium">
                            {formattedCopy.hashtags.join(' ')}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                          <span>
                            {PLATFORM_SPECS[activePlatform].label}: {PLATFORM_SPECS[activePlatform].tip}
                            {formattedCopy.extraHint ? ` · ${formattedCopy.extraHint}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleGenerateSixPlatformCopy(item)}
                            disabled={generatingCopyId === item.id}
                            className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50 cursor-pointer"
                          >
                            {generatingCopyId === item.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            {item.platformCopy ? 'Regenerate 6-Platform Copy' : 'Generate 6-Platform Copy'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Inline Log Views Editor */}
                  {isMetricsOpen && (
                    <div className="rounded-lg border border-teal-200 bg-teal-50/40 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-teal-900">
                          Log real post performance (teaches AI what works for {activeChannel.name})
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                        {(
                          [
                            ['views', 'Views *'],
                            ['likes', 'Likes'],
                            ['comments', 'Comments'],
                            ['shares', 'Shares'],
                            ['saves', 'Saves'],
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className="space-y-1 text-[11px] text-slate-700">
                            <span className="font-medium">{label}</span>
                            <input
                              type="number"
                              min={0}
                              inputMode="numeric"
                              value={metricsDraft[key]}
                              onChange={(e) =>
                                setMetricsDraft((prev) => ({ ...prev, [key]: e.target.value }))
                              }
                              placeholder="0"
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-teal-600 focus:outline-none"
                            />
                          </label>
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveMetrics(item)}
                          className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                        >
                          Save &amp; Train AI
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingMetricsId(null)}
                          className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* OAuth Platform Status */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">Publishing Platforms (OAuth 2.0)</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Configure developer app secrets in Settings &gt; Secrets to enable direct publishing API connections. X / Twitter uses copy-ready tailored captions.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {(oauthInfo?.platforms ?? []).map((p) => {
            const acct = connected.find((c) => c.platform === p.platform);
            return (
              <div key={p.platform} className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <PlatformIcon platform={p.platform} className="h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-medium text-slate-900">{p.label}</div>
                    <div className="text-xs text-slate-500">
                      {acct
                        ? `Connected as ${acct.handle}`
                        : p.configured
                          ? 'Credentials configured'
                          : `Requires ${p.requiredEnvVars.join(' & ')}`}
                    </div>
                  </div>
                </div>
                <span className="text-xs font-medium text-slate-600">
                  {acct ? 'Connected' : p.configured ? 'Ready' : 'Keys needed'}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
