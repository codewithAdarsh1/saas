import type { ChannelLanguage, ChannelProfile } from '../types/studio.ts';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'your', 'our', 'his', 'her',
  'are', 'was', 'were', 'not', 'but', 'you', 'all', 'can', 'had', 'have', 'has',
  'part', 'pt', 'episode', 'ep', 'chapter', 'ch', 'video', 'videos', 'reel', 'reels',
  'short', 'shorts', 'clip', 'clips', 'full', 'new', 'best', 'idea', 'ideas', 'speak',
  'in', 'on', 'at', 'of', 'to', 'by', 'is', 'it', 'as', 'or', 'an', 'no', 'yes',
  'ai', '3d', 'hd', '4k', 'viral', 'trending', 'fyp', 'tiktok', 'instagram', 'youtube',
  'created', 'made', 'follow', 'subscribe', 'like', 'share', 'watch', 'comment',
  'story', 'stories', 'pov', 'sad', 'emotional', 'funny', 'hindi', 'hinglish',
  'kiya', 'kya', 'hai', 'hain', 'nahi', 'nahin', 'mein', 'aur', 'wala', 'wali',
  'wale', 'bhi', 'yeh', 'woh', 'tha', 'thi', 'the', 'kar', 'karo', 'karta', 'karti',
  'dekh', 'dekho', 'bahut', 'jab', 'tab', 'kaise', 'kuch', 'koi', 'sab', 'apna',
  'mera', 'tera', 'uske', 'iska', 'uska', 'bhukhad', 'motu', 'bhai', 'yaar', 'dost',
]);

const WAVE_TEMPLATES: Record<string, string[][]> = {
  // Wave 2: broad story/emotion angles
  default: [
    ['{kw} 3d animation story', '{kw} emotional short', '{kw} cartoon story part 1', '{kw} cinematic ai reel', '{kw} animated pov story', '{kw} funny twist short'],
    ['{kw} mini story series', '{kw} transformation animation', '{kw} dramatic rescue short', '{kw} cute 3d cartoon', '{kw} moral story reel', '{kw} village drama ai'],
    ['{kw} epic battle animation', '{kw} friendship story 3d', '{kw} sad ending cartoon', '{kw} unexpected twist reel', '{kw} story hindi ai', '{kw} superhero rescue 3d'],
  ],
  hinglish: [
    ['{kw} hindi ai story', '{kw} 3d cartoon hindi', '{kw} emotional story reel', '{kw} comedy video ai', '{kw} love story animation', '{kw} desi village story'],
    ['{kw} funny cartoon short', '{kw} moral story hindi', '{kw} talking 3d video', '{kw} part 1 hindi reel', '{kw} drama shorts ai', '{kw} transformation hindi'],
    ['{kw} cute animation hindi', '{kw} twist story reel', '{kw} desi parody ai', '{kw} emotional hindi short', '{kw} cartoon kahani ai', '{kw} family story 3d'],
  ],
};

function cleanToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[#@]\S+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTopicKeywords(texts: string[], maxKeywords = 8): string[] {
  const counts = new Map<string, { count: number; firstIdx: number }>();
  let seq = 0;
  for (const text of texts) {
    const cleaned = cleanToken(text || '');
    if (!cleaned) continue;
    const seenInText = new Set<string>();
    for (const token of cleaned.split(' ')) {
      if (token.length < 3 || /^\d+$/.test(token) || STOP_WORDS.has(token)) continue;
      if (seenInText.has(token)) continue;
      seenInText.add(token);
      const prev = counts.get(token);
      if (prev) prev.count += 1;
      else counts.set(token, { count: 1, firstIdx: seq++ });
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1].count - a[1].count || a[1].firstIdx - b[1].firstIdx)
    .slice(0, maxKeywords)
    .map(([word]) => word);
}

/**
 * Only apply a channel's saved "Always hunt for / Always block" prompts when the user's
 * current search actually matches the channel's niche (prevents Hulk prompts from choking
 * an unrelated search like "Vegetable speak").
 */
export function shouldApplyChannelPrompts(currentQuery: string, channelNicheQuery: string): boolean {
  const qNorm = cleanToken(currentQuery);
  const nNorm = cleanToken(channelNicheQuery);
  if (!qNorm || !nNorm) return true;
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  const nTokens = nNorm.split(' ').filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  if (qTokens.length === 0 || nTokens.length === 0) return true;
  const nSet = new Set(nTokens);
  return qTokens.some((t) => nSet.has(t) || nTokens.some((n) => n.includes(t) || t.includes(n)));
}

/**
 * Picks a smart zero-prompt search query for a channel based on its niche or most recently
 * uploaded/queued videos so the user never has to type prompts to keep finding fresh reels.
 */
export function buildChannelSeedQuery(
  channel: Pick<ChannelProfile, 'nicheQuery' | 'name' | 'examples' | 'usedVideos'>,
): string {
  const niche = (channel.nicheQuery || '').trim();
  if (niche) return niche;
  const recentTitle = channel.usedVideos?.[0]?.title || channel.examples?.[0]?.title || '';
  const kws = extractTopicKeywords([recentTitle], 3);
  if (kws.length > 0) return kws.join(' ');
  return (channel.name || 'trending story shorts').trim();
}

/**
 * Generates fresh, never-before-tried related Pinterest video search queries for Wave 2, 3, 4+
 * so a channel never runs out of videos even after uploading 20, 50, or 100+ reels.
 */
export function buildRelatedExpansionQueries(params: {
  query: string;
  seedTitles?: string[];
  triedQueries?: string[];
  language?: ChannelLanguage;
  wave?: number;
  maxCount?: number;
}): string[] {
  const maxCount = Math.min(Math.max(params.maxCount ?? 6, 1), 12);
  const waveIdx = Math.max(0, (params.wave ?? 2) - 2);
  const triedSet = new Set(
    (params.triedQueries ?? []).map((q) => q.toLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean),
  );
  triedSet.add(params.query.toLowerCase().replace(/\s+/g, ' ').trim());

  const coreKeywords = extractTopicKeywords([params.query], 3);
  const relatedKeywords = extractTopicKeywords(
    [...(params.seedTitles ?? []).slice(0, 12)],
    6,
  ).filter((k) => !coreKeywords.includes(k));

  const primary = coreKeywords.slice(0, 2).join(' ') || cleanToken(params.query).slice(0, 24) || 'ai story';
  // Keep template expansion tightly anchored to the user's CORE subject so Wave 2+ never drifts into unrelated crafts/topics
  const keywordPool = Array.from(
    new Set([
      primary,
      ...coreKeywords.slice(0, 2),
    ]),
  ).filter(Boolean);

  const isDesi = params.language === 'hindi' || params.language === 'hinglish';
  const banks = isDesi ? WAVE_TEMPLATES.hinglish : WAVE_TEMPLATES.default;

  const candidates: string[] = [];

  // 1. Add cross-pollinated pairs that ALWAYS keep the core subject word anchored
  for (const rel of relatedKeywords.slice(0, 2)) {
    candidates.push(`${primary} ${rel}`.trim());
  }

  // 2. Rotate through wave template banks anchored on the core topic
  for (let bOffset = 0; bOffset < banks.length; bOffset++) {
    const bank = banks[(waveIdx + bOffset) % banks.length];
    for (const kw of keywordPool) {
      for (const tpl of bank) {
        candidates.push(tpl.replace('{kw}', kw).replace(/\s+/g, ' ').trim());
      }
    }
  }

  // 3. Niche-specific endless synonym expansion (Hulk / superhero / food / veggie / roblox)
  const lowerAll = `${params.query} ${(params.seedTitles ?? []).join(' ')}`.toLowerCase();
  if (/\bhulk\b|\bsuperhero\b|\bavenger\b|\bhero\b/.test(lowerAll)) {
    candidates.push(
      'giant green superhero ai story',
      'hulk saves baby animation',
      'avengers emotional 3d short',
      'superhero rescue cartoon ai',
      'baby hulk story animation',
      'spiderman hulk teamwork 3d',
      'iron man hulk emotional reel',
      'hulk village protector ai',
    );
  }
  if (/\bvegetable\b|\bveggie\b|\bpani puri\b|\baloo\b|\bbhindi\b|\bfruit\b|\bfood\b/.test(lowerAll)) {
    candidates.push(
      'talking fruits 3d story ai',
      'talking vegetables funny reel',
      'fruit love story cartoon',
      'aloo tamatar story animation',
      'desi food talking cartoon',
      'cute vegetable village drama',
      'miniature food story 3d',
      'street food cartoon animation',
    );
  }
  if (/\broblox\b/.test(lowerAll)) {
    candidates.push(
      'in this town everyone roblox',
      'roblox my power says story',
      'roblox countdown story part 1',
      'roblox scary story animation',
      'roblox brookhaven story pov',
      'roblox sad story animation',
    );
  }

  const out: string[] = [];
  for (const raw of candidates) {
    const norm = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!norm || norm.length < 4 || triedSet.has(norm)) continue;
    triedSet.add(norm);
    out.push(norm.slice(0, 64));
    if (out.length >= maxCount) break;
  }
  return out;
}
