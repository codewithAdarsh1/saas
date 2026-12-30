import type { PinSearchResult } from '../types/studio';

export interface SeriesPartInfo {
  isSeriesPart: boolean;
  partNumber?: number;
  totalParts?: number;
  seriesBaseTitle?: string;
  seriesKey?: string;
  rawMarker?: string;
}

export type SeriesFilterMode = 'all' | 'part1_or_standalone' | 'series_only';

const ROMAN_MAP: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
};

function parsePartToken(raw: string): number | undefined {
  const lower = raw.toLowerCase().trim();
  if (/^\d+$/.test(lower)) {
    const num = Number(lower);
    if (num >= 1 && num <= 50) return num;
    return undefined;
  }
  return ROMAN_MAP[lower];
}

function singularizeToken(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(word) && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1);
  return word;
}

function stripTitleNoise(raw: string): string {
  return raw
    .replace(/[#@]\S+/g, ' ')
    .replace(/\b(?:created\s+with|made\s+with|follow\s+for\s+more|subscribe\s+for|comment\s+for|dm\s+for|watch\s+till\s+end|link\s+in\s+bio)\b[\s\S]*/i, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractQuotedSeriesTitle(raw: string): string | null {
  const m = raw.match(/["'“”‘’]([^"'“”‘’]{3,48})["'“”‘’]/);
  if (!m) return null;
  const inner = cleanBaseTitle(stripTitleNoise(m[1]));
  return inner.length >= 3 ? inner : null;
}

function normalizeSeriesKey(raw: string): string {
  const cleaned = stripTitleNoise(raw)
    .toLowerCase()
    .replace(/["'“”‘’]/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\b(?:roblox|story|stories|short|shorts|reel|reels|tiktok|fyp|viral|animation|animated|pov|cartoon|ai|aifruits|video|videos|full|new)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned
    .split(' ')
    .filter((t) => t.length >= 2)
    .map(singularizeToken);
  return tokens.join(' ').slice(0, 60).trim();
}

function cleanBaseTitle(raw: string): string {
  return stripTitleNoise(raw)
    .replace(/["'“”‘’]+/g, '')
    .replace(/[\s.,|:;\-—–()[\]{}]+$/g, '')
    .replace(/^[\s.,|:;\-—–()[\]{}]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

const PART_PATTERNS: RegExp[] = [
  // Parenthesized e.g. "(Countdown, Part 2)" or "(Pt. 2/3)"
  /\(([^()]{2,50}?)[,\s—–-]+(?:part|pt\.?|episode|ep\.?|chapter|ch\.?)\s*([0-9]{1,2}|i{1,3}|iv|vi{0,3}|ix|x)(?:\s*(?:\/|of)\s*([0-9]{1,2}))?\s*\)/i,
  // Standard "Part 2", "PART 1.", "Pt.2", "Episode 3", "Part 2 of 5", "Pt 1/3", "Part-2"
  /(?:^|[\s.,;:!\-—–_(\["'“‘])(?:part|pt\.?|episode|ep\.?|chapter|ch\.?)[\s.:#\-–—]*([0-9]{1,2}|i{1,3}|iv|vi{0,3}|ix|x)(?:\s*(?:\/|of)\s*([0-9]{1,2}))?(?=$|[\s.,;:!?\-—–_)\]"'”’])/i,
  // Trailing hash episode e.g. "Town Secret #2" (avoid #fyp / #100 / hashtags)
  /\s#\s*([1-9])\s*$/,
];

/**
 * Detects whether a video belongs to a multi-part series (Part 1, Part 2, Pt. 3, Episode 2, etc.)
 * without falsely flagging durations ("30s"), resolutions ("1080p"), years ("2026"), or hashtags.
 */
export function detectSeriesPart(title: string, description = ''): SeriesPartInfo {
  const sources = [title || '', description || ''];
  for (const src of sources) {
    if (!src.trim()) continue;

    // 1. Check parenthesized named series first: e.g. "(Countdown, Part 2)"
    const paren = src.match(PART_PATTERNS[0]);
    if (paren) {
      const partNumber = parsePartToken(paren[2]);
      if (partNumber !== undefined) {
        const totalParts = paren[3] ? parsePartToken(paren[3]) : undefined;
        const base = cleanBaseTitle(paren[1]);
        const key = normalizeSeriesKey(base);
        if (base.length >= 2 && key.length >= 2) {
          return {
            isSeriesPart: true,
            partNumber,
            totalParts: totalParts && totalParts >= partNumber ? totalParts : undefined,
            seriesBaseTitle: base,
            seriesKey: key,
            rawMarker: paren[0].trim(),
          };
        }
      }
    }

    // 2. Standard Part / Pt / Ep marker (handles "PART 1.", "Part-2", trailing punctuation)
    const std = src.match(PART_PATTERNS[1]);
    if (std && std.index !== undefined) {
      const partNumber = parsePartToken(std[1]);
      if (partNumber !== undefined) {
        const totalParts = std[2] ? parsePartToken(std[2]) : undefined;
        const beforeRaw = src.slice(0, std.index);
        const afterRaw = src.slice(std.index + std[0].length);
        // Prefer quoted series title if present (e.g. `"FRUITS STORY" It's love or no? PART 2` -> "FRUITS STORY")
        const quoted = extractQuotedSeriesTitle(beforeRaw) || extractQuotedSeriesTitle(afterRaw);
        const before = cleanBaseTitle(beforeRaw);
        const after = cleanBaseTitle(afterRaw);
        const candidateBase =
          quoted || (before.length >= 4 ? before : after.length >= 4 ? after : before || after);
        const key = normalizeSeriesKey(candidateBase);
        return {
          isSeriesPart: true,
          partNumber,
          totalParts: totalParts && totalParts >= partNumber ? totalParts : undefined,
          seriesBaseTitle: candidateBase || undefined,
          seriesKey: key || undefined,
          rawMarker: std[0].trim(),
        };
      }
    }

    // 3. Trailing "#2" style numbering
    const hash = src.match(PART_PATTERNS[2]);
    if (hash && hash.index !== undefined) {
      const partNumber = parsePartToken(hash[1]);
      if (partNumber !== undefined) {
        const before = cleanBaseTitle(src.slice(0, hash.index));
        const key = normalizeSeriesKey(before);
        if (before.length >= 4 && key.length >= 3) {
          return {
            isSeriesPart: true,
            partNumber,
            seriesBaseTitle: before,
            seriesKey: key,
            rawMarker: hash[0].trim(),
          };
        }
      }
    }
  }
  return { isSeriesPart: false };
}

function seriesKeysAreSameSeries(keyA?: string, keyB?: string, creatorA?: string, creatorB?: string): boolean {
  const cA = (creatorA || '').toLowerCase().trim();
  const cB = (creatorB || '').toLowerCase().trim();
  const a = (keyA || '').trim();
  const b = (keyB || '').trim();
  if (!a || !b) return Boolean(cA && cB && cA === cB);
  if (a === b) return true;
  // Exact normalized stem match on short titles like "fruit" vs "fruit love or no"
  const tokA = a.split(/\s+/).filter((t) => t.length >= 3);
  const tokB = b.split(/\s+/).filter((t) => t.length >= 3);
  if (tokA.length === 0 || tokB.length === 0) return false;
  const setB = new Set(tokB);
  const overlap = tokA.filter((t) => setB.has(t)).length;
  if (cA && cB && cA === cB && overlap >= 1) return true;
  // One key's primary phrase is completely contained in the other (e.g. "fruit" inside "fruit love or no")
  const shorter = tokA.length <= tokB.length ? tokA : tokB;
  const longerSet = tokA.length <= tokB.length ? setB : new Set(tokA);
  if (shorter.length === 1 && shorter[0].length >= 4 && longerSet.has(shorter[0])) {
    return true;
  }
  return overlap >= Math.min(2, shorter.length) && overlap >= 2;
}

/**
 * Annotates every video with series part metadata and flags when a Part 2+ appears
 * without its matching Part 1 in the current batch (matching singular/plural & quoted subtitles).
 */
export function annotateSeriesMetadata(videos: PinSearchResult[]): {
  videos: PinSearchResult[];
  seriesDetectedCount: number;
} {
  const detected = videos.map((v) => ({
    video: v,
    info: detectSeriesPart(v.title || '', v.description || ''),
  }));

  const part1Entries = detected.filter((d) => d.info.isSeriesPart && d.info.partNumber === 1);

  let seriesDetectedCount = 0;
  const annotated = detected.map(({ video, info }) => {
    if (!info.isSeriesPart || info.partNumber === undefined) {
      // Clear stale series fields if none detected
      return video;
    }
    seriesDetectedCount++;
    const hasMatchingPart1 =
      info.partNumber === 1 ||
      part1Entries.some((p1) =>
        seriesKeysAreSameSeries(info.seriesKey, p1.info.seriesKey, video.creator, p1.video.creator),
      );
    const hasMissingPart1 = info.partNumber > 1 && !hasMatchingPart1;
    // Count how many distinct parts for this series are present right here in the batch
    const matchingParts = detected.filter(
      (other) =>
        other.info.isSeriesPart &&
        seriesKeysAreSameSeries(info.seriesKey, other.info.seriesKey, video.creator, other.video.creator),
    );
    const uniquePartNums = new Set(matchingParts.map((m) => m.info.partNumber).filter((n): n is number => n !== undefined));
    return {
      ...video,
      seriesPartNumber: info.partNumber,
      seriesTotalParts: info.totalParts ?? (uniquePartNums.size >= 2 ? Math.max(...uniquePartNums) : undefined),
      seriesBaseTitle: info.seriesBaseTitle,
      seriesKey: info.seriesKey,
      hasMissingPart1,
    };
  });

  return { videos: annotated, seriesDetectedCount };
}

export function filterBySeriesMode(videos: PinSearchResult[], mode: SeriesFilterMode): PinSearchResult[] {
  if (mode === 'part1_or_standalone') {
    return videos.filter((v) => !v.seriesPartNumber || v.seriesPartNumber === 1);
  }
  if (mode === 'series_only') {
    return videos.filter((v) => v.seriesPartNumber !== undefined);
  }
  return videos;
}

/**
 * Builds targeted Pinterest video queries to hunt down missing Part 1 / Part 2 / Part 3 episodes.
 */
export function buildSeriesLookupQueries(
  video: Pick<PinSearchResult, 'title' | 'seriesBaseTitle' | 'seriesPartNumber' | 'matchedQuery'>,
  topicHint = '',
): string[] {
  const base = cleanBaseTitle(video.seriesBaseTitle || video.title || '')
    .replace(/\b(?:part|pt\.?|ep\.?|episode)\s*\d+\b/gi, '')
    .trim();
  if (!base) return [];
  const hint = topicHint.trim().split(/\s+/)[0] || '';
  const queries: string[] = [];
  const currentPart = video.seriesPartNumber ?? 1;
  const targetParts = [1, 2, 3].filter((p) => p !== currentPart);
  for (const p of targetParts) {
    queries.push(`${base} part ${p}`.trim().slice(0, 90));
  }
  if (hint && !base.toLowerCase().includes(hint.toLowerCase())) {
    queries.push(`${base} ${hint} part 1`.trim().slice(0, 90));
  }
  queries.push(base.slice(0, 90));
  return Array.from(new Set(queries)).slice(0, 4);
}

const SERIES_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'your', 'our', 'his', 'her',
  'part', 'pt', 'episode', 'ep', 'chapter', 'ch', 'story', 'video', 'clip', 'new', 'when',
]);

/**
 * Strictly decides whether a candidate pin truly belongs to the same multi-part series
 * as the seed video, preventing short ambiguous titles like "The Bell" from matching
 * unrelated songs or videos (e.g. Metallica / Carol of the Bells).
 */
export function isSeriesEpisodeMatch(
  seed: Pick<PinSearchResult, 'id' | 'creator' | 'seriesKey' | 'seriesBaseTitle'>,
  candidate: Pick<PinSearchResult, 'id' | 'creator' | 'seriesKey' | 'seriesBaseTitle' | 'seriesPartNumber' | 'title' | 'description'>,
  topicHint = '',
): boolean {
  if (candidate.id === seed.id) return true;

  const seedCreator = (seed.creator || '').toLowerCase().trim();
  const itemCreator = (candidate.creator || '').toLowerCase().trim();
  const sameCreator = Boolean(seedCreator && itemCreator && seedCreator === itemCreator);

  const seedKey = (seed.seriesKey || '').toLowerCase().trim();
  const itemKey = (candidate.seriesKey || '').toLowerCase().trim();
  const keyTokens = seedKey
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !SERIES_STOPWORDS.has(t));

  const hay = `${candidate.title || ''} ${candidate.description || ''} ${candidate.seriesBaseTitle || ''}`.toLowerCase();
  const tokenHits = keyTokens.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(hay)).length;

  const hintToken = topicHint
    .toLowerCase()
    .split(/\s+/)
    .find((t) => t.length >= 3 && !SERIES_STOPWORDS.has(t));
  const hasHintMatch = !hintToken || hay.includes(hintToken);

  if (sameCreator) {
    if (keyTokens.length === 0) return true;
    return tokenHits >= 1 || candidate.seriesPartNumber !== undefined;
  }

  // Without same creator, require strong series evidence (including singular/plural stem matches)
  if (!seedKey || keyTokens.length === 0) return false;

  if (itemKey && seriesKeysAreSameSeries(seedKey, itemKey, seed.creator, candidate.creator)) {
    // Exact or stem-linked match; for 1-word ambiguous keys like "bell", still require topic hint match
    return keyTokens.length >= 2 || hasHintMatch || (candidate.seriesPartNumber !== undefined && keyTokens[0].length >= 5);
  }

  if (keyTokens.length >= 2 && tokenHits >= 2 && hasHintMatch) {
    return true;
  }

  return false;
}

