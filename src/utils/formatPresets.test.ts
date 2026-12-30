import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFormatRules,
  isHinglishOrIndianQuery,
  matchesBlockedRule,
  mergeUniqueQueries,
  resolveEffectiveFormat,
} from './formatPresets.ts';

test('resolveEffectiveFormat auto-detects Story/POV, AI Talking Food, Food Construction, and Comparison', () => {
  assert.equal(resolveEffectiveFormat('roblox', 'auto'), 'story_pov');
  assert.equal(resolveEffectiveFormat('in this town everyone freezes', 'auto'), 'story_pov');
  assert.equal(resolveEffectiveFormat('ai pani puri', 'auto'), 'ai_talking_food');
  assert.equal(resolveEffectiveFormat('Allu aur Bhindi ki lovestory', 'auto'), 'ai_talking_food');
  assert.equal(resolveEffectiveFormat('construction of food', 'auto'), 'food_construction');
  assert.equal(resolveEffectiveFormat('tiny workers making pani puri', 'auto'), 'food_construction');
  assert.equal(resolveEffectiveFormat('thele wali vs hotel wali pani puri', 'auto'), 'comparison_explainer');
  assert.equal(resolveEffectiveFormat('fitness motivation', 'auto'), 'any');
  assert.equal(resolveEffectiveFormat('roblox', 'any'), 'any');
});

test('isHinglishOrIndianQuery recognizes Hindi script and Hinglish food/story terms', () => {
  assert.equal(isHinglishOrIndianQuery('ai pani puri'), true);
  assert.equal(isHinglishOrIndianQuery('Allu aur Bhindi ki lovestory'), true);
  assert.equal(isHinglishOrIndianQuery('आलू भिंडी की कहानी'), true);
  assert.equal(isHinglishOrIndianQuery('minecraft survival'), false);
});

test('matchesBlockedRule blocks Roblox gameplay/trolling, recipe noise, prompt-seller ads, and blocked creators', () => {
  const storyRules = getFormatRules('story_pov', 'roblox');
  assert.equal(
    matchesBlockedRule(
      { title: 'ROBLOXXXXX ;))', visualTags: ['How To Get Infinite Robux', 'Roblox Facecam', 'Trolling Ideas For Roblox'] },
      { avoidTerms: storyRules.avoidTerms },
    ).blocked,
    true,
  );
  assert.equal(
    matchesBlockedRule(
      { title: 'In this town everyone sleeps except me (Part 1)', visualTags: ['Roblox Stories', 'Roblox Animation'] },
      { avoidTerms: storyRules.avoidTerms },
    ).blocked,
    false,
  );

  const foodRules = getFormatRules('ai_talking_food', 'ai pani puri');
  assert.equal(
    matchesBlockedRule(
      { title: 'Chinese Takeout Sesame Chicken', visualTags: ['Easy Sesame Chicken', 'Delish Food Recipes'] },
      { avoidTerms: foodRules.avoidTerms },
    ).blocked,
    true,
  );
  assert.equal(
    matchesBlockedRule(
      { title: 'DM for Free prompts & guides to create this & more!' },
      { avoidTerms: foodRules.avoidTerms },
    ).blocked,
    true,
  );
  assert.equal(
    matchesBlockedRule(
      { title: 'Allu aur Bhindi ki lovestory 3D AI', visualTags: ['Talking Food', 'Sabji Cartoon'] },
      { avoidTerms: foodRules.avoidTerms },
    ).blocked,
    false,
  );

  assert.equal(
    matchesBlockedRule(
      { title: 'Funny Roblox video', creator: '@GamerKidsShop' },
      { blockedCreators: ['gamerkidsshop'] },
    ).blocked,
    true,
  );
});

test('mergeUniqueQueries deduplicates case-insensitively and caps at maxCount', () => {
  const merged = mergeUniqueQueries(
    ['AI Pani Puri Story', 'talking food 3d animation story'],
    ['ai pani puri story', 'aloo bhindi love story ai', 'vegetable talking cartoon hindi story', 'q5 five', 'q6 six', 'q7 seven'],
    6,
  );
  assert.equal(merged.length, 6);
  assert.equal(merged[0], 'AI Pani Puri Story');
});
