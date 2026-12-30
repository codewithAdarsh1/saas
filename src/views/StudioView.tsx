import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Plus,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { PlatformMetadata } from '../types';
import type {
  AIProviderChoice,
  ChannelProfile,
  PinSearchResult,
  QueueItem,
  TikTokResolvedVideo,
} from '../types/studio';
import { buildFfmpegCommand, sanitizeDownloadFilename } from '../utils/pinterestParser';
import { isTikTokUrlInput } from '../utils/platformSeo';
import { TikTokGrabberCard } from '../components/TikTokGrabberCard';
import { PlatformIcon } from '../components/PlatformIcon';

interface StudioViewProps {
  activeVideo: PinSearchResult | null;
  activeChannel?: ChannelProfile;
  aiProvider: AIProviderChoice;
  onAddQueueItem: (item: QueueItem) => void;
  onNotify: (title: string, message: string) => void;
}

export const StudioView: React.FC<StudioViewProps> = ({
  activeVideo,
  activeChannel,
  aiProvider,
  onAddQueueItem,
  onNotify,
}) => {
  const [title, setTitle] = useState(activeVideo?.seoTitle || activeVideo?.title || '');
  const [niche, setNiche] = useState(activeVideo?.seoCategory || activeChannel?.nicheQuery || 'Gaming');
  const [notes, setNotes] = useState(activeVideo?.seoDescription || activeVideo?.description || '');
  const [tags, setTags] = useState(activeVideo?.seoTags || '');
  const [artist, setArtist] = useState(activeChannel?.handle || '');
  const [pinUrlInput, setPinUrlInput] = useState(activeVideo?.pinUrl || '');
  const [tiktokResolved, setTiktokResolved] = useState<TikTokResolvedVideo | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [platformMeta, setPlatformMeta] = useState<PlatformMetadata | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const ffmpegCmd = activeVideo?.videoUrl ? buildFfmpegCommand(activeVideo.videoUrl, title || 'video', tags) : '';

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
      onNotify('Copied', 'Copied to clipboard.');
    } catch {
      onNotify('Copy failed', 'Select text manually.');
    }
  };

  const handleGenerateAll = async () => {
    if (!title.trim()) {
      setErrorMsg('Enter a video title or topic first.');
      return;
    }
    setGenerating(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/ai/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          niche,
          notes,
          language: activeChannel?.language || 'english',
          learnedInsights: activeChannel?.learnedInsights,
          provider: aiProvider,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.metadata) {
        throw new Error(data.error || 'Metadata generation failed.');
      }
      setPlatformMeta(data.metadata);
      onNotify('6-platform copy ready', 'Tailored captions, titles, and hashtags created for IG, TikTok, YT Shorts, Facebook, X, and Pinterest.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate metadata.');
    } finally {
      setGenerating(false);
    }
  };

  const handleExtractUrl = async () => {
    const raw = pinUrlInput.trim();
    if (!raw) return;
    setExtracting(true);
    setErrorMsg(null);
    setTiktokResolved(null);
    try {
      if (isTikTokUrlInput(raw)) {
        const resp = await fetch('/api/tiktok/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: raw }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok || !data.video) {
          throw new Error(data.error || 'Could not resolve this TikTok link.');
        }
        const v = data.video as TikTokResolvedVideo;
        setTiktokResolved(v);
        setTitle(v.title || title);
        setNotes(v.description || notes);
        if (v.hashtags.length > 0) setTags(v.hashtags.join(' '));
        onNotify('TikTok HD ready', `No-watermark ${v.isHd ? 'HD' : 'clean'} MP4 fetched from @${v.authorHandle}.`);
        return;
      }
      const resp = await fetch('/api/pinterest/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: raw }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Could not extract pin URL.');
      }
      setTitle(data.title || title);
      setNotes(data.description || notes);
      onNotify('Pin extracted', `Found ${data.variants?.length ?? 0} media variant(s).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setExtracting(false);
    }
  };

  const handleScrubUpload = async (file: File) => {
    setScrubbing(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/video/scrub-metadata', {
        method: 'POST',
        headers: {
          'Content-Type': 'video/mp4',
          'x-meta-title': encodeURIComponent(title || file.name.replace(/\.mp4$/i, '')),
          'x-meta-description': encodeURIComponent(notes),
          'x-meta-tags': encodeURIComponent(tags),
          'x-meta-artist': encodeURIComponent(artist),
          'x-meta-genre': encodeURIComponent(niche),
        },
        body: file,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'Metadata scrub failed.' }));
        throw new Error(err.error || 'Metadata scrub failed.');
      }
      const blob = await resp.blob();
      const outName = sanitizeDownloadFilename(title || file.name, 'mp4');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('MP4 scrubbed', `Downloaded clean file ${outName}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not scrub MP4 metadata.');
    } finally {
      setScrubbing(false);
    }
  };

  const handleQueue = () => {
    if (!title.trim()) {
      setErrorMsg('Enter a title before adding to the queue.');
      return;
    }
    onAddQueueItem({
      id: `studio_${Date.now()}`,
      title: title.trim(),
      sourceUrl: pinUrlInput.trim() || activeVideo?.pinUrl || '',
      streamUrl: activeVideo?.videoUrl,
      thumbnailUrl: activeVideo?.thumbnailUrl,
      tags,
      description: notes,
      category: niche,
      durationSec: activeVideo?.durationSec,
      viralScore: activeVideo?.viralScore,
      reactions: activeVideo?.reactions,
      platforms: activeChannel?.automation.targetPlatforms ?? ['youtube', 'tiktok', 'instagram', 'facebook', 'twitter', 'pinterest'],
      scheduledFor: new Date(Date.now() + 86_400_000).toISOString().slice(0, 16),
      status: 'ready',
      platformCopy: platformMeta ?? undefined,
      createdAt: new Date().toISOString(),
      channelId: activeChannel?.id,
      channelName: activeChannel?.name,
      sourcePlatform: tiktokResolved ? 'tiktok' : 'pinterest',
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Metadata Studio &amp; MP4 Scrubber
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Strip original container metadata, embed fresh SEO tags, and generate platform-specific copy for every feed.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={generating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Generate 6-Platform Copy
          </button>
          <button
            type="button"
            onClick={handleQueue}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            Queue
          </button>
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Form */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
          <h2 className="text-sm font-semibold text-slate-900">Video Metadata Fields</h2>

          <div className="flex gap-2">
            <input
              type="url"
              value={pinUrlInput}
              onChange={(e) => setPinUrlInput(e.target.value)}
              placeholder="Paste any TikTok link (no-watermark HD) or Pinterest pin URL"
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleExtractUrl}
              disabled={extracting || !pinUrlInput.trim()}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {extracting ? 'Fetching...' : isTikTokUrlInput(pinUrlInput) ? 'Grab HD' : 'Extract'}
            </button>
          </div>
          {tiktokResolved && (
            <TikTokGrabberCard
              video={tiktokResolved}
              onClose={() => setTiktokResolved(null)}
              onDownloaded={(v) => onNotify('HD download started', `Saved watermark-free TikTok video by @${v.authorHandle}.`)}
            />
          )}

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-slate-700">Title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter punchy title (max 62 chars for high CTR)"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Niche / Category</span>
              <input
                type="text"
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Creator / Brand Handle</span>
              <input
                type="text"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="@yourbrand"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-slate-700">Description / Retention Notes</span>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Describe the payoff, hook, or steps covered in this video..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-slate-700">Hashtags / Keywords</span>
            <input
              type="text"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="#shorts #viral #trending"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </label>
        </section>

        {/* Right: MP4 Upload Scrubber & Command */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <h2 className="text-sm font-semibold text-slate-900">Clean MP4 Container Re-Tagger</h2>
          <p className="text-xs leading-relaxed text-slate-600">
            Upload a local MP4 (up to 60 MB). The server runs <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">ffmpeg -map_metadata -1</code> to strip old container tags and inject the title, description, tags, and handle from the left form.
          </p>

          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center hover:border-indigo-400 hover:bg-indigo-50/40 transition-colors">
            {scrubbing ? (
              <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
            ) : (
              <Upload className="h-6 w-6 text-slate-400" />
            )}
            <span className="mt-2 text-xs font-medium text-slate-800">
              {scrubbing ? 'Scrubbing & re-tagging MP4...' : 'Choose an MP4 file to scrub'}
            </span>
            <span className="mt-0.5 text-[11px] text-slate-500">Zero re-encoding, lossless stream copy</span>
            <input
              type="file"
              accept="video/mp4"
              className="hidden"
              disabled={scrubbing}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleScrubUpload(file);
                e.target.value = '';
              }}
            />
          </label>

          {ffmpegCmd && (
            <div className="space-y-1.5 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">CLI Command for Selected Video</span>
                <button
                  type="button"
                  onClick={() => copyText('ffmpeg', ffmpegCmd)}
                  className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                >
                  {copiedKey === 'ffmpeg' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedKey === 'ffmpeg' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-100">
                {ffmpegCmd}
              </pre>
            </div>
          )}

          {activeVideo?.videoUrl && (
            <a
              href={`/api/pinterest/download?url=${encodeURIComponent(activeVideo.videoUrl)}&filename=${encodeURIComponent(sanitizeDownloadFilename(title || activeVideo.title, 'mp4'))}`}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Direct Source Download
            </a>
          )}
        </section>
      </div>

      {/* Generated 5-Platform Copy */}
      {platformMeta && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">Tailored Platform Copy</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[
              {
                key: 'youtube',
                platform: 'youtube' as const,
                label: 'YouTube Shorts',
                body: `${platformMeta.youtube.title}\n\n${platformMeta.youtube.description}\n\n${platformMeta.youtube.hashtags.join(' ')}`,
              },
              {
                key: 'tiktok',
                platform: 'tiktok' as const,
                label: 'TikTok',
                body: `${platformMeta.tiktok.caption}\n\n${platformMeta.tiktok.hashtags.join(' ')}`,
              },
              {
                key: 'instagram',
                platform: 'instagram' as const,
                label: 'Instagram Reels',
                body: `${platformMeta.instagram.caption}\n\nCover: ${platformMeta.instagram.coverSuggestion}\n\n${platformMeta.instagram.hashtags.join(' ')}`,
              },
              {
                key: 'facebook',
                platform: 'facebook' as const,
                label: 'Facebook Reels',
                body: `${platformMeta.facebook.description}\n\n${platformMeta.facebook.hashtags.join(' ')}`,
              },
              ...(platformMeta.twitter
                ? [
                    {
                      key: 'twitter',
                      platform: 'twitter' as const,
                      label: 'X / Twitter',
                      body: `${platformMeta.twitter.text}\n\n${platformMeta.twitter.hashtags.slice(0, 2).join(' ')}${platformMeta.twitter.replyHook ? `\n\nReply CTA: ${platformMeta.twitter.replyHook}` : ''}`,
                    },
                  ]
                : []),
              {
                key: 'pinterest',
                platform: 'pinterest' as const,
                label: 'Pinterest Video',
                body: `${platformMeta.pinterest.title}\n\n${platformMeta.pinterest.description}\n\nBoard: ${platformMeta.pinterest.board}`,
              },
            ].map((item) => (
              <div key={item.key} className="flex flex-col rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <PlatformIcon platform={item.platform} className="h-4 w-4" />
                    {item.label}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(item.key, item.body)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    {copiedKey === item.key ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    Copy
                  </button>
                </div>
                <pre className="flex-1 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700">
                  {item.body}
                </pre>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
