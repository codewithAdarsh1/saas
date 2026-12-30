import type { PinSearchResult } from '../types/studio';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'about', 'what', 'when',
  'how', 'why', 'who', 'video', 'videos', 'reel', 'reels', 'short', 'shorts', 'clip', 'clips',
  'best', 'viral', 'trending', 'trend', 'trends', 'instagram', 'youtube', 'tiktok', 'make',
  'like', 'more', 'most', 'very', 'just', 'some', 'such', 'over', 'want', 'dont', 'don',
]);

export function tokenizeTerms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function buildVideoSearchableText(video: Pick<
  PinSearchResult,
  'title' | 'description' | 'altText' | 'visualTags' | 'matchedQuery' | 'creator'
>): string {
  return [
    video.title || '',
    video.description || '',
    video.altText || '',
    (video.visualTags || []).join(' '),
    video.matchedQuery || '',
    video.creator || '',
  ]
    .join(' ')
    .toLowerCase();
}

const GENERIC_FORMAT_TERMS = new Set([
  'ai', '3d', 'pov', 'story', 'stories', 'sad', 'emotional', 'funny', 'cute',
  'love', 'horror', 'scary', 'animation', 'animated', 'cartoon', 'hindi',
  'hinglish', 'english', 'part', 'series', 'twist', 'ending', 'dramatic',
  'cinematic', 'moral', 'talking', 'rescue', 'mini', 'miniature', 'epic',
]);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (term.length <= 4 && !term.includes(' ')) {
    return new RegExp(`\\b${escapeRegex(term)}\\b`, 'i').test(haystack);
  }
  return haystack.includes(term);
}

export function computeHeuristicRelevance(
  video: Pick<PinSearchResult, 'title' | 'description' | 'altText' | 'visualTags' | 'matchedQuery' | 'creator'>,
  params: {
    userQuery: string;
    mustIncludeTerms?: string[];
    avoidTerms?: string[];
    trendFormatNames?: string[];
  },
): { score: number; keep: boolean; reason: string } {
  const haystack = buildVideoSearchableText(video);
  const contentHaystack = [
    video.title || '',
    video.description || '',
    video.altText || '',
    (video.visualTags || []).join(' '),
  ]
    .join(' ')
    .toLowerCase();

  const queryTokens = tokenizeTerms(params.userQuery);
  const subjectTokens = queryTokens.filter((t) => !GENERIC_FORMAT_TERMS.has(t));
  const mustTerms = (params.mustIncludeTerms || [])
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
  const avoidTerms = (params.avoidTerms || [])
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);

  let score = 45;
  const matchedSignals: string[] = [];
  const avoidedHits: string[] = [];

  for (const term of avoidTerms) {
    if (matchesTerm(contentHaystack, term)) {
      avoidedHits.push(term);
      score -= 22;
    }
  }

  // Exact core subject check (e.g. "hulk" must actually appear instead of matching only "story" or "ai" inside "santa")
  let subjectHits = 0;
  for (const tok of subjectTokens) {
    if (matchesTerm(contentHaystack, tok)) {
      subjectHits++;
      matchedSignals.push(tok);
    }
  }

  let queryContentHits = 0;
  for (const tok of queryTokens) {
    if (matchesTerm(contentHaystack, tok)) {
      queryContentHits++;
      if (!matchedSignals.includes(tok)) matchedSignals.push(tok);
    }
  }

  if (subjectTokens.length > 0 && subjectHits === 0) {
    // Missing the main character/topic completely from title, description, and visual tags
    score -= 30;
  } else if (queryTokens.length > 0) {
    const ratio = queryContentHits / queryTokens.length;
    if (ratio > 0) {
      score += Math.round(ratio * 28);
    } else if (!haystack.trim()) {
      score -= 10;
    } else {
      score -= 18;
    }
  }

  let mustHits = 0;
  for (const term of mustTerms) {
    if (matchesTerm(contentHaystack, term)) {
      mustHits++;
      if (!matchedSignals.includes(term)) matchedSignals.push(term);
    }
  }
  if (mustHits > 0) {
    score += Math.min(28, mustHits * 11);
  }

  const missingSubject = subjectTokens.length > 0 && subjectHits === 0 && mustHits === 0;
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const keep = avoidedHits.length === 0 && !missingSubject && clamped >= 35;

  let reason = 'Matches search query pool.';
  if (avoidedHits.length > 0) {
    reason = `Filtered out avoided term: ${avoidedHits.slice(0, 2).join(', ')}.`;
  } else if (missingSubject) {
    reason = `Missing core subject (${subjectTokens.slice(0, 2).join(', ')}) in video metadata.`;
  } else if (matchedSignals.length > 0) {
    reason = `Matches ${matchedSignals.slice(0, 3).join(', ')} signals.`;
  } else if (!keep) {
    reason = 'Missing core topic signals in title, description, or visual tags.';
  }

  return { score: clamped, keep, reason };
}

export function computeCombinedScore(trendMatchScore: number | undefined, viralScore: number | undefined): number {
  const safeViral = Math.max(0, Math.min(100, Number.isFinite(viralScore ?? NaN) ? (viralScore as number) : 0));
  if (trendMatchScore === undefined || !Number.isFinite(trendMatchScore)) {
    return Math.round(safeViral);
  }
  const safeTrend = Math.max(0, Math.min(100, trendMatchScore));
  return Math.round(safeTrend * 0.58 + safeViral * 0.42);
}

export function normalizeQueryList(rawQueries: unknown[], fallbackQuery: string, maxQueries = 6): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') return;
    const cleaned = val
      .replace(/[\x00-\x1F\x7F]+/g, ' ')
      .replace(/["'“”]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
    if (!cleaned || cleaned.length < 3) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  for (const q of rawQueries) {
    push(q);
    if (out.length >= maxQueries) break;
  }
  if (out.length === 0) push(fallbackQuery);
  return out.slice(0, maxQueries);
}

export function applyTrendEvaluations(
  videos: PinSearchResult[],
  aiEvaluations: Array<{
    id: string;
    trendMatchScore: number;
    keep: boolean;
    matchedTrend?: string;
    aiReason?: string;
  }>,
  fallbackParams: {
    userQuery: string;
    mustIncludeTerms?: string[];
    avoidTerms?: string[];
  },
  strictMatch = true,
): { kept: PinSearchResult[]; dropped: PinSearchResult[]; aiAppliedCount: number } {
  const evalMap = new Map(aiEvaluations.map((e) => [e.id, e]));
  const kept: PinSearchResult[] = [];
  const dropped: PinSearchResult[] = [];
  let aiAppliedCount = 0;

  for (const video of videos) {
    const aiHit = evalMap.get(video.id);
    if (aiHit) {
      aiAppliedCount++;
      const score = Math.max(0, Math.min(100, Math.round(aiHit.trendMatchScore)));
      const enriched: PinSearchResult = {
        ...video,
        trendMatchScore: score,
        combinedScore: computeCombinedScore(score, video.viralScore),
        matchedTrend: aiHit.matchedTrend?.trim() || undefined,
        trendReason: aiHit.aiReason?.trim() || undefined,
        trendKeep: aiHit.keep && score >= 40,
        trendEvaluatedBy: 'ai',
      };
      if (strictMatch && !enriched.trendKeep) dropped.push(enriched);
      else kept.push(enriched);
    } else {
      const h = computeHeuristicRelevance(video, fallbackParams);
      const enriched: PinSearchResult = {
        ...video,
        trendMatchScore: h.score,
        combinedScore: computeCombinedScore(h.score, video.viralScore),
        trendReason: h.reason,
        trendKeep: h.keep,
        trendEvaluatedBy: 'heuristic',
      };
      if (strictMatch && !enriched.trendKeep) dropped.push(enriched);
      else kept.push(enriched);
    }
  }

  kept.sort((a, b) => (b.combinedScore ?? b.viralScore ?? 0) - (a.combinedScore ?? a.viralScore ?? 0));
  dropped.sort((a, b) => (b.combinedScore ?? b.viralScore ?? 0) - (a.combinedScore ?? a.viralScore ?? 0));
  return { kept, dropped, aiAppliedCount };
}
