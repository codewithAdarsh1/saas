import assert from 'node:assert/strict';
import test from 'node:test';
import type { PinSearchResult } from '../types/studio.ts';
import {
  annotateSeriesMetadata,
  buildSeriesLookupQueries,
  detectSeriesPart,
  filterBySeriesMode,
  isSeriesEpisodeMatch,
} from './seriesDetection.ts';

function makeVid(overrides: Partial<PinSearchResult>): PinSearchResult {
  return {
    id: overrides.id ?? 'v1',
    title: overrides.title ?? 'Sample video',
    pinUrl: 'https://www.pinterest.com/pin/1/',
    ...overrides,
  };
}

test('detectSeriesPart identifies parenthesized, standard, Roman numeral, and X/Y part markers', () => {
  const countdown = detectSeriesPart("My timer hit zero... it wasn't the new girl (Countdown, Part 2)");
  assert.equal(countdown.isSeriesPart, true);
  assert.equal(countdown.partNumber, 2);
  assert.equal(countdown.seriesBaseTitle, 'Countdown');
  assert.equal(countdown.seriesKey, 'countdown');

  const ptDot = detectSeriesPart('clipping peoples voice as a parrot pt.2');
  assert.equal(ptDot.isSeriesPart, true);
  assert.equal(ptDot.partNumber, 2);
  assert.match(ptDot.seriesBaseTitle ?? '', /clipping peoples voice/i);

  const ofTotal = detectSeriesPart('In this town everyone freezes - Part 1 of 3');
  assert.equal(ofTotal.isSeriesPart, true);
  assert.equal(ofTotal.partNumber, 1);
  assert.equal(ofTotal.totalParts, 3);

  const roman = detectSeriesPart('Haunted Hotel Story Ep. III');
  assert.equal(roman.isSeriesPart, true);
  assert.equal(roman.partNumber, 3);
});

test('detectSeriesPart ignores non-series numbers like years, durations, and hashtags', () => {
  assert.equal(detectSeriesPart('Roblox viral trends 2026 #fyp').isSeriesPart, false);
  assert.equal(detectSeriesPart('100 days in minecraft survival').isSeriesPart, false);
  assert.equal(detectSeriesPart('60s satisfying street food ASMR').isSeriesPart, false);
});

test('annotateSeriesMetadata flags missing Part 1 when only Part 2 is present', () => {
  const { videos, seriesDetectedCount } = annotateSeriesMetadata([
    makeVid({ id: 'p2_orphan', title: 'Secret Room (Countdown, Part 2)' }),
    makeVid({ id: 'a1', title: 'Frozen Town Part 1' }),
    makeVid({ id: 'a2', title: 'Frozen Town Part 2' }),
    makeVid({ id: 'solo', title: 'Funny dog trick compilation' }),
  ]);

  assert.equal(seriesDetectedCount, 3);
  const byId = new Map(videos.map((v) => [v.id, v]));
  assert.equal(byId.get('p2_orphan')?.hasMissingPart1, true);
  assert.equal(byId.get('a1')?.hasMissingPart1, false);
  assert.equal(byId.get('a2')?.hasMissingPart1, false);
  assert.equal(byId.get('solo')?.seriesPartNumber, undefined);

  assert.equal(filterBySeriesMode(videos, 'part1_or_standalone').length, 2);
  assert.equal(filterBySeriesMode(videos, 'series_only').length, 3);
});

test('buildSeriesLookupQueries targets missing episodes with safe topic hint', () => {
  const queries = buildSeriesLookupQueries(
    {
      title: 'My timer hit zero (Countdown, Part 2)',
      seriesBaseTitle: 'Countdown',
      seriesPartNumber: 2,
    },
    'roblox',
  );
  assert.ok(queries.some((q) => /countdown part 1/i.test(q)));
  assert.ok(queries.some((q) => /countdown part 3/i.test(q)));
  assert.ok(queries.some((q) => /roblox part 1/i.test(q)));
});

test('isSeriesEpisodeMatch rejects unrelated songs/videos on short ambiguous titles like The Bell', () => {
  const seed = {
    id: 'seed1',
    creator: 'storytown',
    seriesKey: 'the bell',
    seriesBaseTitle: 'The Bell',
  };
  assert.equal(
    isSeriesEpisodeMatch(
      seed,
      { id: 'bad1', creator: 'metal', title: 'Metallica - For Whom The Bell Tolls', seriesPartNumber: undefined },
      'roblox',
    ),
    false,
  );
  assert.equal(
    isSeriesEpisodeMatch(
      seed,
      { id: 'bad2', creator: 'piano', title: 'Carol of the Bells Piano Tutorial', seriesPartNumber: undefined },
      'roblox',
    ),
    false,
  );
  assert.equal(
    isSeriesEpisodeMatch(
      seed,
      { id: 'good1', creator: 'other', title: 'Roblox sleepwalk story (The Bell, Part 2)', seriesKey: 'the bell', seriesBaseTitle: 'The Bell', seriesPartNumber: 2 },
      'roblox',
    ),
    true,
  );
  assert.equal(
    isSeriesEpisodeMatch(
      seed,
      { id: 'good2', creator: 'storytown', title: 'Midnight follow-up episode (Part 2)', seriesPartNumber: 2 },
      'roblox',
    ),
    true,
  );
});

test('annotateSeriesMetadata pairs FRUIT STORY. PART 1. with quoted FRUITS STORY PART 2', () => {
  const { videos, seriesDetectedCount } = annotateSeriesMetadata([
    makeVid({
      id: 'fp1',
      title: 'FRUIT STORY. PART 1. Created with @ai_visual_creator_ 🔥 #ai #cartoon',
    }),
    makeVid({
      id: 'fp2',
      title: '"FRUITS STORY" It’s love or no? PART 2 #ai #aifruits #cartoon #fruits #love',
    }),
  ]);
  assert.equal(seriesDetectedCount, 2);
  const byId = new Map(videos.map((v) => [v.id, v]));
  assert.equal(byId.get('fp1')?.seriesPartNumber, 1);
  assert.equal(byId.get('fp2')?.seriesPartNumber, 2);
  assert.equal(byId.get('fp2')?.hasMissingPart1, false);
  assert.equal(byId.get('fp2')?.seriesTotalParts, 2);
  assert.equal(
    isSeriesEpisodeMatch(byId.get('fp1')!, byId.get('fp2')!, 'ai pani puri'),
    true,
  );
});

