import React, { useEffect, useState } from 'react';
import { Clock, Plus, Sparkles, Trash2, X } from 'lucide-react';
import type { SocialPlatform } from '../types';
import type {
  ChannelContentMode,
  ChannelLanguage,
  ChannelProfile,
  ContentFormatId,
  WatermarkPosition,
} from '../types/studio';
import {
  CHANNEL_STARTER_PRESETS,
  LANGUAGE_OPTIONS,
  MAX_CHANNEL_EXAMPLES,
  WATERMARK_POSITION_OPTIONS,
  addChannelExample,
  normalizePostingTimes,
  sanitizeWatermarkText,
} from '../utils/channelProfiles';
import { FORMAT_OPTIONS } from '../utils/formatPresets';

interface ChannelModalProps {
  mode: 'create' | 'edit';
  initialChannel: ChannelProfile;
  canDelete: boolean;
  onClose: () => void;
  onSave: (channel: ChannelProfile) => void;
  onDelete?: (channelId: string) => void;
}

const TARGET_PLATFORM_OPTIONS: Array<{ id: SocialPlatform; label: string }> = [
  { id: 'instagram', label: 'Instagram Reels' },
  { id: 'youtube', label: 'YouTube Shorts' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'facebook', label: 'Facebook Reels' },
  { id: 'twitter', label: 'X / Twitter' },
  { id: 'pinterest', label: 'Pinterest' },
];

export const ChannelModal: React.FC<ChannelModalProps> = ({
  mode,
  initialChannel,
  canDelete,
  onClose,
  onSave,
  onDelete,
}) => {
  const [draft, setDraft] = useState<ChannelProfile>(initialChannel);
  const [newExampleTitle, setNewExampleTitle] = useState('');
  const [newExampleDesc, setNewExampleDesc] = useState('');
  const [timesText, setTimesText] = useState(initialChannel.automation.postingTimes.join(', '));
  const [activeSection, setActiveSection] = useState<'style' | 'examples' | 'watermark' | 'schedule'>('style');

  useEffect(() => {
    setDraft(initialChannel);
    setTimesText(initialChannel.automation.postingTimes.join(', '));
  }, [initialChannel]);

  const applyPreset = (presetId: string) => {
    const preset = CHANNEL_STARTER_PRESETS.find((p) => p.presetId === presetId);
    if (!preset) return;
    const built = preset.build();
    setDraft((prev) => ({
      ...prev,
      ...built,
      id: prev.id,
      createdAt: prev.createdAt,
    }));
    setTimesText(built.automation.postingTimes.join(', '));
  };

  const handleAddExample = () => {
    const title = newExampleTitle.trim();
    if (!title) return;
    setDraft((prev) => ({
      ...prev,
      examples: addChannelExample(prev.examples, {
        title,
        description: newExampleDesc.trim() || undefined,
      }),
    }));
    setNewExampleTitle('');
    setNewExampleDesc('');
  };

  const togglePlatform = (platform: SocialPlatform) => {
    setDraft((prev) => {
      const has = prev.automation.targetPlatforms.includes(platform);
      const next = has
        ? prev.automation.targetPlatforms.filter((p) => p !== platform)
        : [...prev.automation.targetPlatforms, platform];
      return {
        ...prev,
        automation: {
          ...prev.automation,
          targetPlatforms: next.length > 0 ? next : [platform],
        },
      };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = draft.name.trim() || 'My Channel';
    const cleanedHandle = draft.handle.trim() || `@${cleanedName.replace(/\s+/g, '')}`;
    const postingTimes = normalizePostingTimes(timesText.split(/[,;\s]+/));
    const watermarkText = sanitizeWatermarkText(draft.watermark.text || cleanedHandle);
    onSave({
      ...draft,
      name: cleanedName,
      handle: cleanedHandle.startsWith('@') ? cleanedHandle : `@${cleanedHandle}`,
      nicheQuery: draft.nicheQuery.trim(),
      wantPrompt: draft.wantPrompt.trim(),
      avoidPrompt: draft.avoidPrompt.trim(),
      watermark: {
        ...draft.watermark,
        text: watermarkText || cleanedHandle,
      },
      automation: {
        ...draft.automation,
        postsPerDay: Math.min(5, Math.max(1, Math.round(draft.automation.postsPerDay || 2))),
        postingTimes,
      },
    });
  };

  const wmAlignClass =
    draft.watermark.position === 'bottom-left'
      ? 'left-3 text-left'
      : draft.watermark.position === 'bottom-center'
        ? 'left-1/2 -translate-x-1/2 text-center'
        : 'right-3 text-right';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'create' ? 'Create channel profile' : `Edit ${draft.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {mode === 'create' ? 'New Channel Profile' : `Channel Settings — ${draft.name}`}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Train AI once with language, style mode, up to 10 example reels, watermark, and daily posting times.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close channel settings"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Section tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-6 py-2 text-xs">
          {(
            [
              { id: 'style', label: 'Style & Language' },
              { id: 'examples', label: `Examples (${draft.examples.length}/${MAX_CHANNEL_EXAMPLES})` },
              { id: 'watermark', label: 'Watermark' },
              { id: 'schedule', label: 'Schedule' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSection(tab.id)}
              className={`rounded-md px-3 py-1.5 font-medium whitespace-nowrap cursor-pointer transition-colors ${
                activeSection === tab.id
                  ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {activeSection === 'style' && (
            <>
              {/* Quick starter presets */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                  Quick starter templates
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {CHANNEL_STARTER_PRESETS.map((preset) => (
                    <button
                      key={preset.presetId}
                      type="button"
                      onClick={() => applyPreset(preset.presetId)}
                      className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50/40 cursor-pointer transition-colors"
                    >
                      <div className="text-xs font-semibold text-slate-900">{preset.label}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{preset.description}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Channel name</span>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="e.g., Roblox Stories"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Handle</span>
                  <input
                    type="text"
                    value={draft.handle}
                    onChange={(e) => setDraft({ ...draft, handle: e.target.value })}
                    placeholder="e.g., @RobloxTalesHQ"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Default search niche</span>
                  <input
                    type="text"
                    value={draft.nicheQuery}
                    onChange={(e) => setDraft({ ...draft, nicheQuery: e.target.value })}
                    placeholder="e.g., roblox, ai pani puri, hulk"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Format lock</span>
                  <select
                    value={draft.formatId}
                    onChange={(e) => setDraft({ ...draft, formatId: e.target.value as ContentFormatId })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    {FORMAT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Target language</span>
                  <select
                    value={draft.language}
                    onChange={(e) => setDraft({ ...draft, language: e.target.value as ChannelLanguage })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    {LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-slate-700">Content focus</span>
                  <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        { id: 'dedicated', label: 'Dedicated' },
                        { id: 'mixed', label: 'Mixed' },
                      ] as Array<{ id: ChannelContentMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setDraft({ ...draft, contentMode: m.id })}
                        className={`rounded-md py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                          draft.contentMode === m.id
                            ? 'bg-white text-indigo-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Always hunt for</span>
                  <textarea
                    rows={2}
                    value={draft.wantPrompt}
                    onChange={(e) => setDraft({ ...draft, wantPrompt: e.target.value })}
                    placeholder="e.g., in this town story POV, Part 1 cliffhangers"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Always block</span>
                  <textarea
                    rows={2}
                    value={draft.avoidPrompt}
                    onChange={(e) => setDraft({ ...draft, avoidPrompt: e.target.value })}
                    placeholder="e.g., gameplay, facecam, real recipe, dm for prompt"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
              </div>
            </>
          )}

          {activeSection === 'examples' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Add up to {MAX_CHANNEL_EXAMPLES} winning example reel titles or descriptions. AI studies these to hunt the same format and write matching hooks, titles, and hashtags in {draft.language}.
              </p>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <input
                  type="text"
                  value={newExampleTitle}
                  onChange={(e) => setNewExampleTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddExample();
                    }
                  }}
                  placeholder='Example title (e.g., "Thele wali vs hotel wali pani puri")'
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={newExampleDesc}
                    onChange={(e) => setNewExampleDesc(e.target.value)}
                    placeholder="Optional vibe/hook note (e.g., Hinglish 3D veggie village drama)"
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddExample}
                    disabled={!newExampleTitle.trim() || draft.examples.length >= MAX_CHANNEL_EXAMPLES}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Example
                  </button>
                </div>
              </div>

              {draft.examples.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500">
                  No examples saved yet. Add examples here or click <span className="font-medium text-slate-700">Use as Example</span> inside any video preview in Discover.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {draft.examples.map((ex, idx) => (
                    <div key={ex.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900">
                          <span className="mr-1.5 font-mono text-slate-400">{idx + 1}.</span>
                          {ex.title}
                        </div>
                        {ex.description && <div className="mt-0.5 text-slate-500">{ex.description}</div>}
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove example ${ex.title}`}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            examples: prev.examples.filter((item) => item.id !== ex.id),
                          }))
                        }
                        className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeSection === 'watermark' && (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-12">
              <div className="sm:col-span-7 space-y-4">
                <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.watermark.enabled}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        watermark: { ...draft.watermark, enabled: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  Burn subtle bottom watermark onto every downloaded MP4
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Watermark text</span>
                  <input
                    type="text"
                    maxLength={36}
                    value={draft.watermark.text}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        watermark: { ...draft.watermark, text: e.target.value },
                      })
                    }
                    placeholder={draft.handle || '@YourChannel'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-slate-700">Bottom position</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {WATERMARK_POSITION_OPTIONS.map((pos) => (
                      <button
                        key={pos.id}
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            watermark: { ...draft.watermark, position: pos.id as WatermarkPosition },
                          })
                        }
                        className={`rounded-lg border px-2 py-2 text-xs font-medium cursor-pointer transition-colors ${
                          draft.watermark.position === pos.id
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700">Opacity</span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {Math.round(draft.watermark.opacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.9}
                    step={0.05}
                    value={draft.watermark.opacity}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        watermark: { ...draft.watermark, opacity: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-indigo-600"
                  />
                </label>
              </div>

              {/* Live mini vertical frame preview */}
              <div className="sm:col-span-5 flex flex-col items-center justify-center">
                <div className="relative aspect-[9/16] w-40 overflow-hidden rounded-xl border border-slate-300 bg-gradient-to-b from-slate-800 via-slate-900 to-black shadow-inner">
                  <div className="flex h-full flex-col items-center justify-center px-3 text-center">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      9:16 Reel Preview
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">Clean bottom safe area</div>
                  </div>
                  {draft.watermark.enabled && (draft.watermark.text.trim() || draft.handle.trim()) && (
                    <div
                      className={`absolute bottom-3 max-w-[85%] truncate font-sans text-[11px] font-bold tracking-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] ${wmAlignClass}`}
                      style={{ opacity: draft.watermark.opacity }}
                    >
                      {sanitizeWatermarkText(draft.watermark.text || draft.handle)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeSection === 'schedule' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Posts per day</span>
                  <select
                    value={draft.automation.postsPerDay}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        automation: { ...draft.automation, postsPerDay: Number(e.target.value) },
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n} reel{n === 1 ? '' : 's'} / day
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="flex items-center gap-1 text-xs font-medium text-slate-700">
                    <Clock className="h-3.5 w-3.5 text-indigo-600" />
                    Posting times (24h, comma-separated)
                  </span>
                  <input
                    type="text"
                    value={timesText}
                    onChange={(e) => setTimesText(e.target.value)}
                    placeholder="18:00, 21:00"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700">Target platforms</span>
                <div className="flex flex-wrap gap-2">
                  {TARGET_PLATFORM_OPTIONS.map((p) => {
                    const active = draft.automation.targetPlatforms.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => togglePlatform(p.id)}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                          active
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5 border-t border-slate-100 pt-3">
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.automation.autoDownloadMp4}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        automation: { ...draft.automation, autoDownloadMp4: e.target.checked },
                      })
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>
                    <span className="block font-medium text-slate-900">Auto-download watermarked MP4 files</span>
                    When you click Done, automatically save each watermarked video file (MP4, never image).
                  </span>
                </label>
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.automation.autoPublishWhenConnected}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        automation: {
                          ...draft.automation,
                          autoPublishWhenConnected: e.target.checked,
                        },
                      })
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>
                    <span className="block font-medium text-slate-900">Auto-publish when OAuth accounts are connected</span>
                    Requires developer API credentials configured in Settings &gt; Secrets. Otherwise reels are staged with scheduled slots and ready-to-upload MP4s.
                  </span>
                </label>
              </div>

              {/* Per-channel duplicate prevention memory */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900">Uploaded Video Memory</div>
                  <div className="mt-0.5 text-slate-500">
                    {(draft.usedVideos?.length ?? 0) === 0
                      ? 'No videos blocked yet. Queued, downloaded, or posted reels are automatically skipped in future searches.'
                      : `${draft.usedVideos?.length ?? 0} uploaded or queued video${(draft.usedVideos?.length ?? 0) === 1 ? '' : 's'} blocked from reappearing in searches.`}
                  </div>
                </div>
                {(draft.usedVideos?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, usedVideos: [] }))}
                    className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-red-50 hover:border-red-200 hover:text-red-700 cursor-pointer whitespace-nowrap"
                  >
                    Clear history
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/60 px-6 py-3.5">
          <div>
            {mode === 'edit' && canDelete && onDelete && (
              <button
                type="button"
                onClick={() => onDelete(draft.id)}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete channel
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 cursor-pointer"
            >
              {mode === 'create' ? 'Create Channel' : 'Save Channel'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
