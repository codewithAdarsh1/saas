import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChannelLearnedInsights,
  computeEngagementRate,
  formatLearnedInsightsPrompt,
} from './performanceLoop.ts';
import { formatPlatformPost, isTikTokUrlInput } from './platformSeo.ts';
import { getFormatRules } from './formatPresets.ts';
import { computeHeuristicRelevance } from './trendScoring.ts';
import { buildRelatedExpansionQueries } from './relatedExpansion.ts';
import {
  isAllowedTikTokMediaUrl,
  isAllowedTikTokPageUrl,
} from '../../server/tiktokDownloader.ts';
import type { QueueItem } from '../types/studio.ts';

function makeQueueItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: overrides.id ?? 'q1',
    title: overrides.title ?? 'Hulk saves village kitten part 1',
    sourceUrl: 'https://www.pinterest.com/pin/123/',
    tags: '#hulk #3dstory #emotional #shorts',
    description: 'Watch until the ending twist.',
    durationSec: 65,
    platforms: ['instagram', 'tiktok', 'youtube'],
    scheduledFor: '2026-12-30T20:30',
    status: 'posted',
    createdAt: '2026-12-30T10:00:00.000Z',
    channelId: 'ch_hulk',
    ...overrides,
  };
}

test('computeEngagementRate calculates percentage safely', () => {
  assert.equal(computeEngagementRate({ metrics: undefined }), 0);
  assert.equal(
    computeEngagementRate({
      metrics: { views: 0, likes: 10, comments: 0, shares: 0, loggedAt: '' },
    }),
    0,
  );
  assert.equal(
    computeEngagementRate({
      metrics: { views: 1000, likes: 80, comments: 10, shares: 5, saves: 5, loggedAt: '' },
    }),
    10,
  );
});

test('computeChannelLearnedInsights extracts winning duration, time, keywords, and hashtags', () => {
  const queue: QueueItem[] = [
    makeQueueItem({
      id: 'a',
      title: 'Hulk rescues baby dragon emotional ending',
      durationSec: 62,
      scheduledFor: '2026-12-28T20:30',
      tags: '#hulk #dragon #rescue #3dstory',
      metrics: { views: 120000, likes: 9600, comments: 800, shares: 1200, saves: 400, loggedAt: '' },
    }),
    makeQueueItem({
      id: 'b',
      title: 'Generic green monster clip',
      durationSec: 34,
      scheduledFor: '2026-12-29T12:00',
      tags: '#random #clip',
      metrics: { views: 8000, likes: 200, comments: 15, shares: 10, loggedAt: '' },
    }),
    makeQueueItem({
      id: 'other_channel',
      channelId: 'ch_roblox',
      title: 'Roblox town party',
      durationSec: 90,
      metrics: { views: 999999, likes: 50000, comments: 1000, shares: 1000, loggedAt: '' },
    }),
  ];

  const insights = computeChannelLearnedInsights(queue, 'ch_hulk');
  assert.ok(insights);
  assert.equal(insights.sampleCount, 2);
  assert.equal(insights.avgViews, 64000);
  assert.equal(insights.bestDurationBucket, '45s–75s');
  assert.equal(insights.bestPostingTime, '20:30');
  assert.ok(insights.winningKeywords.includes('hulk'));
  assert.ok(insights.winningKeywords.includes('dragon'));
  assert.ok(insights.winningHashtags.includes('#dragon'));
  assert.equal(insights.topPostViews, 120000);

  const promptText = formatLearnedInsightsPrompt(insights);
  assert.match(promptText, /45s–75s/);
  assert.match(promptText, /20:30/);
  assert.match(promptText, /#dragon/);
});

test('formatPlatformPost respects X/Twitter 2-hashtag cap and 280-char limit', () => {
  const formatted = formatPlatformPost('twitter', undefined, {
    title: 'A'.repeat(260),
    description: 'Long description here',
    tags: '#one #two #three #four',
    seoHook: 'You will not believe what happens at 0:25',
  });
  assert.equal(formatted.hashtags.length, 2);
  assert.ok(formatted.fullText.length <= 280);
  assert.equal(formatted.charLimit, 280);
});

test('isTikTokUrlInput detects valid TikTok links and rejects non-TikTok URLs', () => {
  assert.equal(isTikTokUrlInput('https://www.tiktok.com/@tiktok/video/7106594312292453675'), true);
  assert.equal(isTikTokUrlInput('https://vm.tiktok.com/ZM8abc123/'), true);
  assert.equal(isTikTokUrlInput('https://vt.tiktok.com/ZS8xyz/'), true);
  assert.equal(isTikTokUrlInput('https://example.com/video'), false);
  assert.equal(isTikTokUrlInput('hulk sad story ai'), false);
});

test('TikTok URL SSRF guards allow TikTok/CDN hosts and block internal/loopback hosts', () => {
  assert.ok(isAllowedTikTokPageUrl('https://www.tiktok.com/@user/video/123456'));
  assert.ok(isAllowedTikTokPageUrl('https://vm.tiktok.com/ZM123/'));
  assert.equal(isAllowedTikTokPageUrl('http://127.0.0.1/video'), null);
  assert.equal(isAllowedTikTokPageUrl('https://localhost:3000/api'), null);
  assert.equal(isAllowedTikTokPageUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(isAllowedTikTokPageUrl('https://evil.com/@user/video/1'), null);

  assert.ok(isAllowedTikTokMediaUrl('https://v16m.tiktokcdn.com/abc.mp4'));
  assert.ok(isAllowedTikTokMediaUrl('https://www.tikwm.com/video/media/hdplay/123.mp4'));
  assert.equal(isAllowedTikTokMediaUrl('http://v16m.tiktokcdn.com/abc.mp4'), null);
  assert.equal(isAllowedTikTokMediaUrl('https://127.0.0.1/abc.mp4'), null);
  assert.equal(isAllowedTikTokMediaUrl('https://169.254.169.254/secret'), null);
  assert.equal(isAllowedTikTokMediaUrl('https://not-tiktok.example/abc.mp4'), null);
});

test('computeHeuristicRelevance blocks unrelated craft/story clips missing core subject', () => {
  const craftRes = computeHeuristicRelevance(
    {
      title: 'Easy 3D Christmas Tree Craft | Santa Clause Holiday',
      description: 'Printable story craft template',
      altText: '',
      visualTags: ['craft', 'tree'],
      matchedQuery: 'kiya 3d story',
    },
    { userQuery: 'hulk sad story ai' },
  );
  assert.equal(craftRes.keep, false);

  const hulkRes = computeHeuristicRelevance(
    {
      title: 'Hulk saves crying baby kitten emotional AI story part 1',
      description: '3D animated short',
      altText: '',
      visualTags: ['hulk', 'animation'],
      matchedQuery: 'hulk emotional 3d story',
    },
    { userQuery: 'hulk sad story ai' },
  );
  assert.equal(hulkRes.keep, true);
  assert.ok(hulkRes.score >= 55);
});

test('buildRelatedExpansionQueries never drops the core subject for filler words', () => {
  const expanded = buildRelatedExpansionQueries({
    query: 'hulk sad story ai',
    seedTitles: ['Hulk bhukhad kiya motu funny video', 'Emotional hulk rescue'],
    triedQueries: ['hulk sad story ai'],
    wave: 2,
    maxCount: 8,
  });
  assert.ok(expanded.length > 0);
  for (const q of expanded) {
    assert.ok(
      q.includes('hulk') || q.includes('superhero') || q.includes('avenger') || q.includes('green'),
      `Expansion query drifted off-topic: "${q}"`,
    );
    assert.ok(!/\b(kiya|bhukhad|motu)\b/.test(q), `Filler word leaked into query: "${q}"`);
  }
});

test('getFormatRules(story_pov) keeps Roblox hooks scoped and avoids duplicate "story"', () => {
  const hulkRules = getFormatRules('story_pov', 'hulk sad story ai');
  assert.ok(
    hulkRules.seedQueries.every((q) => !q.toLowerCase().includes('in this town everyone')),
    `Unexpected Roblox hook in Hulk queries: ${hulkRules.seedQueries.join(' | ')}`,
  );
  for (const q of hulkRules.seedQueries) {
    const storyHits = q.toLowerCase().match(/\bstor(y|ies)\b/g) ?? [];
    assert.ok(storyHits.length <= 1, `Duplicate "story" word in query: "${q}"`);
  }

  const robloxRules = getFormatRules('story_pov', 'roblox town party');
  assert.ok(
    robloxRules.seedQueries.some((q) => q.toLowerCase().includes('in this town')),
    'Roblox story queries should still include the viral town hook',
  );
});
