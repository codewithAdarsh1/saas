import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_CHANNEL_EXAMPLES,
  addChannelExample,
  buildChannelUsedKeySet,
  buildExampleContextPrompt,
  buildScheduleSlots,
  filterQueueByChannel,
  filterUnusedVideos,
  getVideoFingerprints,
  normalizePostingTimes,
  recordUsedVideos,
  sanitizeWatermarkText,
} from './channelProfiles.ts';
import type { QueueItem } from '../types/studio.ts';

test('sanitizeWatermarkText strips newlines/control chars and caps length', () => {
  assert.equal(sanitizeWatermarkText('  @DesiFoodAI\n\r;evil  '), '@DesiFoodAI ;evil');
  assert.equal(sanitizeWatermarkText('x'.repeat(80)).length, 36);
});

test('normalizePostingTimes validates HH:MM, deduplicates, sorts, and falls back safely', () => {
  assert.deepEqual(normalizePostingTimes(['21:00', '9:30', '21:00', 'bad', '25:00']), ['09:30', '21:00']);
  assert.deepEqual(normalizePostingTimes([]), ['18:00', '21:00']);
});

test('buildScheduleSlots staggers consecutive videos across days skipping past times', () => {
  const start = new Date(2026, 11, 30, 19, 0, 0); // Dec 30 19:00 local
  const slots = buildScheduleSlots(4, ['18:00', '21:00'], start);
  assert.deepEqual(slots, [
    '2026-12-30T21:00',
    '2026-12-31T18:00',
    '2026-12-31T21:00',
    '2027-01-01T18:00',
  ]);
});

test('addChannelExample deduplicates and strictly caps at 10 examples', () => {
  let list = addChannelExample([], { title: 'Allu aur Bhindi ki lovestory' });
  list = addChannelExample(list, { title: 'allu aur bhindi ki lovestory' });
  assert.equal(list.length, 1);

  for (let i = 0; i < 15; i++) {
    list = addChannelExample(list, { title: `Example reel number ${i}` });
  }
  assert.equal(list.length, MAX_CHANNEL_EXAMPLES);
});

test('buildExampleContextPrompt includes language, dedicated mode, and examples', () => {
  const text = buildExampleContextPrompt({
    language: 'hinglish',
    contentMode: 'dedicated',
    examples: [{ id: '1', title: 'Thele wali vs hotel wali pani puri', addedAt: '' }],
  });
  assert.match(text, /Hinglish/i);
  assert.match(text, /DEDICATED/i);
  assert.match(text, /Thele wali vs hotel wali pani puri/);
});

test('filterQueueByChannel scopes items to the active channel', () => {
  const base = {
    sourceUrl: '',
    tags: '',
    description: '',
    category: 'Entertainment',
    platforms: ['youtube' as const],
    scheduledFor: '2026-12-30T21:00',
    status: 'ready' as const,
    createdAt: '',
  };
  const queue: QueueItem[] = [
    { ...base, id: '1', channelId: 'ch_roblox', title: 'Roblox 1' },
    { ...base, id: '2', channelId: 'ch_pani', title: 'Pani 1' },
  ];
  assert.equal(filterQueueByChannel(queue, 'ch_roblox').length, 1);
  assert.equal(filterQueueByChannel(queue, 'all').length, 2);
});

test('getVideoFingerprints matches HLS m3u8 and 720p mp4 variants of the same pin', () => {
  const hls = getVideoFingerprints({
    id: 'pin_123456',
    pinUrl: 'https://www.pinterest.com/pin/123456789012/',
    videoUrl: 'https://v1.pinimg.com/videos/mc/hls/aa/bb/cc/abc123def456.m3u8',
    title: 'FRUIT STORY. PART 1. #ai #cartoon',
  });
  const mp4 = getVideoFingerprints({
    id: 'other_id',
    pinUrl: 'https://www.pinterest.com/pin/999999999999/',
    videoUrl: 'https://v1.pinimg.com/videos/mc/720p/aa/bb/cc/abc123def456.mp4',
    title: 'Different caption completely',
  });
  const hlsMedia = hls.find((k) => k.startsWith('media:'));
  const mp4Media = mp4.find((k) => k.startsWith('media:'));
  assert.ok(hlsMedia);
  assert.equal(hlsMedia, mp4Media);
  assert.ok(hls.includes('pin:123456789012'));
});

test('recordUsedVideos promotes status and filterUnusedVideos scopes per channel', () => {
  const fps = getVideoFingerprints({
    id: 'p1',
    pinUrl: 'https://www.pinterest.com/pin/555555666666/',
    videoUrl: 'https://v1.pinimg.com/videos/mc/hls/11/22/33/fruitstory1.m3u8',
    title: 'FRUIT STORY. PART 1.',
  });
  let used = recordUsedVideos([], [{ id: 'p1', title: 'FRUIT STORY. PART 1.', status: 'downloaded', fingerprints: fps }]);
  assert.equal(used[0].status, 'downloaded');
  used = recordUsedVideos(used, [{ id: 'p1', title: 'FRUIT STORY. PART 1.', status: 'queued', fingerprints: fps }]);
  assert.equal(used.length, 1);
  assert.equal(used[0].status, 'queued');
  used = recordUsedVideos(used, [{ id: 'p1', title: 'FRUIT STORY. PART 1.', status: 'posted', fingerprints: fps }]);
  assert.equal(used[0].status, 'posted');
  // Lower status must not downgrade posted
  used = recordUsedVideos(used, [{ id: 'p1', title: 'FRUIT STORY. PART 1.', status: 'downloaded', fingerprints: fps }]);
  assert.equal(used[0].status, 'posted');

  const keySet = buildChannelUsedKeySet({ id: 'ch_fruits', usedVideos: used }, []);
  const { fresh, hiddenUsed } = filterUnusedVideos(
    [
      {
        id: 'variant',
        pinUrl: 'https://www.pinterest.com/pin/777777888888/',
        videoUrl: 'https://v1.pinimg.com/videos/mc/720p/11/22/33/fruitstory1.mp4',
        title: 'Fruit Story Part 1 Reupload',
      },
      {
        id: 'fresh_1',
        pinUrl: 'https://www.pinterest.com/pin/888888999999/',
        videoUrl: 'https://v1.pinimg.com/videos/mc/720p/99/88/77/brandnewreel.mp4',
        title: 'Brand New Fruit Story Part 3',
      },
    ],
    keySet,
  );
  assert.equal(hiddenUsed.length, 1);
  assert.equal(hiddenUsed[0].id, 'variant');
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].id, 'fresh_1');
});

