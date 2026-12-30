import type { PlatformMetadata, SocialPlatform } from '../types';
import type { QueueItem } from '../types/studio';

export interface PlatformPostSpec {
  id: SocialPlatform;
  shortLabel: string;
  label: string;
  charLimit: number;
  tip: string;
}

export const PLATFORM_SPECS: Record<SocialPlatform, PlatformPostSpec> = {
  instagram: {
    id: 'instagram',
    shortLabel: 'IG',
    label: 'Instagram Reels',
    charLimit: 2200,
    tip: 'Visual hook line + save/share CTA + 8–12 niche hashtags',
  },
  tiktok: {
    id: 'tiktok',
    shortLabel: 'TT',
    label: 'TikTok',
    charLimit: 2200,
    tip: 'Punchy curiosity line + searchable keywords + 4–6 tags',
  },
  youtube: {
    id: 'youtube',
    shortLabel: 'YT',
    label: 'YouTube Shorts',
    charLimit: 5000,
    tip: 'High-CTR title (<60 chars) + SEO description + #Shorts',
  },
  facebook: {
    id: 'facebook',
    shortLabel: 'FB',
    label: 'Facebook Reels',
    charLimit: 2000,
    tip: 'Story hook + relatable question CTA + 3–5 broad tags',
  },
  twitter: {
    id: 'twitter',
    shortLabel: 'X',
    label: 'X / Twitter',
    charLimit: 280,
    tip: 'Crisp punchline (<240 chars) + 1–2 tags max + reply bait',
  },
  pinterest: {
    id: 'pinterest',
    shortLabel: 'Pin',
    label: 'Pinterest Video',
    charLimit: 500,
    tip: 'Searchable title + descriptive summary + topic board',
  },
};

export interface FormattedPlatformPost {
  title?: string;
  body: string;
  hashtags: string[];
  extraHint?: string;
  fullText: string;
  charCount: number;
  charLimit: number;
}

function cleanTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t.replace(/\s+/g, '')}`));
}

function splitRawTags(raw?: string): string[] {
  if (!raw) return [];
  return cleanTags(raw.split(/[\s,]+/).filter((x) => x.length > 1));
}

export function formatPlatformPost(
  platform: SocialPlatform,
  copy?: PlatformMetadata,
  fallback?: Pick<QueueItem, 'title' | 'description' | 'tags' | 'seoHook'>,
): FormattedPlatformPost {
  const spec = PLATFORM_SPECS[platform];
  const fbTitle = fallback?.title ?? '';
  const fbDesc = fallback?.description ?? '';
  const fbHook = fallback?.seoHook ?? '';
  const fbTags = splitRawTags(fallback?.tags);

  let title: string | undefined;
  let body = '';
  let hashtags: string[] = [];
  let extraHint: string | undefined;

  if (copy) {
    switch (platform) {
      case 'instagram':
        body = copy.instagram.caption;
        hashtags = cleanTags(copy.instagram.hashtags);
        extraHint = copy.instagram.coverSuggestion ? `Cover: ${copy.instagram.coverSuggestion}` : undefined;
        break;
      case 'tiktok':
        body = copy.tiktok.caption;
        hashtags = cleanTags(copy.tiktok.hashtags);
        extraHint = copy.tiktok.shortDescription || undefined;
        break;
      case 'youtube':
        title = copy.youtube.title;
        body = copy.youtube.description;
        hashtags = cleanTags(copy.youtube.hashtags);
        break;
      case 'facebook':
        body = copy.facebook.description;
        hashtags = cleanTags(copy.facebook.hashtags);
        break;
      case 'twitter': {
        const tw = copy.twitter;
        if (tw) {
          body = tw.text;
          hashtags = cleanTags(tw.hashtags).slice(0, 2);
          extraHint = tw.replyHook ? `Reply CTA: ${tw.replyHook}` : undefined;
        } else {
          body = `${fbHook || fbTitle}`.slice(0, 220);
          hashtags = fbTags.slice(0, 2);
        }
        break;
      }
      case 'pinterest':
        title = copy.pinterest.title;
        body = copy.pinterest.description;
        hashtags = cleanTags(copy.pinterest.topics).slice(0, 5);
        extraHint = copy.pinterest.board ? `Board: ${copy.pinterest.board}` : undefined;
        break;
    }
  } else {
    // Smart platform-tailored fallback when AI multi-platform copy hasn't been generated yet
    switch (platform) {
      case 'youtube':
        title = fbTitle.slice(0, 62);
        body = fbDesc;
        hashtags = Array.from(new Set([...fbTags.slice(0, 4), '#shorts']));
        break;
      case 'tiktok':
        body = (fbHook || fbTitle).slice(0, 120);
        hashtags = fbTags.slice(0, 5);
        break;
      case 'instagram':
        body = `${fbHook ? `${fbHook}\n\n` : ''}${fbDesc}`.trim();
        hashtags = fbTags.slice(0, 10);
        break;
      case 'facebook':
        body = `${fbTitle}\n\n${fbDesc}`.trim();
        hashtags = fbTags.slice(0, 4);
        break;
      case 'twitter':
        body = `${fbHook || fbTitle}`.slice(0, 220);
        hashtags = fbTags.slice(0, 2);
        break;
      case 'pinterest':
        title = fbTitle.slice(0, 80);
        body = fbDesc.slice(0, 300);
        hashtags = fbTags.slice(0, 4);
        break;
    }
  }

  const tagLine = hashtags.join(' ');
  const fullText = [title, body, tagLine].filter((s) => s && s.trim().length > 0).join('\n\n').trim();
  return {
    title,
    body,
    hashtags,
    extraHint,
    fullText,
    charCount: fullText.length,
    charLimit: spec.charLimit,
  };
}

export function isTikTokUrlInput(raw: string): boolean {
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    return (
      host === 'tiktok.com' ||
      host === 'www.tiktok.com' ||
      host === 'm.tiktok.com' ||
      host === 'vm.tiktok.com' ||
      host === 'vt.tiktok.com'
    );
  } catch {
    return false;
  }
}
