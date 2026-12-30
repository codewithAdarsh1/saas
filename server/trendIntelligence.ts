import type {
  ChannelContentMode,
  ChannelExample,
  ChannelLanguage,
  ChannelLearnedInsights,
  ContentFormatId,
  PinSearchResult,
  TrendBlueprint,
  TrendFormat,
} from '../src/types/studio.ts';
import { buildExampleContextPrompt } from '../src/utils/channelProfiles.ts';
import { formatLearnedInsightsPrompt } from '../src/utils/performanceLoop.ts';
import {
  getFormatRules,
  isHinglishOrIndianQuery,
  matchesBlockedRule,
  mergeUniqueQueries,
  resolveEffectiveFormat,
} from '../src/utils/formatPresets.ts';
import {
  applyTrendEvaluations,
  normalizeQueryList,
} from '../src/utils/trendScoring.ts';
import {
  AIProviderChoice,
  extractJsonObject,
  isGoogleSearchAvailable,
  runAI,
} from './aiProvider.ts';

function isLatinCompatible(
  candidate: string,
  userQuery: string,
  language?: ChannelLanguage,
): boolean {
  const userHasNonLatin = /[^\u0000-\u024F\s\d\p{P}\p{S}]/u.test(userQuery);
  if (userHasNonLatin || language === 'mixed') return true;
  if (language === 'hindi' || language === 'hinglish' || isHinglishOrIndianQuery(userQuery)) {
    // Allow Hindi/Devanagari alongside English/Hinglish; still block unrelated CJK/Cyrillic/Arabic/Hangul
    return !/[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(candidate);
  }
  // Block CJK/Cyrillic/Arabic/Hangul/Devanagari suggestions when user searches in plain English
  return !/[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(candidate);
}

async function fetchLiveSuggestTrends(query: string): Promise<string[]> {
  const probes = [
    query,
    `${query} trend`,
    `${query} shorts`,
    `${query} reels`,
    `${query} story`,
  ];
  const results = await Promise.allSettled(
    probes.map(async (q) => {
      const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&q=${encodeURIComponent(q)}`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!resp.ok) return [] as string[];
      const data = (await resp.json()) as unknown[];
      return Array.isArray(data?.[1])
        ? data[1].filter((x): x is string => typeof x === 'string')
        : [];
    }),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const term of r.value) {
      const cleaned = cleanShort(term, 60);
      if (!cleaned || !isLatinCompatible(cleaned, query)) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
      if (out.length >= 24) return out;
    }
  }
  return out;
}

interface CachedBlueprint {
  blueprint: TrendBlueprint;
  expiresAt: number;
}

const BLUEPRINT_CACHE_TTL_MS = 20 * 60 * 1000;
const blueprintCache = new Map<string, CachedBlueprint>();

function cacheKey(
  query: string,
  formatId: string,
  wantPrompt: string,
  avoidPrompt: string,
  language: string,
  contentMode: string,
  examplesKey: string,
): string {
  return `${query.trim().toLowerCase()}||${formatId}||${wantPrompt.trim().toLowerCase()}||${avoidPrompt.trim().toLowerCase()}||${language}||${contentMode}||${examplesKey}`;
}

function getCachedBlueprint(key: string): TrendBlueprint | null {
  const hit = blueprintCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    blueprintCache.delete(key);
    return null;
  }
  return hit.blueprint;
}

function setCachedBlueprint(key: string, blueprint: TrendBlueprint): void {
  if (blueprintCache.size > 80) {
    const oldestKey = blueprintCache.keys().next().value;
    if (oldestKey) blueprintCache.delete(oldestKey);
  }
  blueprintCache.set(key, {
    blueprint,
    expiresAt: Date.now() + BLUEPRINT_CACHE_TTL_MS,
  });
}

function cleanShort(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1F\x7F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Researches live Instagram Reels, YouTube Shorts, and TikTok trends for ANY niche query using
 * Gemini Google Search grounding, then compiles exact Pinterest video search queries and strict
 * relevance rules so the scraper pulls the exact viral format instead of generic/off-topic clips.
 */
export async function buildTrendBlueprint(params: {
  query: string;
  formatId?: ContentFormatId;
  wantPrompt?: string;
  avoidPrompt?: string;
  language?: ChannelLanguage;
  contentMode?: ChannelContentMode;
  examples?: ChannelExample[];
  provider?: AIProviderChoice;
  skipCache?: boolean;
  useWebGrounding?: boolean;
  learnedInsights?: ChannelLearnedInsights;
}): Promise<TrendBlueprint> {
  const query = cleanShort(params.query, 140);
  const effectiveFormat = resolveEffectiveFormat(query, params.formatId ?? 'auto');
  const formatRules = getFormatRules(effectiveFormat, query);
  const wantPrompt = cleanShort(params.wantPrompt ?? '', 240);
  const avoidPrompt = cleanShort(params.avoidPrompt ?? '', 240);
  const channelContext = buildExampleContextPrompt({
    examples: params.examples,
    contentMode: params.contentMode,
    language: params.language,
  });
  const learnedPrompt = formatLearnedInsightsPrompt(params.learnedInsights);
  const examplesSig = (params.examples ?? [])
    .slice(0, 10)
    .map((e) => e.title.toLowerCase().slice(0, 32))
    .join('|');
  const key = cacheKey(
    query,
    effectiveFormat,
    wantPrompt,
    avoidPrompt,
    params.language ?? 'auto',
    params.contentMode ?? 'dedicated',
    examplesSig,
  );

  if (!params.skipCache) {
    const cached = getCachedBlueprint(key);
    if (cached) return cached;
  }

  // Stage A (always fast, zero quota): real-time YouTube / Reels autocomplete trend signals
  const liveSuggestSignals = await fetchLiveSuggestTrends(query);

  let webResearchBrief = '';
  let citations: Array<{ url: string; title: string }> = [];
  let aiWarning: string | null = null;

  // Optional Stage A2: Gemini Google Search grounding (only when explicitly requested & not in 429 cooldown)
  if (params.useWebGrounding && isGoogleSearchAvailable()) {
    try {
      const research = await runAI({
        provider: params.provider ?? 'auto',
        useSearch: true,
        thinkingLevel: 'minimal',
        timeoutMs: 18_000,
        system:
          'You are a viral short-form trend researcher covering Instagram Reels, YouTube Shorts, and TikTok across English AND Hindi/Hinglish creator ecosystems. Identify REAL, specific trending video formats, viral catchphrases, story hooks, and exact keywords creators use. Keep it concise and concrete.',
        prompt: `List the top 3-5 CURRENTLY TRENDING formats & exact caption phrases on Instagram Reels and YouTube Shorts for: "${query}". Format lock: ${formatRules.label}.${formatRules.wantGuidance ? ` Format rules: ${formatRules.wantGuidance}` : ''}${wantPrompt ? ` User wants: "${wantPrompt}".` : ''}${avoidPrompt ? ` Avoid: "${avoidPrompt}".` : ''}${channelContext ? `\n${channelContext}` : ''}`,
      });
      webResearchBrief = research.text;
      citations = research.citations;
    } catch {
      aiWarning = 'Live web trend lookup paused — using real-time autocomplete and trend matching.';
    }
  }

  // Stage B: Fast structured JSON Trend Blueprint compiler (gemini-3.5-flash-lite ~0.8s!)
  const struct = await runAI({
    provider: params.provider ?? 'auto',
    preferLite: true,
    thinkingLevel: 'minimal',
    timeoutMs: 20_000,
    system:
      'You are a precision search-query architect for a viral short-form video discovery engine targeting 30s+ videos reposted from Instagram Reels, TikTok, and YouTube Shorts onto Pinterest across BOTH English and Indian/Hindi/Hinglish trends. You understand EXACT viral story formats — never return generic boring queries like "roblox funny video". Examples: Roblox Story POV -> "in this town everyone roblox story", "roblox story animation pov", "roblox my power says story" (NOT gameplay/trolling); Indian AI Food/Veggie Stories -> "ai pani puri story", "aloo bhindi love story ai", "talking food 3d animation", "vegetable talking cartoon hindi", "thele wali vs hotel wali pani puri"; Food Construction -> "miniature workers making food ai", "construction cooking tiny ai builders". Generalize that same sharp cultural awareness to ANY niche! Return strictly valid JSON matching the schema.',
    prompt: `User topic: "${query}"
Selected Format Lock: ${formatRules.label}
${formatRules.wantGuidance ? `FORMAT RULES: ${formatRules.wantGuidance}` : ''}
${wantPrompt ? `User WANTS: "${wantPrompt}"` : ''}
${avoidPrompt ? `User DOES NOT WANT: "${avoidPrompt}"` : ''}
${channelContext ? `\nCHANNEL PROFILE TRAINING:\n${channelContext}\n` : ''}
${learnedPrompt ? `\n${learnedPrompt}\n` : ''}

Live YouTube / Shorts / Reels autocomplete signals right now:
${liveSuggestSignals.length > 0 ? liveSuggestSignals.join(' | ') : '(none)'}

${webResearchBrief ? `Live Web Trend Brief:\n${webResearchBrief.slice(0, 2200)}` : ''}

Build a sharp Trend Blueprint:
- trendSummary: 1-2 crisp sentences explaining what specific formats are winning views right now on Instagram Reels, TikTok & Shorts for "${query}".
- genericWarning: 1 short sentence describing the generic/off-topic clips we must block.
- trendFormats: 3 to 5 specific trending formats (name, hookPattern, searchQuery of 2-5 words, whyTrending in 1 short sentence, platforms like ["Instagram Reels","YouTube Shorts","TikTok"]).
- searchQueries: 5 to 6 exact SHORT Pinterest video search queries (2-5 words each) targeting the most viral, engaging, 30s+ story/POV/satisfying formats (NO generic bloat words like "2026" or "viral trending"). Respect WANTS and DOES NOT WANT strictly!
- mustIncludeTerms: 4 to 8 short lowercase keywords/phrases that prove a video genuinely matches.
- avoidTerms: 4 to 8 short lowercase keywords/phrases indicating generic spam, ads, unrelated cartoons, or course promos to reject.`,
    jsonSchema: {
      type: 'object',
      properties: {
        trendSummary: { type: 'string' },
        genericWarning: { type: 'string' },
        trendFormats: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              hookPattern: { type: 'string' },
              searchQuery: { type: 'string' },
              whyTrending: { type: 'string' },
              platforms: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'hookPattern', 'searchQuery', 'whyTrending', 'platforms'],
          },
        },
        searchQueries: { type: 'array', items: { type: 'string' } },
        mustIncludeTerms: { type: 'array', items: { type: 'string' } },
        avoidTerms: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'trendSummary',
        'genericWarning',
        'trendFormats',
        'searchQueries',
        'mustIncludeTerms',
        'avoidTerms',
      ],
    },
  });

  const parsed = extractJsonObject<{
    trendSummary?: string;
    genericWarning?: string;
    trendFormats?: TrendFormat[];
    searchQueries?: string[];
    mustIncludeTerms?: string[];
    avoidTerms?: string[];
  }>(struct.text);

  const rawSearchQueries = normalizeQueryList(
    Array.isArray(parsed.searchQueries) ? parsed.searchQueries : [],
    query,
    6,
  );
  const filteredQueries = rawSearchQueries.filter((sq) => isLatinCompatible(sq, query, params.language));
  // Blend proven format-locked Pinterest seed queries with AI-generated queries so exact visual formats always surface
  const searchQueries = mergeUniqueQueries(
    formatRules.seedQueries.length > 0 ? formatRules.seedQueries.slice(0, 3) : [],
    filteredQueries.length > 0 ? filteredQueries : [query],
    6,
  );

  const trendFormats: TrendFormat[] = Array.isArray(parsed.trendFormats)
    ? parsed.trendFormats
        .slice(0, 5)
        .map((f) => ({
          name: cleanShort(f?.name, 64),
          hookPattern: cleanShort(f?.hookPattern, 120),
          searchQuery: cleanShort(f?.searchQuery, 80) || query,
          whyTrending: cleanShort(f?.whyTrending, 160),
          platforms: Array.isArray(f?.platforms)
            ? f.platforms.map((p) => cleanShort(p, 24)).filter(Boolean).slice(0, 3)
            : ['Instagram Reels', 'YouTube Shorts'],
        }))
        .filter((f) => f.name.length > 0)
    : [];

  const aiAvoidTerms = Array.isArray(parsed.avoidTerms)
    ? parsed.avoidTerms.map((t) => cleanShort(t, 40).toLowerCase()).filter(Boolean).slice(0, 10)
    : [];
  const combinedAvoidTerms = Array.from(
    new Set([...aiAvoidTerms, ...formatRules.avoidTerms]),
  ).slice(0, 32);

  const blueprint: TrendBlueprint = {
    query,
    formatId: effectiveFormat,
    wantPrompt: wantPrompt || undefined,
    avoidPrompt: avoidPrompt || undefined,
    trendSummary: cleanShort(parsed.trendSummary, 280) || formatRules.description,
    genericWarning:
      cleanShort(parsed.genericWarning, 200) || formatRules.strictGateHint,
    trendFormats,
    searchQueries,
    mustIncludeTerms: Array.isArray(parsed.mustIncludeTerms)
      ? parsed.mustIncludeTerms.map((t) => cleanShort(t, 40).toLowerCase()).filter(Boolean).slice(0, 10)
      : [],
    avoidTerms: combinedAvoidTerms,
    citations,
    provider: struct.provider,
    model: struct.model,
    generatedAt: new Date().toISOString(),
    aiWarning,
  };

  setCachedBlueprint(key, blueprint);
  return blueprint;
}

/**
 * Semantic AI reranker & strict intent gate over the scraped 30s+ video pool.
 * Rejects off-topic junk (e.g., unrelated cartoons or ads) and lifts exact trending Reels/Shorts formats to the top.
 */
export async function rerankVideosWithAI(params: {
  videos: PinSearchResult[];
  query: string;
  formatId?: ContentFormatId;
  wantPrompt?: string;
  avoidPrompt?: string;
  language?: ChannelLanguage;
  contentMode?: ChannelContentMode;
  examples?: ChannelExample[];
  blockedCreators?: string[];
  blueprint?: TrendBlueprint | null;
  strictMatch?: boolean;
  provider?: AIProviderChoice;
  learnedInsights?: ChannelLearnedInsights;
}): Promise<{
  kept: PinSearchResult[];
  dropped: PinSearchResult[];
  aiRerankUsed: boolean;
  warning?: string;
}> {
  const { videos, query, blueprint } = params;
  const strictMatch = params.strictMatch !== false;
  if (videos.length === 0) {
    return { kept: [], dropped: [], aiRerankUsed: false };
  }

  const effectiveFormat = blueprint?.formatId ?? resolveEffectiveFormat(query, params.formatId ?? 'auto');
  const formatRules = getFormatRules(effectiveFormat, query);

  const userAvoidList = (params.avoidPrompt ?? '')
    .split(/[,;\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3);
  const allAvoidTerms = Array.from(
    new Set([...(blueprint?.avoidTerms ?? []), ...formatRules.avoidTerms, ...userAvoidList]),
  );

  // Deterministic pre-gate: always strip blocked creators, prompt-seller spam, gameplay/trolling (in story mode), and real recipes (in AI talking food mode)
  const deterministicDropped: PinSearchResult[] = [];
  const eligible: PinSearchResult[] = [];
  for (const v of videos) {
    const check = matchesBlockedRule(v, {
      avoidTerms: allAvoidTerms,
      blockedCreators: params.blockedCreators,
    });
    if (strictMatch && check.blocked) {
      deterministicDropped.push({
        ...v,
        trendMatchScore: 10,
        combinedScore: 10,
        matchedTrend: 'Blocked by Format Rule',
        trendReason: check.reason,
        trendKeep: false,
        trendEvaluatedBy: 'heuristic',
      });
    } else {
      eligible.push(v);
    }
  }

  if (eligible.length === 0) {
    return { kept: [], dropped: deterministicDropped, aiRerankUsed: false };
  }

  const fallbackParams = {
    userQuery: query,
    mustIncludeTerms: blueprint?.mustIncludeTerms ?? [],
    avoidTerms: allAvoidTerms,
  };

  // Evaluate up to 16 best-pre-scored eligible candidates in parallel micro-batches of 8
  // so Gemini Flash Lite finishes quickly without timing out on a giant JSON output.
  const topEligible = eligible.slice(0, 16);
  const chunks: PinSearchResult[][] = [];
  for (let i = 0; i < topEligible.length; i += 8) {
    chunks.push(topEligible.slice(i, i + 8));
  }

  const trendNames = (blueprint?.trendFormats ?? []).map((f) => f.name).join(', ');
  const channelContext = buildExampleContextPrompt({
    examples: params.examples,
    contentMode: params.contentMode,
    language: params.language,
  });
  const learnedPrompt = formatLearnedInsightsPrompt(params.learnedInsights);

  const evalSchema = {
    type: 'object',
    properties: {
      evaluations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            trendMatchScore: { type: 'integer' },
            keep: { type: 'boolean' },
            matchedTrend: { type: 'string' },
            aiReason: { type: 'string' },
          },
          required: ['id', 'trendMatchScore', 'keep', 'matchedTrend', 'aiReason'],
        },
      },
    },
    required: ['evaluations'],
  };

  type EvalItem = {
    id: string;
    trendMatchScore: number;
    keep: boolean;
    matchedTrend?: string;
    aiReason?: string;
  };

  const settled = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const compact = chunk.map((v) => ({
        id: v.id,
        title: (v.title || '').slice(0, 90),
        desc: (v.description || '').slice(0, 100),
        tags: (v.visualTags || []).slice(0, 6),
        durSec: v.durationSec ?? 0,
        rx: v.reactions ?? 0,
      }));
      const result = await runAI({
        provider: params.provider ?? 'auto',
        preferLite: true,
        thinkingLevel: 'minimal',
        timeoutMs: 20_000,
        system:
          'You are a fast, strict short-form video curator for Instagram Reels, TikTok, and YouTube Shorts across English and Hindi/Hinglish. Judge whether each video genuinely matches the user search topic and format lock. Keep reasons ultra-short (max 10 words). Reject gameplay/facecam in Story mode, real recipes in AI Talking Food mode, and spam/ads. Return strict JSON.',
        prompt: `Search: "${query}"
Format: ${formatRules.label}${formatRules.wantGuidance ? ` — ${formatRules.wantGuidance.slice(0, 180)}` : ''}
${params.wantPrompt ? `WANT: "${params.wantPrompt}"` : ''}
${params.avoidPrompt ? `AVOID: "${params.avoidPrompt}"` : ''}
${channelContext ? `CHANNEL:\n${channelContext.slice(0, 420)}` : ''}
${learnedPrompt ? `${learnedPrompt}` : ''}
${trendNames ? `Trends: ${trendNames}` : ''}
${blueprint?.mustIncludeTerms?.length ? `Boost: ${blueprint.mustIncludeTerms.slice(0, 8).join(', ')}` : ''}

Score EVERY id (0-100), keep (boolean), matchedTrend (2-4 words), aiReason (max 10 words):
${JSON.stringify(compact)}`,
        jsonSchema: evalSchema,
      });
      const parsed = extractJsonObject<{ evaluations?: EvalItem[] }>(result.text);
      return Array.isArray(parsed.evaluations) ? parsed.evaluations : [];
    }),
  );

  const combinedEvals: EvalItem[] = [];
  let failedChunks = 0;
  for (const s of settled) {
    if (s.status === 'fulfilled') combinedEvals.push(...s.value);
    else failedChunks++;
  }

  const { kept, dropped, aiAppliedCount } = applyTrendEvaluations(
    eligible,
    combinedEvals,
    fallbackParams,
    strictMatch,
  );

  return {
    kept,
    dropped: [...deterministicDropped, ...dropped],
    aiRerankUsed: aiAppliedCount > 0,
    warning:
      aiAppliedCount === 0
        ? 'AI ranking timed out — showing results ranked by live trend signals.'
        : failedChunks > 0
          ? 'Partial AI ranking completed; remaining clips ranked by live trend signals.'
          : undefined,
  };
}

/**
 * Generates fresh, never-before-tried RELATED search queries for Wave 2/3/4+ expansion
 * when a channel has already uploaded 10-20+ videos and needs an endless stream of new reels.
 */
export async function generateRelatedQueriesAI(params: {
  query: string;
  seedTitles?: string[];
  triedQueries?: string[];
  language?: ChannelLanguage;
  wave?: number;
  provider?: AIProviderChoice;
  maxCount?: number;
}): Promise<string[]> {
  const maxCount = Math.min(Math.max(params.maxCount ?? 6, 2), 10);
  const { buildRelatedExpansionQueries } = await import('../src/utils/relatedExpansion.ts');
  const heuristic = buildRelatedExpansionQueries({
    query: params.query,
    seedTitles: params.seedTitles,
    triedQueries: params.triedQueries,
    language: params.language,
    wave: params.wave ?? 2,
    maxCount,
  });

  const triedSet = new Set(
    (params.triedQueries ?? []).map((q) => q.toLowerCase().replace(/\s+/g, ' ').trim()),
  );
  triedSet.add(params.query.toLowerCase().replace(/\s+/g, ' ').trim());

  try {
    const res = await runAI({
      provider: params.provider ?? 'auto',
      preferLite: true,
      thinkingLevel: 'minimal',
      timeoutMs: 12_000,
      system:
        'You expand a creator channel into fresh, related short-form video search angles on Pinterest (reposted from Instagram Reels, YouTube Shorts, TikTok). Return 6 SHORT queries (2-5 words each) that are closely related in vibe/character/story format to the topic and previously uploaded winners, WITHOUT repeating any already-tried queries. Output strictly valid JSON.',
      prompt: `Core topic: "${params.query}"
Language vibe: ${params.language ?? 'mixed'}
Discovery wave: ${params.wave ?? 2}
Recently uploaded / winning titles (find MORE like these!):
${(params.seedTitles ?? []).slice(0, 8).map((t, i) => `${i + 1}. ${t}`).join('\n') || '(none)'}

DO NOT repeat any of these already-tried queries:
${Array.from(triedSet).slice(0, 30).join(' | ')}

Return fresh related 2-5 word search angles that KEEP the core subject/franchise "${params.query.split(/\s+/)[0]}" or its direct universe (same character, emotional twists, part 1 stories, rescue arcs, similar formats). NEVER jump to unrelated franchises, unrelated cartoons, or food/craft topics.`,
      jsonSchema: {
        type: 'object',
        properties: {
          queries: { type: 'array', items: { type: 'string' } },
        },
        required: ['queries'],
      },
    });
    const parsed = extractJsonObject<{ queries?: string[] }>(res.text);
    const aiQueries = normalizeQueryList(parsed.queries ?? [], params.query, maxCount).filter(
      (q) => !triedSet.has(q.toLowerCase().replace(/\s+/g, ' ').trim()),
    );
    return mergeUniqueQueries(aiQueries, heuristic, maxCount);
  } catch {
    return heuristic;
  }
}

