import type {
  ChannelContentMode,
  ChannelExample,
  ChannelLanguage,
  ChannelProfile,
  PinSearchResult,
  QueueItem,
  UsedVideoRecord,
} from '../types/studio';

export const MAX_USED_VIDEOS_PER_CHANNEL = 500;

export const MAX_CHANNEL_EXAMPLES = 10;

export const LANGUAGE_OPTIONS: Array<{ id: ChannelLanguage; label: string }> = [
  { id: 'english', label: 'English' },
  { id: 'hinglish', label: 'Hinglish (Hindi + English)' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'spanish', label: 'Spanish' },
  { id: 'portuguese', label: 'Portuguese' },
  { id: 'mixed', label: 'Mixed Languages' },
];

export const WATERMARK_POSITION_OPTIONS: Array<{ id: 'bottom-left' | 'bottom-center' | 'bottom-right'; label: string }> = [
  { id: 'bottom-left', label: 'Bottom Left' },
  { id: 'bottom-center', label: 'Bottom Center' },
  { id: 'bottom-right', label: 'Bottom Right' },
];

export function sanitizeWatermarkText(raw: string): string {
  return raw
    .replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 36);
}

export function normalizePostingTimes(rawTimes: string[]): string[] {
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const t of rawTimes) {
    const trimmed = t.trim();
    const match = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!match) continue;
    const formatted = `${match[1].padStart(2, '0')}:${match[2]}`;
    if (seen.has(formatted)) continue;
    seen.add(formatted);
    valid.push(formatted);
  }
  valid.sort();
  return valid.length > 0 ? valid.slice(0, 5) : ['18:00', '21:00'];
}

export function buildScheduleSlots(
  count: number,
  postingTimes: string[],
  startDate = new Date(),
): string[] {
  const times = normalizePostingTimes(postingTimes);
  const slots: string[] = [];
  const base = new Date(startDate.getTime());
  base.setSeconds(0, 0);

  let dayOffset = 0;
  let safety = 0;
  while (slots.length < count && safety < 365) {
    safety++;
    for (const timeStr of times) {
      if (slots.length >= count) break;
      const [hh, mm] = timeStr.split(':').map(Number);
      const slot = new Date(base.getTime());
      slot.setDate(base.getDate() + dayOffset);
      slot.setHours(hh, mm, 0, 0);
      // Skip times already passed today (+15 min buffer)
      if (slot.getTime() <= startDate.getTime() + 15 * 60 * 1000) continue;
      const yyyy = slot.getFullYear();
      const mo = String(slot.getMonth() + 1).padStart(2, '0');
      const dd = String(slot.getDate()).padStart(2, '0');
      const hr = String(slot.getHours()).padStart(2, '0');
      const mn = String(slot.getMinutes()).padStart(2, '0');
      slots.push(`${yyyy}-${mo}-${dd}T${hr}:${mn}`);
    }
    dayOffset++;
  }
  return slots;
}

export function addChannelExample(
  existing: ChannelExample[],
  candidate: Omit<ChannelExample, 'id' | 'addedAt'>,
): ChannelExample[] {
  const title = candidate.title.replace(/\s+/g, ' ').trim().slice(0, 140);
  if (!title) return existing;
  const key = title.toLowerCase();
  if (existing.some((e) => e.title.toLowerCase() === key)) return existing;
  const next: ChannelExample = {
    id: `ex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    description: candidate.description?.trim().slice(0, 220) || undefined,
    sourceUrl: candidate.sourceUrl?.trim() || undefined,
    addedAt: new Date().toISOString(),
  };
  return [next, ...existing].slice(0, MAX_CHANNEL_EXAMPLES);
}

export function buildExampleContextPrompt(params: {
  examples?: ChannelExample[];
  contentMode?: ChannelContentMode;
  language?: ChannelLanguage;
}): string {
  const parts: string[] = [];
  if (params.language && params.language !== 'mixed') {
    const labelMap: Record<ChannelLanguage, string> = {
      english: 'English',
      hinglish: 'Hinglish (Roman Hindi mixed with English, e.g., "thele wali pani puri vs hotel wali pani puri")',
      hindi: 'Hindi (Devanagari or natural Hindi phrasing)',
      spanish: 'Spanish',
      portuguese: 'Portuguese',
      mixed: 'Mixed languages',
    };
    parts.push(`Target language: ${labelMap[params.language]}.`);
  }
  if (params.contentMode === 'dedicated') {
    parts.push('Channel mode: DEDICATED (ONLY pull/write for this single exact format & vibe; reject anything off-style).');
  } else if (params.contentMode === 'mixed') {
    parts.push('Channel mode: MIXED (allow complementary engaging sub-formats while staying in high-retention reels).');
  }
  const exList = (params.examples || []).slice(0, MAX_CHANNEL_EXAMPLES);
  if (exList.length > 0) {
    const lines = exList.map(
      (ex, i) =>
        `${i + 1}. "${ex.title.slice(0, 120)}"${ex.description ? ` — ${ex.description.slice(0, 120)}` : ''}`,
    );
    parts.push(`Reference winning example reels (${exList.length}/${MAX_CHANNEL_EXAMPLES}) — match THIS exact tone, pacing, hook style, and audience:\n${lines.join('\n')}`);
  }
  return parts.join('\n');
}

export function filterQueueByChannel(queue: QueueItem[], channelId: string | 'all'): QueueItem[] {
  if (channelId === 'all') return queue;
  return queue.filter((item) => !item.channelId || item.channelId === channelId);
}

/**
 * Generates stable, collision-resistant fingerprints for any video across ID,
 * Pinterest pin URL, media stream path, and normalized title so the same video
 * never slips back into search results after being queued, downloaded, or posted.
 */
export function getVideoFingerprints(input: {
  id?: string;
  pinUrl?: string;
  sourceUrl?: string;
  videoUrl?: string;
  streamUrl?: string;
  title?: string;
}): string[] {
  const keys = new Set<string>();
  const rawId = (input.id || '').trim();
  if (rawId && !rawId.startsWith('q_') && !rawId.startsWith('qs_')) {
    keys.add(`id:${rawId}`);
  }
  const pageUrl = input.pinUrl || input.sourceUrl || '';
  const pinMatch = pageUrl.match(/\/pin\/(\d{6,})/);
  if (pinMatch) {
    keys.add(`pin:${pinMatch[1]}`);
  }
  const mediaUrl = input.videoUrl || input.streamUrl || '';
  if (mediaUrl) {
    try {
      const u = new URL(mediaUrl);
      // Strip extension so .m3u8 and .mp4 variants of the same video share one key
      const cleanPath = u.pathname
        .toLowerCase()
        .replace(/\/videos\/(?:mc|iht)\/(?:hls|720p|expmp4|expMp4)\/(?:v\d+\/)?/i, '/videos/')
        .replace(/\.(m3u8|mp4|webm|mov)$/i, '');
      if (cleanPath.length >= 12) {
        keys.add(`media:${cleanPath}`);
      }
    } catch {
      // Ignore malformed URL
    }
  }
  const normTitle = (input.title || '')
    .toLowerCase()
    .replace(/[#@]\S+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normTitle.length >= 18) {
    keys.add(`title:${normTitle.slice(0, 64)}`);
  }
  return Array.from(keys);
}

export function buildChannelUsedKeySet(
  channel: Pick<ChannelProfile, 'id' | 'usedVideos'>,
  queue: QueueItem[] = [],
): Set<string> {
  const keys = new Set<string>();
  for (const rec of channel.usedVideos || []) {
    for (const fp of rec.fingerprints || []) {
      if (fp) keys.add(fp);
    }
  }
  for (const item of queue) {
    if (item.channelId && item.channelId !== channel.id) continue;
    for (const fp of getVideoFingerprints({
      sourceUrl: item.sourceUrl,
      streamUrl: item.streamUrl,
      title: item.title,
    })) {
      keys.add(fp);
    }
  }
  return keys;
}

export function recordUsedVideos(
  existing: UsedVideoRecord[] | undefined,
  entries: Array<{
    id: string;
    title: string;
    status: UsedVideoRecord['status'];
    fingerprints: string[];
  }>,
): UsedVideoRecord[] {
  const current = Array.isArray(existing) ? [...existing] : [];
  const now = new Date().toISOString();
  const priority: Record<UsedVideoRecord['status'], number> = {
    downloaded: 1,
    queued: 2,
    posted: 3,
  };

  for (const entry of entries) {
    const fps = Array.from(new Set(entry.fingerprints.filter(Boolean)));
    if (fps.length === 0) continue;
    const fpSet = new Set(fps);
    const matchIdx = current.findIndex((r) => r.fingerprints.some((f) => fpSet.has(f)));
    if (matchIdx >= 0) {
      const prev = current[matchIdx];
      const mergedFps = Array.from(new Set([...prev.fingerprints, ...fps])).slice(0, 8);
      const nextStatus = priority[entry.status] >= priority[prev.status] ? entry.status : prev.status;
      current[matchIdx] = {
        ...prev,
        status: nextStatus,
        at: now,
        fingerprints: mergedFps,
      };
    } else {
      current.unshift({
        id: entry.id || `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: (entry.title || 'Uploaded reel').slice(0, 140),
        status: entry.status,
        at: now,
        fingerprints: fps.slice(0, 8),
      });
    }
  }
  return current.slice(0, MAX_USED_VIDEOS_PER_CHANNEL);
}

export function isVideoUsedByChannel(
  video: Pick<PinSearchResult, 'id' | 'pinUrl' | 'videoUrl' | 'title'>,
  usedKeys: Set<string>,
): boolean {
  if (usedKeys.size === 0) return false;
  return getVideoFingerprints(video).some((fp) => usedKeys.has(fp));
}

export function filterUnusedVideos<T extends Pick<PinSearchResult, 'id' | 'pinUrl' | 'videoUrl' | 'title'>>(
  videos: T[],
  usedKeys: Set<string>,
): { fresh: T[]; hiddenUsed: T[] } {
  if (usedKeys.size === 0) return { fresh: videos, hiddenUsed: [] };
  const fresh: T[] = [];
  const hiddenUsed: T[] = [];
  for (const v of videos) {
    if (isVideoUsedByChannel(v, usedKeys)) hiddenUsed.push(v);
    else fresh.push(v);
  }
  return { fresh, hiddenUsed };
}

export function createDefaultChannel(): ChannelProfile {
  return {
    id: 'ch_main',
    name: 'My Main Channel',
    handle: '@MyChannel',
    nicheQuery: '',
    formatId: 'auto',
    language: 'english',
    contentMode: 'dedicated',
    wantPrompt: '',
    avoidPrompt: '',
    examples: [],
    watermark: {
      enabled: true,
      text: '@MyChannel',
      position: 'bottom-right',
      opacity: 0.65,
    },
    automation: {
      postsPerDay: 2,
      postingTimes: ['18:00', '21:00'],
      autoDownloadMp4: true,
      autoPublishWhenConnected: false,
      targetPlatforms: ['youtube', 'instagram', 'tiktok'],
    },
    createdAt: new Date().toISOString(),
  };
}

export const CHANNEL_STARTER_PRESETS: Array<{
  presetId: string;
  label: string;
  description: string;
  build: () => Omit<ChannelProfile, 'id' | 'createdAt'>;
}> = [
  {
    presetId: 'roblox_story',
    label: 'Roblox Stories',
    description: 'English · Story/POV only (blocks gameplay)',
    build: () => ({
      name: 'Roblox Stories',
      handle: '@RobloxTalesHQ',
      nicheQuery: 'roblox',
      formatId: 'story_pov',
      language: 'english',
      contentMode: 'dedicated',
      wantPrompt: 'in this town everyone story POV, countdown twists, Part 1 & Part 2 cliffhangers',
      avoidPrompt: 'gameplay, facecam, trolling, robux guides, house build tutorial',
      examples: [
        {
          id: 'ex_r1',
          title: 'In this town, everyone gets a countdown timer... except me (Part 1)',
          addedAt: new Date().toISOString(),
        },
        {
          id: 'ex_r2',
          title: 'Never fall asleep unwatched — Roblox horror story POV',
          addedAt: new Date().toISOString(),
        },
      ],
      watermark: {
        enabled: true,
        text: '@RobloxTalesHQ',
        position: 'bottom-right',
        opacity: 0.65,
      },
      automation: {
        postsPerDay: 2,
        postingTimes: ['18:00', '21:00'],
        autoDownloadMp4: true,
        autoPublishWhenConnected: false,
        targetPlatforms: ['youtube', 'instagram', 'tiktok'],
      },
    }),
  },
  {
    presetId: 'ai_pani_puri',
    label: 'AI Pani Puri & Veggies',
    description: 'Hinglish · 3D talking food & veggie dramas',
    build: () => ({
      name: 'AI Pani Puri',
      handle: '@DesiFoodAI',
      nicheQuery: 'ai pani puri',
      formatId: 'ai_talking_food',
      language: 'hinglish',
      contentMode: 'dedicated',
      wantPrompt: 'thele wali vs hotel wali vs ghar ki pani puri, Allu aur Bhindi ki lovestory, 3D talking vegetable drama',
      avoidPrompt: 'real cooking recipe, street vlog, restaurant review, dm for prompt',
      examples: [
        {
          id: 'ex_p1',
          title: 'Thele wali pani puri vs hotel wali vs ghar ki pani puri (Hinglish AI)',
          addedAt: new Date().toISOString(),
        },
        {
          id: 'ex_p2',
          title: 'Allu aur Bhindi ki lovestory — 3D talking vegetable village drama',
          addedAt: new Date().toISOString(),
        },
      ],
      watermark: {
        enabled: true,
        text: '@DesiFoodAI',
        position: 'bottom-center',
        opacity: 0.65,
      },
      automation: {
        postsPerDay: 2,
        postingTimes: ['12:30', '19:30'],
        autoDownloadMp4: true,
        autoPublishWhenConnected: false,
        targetPlatforms: ['instagram', 'youtube', 'tiktok'],
      },
    }),
  },
  {
    presetId: 'food_construction',
    label: 'Food Construction AI',
    description: 'Mixed · Tiny AI workers building giant food',
    build: () => ({
      name: 'Food Builders AI',
      handle: '@MiniChefAI',
      nicheQuery: 'food construction',
      formatId: 'food_construction',
      language: 'mixed',
      contentMode: 'dedicated',
      wantPrompt: 'tiny AI construction workers building giant pani puri, burger, cake, pizza',
      avoidPrompt: 'dm for free prompt, virtual staging, jewelry, real recipe',
      examples: [
        {
          id: 'ex_f1',
          title: 'Construction Cooking – Tiny AI Builders Make Lunch!',
          addedAt: new Date().toISOString(),
        },
      ],
      watermark: {
        enabled: true,
        text: '@MiniChefAI',
        position: 'bottom-right',
        opacity: 0.6,
      },
      automation: {
        postsPerDay: 1,
        postingTimes: ['19:00'],
        autoDownloadMp4: true,
        autoPublishWhenConnected: false,
        targetPlatforms: ['instagram', 'youtube', 'tiktok'],
      },
    }),
  },
  {
    presetId: 'hulk_action',
    label: 'Hulk & AI Action',
    description: 'Mixed · Epic AI superhero & story shorts',
    build: () => ({
      name: 'Hulk AI Shorts',
      handle: '@HeroShortsAI',
      nicheQuery: 'hulk ai story',
      formatId: 'story_pov',
      language: 'mixed',
      contentMode: 'dedicated',
      wantPrompt: 'Hulk emotional rescue AI animation, superhero story transformation, cinematic 3D short',
      avoidPrompt: 'toy unboxing, movie trailer, gameplay, dm for prompt',
      examples: [
        {
          id: 'ex_h1',
          title: 'Giant Hulk saves village baby — 3D AI emotional short',
          addedAt: new Date().toISOString(),
        },
      ],
      watermark: {
        enabled: true,
        text: '@HeroShortsAI',
        position: 'bottom-right',
        opacity: 0.65,
      },
      automation: {
        postsPerDay: 2,
        postingTimes: ['17:30', '20:30'],
        autoDownloadMp4: true,
        autoPublishWhenConnected: false,
        targetPlatforms: ['youtube', 'instagram', 'tiktok'],
      },
    }),
  },
];
