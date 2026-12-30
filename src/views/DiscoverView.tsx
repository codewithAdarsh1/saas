import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  ExternalLink,
  Film,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Wand2,
  X,
} from 'lucide-react';
import { VideoPlayer } from '../components/VideoPlayer';
import { OneClickBatchModal } from '../components/OneClickBatchModal';
import type {
  AIProviderChoice,
  ChannelProfile,
  ContentFormatId,
  DeepStrategyReport,
  PinSearchResult,
  QueueItem,
  ScrapeStats,
  TrendBlueprint,
  VideoSortMode,
} from '../types/studio';
import {
  buildChannelUsedKeySet,
  filterUnusedVideos,
} from '../utils/channelProfiles';
import {
  buildEngagementCsv,
  classifyOrientation,
  filterAndSortVideos,
  formatCompact,
  formatDuration,
} from '../utils/videoScoring';
import {
  FORMAT_OPTIONS,
  getFormatRules,
  normalizeCreatorHandle,
  resolveEffectiveFormat,
} from '../utils/formatPresets';
import { sanitizeDownloadFilename } from '../utils/pinterestParser';
import {
  annotateSeriesMetadata,
  filterBySeriesMode,
  type SeriesFilterMode,
} from '../utils/seriesDetection';
import { buildChannelSeedQuery } from '../utils/relatedExpansion';
import { isTikTokUrlInput } from '../utils/platformSeo';
import { TikTokGrabberCard } from '../components/TikTokGrabberCard';
import { VideoDetailModal } from '../components/VideoDetailModal';
import type { TikTokResolvedVideo } from '../types/studio';

const BLOCKED_CREATORS_STORAGE_KEY = 'syncflow.blockedCreators.v1';

interface DiscoverViewProps {
  query: string;
  onQueryChange: (q: string) => void;
  results: PinSearchResult[];
  scrapeStats: ScrapeStats | null;
  strategyReport: DeepStrategyReport | null;
  aiProvider: AIProviderChoice;
  activeChannel: ChannelProfile;
  queue?: QueueItem[];
  onEditChannel: () => void;
  onAddChannelExample: (video: PinSearchResult) => void;
  onRecordUsedVideos?: (videos: PinSearchResult[], status: 'queued' | 'downloaded') => void;
  onResultsUpdate: (next: PinSearchResult[], stats?: ScrapeStats | null, query?: string) => void;
  onStrategyUpdate: (report: DeepStrategyReport | null) => void;
  onAddQueueItems: (items: QueueItem[]) => void;
  onOpenStudio: (video: PinSearchResult) => void;
  onOpenAnalytics: () => void;
  onOpenQueue: () => void;
  onNotify: (title: string, message: string) => void;
}

const QUICK_TOPICS = [
  'roblox',
  'ai pani puri',
  'aloo bhindi love story',
  'food construction',
  'minecraft',
];

const MIN_DURATION_OPTIONS = [
  { label: '30s+', value: 30 },
  { label: '45s+', value: 45 },
  { label: '60s+', value: 60 },
  { label: '90s+', value: 90 },
  { label: '2m+', value: 120 },
  { label: '3m+', value: 180 },
];

const MAX_DURATION_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: 'Unlimited', value: null },
  { label: '60s', value: 60 },
  { label: '90s', value: 90 },
  { label: '3m', value: 180 },
  { label: '5m', value: 300 },
  { label: '10m', value: 600 },
];

export const DiscoverView: React.FC<DiscoverViewProps> = ({
  query,
  onQueryChange,
  results,
  scrapeStats,
  strategyReport,
  aiProvider,
  activeChannel,
  queue = [],
  onEditChannel,
  onAddChannelExample,
  onRecordUsedVideos,
  onResultsUpdate,
  onStrategyUpdate,
  onAddQueueItems,
  onOpenStudio,
  onOpenAnalytics,
  onOpenQueue,
  onNotify,
}) => {
  // Server scrape params (strictly defaults to 30s min, Unlimited max!)
  const [minDurationSec, setMinDurationSec] = useState<number>(30);
  const [maxDurationSec, setMaxDurationSec] = useState<number | null>(null);
  const [resultLimit, setResultLimit] = useState<number>(20);
  const [deepExpand, setDeepExpand] = useState<boolean>(true);
  const [minReactionsServer, setMinReactionsServer] = useState<number>(0);

  // AI Trend Intelligence & Format Lock controls (default ON for exact IG/YT trending formats)
  const [trendMode, setTrendMode] = useState<boolean>(true);
  const [strictMatch, setStrictMatch] = useState<boolean>(true);
  const [formatId, setFormatId] = useState<ContentFormatId>(activeChannel.formatId || 'auto');
  const [wantPrompt, setWantPrompt] = useState<string>(activeChannel.wantPrompt || '');
  const [avoidPrompt, setAvoidPrompt] = useState<string>(activeChannel.avoidPrompt || '');
  const [batchModalVideos, setBatchModalVideos] = useState<PinSearchResult[] | null>(null);
  const prevChannelRef = useRef<string>(activeChannel.id);

  useEffect(() => {
    if (prevChannelRef.current === activeChannel.id) return;
    prevChannelRef.current = activeChannel.id;
    setFormatId(activeChannel.formatId || 'auto');
    setWantPrompt(activeChannel.wantPrompt || '');
    setAvoidPrompt(activeChannel.avoidPrompt || '');
    if (activeChannel.nicheQuery) onQueryChange(activeChannel.nicheQuery);
    setSelectedIds(new Set());
  }, [activeChannel, onQueryChange]);

  const handleMarkDownloaded = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      const matched = results.filter((r) => idSet.has(r.id));
      if (matched.length > 0) onRecordUsedVideos?.(matched, 'downloaded');
      onResultsUpdate(results.map((r) => (idSet.has(r.id) ? { ...r, downloaded: true } : r)));
    },
    [results, onResultsUpdate, onRecordUsedVideos],
  );
  const [blockedCreators, setBlockedCreators] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(BLOCKED_CREATORS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [trendBlueprint, setTrendBlueprint] = useState<TrendBlueprint | null>(null);
  const [droppedOffTopicItems, setDroppedOffTopicItems] = useState<PinSearchResult[]>([]);
  const [showFilteredOut, setShowFilteredOut] = useState<boolean>(false);
  const [trendWarning, setTrendWarning] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState<boolean>(false);
  const [showTrendRadar, setShowTrendRadar] = useState<boolean>(false);
  const [waveNumber, setWaveNumber] = useState<number>(() => Math.max(1, scrapeStats?.waveUsed ?? 1));
  const [triedQueries, setTriedQueries] = useState<string[]>(() =>
    Array.isArray(scrapeStats?.queriesTried) ? scrapeStats.queriesTried : [],
  );
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [tiktokResolved, setTiktokResolved] = useState<TikTokResolvedVideo | null>(null);
  const [resolvingTikTok, setResolvingTikTok] = useState<boolean>(false);

  useEffect(() => {
    if (typeof scrapeStats?.waveUsed === 'number' && scrapeStats.waveUsed >= 1) {
      setWaveNumber(scrapeStats.waveUsed);
    }
    if (Array.isArray(scrapeStats?.queriesTried)) {
      setTriedQueries(scrapeStats.queriesTried);
    }
  }, [scrapeStats?.waveUsed, scrapeStats?.queriesTried]);

  // Client-side instant filtering & sorting
  const [sortMode, setSortMode] = useState<VideoSortMode>('best_match');
  const [orientationFilter, setOrientationFilter] = useState<'all' | 'vertical' | 'square' | 'landscape'>('all');
  const [seriesMode, setSeriesMode] = useState<SeriesFilterMode>('all');
  const [hdOnly, setHdOnly] = useState<boolean>(false);
  const [monetizableOnly, setMonetizableOnly] = useState<boolean>(false);
  const [showUsedVideos, setShowUsedVideos] = useState<boolean>(false);
  const [tableFilterText, setTableFilterText] = useState<string>('');

  // Loading & interactive states
  const [searching, setSearching] = useState<boolean>(false);
  const [researchingTrends, setResearchingTrends] = useState<boolean>(false);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [generatingSeo, setGeneratingSeo] = useState<boolean>(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveFormat = useMemo(
    () => resolveEffectiveFormat(query, formatId),
    [query, formatId],
  );
  const activeFormatRules = useMemo(
    () => getFormatRules(effectiveFormat, query),
    [effectiveFormat, query],
  );

  const persistBlockedCreators = (next: string[]) => {
    setBlockedCreators(next);
    try {
      window.localStorage.setItem(BLOCKED_CREATORS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleBlockCreator = (creator: string) => {
    const handle = normalizeCreatorHandle(creator);
    if (!handle) return;
    if (!blockedCreators.includes(handle)) {
      persistBlockedCreators([...blockedCreators, handle]);
    }
    const remaining = results.filter((r) => normalizeCreatorHandle(r.creator) !== handle);
    onResultsUpdate(remaining);
    setInspectVideoId(null);
    onNotify('Creator blocked', `Hidden all clips from @${handle} now and in future searches.`);
  };

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectVideoId, setInspectVideoId] = useState<string | null>(null);
  const [playingCardId, setPlayingCardId] = useState<string | null>(null);
  const [showImportDrawer, setShowImportDrawer] = useState<boolean>(false);
  const [rawJsonInput, setRawJsonInput] = useState<string>('');
  const [importingJson, setImportingJson] = useState<boolean>(false);

  const usedKeySet = useMemo(
    () => buildChannelUsedKeySet(activeChannel, queue),
    [activeChannel, queue],
  );

  // Always re-run series pairing client-side so cached batches display updated Part 1/2 badges & zero false warnings
  const { videos: annotatedResults, seriesDetectedCount } = useMemo(
    () => annotateSeriesMetadata(results),
    [results],
  );

  const { visibleVideos, hiddenUsedCount } = useMemo(() => {
    const filtered = filterAndSortVideos(
      annotatedResults,
      {
        minDurationSec,
        maxDurationSec,
        minReactions: minReactionsServer,
        orientation: orientationFilter,
        hdOnly,
        monetizableOnly,
        searchText: tableFilterText,
      },
      sortMode,
    );
    const seriesFiltered = filterBySeriesMode(filtered, seriesMode);
    const { fresh, hiddenUsed } = filterUnusedVideos(seriesFiltered, usedKeySet);
    return {
      visibleVideos: showUsedVideos ? seriesFiltered : fresh,
      hiddenUsedCount: hiddenUsed.length,
    };
  }, [annotatedResults, minDurationSec, maxDurationSec, minReactionsServer, orientationFilter, seriesMode, hdOnly, monetizableOnly, tableFilterText, sortMode, usedKeySet, showUsedVideos]);

  const inspectedVideo = useMemo(
    () => annotatedResults.find((r) => r.id === inspectVideoId) ?? null,
    [annotatedResults, inspectVideoId],
  );

  const recentSeedTitles = useMemo(() => {
    const fromUsed = (activeChannel.usedVideos ?? []).slice(0, 8).map((u) => u.title);
    const fromExamples = activeChannel.examples.slice(0, 6).map((e) => e.title);
    const fromSelected = results.filter((r) => selectedIds.has(r.id)).map((r) => r.title);
    return Array.from(new Set([...fromSelected, ...fromUsed, ...fromExamples])).filter(Boolean).slice(0, 12);
  }, [activeChannel.usedVideos, activeChannel.examples, results, selectedIds]);

  const runSearch = async (
    overrideQuery?: string,
    opts?: {
      customQueries?: string[];
      skipCache?: boolean;
      forceTrendMode?: boolean;
      appendWave?: boolean;
      seedTitlesOverride?: string[];
    },
  ) => {
    const q = (overrideQuery ?? query).trim();
    if (!q) {
      setErrorMsg('Enter a topic, click Auto-find fresh, or paste any TikTok video URL.');
      return;
    }
    if (isTikTokUrlInput(q)) {
      if (overrideQuery !== undefined) onQueryChange(q);
      setResolvingTikTok(true);
      setErrorMsg(null);
      setTrendWarning(null);
      try {
        const resp = await fetch('/api/tiktok/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: q }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok || !data.video) {
          throw new Error(data.error || 'Could not resolve this TikTok video link.');
        }
        setTiktokResolved(data.video as TikTokResolvedVideo);
        onNotify(
          'TikTok HD ready',
          data.video.isHd
            ? 'Resolved watermark-free original HD MP4.'
            : 'Resolved watermark-free MP4 stream.',
        );
      } catch (err) {
        setTiktokResolved(null);
        setErrorMsg(err instanceof Error ? err.message : 'Unable to resolve TikTok link.');
      } finally {
        setResolvingTikTok(false);
      }
      return;
    }
    const isAppend = opts?.appendWave === true;
    const nextWave = isAppend ? waveNumber + 1 : 1;
    const nextTried = isAppend ? triedQueries : [];
    const seeds = opts?.seedTitlesOverride ?? recentSeedTitles;

    if (overrideQuery !== undefined) onQueryChange(q);
    const useTrend = opts?.forceTrendMode ?? trendMode;
    setErrorMsg(null);
    setTrendWarning(null);
    setTiktokResolved(null);
    if (!isAppend && trendBlueprint && trendBlueprint.query.trim().toLowerCase() !== q.toLowerCase()) {
      setTrendBlueprint(null);
    }
    if (isAppend) setLoadingMore(true);
    else {
      setSearching(true);
      setSelectedIds(new Set());
      setPlayingCardId(null);
      setShowFilteredOut(false);
    }
    try {
      const resp = await fetch('/api/pinterest/trend-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          formatId,
          channelNiche: activeChannel.nicheQuery,
          wantPrompt: wantPrompt.trim(),
          avoidPrompt: avoidPrompt.trim(),
          language: activeChannel.language,
          contentMode: activeChannel.contentMode,
          examples: activeChannel.examples,
          learnedInsights: activeChannel.learnedInsights,
          blockedCreators,
          excludeKeys: Array.from(usedKeySet).slice(0, 600),
          triedQueries: nextTried,
          seedTitles: seeds,
          wave: nextWave,
          autoExpand: true,
          limit: resultLimit,
          minDuration: minDurationSec,
          maxDuration: maxDurationSec === null ? 'unlimited' : maxDurationSec,
          minReactions: minReactionsServer,
          deepExpand,
          excludePromoted: true,
          trendMode: useTrend,
          strictMatch,
          skipCache: opts?.skipCache === true || isAppend,
          provider: aiProvider,
          customQueries: opts?.customQueries,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Video search failed.');
      }
      const nextBatch: PinSearchResult[] = Array.isArray(data.results) ? data.results : [];
      const mergedResults = isAppend
        ? (() => {
            const seen = new Set(results.map((r) => r.videoUrl || r.id));
            const out = [...results];
            for (const item of nextBatch) {
              const k = item.videoUrl || item.id;
              if (!seen.has(k)) {
                seen.add(k);
                out.push(item);
              }
            }
            return out;
          })()
        : nextBatch;

      const nextWaveUsed = Number(data.stats?.waveUsed ?? nextWave);
      const nextQueriesTried: string[] = Array.isArray(data.stats?.queriesTried)
        ? data.stats.queriesTried
        : nextTried;
      setWaveNumber(nextWaveUsed);
      setTriedQueries(nextQueriesTried);

      if (data.blueprint) setTrendBlueprint(data.blueprint);
      else if (!useTrend) setTrendBlueprint(null);
      setDroppedOffTopicItems(Array.isArray(data.droppedOffTopicItems) ? data.droppedOffTopicItems : []);
      setTrendWarning(typeof data.aiWarning === 'string' && data.aiWarning.trim() ? data.aiWarning : null);
      if (useTrend && !isAppend) setSortMode('best_match');
      onResultsUpdate(mergedResults, data.stats ?? null, q);
      if (!isAppend) onStrategyUpdate(null);

      const addedCount = isAppend ? mergedResults.length - results.length : nextBatch.length;
      if (addedCount === 0) {
        setErrorMsg(
          isAppend
            ? 'No brand-new related reels found on this wave — try clicking Load More once more or searching a nearby topic.'
            : `Scanned ${data.stats?.totalScanned ?? 0} videos and skipped clips under ${minDurationSec}s or already uploaded. Try a broader topic or click Fresh for ${activeChannel.name}.`,
        );
      } else {
        const expanded = data.stats?.expandedRelatedCount ?? 0;
        const alreadyUsed = data.stats?.droppedAlreadyUsed ?? 0;
        onNotify(
          isAppend ? `Added ${addedCount} more fresh reels` : `Found ${addedCount} fresh reels`,
          `${expanded > 0 ? `Auto-expanded into related Wave ${nextWaveUsed} angles` : `Wave ${nextWaveUsed}`}${alreadyUsed > 0 ? ` · skipped ${alreadyUsed} already used` : ''}.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to discover videos right now.');
    } finally {
      setSearching(false);
      setLoadingMore(false);
    }
  };

  const handleFindMoreLikeVideo = (video: PinSearchResult) => {
    const cleanTitle = (video.seoTitle || video.title || '')
      .replace(/[#@]\S+/g, ' ')
      .replace(/\b(?:part|pt\.?|episode|ep\.?)\s*\d+\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const shortQuery = cleanTitle.split(/\s+/).slice(0, 4).join(' ') || query;
    runSearch(shortQuery, {
      seedTitlesOverride: [video.title, ...recentSeedTitles].slice(0, 10),
      forceTrendMode: true,
    });
  };

  const handleAutoFindForChannel = () => {
    const seedQ = buildChannelSeedQuery(activeChannel);
    const shouldAdvance =
      results.length > 0 &&
      query.trim().toLowerCase() === seedQ.trim().toLowerCase();
    runSearch(seedQ, {
      appendWave: shouldAdvance,
      seedTitlesOverride: recentSeedTitles,
      forceTrendMode: true,
    });
  };

  const handleResearchTrendsOnly = async (skipCache = true) => {
    const q = query.trim();
    if (!q) {
      setErrorMsg('Enter a topic first so AI can research live Instagram & Shorts trends.');
      return;
    }
    setResearchingTrends(true);
    setErrorMsg(null);
    setTrendWarning(null);
    try {
      const resp = await fetch('/api/ai/trend-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          formatId,
          wantPrompt: wantPrompt.trim(),
          avoidPrompt: avoidPrompt.trim(),
          language: activeChannel.language,
          contentMode: activeChannel.contentMode,
          examples: activeChannel.examples,
          provider: aiProvider,
          skipCache,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.blueprint) {
        throw new Error(data.error || 'Live trend research failed.');
      }
      setTrendBlueprint(data.blueprint);
      setTrendWarning(data.blueprint.aiWarning ?? null);
      onNotify('Live trend radar updated', `Discovered ${data.blueprint.trendFormats?.length ?? 0} active IG Reels / Shorts formats.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to research trends right now.');
    } finally {
      setResearchingTrends(false);
    }
  };

  const handleDeepAnalyze = async () => {
    const target = visibleVideos.slice(0, 12);
    if (target.length === 0) return;
    setAnalyzing(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/ai/deep-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: query.trim() || 'Viral Video',
          provider: aiProvider,
          videos: target,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.report) {
        throw new Error(data.error || 'Deep AI analysis failed.');
      }
      const report: DeepStrategyReport = data.report;
      onStrategyUpdate(report);
      const map = new Map(report.topPicks.map((p) => [p.id, p]));
      const merged = results.map((r) => {
        const hit = map.get(r.id);
        return hit
          ? {
              ...r,
              aiAnalysis: {
                hookScore: hit.hookScore,
                retentionTier: hit.retentionTier,
                monetizationFit: hit.monetizationFit,
                openingHook: hit.openingHook,
                recommendedTitle: hit.recommendedTitle,
                whyItWorks: hit.whyItWorks,
                avoidPitfall: hit.avoidPitfall,
              },
              seoTitle: r.seoTitle || hit.recommendedTitle,
              seoHook: r.seoHook || hit.openingHook,
            }
          : r;
      });
      onResultsUpdate(merged);
      onNotify('AI strategy complete', `Audited ${report.topPicks.length} videos with opening hooks and monetization fit.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Deep AI analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleBatchSeo = async () => {
    const target =
      selectedIds.size > 0
        ? visibleVideos.filter((v) => selectedIds.has(v.id))
        : visibleVideos.slice(0, 15);
    if (target.length === 0) return;
    setGeneratingSeo(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/ai/batch-metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: query.trim() || 'Trending Video',
          provider: aiProvider,
          videos: target,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Batch SEO generation failed.');
      }
      const map = new Map<string, Record<string, string>>();
      for (const row of data.items || []) {
        if (row?.id) map.set(row.id, row);
      }
      const updated = results.map((r) => {
        const hit = map.get(r.id);
        if (!hit) return r;
        return {
          ...r,
          seoTitle: hit.seoTitle || r.seoTitle,
          seoDescription: hit.seoDescription || r.seoDescription,
          seoHook: hit.seoHook || r.seoHook,
          seoTags: hit.seoTags || r.seoTags,
          seoCategory: hit.seoCategory || r.seoCategory,
          seoGenerated: true,
        };
      });
      onResultsUpdate(updated);
      onNotify('AI SEO generated', `Created fresh titles, hooks, descriptions, and hashtags for ${map.size} videos.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not generate AI SEO.');
    } finally {
      setGeneratingSeo(false);
    }
  };

  const handleDownloadMp4 = async (video: PinSearchResult) => {
    if (!video.videoUrl) {
      onNotify('No direct video URL', 'Open the source pin to inspect available media.');
      return;
    }
    setDownloadingId(video.id);
    try {
      const isHls = /\.m3u8(\?|$)/i.test(video.videoUrl);
      const filename = sanitizeDownloadFilename(video.seoTitle || video.title, 'mp4');
      let blob: Blob;
      if (isHls) {
        const resp = await fetch('/api/pinterest/convert-hls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: video.videoUrl,
            title: video.seoTitle || video.title,
            metadata: {
              title: video.seoTitle || video.title,
              description: video.seoDescription || video.description || '',
              tags: video.seoTags || '',
            },
          }),
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({ error: 'MP4 conversion failed.' }));
          throw new Error(errData.error || 'MP4 conversion failed.');
        }
        blob = await resp.blob();
      } else {
        const resp = await fetch(
          `/api/pinterest/download?url=${encodeURIComponent(video.videoUrl)}&filename=${encodeURIComponent(filename)}`,
        );
        if (!resp.ok) throw new Error('Direct MP4 download failed.');
        blob = await resp.blob();
      }
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      onRecordUsedVideos?.([video], 'downloaded');
      onResultsUpdate(results.map((r) => (r.id === video.id ? { ...r, downloaded: true } : r)));
      onNotify('Download complete', `Saved ${filename} with scrubbed container metadata.`);
    } catch (err) {
      onNotify('Download failed', err instanceof Error ? err.message : 'Try the local ffmpeg command in the detail view.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleImportJson = async () => {
    if (!rawJsonInput.trim()) return;
    setImportingJson(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/pinterest/import-json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: rawJsonInput, limit: 40, minDuration: minDurationSec }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Could not import JSON.');
      }
      onResultsUpdate(data.results, null, query.trim() || 'Imported JSON');
      setShowImportDrawer(false);
      setRawJsonInput('');
      onNotify('Imported videos', `Loaded ${data.results.length} videos matching your ${minDurationSec}s+ filter.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImportingJson(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSave = (id: string) => {
    onResultsUpdate(results.map((r) => (r.id === id ? { ...r, saved: !r.saved } : r)));
  };

  const queueVideos = (list: PinSearchResult[]) => {
    if (list.length === 0) return;
    const items: QueueItem[] = list.map((v) => ({
      id: `q_${v.id}_${Date.now()}`,
      channelId: activeChannel.id,
      title: v.seoTitle || v.title,
      sourceUrl: v.pinUrl,
      streamUrl: v.videoUrl,
      thumbnailUrl: v.thumbnailUrl,
      tags: v.seoTags || '',
      description: v.seoDescription || v.description || '',
      category: v.seoCategory || 'Entertainment',
      durationSec: v.durationSec,
      viralScore: v.viralScore,
      reactions: v.reactions,
      platforms: activeChannel.automation.targetPlatforms,
      scheduledFor: new Date(Date.now() + 86_400_000).toISOString().slice(0, 16),
      status: 'ready',
      createdAt: new Date().toISOString(),
    }));
    onAddQueueItems(items);
    setSelectedIds(new Set());
  };

  const handleQueueSeries = (parts: PinSearchResult[]) => {
    if (parts.length === 0) return;
    const baseMs = Date.now() + 86_400_000;
    const stamp = Date.now();
    const items: QueueItem[] = parts.map((v, idx) => {
      const baseTitle = v.seoTitle || v.title;
      const partLabel = v.seriesPartNumber !== undefined ? `Part ${v.seriesPartNumber}` : `Ep ${idx + 1}`;
      const titled = /\b(?:part|pt\.?|episode|ep\.?)\s*\d+/i.test(baseTitle)
        ? baseTitle
        : `${baseTitle} (${partLabel})`;
      return {
        id: `qs_${v.id}_${stamp}_${idx}`,
        channelId: activeChannel.id,
        title: titled,
        sourceUrl: v.pinUrl,
        streamUrl: v.videoUrl,
        thumbnailUrl: v.thumbnailUrl,
        tags: v.seoTags || '',
        description: v.seoDescription || v.description || '',
        category: v.seoCategory || 'Entertainment',
        durationSec: v.durationSec,
        viralScore: v.viralScore,
        reactions: v.reactions,
        platforms: activeChannel.automation.targetPlatforms,
        scheduledFor: new Date(baseMs + idx * 86_400_000).toISOString().slice(0, 16),
        status: 'ready',
        createdAt: new Date().toISOString(),
      };
    });
    onAddQueueItems(items);
    onNotify('Full series queued', `Scheduled ${items.length} episodes in order, one per day.`);
  };

  const handleExportCsv = () => {
    const target = selectedIds.size > 0 ? visibleVideos.filter((v) => selectedIds.has(v.id)) : visibleVideos;
    if (target.length === 0) return;
    const blob = new Blob([buildEngagementCsv(target)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflow-30s-videos-${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('Exported CSV', `Downloaded ${target.length} ranked videos with engagement data.`);
  };

  const dailyPickCount = Math.min(Math.max(activeChannel.automation.postsPerDay || 3, 2), 4);

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Discover Fresh Reels
          </h1>
          <p className="text-xs text-slate-600">
            Pick reels → click <span className="font-semibold text-slate-900">Done</span> to watermark{' '}
            <span className="font-mono text-slate-800">{activeChannel.watermark.enabled ? activeChannel.watermark.text : 'clean MP4'}</span>, write {activeChannel.language} SEO &amp; schedule for{' '}
            <button
              type="button"
              onClick={onEditChannel}
              className="font-medium text-indigo-700 hover:underline cursor-pointer"
            >
              {activeChannel.name} ({activeChannel.automation.postingTimes.join(', ')})
            </button>
          </p>
        </div>
      </div>

      {/* Zero-Prompt Simple Search Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch();
          }}
          className="flex flex-col gap-2.5 sm:flex-row"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <label htmlFor="video-search-input" className="sr-only">
              Search niche or video topic
            </label>
            <input
              id="video-search-input"
              type="text"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search topic (e.g., hulk sad story ai) or paste a TikTok link for HD no-watermark"
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/15"
            />
          </div>
          <button
            type="submit"
            disabled={searching || loadingMore || resolvingTikTok}
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            {searching || resolvingTikTok ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {resolvingTikTok ? 'Fetching TikTok...' : searching ? 'Finding fresh...' : isTikTokUrlInput(query) ? 'Grab HD No-WM' : 'Find Reels'}
          </button>
        </form>

        {/* Single Calm Action Row — No Prompting Needed */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button
              type="button"
              onClick={handleAutoFindForChannel}
              disabled={searching || loadingMore}
              className="inline-flex items-center gap-1.5 font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${searching || loadingMore ? 'animate-spin' : ''}`} />
              Auto-find fresh for {activeChannel.name}
            </button>
            <span className="text-slate-300">·</span>
            <span className="text-slate-500">
              {minDurationSec}s+{maxDurationSec ? `–${formatDuration(maxDurationSec)}` : ''} · Auto-skips uploaded
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((prev) => !prev)}
            aria-expanded={showFilters}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters
            {showFilters ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Collapsed Optional Advanced Filters & Prompts */}
        {showFilters && (
          <div className="space-y-3 border-t border-slate-100 pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
              <div className="flex items-center gap-1.5">
                <label htmlFor="format-lock-select" className="font-medium text-slate-600">Format</label>
                <select
                  id="format-lock-select"
                  value={formatId}
                  onChange={(e) => setFormatId(e.target.value as ContentFormatId)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-indigo-600 focus:outline-none cursor-pointer"
                >
                  {FORMAT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-600">Min</span>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label="Minimum duration">
                  {MIN_DURATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setMinDurationSec(opt.value)}
                      className={`rounded-md px-2 py-1 font-mono text-xs transition-colors cursor-pointer whitespace-nowrap ${
                        minDurationSec === opt.value
                          ? 'bg-white font-semibold text-indigo-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <label htmlFor="max-duration-select" className="font-medium text-slate-600">Max</label>
                <select
                  id="max-duration-select"
                  value={maxDurationSec === null ? 'unlimited' : String(maxDurationSec)}
                  onChange={(e) => setMaxDurationSec(e.target.value === 'unlimited' ? null : Number(e.target.value))}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-indigo-600 focus:outline-none"
                >
                  {MAX_DURATION_OPTIONS.map((opt) => (
                    <option key={opt.label} value={opt.value === null ? 'unlimited' : String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <label htmlFor="result-limit-select" className="font-medium text-slate-600">Pull</label>
                <select
                  id="result-limit-select"
                  value={resultLimit}
                  onChange={(e) => setResultLimit(Number(e.target.value))}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-indigo-600 focus:outline-none"
                >
                  {[12, 20, 30, 40].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <label htmlFor="min-reactions-select" className="font-medium text-slate-600">Min Rx</label>
                <select
                  id="min-reactions-select"
                  value={minReactionsServer}
                  onChange={(e) => setMinReactionsServer(Number(e.target.value))}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-indigo-600 focus:outline-none"
                >
                  <option value={0}>Any</option>
                  <option value={100}>100+</option>
                  <option value={500}>500+</option>
                  <option value={1000}>1K+</option>
                  <option value={5000}>5K+</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">Optional style hint (auto-skipped for unrelated searches)</span>
                <input
                  type="text"
                  value={wantPrompt}
                  onChange={(e) => setWantPrompt(e.target.value)}
                  placeholder='e.g., "emotional story POV, 3D cartoon"'
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">Optional block list</span>
                <input
                  type="text"
                  value={avoidPrompt}
                  onChange={(e) => setAvoidPrompt(e.target.value)}
                  placeholder='e.g., "gameplay, facecam, real recipe"'
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={trendMode}
                    onChange={(e) => setTrendMode(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>AI Trend Match</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={strictMatch}
                    onChange={(e) => setStrictMatch(e.target.checked)}
                    disabled={!trendMode}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 disabled:opacity-50"
                  />
                  <span>Block off-topic</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={deepExpand}
                    onChange={(e) => setDeepExpand(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>Deep scan</span>
                </label>
                {effectiveFormat !== 'any' && (
                  <span className="text-[11px] text-slate-500">Rule: {activeFormatRules.label}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowImportDrawer((prev) => !prev)}
                className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-700 cursor-pointer"
              >
                <Code2 className="h-3.5 w-3.5" />
                Import JSON
              </button>
            </div>

            {blockedCreators.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-600">
                <span className="font-medium text-slate-700">Blocked creators:</span>
                {blockedCreators.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => persistBlockedCreators(blockedCreators.filter((x) => x !== c))}
                    className="inline-flex items-center gap-0.5 font-mono text-red-700 hover:underline cursor-pointer"
                  >
                    @{c} ×
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => persistBlockedCreators([])}
                  className="ml-1 text-slate-500 hover:text-slate-800 underline cursor-pointer"
                >
                  Clear all
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Optional Raw JSON Import Drawer */}
      {showImportDrawer && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Import Raw Pinterest JSON or Stream URLs</h2>
            <button
              type="button"
              onClick={() => setShowImportDrawer(false)}
              className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Close
            </button>
          </div>
          <textarea
            value={rawJsonInput}
            onChange={(e) => setRawJsonInput(e.target.value)}
            rows={4}
            placeholder='Paste BaseSearchResource JSON response or https://v1.pinimg.com/videos/... URLs'
            className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-800 focus:border-indigo-600 focus:bg-white focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleImportJson}
              disabled={importingJson || !rawJsonInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {importingJson && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Parse &amp; Rank
            </button>
          </div>
        </section>
      )}

      {/* Error Message */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      )}

      {/* Non-blocking AI Notice */}
      {trendWarning && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          {trendWarning}
        </div>
      )}

      {/* Active AI Learning Notice (subtle 1-line feedback loop indicator) */}
      {activeChannel.learnedInsights && activeChannel.learnedInsights.sampleCount > 0 && !tiktokResolved && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200/70 bg-teal-50/60 px-4 py-2 text-xs text-teal-900">
          <span>
            <span className="font-semibold">AI Learning Active</span> · Tuned from {activeChannel.learnedInsights.sampleCount} posted reel{activeChannel.learnedInsights.sampleCount === 1 ? '' : 's'} (sweet spot: {activeChannel.learnedInsights.bestDurationBucket}, best time: {activeChannel.learnedInsights.bestPostingTime})
          </span>
          {activeChannel.learnedInsights.winningHashtags.length > 0 && (
            <span className="font-mono text-[11px] text-teal-800 truncate max-w-xs">
              {activeChannel.learnedInsights.winningHashtags.slice(0, 4).join(' ')}
            </span>
          )}
        </div>
      )}

      {/* Inline TikTok No-Watermark HD Grabber Card (appears automatically when a TikTok link is pasted) */}
      {tiktokResolved && (
        <TikTokGrabberCard
          video={tiktokResolved}
          watermarkLabel={activeChannel.watermark.enabled ? activeChannel.watermark.text : undefined}
          onClose={() => setTiktokResolved(null)}
          onDownloaded={(v) => onNotify('HD download started', `Saved watermark-free TikTok video by @${v.authorHandle}.`)}
          onWatermarkAndQueue={(v) => {
            const asPin: PinSearchResult = {
              id: `tt_${v.id}`,
              title: v.title,
              description: v.description,
              visualTags: v.hashtags,
              creator: v.authorHandle,
              thumbnailUrl: v.coverUrl,
              pinUrl: v.sourceUrl,
              videoUrl: v.hdPlayUrl || v.playUrl,
              durationSec: v.durationSec,
              reactions: v.likes,
              comments: v.comments,
              repins: v.shares,
              isHd: v.isHd,
              viralScore: Math.min(98, 65 + Math.round(Math.log10(Math.max(v.views, 10)) * 5)),
              source: 'tiktok',
            };
            setBatchModalVideos([asPin]);
          }}
          onOpenStudio={(v) => {
            const asPin: PinSearchResult = {
              id: `tt_${v.id}`,
              title: v.title,
              description: v.description,
              visualTags: v.hashtags,
              creator: v.authorHandle,
              thumbnailUrl: v.coverUrl,
              pinUrl: v.sourceUrl,
              videoUrl: v.hdPlayUrl || v.playUrl,
              durationSec: v.durationSec,
              reactions: v.likes,
              comments: v.comments,
              repins: v.shares,
              isHd: v.isHd,
              source: 'tiktok',
            };
            onOpenStudio(asPin);
          }}
        />
      )}

      {/* Compact Collapsible Trend Radar (Collapsed by Default so Video Cards Sit Above the Fold) */}
      {trendBlueprint && (
        <section
          aria-label="Live Instagram Reels and Shorts trend radar"
          data-testid="trend-radar-panel"
          className="rounded-xl border border-indigo-200/70 bg-white overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
            <button
              type="button"
              onClick={() => setShowTrendRadar((prev) => !prev)}
              aria-expanded={showTrendRadar}
              className="inline-flex min-w-0 items-center gap-2 font-medium text-slate-800 hover:text-indigo-700 cursor-pointer"
            >
              <TrendingUp className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
              <span className="truncate">
                Trend Radar · {trendBlueprint.trendFormats.length} viral angles for &ldquo;{trendBlueprint.query || query}&rdquo;
              </span>
              {showTrendRadar ? <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
            </button>
            <button
              type="button"
              onClick={() => handleResearchTrendsOnly(true)}
              disabled={researchingTrends || searching}
              className="inline-flex shrink-0 items-center gap-1 text-slate-600 hover:text-indigo-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`h-3 w-3 ${researchingTrends ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
          {showTrendRadar && (
            <div className="border-t border-slate-100 p-4 space-y-3">
              <p className="text-xs leading-relaxed text-slate-600">{trendBlueprint.trendSummary}</p>
              {trendBlueprint.trendFormats.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                  {trendBlueprint.trendFormats.map((fmt) => (
                    <div
                      key={fmt.name}
                      className="flex flex-col justify-between gap-1.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3"
                    >
                      <div>
                        <h3 className="text-xs font-semibold text-slate-900">{fmt.name}</h3>
                        <p className="mt-0.5 text-[11px] text-slate-600 line-clamp-2">{fmt.hookPattern}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          runSearch(fmt.searchQuery, {
                            customQueries: [fmt.searchQuery],
                            forceTrendMode: true,
                          })
                        }
                        className="inline-flex w-fit items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900 cursor-pointer"
                      >
                        <Search className="h-3 w-3" />
                        Pull &ldquo;{fmt.searchQuery}&rdquo;
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* AI Strategy Report Banner */}
      {strategyReport && (
        <section className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-5 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                AI Niche Strategy &amp; Monetization Verdict
              </h2>
              <p className="mt-1 text-sm text-slate-700">{strategyReport.summary}</p>
            </div>
            <div className="shrink-0 text-right font-mono text-xs text-indigo-800 tabular-nums">
              Best window: {strategyReport.bestDurationWindow}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 border-t border-indigo-200/70 pt-3 text-xs text-slate-700 md:grid-cols-3">
            <div>
              <div className="font-semibold text-slate-900">Content Pillars</div>
              <p className="mt-1">{strategyReport.contentPillars.join(' · ')}</p>
            </div>
            <div>
              <div className="font-semibold text-slate-900">Posting Cadence</div>
              <p className="mt-1">{strategyReport.postingCadence}</p>
            </div>
            <div>
              <div className="font-semibold text-slate-900">Monetization Playbook</div>
              <p className="mt-1">{strategyReport.monetizationPlaybook}</p>
            </div>
          </div>
        </section>
      )}

      {/* Results Toolbar */}
      {results.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            {/* Instant client-side sort & filter controls */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label htmlFor="sort-mode-select" className="sr-only">
                Sort videos by
              </label>
              <select
                id="sort-mode-select"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as VideoSortMode)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-600 focus:outline-none"
              >
                <option value="best_match">Sort: Best Trend Match</option>
                <option value="viral_score">Sort: Viral Score</option>
                <option value="outlier_ratio">Sort: Outlier Ratio</option>
                <option value="reactions">Sort: Most Reactions</option>
                <option value="duration">Sort: Longest First</option>
                <option value="velocity">Sort: Velocity / Day</option>
                <option value="newest">Sort: Newest</option>
              </select>

              <select
                aria-label="Filter by orientation"
                value={orientationFilter}
                onChange={(e) =>
                  setOrientationFilter(e.target.value as 'all' | 'vertical' | 'square' | 'landscape')
                }
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
              >
                <option value="all">All Orientations</option>
                <option value="vertical">Vertical (9:16 / 2:3)</option>
                <option value="square">Square (1:1)</option>
                <option value="landscape">Landscape (16:9)</option>
              </select>

              <select
                aria-label="Filter by series mode"
                value={seriesMode}
                onChange={(e) => setSeriesMode(e.target.value as SeriesFilterMode)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
              >
                <option value="all">All Videos</option>
                <option value="part1_or_standalone">Part 1 &amp; Solo</option>
                <option value="series_only">Series Only</option>
              </select>

              <button
                type="button"
                onClick={() => setMonetizableOnly((p) => !p)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                  monetizableOnly
                    ? 'border-teal-600 bg-teal-50 text-teal-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                60s+ Only
              </button>

              <button
                type="button"
                onClick={() => setHdOnly((p) => !p)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                  hdOnly
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                HD Only
              </button>

              <input
                type="text"
                value={tableFilterText}
                onChange={(e) => setTableFilterText(e.target.value)}
                placeholder="Filter results..."
                aria-label="Filter current results"
                className="w-36 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            {/* Primary AI & Batch Actions */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDeepAnalyze}
                disabled={analyzing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {analyzing ? 'Auditing...' : 'AI Deep Analyze'}
              </button>
              <button
                type="button"
                onClick={handleBatchSeo}
                disabled={generatingSeo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                {generatingSeo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                {selectedIds.size > 0 ? `AI SEO (${selectedIds.size})` : 'AI Batch SEO'}
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
              <button
                type="button"
                onClick={onOpenAnalytics}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer whitespace-nowrap px-1"
              >
                View Analytics →
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <span className="tabular-nums">
              Showing {visibleVideos.length} of {annotatedResults.length} qualified videos (all ≥ {minDurationSec}s
              {maxDurationSec ? `, ≤ ${formatDuration(maxDurationSec)}` : ', unlimited max'})
              {seriesDetectedCount > 0 && (
                <span className="ml-2 text-amber-800 whitespace-nowrap">
                  · {seriesDetectedCount} multi-part series
                </span>
              )}
              {hiddenUsedCount > 0 && (
                <span className="ml-2 whitespace-nowrap text-slate-600">
                  · {hiddenUsedCount} uploaded {showUsedVideos ? 'shown' : 'hidden'} ·{' '}
                  <button
                    type="button"
                    onClick={() => setShowUsedVideos((prev) => !prev)}
                    className="font-medium text-indigo-700 hover:underline cursor-pointer"
                  >
                    {showUsedVideos ? 'Hide used' : 'Show'}
                  </button>
                </span>
              )}
              {scrapeStats && (
                <span className="ml-2 whitespace-nowrap text-slate-400">
                  · Scanned {scrapeStats.totalScanned} · Wave {waveNumber}
                </span>
              )}
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:shrink-0">
              <button
                type="button"
                onClick={() => runSearch(query || buildChannelSeedQuery(activeChannel), { appendWave: true })}
                disabled={loadingMore || searching}
                className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`h-3 w-3 ${loadingMore ? 'animate-spin' : ''}`} />
                {loadingMore ? 'Loading more...' : 'More fresh'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const topN = visibleVideos.filter((v) => Boolean(v.videoUrl)).slice(0, dailyPickCount);
                  setSelectedIds(new Set(topN.map((v) => v.id)));
                }}
                className="font-medium text-slate-800 hover:text-indigo-700 cursor-pointer whitespace-nowrap"
              >
                Auto-Pick Top {dailyPickCount}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selectedIds.size === visibleVideos.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(visibleVideos.map((v) => v.id)));
                  }
                }}
                className="font-medium text-slate-600 hover:text-indigo-700 cursor-pointer whitespace-nowrap shrink-0"
              >
                {selectedIds.size === visibleVideos.length && visibleVideos.length > 0
                  ? 'Clear'
                  : 'Select all'}
              </button>
            </div>
          </div>

          {/* Video Results Grid */}
          {visibleVideos.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
              {hiddenUsedCount > 0 && !showUsedVideos ? (
                <>
                  <p className="text-sm font-medium text-slate-900">
                    All {hiddenUsedCount} video{hiddenUsedCount === 1 ? '' : 's'} in this batch were already uploaded or queued
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Run a new search to pull fresh reels, or{' '}
                    <button
                      type="button"
                      onClick={() => setShowUsedVideos(true)}
                      className="font-medium text-indigo-700 hover:underline cursor-pointer"
                    >
                      show used videos
                    </button>
                    .
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-slate-900">No videos match the current client filters</p>
                  <p className="mt-1 text-xs text-slate-500">Try disabling HD Only, 60s+ Only, or clearing the text filter.</p>
                </>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {visibleVideos.map((video) => {
                const isSelected = selectedIds.has(video.id);
                const orient = classifyOrientation(video.width, video.height);
                const isDownloading = downloadingId === video.id;
                return (
                  <article
                    key={video.id}
                    data-testid="video-result-card"
                    data-duration-sec={video.durationSec ?? 0}
                    className={`group flex flex-col overflow-hidden rounded-xl border bg-white transition-colors ${
                      isSelected ? 'border-indigo-600 ring-1 ring-indigo-600' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {/* Thumbnail / Inline Player */}
                    <div className="relative aspect-[4/5] w-full overflow-hidden bg-slate-900">
                      {playingCardId === video.id && video.videoUrl ? (
                        <>
                          <VideoPlayer
                            videoUrl={video.videoUrl}
                            posterUrl={video.thumbnailUrl}
                            sourceUrl={video.pinUrl}
                            title={video.seoTitle || video.title}
                            autoPlay
                            loop
                          />
                          <button
                            type="button"
                            onClick={() => setPlayingCardId(null)}
                            aria-label={`Close player for ${video.seoTitle || video.title}`}
                            className="absolute right-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setPlayingCardId(null);
                              setInspectVideoId(video.id);
                            }}
                            aria-label={`Inspect video: ${video.seoTitle || video.title}`}
                            className="block h-full w-full cursor-pointer text-left"
                          >
                            {video.thumbnailUrl ? (
                              <img
                                src={video.thumbnailUrl}
                                alt={video.title}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 text-slate-400">
                                <Film className="h-7 w-7 mb-1.5" />
                                <span className="text-[11px]">No preview</span>
                              </div>
                            )}
                            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-3 pb-2.5 pt-8 text-white">
                              <div className="flex items-center justify-between font-mono text-xs tabular-nums">
                                <span className="font-semibold">{formatDuration(video.durationSec)}</span>
                                <span>Score {video.viralScore ?? 0}</span>
                              </div>
                            </div>
                          </button>

                          {/* Inline Play button */}
                          {video.videoUrl && (
                            <button
                              type="button"
                              onClick={() => setPlayingCardId(video.id)}
                              aria-label={`Play ${video.seoTitle || video.title}`}
                              className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/40 backdrop-blur-[2px] transition-all hover:scale-105 hover:bg-indigo-600/90 hover:ring-white/80 cursor-pointer"
                            >
                              <Play className="h-5 w-5 translate-x-[1px] fill-current" />
                            </button>
                          )}

                          {/* Selection toggle top-left */}
                          <button
                            type="button"
                            onClick={() => toggleSelect(video.id)}
                            aria-label={isSelected ? `Deselect ${video.title}` : `Select ${video.title}`}
                            className={`absolute left-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-md border text-white transition-colors cursor-pointer ${
                              isSelected
                                ? 'border-indigo-600 bg-indigo-600'
                                : 'border-white/70 bg-black/40 hover:bg-black/65'
                            }`}
                          >
                            {isSelected && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                          </button>

                          {/* Bookmark top-right */}
                          <button
                            type="button"
                            onClick={() => toggleSave(video.id)}
                            aria-label={video.saved ? `Unsave ${video.title}` : `Save ${video.title}`}
                            className="absolute right-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-md bg-black/40 text-white hover:bg-black/65 cursor-pointer"
                          >
                            {video.saved ? (
                              <BookmarkCheck className="h-3.5 w-3.5 text-amber-300" />
                            ) : (
                              <Bookmark className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </>
                      )}
                    </div>

                    {/* Content */}
                    <div className="flex flex-1 flex-col gap-2 p-3.5">
                      <button
                        type="button"
                        onClick={() => {
                          setPlayingCardId(null);
                          setInspectVideoId(video.id);
                        }}
                        className="line-clamp-2 text-left text-sm font-semibold leading-snug text-slate-900 hover:text-indigo-700 cursor-pointer"
                      >
                        {video.seoTitle || video.title}
                      </button>

                      {/* Unboxed metadata (zero-pill discipline) */}
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {video.trendMatchScore !== undefined && (
                          <>
                            <span className={video.trendMatchScore >= 75 ? 'font-semibold text-teal-700' : 'text-slate-700'}>
                              {video.trendMatchScore}% match
                            </span>
                            <span className="mx-1.5 text-slate-300">·</span>
                          </>
                        )}
                        <span>{formatCompact(video.reactions)} rx</span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span className={(video.outlierRatio ?? 0) >= 3 ? 'font-semibold text-indigo-700' : ''}>
                          {video.outlierRatio ?? 0}x
                        </span>
                      </p>

                      {video.seriesPartNumber !== undefined && (
                        <p className="flex items-center justify-between gap-2 text-[11px]">
                          <span className={video.hasMissingPart1 ? 'font-medium text-amber-800' : 'font-medium text-indigo-700'}>
                            Part {video.seriesPartNumber}
                            {video.seriesTotalParts ? `/${video.seriesTotalParts}` : ''}
                            {video.hasMissingPart1 ? ' · missing Pt 1' : ' · Series'}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setPlayingCardId(null);
                              setInspectVideoId(video.id);
                            }}
                            className="font-medium text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Find parts
                          </button>
                        </p>
                      )}

                      {video.matchedTrend ? (
                        <p className="line-clamp-2 text-xs text-slate-600">
                          <span className="font-medium text-indigo-700">{video.matchedTrend}</span>
                          {video.trendReason ? ` — ${video.trendReason}` : ''}
                        </p>
                      ) : video.aiAnalysis ? (
                        <p className="line-clamp-2 text-xs text-slate-600">
                          <span className="font-medium text-indigo-700">Hook {video.aiAnalysis.hookScore}: </span>
                          {video.aiAnalysis.openingHook}
                        </p>
                      ) : video.seoHook ? (
                        <p className="line-clamp-2 text-xs text-slate-600">{video.seoHook}</p>
                      ) : (
                        <p className="text-xs text-slate-400">
                          {video.creator ? `@${video.creator}` : 'Source creator'}
                          {video.durationSec && video.durationSec >= 60 ? ' · 60s+ Rewards' : ' · Shorts ready'}
                        </p>
                      )}

                      {/* Footer Actions (spacious, zero crowding) */}
                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleDownloadMp4(video)}
                          disabled={isDownloading}
                          className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {isDownloading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          {video.downloaded ? 'Saved' : 'MP4'}
                        </button>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleFindMoreLikeVideo(video)}
                            disabled={searching || loadingMore}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-indigo-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            title="Find more fresh videos similar to this one"
                          >
                            <Sparkles className="h-3 w-3" />
                            Similar
                          </button>
                          <button
                            type="button"
                            onClick={() => queueVideos([video])}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Queue
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* Endless Related Discovery Footer Button */}
          {annotatedResults.length > 0 && (
            <div className="flex flex-col items-center justify-center gap-1.5 pt-2">
              <button
                type="button"
                onClick={() => runSearch(query || buildChannelSeedQuery(activeChannel), { appendWave: true })}
                disabled={loadingMore || searching}
                className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-white px-5 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-60 cursor-pointer shadow-sm"
              >
                {loadingMore ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {loadingMore
                  ? `Finding fresh related Wave ${waveNumber + 1} reels...`
                  : `Load More Related Fresh Reels (Wave ${waveNumber + 1})`}
              </button>
              <span className="text-[11px] text-slate-500">
                Automatically hunts related angles &amp; skips every reel already queued or posted on {activeChannel.name}
              </span>
            </div>
          )}

          {/* Transparency drawer showing off-topic/generic clips AI blocked */}
          {droppedOffTopicItems.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => setShowFilteredOut((p) => !p)}
                className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <span>
                  AI blocked {droppedOffTopicItems.length} off-topic or generic clip{droppedOffTopicItems.length === 1 ? '' : 's'}
                </span>
                {showFilteredOut ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
              </button>
              {showFilteredOut && (
                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {droppedOffTopicItems.map((item) => (
                    <div key={item.id} className="flex flex-col gap-1 px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-800">{item.title}</div>
                        <div className="text-slate-500">{item.trendReason || 'Low relevance to active trend.'}</div>
                      </div>
                      <span className="shrink-0 font-mono text-slate-500 tabular-nums">
                        {formatDuration(item.durationSec)} · {item.trendMatchScore ?? 0}% match
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Loading Skeleton State */}
      {searching && results.length === 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="aspect-[4/5] w-full animate-pulse bg-slate-200" />
              <div className="space-y-2 p-3.5">
                <div className="h-4 w-4/5 animate-pulse rounded bg-slate-200" />
                <div className="h-3 w-3/5 animate-pulse rounded bg-slate-100" />
                <div className="h-3 w-2/5 animate-pulse rounded bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Clean Empty State */}
      {!searching && results.length === 0 && !errorMsg && (
        <section className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
          <Search className="mx-auto h-7 w-7 text-slate-400" />
          <h2 className="mt-3 text-base font-semibold text-slate-900">
            Ready to discover 30s+ high-engagement videos
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-500">
            Unlike basic scrapers that dump 6-second clips, SyncFlow scans deep across multiple pages and query variants, drops promoted ads, and ranks every 30s-to-unlimited video by real engagement and outlier breakout ratio.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs">
            <button
              type="button"
              onClick={handleAutoFindForChannel}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              Auto-find fresh for {activeChannel.name}
            </button>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span>Or try:</span>
            {QUICK_TOPICS.map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => runSearch(topic)}
                className="text-slate-700 underline-offset-4 hover:text-indigo-700 hover:underline cursor-pointer whitespace-nowrap"
              >
                {topic}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Floating 2-Click Done Action Bar */}
      {selectedIds.size > 0 && !batchModalVideos && (
        <div
          data-testid="two-click-done-bar"
          className="fixed bottom-16 inset-x-3 z-40 mx-auto flex max-w-2xl flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-white shadow-2xl sm:flex-row sm:items-center sm:justify-between md:bottom-6 md:left-[calc(15rem+1.5rem)] md:right-6"
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold">
              {selectedIds.size} reel{selectedIds.size === 1 ? '' : 's'} selected for {activeChannel.name}
            </div>
            <div className="text-[11px] text-slate-300 truncate">
              {activeChannel.language} SEO · {activeChannel.watermark.enabled ? `Watermark ${activeChannel.watermark.text}` : 'No watermark'} · Schedule {activeChannel.automation.postingTimes.join(', ')}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg px-2.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => {
                const picked = visibleVideos.filter((v) => selectedIds.has(v.id));
                if (picked.length > 0) setBatchModalVideos(picked);
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-400 cursor-pointer whitespace-nowrap"
            >
              <CheckCircle2 className="h-4 w-4" />
              Done — Watermark, SEO &amp; Schedule
            </button>
          </div>
        </div>
      )}

      {/* 2-Click Batch Execution Modal */}
      {batchModalVideos && (
        <OneClickBatchModal
          videos={batchModalVideos}
          channel={activeChannel}
          aiProvider={aiProvider}
          onClose={() => {
            setBatchModalVideos(null);
            setSelectedIds(new Set());
          }}
          onQueueCreated={(items) => {
            onAddQueueItems(items);
          }}
          onOpenQueue={() => {
            setBatchModalVideos(null);
            setSelectedIds(new Set());
            onOpenQueue();
          }}
          onMarkDownloaded={handleMarkDownloaded}
        />
      )}

      {/* Video Detail & Score Breakdown Modal */}
      {inspectedVideo && (
        <VideoDetailModal
          video={inspectedVideo}
          topicHint={query}
          onClose={() => setInspectVideoId(null)}
          onToggleSave={toggleSave}
          onQueueVideo={(v) => queueVideos([v])}
          onQueueSeries={handleQueueSeries}
          onBlockCreator={handleBlockCreator}
          onAddExample={onAddChannelExample}
          onDownloadMp4={handleDownloadMp4}
          downloading={downloadingId === inspectedVideo.id}
          onOpenStudio={(v) => {
            setInspectVideoId(null);
            onOpenStudio(v);
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
