import type { PinSearchResult, ScrapeStats } from '../src/types/studio';
import {
  buildDurationBuckets,
  DEFAULT_MIN_DURATION_SEC,
  enrichVideoResult,
} from '../src/utils/videoScoring';

export type PinResult = PinSearchResult;

export interface SearchFilterOptions {
  minDurationSec?: number; // Default: 30s (hard floor unless user sets higher or 0)
  maxDurationSec?: number | null; // Default: null (unlimited)
  minReactions?: number;
  limit?: number;
  maxPagesPerQuery?: number;
  deepExpand?: boolean;
  excludePromoted?: boolean;
  hdPreferred?: boolean;
  customQueries?: string[];
  minPoolSize?: number;
}

export interface SearchPinterestOutcome {
  results: PinSearchResult[];
  stats: ScrapeStats;
}

export interface PinterestProvider {
  search(query: string, limit: number, options?: SearchFilterOptions): Promise<SearchPinterestOutcome>;
}

const PRIVATE_HOST_PATTERN =
  /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|::1)$/i;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1F\x7F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function isSafeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function isSafePinimgUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'pinimg.com' && !host.endsWith('.pinimg.com')) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function isSafeProviderEndpoint(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clampSearchLimit(raw: unknown, fallback = 20): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.round(num), 1), 60);
}

export function clampDurationBound(raw: unknown, fallback: number | null = DEFAULT_MIN_DURATION_SEC): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === 'unlimited') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return fallback;
  if (num === 0 && fallback === null) return null;
  return Math.min(Math.round(num), 86_400); // Up to 24h
}

function sumNumericMap(obj: unknown): number {
  if (!obj || typeof obj !== 'object') return 0;
  let total = 0;
  for (const val of Object.values(obj as Record<string, unknown>)) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) total += num;
  }
  return Math.round(total);
}

function extractEngagement(pin: Record<string, unknown>): {
  reactions: number;
  repins: number;
  comments: number;
  creatorFollowers?: number;
} {
  const reactions = sumNumericMap(pin['reaction_counts']);
  const agg =
    pin['aggregated_pin_data'] && typeof pin['aggregated_pin_data'] === 'object'
      ? (pin['aggregated_pin_data'] as Record<string, unknown>)
      : {};
  const aggStats =
    agg['aggregated_stats'] && typeof agg['aggregated_stats'] === 'object'
      ? (agg['aggregated_stats'] as Record<string, unknown>)
      : {};
  const directRepins = Number(pin['repin_count'] ?? aggStats['saves'] ?? aggStats['repins'] ?? 0);
  const directComments = Number(pin['comment_count'] ?? agg['comment_count'] ?? 0);
  const pinner =
    pin['pinner'] && typeof pin['pinner'] === 'object'
      ? (pin['pinner'] as Record<string, unknown>)
      : {};
  const rawFollowers = pinner['follower_count'];
  const creatorFollowers =
    typeof rawFollowers === 'number' && Number.isFinite(rawFollowers) && rawFollowers >= 0
      ? Math.round(rawFollowers)
      : undefined;

  return {
    reactions,
    repins: Number.isFinite(directRepins) && directRepins > 0 ? Math.round(directRepins) : 0,
    comments: Number.isFinite(directComments) && directComments > 0 ? Math.round(directComments) : 0,
    creatorFollowers,
  };
}

function extractVisualTags(pin: Record<string, unknown>): string[] {
  const pinJoin =
    pin['pin_join'] && typeof pin['pin_join'] === 'object'
      ? (pin['pin_join'] as Record<string, unknown>)
      : {};
  const raw = pinJoin['visual_annotation'];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === 'string')
    .map((v) => cleanText(v, 48))
    .filter(Boolean)
    .slice(0, 8);
}

function pickBestVideoEntry(rawPin: Record<string, unknown>): {
  videoUrl?: string;
  width?: number;
  height?: number;
  durationMs?: number;
} {
  const tryVideoList = (container: unknown) => {
    if (!container || typeof container !== 'object') return null;
    const list = (container as Record<string, unknown>)['video_list'];
    if (!list || typeof list !== 'object') return null;
    const entries = Object.entries(list as Record<string, Record<string, unknown>>);
    const rank = (key: string, url: string) => {
      let score = 0;
      if (key === 'V_720P' || key === 'V_1080P') score += 110;
      else if (key === 'V_EXP7') score += 105;
      else if (key === 'V_HLSV4') score += 95;
      else if (key.includes('HLSV4')) score += 85;
      else if (url.endsWith('.mp4')) score += 80;
      else if (url.endsWith('.m3u8')) score += 70;
      return score;
    };
    let best: { videoUrl: string; width?: number; height?: number; durationMs?: number; score: number } | null = null;
    let maxDurationMs = 0;
    for (const [key, val] of entries) {
      if (!val || typeof val !== 'object') continue;
      const url = isSafePinimgUrl(val['url']);
      if (!url) continue;
      const width = typeof val['width'] === 'number' && Number.isFinite(val['width']) ? val['width'] : undefined;
      const height = typeof val['height'] === 'number' && Number.isFinite(val['height']) ? val['height'] : undefined;
      const durationMs =
        typeof val['duration'] === 'number' && Number.isFinite(val['duration']) && val['duration'] > 0
          ? val['duration']
          : undefined;
      if (durationMs && durationMs > maxDurationMs) maxDurationMs = durationMs;
      const score = rank(key, url) + (width ? Math.min(width, 2160) / 100 : 0);
      if (!best || score > best.score) {
        best = { videoUrl: url, width, height, durationMs, score };
      }
    }
    if (!best) return null;
    return {
      videoUrl: best.videoUrl,
      width: best.width,
      height: best.height,
      durationMs: best.durationMs ?? (maxDurationMs > 0 ? maxDurationMs : undefined),
    };
  };

  const direct = tryVideoList(rawPin['videos']);
  if (direct) return direct;

  const story = rawPin['story_pin_data'];
  if (story && typeof story === 'object') {
    const pages = (story as Record<string, unknown>)['pages'];
    if (Array.isArray(pages)) {
      for (const page of pages) {
        const blocks = (page as Record<string, unknown>)?.['blocks'];
        if (!Array.isArray(blocks)) continue;
        for (const block of blocks) {
          const nested = tryVideoList((block as Record<string, unknown>)?.['video']);
          if (nested) return nested;
        }
      }
    }
  }
  return {};
}

function pickBestThumbnail(rawPin: Record<string, unknown>): string | undefined {
  const images = rawPin['images'];
  if (images && typeof images === 'object') {
    const imgMap = images as Record<string, Record<string, unknown>>;
    for (const key of ['736x', 'orig', '564x', '474x', '236x']) {
      const candidate = isSafePinimgUrl(imgMap[key]?.['url']);
      if (candidate) return candidate;
    }
  }
  return isSafePinimgUrl(rawPin['thumbnailUrl'] ?? rawPin['thumbnail_url'] ?? rawPin['image']);
}

function parseIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

export function extractPinterestCandidates(
  payload: unknown,
  fallbackQuery = 'Video',
  matchedQuery?: string,
): { candidates: PinSearchResult[]; droppedAds: number; bookmark?: string } {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const rr =
    root['resource_response'] && typeof root['resource_response'] === 'object'
      ? (root['resource_response'] as Record<string, unknown>)
      : root;
  const dataObj =
    rr['data'] && typeof rr['data'] === 'object' && !Array.isArray(rr['data'])
      ? (rr['data'] as Record<string, unknown>)
      : rr;
  const list = Array.isArray(dataObj['results'])
    ? dataObj['results']
    : Array.isArray(rr['data'])
      ? rr['data']
      : Array.isArray(root['results'])
        ? root['results']
        : [];

  const bookmark = typeof rr['bookmark'] === 'string' ? rr['bookmark'] : undefined;
  const candidates: PinSearchResult[] = [];
  let droppedAds = 0;

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const pin = item as Record<string, unknown>;

    if (pin['is_promoted'] === true || pin['promoted_is_lead_ad'] === true) {
      droppedAds++;
      continue;
    }

    const videoInfo = pickBestVideoEntry(pin);
    if (!videoInfo.videoUrl) continue;

    const rawId = cleanText(String(pin['id'] ?? ''), 120);
    const id = rawId || `pin_${i + 1}_${videoInfo.videoUrl.slice(-12)}`;
    const isNumericId = /^\d+$/.test(rawId);
    const fallbackPinUrl = isNumericId
      ? `https://www.pinterest.com/pin/${rawId}/`
      : `https://www.pinterest.com/search/videos/?q=${encodeURIComponent(fallbackQuery)}`;
    const safeLink = isSafeHttpUrl(pin['link']);
    const pinUrl =
      safeLink && /(?:^|\.)pinterest\./i.test(new URL(safeLink).hostname) ? safeLink : fallbackPinUrl;

    const pinner = pin['pinner'] && typeof pin['pinner'] === 'object' ? (pin['pinner'] as Record<string, unknown>) : {};
    const visualTags = extractVisualTags(pin);
    const engagement = extractEngagement(pin);
    const pickMeaningful = (raw: unknown, maxLen: number): string => {
      const cleaned = cleanText(raw, maxLen);
      const alnumCount = (cleaned.match(/[a-z0-9]/gi) || []).length;
      return alnumCount >= 3 ? cleaned : '';
    };
    const title =
      pickMeaningful(pin['title'], 160) ||
      pickMeaningful(pin['grid_title'], 160) ||
      pickMeaningful(pin['description'], 95) ||
      pickMeaningful(pin['seo_alt_text'], 95) ||
      (visualTags.length > 0 ? visualTags.slice(0, 2).join(' — ') : '') ||
      `${fallbackQuery} Highlight`;

    const enriched = enrichVideoResult({
      id,
      title,
      description: cleanText(pin['description'], 400),
      altText: cleanText(pin['seo_alt_text'] ?? pin['auto_alt_text'], 300),
      visualTags,
      creator: cleanText(pinner['username'] ?? pinner['full_name'], 80),
      creatorFollowers: engagement.creatorFollowers,
      reactions: engagement.reactions,
      repins: engagement.repins,
      comments: engagement.comments,
      createdAt: parseIsoDate(pin['created_at']),
      thumbnailUrl: pickBestThumbnail(pin),
      pinUrl,
      videoUrl: videoInfo.videoUrl,
      width: videoInfo.width,
      height: videoInfo.height,
      durationMs: videoInfo.durationMs,
      durationSec: videoInfo.durationMs ? Math.round(videoInfo.durationMs / 1000) : undefined,
      source: 'pinterest_public',
      matchedQuery: matchedQuery ?? fallbackQuery,
    });

    candidates.push(enriched);
  }

  return { candidates, droppedAds, bookmark };
}

/**
 * Backwards-compatible mapper that enforces duration floor (defaults to 30s!) and sorts by viral score.
 */
export function mapPinterestBaseSearchResults(
  payload: unknown,
  limit: number,
  fallbackQuery = 'Video',
  options?: { minDurationSec?: number; maxDurationSec?: number | null; minReactions?: number },
): PinSearchResult[] {
  const minDur = options?.minDurationSec ?? DEFAULT_MIN_DURATION_SEC;
  const maxDur = options?.maxDurationSec ?? null;
  const minRx = options?.minReactions ?? 0;

  const { candidates } = extractPinterestCandidates(payload, fallbackQuery);
  const seen = new Set<string>();
  const kept: PinSearchResult[] = [];
  for (const c of candidates) {
    const key = c.videoUrl || c.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const dur = c.durationSec ?? 0;
    if (minDur > 0 && dur < minDur) continue;
    if (maxDur !== null && dur > maxDur) continue;
    if (minRx > 0 && (c.reactions ?? 0) < minRx) continue;
    kept.push(c);
  }
  kept.sort((a, b) => (b.viralScore ?? 0) - (a.viralScore ?? 0));
  return kept.slice(0, limit);
}

export function buildLongFormQueryVariants(baseQuery: string): string[] {
  const q = cleanText(baseQuery, 120);
  if (!q) return [];
  const lower = q.toLowerCase();
  const variants = [q];
  const suffixes = ['compilation', 'full video', 'tutorial', 'story', 'best moments', 'highlights'];
  for (const suffix of suffixes) {
    if (!lower.includes(suffix)) {
      variants.push(`${q} ${suffix}`);
    }
  }
  return variants.slice(0, 4);
}

export function mapProviderResults(payload: unknown, limit: number): PinSearchResult[] {
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const list = Array.isArray(obj['results'])
    ? obj['results']
    : Array.isArray(obj['items'])
      ? obj['items']
      : Array.isArray(obj['data'])
        ? obj['data']
        : Array.isArray(payload)
          ? payload
          : [];
  const mapped: PinSearchResult[] = [];
  for (let i = 0; i < list.length && mapped.length < limit; i++) {
    const item = list[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const rawVideo = isSafePinimgUrl(item['video_url'] ?? item['videoUrl'] ?? item['url']);
    const pinUrl =
      isSafeHttpUrl(item['pin_url'] ?? item['pinUrl'] ?? item['sourceUrl']) ||
      rawVideo ||
      isSafeHttpUrl(item['url']);
    if (!pinUrl) continue;
    const thumbnailUrl = isSafeHttpUrl(item['thumbnail_url'] ?? item['thumbnailUrl'] ?? item['image']);
    const videoUrl = isSafeHttpUrl(item['video_url'] ?? item['videoUrl']);
    const rawDurMs = typeof item['durationMs'] === 'number' ? item['durationMs'] : undefined;
    const rawDurSec = typeof item['durationSec'] === 'number' ? item['durationSec'] : undefined;
    mapped.push(
      enrichVideoResult({
        id: cleanText(String(item['id'] ?? `pin_${i + 1}`), 120),
        title: cleanText(item['title'], 200) || `Video Clip ${mapped.length + 1}`,
        description: cleanText(item['description'], 400),
        altText: cleanText(item['altText'] ?? item['seo_alt_text'], 300),
        creator: cleanText(item['creator'], 80),
        creatorFollowers: typeof item['creatorFollowers'] === 'number' ? item['creatorFollowers'] : undefined,
        reactions: typeof item['reactions'] === 'number' ? item['reactions'] : 0,
        thumbnailUrl,
        pinUrl,
        videoUrl: videoUrl || rawVideo,
        width: typeof item['width'] === 'number' ? item['width'] : undefined,
        height: typeof item['height'] === 'number' ? item['height'] : undefined,
        durationMs: rawDurMs ?? (rawDurSec ? rawDurSec * 1000 : undefined),
        durationSec: rawDurSec ?? (rawDurMs ? Math.round(rawDurMs / 1000) : undefined),
        source: 'provider',
      }),
    );
  }
  return mapped;
}

export function parseRawConsoleJson(rawInput: string, limit = 40, minDurationSec = 0): PinSearchResult[] {
  const trimmed = rawInput.trim().slice(0, 500_000);
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const fromBase = mapPinterestBaseSearchResults(parsed, limit, 'Scraped Video', {
      minDurationSec,
      maxDurationSec: null,
    });
    if (fromBase.length > 0) {
      return fromBase.map((p) => ({ ...p, source: 'console_json' as const }));
    }
    const fromGeneric = mapProviderResults(parsed, limit);
    if (fromGeneric.length > 0) {
      return fromGeneric
        .filter((p) => (minDurationSec <= 0 ? true : (p.durationSec ?? 0) >= minDurationSec))
        .map((p) => ({ ...p, source: 'console_json' as const }));
    }
  } catch {
    // Fallback below: extract direct https://v1.pinimg.com/videos/... URLs from raw console text
  }
  const normalizedText = trimmed.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const matches =
    normalizedText.match(/https:\/\/v1\.pinimg\.com\/videos\/[^\s"'<>\\)]+\.(?:m3u8|mp4)(?:\?[^\s"'<>\\)]*)?/gi) || [];
  const seen = new Set<string>();
  const results: PinSearchResult[] = [];
  for (const raw of matches) {
    if (results.length >= limit) break;
    const safeUrl = isSafePinimgUrl(raw);
    if (!safeUrl || seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    results.push(
      enrichVideoResult({
        id: `console_${results.length + 1}`,
        title: `Pinterest Video ${results.length + 1}`,
        description: '',
        pinUrl: safeUrl,
        videoUrl: safeUrl,
        source: 'console_json',
      }),
    );
  }
  return results;
}

export function getPinterestProviderStatus(): {
  configured: boolean;
  mode: 'builtin_public' | 'custom_provider';
} {
  const endpoint = isSafeProviderEndpoint(process.env['PINTEREST_PROVIDER_URL']);
  const apiKey = Boolean(process.env['PINTEREST_PROVIDER_KEY']?.trim());
  if (endpoint && apiKey) {
    return { configured: true, mode: 'custom_provider' };
  }
  return { configured: true, mode: 'builtin_public' };
}

async function fetchPinterestPage(
  query: string,
  bookmark?: string,
): Promise<{ candidates: PinSearchResult[]; droppedAds: number; bookmark?: string }> {
  const sourceUrl = `/search/videos/?q=${encodeURIComponent(query)}`;
  const options: Record<string, unknown> = {
    query,
    scope: 'videos',
    page_size: 25,
  };
  if (bookmark) {
    options['bookmarks'] = [bookmark];
  }
  const target = new URL('https://www.pinterest.com/resource/BaseSearchResource/get/');
  target.searchParams.set('source_url', sourceUrl);
  target.searchParams.set('data', JSON.stringify({ options }));

  const response = await fetch(target.toString(), {
    method: 'GET',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-Pinterest-AppState': 'active',
      'X-Pinterest-Source-Url': sourceUrl,
      'X-Pinterest-PWS-Handler': 'www/search/[scope].js',
      Referer: `https://www.pinterest.com${sourceUrl}`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Pinterest public search returned HTTP ${response.status}.`);
  }

  const payload = await response.json();
  return extractPinterestCandidates(payload, query, query);
}

/**
 * Deep multi-page + multi-query fan-out scraper that strictly enforces minimum duration (default 30s, max unlimited),
 * filters out promoted ads & low-res clips, extracts real engagement stats, and ranks the best viral candidates.
 */
async function fetchDeepHighEngagementVideos(
  query: string,
  limit: number,
  options?: SearchFilterOptions,
): Promise<SearchPinterestOutcome> {
  const minDurationSec = options?.minDurationSec ?? DEFAULT_MIN_DURATION_SEC;
  const maxDurationSec = options?.maxDurationSec ?? null; // null = unlimited
  const minReactions = Math.max(0, options?.minReactions ?? 0);
  const excludePromoted = options?.excludePromoted !== false;
  const deepExpand = options?.deepExpand !== false;
  const maxPagesPerQuery = Math.min(Math.max(options?.maxPagesPerQuery ?? 6, 1), 10);

  // Build query sequence: prefer AI-researched trend queries when provided, otherwise long-form variants
  const customList = Array.isArray(options?.customQueries)
    ? options!.customQueries.map((q) => cleanText(q, 100)).filter((q) => q.length >= 2)
    : [];
  const hasCustomQueries = customList.length > 0;
  const queryPlan = hasCustomQueries
    ? Array.from(new Set(customList)).slice(0, 6)
    : deepExpand
      ? buildLongFormQueryVariants(query)
      : [query];
  const targetPool = Math.min(Math.max(options?.minPoolSize ?? limit * 2, 24), 90);

  const seenKeys = new Set<string>();
  const allScannedList: Array<{ durationSec?: number; reactions?: number }> = [];
  const qualified: PinSearchResult[] = [];
  const queriesUsed: string[] = [];

  let totalScanned = 0;
  let droppedShort = 0;
  let droppedTooLong = 0;
  let droppedAds = 0;
  let droppedLowRes = 0;
  let droppedLowEngagement = 0;
  let droppedDuplicate = 0;
  let droppedNoDuration = 0;
  let pagesScanned = 0;
  let maxDurationFoundSec = 0;
  let firstError: Error | null = null;

  const deadline = Date.now() + (hasCustomQueries ? 24_000 : 18_000); // Wall-clock budget so UI never hangs

  const ingestPage = (
    pageRes: { candidates: PinSearchResult[]; droppedAds: number; bookmark?: string },
  ) => {
    if (excludePromoted) droppedAds += pageRes.droppedAds;
    for (const item of pageRes.candidates) {
      totalScanned++;
      const key = item.videoUrl || item.id;
      const idKey = `id:${item.id}`;
      if (seenKeys.has(key) || seenKeys.has(idKey)) {
        droppedDuplicate++;
        continue;
      }
      seenKeys.add(key);
      seenKeys.add(idKey);

      const durSec = item.durationSec ?? 0;
      if (durSec > maxDurationFoundSec) maxDurationFoundSec = durSec;
      allScannedList.push({ durationSec: durSec, reactions: item.reactions ?? 0 });

      if (minDurationSec > 0 && durSec <= 0) {
        droppedNoDuration++;
        continue;
      }
      if (minDurationSec > 0 && durSec < minDurationSec) {
        droppedShort++;
        continue;
      }
      if (maxDurationSec !== null && durSec > maxDurationSec) {
        droppedTooLong++;
        continue;
      }
      if (item.width && item.height && Math.max(item.width, item.height) < 360) {
        droppedLowRes++;
        continue;
      }
      if (minReactions > 0 && (item.reactions ?? 0) < minReactions) {
        droppedLowEngagement++;
        continue;
      }

      qualified.push(item);
    }
  };

  if (hasCustomQueries) {
    // Fast parallel pass: page 1 of every AI-researched trend query simultaneously
    const round1 = await Promise.allSettled(
      queryPlan.map(async (q) => ({ q, pageRes: await fetchPinterestPage(q) })),
    );
    const bookmarks: Array<{ q: string; bookmark: string }> = [];
    for (const res of round1) {
      if (res.status === 'fulfilled') {
        pagesScanned++;
        queriesUsed.push(res.value.q);
        ingestPage(res.value.pageRes);
        const bm = res.value.pageRes.bookmark;
        if (bm && bm !== '-end-') bookmarks.push({ q: res.value.q, bookmark: bm });
      } else {
        firstError = res.reason instanceof Error ? res.reason : new Error(String(res.reason));
      }
    }
    // Second parallel pass if we still want deeper coverage
    if (bookmarks.length > 0 && qualified.length < targetPool && Date.now() < deadline) {
      const round2 = await Promise.allSettled(
        bookmarks.map(async ({ q, bookmark }) => ({ q, pageRes: await fetchPinterestPage(q, bookmark) })),
      );
      for (const res of round2) {
        if (res.status === 'fulfilled') {
          pagesScanned++;
          ingestPage(res.value.pageRes);
        }
      }
    }
  } else {
    for (let qi = 0; qi < queryPlan.length; qi++) {
      if (qualified.length >= targetPool && qi > 0) break;
      if (Date.now() > deadline && qualified.length > 0) break;

      const currentQuery = queryPlan[qi];
      const queryPages = qi === 0 ? maxPagesPerQuery : 3;
      let bookmark: string | undefined;
      let scannedAnyForQuery = false;

      for (let page = 0; page < queryPages; page++) {
        if (Date.now() > deadline && qualified.length > 0) break;
        if (qi === 0 && page >= 4 && qualified.length >= targetPool) break;
        if (qi > 0 && qualified.length >= targetPool) break;

        try {
          const pageRes = await fetchPinterestPage(currentQuery, bookmark);
          pagesScanned++;
          scannedAnyForQuery = true;
          ingestPage(pageRes);

          const nextBookmark = pageRes.bookmark;
          if (!nextBookmark || nextBookmark === '-end-' || nextBookmark === bookmark) break;
          bookmark = nextBookmark;
        } catch (err) {
          firstError = err instanceof Error ? err : new Error(String(err));
          break;
        }
      }

      if (scannedAnyForQuery) queriesUsed.push(currentQuery);
      if (qi === 0 && qualified.length >= Math.max(limit * 1.5, 22)) break;
    }
  }

  if (pagesScanned === 0 && firstError) {
    throw firstError;
  }

  // Sort each query bucket by Viral Score; when using AI trend queries, interleave round-robin so every viral format reaches AI reranking
  let results: PinSearchResult[];
  if (hasCustomQueries) {
    const buckets = new Map<string, PinSearchResult[]>();
    for (const item of qualified) {
      const k = item.matchedQuery || query;
      const arr = buckets.get(k);
      if (arr) arr.push(item);
      else buckets.set(k, [item]);
    }
    const orderedBuckets = Array.from(buckets.values()).map((arr) =>
      arr.sort((a, b) => (b.viralScore ?? 0) - (a.viralScore ?? 0)),
    );
    const interleaved: PinSearchResult[] = [];
    let round = 0;
    while (interleaved.length < limit) {
      let addedAny = false;
      for (const bucket of orderedBuckets) {
        if (round < bucket.length && interleaved.length < limit) {
          interleaved.push(bucket[round]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      round++;
    }
    results = interleaved;
  } else {
    qualified.sort((a, b) => (b.viralScore ?? 0) - (a.viralScore ?? 0));
    results = qualified.slice(0, limit);
  }

  const avgDurationSec =
    results.length > 0
      ? Math.round(results.reduce((acc, v) => acc + (v.durationSec ?? 0), 0) / results.length)
      : 0;
  const avgReactions =
    results.length > 0
      ? Math.round(results.reduce((acc, v) => acc + (v.reactions ?? 0), 0) / results.length)
      : 0;
  const topReactions = results.reduce((max, v) => Math.max(max, v.reactions ?? 0), 0);
  const shortsMonetizableCount = results.filter((v) => (v.durationSec ?? 0) >= 60).length;

  return {
    results,
    stats: {
      totalScanned,
      droppedShort,
      droppedTooLong,
      droppedAds,
      droppedLowRes,
      droppedLowEngagement,
      droppedDuplicate,
      droppedNoDuration,
      qualifiedCount: qualified.length,
      returnedCount: results.length,
      pagesScanned,
      queriesUsed,
      minDurationSec,
      maxDurationSec,
      avgDurationSec,
      maxDurationFoundSec,
      avgReactions,
      topReactions,
      shortsMonetizableCount,
      durationDistribution: buildDurationBuckets(allScannedList),
      scannedAt: new Date().toISOString(),
    },
  };
}

const provider: PinterestProvider = {
  async search(query: string, limit: number, options?: SearchFilterOptions): Promise<SearchPinterestOutcome> {
    const endpoint = isSafeProviderEndpoint(process.env['PINTEREST_PROVIDER_URL']);
    const apiKey = process.env['PINTEREST_PROVIDER_KEY']?.trim();
    const minDurationSec = options?.minDurationSec ?? DEFAULT_MIN_DURATION_SEC;
    const maxDurationSec = options?.maxDurationSec ?? null;
    const minReactions = Math.max(0, options?.minReactions ?? 0);

    if (endpoint && apiKey) {
      const target = new URL(endpoint.toString());
      target.searchParams.set('q', query);
      target.searchParams.set('limit', String(limit * 2));
      target.searchParams.set('min_duration', String(minDurationSec));
      const response = await fetch(target.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) {
        throw new Error(`Discovery provider returned ${response.status}`);
      }
      const data = await response.json();
      const raw = mapProviderResults(data, limit * 3);
      const filtered = raw.filter((v) => {
        const d = v.durationSec ?? 0;
        if (minDurationSec > 0 && d < minDurationSec) return false;
        if (maxDurationSec !== null && d > maxDurationSec) return false;
        if (minReactions > 0 && (v.reactions ?? 0) < minReactions) return false;
        return true;
      });
      filtered.sort((a, b) => (b.viralScore ?? 0) - (a.viralScore ?? 0));
      const results = filtered.slice(0, limit);
      return {
        results,
        stats: {
          totalScanned: raw.length,
          droppedShort: raw.filter((v) => (v.durationSec ?? 0) < minDurationSec).length,
          droppedTooLong: maxDurationSec ? raw.filter((v) => (v.durationSec ?? 0) > maxDurationSec).length : 0,
          droppedAds: 0,
          droppedLowRes: 0,
          droppedLowEngagement: 0,
          droppedDuplicate: 0,
          droppedNoDuration: 0,
          qualifiedCount: filtered.length,
          returnedCount: results.length,
          pagesScanned: 1,
          queriesUsed: [query],
          minDurationSec,
          maxDurationSec,
          avgDurationSec: results.length ? Math.round(results.reduce((a, b) => a + (b.durationSec ?? 0), 0) / results.length) : 0,
          maxDurationFoundSec: raw.reduce((m, v) => Math.max(m, v.durationSec ?? 0), 0),
          avgReactions: results.length ? Math.round(results.reduce((a, b) => a + (b.reactions ?? 0), 0) / results.length) : 0,
          topReactions: results.reduce((m, v) => Math.max(m, v.reactions ?? 0), 0),
          shortsMonetizableCount: results.filter((v) => (v.durationSec ?? 0) >= 60).length,
          durationDistribution: buildDurationBuckets(raw),
          scannedAt: new Date().toISOString(),
        },
      };
    }

    return fetchDeepHighEngagementVideos(query, limit, options);
  },
};

export async function searchPinterest(
  query: string,
  limit = 20,
  options?: SearchFilterOptions,
): Promise<SearchPinterestOutcome> {
  const cleanQuery = cleanText(query, 200);
  if (!cleanQuery) throw new Error('Search query is required');
  const safeLimit = clampSearchLimit(limit, 20);
  return provider.search(cleanQuery, safeLimit, options);
}
