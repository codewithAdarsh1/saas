import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLongFormQueryVariants,
  clampDurationBound,
  clampSearchLimit,
  extractPinterestCandidates,
  getPinterestProviderStatus,
  isSafeHttpUrl,
  isSafePinimgUrl,
  isSafeProviderEndpoint,
  mapPinterestBaseSearchResults,
  mapProviderResults,
  parseRawConsoleJson,
} from './pinterestSearch';

test('isSafeProviderEndpoint allows HTTPS public hosts and blocks private/HTTP endpoints', () => {
  assert.ok(isSafeProviderEndpoint('https://api.example-provider.com/v1/pins/search'));
  assert.equal(isSafeProviderEndpoint('http://api.example-provider.com/search'), null);
  assert.equal(isSafeProviderEndpoint('https://localhost:8080/search'), null);
  assert.equal(isSafeProviderEndpoint('https://127.0.0.1/search'), null);
  assert.equal(isSafeProviderEndpoint('https://169.254.169.254/latest/meta-data'), null);
  assert.equal(isSafeProviderEndpoint('https://10.0.0.5/api'), null);
  assert.equal(isSafeProviderEndpoint('https://user:pass@api.example.com/search'), null);
});

test('isSafeHttpUrl and isSafePinimgUrl block unsafe schemes and non-pinimg hosts', () => {
  assert.equal(isSafeHttpUrl('https://www.pinterest.com/pin/123/'), 'https://www.pinterest.com/pin/123/');
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), undefined);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(
    isSafePinimgUrl('https://v1.pinimg.com/videos/iht/hls/aa/bb/cc.m3u8'),
    'https://v1.pinimg.com/videos/iht/hls/aa/bb/cc.m3u8',
  );
  assert.equal(isSafePinimgUrl('https://evil.example.com/video.m3u8'), undefined);
  assert.equal(isSafePinimgUrl('http://v1.pinimg.com/videos/insecure.m3u8'), undefined);
});

test('clampSearchLimit and clampDurationBound clamp safely', () => {
  assert.equal(clampSearchLimit(0), 1);
  assert.equal(clampSearchLimit(500), 60);
  assert.equal(clampSearchLimit(20), 20);
  assert.equal(clampSearchLimit('abc', 15), 15);
  assert.equal(clampDurationBound('unlimited', null), null);
  assert.equal(clampDurationBound('', 30), 30);
  assert.equal(clampDurationBound(45, 30), 45);
});

test('mapPinterestBaseSearchResults enforces 30s minimum, filters ads, extracts engagement, and ranks best first', () => {
  const sample = {
    resource_response: {
      data: {
        results: [
          {
            id: '100',
            title: 'Short 6s clip should be blocked',
            videos: {
              video_list: {
                V_HLSV4: {
                  url: 'https://v1.pinimg.com/videos/iht/hls/short.m3u8',
                  width: 720,
                  height: 1280,
                  duration: 6000,
                },
              },
            },
            reaction_counts: { '1': 50000 },
          },
          {
            id: '200',
            title: 'Promoted ad should be skipped',
            is_promoted: true,
            videos: {
              video_list: {
                V_HLSV4: {
                  url: 'https://v1.pinimg.com/videos/iht/hls/ad.m3u8',
                  width: 720,
                  height: 1280,
                  duration: 65000,
                },
              },
            },
            reaction_counts: { '1': 9999 },
          },
          {
            id: '300',
            title: 'Medium 38s video',
            pinner: { username: 'creator_a', follower_count: 5000 },
            reaction_counts: { '1': 800 },
            videos: {
              video_list: {
                V_HLSV4: {
                  url: 'https://v1.pinimg.com/videos/iht/hls/med.m3u8',
                  width: 540,
                  height: 960,
                  duration: 38000,
                },
              },
            },
          },
          {
            id: '400',
            title: '   ',
            pin_join: { visual_annotation: ['Roblox Funny Moments', 'Epic Obby Fail'] },
            pinner: { username: 'small_creator', follower_count: 15 },
            reaction_counts: { '1': 18629, '2': 100 },
            images: { '736x': { url: 'https://i.pinimg.com/736x/aa/bb/thumb.jpg' } },
            videos: {
              video_list: {
                V_HLSV4: {
                  url: 'https://v1.pinimg.com/videos/iht/hls/winner.m3u8',
                  width: 720,
                  height: 1280,
                  duration: 69000,
                },
              },
            },
          },
          {
            id: '999',
            title: 'Evil host',
            videos: {
              video_list: {
                V_HLSV4: { url: 'https://evil.com/video.m3u8', duration: 90000 },
              },
            },
          },
        ],
      },
    },
  };

  const extracted = extractPinterestCandidates(sample, 'roblox');
  assert.equal(extracted.droppedAds, 1);

  const results = mapPinterestBaseSearchResults(sample, 10, 'roblox');
  assert.equal(results.length, 2);
  // Winner (69s, 18729 reactions, 15 followers) must rank #1
  assert.equal(results[0].id, '400');
  assert.equal(results[0].title, 'Roblox Funny Moments — Epic Obby Fail');
  assert.equal(results[0].durationSec, 69);
  assert.equal(results[0].reactions, 18729);
  assert.equal(results[0].creatorFollowers, 15);
  assert.ok((results[0].viralScore ?? 0) > (results[1].viralScore ?? 0));
  assert.equal(results[0].pinUrl, 'https://www.pinterest.com/pin/400/');
});

test('buildLongFormQueryVariants generates targeted longer-form sub-queries', () => {
  const variants = buildLongFormQueryVariants('roblox funny videos');
  assert.equal(variants[0], 'roblox funny videos');
  assert.ok(variants.some((v) => v.includes('compilation')));
  assert.ok(variants.length <= 4);
});

test('parseRawConsoleJson parses both JSON payloads and raw v1.pinimg.com URL text', () => {
  const rawText = `
    console output:
    https://v1.pinimg.com/videos/iht/hls/11/22/33/clip1.m3u8
    https://v1.pinimg.com/videos/mc/720p/44/55/66/clip2.mp4
    https://evil.example.com/fake.mp4
  `;
  const fromUrls = parseRawConsoleJson(rawText, 10);
  assert.equal(fromUrls.length, 2);
  assert.equal(fromUrls[0].source, 'console_json');

  const mapped = mapProviderResults(
    { results: [{ id: '1', title: 'Clip', pin_url: 'https://www.pinterest.com/pin/1/', video_url: 'https://v1.pinimg.com/videos/a.m3u8', durationSec: 45 }] },
    5,
  );
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].durationSec, 45);
});

test('getPinterestProviderStatus reports builtin_public when custom provider env vars are unset', () => {
  const prevUrl = process.env['PINTEREST_PROVIDER_URL'];
  const prevKey = process.env['PINTEREST_PROVIDER_KEY'];
  delete process.env['PINTEREST_PROVIDER_URL'];
  delete process.env['PINTEREST_PROVIDER_KEY'];
  try {
    const status = getPinterestProviderStatus();
    assert.equal(status.configured, true);
    assert.equal(status.mode, 'builtin_public');
  } finally {
    if (prevUrl !== undefined) process.env['PINTEREST_PROVIDER_URL'] = prevUrl;
    if (prevKey !== undefined) process.env['PINTEREST_PROVIDER_KEY'] = prevKey;
  }
});
