import { isAllowedPinimgMediaUrl } from '../src/utils/pinterestParser.ts';

function toProxiedUrl(rawUri: string, baseUrl: string, proxyPrefix: string): string {
  try {
    const resolved = new URL(rawUri, baseUrl).toString();
    const safe = isAllowedPinimgMediaUrl(resolved);
    if (!safe) return rawUri;
    return `${proxyPrefix}${encodeURIComponent(safe.toString())}`;
  } catch {
    return rawUri;
  }
}

/**
 * Rewrites all playlist, segment, EXT-X-MEDIA, EXT-X-MAP, and EXT-X-KEY URIs inside an HLS .m3u8 manifest
 * so every request routes cleanly through our CORS-safe, allowlisted server proxy while preserving byte-range tags.
 */
export function rewriteM3u8Manifest(
  manifestText: string,
  baseUrl: string,
  proxyPrefix = '/api/pinterest/hls-proxy?url=',
): string {
  const lines = manifestText.split(/\r?\n/);
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." attributes inside #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-KEY, #EXT-X-I-FRAME-STREAM-INF, etc.
        return line.replace(/URI="([^"]+)"/g, (_full, rawUri: string) => {
          const proxied = toProxiedUrl(rawUri, baseUrl, proxyPrefix);
          return `URI="${proxied}"`;
        });
      }
      return toProxiedUrl(trimmed, baseUrl, proxyPrefix);
    })
    .join('\n');
}

export function isHlsManifestResponse(url: URL, contentType: string): boolean {
  const lowerPath = url.pathname.toLowerCase();
  const lowerType = contentType.toLowerCase();
  return (
    lowerPath.endsWith('.m3u8') ||
    lowerType.includes('mpegurl') ||
    lowerType.includes('vnd.apple.mpegurl')
  );
}
