import test from 'node:test';
import assert from 'node:assert/strict';
import { isHlsManifestResponse, rewriteM3u8Manifest } from './hlsProxy';

test('rewriteM3u8Manifest rewrites master playlist audio and video stream URLs', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio1",NAME="1",AUTOSELECT=YES,URI="clip_audio.m3u8",CHANNELS="2"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=576x1024,AUDIO="audio1"',
    'clip_720w.m3u8',
  ].join('\n');

  const base = 'https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip.m3u8';
  const out = rewriteM3u8Manifest(master, base);

  assert.ok(
    out.includes(
      `URI="/api/pinterest/hls-proxy?url=${encodeURIComponent('https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip_audio.m3u8')}"`,
    ),
  );
  assert.ok(
    out.includes(
      `/api/pinterest/hls-proxy?url=${encodeURIComponent('https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip_720w.m3u8')}`,
    ),
  );
});

test('rewriteM3u8Manifest rewrites EXT-X-MAP and preserves EXT-X-BYTERANGE for fMP4 segments', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="clip_audio.cmfa",BYTERANGE="936@0"',
    '#EXTINF:1.83578',
    '#EXT-X-BYTERANGE:16309@1344',
    'clip_audio.cmfa',
  ].join('\n');

  const base = 'https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip_audio.m3u8';
  const out = rewriteM3u8Manifest(media, base);

  assert.ok(out.includes('BYTERANGE="936@0"'));
  assert.ok(out.includes('#EXT-X-BYTERANGE:16309@1344'));
  assert.ok(
    out.includes(
      `URI="/api/pinterest/hls-proxy?url=${encodeURIComponent('https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip_audio.cmfa')}"`,
    ),
  );
  const lines = out.split('\n');
  assert.equal(
    lines[4],
    `/api/pinterest/hls-proxy?url=${encodeURIComponent('https://v1.pinimg.com/videos/iht/hls/e1/61/db/clip_audio.cmfa')}`,
  );
});

test('rewriteM3u8Manifest does not proxy disallowed external hosts', () => {
  const evil = '#EXTM3U\nhttps://evil.example.com/steal.ts\n';
  const out = rewriteM3u8Manifest(evil, 'https://v1.pinimg.com/videos/iht/hls/a.m3u8');
  assert.ok(!out.includes('/api/pinterest/hls-proxy?url=https%3A%2F%2Fevil.example.com'));
  assert.ok(out.includes('https://evil.example.com/steal.ts'));
});

test('isHlsManifestResponse detects .m3u8 extensions and mpegurl MIME types', () => {
  assert.equal(isHlsManifestResponse(new URL('https://v1.pinimg.com/a/b.m3u8'), 'application/octet-stream'), true);
  assert.equal(isHlsManifestResponse(new URL('https://v1.pinimg.com/a/b'), 'application/x-mpegURL'), true);
  assert.equal(isHlsManifestResponse(new URL('https://v1.pinimg.com/a/b.cmfv'), 'video/mp4'), false);
});
