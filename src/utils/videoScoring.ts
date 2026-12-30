import type {
  AspectOrientation,
  DurationBucket,
  PinSearchResult,
  ScoreBreakdown,
  VideoSortMode,
} from '../types/studio';

export const DEFAULT_MIN_DURATION_SEC = 30;
export const DEFAULT_MAX_DURATION_SEC: number | null = null; // Unlimited by default

export function formatDuration(secondsOrMs?: number, isMs = false): string {
  if (secondsOrMs === undefined || secondsOrMs === null || !Number.isFinite(secondsOrMs) || secondsOrMs <= 0) {
    return '—';
  }
  const totalSec = Math.max(1, Math.round(isMs ? secondsOrMs / 1000 : secondsOrMs));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatCompact(value?: number): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return Math.round(value).toLocaleString('en-US');
}

export function classifyOrientation(width?: number, height?: number): {
  aspectRatio?: number;
  orientation: AspectOrientation;
  label: string;
} {
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || height <= 0) {
    return { orientation: 'unknown', label: 'Unknown' };
  }
  const ratio = Number((width / height).toFixed(2));
  if (ratio <= 0.85) {
    const label = ratio <= 0.62 ? '9:16 Vertical' : '2:3 Portrait';
    return { aspectRatio: ratio, orientation: 'vertical', label };
  }
  if (ratio >= 1.18) {
    return { aspectRatio: ratio, orientation: 'landscape', label: '16:9 Landscape' };
  }
  return { aspectRatio: ratio, orientation: 'square', label: '1:1 Square' };
}

export function computeDaysSince(createdAtIso?: string, nowMs = Date.now()): number | undefined {
  if (!createdAtIso) return undefined;
  const parsed = Date.parse(createdAtIso);
  if (!Number.isFinite(parsed)) return undefined;
  const diffDays = (nowMs - parsed) / (1000 * 60 * 60 * 24);
  return Math.max(1, Math.round(diffDays));
}

export function computeOutlierRatio(reactions = 0, creatorFollowers?: number): number {
  const safeRx = Math.max(0, Number.isFinite(reactions) ? reactions : 0);
  const baseFollowers = Math.max(25, Number.isFinite(creatorFollowers ?? 0) ? (creatorFollowers ?? 0) : 0);
  return Number((safeRx / baseFollowers).toFixed(2));
}

export function computeViralScore(
  item: Pick<
    PinSearchResult,
    'durationSec' | 'durationMs' | 'reactions' | 'repins' | 'comments' | 'creatorFollowers' | 'width' | 'height' | 'ageDays'
  >,
): ScoreBreakdown {
  const durationSec =
    typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)
      ? item.durationSec
      : typeof item.durationMs === 'number' && Number.isFinite(item.durationMs)
        ? item.durationMs / 1000
        : 0;

  const reactions = Math.max(0, item.reactions ?? 0);
  const repins = Math.max(0, item.repins ?? 0);
  const comments = Math.max(0, item.comments ?? 0);
  const weightedInteractions = reactions + repins * 2 + comments * 3;

  // 1. Engagement score (0-35): log10 scaled so 100 rx ~ 18, 1K ~ 25, 10K ~ 32, 30K+ ~ 35
  const engagement =
    weightedInteractions <= 0
      ? 2
      : Math.min(35, Math.max(4, Math.round((Math.log10(weightedInteractions + 1) / 4.5) * 35)));

  // 2. Viral Outlier score (0-20): rewards videos outperforming creator size
  const outlierRatio = computeOutlierRatio(weightedInteractions, item.creatorFollowers);
  let outlier = 2;
  if (weightedInteractions >= 50) {
    if (outlierRatio >= 10) outlier = 20;
    else if (outlierRatio >= 5) outlier = 17;
    else if (outlierRatio >= 2) outlier = 14;
    else if (outlierRatio >= 0.8) outlier = 11;
    else if (outlierRatio >= 0.25) outlier = 8;
    else outlier = 5;
  } else if (weightedInteractions > 0) {
    outlier = 4;
  }

  // 3. Retention Duration score (0-20): strictly penalizes <30s, rewards 30s-unlimited sweet spots
  let retentionDuration = 0;
  if (durationSec < 30) {
    retentionDuration = 0;
  } else if (durationSec >= 60 && durationSec <= 120) {
    // Peak TikTok Creator Rewards (60s+) & high-retention Shorts zone
    retentionDuration = 20;
  } else if (durationSec >= 45 && durationSec < 60) {
    retentionDuration = 18;
  } else if (durationSec > 120 && durationSec <= 180) {
    // YouTube Shorts 3-minute extended window
    retentionDuration = 18;
  } else if (durationSec >= 30 && durationSec < 45) {
    retentionDuration = 15;
  } else {
    // 180s+ long-form evergreen / compilation material
    retentionDuration = 16;
  }

  // 4. Quality & Vertical Format score (0-15)
  const w = item.width ?? 0;
  const h = item.height ?? 0;
  const maxDim = Math.max(w, h);
  let resPoints = 3;
  if (maxDim >= 1920) resPoints = 10;
  else if (maxDim >= 1280) resPoints = 9;
  else if (maxDim >= 1024) resPoints = 8;
  else if (maxDim >= 720) resPoints = 6;
  else if (maxDim >= 480) resPoints = 4;

  const { orientation } = classifyOrientation(w, h);
  const orientPoints = orientation === 'vertical' ? 5 : orientation === 'square' ? 3 : orientation === 'landscape' ? 2 : 1;
  const qualityFormat = Math.min(15, resPoints + orientPoints);

  // 5. Momentum & Freshness score (0-10)
  const ageDays = item.ageDays;
  const velocity = ageDays && ageDays > 0 ? weightedInteractions / ageDays : 0;
  let momentum = 3;
  if (velocity >= 20) momentum = 10;
  else if (velocity >= 10) momentum = 9;
  else if (velocity >= 5) momentum = 7;
  else if (velocity >= 1.5) momentum = 6;
  else if (ageDays !== undefined && ageDays <= 90) momentum = 5;
  else if (ageDays !== undefined && ageDays <= 365) momentum = 4;

  const total = Math.min(100, engagement + outlier + retentionDuration + qualityFormat + momentum);
  return { total, engagement, outlier, retentionDuration, qualityFormat, momentum };
}

export function enrichVideoResult(raw: PinSearchResult, nowMs = Date.now()): PinSearchResult {
  const durationSec =
    typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec)
      ? Math.round(raw.durationSec)
      : typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)
        ? Math.round(raw.durationMs / 1000)
        : undefined;

  const ageDays = raw.ageDays ?? computeDaysSince(raw.createdAt, nowMs);
  const { aspectRatio, orientation } = classifyOrientation(raw.width, raw.height);
  const reactions = Math.max(0, raw.reactions ?? 0);
  const isHd = Math.max(raw.width ?? 0, raw.height ?? 0) >= 720;
  const outlierRatio = computeOutlierRatio(reactions, raw.creatorFollowers);
  const reactionsPerDay =
    ageDays && ageDays > 0 ? Number((reactions / ageDays).toFixed(1)) : undefined;

  const scoreBreakdown = computeViralScore({
    durationSec,
    reactions,
    repins: raw.repins,
    comments: raw.comments,
    creatorFollowers: raw.creatorFollowers,
    width: raw.width,
    height: raw.height,
    ageDays,
  });

  return {
    ...raw,
    durationSec,
    durationMs: raw.durationMs ?? (durationSec !== undefined ? durationSec * 1000 : undefined),
    ageDays,
    aspectRatio,
    orientation,
    isHd,
    reactions,
    outlierRatio,
    reactionsPerDay,
    viralScore: scoreBreakdown.total,
    scoreBreakdown,
  };
}

export interface VideoFilterCriteria {
  minDurationSec: number; // Enforce >= 30 by default
  maxDurationSec: number | null; // null = unlimited
  minReactions?: number;
  orientation?: 'all' | 'vertical' | 'square' | 'landscape';
  hdOnly?: boolean;
  monetizableOnly?: boolean; // >= 60s
  searchText?: string;
}

export function filterAndSortVideos(
  videos: PinSearchResult[],
  criteria: VideoFilterCriteria,
  sortMode: VideoSortMode = 'viral_score',
): PinSearchResult[] {
  const minDur = Math.max(0, criteria.minDurationSec);
  const maxDur = criteria.maxDurationSec && criteria.maxDurationSec > 0 ? criteria.maxDurationSec : null;
  const minRx = Math.max(0, criteria.minReactions ?? 0);
  const textNeedle = (criteria.searchText ?? '').trim().toLowerCase();

  const filtered = videos.filter((v) => {
    const dur = v.durationSec ?? (v.durationMs ? Math.round(v.durationMs / 1000) : 0);
    if (minDur > 0 && dur < minDur) return false;
    if (maxDur !== null && dur > maxDur) return false;
    if (criteria.monetizableOnly && dur < 60) return false;
    if (minRx > 0 && (v.reactions ?? 0) < minRx) return false;
    if (criteria.hdOnly && !v.isHd) return false;
    if (criteria.orientation && criteria.orientation !== 'all' && v.orientation !== criteria.orientation) {
      return false;
    }
    if (textNeedle) {
      const hay = `${v.title} ${v.seoTitle ?? ''} ${v.description ?? ''} ${v.creator ?? ''} ${v.matchedTrend ?? ''} ${(v.visualTags ?? []).join(' ')}`.toLowerCase();
      if (!hay.includes(textNeedle)) return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    switch (sortMode) {
      case 'best_match':
        return (b.combinedScore ?? b.viralScore ?? 0) - (a.combinedScore ?? a.viralScore ?? 0);
      case 'outlier_ratio':
        return (b.outlierRatio ?? 0) - (a.outlierRatio ?? 0);
      case 'reactions':
        return (b.reactions ?? 0) - (a.reactions ?? 0);
      case 'duration':
        return (b.durationSec ?? 0) - (a.durationSec ?? 0);
      case 'velocity':
        return (b.reactionsPerDay ?? 0) - (a.reactionsPerDay ?? 0);
      case 'newest': {
        const at = a.createdAt ? Date.parse(a.createdAt) : 0;
        const bt = b.createdAt ? Date.parse(b.createdAt) : 0;
        return bt - at;
      }
      case 'viral_score':
      default:
        return (b.viralScore ?? 0) - (a.viralScore ?? 0);
    }
  });

  return sorted;
}

export function buildDurationBuckets(videos: Array<{ durationSec?: number; reactions?: number }>): DurationBucket[] {
  const defs: Array<{ label: string; minSec: number; maxSec: number | null }> = [
    { label: '<30s (Blocked)', minSec: 0, maxSec: 29 },
    { label: '30–59s', minSec: 30, maxSec: 59 },
    { label: '60–119s', minSec: 60, maxSec: 119 },
    { label: '2–5m', minSec: 120, maxSec: 299 },
    { label: '5m+', minSec: 300, maxSec: null },
  ];

  return defs.map((def) => {
    const matched = videos.filter((v) => {
      const d = v.durationSec ?? 0;
      if (d < def.minSec) return false;
      if (def.maxSec !== null && d > def.maxSec) return false;
      return true;
    });
    const sumRx = matched.reduce((acc, v) => acc + (v.reactions ?? 0), 0);
    return {
      ...def,
      count: matched.length,
      avgReactions: matched.length > 0 ? Math.round(sumRx / matched.length) : 0,
    };
  });
}

export interface RevenueProjection {
  estimatedMonthlyViews: number;
  lowRevenueUsd: number;
  expectedRevenueUsd: number;
  highRevenueUsd: number;
  qualifyingForTikTokRewards: boolean;
  rpmUsed: number;
}

export const NICHE_RPM_PRESETS: Record<string, { label: string; shortsRpm: number; longRpm: number; tikTokRpm: number }> = {
  gaming: { label: 'Gaming & Roblox', shortsRpm: 0.08, longRpm: 3.5, tikTokRpm: 0.55 },
  ai_tech: { label: 'AI & Tech', shortsRpm: 0.14, longRpm: 8.5, tikTokRpm: 0.85 },
  finance: { label: 'Finance & Business', shortsRpm: 0.22, longRpm: 14.0, tikTokRpm: 1.15 },
  lifestyle: { label: 'Lifestyle & Setup', shortsRpm: 0.11, longRpm: 5.5, tikTokRpm: 0.65 },
  entertainment: { label: 'Entertainment & Viral', shortsRpm: 0.07, longRpm: 2.8, tikTokRpm: 0.45 },
  education: { label: 'Education & Tutorials', shortsRpm: 0.16, longRpm: 9.0, tikTokRpm: 0.9 },
};

export function estimateCreatorRevenue(params: {
  nicheKey: string;
  postsPerWeek: number;
  avgViewsPerVideo: number;
  avgDurationSec: number;
  includeTikTokRewards: boolean;
}): RevenueProjection {
  const preset = NICHE_RPM_PRESETS[params.nicheKey] ?? NICHE_RPM_PRESETS['entertainment'];
  const safePosts = Math.max(0, Math.min(params.postsPerWeek, 70));
  const safeViews = Math.max(0, params.avgViewsPerVideo);
  const monthlyVideos = safePosts * 4.33;
  const estimatedMonthlyViews = Math.round(monthlyVideos * safeViews);
  const qualifyingForTikTokRewards = params.avgDurationSec >= 60;

  let blendedRpm = preset.shortsRpm;
  if (params.avgDurationSec >= 180) {
    // 3m+ can feed long-form mid-tier monetization
    blendedRpm = preset.longRpm * 0.45;
  } else if (qualifyingForTikTokRewards && params.includeTikTokRewards) {
    blendedRpm = (preset.shortsRpm + preset.tikTokRpm) / 2;
  }

  const expectedRevenueUsd = Number(((estimatedMonthlyViews / 1000) * blendedRpm).toFixed(2));
  return {
    estimatedMonthlyViews,
    lowRevenueUsd: Number((expectedRevenueUsd * 0.55).toFixed(2)),
    expectedRevenueUsd,
    highRevenueUsd: Number((expectedRevenueUsd * 1.75).toFixed(2)),
    qualifyingForTikTokRewards,
    rpmUsed: Number(blendedRpm.toFixed(2)),
  };
}

export function buildEngagementCsv(videos: PinSearchResult[]): string {
  const escape = (val: unknown) => {
    const str = String(val ?? '').replace(/\r?\n/g, ' ');
    if (/[",]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };
  const header = [
    'Title',
    'Creator',
    'Duration (s)',
    'Reactions',
    'Creator Followers',
    'Outlier Ratio',
    'Viral Score',
    'Trend Match',
    'Matched Trend',
    'Resolution',
    'Orientation',
    'Created At',
    'SEO Title',
    'Hashtags',
    'Pin URL',
    'Video URL',
  ];
  const rows = videos.map((v) => [
    v.title,
    v.creator ?? '',
    v.durationSec ?? '',
    v.reactions ?? 0,
    v.creatorFollowers ?? '',
    v.outlierRatio ?? '',
    v.viralScore ?? '',
    v.trendMatchScore ?? '',
    v.matchedTrend ?? '',
    v.width && v.height ? `${v.width}x${v.height}` : '',
    v.orientation ?? '',
    v.createdAt ?? '',
    v.seoTitle ?? '',
    v.seoTags ?? '',
    v.pinUrl,
    v.videoUrl ?? '',
  ]);
  return [header.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
}
