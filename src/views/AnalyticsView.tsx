import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, Loader2, Sparkles } from 'lucide-react';
import type { AIRecommendation } from '../types';
import type {
  AIProviderChoice,
  ChannelProfile,
  PinSearchResult,
  QueueItem,
  ScrapeHistoryEntry,
  ScrapeStats,
} from '../types/studio';
import {
  buildDurationBuckets,
  buildEngagementCsv,
  estimateCreatorRevenue,
  formatCompact,
  formatDuration,
  NICHE_RPM_PRESETS,
} from '../utils/videoScoring';

interface AnalyticsViewProps {
  query: string;
  results: PinSearchResult[];
  scrapeStats: ScrapeStats | null;
  scrapeHistory: ScrapeHistoryEntry[];
  aiProvider: AIProviderChoice;
  activeChannel?: ChannelProfile;
  queue?: QueueItem[];
  onGoDiscover: () => void;
  onGoPublish?: () => void;
  onNotify: (title: string, message: string) => void;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  query,
  results,
  scrapeStats,
  scrapeHistory,
  aiProvider,
  activeChannel,
  queue = [],
  onGoDiscover,
  onGoPublish,
  onNotify,
}) => {
  const [nicheKey, setNicheKey] = useState<string>('gaming');
  const [postsPerWeek, setPostsPerWeek] = useState<number>(7);
  const [avgViewsPerVideo, setAvgViewsPerVideo] = useState<number>(25_000);
  const [includeTikTokRewards, setIncludeTikTokRewards] = useState<boolean>(true);
  const [customAvgDurationSec, setCustomAvgDurationSec] = useState<number>(
    scrapeStats?.avgDurationSec && scrapeStats.avgDurationSec >= 30 ? scrapeStats.avgDurationSec : 72,
  );
  const [recommendations, setRecommendations] = useState<AIRecommendation[]>([]);
  const [loadingAi, setLoadingAi] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    if (scrapeStats?.avgDurationSec && scrapeStats.avgDurationSec >= 30) {
      setCustomAvgDurationSec(Math.min(240, Math.max(30, scrapeStats.avgDurationSec)));
    }
  }, [scrapeStats?.avgDurationSec]);

  const avgDuration = customAvgDurationSec;
  const durationBuckets = useMemo(
    () =>
      scrapeStats?.durationDistribution && scrapeStats.durationDistribution.length > 0
        ? scrapeStats.durationDistribution
        : buildDurationBuckets(results),
    [scrapeStats, results],
  );

  const topVideoChart = useMemo(
    () =>
      [...results]
        .sort((a, b) => (b.reactions ?? 0) - (a.reactions ?? 0))
        .slice(0, 8)
        .map((v, i) => ({
          name: `#${i + 1} ${v.title.slice(0, 18)}${v.title.length > 18 ? '…' : ''}`,
          reactions: v.reactions ?? 0,
          viralScore: v.viralScore ?? 0,
          durationSec: v.durationSec ?? 0,
        })),
    [results],
  );

  const orientationBreakdown = useMemo(() => {
    const counts = { vertical: 0, square: 0, landscape: 0, unknown: 0 };
    for (const v of results) {
      counts[v.orientation ?? 'unknown']++;
    }
    return counts;
  }, [results]);

  const projection = useMemo(
    () =>
      estimateCreatorRevenue({
        nicheKey,
        postsPerWeek,
        avgViewsPerVideo,
        avgDurationSec: avgDuration,
        includeTikTokRewards,
      }),
    [nicheKey, postsPerWeek, avgViewsPerVideo, avgDuration, includeTikTokRewards],
  );

  const handleExportCsv = () => {
    if (results.length === 0) return;
    const blob = new Blob([buildEngagementCsv(results)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflow-analytics-${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('Exported CSV', `Downloaded ${results.length} rows of video analytics.`);
  };

  const handleExportJson = () => {
    const payload = {
      query,
      scrapeStats,
      revenueProjection: projection,
      results,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflow-analytics-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('Exported JSON', 'Downloaded full analytics dataset and projections.');
  };

  const handleGenerateRecommendations = async () => {
    if (results.length === 0) {
      setAiError('Scrape a niche on the Discover tab first so AI can analyze real video data.');
      return;
    }
    setLoadingAi(true);
    setAiError(null);
    try {
      const resp = await fetch('/api/ai/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          summary: {
            query,
            funnel: scrapeStats,
            orientationBreakdown,
            topVideos: results.slice(0, 8).map((v) => ({
              title: v.title,
              durationSec: v.durationSec,
              reactions: v.reactions,
              creatorFollowers: v.creatorFollowers,
              outlierRatio: v.outlierRatio,
              viralScore: v.viralScore,
            })),
          },
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !Array.isArray(data.recommendations)) {
        throw new Error(data.error || 'Could not generate AI recommendations.');
      }
      setRecommendations(data.recommendations);
      onNotify('Insights generated', 'AI analyzed your scraped dataset and duration distribution.');
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to reach AI strategist.');
    } finally {
      setLoadingAi(false);
    }
  };

  const avgViralScore =
    results.length > 0
      ? Math.round(results.reduce((acc, v) => acc + (v.viralScore ?? 0), 0) / results.length)
      : 0;
  const avgOutlier =
    results.length > 0
      ? (results.reduce((acc, v) => acc + (v.outlierRatio ?? 0), 0) / results.length).toFixed(1)
      : '0.0';
  const rewardsCount = results.filter((v) => (v.durationSec ?? 0) >= 60).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Analytics &amp; Revenue Desk
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Real duration funnel, engagement distribution, breakout outlier tracking, and RPM revenue modeling.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={results.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={results.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={handleGenerateRecommendations}
            disabled={loadingAi}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {loadingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            AI Insights
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-4">
        <div>
          <div className="text-xs text-slate-500">Qualified 30s+ Videos</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {results.length}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {scrapeStats ? `${scrapeStats.droppedShort} short clips blocked` : 'Run a scrape to populate'}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Avg Viral Score</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-indigo-700 tabular-nums">
            {avgViralScore}/100
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {avgOutlier}x avg outlier ratio
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Avg Video Length</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {formatDuration(scrapeStats?.avgDurationSec ?? (results.length ? Math.round(results.reduce((a, b) => a + (b.durationSec ?? 0), 0) / results.length) : 0))}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {rewardsCount} eligible for 60s+ Rewards
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Projected Monthly Rev</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-teal-700 tabular-nums">
            ${projection.expectedRevenueUsd.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
            Est. ${projection.rpmUsed} blended RPM
          </div>
        </div>
      </section>

      {/* Channel Performance Learning Loop */}
      {activeChannel && (() => {
        const learned = activeChannel.learnedInsights;
        const trackedCount = queue.filter(
          (q) => (!q.channelId || q.channelId === activeChannel.id) && (q.metrics?.views ?? 0) > 0,
        ).length;
        return (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Channel Winner Learning — {activeChannel.name}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Feeds your real posted views &amp; engagement directly into Discover ranking and 6-platform AI SEO.
                </p>
              </div>
              {onGoPublish && (
                <button
                  type="button"
                  onClick={onGoPublish}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer whitespace-nowrap self-start sm:self-auto"
                >
                  {learned ? 'Update Post Views' : 'Log Post Views'}
                </button>
              )}
            </div>
            {learned && learned.sampleCount > 0 ? (
              <div className="mt-4 space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">Tracked Posts</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                      {learned.sampleCount || trackedCount}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">Avg Real Views</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-indigo-700 tabular-nums">
                      {formatCompact(learned.avgViews)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">Avg Engagement</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-teal-700 tabular-nums">
                      {learned.avgEngagementRate}%
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">Winning Window</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                      {learned.bestDurationBucket} · {learned.bestPostingTime}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col gap-1.5 text-xs text-slate-600 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
                  {learned.topPostTitle && (
                    <span>
                      <span className="font-semibold text-slate-800">Top post:</span>{' '}
                      “{learned.topPostTitle}” ({formatCompact(learned.topPostViews)} views)
                    </span>
                  )}
                  {learned.winningKeywords.length > 0 && (
                    <span>
                      <span className="font-semibold text-slate-800">Winning words:</span>{' '}
                      {learned.winningKeywords.join(', ')}
                    </span>
                  )}
                  {learned.winningHashtags.length > 0 && (
                    <span className="text-indigo-700">
                      <span className="font-semibold text-slate-800">Proven tags:</span>{' '}
                      {learned.winningHashtags.slice(0, 6).join(' ')}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-3 text-xs text-slate-500">
                No posted performance metrics logged yet. Open <span className="font-medium text-slate-700">Publish Queue</span> and click <span className="font-medium text-slate-700">Log Views</span> on a posted reel to activate AI winner learning.
              </p>
            )}
          </section>
        );
      })()}

      {results.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-slate-900">No scraped dataset yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
            Run a search on the Discover tab to see real duration filtering funnels, engagement charts, and outlier benchmarks.
          </p>
          <button
            type="button"
            onClick={onGoDiscover}
            className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 cursor-pointer"
          >
            Go to Discover
          </button>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Chart 1: Duration Funnel (Blocked <30s vs Qualified Tiers) */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Duration Distribution (Blocked vs Qualified)</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Shows how many short clips under 30s were filtered out versus 30s–unlimited winners kept.
              </p>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={durationBuckets} margin={{ top: 8, right: 12, left: -12, bottom: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#475569' }}
                    interval={0}
                    tickFormatter={(val: string) => val.replace(' (Blocked)', '')}
                  />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                    formatter={(value, name) => [
                      name === 'count' ? `${value} videos` : formatCompact(Number(value)),
                      name === 'count' ? 'Count' : 'Avg Reactions',
                    ]}
                  />
                  <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                    {durationBuckets.map((entry, idx) => (
                      <Cell key={entry.label} fill={idx === 0 ? '#dc2626' : idx === 2 ? '#0f766e' : '#4f46e5'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Chart 2: Top Videos by Real Reactions */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Top High-Engagement Videos (Reactions)</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Real Pinterest reaction counts for the highest-performing qualified videos in this search.
              </p>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topVideoChart} margin={{ top: 8, right: 12, left: -8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#475569' }} interval={0} angle={-20} textAnchor="end" height={50} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} tickFormatter={(v) => formatCompact(Number(v))} />
                  <Tooltip
                    contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                    formatter={(value) => [formatCompact(Number(value)), 'Reactions']}
                  />
                  <Bar dataKey="reactions" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        </div>
      )}

      {/* Interactive Revenue & RPM Estimator */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Creator Revenue &amp; RPM Projection Model</h2>
            <p className="text-xs text-slate-500">
              Estimate monthly earnings potential based on posting consistency, niche RPM benchmarks, and 60s+ Creator Rewards eligibility.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {projection.qualifyingForTikTokRewards ? '60s+ TikTok Rewards Unlocked' : 'Under 60s — Shorts RPM Only'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:col-span-7">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">Content Niche</span>
              <select
                value={nicheKey}
                onChange={(e) => setNicheKey(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                {Object.entries(NICHE_RPM_PRESETS).map(([key, preset]) => (
                  <option key={key} value={key}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">Posts Per Week ({postsPerWeek})</span>
              <input
                type="range"
                min={1}
                max={28}
                value={postsPerWeek}
                onChange={(e) => setPostsPerWeek(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">Avg Views per Video ({formatCompact(avgViewsPerVideo)})</span>
              <input
                type="range"
                min={1000}
                max={250000}
                step={1000}
                value={avgViewsPerVideo}
                onChange={(e) => setAvgViewsPerVideo(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">
                Avg Video Duration ({formatDuration(avgDuration)})
              </span>
              <input
                type="range"
                min={30}
                max={240}
                step={5}
                value={customAvgDurationSec}
                onChange={(e) => setCustomAvgDurationSec(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 sm:col-span-2">
              <input
                type="checkbox"
                checked={includeTikTokRewards}
                onChange={(e) => setIncludeTikTokRewards(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
              />
              Include TikTok Creator Rewards (requires 60s+ videos)
            </label>
          </div>

          <div className="flex flex-col justify-center gap-3 rounded-lg bg-slate-50 p-4 md:col-span-5">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-2">
              <span className="text-xs text-slate-600">Est. Monthly Views</span>
              <span className="font-mono text-base font-semibold text-slate-900 tabular-nums">
                {formatCompact(projection.estimatedMonthlyViews)}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-600">Conservative</span>
              <span className="font-mono text-sm text-slate-700 tabular-nums">
                ${projection.lowRevenueUsd.toLocaleString('en-US')}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold text-slate-900">Expected Monthly</span>
              <span className="font-mono text-2xl font-bold text-teal-700 tabular-nums">
                ${projection.expectedRevenueUsd.toLocaleString('en-US')}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-600">High Breakout</span>
              <span className="font-mono text-sm text-slate-700 tabular-nums">
                ${projection.highRevenueUsd.toLocaleString('en-US')}
              </span>
            </div>
            <p className="pt-1 text-[11px] text-slate-400">
              Modeled estimates based on public RPM ranges, not guaranteed income.
            </p>
          </div>
        </div>
      </section>

      {/* AI Growth Recommendations */}
      {aiError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {aiError}
        </div>
      )}
      {recommendations.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">AI Quantitative Recommendations</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {recommendations.map((rec, i) => (
              <div key={i} className="space-y-1 border-t border-slate-100 pt-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{rec.title}</h3>
                  <span className="text-xs text-indigo-700 whitespace-nowrap">{rec.platform}</span>
                </div>
                <p className="text-xs text-slate-600">{rec.action}</p>
                <p className="text-xs font-medium text-teal-700">{rec.impact}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Scrape History Log */}
      {scrapeHistory.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Recent Research Runs</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Topic</th>
                  <th className="px-4 py-2.5 font-medium text-right">Floor</th>
                  <th className="px-4 py-2.5 font-medium text-right">Blocked &lt;Floor</th>
                  <th className="px-4 py-2.5 font-medium text-right">Qualified</th>
                  <th className="px-4 py-2.5 font-medium text-right">Avg Length</th>
                  <th className="px-4 py-2.5 font-medium text-right">Avg Score</th>
                  <th className="px-5 py-2.5 font-medium text-right">Top Reactions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {scrapeHistory.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-medium text-slate-900">{h.query}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{h.minDurationSec}s+</td>
                    <td className="px-4 py-2.5 text-right font-mono text-red-600 tabular-nums">{h.droppedShort}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-teal-700 tabular-nums">{h.qualifiedCount}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatDuration(h.avgDurationSec)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{h.avgViralScore}/100</td>
                    <td className="px-5 py-2.5 text-right font-mono font-medium tabular-nums">
                      {formatCompact(h.topReactions)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
