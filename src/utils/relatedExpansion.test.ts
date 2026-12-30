import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChannelSeedQuery,
  buildRelatedExpansionQueries,
  extractTopicKeywords,
  shouldApplyChannelPrompts,
} from './relatedExpansion.ts';

test('extractTopicKeywords drops noise words and ranks frequent meaningful terms first', () => {
  const kws = extractTopicKeywords([
    'Hulk saves crying baby in village #ai #viral',
    'Hulk emotional rescue story Part 1',
    'Giant Hulk transformation 3D cartoon',
  ]);
  assert.equal(kws[0], 'hulk');
  assert.ok(kws.includes('story') || kws.includes('emotional') || kws.includes('rescue'));
  assert.ok(!kws.includes('viral'));
  assert.ok(!kws.includes('part'));
});

test('shouldApplyChannelPrompts prevents Hulk prompts from polluting unrelated vegetable searches', () => {
  assert.equal(shouldApplyChannelPrompts('hulk emotional rescue', 'hulk ai story'), true);
  assert.equal(shouldApplyChannelPrompts('Vegetable speak in Best idea', 'hulk ai story'), false);
  assert.equal(shouldApplyChannelPrompts('roblox countdown pov', 'roblox'), true);
  assert.equal(shouldApplyChannelPrompts('ai pani puri drama', ''), true);
});

test('buildRelatedExpansionQueries produces fresh never-repeated queries across Wave 2 and Wave 3', () => {
  const wave2 = buildRelatedExpansionQueries({
    query: 'hulk',
    seedTitles: ['Giant Hulk saves baby in village', 'Hulk emotional rescue Part 1'],
    triedQueries: ['hulk', 'hulk story'],
    language: 'hinglish',
    wave: 2,
    maxCount: 6,
  });
  assert.equal(wave2.length, 6);
  assert.ok(!wave2.includes('hulk'));
  assert.ok(!wave2.includes('hulk story'));

  const wave3 = buildRelatedExpansionQueries({
    query: 'hulk',
    seedTitles: ['Giant Hulk saves baby in village', 'Hulk emotional rescue Part 1'],
    triedQueries: ['hulk', 'hulk story', ...wave2],
    language: 'hinglish',
    wave: 3,
    maxCount: 6,
  });
  assert.equal(wave3.length, 6);
  const w2Set = new Set(wave2);
  assert.equal(wave3.filter((q) => w2Set.has(q)).length, 0);
});

test('buildChannelSeedQuery uses niche first, then falls back to recently uploaded video titles', () => {
  assert.equal(
    buildChannelSeedQuery({ nicheQuery: 'hulk ai story', name: 'Hulk Shorts', examples: [], usedVideos: [] }),
    'hulk ai story',
  );
  const derived = buildChannelSeedQuery({
    nicheQuery: '',
    name: 'My Channel',
    examples: [],
    usedVideos: [
      { id: 'u1', title: 'Giant Hulk saves village baby 3D', status: 'queued', at: '', fingerprints: ['id:1'] },
    ],
  });
  assert.match(derived, /hulk/i);
});
