import assert from 'node:assert/strict';
import test from 'node:test';
import type { PinSearchResult } from '../types/studio.ts';
import {
  applyTrendEvaluations,
  computeCombinedScore,
  computeHeuristicRelevance,
  normalizeQueryList,
} from './trendScoring.ts';

function makeVideo(overrides: Partial<PinSearchResult> = {}): PinSearchResult {
  return {
    id: overrides.id ?? 'v1',
    title: overrides.title ?? 'In this town everyone respawns except me',
    description: overrides.description ?? 'Roblox storytime POV animation',
    visualTags: overrides.visualTags ?? ['In This Town Story', 'Roblox Animation'],
    pinUrl: 'https://www.pinterest.com/pin/1/',
    viralScore: overrides.viralScore ?? 70,
    durationSec: overrides.durationSec ?? 75,
    reactions: overrides.reactions ?? 500,
    ...overrides,
  };
}

test('computeHeuristicRelevance rewards exact trending terms and penalizes avoided or off-topic content', () => {
  const hit = computeHeuristicRelevance(
    makeVideo({
      title: 'In this town everyone goes to party except me',
      visualTags: ['In This Town Story', 'Roblox Animation'],
    }),
    {
      userQuery: 'roblox story',
      mustIncludeTerms: ['in this town', 'roblox', 'story'],
      avoidTerms: ['cartoon meme', 'course'],
    },
  );
  assert.ok(hit.score >= 85, `Expected high score, got ${hit.score}`);
  assert.equal(hit.keep, true);

  const offTopic = computeHeuristicRelevance(
    makeVideo({
      id: 'v2',
      title: 'Funny cartoon livestream roses meme',
      description: 'PopToonsTV cartoon meme compilation',
      visualTags: ['Cartoon Character With Text Overlay', 'Emoji Ideas'],
    }),
    {
      userQuery: 'roblox story',
      mustIncludeTerms: ['in this town', 'roblox', 'story'],
      avoidTerms: ['cartoon'],
    },
  );
  assert.ok(offTopic.score < 35, `Expected low score for off-topic clip, got ${offTopic.score}`);
  assert.equal(offTopic.keep, false);
});

test('computeCombinedScore blends trendMatchScore (58%) and viralScore (42%)', () => {
  assert.equal(computeCombinedScore(100, 100), 100);
  assert.equal(computeCombinedScore(0, 100), 42);
  assert.equal(computeCombinedScore(100, 0), 58);
  assert.equal(computeCombinedScore(undefined, 84), 84);
});

test('normalizeQueryList trims quotes, deduplicates case-insensitively, and caps length', () => {
  const list = normalizeQueryList(
    ['"in this town everyone roblox"', 'In This Town Everyone Roblox', '', 'ab', 'roblox pov story', 'query three', 'query four', 'query five', 'query six'],
    'fallback',
    4,
  );
  assert.deepEqual(list, ['in this town everyone roblox', 'roblox pov story', 'query three', 'query four']);
  assert.deepEqual(normalizeQueryList([], 'roblox story'), ['roblox story']);
});

test('applyTrendEvaluations filters out keep:false items in strict mode and ranks trend-matched winners first', () => {
  const videos = [
    makeVideo({ id: 'generic', title: 'Random cartoon meme', viralScore: 95 }),
    makeVideo({ id: 'trend_hit', title: 'In this town everyone goes to party except me', viralScore: 68 }),
    makeVideo({ id: 'ok_hit', title: 'Roblox storytime short', viralScore: 72 }),
  ];

  const { kept, dropped, aiAppliedCount } = applyTrendEvaluations(
    videos,
    [
      { id: 'generic', trendMatchScore: 15, keep: false, aiReason: 'Off-topic cartoon meme, not Roblox story POV.' },
      {
        id: 'trend_hit',
        trendMatchScore: 98,
        keep: true,
        matchedTrend: 'In This Town Story POV',
        aiReason: 'Exact viral IG Reels format.',
      },
      { id: 'ok_hit', trendMatchScore: 75, keep: true, matchedTrend: 'Roblox Storytime' },
    ],
    { userQuery: 'roblox' },
    true,
  );

  assert.equal(aiAppliedCount, 3);
  assert.equal(kept.length, 2);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].id, 'generic');
  assert.equal(kept[0].id, 'trend_hit');
  assert.equal(kept[0].matchedTrend, 'In This Town Story POV');
});
