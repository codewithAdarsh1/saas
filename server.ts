import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import express from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import {
  AIProviderChoice,
  extractJsonObject,
  getAIProviderStatus,
  runAI,
} from './server/aiProvider.ts';
import {
  clampDurationBound,
  clampSearchLimit,
  getPinterestProviderStatus,
  parseRawConsoleJson,
  searchPinterest,
} from './server/pinterestSearch.ts';
import { isHlsManifestResponse, rewriteM3u8Manifest } from './server/hlsProxy.ts';
import {
  buildTrendBlueprint,
  generateRelatedQueriesAI,
  rerankVideosWithAI,
} from './server/trendIntelligence.ts';
import {
  annotateSeriesMetadata,
  buildSeriesLookupQueries,
  isSeriesEpisodeMatch,
} from './src/utils/seriesDetection.ts';
import type {
  ChannelContentMode,
  ChannelExample,
  ChannelLanguage,
  ChannelLearnedInsights,
  ContentFormatId,
  WatermarkPosition,
} from './src/types/studio.ts';
import {
  buildExampleContextPrompt,
  isVideoUsedByChannel,
  sanitizeWatermarkText,
} from './src/utils/channelProfiles.ts';
import { formatLearnedInsightsPrompt } from './src/utils/performanceLoop.ts';
import { getFormatRules, mergeUniqueQueries, resolveEffectiveFormat } from './src/utils/formatPresets.ts';
import { shouldApplyChannelPrompts } from './src/utils/relatedExpansion.ts';
import { isAllowedTikTokMediaUrl, resolveTikTokNoWatermark } from './server/tiktokDownloader.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  SocialPlatform,
  consumeOAuthState,
  createOAuthState,
  getRedirectUri,
  getSessionPlatforms,
  isAllowedRequestOrigin,
  removePlatformToken,
  renderOAuthCallbackHtml,
  savePlatformToken,
} from './server/oauthHelpers.ts';
import {
  CustomVideoMetadata,
  buildMetadataScrubFfmpegArgs,
  buildSmartPinterestSearchUrl,
  isAllowedPinimgHlsUrl,
  isAllowedPinimgMediaUrl,
  isAllowedPinterestPageUrl,
  parsePastedStreamUrls,
  parsePinterestMediaFromHtml,
  sanitizeDownloadFilename,
} from './src/utils/pinterestParser.ts';

dotenv.config();

const FFMPEG_BIN = (() => {
  try {
    return execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim() || '/usr/bin/ffmpeg';
  } catch {
    return '/usr/bin/ffmpeg';
  }
})();

const WATERMARK_FONT_PATH = '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf';

const VALID_LANGUAGES = new Set<ChannelLanguage>(['english', 'hinglish', 'hindi', 'spanish', 'portuguese', 'mixed']);
const VALID_CONTENT_MODES = new Set<ChannelContentMode>(['dedicated', 'mixed']);
const VALID_WM_POSITIONS = new Set<WatermarkPosition>(['bottom-left', 'bottom-center', 'bottom-right']);

function parseChannelExtras(body: Record<string, unknown> | undefined) {
  const rawLang = typeof body?.['language'] === 'string' ? body['language'] : 'english';
  const language = (VALID_LANGUAGES.has(rawLang as ChannelLanguage) ? rawLang : 'english') as ChannelLanguage;
  const rawMode = typeof body?.['contentMode'] === 'string' ? body['contentMode'] : 'dedicated';
  const contentMode = (VALID_CONTENT_MODES.has(rawMode as ChannelContentMode) ? rawMode : 'dedicated') as ChannelContentMode;
  const rawExamples = Array.isArray(body?.['examples']) ? body['examples'] : [];
  const examples: ChannelExample[] = rawExamples
    .slice(0, 10)
    .map((e: unknown, i: number) => {
      const obj = e && typeof e === 'object' ? (e as Record<string, unknown>) : {};
      const title = typeof obj['title'] === 'string' ? obj['title'].replace(/\s+/g, ' ').trim().slice(0, 140) : '';
      return {
        id: typeof obj['id'] === 'string' ? obj['id'].slice(0, 40) : `ex_${i}`,
        title,
        description: typeof obj['description'] === 'string' ? obj['description'].trim().slice(0, 220) : undefined,
        addedAt: typeof obj['addedAt'] === 'string' ? obj['addedAt'] : '',
      };
    })
    .filter((e) => e.title.length > 0);
  return { language, contentMode, examples };
}

function escapeFfmpegFilterPath(filePath: string): string {
  // Escape backslash, colon, single quote, brackets, comma, semicolon for FFmpeg filtergraph values
  return filePath
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

const VALID_PLATFORMS = new Set<SocialPlatform>([
  'youtube',
  'tiktok',
  'instagram',
  'facebook',
  'pinterest',
]);

const ALLOWED_MEDIA_CONTENT_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/octet-stream',
];

interface ProviderConfig {
  label: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  usesClientKey?: boolean;
  defaultHandlePrefix: string;
  permissionsLabel: string;
}

const PROVIDERS: Record<SocialPlatform, ProviderConfig> = {
  youtube: {
    label: 'YouTube Shorts',
    clientIdEnv: 'GOOGLE_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    defaultHandlePrefix: '@',
    permissionsLabel: 'Upload Shorts & Read Analytics',
  },
  tiktok: {
    label: 'TikTok',
    clientIdEnv: 'TIKTOK_CLIENT_KEY',
    clientSecretEnv: 'TIKTOK_CLIENT_SECRET',
    authorizeUrl: 'https://www.tiktok.com/v2/auth/authorize/',
    tokenUrl: 'https://open.tiktokapis.com/v2/oauth/token/',
    scope: 'user.info.basic,video.upload,video.publish',
    usesClientKey: true,
    defaultHandlePrefix: '@',
    permissionsLabel: 'Draft Upload & Direct Post (Audit gated)',
  },
  instagram: {
    label: 'Instagram Reels',
    clientIdEnv: 'META_APP_ID',
    clientSecretEnv: 'META_APP_SECRET',
    authorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v21.0/oauth/access_token',
    scope: 'instagram_basic,instagram_content_publish,pages_show_list',
    defaultHandlePrefix: '@',
    permissionsLabel: 'Reels Publishing & Insights',
  },
  facebook: {
    label: 'Facebook Reels',
    clientIdEnv: 'META_APP_ID',
    clientSecretEnv: 'META_APP_SECRET',
    authorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v21.0/oauth/access_token',
    scope: 'pages_show_list,pages_manage_posts,pages_read_engagement',
    defaultHandlePrefix: '',
    permissionsLabel: 'Page Reels & Engagement API',
  },
  pinterest: {
    label: 'Pinterest Video Pins',
    clientIdEnv: 'PINTEREST_APP_ID',
    clientSecretEnv: 'PINTEREST_APP_SECRET',
    authorizeUrl: 'https://www.pinterest.com/oauth/',
    tokenUrl: 'https://api.pinterest.com/v5/oauth/token',
    scope: 'boards:read,pins:read,pins:write,user_accounts:read',
    defaultHandlePrefix: '@',
    permissionsLabel: 'Boards & Video Pins Read/Write',
  },
};

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function parseProviderChoice(raw: unknown): AIProviderChoice {
  if (raw === 'groq' || raw === 'gemini' || raw === 'auto') return raw;
  return 'auto';
}

function sanitizeCustomMetadata(raw: unknown): CustomVideoMetadata {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const clean = (v: unknown, max: number) =>
    typeof v === 'string' ? v.replace(/[\r\n\0]+/g, ' ').trim().slice(0, max) : '';
  return {
    title: clean(obj['title'], 160),
    description: clean(obj['description'], 500),
    tags: clean(obj['tags'], 320),
    artist: clean(obj['artist'], 100),
    genre: clean(obj['genre'], 60),
  };
}

function safeDecodeHeader(raw: string | string[] | undefined, max: number): string {
  const str = Array.isArray(raw) ? raw[0] : raw;
  if (!str) return '';
  try {
    return decodeURIComponent(str).replace(/[\r\n\0]+/g, ' ').trim().slice(0, max);
  } catch {
    return str.replace(/[\r\n\0]+/g, ' ').trim().slice(0, max);
  }
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// 1. OAuth configuration & session endpoints
app.get('/api/oauth/config', (_req, res) => {
  const redirectUri = getRedirectUri('/auth/callback');
  const platforms = (Object.keys(PROVIDERS) as SocialPlatform[]).map((platform) => {
    const cfg = PROVIDERS[platform];
    return {
      platform,
      label: cfg.label,
      configured: Boolean(process.env[cfg.clientIdEnv] && process.env[cfg.clientSecretEnv]),
      requiredEnvVars: [cfg.clientIdEnv, cfg.clientSecretEnv],
      scope: cfg.scope,
    };
  });
  res.json({ redirectUri, platforms });
});

app.get('/api/auth/url/:platform', (req, res) => {
  const platform = req.params['platform'] as SocialPlatform;
  if (!VALID_PLATFORMS.has(platform)) {
    res.status(400).json({ error: 'Unsupported platform' });
    return;
  }
  const cfg = PROVIDERS[platform];
  const clientId = process.env[cfg.clientIdEnv];
  const clientSecret = process.env[cfg.clientSecretEnv];
  const redirectUri = getRedirectUri('/auth/callback');
  if (!clientId || !clientSecret) {
    res.status(400).json({
      configured: false,
      error: `${cfg.label} OAuth credentials (${cfg.clientIdEnv}, ${cfg.clientSecretEnv}) are not configured in Settings > Secrets.`,
      requiredEnvVars: [cfg.clientIdEnv, cfg.clientSecretEnv],
      redirectUri,
    });
    return;
  }
  const { state, nonce } = createOAuthState(platform);
  res.cookie(STATE_COOKIE_NAME, nonce, { ...STATE_COOKIE_BASE, maxAge: 10 * 60 * 1000 });
  const params = new URLSearchParams({
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: cfg.scope,
    state,
  });
  if (cfg.usesClientKey) params.set('client_key', clientId);
  else params.set('client_id', clientId);
  if (platform === 'youtube') {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  }
  res.json({ configured: true, url: `${cfg.authorizeUrl}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  const platform = consumeOAuthState(state, stateNonce);
  if (error || !code || !platform) {
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, platform ?? undefined, error || 'Invalid or expired OAuth state'));
    return;
  }

  const cfg = PROVIDERS[platform];
  const clientId = process.env[cfg.clientIdEnv] || '';
  const clientSecret = process.env[cfg.clientSecretEnv] || '';
  const redirectUri = getRedirectUri('/auth/callback');

  try {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (cfg.usesClientKey) {
      body.set('client_key', clientId);
      body.set('client_secret', clientSecret);
    } else if (platform === 'pinterest') {
      headers['Authorization'] = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    } else {
      body.set('client_id', clientId);
      body.set('client_secret', clientSecret);
    }
    const tokenResp = await fetch(cfg.tokenUrl, { method: 'POST', headers, body });
    const tokenJson = (await tokenResp.json()) as Record<string, unknown>;
    if (!tokenResp.ok || !tokenJson['access_token']) {
      throw new Error(String(tokenJson['error_description'] || tokenJson['error'] || 'Token exchange failed'));
    }
    const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const sessionId = existingSid && existingSid.length >= 32 ? existingSid : crypto.randomBytes(32).toString('hex');
    savePlatformToken(sessionId, {
      platform,
      accessToken: String(tokenJson['access_token']),
      refreshToken: tokenJson['refresh_token'] ? String(tokenJson['refresh_token']) : undefined,
      accountName: cfg.label,
      handle: `${cfg.defaultHandlePrefix}${platform}_connected`,
      connectedAt: new Date().toISOString(),
      permissionsStatus: cfg.permissionsLabel,
    });
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...BASE_COOKIE_OPTIONS, maxAge: 7 * 24 * 60 * 60 * 1000 });
    res.type('html').send(renderOAuthCallbackHtml(true, platform));
  } catch (err) {
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, platform, err instanceof Error ? err.message : 'OAuth exchange error'));
  }
});

app.get('/api/auth/status', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  res.json({ connected: getSessionPlatforms(sid) });
});

app.post('/api/auth/logout/:platform', (req, res) => {
  const origin = req.headers['origin'];
  if (origin && !isAllowedRequestOrigin(origin)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return;
  }
  const platform = req.params['platform'] as SocialPlatform;
  if (!VALID_PLATFORMS.has(platform)) {
    res.status(400).json({ error: 'Unsupported platform' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  removePlatformToken(sid, platform);
  res.json({ ok: true });
});

// 2. AI status
app.get('/api/ai/status', (_req, res) => {
  res.json(getAIProviderStatus());
});

// 3. Pinterest provider status & upgraded 30s+ high-engagement deep search
app.get('/api/pinterest/provider-status', (_req, res) => {
  res.json(getPinterestProviderStatus());
});

app.get('/api/pinterest/search', async (req, res) => {
  const query = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 200) : '';
  const limit = clampSearchLimit(req.query['limit'], 20);
  const minDurationSec = clampDurationBound(req.query['minDuration'], 30) ?? 30;
  const maxRaw = req.query['maxDuration'];
  const maxDurationSec =
    maxRaw === undefined || maxRaw === '' || maxRaw === 'unlimited' || Number(maxRaw) <= 0
      ? null
      : clampDurationBound(maxRaw, null);
  const minReactions = Math.max(0, Number(req.query['minReactions'] ?? 0) || 0);
  const deepExpand = req.query['deepExpand'] !== 'false';
  const excludePromoted = req.query['excludePromoted'] !== 'false';

  if (!query) {
    res.status(400).json({ success: false, error: 'Please enter a search keyword.' });
    return;
  }

  const providerStatus = getPinterestProviderStatus();
  try {
    const outcome = await searchPinterest(query, limit, {
      minDurationSec,
      maxDurationSec,
      minReactions,
      deepExpand,
      excludePromoted,
      maxPagesPerQuery: 6,
    });
    res.json({
      success: true,
      configured: true,
      mode: providerStatus.mode,
      query,
      count: outcome.results.length,
      results: outcome.results,
      stats: outcome.stats,
    });
  } catch (err) {
    console.error('Pinterest search failed:', err);
    res.status(502).json({
      success: false,
      configured: true,
      mode: providerStatus.mode,
      count: 0,
      results: [],
      error:
        err instanceof Error
          ? `${err.message} Try broadening your search or pasting JSON from DevTools.`
          : 'Video search is temporarily unavailable.',
    });
  }
});

// 3b. Live Instagram Reels / YouTube Shorts Trend Blueprint Researcher
app.post('/api/ai/trend-research', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 140) : '';
  const wantPrompt = typeof req.body?.wantPrompt === 'string' ? req.body.wantPrompt.trim().slice(0, 240) : '';
  const avoidPrompt = typeof req.body?.avoidPrompt === 'string' ? req.body.avoidPrompt.trim().slice(0, 240) : '';
  const validFormats = new Set(['auto', 'story_pov', 'ai_talking_food', 'food_construction', 'comparison_explainer', 'any']);
  const formatId = (validFormats.has(req.body?.formatId) ? req.body.formatId : 'auto') as ContentFormatId;
  const provider = parseProviderChoice(req.body?.provider);
  const skipCache = req.body?.skipCache === true;
  const { language, contentMode, examples } = parseChannelExtras(req.body);

  if (!query) {
    res.status(400).json({ ok: false, error: 'Enter a topic or niche first.' });
    return;
  }

  try {
    const blueprint = await buildTrendBlueprint({
      query,
      formatId,
      wantPrompt,
      avoidPrompt,
      language,
      contentMode,
      examples,
      provider,
      skipCache,
      useWebGrounding: true,
    });
    res.json({ ok: true, blueprint });
  } catch (err) {
    console.error('Trend research failed:', err);
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Live trend research failed.',
    });
  }
});

// 3c. AI Trend-Aware Multi-Query Discovery + Strict Semantic Reranking
app.post('/api/pinterest/trend-search', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 200) : '';
  const rawWantPrompt = typeof req.body?.wantPrompt === 'string' ? req.body.wantPrompt.trim().slice(0, 240) : '';
  const rawAvoidPrompt = typeof req.body?.avoidPrompt === 'string' ? req.body.avoidPrompt.trim().slice(0, 240) : '';
  const channelNiche = typeof req.body?.channelNiche === 'string' ? req.body.channelNiche.trim().slice(0, 140) : '';
  const promptsApplied = shouldApplyChannelPrompts(query, channelNiche);
  const wantPrompt = promptsApplied ? rawWantPrompt : '';
  const avoidPrompt = promptsApplied ? rawAvoidPrompt : '';
  const validFormats = new Set(['auto', 'story_pov', 'ai_talking_food', 'food_construction', 'comparison_explainer', 'any']);
  const formatId = (validFormats.has(req.body?.formatId) ? req.body.formatId : 'auto') as ContentFormatId;
  const blockedCreators = Array.isArray(req.body?.blockedCreators)
    ? req.body.blockedCreators.filter((c: unknown): c is string => typeof c === 'string' && c.trim().length >= 2).slice(0, 50)
    : [];
  const excludeKeys = new Set<string>(
    Array.isArray(req.body?.excludeKeys)
      ? req.body.excludeKeys.filter((k: unknown): k is string => typeof k === 'string' && k.length >= 4 && k.length <= 120).slice(0, 1200)
      : [],
  );
  const triedQueries: string[] = Array.isArray(req.body?.triedQueries)
    ? req.body.triedQueries.filter((q: unknown): q is string => typeof q === 'string' && q.trim().length >= 2).slice(0, 60)
    : [];
  const seedTitles: string[] = Array.isArray(req.body?.seedTitles)
    ? req.body.seedTitles.filter((t: unknown): t is string => typeof t === 'string' && t.trim().length >= 3).slice(0, 16)
    : [];
  const requestedWave = Math.min(Math.max(Number(req.body?.wave ?? 1) || 1, 1), 10);
  const autoExpand = req.body?.autoExpand !== false;
  const limit = clampSearchLimit(req.body?.limit, 20);
  const minDurationSec = clampDurationBound(req.body?.minDuration, 30) ?? 30;
  const maxRaw = req.body?.maxDuration;
  const maxDurationSec =
    maxRaw === undefined || maxRaw === null || maxRaw === '' || maxRaw === 'unlimited' || Number(maxRaw) <= 0
      ? null
      : clampDurationBound(maxRaw, null);
  const minReactions = Math.max(0, Number(req.body?.minReactions ?? 0) || 0);
  const deepExpand = req.body?.deepExpand !== false;
  const excludePromoted = req.body?.excludePromoted !== false;
  const trendMode = req.body?.trendMode !== false;
  const strictMatch = req.body?.strictMatch !== false;
  const skipCache = req.body?.skipCache === true;
  const provider = parseProviderChoice(req.body?.provider);
  const { language, contentMode, examples: rawExamples } = parseChannelExtras(req.body);
  const examples = promptsApplied ? rawExamples : [];
  const learnedInsights =
    req.body?.learnedInsights && typeof req.body.learnedInsights === 'object'
      ? (req.body.learnedInsights as ChannelLearnedInsights)
      : undefined;
  const overrideQueries = Array.isArray(req.body?.customQueries)
    ? req.body.customQueries.filter((q: unknown): q is string => typeof q === 'string' && q.trim().length >= 2).slice(0, 6)
    : [];

  if (!query) {
    res.status(400).json({ success: false, error: 'Please enter a search keyword.' });
    return;
  }

  const providerStatus = getPinterestProviderStatus();
  const effectiveFormat = resolveEffectiveFormat(query, formatId);
  const formatRules = getFormatRules(effectiveFormat, query);
  let blueprint = null;
  let aiWarning: string | null = null;
  let waveUsed = requestedWave;
  let expandedRelatedCount = 0;
  const queriesTriedSet = new Set<string>(
    triedQueries.map((q) => q.toLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean),
  );

  try {
    if (trendMode && overrideQueries.length === 0 && requestedWave === 1) {
      try {
        blueprint = await buildTrendBlueprint({
          query,
          formatId,
          wantPrompt,
          avoidPrompt,
          language,
          contentMode,
          examples,
          provider,
          skipCache,
          learnedInsights,
        });
        if (blueprint.aiWarning) aiWarning = blueprint.aiWarning;
      } catch {
        aiWarning = 'Live trend research paused — using built-in format rules and smart search.';
      }
    }

    let customQueries: string[];
    if (overrideQueries.length > 0) {
      customQueries = overrideQueries;
    } else if (requestedWave >= 2) {
      customQueries = await generateRelatedQueriesAI({
        query,
        seedTitles,
        triedQueries: Array.from(queriesTriedSet),
        language,
        wave: requestedWave,
        provider,
        maxCount: 6,
      });
    } else {
      const baseQueries = mergeUniqueQueries(blueprint?.searchQueries ?? [], formatRules.seedQueries, 6);
      const freshBase = baseQueries.filter(
        (q) => !queriesTriedSet.has(q.toLowerCase().replace(/\s+/g, ' ').trim()),
      );
      customQueries =
        freshBase.length >= 2
          ? freshBase
          : await generateRelatedQueriesAI({
              query,
              seedTitles,
              triedQueries: Array.from(queriesTriedSet),
              language,
              wave: 2,
              provider,
              maxCount: 6,
            });
    }
    for (const q of customQueries) {
      queriesTriedSet.add(q.toLowerCase().replace(/\s+/g, ' ').trim());
    }
    const poolLimit = Math.min(Math.max(limit * 2, 36), 55);

    let outcome = await searchPinterest(query, poolLimit, {
      minDurationSec,
      maxDurationSec,
      minReactions,
      deepExpand,
      excludePromoted,
      maxPagesPerQuery: requestedWave >= 2 ? 7 : 6,
      customQueries: customQueries.length > 0 ? customQueries : undefined,
      minPoolSize: poolLimit,
    });

    // Safety net: if ultra-specific trend queries returned too few 30s+ videos, top up with the raw topic query
    if (customQueries.length > 0 && outcome.results.length < Math.min(limit, 8)) {
      const topUp = await searchPinterest(query, poolLimit, {
        minDurationSec,
        maxDurationSec,
        minReactions,
        deepExpand: true,
        excludePromoted,
        maxPagesPerQuery: 4,
      });
      const seen = new Set(outcome.results.map((r) => r.videoUrl || r.id));
      const merged = [...outcome.results];
      for (const item of topUp.results) {
        const key = item.videoUrl || item.id;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
      outcome = {
        results: merged,
        stats: {
          ...outcome.stats,
          totalScanned: outcome.stats.totalScanned + topUp.stats.totalScanned,
          droppedShort: outcome.stats.droppedShort + topUp.stats.droppedShort,
          droppedAds: outcome.stats.droppedAds + topUp.stats.droppedAds,
          qualifiedCount: merged.length,
          pagesScanned: outcome.stats.pagesScanned + topUp.stats.pagesScanned,
          queriesUsed: Array.from(new Set([...outcome.stats.queriesUsed, ...topUp.stats.queriesUsed])),
        },
      };
    }

    // Filter out videos already uploaded/queued/posted on this channel BEFORE slicing so fresh replacements fill every slot
    let droppedAlreadyUsed = 0;
    const countFresh = (list: typeof outcome.results) => {
      if (excludeKeys.size === 0) return list;
      return list.filter((v) => !isVideoUsedByChannel(v, excludeKeys));
    };
    let poolWithoutUsed = countFresh(outcome.results);
    droppedAlreadyUsed = outcome.results.length - poolWithoutUsed.length;

    // Endless related-video expansion: if uploading 10-20+ videos dried up the first wave,
    // automatically pull fresh RELATED waves (never repeating already-tried queries)!
    const minFreshTarget = Math.min(limit, 12);
    let autoWavesRan = 0;
    while (autoExpand && poolWithoutUsed.length < minFreshTarget && autoWavesRan < 2) {
      autoWavesRan++;
      const nextWaveNum = waveUsed + 1;
      const relatedQueries = await generateRelatedQueriesAI({
        query,
        seedTitles:
          seedTitles.length > 0
            ? seedTitles
            : outcome.results.slice(0, 8).map((v) => v.title),
        triedQueries: Array.from(queriesTriedSet),
        language,
        wave: nextWaveNum,
        provider,
        maxCount: 6,
      });
      if (relatedQueries.length === 0) break;
      waveUsed = nextWaveNum;
      for (const rq of relatedQueries) {
        queriesTriedSet.add(rq.toLowerCase().replace(/\s+/g, ' ').trim());
      }
      const expansion = await searchPinterest(relatedQueries[0], poolLimit, {
        minDurationSec,
        maxDurationSec,
        minReactions,
        deepExpand: true,
        excludePromoted,
        maxPagesPerQuery: 8,
        customQueries: relatedQueries,
        minPoolSize: poolLimit,
      });
      const seenUrls = new Set(outcome.results.map((r) => r.videoUrl || r.id));
      const merged = [...outcome.results];
      let addedFromWave = 0;
      for (const item of expansion.results) {
        const k = item.videoUrl || item.id;
        if (seenUrls.has(k)) continue;
        seenUrls.add(k);
        merged.push(item);
        if (excludeKeys.size === 0 || !isVideoUsedByChannel(item, excludeKeys)) {
          addedFromWave++;
        }
      }
      expandedRelatedCount += addedFromWave;
      outcome = {
        results: merged,
        stats: {
          ...outcome.stats,
          totalScanned: outcome.stats.totalScanned + expansion.stats.totalScanned,
          droppedShort: outcome.stats.droppedShort + expansion.stats.droppedShort,
          droppedAds: outcome.stats.droppedAds + expansion.stats.droppedAds,
          qualifiedCount: merged.length,
          pagesScanned: outcome.stats.pagesScanned + expansion.stats.pagesScanned,
          queriesUsed: Array.from(new Set([...outcome.stats.queriesUsed, ...expansion.stats.queriesUsed])),
        },
      };
      poolWithoutUsed = countFresh(outcome.results);
      droppedAlreadyUsed = outcome.results.length - poolWithoutUsed.length;
    }

    let finalResults = poolWithoutUsed.slice(0, limit);
    let droppedOffTopicItems: typeof outcome.results = [];
    let aiRerankUsed = false;

    if (trendMode && poolWithoutUsed.length > 0) {
      const reranked = await rerankVideosWithAI({
        videos: poolWithoutUsed,
        query,
        formatId,
        wantPrompt,
        avoidPrompt,
        language,
        contentMode,
        examples,
        blockedCreators,
        blueprint,
        strictMatch,
        provider,
        learnedInsights,
      });
      aiRerankUsed = reranked.aiRerankUsed;
      if (reranked.warning && !aiWarning) aiWarning = reranked.warning;
      droppedOffTopicItems = reranked.dropped;

      // Never return 0 if strict filtering nuked everything and we have partial candidates
      if (reranked.kept.length > 0) {
        finalResults = reranked.kept.slice(0, limit);
      } else {
        finalResults = reranked.dropped.slice(0, limit);
        if (!aiWarning) {
          aiWarning = 'Strict relevance filter found no exact matches; showing closest 30s+ candidates ranked by trend score.';
        }
      }
    }

    const { videos: annotatedResults, seriesDetectedCount } = annotateSeriesMetadata(finalResults);

    const avgDurationSec =
      annotatedResults.length > 0
        ? Math.round(annotatedResults.reduce((acc, v) => acc + (v.durationSec ?? 0), 0) / annotatedResults.length)
        : 0;
    const avgReactions =
      annotatedResults.length > 0
        ? Math.round(annotatedResults.reduce((acc, v) => acc + (v.reactions ?? 0), 0) / annotatedResults.length)
        : 0;
    const topReactions = annotatedResults.reduce((max, v) => Math.max(max, v.reactions ?? 0), 0);
    const shortsMonetizableCount = annotatedResults.filter((v) => (v.durationSec ?? 0) >= 60).length;

    res.json({
      success: true,
      configured: true,
      mode: providerStatus.mode,
      query,
      count: annotatedResults.length,
      results: annotatedResults,
      droppedOffTopicItems: droppedOffTopicItems.slice(0, 12),
      blueprint,
      aiWarning,
      stats: {
        ...outcome.stats,
        returnedCount: annotatedResults.length,
        avgDurationSec,
        avgReactions,
        topReactions,
        shortsMonetizableCount,
        droppedOffTopic: strictMatch ? droppedOffTopicItems.length : 0,
        droppedAlreadyUsed,
        waveUsed,
        expandedRelatedCount,
        queriesTried: Array.from(queriesTriedSet).slice(-50),
        promptsApplied,
        trendModeUsed: trendMode,
        aiRerankUsed,
        seriesDetectedCount,
      },
    });
  } catch (err) {
    console.error('Trend search failed:', err);
    res.status(502).json({
      success: false,
      configured: true,
      mode: providerStatus.mode,
      count: 0,
      results: [],
      error:
        err instanceof Error
          ? `${err.message} Try broadening your query or turning off AI Trend Mode.`
          : 'Trend search is temporarily unavailable.',
    });
  }
});

app.post('/api/pinterest/import-json', (req, res) => {
  const raw = typeof req.body?.raw === 'string' ? req.body.raw : JSON.stringify(req.body?.raw ?? '');
  const limit = clampSearchLimit(req.body?.limit, 40);
  const minDurationSec = clampDurationBound(req.body?.minDuration, 0) ?? 0;
  if (!raw || raw.trim().length < 5) {
    res.status(400).json({ success: false, error: 'Paste raw Pinterest JSON or v1.pinimg.com video URLs first.' });
    return;
  }
  const results = parseRawConsoleJson(raw, limit, minDurationSec);
  if (results.length === 0) {
    res.status(400).json({
      success: false,
      error:
        minDurationSec > 0
          ? `No valid video URLs meeting ${minDurationSec}s+ minimum were found in the pasted JSON.`
          : 'No valid https://*.pinimg.com video URLs found in the pasted JSON or console output.',
    });
    return;
  }
  res.json({
    success: true,
    mode: 'console_json',
    count: results.length,
    results,
  });
});

// 4. AI Long-Form Query Expansion (generates higher-retention 30s-180s+ search queries)
app.post('/api/ai/query-expand', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 140) : '';
  const provider = parseProviderChoice(req.body?.provider);
  if (!query) {
    res.status(400).json({ error: 'Enter a topic or niche first.' });
    return;
  }
  try {
    const result = await runAI({
      provider,
      thinkingLevel: 'low',
      timeoutMs: 18_000,
      system:
        'You are a viral short-form video growth strategist specializing in finding high-retention videos OVER 30 seconds (especially 45s-180s+ stories, compilations, tutorials, and breakdowns) that drive watch time, saves, and monetization. Return strict JSON.',
      prompt: `Topic: "${query}"
Generate 5 sharper search queries likely to return engaging 30s–180s+ videos (NOT 6-second clips), plus 5 viral hook formulas and 1 recommended niche positioning angle.`,
      jsonSchema: {
        type: 'object',
        properties: {
          queries: {
            type: 'array',
            items: { type: 'string' },
          },
          viralHooks: {
            type: 'array',
            items: { type: 'string' },
          },
          positioningAngle: { type: 'string' },
          targetDurationSweetSpot: { type: 'string' },
        },
        required: ['queries', 'viralHooks', 'positioningAngle', 'targetDurationSweetSpot'],
      },
    });
    const parsed = extractJsonObject<{
      queries?: string[];
      viralHooks?: string[];
      positioningAngle?: string;
      targetDurationSweetSpot?: string;
    }>(result.text);
    res.json({
      ok: true,
      query,
      queries: Array.isArray(parsed.queries) ? parsed.queries.slice(0, 6) : [],
      viralHooks: Array.isArray(parsed.viralHooks) ? parsed.viralHooks.slice(0, 5) : [],
      positioningAngle: parsed.positioningAngle || '',
      targetDurationSweetSpot: parsed.targetDurationSweetSpot || '60s–95s',
      pinterestSearchUrl: buildSmartPinterestSearchUrl(query),
      provider: result.provider,
      model: result.model,
    });
  } catch (err) {
    console.error('AI query expand error:', err);
    res.status(502).json({ error: err instanceof Error ? err.message : 'AI query expansion failed.' });
  }
});

// 5. Deep AI Viral Strategist & Per-Video Content Analyzer
app.post('/api/ai/deep-analyze', async (req, res) => {
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 120) : 'Viral Video';
  const provider = parseProviderChoice(req.body?.provider);
  const rawVideos = Array.isArray(req.body?.videos) ? req.body.videos.slice(0, 15) : [];
  if (rawVideos.length === 0) {
    res.status(400).json({ error: 'Run a search first to analyze 30s+ videos.' });
    return;
  }

  const compact = rawVideos.map((v: Record<string, unknown>, idx: number) => ({
    id: String(v['id'] ?? `v_${idx}`),
    title: String(v['title'] ?? '').slice(0, 100),
    durationSec: Number(v['durationSec'] ?? 0),
    reactions: Number(v['reactions'] ?? 0),
    creatorFollowers: v['creatorFollowers'] ?? null,
    outlierRatio: v['outlierRatio'] ?? null,
    viralScore: v['viralScore'] ?? null,
    resolution: v['width'] && v['height'] ? `${v['width']}x${v['height']}` : 'unknown',
    visualTags: Array.isArray(v['visualTags']) ? v['visualTags'].slice(0, 4) : [],
  }));

  try {
    const result = await runAI({
      provider,
      thinkingLevel: 'medium',
      timeoutMs: 35_000,
      system:
        'You are a senior short-form monetization & retention analyst for YouTube Shorts, TikTok Creator Rewards (60s+), Instagram Reels, and Pinterest Video. Ground every insight strictly in the real scraped metrics provided (duration, reactions, outlier ratio, creator followers, resolution). Never invent fake view counts. Return strict JSON.',
      prompt: `Niche: "${topic}"
Scraped 30s+ high-engagement videos (sorted by viral score):
${JSON.stringify(compact, null, 1)}

Produce a crisp, revenue-focused strategic audit covering:
1. Niche verdict & best duration window based on this exact batch.
2. 3 concrete content pillars to double down on.
3. Realistic posting cadence & monetization playbook (distinguish Shorts 30s–3m vs TikTok Rewards 60s+).
4. For EVERY video ID in the list (up to ${compact.length}), give a hookScore (0-100), retentionTier ("High" | "Medium" | "Risky"), monetizationFit, a punchy 0-3s openingHook script, a sharper recommendedTitle (<=62 chars), whyItWorks (1 sentence grounded in its stats), and avoidPitfall (1 sentence).`,
      jsonSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          nicheVerdict: { type: 'string' },
          bestDurationWindow: { type: 'string' },
          contentPillars: { type: 'array', items: { type: 'string' } },
          postingCadence: { type: 'string' },
          monetizationPlaybook: { type: 'string' },
          topPicks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                hookScore: { type: 'integer' },
                retentionTier: { type: 'string', enum: ['High', 'Medium', 'Risky'] },
                monetizationFit: { type: 'string' },
                openingHook: { type: 'string' },
                recommendedTitle: { type: 'string' },
                whyItWorks: { type: 'string' },
                avoidPitfall: { type: 'string' },
              },
              required: [
                'id',
                'hookScore',
                'retentionTier',
                'monetizationFit',
                'openingHook',
                'recommendedTitle',
                'whyItWorks',
                'avoidPitfall',
              ],
            },
          },
        },
        required: [
          'summary',
          'nicheVerdict',
          'bestDurationWindow',
          'contentPillars',
          'postingCadence',
          'monetizationPlaybook',
          'topPicks',
        ],
      },
    });
    const parsed = extractJsonObject<Record<string, unknown>>(result.text);
    res.json({
      ok: true,
      report: {
        ...parsed,
        generatedAt: new Date().toISOString(),
        provider: result.provider,
        model: result.model,
      },
    });
  } catch (err) {
    console.error('AI deep analyze error:', err);
    res.status(502).json({ error: err instanceof Error ? err.message : 'Deep AI analysis failed.' });
  }
});

// 6. Batch Per-Video AI Metadata Generator
app.post('/api/ai/batch-metadata', async (req, res) => {
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 120) : 'Trending Video';
  const provider = parseProviderChoice(req.body?.provider);
  const rawVideos = Array.isArray(req.body?.videos) ? req.body.videos.slice(0, 25) : [];
  if (rawVideos.length === 0) {
    res.status(400).json({ error: 'No videos provided for metadata generation.' });
    return;
  }
  const normalized: Array<{ id: string; title: string; durationSec: number; reactions: number; description: string }> = rawVideos.map((v: Record<string, unknown>, idx: number) => ({
    id: typeof v?.['id'] === 'string' ? v['id'].slice(0, 120) : `v_${idx + 1}`,
    title: typeof v?.['title'] === 'string' ? v['title'].slice(0, 160) : '',
    durationSec: typeof v?.['durationSec'] === 'number' ? v['durationSec'] : 0,
    reactions: typeof v?.['reactions'] === 'number' ? v['reactions'] : 0,
    description: typeof v?.['description'] === 'string' ? v['description'].slice(0, 220) : '',
  }));

  try {
    const promptLines = normalized.map(
      (v, i) => `${i + 1}. id="${v.id}" | ${v.durationSec}s | ${v.reactions} rx | title="${v.title}" | desc="${v.description}"`,
    );
    const result = await runAI({
      provider,
      thinkingLevel: 'low',
      timeoutMs: 25_000,
      system:
        'You write distinct, high-CTR, retention-focused metadata for 30s+ short-form videos across YouTube Shorts, TikTok, Reels, and Pinterest. Return strictly valid JSON.',
      prompt: `Topic: "${topic}"
For EVERY video below, generate a unique punchy SEO title (max 62 chars), a 2-sentence retention description, a 0-3s opening hook line, 6-8 relevant hashtags starting with #, and 1 category (Gaming, Entertainment, Lifestyle, Design, Education, Music, Sports, Tech).

Videos:
${promptLines.join('\n')}`,
      jsonSchema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                seoTitle: { type: 'string' },
                seoDescription: { type: 'string' },
                seoHook: { type: 'string' },
                seoTags: { type: 'string' },
                seoCategory: { type: 'string' },
              },
              required: ['id', 'seoTitle', 'seoDescription', 'seoHook', 'seoTags', 'seoCategory'],
            },
          },
        },
        required: ['items'],
      },
    });
    const parsed = extractJsonObject<{ items?: Array<Record<string, unknown>> }>(result.text);
    res.json({
      ok: true,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      provider: result.provider,
      model: result.model,
    });
  } catch (err) {
    console.error('AI batch metadata error:', err);
    res.status(502).json({ error: err instanceof Error ? err.message : 'AI metadata generation failed.' });
  }
});

// 6b. Analytical Channel-Trained SEO Generator (used by 2-Click Autopilot Done flow)
app.post('/api/ai/analytical-metadata', async (req, res) => {
  const rawVideo = req.body?.video;
  if (!rawVideo || typeof rawVideo !== 'object') {
    res.status(400).json({ ok: false, error: 'Provide a valid video object.' });
    return;
  }
  const channelName =
    typeof req.body?.channelName === 'string' ? req.body.channelName.trim().slice(0, 60) : 'My Channel';
  const channelHandle =
    typeof req.body?.channelHandle === 'string' ? req.body.channelHandle.trim().slice(0, 40) : '';
  const nicheQuery =
    typeof req.body?.nicheQuery === 'string' ? req.body.nicheQuery.trim().slice(0, 120) : '';
  const postingTimes = Array.isArray(req.body?.postingTimes)
    ? req.body.postingTimes.filter((t: unknown): t is string => typeof t === 'string').slice(0, 5)
    : ['18:00', '21:00'];
  const provider = parseProviderChoice(req.body?.provider);
  const { language, contentMode, examples } = parseChannelExtras(req.body);
  const channelContext = buildExampleContextPrompt({ examples, contentMode, language });
  const learnedInsights =
    req.body?.learnedInsights && typeof req.body.learnedInsights === 'object'
      ? (req.body.learnedInsights as ChannelLearnedInsights)
      : undefined;
  const learnedPrompt = formatLearnedInsightsPrompt(learnedInsights);

  const vObj = rawVideo as Record<string, unknown>;
  const vTitle = typeof vObj['title'] === 'string' ? vObj['title'].slice(0, 180) : 'Untitled Reel';
  const vDesc = typeof vObj['description'] === 'string' ? vObj['description'].slice(0, 320) : '';
  const vDuration = Number(vObj['durationSec'] ?? 0);
  const vReactions = Number(vObj['reactions'] ?? 0);
  const vOutlier = Number(vObj['outlierRatio'] ?? 0);
  const vPart = vObj['seriesPartNumber'] !== undefined ? Number(vObj['seriesPartNumber']) : null;
  const vTags = Array.isArray(vObj['visualTags']) ? vObj['visualTags'].slice(0, 8).join(', ') : '';

  try {
    const result = await runAI({
      provider,
      preferLite: true,
      thinkingLevel: 'minimal',
      timeoutMs: 22_000,
      system:
        'You are an elite multi-platform viral packaging analyst for Instagram Reels, TikTok, YouTube Shorts, Facebook Reels, X (Twitter), and Pinterest Video across English, Hinglish (Roman Hindi + English), Hindi, Spanish, and Portuguese. Write UNIQUE, non-repetitive titles, descriptions, hooks, and platform-native hashtag sets optimized for EACH platform algorithm. When channel winner metrics are provided, incorporate the proven winning keywords, hook structures, and high-reach hashtags naturally. Return strictly valid JSON.',
      prompt: `Channel: "${channelName}" ${channelHandle ? `(${channelHandle})` : ''}
Niche: "${nicheQuery || 'Viral Short-Form'}"
Configured Posting Times: ${postingTimes.join(', ')}
${channelContext ? `\n${channelContext}\n` : ''}
${learnedPrompt ? `\n${learnedPrompt}\n` : ''}
Source Reel Metrics:
- Title: "${vTitle}"
- Description: "${vDesc}"
- Visual tags: ${vTags || 'none'}
- Duration: ${vDuration}s
- Reactions: ${vReactions}
- Outlier ratio: ${vOutlier}x
${vPart ? `- Multi-part episode: Part ${vPart}` : ''}

Produce fresh, publication-ready analytical packaging PLUS tailored per-platform copy:
- seoTitle: <= 62 chars, punchy curiosity gap in TARGET language (keep "Part X" if episodic).
- seoHook: 0-3s spoken/text hook line that stops the scroll.
- seoDescription: 2 concise engaging sentences + 1 subtle comment CTA.
- seoTags: 8-10 space-separated hashtags starting with #.
- seoCategory: 1 word (Entertainment, Gaming, Food, Comedy, Storytelling, Lifestyle, Education, Tech).
- viralReason: 1 crisp sentence citing duration, outlier ratio, and hook strength.
- bestPostingTip: 1 short sentence tying this clip to posting times (${postingTimes.join(', ')}).
- platformCopy: DISTINCT native copy for youtube, tiktok, instagram, facebook, twitter (X <=240 chars, max 2 hashtags!), and pinterest.`,
      jsonSchema: {
        type: 'object',
        properties: {
          seoTitle: { type: 'string' },
          seoHook: { type: 'string' },
          seoDescription: { type: 'string' },
          seoTags: { type: 'string' },
          seoCategory: { type: 'string' },
          viralReason: { type: 'string' },
          bestPostingTip: { type: 'string' },
          platformCopy: {
            type: 'object',
            properties: {
              youtube: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  keywords: { type: 'array', items: { type: 'string' } },
                  category: { type: 'string' },
                },
                required: ['title', 'description', 'hashtags', 'keywords', 'category'],
              },
              tiktok: {
                type: 'object',
                properties: {
                  caption: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  shortDescription: { type: 'string' },
                },
                required: ['caption', 'hashtags', 'shortDescription'],
              },
              instagram: {
                type: 'object',
                properties: {
                  caption: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  coverSuggestion: { type: 'string' },
                },
                required: ['caption', 'hashtags', 'coverSuggestion'],
              },
              facebook: {
                type: 'object',
                properties: {
                  description: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                },
                required: ['description', 'hashtags'],
              },
              twitter: {
                type: 'object',
                properties: {
                  text: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  replyHook: { type: 'string' },
                },
                required: ['text', 'hashtags', 'replyHook'],
              },
              pinterest: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string' },
                  topics: { type: 'array', items: { type: 'string' } },
                  board: { type: 'string' },
                  destinationLink: { type: 'string' },
                },
                required: ['title', 'description', 'topics', 'board', 'destinationLink'],
              },
            },
            required: ['youtube', 'tiktok', 'instagram', 'facebook', 'twitter', 'pinterest'],
          },
        },
        required: [
          'seoTitle',
          'seoHook',
          'seoDescription',
          'seoTags',
          'seoCategory',
          'viralReason',
          'bestPostingTip',
          'platformCopy',
        ],
      },
    });

    const parsed = extractJsonObject<{
      seoTitle?: string;
      seoHook?: string;
      seoDescription?: string;
      seoTags?: string;
      seoCategory?: string;
      viralReason?: string;
      bestPostingTip?: string;
      platformCopy?: Record<string, unknown>;
    }>(result.text);

    res.json({
      ok: true,
      seo: {
        seoTitle: (parsed.seoTitle || vTitle).trim().slice(0, 80),
        seoHook: (parsed.seoHook || '').trim().slice(0, 180),
        seoDescription: (parsed.seoDescription || vDesc).trim().slice(0, 500),
        seoTags: (parsed.seoTags || '').trim().slice(0, 320),
        seoCategory: (parsed.seoCategory || 'Entertainment').trim().slice(0, 40),
        viralReason: (parsed.viralReason || '').trim().slice(0, 220),
        bestPostingTip: (parsed.bestPostingTip || '').trim().slice(0, 180),
        platformCopy: parsed.platformCopy ?? undefined,
      },
      provider: result.provider,
      model: result.model,
    });
  } catch (err) {
    console.error('Analytical metadata error:', err);
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not generate analytical SEO packaging.',
    });
  }
});

// 7. Single-video multi-platform AI metadata generator (for Studio & Queue re-gen)
app.post('/api/ai/metadata', async (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 160) : '';
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 600) : '';
  const niche = typeof req.body?.niche === 'string' ? req.body.niche.trim().slice(0, 80) : 'Viral Short-Form';
  const language = typeof req.body?.language === 'string' ? req.body.language.trim().slice(0, 24) : 'english';
  const learnedInsights =
    req.body?.learnedInsights && typeof req.body.learnedInsights === 'object'
      ? (req.body.learnedInsights as ChannelLearnedInsights)
      : undefined;
  const learnedPrompt = formatLearnedInsightsPrompt(learnedInsights);
  const provider = parseProviderChoice(req.body?.provider);
  if (!title) {
    res.status(400).json({ error: 'Enter a video title or topic first.' });
    return;
  }
  try {
    const result = await runAI({
      provider,
      preferLite: true,
      thinkingLevel: 'minimal',
      system:
        'You are a multi-platform video growth copywriter optimizing distinctly for YouTube Shorts, TikTok, Instagram Reels, Facebook Reels, X (Twitter), and Pinterest Video Pins. Never repeat the same caption across platforms — tailor length, hook, CTA, and hashtag count natively for each algorithm. Return strict JSON.',
      prompt: `Title/Concept: "${title}"
Niche: "${niche}"
Target Language: ${language}
Notes: "${notes}"
${learnedPrompt ? `\n${learnedPrompt}\n` : ''}
Write tailored, non-repetitive copy for all 6 platforms (X/Twitter MUST be <=240 chars with max 2 hashtags!).`,
      jsonSchema: {
        type: 'object',
        properties: {
          youtube: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
              keywords: { type: 'array', items: { type: 'string' } },
              category: { type: 'string' },
            },
            required: ['title', 'description', 'hashtags', 'keywords', 'category'],
          },
          tiktok: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
              shortDescription: { type: 'string' },
            },
            required: ['caption', 'hashtags', 'shortDescription'],
          },
          instagram: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
              coverSuggestion: { type: 'string' },
            },
            required: ['caption', 'hashtags', 'coverSuggestion'],
          },
          facebook: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
            },
            required: ['description', 'hashtags'],
          },
          twitter: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
              replyHook: { type: 'string' },
            },
            required: ['text', 'hashtags', 'replyHook'],
          },
          pinterest: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              topics: { type: 'array', items: { type: 'string' } },
              board: { type: 'string' },
              destinationLink: { type: 'string' },
            },
            required: ['title', 'description', 'topics', 'board', 'destinationLink'],
          },
        },
        required: ['youtube', 'tiktok', 'instagram', 'facebook', 'twitter', 'pinterest'],
      },
    });
    res.json({ ok: true, metadata: extractJsonObject(result.text), provider: result.provider, model: result.model });
  } catch (err) {
    console.error('AI metadata error:', err);
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to generate platform metadata.' });
  }
});

// 8. AI Analytics Recommendations
app.post('/api/ai/recommendations', async (req, res) => {
  try {
    const summary = req.body?.summary;
    const provider = parseProviderChoice(req.body?.provider);
    if (!summary) {
      res.status(400).json({ error: 'Analytics summary is required' });
      return;
    }
    const result = await runAI({
      provider,
      thinkingLevel: 'low',
      system:
        'You are a quantitative social media growth analyst. Provide 4 concise, actionable recommendations tied directly to the provided numbers. Return strict JSON.',
      prompt: `Analyze this 30s+ video dataset & performance snapshot and return recommendations:\n${JSON.stringify(summary).slice(0, 4500)}`,
      jsonSchema: {
        type: 'object',
        properties: {
          recommendations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                platform: { type: 'string' },
                impact: { type: 'string' },
                action: { type: 'string' },
              },
              required: ['title', 'platform', 'impact', 'action'],
            },
          },
        },
        required: ['recommendations'],
      },
    });
    res.json({ ...extractJsonObject<Record<string, unknown>>(result.text), provider: result.provider, model: result.model });
  } catch (err) {
    console.error('AI recommendations error:', err);
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to generate recommendations.' });
  }
});

// 9. Pinterest Link Extractor + Stream Parser
async function fetchAllowedHtml(
  initialUrl: URL,
  validator: (raw: string) => URL | null,
  maxBytes = 2_500_000,
): Promise<{ html: string; finalUrl: string } | null> {
  let current = initialUrl;
  for (let hops = 0; hops < 5; hops++) {
    const resp = await fetch(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) return null;
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch {
        return null;
      }
      const allowed = validator(nextUrl.toString());
      if (!allowed) return null;
      current = allowed;
      continue;
    }
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) return null;
    const reader = resp.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        chunks.push(value.subarray(0, Math.max(0, maxBytes - (totalBytes - value.byteLength))));
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    return { html: Buffer.concat(chunks).toString('utf-8'), finalUrl: current.toString() };
  }
  return null;
}

app.post('/api/pinterest/extract', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim().slice(0, 600) : '';
  if (!rawUrl) {
    res.status(400).json({ error: 'Paste a Pinterest link (pinterest.com/pin/... or pin.it/...) or stream URL.' });
    return;
  }
  if (isAllowedPinimgMediaUrl(rawUrl)) {
    const variants = parsePastedStreamUrls(rawUrl);
    const primary = variants[0];
    res.json({
      ok: true,
      sourceUrl: rawUrl,
      finalUrl: rawUrl,
      blocked: false,
      title: primary?.kind === 'video' ? 'Pinterest Video Stream' : 'Pinterest HD Media',
      description: 'Direct Pinterest CDN link detected and ready.',
      mediaType: primary?.kind || 'video',
      thumbnailUrl: primary?.kind === 'image' ? primary.url : undefined,
      variants,
      message:
        primary?.format === 'm3u8'
          ? 'HLS stream detected. Click Download MP4 to convert via ffmpeg.'
          : 'Direct media link ready to download.',
    });
    return;
  }
  const allowedPage = isAllowedPinterestPageUrl(rawUrl);
  if (!allowedPage) {
    res.status(400).json({ error: 'Only HTTPS Pinterest links (pinterest.com, pin.it) or pinimg.com media URLs are supported.' });
    return;
  }
  try {
    const fetched = await fetchAllowedHtml(allowedPage, isAllowedPinterestPageUrl);
    if (!fetched) {
      res.status(502).json({ error: 'Could not read that Pinterest page. Try pasting the direct stream URL.' });
      return;
    }
    const parsed = parsePinterestMediaFromHtml(fetched.html, fetched.finalUrl);
    res.json({
      ok: true,
      sourceUrl: rawUrl,
      finalUrl: fetched.finalUrl,
      blocked: parsed.variants.length === 0,
      ...parsed,
      message: parsed.variants.length === 0 ? 'No playable streams found in HTML. Paste direct CDN URL instead.' : undefined,
    });
  } catch (err) {
    console.error('Pinterest extract error:', err);
    res.status(502).json({ error: 'Extraction timed out or failed.' });
  }
});

app.post('/api/pinterest/parse-streams', (req, res) => {
  const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
  const variants = parsePastedStreamUrls(rawText);
  if (variants.length === 0) {
    res.status(400).json({ error: 'No valid pinimg.com media URLs found.' });
    return;
  }
  res.json({ ok: true, count: variants.length, variants });
});

const ALLOWED_HLS_SEGMENT_TYPES = new Set([
  'video/mp4',
  'audio/mp4',
  'application/mp4',
  'video/iso.segment',
  'video/webm',
  'video/mp2t',
  'video/quicktime',
  'audio/aac',
  'audio/mpeg',
  'application/octet-stream',
]);

// 9b. CORS-Safe HLS Manifest & Byte-Range Media Proxy (strictly *.pinimg.com)
app.get('/api/pinterest/hls-proxy', async (req, res) => {
  const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
  let current = isAllowedPinimgMediaUrl(rawUrl);
  if (!current) {
    res.status(400).json({ error: 'Only HTTPS *.pinimg.com media URLs are allowed.' });
    return;
  }
  const rangeHeader = typeof req.headers['range'] === 'string' ? req.headers['range'].trim() : '';
  try {
    let upstream: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (compatible; SyncFlowStudio/1.0)',
        Referer: 'https://www.pinterest.com/',
      };
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        headers['Range'] = rangeHeader;
      }
      const resp = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(25_000),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) break;
        const nextUrl = isAllowedPinimgMediaUrl(new URL(loc, current).toString());
        if (!nextUrl) {
          res.status(403).json({ error: 'Redirect target outside allowed media host.' });
          return;
        }
        current = nextUrl;
        continue;
      }
      upstream = resp;
      break;
    }

    if (!upstream || (upstream.status !== 200 && upstream.status !== 206) || !upstream.body) {
      res.status(502).json({ error: 'Could not load video stream from Pinterest CDN.' });
      return;
    }

    const contentType = (upstream.headers.get('content-type') || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase();

    if (isHlsManifestResponse(current, contentType)) {
      const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
      const declaredManifestLen = Number(upstream.headers.get('content-length') || '0');
      if (declaredManifestLen > MAX_MANIFEST_BYTES) {
        res.status(413).json({ error: 'HLS manifest exceeds safety limit.' });
        return;
      }
      const manifestText = await upstream.text();
      if (manifestText.length > MAX_MANIFEST_BYTES) {
        res.status(413).json({ error: 'HLS manifest exceeds safety limit.' });
        return;
      }
      const rewritten = rewriteM3u8Manifest(manifestText, current.toString());
      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(rewritten);
      return;
    }

    if (!ALLOWED_HLS_SEGMENT_TYPES.has(contentType)) {
      res.status(415).json({ error: `Unsupported stream segment type: ${contentType}` });
      return;
    }

    const MAX_STREAM_BYTES = 100 * 1024 * 1024;
    const contentLengthHeader = upstream.headers.get('content-length');
    const contentLength = Number(contentLengthHeader || '0');
    if (contentLength > MAX_STREAM_BYTES) {
      res.status(413).json({ error: 'Stream segment exceeds the 100 MB safety limit.' });
      return;
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    if (contentLengthHeader) res.setHeader('Content-Length', contentLengthHeader);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const reader = upstream.body.getReader();
    let sentBytes = 0;
    req.on('close', () => {
      reader.cancel().catch(() => undefined);
    });
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sentBytes += value.byteLength;
      if (sentBytes > MAX_STREAM_BYTES) {
        await reader.cancel();
        res.destroy();
        return;
      }
      if (!res.write(value)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    console.error('HLS proxy error:', err);
    if (!res.headersSent) res.status(502).json({ error: 'Video stream proxy failed or timed out.' });
    else res.end();
  }
});

// 10. Download Proxy
app.get('/api/pinterest/download', async (req, res) => {
  const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
  const rawFilename = typeof req.query['filename'] === 'string' ? req.query['filename'].trim() : 'pinterest-media';
  let current = isAllowedPinimgMediaUrl(rawUrl);
  if (!current) {
    res.status(400).json({ error: 'Only HTTPS *.pinimg.com media URLs are allowed.' });
    return;
  }
  try {
    let upstream: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      const resp = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SyncFlowStudio/1.0)',
          Referer: 'https://www.pinterest.com/',
        },
        signal: AbortSignal.timeout(25_000),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) break;
        const nextUrl = isAllowedPinimgMediaUrl(new URL(loc, current).toString());
        if (!nextUrl) {
          res.status(403).json({ error: 'Redirect target outside allowed media host.' });
          return;
        }
        current = nextUrl;
        continue;
      }
      upstream = resp;
      break;
    }
    if (!upstream || !upstream.ok || !upstream.body) {
      res.status(502).json({ error: 'Could not download media from Pinterest CDN.' });
      return;
    }
    const contentType = (upstream.headers.get('content-type') || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!ALLOWED_MEDIA_CONTENT_TYPES.includes(contentType)) {
      res.status(415).json({ error: `Unsupported media content type: ${contentType}` });
      return;
    }
    const contentLength = Number(upstream.headers.get('content-length') || '0');
    const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
    if (contentLength > MAX_DOWNLOAD_BYTES) {
      res.status(413).json({ error: 'File exceeds the 100 MB safety limit.' });
      return;
    }
    const extFromPath = path.extname(current.pathname).replace('.', '') || 'mp4';
    const filename = sanitizeDownloadFilename(rawFilename.replace(/\.[^.]+$/, ''), extFromPath);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reader = upstream.body.getReader();
    let sentBytes = 0;
    req.on('close', () => {
      reader.cancel().catch(() => undefined);
    });
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sentBytes += value.byteLength;
      if (sentBytes > MAX_DOWNLOAD_BYTES) {
        await reader.cancel();
        res.destroy();
        return;
      }
      if (!res.write(value)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    console.error('Download proxy error:', err);
    if (!res.headersSent) res.status(502).json({ error: 'Media download failed or timed out.' });
    else res.end();
  }
});

// 10b. Find Missing Parts of a Multi-Part Series (Part 1 / Part 2 / Part 3)
app.post('/api/pinterest/find-series', async (req, res) => {
  const rawVideo = req.body?.video;
  const topicHint = typeof req.body?.topicHint === 'string' ? req.body.topicHint.trim().slice(0, 80) : '';
  const minDurationSec = clampDurationBound(req.body?.minDuration, 15) ?? 15;
  if (!rawVideo || typeof rawVideo !== 'object' || typeof rawVideo.title !== 'string') {
    res.status(400).json({ ok: false, error: 'Provide a valid video object to locate missing parts.' });
    return;
  }

  const lookupQueries = buildSeriesLookupQueries(rawVideo, topicHint);
  if (lookupQueries.length === 0) {
    res.status(400).json({ ok: false, error: 'Could not extract a series title from this video.' });
    return;
  }

  try {
    const outcome = await searchPinterest(lookupQueries[0], 30, {
      minDurationSec,
      maxDurationSec: null,
      excludePromoted: true,
      customQueries: lookupQueries,
      minPoolSize: 30,
    });

    const { videos: annotated } = annotateSeriesMetadata(outcome.results);
    const seen = new Set<string>();
    const combined = [
      ...(rawVideo.videoUrl ? [rawVideo] : []),
      ...annotated,
    ];

    const matched: typeof annotated = [];
    for (const item of combined) {
      const dedupeKey = item.videoUrl || item.id;
      if (!dedupeKey || seen.has(dedupeKey)) continue;

      if (!isSeriesEpisodeMatch(rawVideo, item, topicHint)) continue;
      seen.add(dedupeKey);
      matched.push(item);
    }

    // Order strictly Part 1 -> Part 2 -> Part 3 -> ... (unnumbered at the end)
    matched.sort((a, b) => {
      const pa = a.seriesPartNumber ?? 99;
      const pb = b.seriesPartNumber ?? 99;
      if (pa !== pb) return pa - pb;
      return (b.reactions ?? 0) - (a.reactions ?? 0);
    });

    res.json({
      ok: true,
      lookupQueries,
      parts: matched.slice(0, 8),
    });
  } catch (err) {
    console.error('Find series error:', err);
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to search for related series parts.',
    });
  }
});

// 10c. Server-Side FFmpeg Stitcher: Merge Part 1 + Part 2 + Part 3 into One Clean MP4
app.post('/api/pinterest/merge-series', async (req, res) => {
  const rawParts = Array.isArray(req.body?.parts) ? req.body.parts.slice(0, 6) : [];
  const rawSeriesTitle =
    typeof req.body?.seriesTitle === 'string' && req.body.seriesTitle.trim()
      ? req.body.seriesTitle.trim().slice(0, 120)
      : 'SyncFlow-Full-Series';

  if (rawParts.length < 2) {
    res.status(400).json({ error: 'Select at least 2 parts to stitch into a single video.' });
    return;
  }

  const validUrls: string[] = [];
  for (const part of rawParts) {
    const rawUrl = typeof part?.videoUrl === 'string' ? part.videoUrl.trim() : '';
    const safe = isAllowedPinimgMediaUrl(rawUrl);
    if (!safe) {
      res.status(400).json({ error: 'All series part URLs must be valid HTTPS *.pinimg.com media URLs.' });
      return;
    }
    validUrls.push(safe.toString());
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow_series_'));
  const cleanup = () => {
    fs.rm(workDir, { recursive: true, force: true }, () => undefined);
  };

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      aborted = true;
      cleanup();
    }
  });

  const runFfmpeg = (args: string[], timeoutMs = 60_000) =>
    new Promise<void>((resolve, reject) => {
      const proc = spawn(FFMPEG_BIN, args, { shell: false });
      let stderr = '';
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new Error('FFmpeg step timed out.'));
      }, timeoutMs);
      proc.stderr.on('data', (c) => {
        if (stderr.length < 1500) stderr += String(c);
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(0, 240)}`));
      });
    });

  try {
    const segmentPaths: string[] = [];
    for (let i = 0; i < validUrls.length; i++) {
      if (aborted) return;
      const outSeg = path.join(workDir, `part_${i + 1}.mp4`);
      // Normalize every part to 720x1280 @ 30fps, H.264 + AAC so concat is always seamless without desync
      await runFfmpeg([
        '-y',
        '-headers',
        'Referer: https://www.pinterest.com/\r\n',
        '-i',
        validUrls[i],
        '-vf',
        'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'veryfast',
        '-crf',
        '24',
        '-c:a',
        'aac',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-map_metadata',
        '-1',
        '-movflags',
        '+faststart',
        outSeg,
      ]);
      segmentPaths.push(outSeg);
    }

    const listPath = path.join(workDir, 'concat.txt');
    const concatContent = segmentPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n');
    fs.writeFileSync(listPath, concatContent, 'utf8');

    const finalOut = path.join(workDir, 'merged.mp4');
    await runFfmpeg([
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      '-movflags',
      '+faststart',
      finalOut,
    ]);

    const stat = fs.statSync(finalOut);
    if (stat.size === 0 || stat.size > 150 * 1024 * 1024) {
      cleanup();
      res.status(stat.size === 0 ? 502 : 413).json({ error: 'Merged video size out of bounds.' });
      return;
    }

    const filename = sanitizeDownloadFilename(`${rawSeriesTitle}-full-series`, 'mp4');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = fs.createReadStream(finalOut);
    stream.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
  } catch (err) {
    cleanup();
    console.error('Merge series error:', err);
    if (!res.headersSent) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Could not stitch series parts on server.',
      });
    }
  }
});

// 11. Server-Side FFmpeg HLS -> Clean Metadata-Scrubbed MP4
app.post('/api/pinterest/convert-hls', (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : 'pinterest-video';
  const customMeta = sanitizeCustomMetadata(req.body?.metadata);
  if (!customMeta.title && rawTitle) customMeta.title = rawTitle.replace(/[\r\n\0]+/g, ' ').slice(0, 160);
  const validUrl = isAllowedPinimgHlsUrl(rawUrl);
  if (!validUrl) {
    res.status(400).json({ error: 'Only HTTPS *.pinimg.com/*.m3u8 HLS stream URLs are allowed.' });
    return;
  }
  const filename = sanitizeDownloadFilename(customMeta.title || rawTitle, 'mp4');
  const tmpRoot = path.resolve(os.tmpdir());
  const tempPath = path.resolve(tmpRoot, `syncflow_${crypto.randomUUID()}.mp4`);
  if (!tempPath.startsWith(tmpRoot + path.sep)) {
    res.status(500).json({ error: 'Invalid temporary output path.' });
    return;
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.unlink(tempPath, () => undefined);
  };
  const ffmpegArgs = buildMetadataScrubFfmpegArgs({
    input: validUrl.toString(),
    outputPath: tempPath,
    isRemoteUrl: true,
    metadata: customMeta,
  });
  const proc = spawn(FFMPEG_BIN, ffmpegArgs, { shell: false });
  let stderr = '';
  let killedForTimeout = false;
  const timer = setTimeout(() => {
    killedForTimeout = true;
    proc.kill('SIGKILL');
  }, 90_000);
  res.on('close', () => {
    if (!res.writableEnded) {
      proc.kill('SIGKILL');
      cleanup();
    }
  });
  proc.stderr.on('data', (chunk) => {
    if (stderr.length < 2000) stderr += String(chunk);
  });
  proc.on('error', (err) => {
    clearTimeout(timer);
    cleanup();
    console.error('ffmpeg spawn error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Video converter (ffmpeg) could not start.' });
  });
  proc.on('close', (code) => {
    clearTimeout(timer);
    if (killedForTimeout) {
      cleanup();
      if (!res.headersSent) res.status(504).json({ error: 'Video conversion timed out after 90s.' });
      return;
    }
    if (code !== 0 || !fs.existsSync(tempPath)) {
      cleanup();
      console.error('ffmpeg exit error:', code, stderr.slice(0, 400));
      if (!res.headersSent) {
        res.status(502).json({ error: 'Could not convert this .m3u8 stream on the server. Copy the ffmpeg command to run locally.' });
      }
      return;
    }
    const stat = fs.statSync(tempPath);
    if (stat.size === 0 || stat.size > 120 * 1024 * 1024) {
      cleanup();
      if (!res.headersSent) res.status(stat.size === 0 ? 502 : 413).json({ error: 'Converted MP4 invalid size.' });
      return;
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = fs.createReadStream(tempPath);
    stream.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      res.destroy();
    });
    stream.pipe(res);
  });
});

// 11b. Download Real Video MP4 + Scrub Metadata + Subtle Bottom Watermark (FFmpeg)
app.post('/api/pinterest/process-video', async (req, res) => {
  const rawUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl.trim() : '';
  const safeUrl = isAllowedPinimgMediaUrl(rawUrl);
  if (!safeUrl) {
    res.status(400).json({ error: 'Only HTTPS *.pinimg.com video URLs are allowed.' });
    return;
  }
  const pathLower = safeUrl.pathname.toLowerCase();
  if (/\.(jpg|jpeg|png|webp|gif)$/.test(pathLower)) {
    res.status(400).json({ error: 'Expected a real video stream URL, not an image.' });
    return;
  }

  const customMeta = sanitizeCustomMetadata(req.body?.metadata);
  const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : 'syncflow-reel';
  if (!customMeta.title) customMeta.title = rawTitle.replace(/[\r\n\0]+/g, ' ').slice(0, 160);

  const wmObj = req.body?.watermark && typeof req.body.watermark === 'object' ? (req.body.watermark as Record<string, unknown>) : {};
  const wmEnabled = wmObj['enabled'] !== false;
  const wmText = wmEnabled ? sanitizeWatermarkText(String(wmObj['text'] ?? '')) : '';
  const wmPosRaw = typeof wmObj['position'] === 'string' ? wmObj['position'] : 'bottom-right';
  const wmPosition = (VALID_WM_POSITIONS.has(wmPosRaw as WatermarkPosition) ? wmPosRaw : 'bottom-right') as WatermarkPosition;
  const wmOpacityNum = Number(wmObj['opacity']);
  const wmOpacity = Number.isFinite(wmOpacityNum) ? Math.min(0.95, Math.max(0.2, wmOpacityNum)) : 0.65;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow_wm_'));
  const outPath = path.join(workDir, 'output.mp4');
  const textFilePath = path.join(workDir, 'watermark.txt');
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.rm(workDir, { recursive: true, force: true }, () => undefined);
  };

  const applyWatermark = Boolean(wmEnabled && wmText && fs.existsSync(WATERMARK_FONT_PATH));
  const args: string[] = [
    '-y',
    '-headers',
    'Referer: https://www.pinterest.com/\r\n',
    '-i',
    safeUrl.toString(),
  ];

  if (applyWatermark) {
    // Write watermark safely to UTF-8 textfile so user input is NEVER interpolated into FFmpeg filter syntax
    fs.writeFileSync(textFilePath, wmText, 'utf8');
    const escFont = escapeFfmpegFilterPath(WATERMARK_FONT_PATH);
    const escTextFile = escapeFfmpegFilterPath(textFilePath);
    const xExpr =
      wmPosition === 'bottom-left'
        ? '28'
        : wmPosition === 'bottom-center'
          ? '(w-text_w)/2'
          : 'w-text_w-28';
    const yExpr = 'h-text_h-34';
    const filter = `drawtext=fontfile='${escFont}':textfile='${escTextFile}':expansion=none:fontsize=max(18\\,h/40):fontcolor=white@${wmOpacity.toFixed(2)}:shadowcolor=black@0.45:shadowx=2:shadowy=2:x=${xExpr}:y=${yExpr}`;
    args.push(
      '-vf',
      filter,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-c:a',
      'aac',
      '-ar',
      '44100',
      '-ac',
      '2',
    );
  } else {
    args.push('-c', 'copy');
  }

  args.push('-map_metadata', '-1');
  if (customMeta.title) args.push('-metadata', `title=${customMeta.title}`);
  if (customMeta.description) {
    args.push('-metadata', `comment=${customMeta.description}`);
    args.push('-metadata', `description=${customMeta.description}`);
  }
  if (customMeta.tags) args.push('-metadata', `keywords=${customMeta.tags}`);
  if (customMeta.artist) args.push('-metadata', `artist=${customMeta.artist}`);
  if (customMeta.genre) args.push('-metadata', `genre=${customMeta.genre}`);
  args.push('-movflags', '+faststart', outPath);

  const proc = spawn(FFMPEG_BIN, args, { shell: false });
  let stderr = '';
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGKILL');
  }, 110_000);

  res.on('close', () => {
    if (!res.writableEnded) {
      proc.kill('SIGKILL');
      cleanup();
    }
  });

  proc.stderr.on('data', (chunk) => {
    if (stderr.length < 2400) stderr += String(chunk);
  });
  proc.on('error', (err) => {
    clearTimeout(timer);
    cleanup();
    console.error('process-video spawn error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Video processor (ffmpeg) could not start.' });
  });
  proc.on('close', (code) => {
    clearTimeout(timer);
    if (timedOut) {
      cleanup();
      if (!res.headersSent) res.status(504).json({ error: 'Video watermarking timed out.' });
      return;
    }
    if (code !== 0 || !fs.existsSync(outPath)) {
      cleanup();
      console.error('process-video ffmpeg error:', code, stderr.slice(-400));
      if (!res.headersSent) {
        res.status(502).json({ error: 'Could not download or watermark this video stream.' });
      }
      return;
    }
    const stat = fs.statSync(outPath);
    if (stat.size < 1024 || stat.size > 150 * 1024 * 1024) {
      cleanup();
      if (!res.headersSent) {
        res.status(stat.size < 1024 ? 502 : 413).json({ error: 'Processed MP4 size out of bounds.' });
      }
      return;
    }
    const filename = sanitizeDownloadFilename(customMeta.title || rawTitle, 'mp4');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Watermark-Applied', applyWatermark ? 'true' : 'false');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = fs.createReadStream(outPath);
    stream.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      res.destroy();
    });
    stream.pipe(res);
  });
});

// 11c. TikTok No-Login, No-Watermark High-Quality Video Resolver & Downloader
app.post('/api/tiktok/resolve', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim().slice(0, 600) : '';
  if (!rawUrl) {
    res.status(400).json({ ok: false, error: 'Paste a public TikTok video link first.' });
    return;
  }
  try {
    const video = await resolveTikTokNoWatermark(rawUrl);
    res.json({ ok: true, video });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not resolve this TikTok video.',
    });
  }
});

app.get('/api/tiktok/download', async (req, res) => {
  const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
  const rawFilename = typeof req.query['filename'] === 'string' ? req.query['filename'].trim() : 'tiktok-hd-nowm';
  let current = isAllowedTikTokMediaUrl(rawUrl);
  if (!current) {
    res.status(400).json({ error: 'Only HTTPS TikTok CDN media URLs are allowed.' });
    return;
  }
  try {
    let upstream: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      const resp = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.tiktok.com/',
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) break;
        const nextUrl = isAllowedTikTokMediaUrl(new URL(loc, current).toString());
        if (!nextUrl) {
          res.status(403).json({ error: 'Redirect target outside allowed TikTok CDN hosts.' });
          return;
        }
        current = nextUrl;
        continue;
      }
      upstream = resp;
      break;
    }
    if (!upstream || !upstream.ok || !upstream.body) {
      res.status(502).json({ error: 'Could not download TikTok video stream. Try resolving the link again.' });
      return;
    }
    const contentLength = Number(upstream.headers.get('content-length') || '0');
    const MAX_BYTES = 150 * 1024 * 1024;
    if (contentLength > MAX_BYTES) {
      res.status(413).json({ error: 'TikTok file exceeds the 150 MB safety limit.' });
      return;
    }
    const filename = sanitizeDownloadFilename(rawFilename.replace(/\.[^.]+$/, ''), 'mp4');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (contentLength > 0) res.setHeader('Content-Length', String(contentLength));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reader = upstream.body.getReader();
    let sent = 0;
    req.on('close', () => {
      reader.cancel().catch(() => undefined);
    });
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sent += value.byteLength;
      if (sent > MAX_BYTES) {
        await reader.cancel();
        res.destroy();
        return;
      }
      if (!res.write(value)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    console.error('TikTok download error:', err);
    if (!res.headersSent) res.status(502).json({ error: 'TikTok download failed or timed out.' });
    else res.end();
  }
});

app.post('/api/tiktok/process-video', async (req, res) => {
  const rawUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl.trim() : '';
  const safeUrl = isAllowedTikTokMediaUrl(rawUrl);
  if (!safeUrl) {
    res.status(400).json({ error: 'Only HTTPS TikTok CDN video URLs are allowed.' });
    return;
  }
  const customMeta = sanitizeCustomMetadata(req.body?.metadata);
  const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : 'tiktok-reel';
  if (!customMeta.title) customMeta.title = rawTitle.replace(/[\r\n\0]+/g, ' ').slice(0, 160);

  const wmObj = req.body?.watermark && typeof req.body.watermark === 'object' ? (req.body.watermark as Record<string, unknown>) : {};
  const wmEnabled = wmObj['enabled'] !== false;
  const wmText = wmEnabled ? sanitizeWatermarkText(String(wmObj['text'] ?? '')) : '';
  const wmPosRaw = typeof wmObj['position'] === 'string' ? wmObj['position'] : 'bottom-right';
  const wmPosition = (VALID_WM_POSITIONS.has(wmPosRaw as WatermarkPosition) ? wmPosRaw : 'bottom-right') as WatermarkPosition;
  const wmOpacityNum = Number(wmObj['opacity']);
  const wmOpacity = Number.isFinite(wmOpacityNum) ? Math.min(0.95, Math.max(0.2, wmOpacityNum)) : 0.65;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow_tt_'));
  const inPath = path.join(workDir, 'input.mp4');
  const outPath = path.join(workDir, 'output.mp4');
  const textFilePath = path.join(workDir, 'watermark.txt');
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.rm(workDir, { recursive: true, force: true }, () => undefined);
  };

  try {
    // Download no-watermark MP4 cleanly with redirect host validation first
    let current = safeUrl;
    let upstream: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      const resp = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://www.tiktok.com/',
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) break;
        const nextUrl = isAllowedTikTokMediaUrl(new URL(loc, current).toString());
        if (!nextUrl) throw new Error('Redirect target outside allowed TikTok CDN hosts.');
        current = nextUrl;
        continue;
      }
      upstream = resp;
      break;
    }
    if (!upstream || !upstream.ok || !upstream.body) {
      cleanup();
      res.status(502).json({ error: 'Could not fetch TikTok video stream.' });
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length < 1024 || buf.length > 150 * 1024 * 1024) {
      cleanup();
      res.status(buf.length < 1024 ? 502 : 413).json({ error: 'TikTok video size out of bounds.' });
      return;
    }
    fs.writeFileSync(inPath, buf);

    const applyWatermark = Boolean(wmEnabled && wmText && fs.existsSync(WATERMARK_FONT_PATH));
    const args: string[] = ['-y', '-i', inPath];
    if (applyWatermark) {
      fs.writeFileSync(textFilePath, wmText, 'utf8');
      const escFont = escapeFfmpegFilterPath(WATERMARK_FONT_PATH);
      const escTextFile = escapeFfmpegFilterPath(textFilePath);
      const xExpr =
        wmPosition === 'bottom-left'
          ? '28'
          : wmPosition === 'bottom-center'
            ? '(w-text_w)/2'
            : 'w-text_w-28';
      const yExpr = 'h-text_h-34';
      const filter = `drawtext=fontfile='${escFont}':textfile='${escTextFile}':expansion=none:fontsize=max(18\\,h/40):fontcolor=white@${wmOpacity.toFixed(2)}:shadowcolor=black@0.45:shadowx=2:shadowy=2:x=${xExpr}:y=${yExpr}`;
      args.push('-vf', filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '22', '-c:a', 'aac', '-ar', '44100', '-ac', '2');
    } else {
      args.push('-c', 'copy');
    }
    args.push('-map_metadata', '-1');
    if (customMeta.title) args.push('-metadata', `title=${customMeta.title}`);
    if (customMeta.description) {
      args.push('-metadata', `comment=${customMeta.description}`);
      args.push('-metadata', `description=${customMeta.description}`);
    }
    if (customMeta.tags) args.push('-metadata', `keywords=${customMeta.tags}`);
    if (customMeta.artist) args.push('-metadata', `artist=${customMeta.artist}`);
    if (customMeta.genre) args.push('-metadata', `genre=${customMeta.genre}`);
    args.push('-movflags', '+faststart', outPath);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(FFMPEG_BIN, args, { shell: false });
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new Error('FFmpeg timed out.'));
      }, 110_000);
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg failed (${code})`));
      });
    });

    const stat = fs.statSync(outPath);
    const filename = sanitizeDownloadFilename(customMeta.title || rawTitle, 'mp4');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Watermark-Applied', applyWatermark ? 'true' : 'false');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = fs.createReadStream(outPath);
    stream.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      res.destroy();
    });
    stream.pipe(res);
  } catch (err) {
    cleanup();
    console.error('TikTok process-video error:', err);
    if (!res.headersSent) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Could not process TikTok video.' });
    }
  }
});

// 12. Local MP4 Metadata Scrubber
app.post(
  '/api/video/scrub-metadata',
  express.raw({ type: ['video/mp4', 'application/octet-stream'], limit: '60mb' }),
  (req, res) => {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length < 16 || body.subarray(4, 8).toString('ascii') !== 'ftyp') {
      res.status(400).json({ error: 'Upload a valid MP4 video file.' });
      return;
    }
    const customMeta: CustomVideoMetadata = {
      title: safeDecodeHeader(req.headers['x-meta-title'], 160),
      description: safeDecodeHeader(req.headers['x-meta-description'], 500),
      tags: safeDecodeHeader(req.headers['x-meta-tags'], 320),
      artist: safeDecodeHeader(req.headers['x-meta-artist'], 100),
      genre: safeDecodeHeader(req.headers['x-meta-genre'], 60),
    };
    const filename = sanitizeDownloadFilename(customMeta.title || 'clean-video', 'mp4');
    const tmpRoot = path.resolve(os.tmpdir());
    const id = crypto.randomUUID();
    const tempIn = path.resolve(tmpRoot, `syncflow_in_${id}.mp4`);
    const tempOut = path.resolve(tmpRoot, `syncflow_out_${id}.mp4`);
    if (!tempIn.startsWith(tmpRoot + path.sep) || !tempOut.startsWith(tmpRoot + path.sep)) {
      res.status(500).json({ error: 'Invalid temporary path.' });
      return;
    }
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      fs.unlink(tempIn, () => undefined);
      fs.unlink(tempOut, () => undefined);
    };
    try {
      fs.writeFileSync(tempIn, body);
    } catch {
      cleanup();
      res.status(500).json({ error: 'Could not buffer uploaded video.' });
      return;
    }
    const ffmpegArgs = buildMetadataScrubFfmpegArgs({
      input: tempIn,
      outputPath: tempOut,
      isRemoteUrl: false,
      metadata: customMeta,
    });
    const proc = spawn(FFMPEG_BIN, ffmpegArgs, { shell: false });
    let stderr = '';
    const timer = setTimeout(() => proc.kill('SIGKILL'), 60_000);
    proc.stderr.on('data', (chunk) => {
      if (stderr.length < 2000) stderr += String(chunk);
    });
    proc.on('error', () => {
      clearTimeout(timer);
      cleanup();
      if (!res.headersSent) res.status(500).json({ error: 'Metadata processor (ffmpeg) could not start.' });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(tempOut)) {
        cleanup();
        if (!res.headersSent) res.status(400).json({ error: 'Could not process this MP4 file.' });
        return;
      }
      const stat = fs.statSync(tempOut);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const stream = fs.createReadStream(tempOut);
      stream.on('close', cleanup);
      stream.on('error', () => {
        cleanup();
        res.destroy();
      });
      stream.pipe(res);
    });
  },
);

// 13. Context-Aware AI Chat Assistant (supports Google Search grounding)
app.post('/api/ai/chat', async (req, res) => {
  try {
    const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const context = typeof req.body?.context === 'string' ? req.body.context.trim().slice(0, 3000) : '';
    const useSearch = Boolean(req.body?.useSearch);
    const provider = parseProviderChoice(req.body?.provider);
    const trimmedHistory = rawMessages
      .slice(-10)
      .map((m: { role?: string; content?: string }) => ({
        role: m?.role === 'assistant' ? 'Assistant' : 'User',
        content: typeof m?.content === 'string' ? m.content.trim().slice(0, 2000) : '',
      }))
      .filter((m: { role: string; content: string }) => Boolean(m.content));
    if (trimmedHistory.length === 0) {
      res.status(400).json({ error: 'Enter a message to chat with the AI strategist.' });
      return;
    }
    const transcript = trimmedHistory.map((m: { role: string; content: string }) => `${m.role}: ${m.content}`).join('\n\n');
    const prompt = context
      ? `Active scraped dataset & video context:\n${context}\n\nConversation:\n${transcript}\n\nRespond clearly, concisely, and practically.`
      : `Conversation:\n${transcript}\n\nRespond clearly, concisely, and practically.`;
    const result = await runAI({
      provider,
      useSearch,
      system:
        'You are SyncFlow Growth Strategist, a direct, data-driven expert in 30s+ high-retention video curation, viral hooks, outlier analysis, ffmpeg metadata scrubbing, and monetization across YouTube Shorts, TikTok Creator Rewards (60s+), Instagram Reels, Facebook Reels, and Pinterest Video. Ground recommendations in real numbers when provided.',
      prompt,
      maxTokens: 1400,
    });
    res.json({
      reply: result.text,
      citations: result.citations,
      provider: result.provider,
      model: result.model,
    });
  } catch (err) {
    console.error('AI chat error:', err);
    const msg = err instanceof Error ? err.message : 'AI chat request failed.';
    res.status(msg.includes('not configured') ? 503 : 502).json({ error: msg });
  }
});

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      plugins: [
        {
          name: 'disable-vite-hmr-websocket-connect',
          transform(code, id) {
            if (!id.includes('vite/dist/client/client.mjs')) return null;
            return code
              .replaceAll('await wsTransport.connect(handlers);', 'return;')
              .replaceAll('wsTransport.send(data);', 'return;');
          },
        },
      ],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }
  app.listen(port, '0.0.0.0', () => {
    console.log(`SyncFlow Studio server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
