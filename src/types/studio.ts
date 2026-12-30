import { PlatformMetadata, SocialPlatform } from '../types';

export type AIProviderChoice = 'auto' | 'gemini' | 'groq';

export interface AIProviderStatus {
  groqConfigured: boolean;
  groqModel: string;
  geminiConfigured: boolean;
  geminiModel: string;
  activeDefault: 'groq' | 'gemini' | 'none';
}

export type AspectOrientation = 'vertical' | 'square' | 'landscape' | 'unknown';

export type VideoSortMode =
  | 'best_match'
  | 'viral_score'
  | 'outlier_ratio'
  | 'reactions'
  | 'duration'
  | 'velocity'
  | 'newest';

export type ContentFormatId =
  | 'auto'
  | 'story_pov'
  | 'ai_talking_food'
  | 'food_construction'
  | 'comparison_explainer'
  | 'any';

export interface TrendFormat {
  name: string;
  hookPattern: string;
  searchQuery: string;
  whyTrending: string;
  platforms: string[];
}

export interface TrendBlueprint {
  query: string;
  formatId?: Exclude<ContentFormatId, 'auto'>;
  wantPrompt?: string;
  avoidPrompt?: string;
  trendSummary: string;
  genericWarning: string;
  trendFormats: TrendFormat[];
  searchQueries: string[];
  mustIncludeTerms: string[];
  avoidTerms: string[];
  citations: Array<{ url: string; title: string }>;
  provider: 'gemini' | 'groq' | null;
  model: string | null;
  generatedAt: string;
  aiWarning?: string | null;
}

export interface ScoreBreakdown {
  total: number; // 0-100
  engagement: number; // 0-35
  outlier: number; // 0-20
  retentionDuration: number; // 0-20
  qualityFormat: number; // 0-15
  momentum: number; // 0-10
}

export interface AIVideoAnalysis {
  hookScore: number; // 0-100
  retentionTier: 'High' | 'Medium' | 'Risky';
  monetizationFit: string; // e.g., "TikTok Rewards 60s+ & YouTube Shorts"
  openingHook: string; // Suggested 0-3s hook script
  recommendedTitle: string;
  whyItWorks: string;
  avoidPitfall: string;
}

export interface PinSearchResult {
  id: string;
  title: string;
  description?: string;
  altText?: string;
  visualTags?: string[];
  creator?: string;
  creatorFollowers?: number;
  thumbnailUrl?: string;
  pinUrl: string;
  videoUrl?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  durationSec?: number;
  reactions?: number;
  repins?: number;
  comments?: number;
  createdAt?: string;
  ageDays?: number;
  aspectRatio?: number;
  orientation?: AspectOrientation;
  isHd?: boolean;
  outlierRatio?: number; // reactions / max(followers, 25)
  reactionsPerDay?: number;
  viralScore?: number;
  scoreBreakdown?: ScoreBreakdown;
  source?: 'pinterest_public' | 'provider' | 'console_json' | 'tiktok';
  matchedQuery?: string;
  // Auto-generated fresh SEO metadata per video
  seoTitle?: string;
  seoDescription?: string;
  seoTags?: string;
  seoCategory?: string;
  seoHook?: string;
  seoGenerated?: boolean;
  // Trend & intent matching
  trendMatchScore?: number; // 0-100
  combinedScore?: number; // 0-100 (55% trendMatch + 45% viralScore)
  matchedTrend?: string;
  trendReason?: string;
  trendKeep?: boolean;
  trendEvaluatedBy?: 'ai' | 'heuristic';
  // Multi-part series detection (Part 1 / Part 2 / Part 3)
  seriesPartNumber?: number;
  seriesTotalParts?: number;
  seriesBaseTitle?: string;
  seriesKey?: string;
  hasMissingPart1?: boolean;
  // Deep AI analysis
  aiAnalysis?: AIVideoAnalysis;
  downloaded?: boolean;
  saved?: boolean;
}

export interface DurationBucket {
  label: string;
  minSec: number;
  maxSec: number | null;
  count: number;
  avgReactions: number;
}

export interface ScrapeStats {
  totalScanned: number;
  droppedShort: number;
  droppedTooLong: number;
  droppedAds: number;
  droppedLowRes: number;
  droppedLowEngagement: number;
  droppedDuplicate: number;
  droppedNoDuration: number;
  droppedOffTopic?: number;
  droppedAlreadyUsed?: number;
  waveUsed?: number;
  expandedRelatedCount?: number;
  queriesTried?: string[];
  promptsApplied?: boolean;
  trendModeUsed?: boolean;
  aiRerankUsed?: boolean;
  seriesDetectedCount?: number;
  qualifiedCount: number;
  returnedCount: number;
  pagesScanned: number;
  queriesUsed: string[];
  minDurationSec: number;
  maxDurationSec: number | null;
  avgDurationSec: number;
  maxDurationFoundSec: number;
  avgReactions: number;
  topReactions: number;
  shortsMonetizableCount: number; // >= 60s for TikTok Creator Rewards + Shorts mid-tier
  durationDistribution: DurationBucket[];
  scannedAt: string;
}

export interface ScrapeHistoryEntry {
  id: string;
  query: string;
  scannedAt: string;
  minDurationSec: number;
  maxDurationSec: number | null;
  qualifiedCount: number;
  droppedShort: number;
  avgViralScore: number;
  topReactions: number;
  avgDurationSec: number;
  shortsMonetizableCount: number;
}

export interface DeepStrategyReport {
  summary: string;
  nicheVerdict: string;
  bestDurationWindow: string;
  contentPillars: string[];
  postingCadence: string;
  monetizationPlaybook: string;
  topPicks: Array<{
    id: string;
    hookScore: number;
    retentionTier: 'High' | 'Medium' | 'Risky';
    monetizationFit: string;
    openingHook: string;
    recommendedTitle: string;
    whyItWorks: string;
    avoidPitfall: string;
  }>;
  generatedAt: string;
  provider?: string;
  model?: string;
}

export interface AISearchResult {
  query: string;
  pinterestSearchUrl: string;
  searchSuggestions: Array<{ label: string; url: string }>;
  scraperKeywords: string[];
  tags: string[];
  description: string;
  category: string;
  viralHooks: string[];
  suggestedTitle: string;
  citations: Array<{ url: string; title: string }>;
  provider: 'groq' | 'gemini' | null;
  model: string | null;
  aiWarning: string | null;
}

export type ChannelLanguage =
  | 'english'
  | 'hinglish'
  | 'hindi'
  | 'spanish'
  | 'portuguese'
  | 'mixed';

export type ChannelContentMode = 'dedicated' | 'mixed';

export type WatermarkPosition = 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface ChannelExample {
  id: string;
  title: string;
  description?: string;
  sourceUrl?: string;
  addedAt: string;
}

export interface ChannelWatermarkConfig {
  enabled: boolean;
  text: string;
  position: WatermarkPosition;
  opacity: number; // 0.25 to 0.9
}

export interface ChannelAutomationConfig {
  postsPerDay: number; // 1 to 5
  postingTimes: string[]; // HH:MM
  autoDownloadMp4: boolean;
  autoPublishWhenConnected: boolean;
  targetPlatforms: SocialPlatform[];
}

export interface UsedVideoRecord {
  id: string;
  title: string;
  status: 'queued' | 'downloaded' | 'posted';
  at: string;
  fingerprints: string[];
}

export interface PostPerformanceMetrics {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves?: number;
  loggedAt: string;
}

export interface ChannelLearnedInsights {
  sampleCount: number;
  avgViews: number;
  avgEngagementRate: number; // percentage, e.g. 6.4
  bestDurationBucket: string; // e.g. "45s–75s"
  bestPostingTime: string; // e.g. "20:30"
  winningKeywords: string[];
  winningHashtags: string[];
  bestPlatform: SocialPlatform | null;
  topPostTitle: string;
  topPostViews: number;
  updatedAt: string;
}

export interface TikTokResolvedVideo {
  id: string;
  title: string;
  description: string;
  authorHandle: string;
  authorName: string;
  authorAvatar?: string;
  durationSec: number;
  coverUrl?: string;
  hdPlayUrl?: string;
  playUrl: string;
  musicTitle?: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  hashtags: string[];
  sourceUrl: string;
  isHd: boolean;
}

export interface ChannelProfile {
  id: string;
  name: string;
  handle: string;
  nicheQuery: string;
  formatId: ContentFormatId;
  language: ChannelLanguage;
  contentMode: ChannelContentMode;
  wantPrompt: string;
  avoidPrompt: string;
  examples: ChannelExample[];
  watermark: ChannelWatermarkConfig;
  automation: ChannelAutomationConfig;
  usedVideos?: UsedVideoRecord[];
  learnedInsights?: ChannelLearnedInsights;
  createdAt: string;
}

export interface QueueItem {
  id: string;
  title: string;
  sourceUrl: string;
  streamUrl?: string;
  thumbnailUrl?: string;
  tags: string;
  description: string;
  category?: string;
  durationSec?: number;
  viralScore?: number;
  reactions?: number;
  platforms: SocialPlatform[];
  scheduledFor: string;
  status: 'ready' | 'posted';
  platformCopy?: PlatformMetadata;
  createdAt: string;
  // Multi-channel, analytical SEO & watermark processing fields
  channelId?: string;
  channelName?: string;
  seoHook?: string;
  viralReason?: string;
  bestPostingTip?: string;
  language?: ChannelLanguage;
  watermarkApplied?: boolean;
  watermarkText?: string;
  processStatus?: 'staged' | 'watermarked' | 'published';
  sourcePlatform?: 'pinterest' | 'tiktok' | 'upload';
  metrics?: PostPerformanceMetrics;
}
