import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDurationBuckets,
  buildEngagementCsv,
  classifyOrientation,
  computeOutlierRatio,
  computeViralScore,
  enrichVideoResult,
  estimateCreatorRevenue,
  filterAndSortVideos,
  formatCompact,
  formatDuration,
} from './videoScoring';

test('formatDuration handles seconds, minutes, hours, and empty values', () => {
  assert.equal(formatDuration(undefined), '—');
  assert.equal(formatDuration(0), '—');
  assert.equal(formatDuration(6), '0:06');
  assert.equal(formatDuration(69), '1:09');
  assert.equal(formatDuration(210), '3:30');
  assert.equal(formatDuration(3665), '1:01:05');
  assert.equal(formatDuration(69000, true), '1:09');
});

test('formatCompact formats thousands and millions cleanly', () => {
  assert.equal(formatCompact(850), '850');
  assert.equal(formatCompact(12500), '12.5K');
  assert.equal(formatCompact(10000), '10K');
  assert.equal(formatCompact(1400000), '1.4M');
});

test('classifyOrientation identifies vertical, portrait, square, and landscape', () => {
  assert.equal(classifyOrientation(720, 1280).orientation, 'vertical');
  assert.equal(classifyOrientation(540, 766).orientation, 'vertical');
  assert.equal(classifyOrientation(600, 600).orientation, 'square');
  assert.equal(classifyOrientation(1280, 720).orientation, 'landscape');
  assert.equal(classifyOrientation(undefined, undefined).orientation, 'unknown');
});

test('computeOutlierRatio rewards breakout videos from small creators', () => {
  assert.equal(computeOutlierRatio(1000, 100), 10);
  // Floor follower count at 25 so 0-follower creators do not divide by zero
  assert.equal(computeOutlierRatio(250, 0), 10);
});

test('computeViralScore strictly penalizes clips under 30s and rewards 60-120s high-engagement HD vertical clips', () => {
  const shortClip = computeViralScore({
    durationSec: 6,
    reactions: 5000,
    creatorFollowers: 200,
    width: 720,
    height: 1280,
    ageDays: 20,
  });
  const sweetSpot = computeViralScore({
    durationSec: 75,
    reactions: 12000,
    creatorFollowers: 400,
    width: 1080,
    height: 1920,
    ageDays: 10,
  });
  assert.equal(shortClip.retentionDuration, 0);
  assert.equal(sweetSpot.retentionDuration, 20);
  assert.ok(sweetSpot.total > shortClip.total);
  assert.ok(sweetSpot.total >= 85);
});

test('filterAndSortVideos enforces 30s min default with unlimited max and sorts correctly', () => {
  const raw = [
    enrichVideoResult({ id: 's1', title: 'Short 6s', pinUrl: 'https://pinterest.com/pin/1/', durationSec: 6, reactions: 50000 }),
    enrichVideoResult({ id: 'm1', title: 'Good 45s', pinUrl: 'https://pinterest.com/pin/2/', durationSec: 45, reactions: 1000, creatorFollowers: 5000 }),
    enrichVideoResult({ id: 'l1', title: 'Viral 75s', pinUrl: 'https://pinterest.com/pin/3/', durationSec: 75, reactions: 15000, creatorFollowers: 200, width: 720, height: 1280 }),
    enrichVideoResult({ id: 'xl1', title: 'Long 400s', pinUrl: 'https://pinterest.com/pin/4/', durationSec: 400, reactions: 6000, creatorFollowers: 1000 }),
  ];

  const byScore = filterAndSortVideos(raw, { minDurationSec: 30, maxDurationSec: null }, 'viral_score');
  assert.deepEqual(byScore.map((v) => v.id), ['l1', 'xl1', 'm1']);

  const byDuration = filterAndSortVideos(raw, { minDurationSec: 30, maxDurationSec: null }, 'duration');
  assert.deepEqual(byDuration.map((v) => v.id), ['xl1', 'l1', 'm1']);

  const monetizable = filterAndSortVideos(raw, { minDurationSec: 30, maxDurationSec: null, monetizableOnly: true }, 'reactions');
  assert.deepEqual(monetizable.map((v) => v.id), ['l1', 'xl1']);
});

test('buildDurationBuckets classifies blocked <30s clips vs 30s+ tiers', () => {
  const buckets = buildDurationBuckets([
    { durationSec: 6, reactions: 100 },
    { durationSec: 19, reactions: 200 },
    { durationSec: 45, reactions: 1000 },
    { durationSec: 70, reactions: 4000 },
    { durationSec: 210, reactions: 3000 },
    { durationSec: 420, reactions: 5000 },
  ]);
  assert.equal(buckets[0].count, 2);
  assert.equal(buckets[1].count, 1);
  assert.equal(buckets[2].count, 1);
  assert.equal(buckets[3].count, 1);
  assert.equal(buckets[4].count, 1);
  assert.equal(buckets[2].avgReactions, 4000);
});

test('estimateCreatorRevenue boosts RPM when avg duration unlocks 60s+ rewards', () => {
  const shortEst = estimateCreatorRevenue({
    nicheKey: 'gaming',
    postsPerWeek: 7,
    avgViewsPerVideo: 10000,
    avgDurationSec: 35,
    includeTikTokRewards: true,
  });
  const rewardsEst = estimateCreatorRevenue({
    nicheKey: 'gaming',
    postsPerWeek: 7,
    avgViewsPerVideo: 10000,
    avgDurationSec: 75,
    includeTikTokRewards: true,
  });
  assert.equal(shortEst.qualifyingForTikTokRewards, false);
  assert.equal(rewardsEst.qualifyingForTikTokRewards, true);
  assert.ok(rewardsEst.expectedRevenueUsd > shortEst.expectedRevenueUsd);
});

test('buildEngagementCsv escapes quotes and includes duration and viral score headers', () => {
  const csv = buildEngagementCsv([
    enrichVideoResult({
      id: '1',
      title: 'Roblox "Obby", Fail',
      pinUrl: 'https://www.pinterest.com/pin/1/',
      durationSec: 69,
      reactions: 8440,
    }),
  ]);
  assert.ok(csv.includes('Duration (s)'));
  assert.ok(csv.includes('Viral Score'));
  assert.ok(csv.includes('"Roblox ""Obby"", Fail"'));
});
