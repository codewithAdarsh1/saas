import type { TikTokResolvedVideo } from '../src/types/studio.ts';

const ALLOWED_TIKTOK_PAGE_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function isAllowedTikTokPageUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (isPrivateOrLoopbackHost(host)) return null;
    if (!ALLOWED_TIKTOK_PAGE_HOSTS.has(host)) return null;
    u.protocol = 'https:';
    return u;
  } catch {
    return null;
  }
}

export function isAllowedTikTokMediaUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (isPrivateOrLoopbackHost(host)) return null;
    const allowedSuffixes = [
      '.tikwm.com',
      '.tiktokcdn.com',
      '.tiktokcdn-us.com',
      '.tiktokcdn-eu.com',
      '.muscdn.com',
      '.byteoversea.com',
      '.ibytedtos.com',
      '.ibyteimg.com',
      '.tiktokv.com',
      '.tiktokv.us',
      '.akamaized.net',
    ];
    if (host === 'tikwm.com' || allowedSuffixes.some((s) => host.endsWith(s))) {
      return u;
    }
    return null;
  } catch {
    return null;
  }
}

function safeHttps(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('/')) return `https://www.tikwm.com${trimmed}`;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      u.protocol = 'https:';
      return u.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function extractHashtags(title: string): string[] {
  const hits = title.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) ?? [];
  return Array.from(new Set(hits.map((h) => h.toLowerCase()))).slice(0, 12);
}

interface TikWmResponse {
  code?: number;
  msg?: string;
  data?: {
    id?: string;
    title?: string;
    cover?: string;
    origin_cover?: string;
    duration?: number;
    play?: string;
    hdplay?: string;
    wmplay?: string;
    music?: string;
    music_info?: { title?: string; author?: string };
    play_count?: number;
    digg_count?: number;
    comment_count?: number;
    share_count?: number;
    collect_count?: number;
    author?: {
      unique_id?: string;
      nickname?: string;
      avatar?: string;
    };
  };
}

/**
 * Resolves any public TikTok video link without login and returns
 * the highest-quality NO-WATERMARK MP4 stream URL plus real engagement metrics.
 */
export async function resolveTikTokNoWatermark(rawUrl: string): Promise<TikTokResolvedVideo> {
  const pageUrl = isAllowedTikTokPageUrl(rawUrl);
  if (!pageUrl) {
    throw new Error('Paste a valid TikTok video URL (tiktok.com, vm.tiktok.com, or vt.tiktok.com).');
  }

  const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(pageUrl.toString())}&hd=1`;
  const resp = await fetch(endpoint, {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    throw new Error(`TikTok resolver returned HTTP ${resp.status}. Please try again in a moment.`);
  }

  const json = (await resp.json()) as TikWmResponse;
  if (json.code !== 0 || !json.data) {
    throw new Error(json.msg || 'Could not resolve this TikTok video. Confirm the video is public and try again.');
  }

  const d = json.data;
  const hdPlay = safeHttps(d.hdplay);
  const stdPlay = safeHttps(d.play);
  const bestPlay = hdPlay || stdPlay;

  if (!bestPlay) {
    throw new Error('No watermark-free MP4 stream was returned for this TikTok link (it may be a photo slideshow or private).');
  }

  const title = (d.title || 'TikTok Video').replace(/\s+/g, ' ').trim().slice(0, 220);
  const authorHandle = (d.author?.unique_id || 'creator').replace(/^@+/, '').trim();
  const safeHd = hdPlay && isAllowedTikTokMediaUrl(hdPlay) ? hdPlay : undefined;
  const safeStd = stdPlay && isAllowedTikTokMediaUrl(stdPlay) ? stdPlay : undefined;
  const finalPlay = safeHd || safeStd;

  if (!finalPlay) {
    throw new Error('Returned TikTok media URL is outside supported CDN hosts.');
  }

  return {
    id: String(d.id || Date.now()),
    title,
    description: title,
    authorHandle,
    authorName: (d.author?.nickname || authorHandle).trim(),
    authorAvatar: safeHttps(d.author?.avatar),
    durationSec: Number(d.duration ?? 0),
    coverUrl: safeHttps(d.origin_cover || d.cover),
    hdPlayUrl: safeHd,
    playUrl: safeStd || finalPlay,
    musicTitle: d.music_info?.title ? String(d.music_info.title).trim().slice(0, 100) : undefined,
    views: Number(d.play_count ?? 0),
    likes: Number(d.digg_count ?? 0),
    comments: Number(d.comment_count ?? 0),
    shares: Number(d.share_count ?? 0),
    saves: Number(d.collect_count ?? 0),
    hashtags: extractHashtags(title),
    sourceUrl: pageUrl.toString(),
    isHd: Boolean(safeHd),
  };
}
