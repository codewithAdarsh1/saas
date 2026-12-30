import type { SocialPlatform } from '../types';
import type { ChannelLearnedInsights, QueueItem } from '../types/studio';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'about', 'what', 'when',
  'where', 'will', 'into', 'over', 'after', 'just', 'like', 'more', 'most', 'very',
  'how', 'why', 'you', 'are', 'was', 'were', 'have', 'has', 'had', 'not', 'but',
  'part', 'episode', 'reel', 'reels', 'short', 'shorts', 'video', 'videos', 'viral',
  'trending', 'fyp', 'foryou', 'explore', 'watch', 'wait', 'end', 'story',
]);

function bucketForDuration(sec?: number): string {
  if (!sec || sec <= 0) return '45s–75s';
  if (sec < 45) return '30s–44s';
  if (sec <= 75) return '45s–75s';
  if (sec <= 120) return '76s–120s';
  return '120s+';
}

function extractPostingTime(scheduledFor?: string): string {
  if (!scheduledFor) return '';
  const m = scheduledFor.match(/T(\d{2}:\d{2})/);
  return m ? m[1] : '';
}

function extractHashtags(raw: string): string[] {
  const matches = raw.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) ?? [];
  return matches.map((h) => h.toLowerCase());
}

function extractKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[#@]\S+/g, ' ')
    .replace(/[^a-z0-9\s\u0900-\u097F]/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export function computeEngagementRate(item: Pick<QueueItem, 'metrics'>): number {
  const m = item.metrics;
  if (!m || m.views <= 0) return 0;
  const interactions = m.likes + m.comments + m.shares + (m.saves ?? 0);
  return Math.round((interactions / m.views) * 1000) / 10;
}

/**
 * Pure feedback-loop analyzer: reads real user-logged post metrics for a channel
 * and identifies winning duration windows, posting times, hook words, and hashtags
 * so future AI searches and per-platform captions automatically optimize for reach.
 */
export function computeChannelLearnedInsights(
  queue: QueueItem[],
  channelId: string,
): ChannelLearnedInsights | undefined {
  const tracked = queue.filter(
    (q) =>
      (!q.channelId || q.channelId === channelId) &&
      q.metrics &&
      q.metrics.views > 0,
  );
  if (tracked.length === 0) return undefined;

  const sortedByViews = [...tracked].sort(
    (a, b) => (b.metrics?.views ?? 0) - (a.metrics?.views ?? 0),
  );
  const top = sortedByViews[0];
  const avgViews = Math.round(
    tracked.reduce((sum, q) => sum + (q.metrics?.views ?? 0), 0) / tracked.length,
  );
  const avgEngagementRate =
    Math.round(
      (tracked.reduce((sum, q) => sum + computeEngagementRate(q), 0) / tracked.length) * 10,
    ) / 10;

  // Weight duration buckets, posting times, keywords, hashtags, and platforms by views
  const durationScores = new Map<string, { views: number; count: number }>();
  const timeScores = new Map<string, { views: number; count: number }>();
  const platformScores = new Map<SocialPlatform, { views: number; count: number }>();
  const keywordScores = new Map<string, number>();
  const hashtagScores = new Map<string, number>();

  for (const item of tracked) {
    const views = item.metrics?.views ?? 0;
    const engBoost = 1 + computeEngagementRate(item) / 10;
    const weight = views * engBoost;

    const bucket = bucketForDuration(item.durationSec);
    const dEntry = durationScores.get(bucket) ?? { views: 0, count: 0 };
    durationScores.set(bucket, { views: dEntry.views + views, count: dEntry.count + 1 });

    const time = extractPostingTime(item.scheduledFor);
    if (time) {
      const tEntry = timeScores.get(time) ?? { views: 0, count: 0 };
      timeScores.set(time, { views: tEntry.views + views, count: tEntry.count + 1 });
    }

    for (const p of item.platforms) {
      const pEntry = platformScores.get(p) ?? { views: 0, count: 0 };
      platformScores.set(p, { views: pEntry.views + views, count: pEntry.count + 1 });
    }

    // Focus winning keywords & hashtags on above-median or top half performers
    const isTopHalf = views >= avgViews * 0.85 || tracked.length <= 2;
    if (isTopHalf) {
      for (const kw of new Set(extractKeywords(`${item.title} ${item.seoHook ?? ''}`))) {
        keywordScores.set(kw, (keywordScores.get(kw) ?? 0) + weight);
      }
      for (const tag of new Set(extractHashtags(item.tags || ''))) {
        hashtagScores.set(tag, (hashtagScores.get(tag) ?? 0) + weight);
      }
    }
  }

  const bestDurationBucket =
    [...durationScores.entries()].sort((a, b) => b[1].views / b[1].count - a[1].views / a[1].count)[0]?.[0] ??
    '45s–75s';

  const bestPostingTime =
    [...timeScores.entries()].sort((a, b) => b[1].views / b[1].count - a[1].views / a[1].count)[0]?.[0] ??
    '18:00';

  const bestPlatform =
    [...platformScores.entries()].sort((a, b) => b[1].views / b[1].count - a[1].views / a[1].count)[0]?.[0] ??
    null;

  const winningKeywords = [...keywordScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  const winningHashtags = [...hashtagScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([h]) => h);

  return {
    sampleCount: tracked.length,
    avgViews,
    avgEngagementRate,
    bestDurationBucket,
    bestPostingTime,
    winningKeywords,
    winningHashtags,
    bestPlatform,
    topPostTitle: top.title.slice(0, 80),
    topPostViews: top.metrics?.views ?? 0,
    updatedAt: new Date().toISOString(),
  };
}

export function formatLearnedInsightsPrompt(insights?: ChannelLearnedInsights): string {
  if (!insights || insights.sampleCount === 0) return '';
  const parts = [
    `LIVE CHANNEL WINNER DATA (learned from ${insights.sampleCount} real tracked posts — prioritize these patterns!):`,
    `- Avg views: ${insights.avgViews.toLocaleString()} | Avg engagement: ${insights.avgEngagementRate}%`,
    `- Best performing duration: ${insights.bestDurationBucket}`,
    `- Best posting slot: ${insights.bestPostingTime}`,
    insights.winningKeywords.length > 0 ? `- Winning hook/title words: ${insights.winningKeywords.join(', ')}` : '',
    insights.winningHashtags.length > 0 ? `- Proven high-reach hashtags: ${insights.winningHashtags.join(' ')}` : '',
    insights.topPostTitle ? `- Top post so far (${insights.topPostViews.toLocaleString()} views): "${insights.topPostTitle}"` : '',
  ];
  return parts.filter(Boolean).join('\n');
}
