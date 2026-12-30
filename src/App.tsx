import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  MessageSquare,
  Plus,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  AIProviderChoice,
  ChannelProfile,
  DeepStrategyReport,
  PinSearchResult,
  QueueItem,
  ScrapeHistoryEntry,
  ScrapeStats,
} from './types/studio';
import {
  MAX_CHANNEL_EXAMPLES,
  addChannelExample,
  createDefaultChannel,
  getVideoFingerprints,
  recordUsedVideos,
} from './utils/channelProfiles';
import { computeChannelLearnedInsights } from './utils/performanceLoop';
import { ChannelModal } from './components/ChannelModal';
import { DiscoverView } from './views/DiscoverView';
import { AnalyticsView } from './views/AnalyticsView';
import { StudioView } from './views/StudioView';
import { AiChatView, ChatMessage } from './views/AiChatView';
import { PublishHubView } from './views/PublishHubView';

type TabId = 'discover' | 'analytics' | 'studio' | 'chat' | 'publish';

const STORAGE_KEY = 'syncflow_v5_state';
const CHANNELS_STORAGE_KEY = 'syncflow_v5_channels';

function readChannelsState(): { channels: ChannelProfile[]; activeChannelId: string } {
  try {
    const raw = localStorage.getItem(CHANNELS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.channels) && parsed.channels.length > 0) {
        const list = parsed.channels as ChannelProfile[];
        const activeId =
          typeof parsed.activeChannelId === 'string' && list.some((c) => c.id === parsed.activeChannelId)
            ? parsed.activeChannelId
            : list[0].id;
        return { channels: list, activeChannelId: activeId };
      }
    }
  } catch {
    // Fallback to default channel
  }
  const def = createDefaultChannel();
  return { channels: [def], activeChannelId: def.id };
}

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed[key] !== undefined ? parsed[key] : fallback;
  } catch {
    return fallback;
  }
}

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: typeof Search }> = [
  { id: 'discover', label: 'Discover', icon: Search },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'studio', label: 'Studio', icon: SlidersHorizontal },
  { id: 'chat', label: 'AI Strategist', icon: MessageSquare },
  { id: 'publish', label: 'Publish Queue', icon: Send },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('discover');
  const [aiProvider] = useState<AIProviderChoice>('auto');
  const [query, setQuery] = useState<string>(() => readStorage('query', ''));
  const [results, setResults] = useState<PinSearchResult[]>(() => readStorage('results', []));
  const [scrapeStats, setScrapeStats] = useState<ScrapeStats | null>(() => readStorage('scrapeStats', null));
  const [scrapeHistory, setScrapeHistory] = useState<ScrapeHistoryEntry[]>(() => readStorage('scrapeHistory', []));
  const [strategyReport, setStrategyReport] = useState<DeepStrategyReport | null>(() => readStorage('strategyReport', null));
  const [studioVideo, setStudioVideo] = useState<PinSearchResult | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>(() => readStorage('queue', []));
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => readStorage('chatMessages', []));
  const [channelStore, setChannelStore] = useState<{ channels: ChannelProfile[]; activeChannelId: string }>(
    () => readChannelsState(),
  );
  const [channelModalState, setChannelModalState] = useState<{ mode: 'create' | 'edit'; channel: ChannelProfile } | null>(
    null,
  );
  const [toast, setToast] = useState<{ title: string; message: string } | null>(null);

  const channels = channelStore.channels;
  const activeChannel =
    channels.find((c) => c.id === channelStore.activeChannelId) ?? channels[0];

  const notify = useCallback((title: string, message: string) => {
    setToast({ title, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          query,
          results: results.slice(0, 60),
          scrapeStats,
          scrapeHistory: scrapeHistory.slice(0, 20),
          strategyReport,
          queue: queue.slice(0, 100),
          chatMessages: chatMessages.slice(-40),
        }),
      );
    } catch {
      // Ignore quota errors
    }
  }, [query, results, scrapeStats, scrapeHistory, strategyReport, queue, chatMessages]);

  useEffect(() => {
    try {
      localStorage.setItem(CHANNELS_STORAGE_KEY, JSON.stringify(channelStore));
    } catch {
      // Ignore quota errors
    }
  }, [channelStore]);

  const handleOpenCreateChannel = () => {
    const fresh = createDefaultChannel();
    fresh.id = `ch_${Date.now()}`;
    fresh.name = `Channel ${channels.length + 1}`;
    fresh.handle = `@Channel${channels.length + 1}`;
    fresh.watermark = { ...fresh.watermark, text: fresh.handle };
    setChannelModalState({ mode: 'create', channel: fresh });
  };

  const handleSaveChannel = (saved: ChannelProfile) => {
    setChannelStore((prev) => {
      const exists = prev.channels.some((c) => c.id === saved.id);
      const nextList = exists
        ? prev.channels.map((c) => (c.id === saved.id ? saved : c))
        : [...prev.channels, saved];
      return { channels: nextList, activeChannelId: saved.id };
    });
    setChannelModalState(null);
    if (saved.nicheQuery) setQuery(saved.nicheQuery);
    notify(
      channelModalState?.mode === 'create' ? 'Channel created' : 'Channel updated',
      `${saved.name} (${saved.language}, ${saved.contentMode}) is now active.`,
    );
  };

  const handleDeleteChannel = (channelId: string) => {
    setChannelStore((prev) => {
      if (prev.channels.length <= 1) return prev;
      const nextList = prev.channels.filter((c) => c.id !== channelId);
      const nextActive = prev.activeChannelId === channelId ? nextList[0].id : prev.activeChannelId;
      return { channels: nextList, activeChannelId: nextActive };
    });
    setChannelModalState(null);
    notify('Channel removed', 'Switched back to your remaining channel.');
  };

  const handleAddChannelExample = useCallback(
    (video: PinSearchResult) => {
      setChannelStore((prev) => {
        const current = prev.channels.find((c) => c.id === prev.activeChannelId);
        if (!current) return prev;
        if (current.examples.length >= MAX_CHANNEL_EXAMPLES) {
          notify('Example limit reached', `Max ${MAX_CHANNEL_EXAMPLES} examples per channel. Edit channel to replace one.`);
          return prev;
        }
        const nextExamples = addChannelExample(current.examples, {
          title: video.seoTitle || video.title,
          description: (video.description || '').slice(0, 180) || undefined,
          sourceUrl: video.pinUrl,
        });
        if (nextExamples.length === current.examples.length) {
          notify('Already saved', 'This reel is already in your channel examples.');
          return prev;
        }
        notify(
          `Saved example (${nextExamples.length}/${MAX_CHANNEL_EXAMPLES})`,
          `AI will now hunt reels matching "${(video.seoTitle || video.title).slice(0, 40)}" for ${current.name}.`,
        );
        return {
          ...prev,
          channels: prev.channels.map((c) =>
            c.id === current.id ? { ...c, examples: nextExamples } : c,
          ),
        };
      });
    },
    [notify],
  );

  const handleResultsUpdate = (
    nextResults: PinSearchResult[],
    nextStats?: ScrapeStats | null,
    executedQuery?: string,
  ) => {
    setResults(nextResults);
    if (nextStats !== undefined) {
      setScrapeStats(nextStats);
      if (nextStats && executedQuery) {
        const avgScore =
          nextResults.length > 0
            ? Math.round(nextResults.reduce((a, v) => a + (v.viralScore ?? 0), 0) / nextResults.length)
            : 0;
        const entry: ScrapeHistoryEntry = {
          id: `run_${Date.now()}`,
          query: executedQuery,
          scannedAt: nextStats.scannedAt,
          minDurationSec: nextStats.minDurationSec,
          maxDurationSec: nextStats.maxDurationSec,
          qualifiedCount: nextStats.qualifiedCount,
          droppedShort: nextStats.droppedShort,
          avgViralScore: avgScore,
          topReactions: nextStats.topReactions,
          avgDurationSec: nextStats.avgDurationSec,
          shortsMonetizableCount: nextStats.shortsMonetizableCount,
        };
        setScrapeHistory((prev) => [entry, ...prev].slice(0, 20));
      }
    }
  };

  const recordChannelUsed = useCallback(
    (
      channelId: string,
      entries: Array<{
        id: string;
        title: string;
        status: 'queued' | 'downloaded' | 'posted';
        pinUrl?: string;
        sourceUrl?: string;
        videoUrl?: string;
        streamUrl?: string;
      }>,
    ) => {
      if (entries.length === 0) return;
      const prepared = entries
        .map((e) => ({
          id: e.id,
          title: e.title,
          status: e.status,
          fingerprints: getVideoFingerprints(e),
        }))
        .filter((e) => e.fingerprints.length > 0);
      if (prepared.length === 0) return;
      setChannelStore((prev) => ({
        ...prev,
        channels: prev.channels.map((c) =>
          c.id === channelId
            ? { ...c, usedVideos: recordUsedVideos(c.usedVideos, prepared) }
            : c,
        ),
      }));
    },
    [],
  );

  const handleRecordUsedVideos = useCallback(
    (videos: PinSearchResult[], status: 'queued' | 'downloaded') => {
      recordChannelUsed(
        activeChannel.id,
        videos.map((v) => ({
          id: v.id,
          title: v.title || v.seoTitle || 'Reel',
          status,
          pinUrl: v.pinUrl,
          videoUrl: v.videoUrl,
        })),
      );
    },
    [activeChannel.id, recordChannelUsed],
  );

  const handleAddQueueItems = (items: QueueItem[]) => {
    if (items.length === 0) return;
    const stamped = items.map((item) =>
      item.channelId ? item : { ...item, channelId: activeChannel.id },
    );
    setQueue((prev) => [...stamped, ...prev].slice(0, 100));
    // Record per-channel fingerprints so deleting from Queue later does NOT cause duplicates to reappear
    const grouped = new Map<string, QueueItem[]>();
    for (const item of stamped) {
      const cid = item.channelId || activeChannel.id;
      const list = grouped.get(cid) ?? [];
      list.push(item);
      grouped.set(cid, list);
    }
    for (const [cid, list] of grouped.entries()) {
      recordChannelUsed(
        cid,
        list.map((q) => ({
          id: q.id,
          title: q.title,
          status: 'queued',
          sourceUrl: q.sourceUrl,
          streamUrl: q.streamUrl,
        })),
      );
    }
    notify(
      stamped.length === 1 ? 'Added to Publish Queue' : `Added ${stamped.length} videos to queue`,
      'Blocked from reappearing in future searches for this channel.',
    );
  };

  const handleExportWorkspace = useCallback(() => {
    const payload = {
      version: 5,
      exportedAt: new Date().toISOString(),
      channelStore,
      queue,
      scrapeHistory,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflow-workspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify('Workspace backup saved', `Exported ${channels.length} channels and ${queue.length} queued reels.`);
  }, [channelStore, channels.length, notify, queue, scrapeHistory]);

  const handleImportWorkspace = useCallback(
    async (file: File) => {
      if (file.size > 10 * 1024 * 1024) {
        notify('Backup too large', 'Please choose a JSON backup smaller than 10 MB.');
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('Invalid backup format.');
        }
        const rawChannels = parsed.channelStore?.channels;
        const importedQueue = Array.isArray(parsed.queue) ? (parsed.queue as QueueItem[]).slice(0, 100) : null;
        const importedHistory = Array.isArray(parsed.scrapeHistory)
          ? (parsed.scrapeHistory as ScrapeHistoryEntry[]).slice(0, 20)
          : null;

        if (!Array.isArray(rawChannels) || rawChannels.length === 0) {
          throw new Error('Backup does not contain valid channel profiles.');
        }

        const nextChannels = (rawChannels as ChannelProfile[])
          .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
          .map((c) =>
            importedQueue
              ? { ...c, learnedInsights: computeChannelLearnedInsights(importedQueue, c.id) ?? c.learnedInsights }
              : c,
          );
        if (nextChannels.length === 0) {
          throw new Error('No valid channels found in backup.');
        }
        const nextActiveId =
          typeof parsed.channelStore?.activeChannelId === 'string' &&
          nextChannels.some((c) => c.id === parsed.channelStore.activeChannelId)
            ? parsed.channelStore.activeChannelId
            : nextChannels[0].id;

        setChannelStore({ channels: nextChannels, activeChannelId: nextActiveId });
        if (importedQueue) setQueue(importedQueue);
        if (importedHistory) setScrapeHistory(importedHistory);
        notify(
          'Workspace restored',
          `Loaded ${nextChannels.length} channels${importedQueue ? ` and ${importedQueue.length} queued reels` : ''}.`,
        );
      } catch (err) {
        notify('Restore failed', err instanceof Error ? err.message : 'Could not read backup JSON.');
      }
    },
    [notify],
  );

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#f5f6f8] text-slate-900 flex">
      {/* Desktop Sidebar (240px) */}
      <aside
        aria-label="Workspace navigation"
        className="hidden md:flex fixed inset-y-0 left-0 z-30 w-60 flex-col border-r border-slate-200 bg-white"
      >
        <div className="flex h-14 items-center border-b border-slate-200 px-5">
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap cursor-pointer"
          >
            SyncFlow Studio
          </button>
        </div>

        {/* Active Channel Switcher */}
        <div className="border-b border-slate-200 px-3 py-3 space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Active Channel
            </span>
            <button
              type="button"
              onClick={handleOpenCreateChannel}
              aria-label="Add new channel"
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Switch active channel"
              value={activeChannel.id}
              onChange={(e) => {
                const nextId = e.target.value;
                setChannelStore((prev) => ({ ...prev, activeChannelId: nextId }));
                const hit = channels.find((c) => c.id === nextId);
                if (hit) notify('Switched channel', `${hit.name} · ${hit.language} · ${hit.contentMode}`);
              }}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none cursor-pointer"
            >
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setChannelModalState({ mode: 'edit', channel: activeChannel })}
              aria-label="Edit active channel settings"
              className="shrink-0 rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="px-1 text-[11px] text-slate-500 truncate">
            {activeChannel.language} · {activeChannel.contentMode} · {activeChannel.examples.length}/{MAX_CHANNEL_EXAMPLES} ex
          </div>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={active ? 2.2 : 1.8} />
                  {item.label}
                </span>
                {item.id === 'publish' && queue.length > 0 && (
                  <span className="font-mono text-xs tabular-nums text-indigo-600">
                    {queue.length}
                  </span>
                )}
                {item.id === 'discover' && results.length > 0 && (
                  <span className="font-mono text-xs tabular-nums text-slate-400">
                    {results.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 px-5 py-3.5 text-xs text-slate-500">
          30s+ minimum floor active
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col md:pl-60">
        {/* Top Bar Contract */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-8">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="font-bold text-slate-900 md:hidden whitespace-nowrap">SyncFlow</span>
            <span className="text-slate-300 md:hidden">/</span>
            <span className="hidden md:inline truncate font-medium text-slate-700 whitespace-nowrap">
              {activeNav.label}
            </span>
            {/* Compact Mobile Channel Switcher */}
            <div className="flex md:hidden min-w-0 items-center gap-1">
              <select
                aria-label="Switch channel on mobile"
                value={activeChannel.id}
                onChange={(e) =>
                  setChannelStore((prev) => ({ ...prev, activeChannelId: e.target.value }))
                }
                className="max-w-[140px] truncate rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setChannelModalState({ mode: 'edit', channel: activeChannel })}
                aria-label="Channel settings"
                className="shrink-0 rounded-md border border-slate-200 p-1 text-slate-600"
              >
                <Settings2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOpenCreateChannel}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              Channel
            </button>
            {activeTab !== 'discover' ? (
              <button
                type="button"
                onClick={() => setActiveTab('discover')}
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 cursor-pointer whitespace-nowrap"
              >
                New Search
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('analytics')}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                Analytics
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 pb-24 pt-6 sm:px-8 md:pb-12">
          {activeTab === 'discover' && (
            <DiscoverView
              query={query}
              onQueryChange={setQuery}
              results={results}
              scrapeStats={scrapeStats}
              strategyReport={strategyReport}
              aiProvider={aiProvider}
              activeChannel={activeChannel}
              queue={queue}
              onEditChannel={() => setChannelModalState({ mode: 'edit', channel: activeChannel })}
              onAddChannelExample={handleAddChannelExample}
              onRecordUsedVideos={handleRecordUsedVideos}
              onResultsUpdate={handleResultsUpdate}
              onStrategyUpdate={setStrategyReport}
              onAddQueueItems={handleAddQueueItems}
              onOpenStudio={(video) => {
                setStudioVideo(video);
                setActiveTab('studio');
              }}
              onOpenAnalytics={() => setActiveTab('analytics')}
              onOpenQueue={() => setActiveTab('publish')}
              onNotify={notify}
            />
          )}
          {activeTab === 'analytics' && (
            <AnalyticsView
              query={query}
              results={results}
              scrapeStats={scrapeStats}
              scrapeHistory={scrapeHistory}
              aiProvider={aiProvider}
              activeChannel={activeChannel}
              queue={queue}
              onGoDiscover={() => setActiveTab('discover')}
              onGoPublish={() => setActiveTab('publish')}
              onNotify={notify}
            />
          )}
          {activeTab === 'studio' && (
            <StudioView
              activeVideo={studioVideo ?? results[0] ?? null}
              activeChannel={activeChannel}
              aiProvider={aiProvider}
              onAddQueueItem={(item) => handleAddQueueItems([item])}
              onNotify={notify}
            />
          )}
          {activeTab === 'chat' && (
            <AiChatView
              messages={chatMessages}
              query={query}
              results={results}
              scrapeStats={scrapeStats}
              aiProvider={aiProvider}
              onChangeMessages={setChatMessages}
            />
          )}
          {activeTab === 'publish' && (
            <PublishHubView
              queue={queue}
              activeChannel={activeChannel}
              aiProvider={aiProvider}
              onExportWorkspace={handleExportWorkspace}
              onImportWorkspace={handleImportWorkspace}
              onUpdateQueueItem={(id, patch) => {
                const target = queue.find((q) => q.id === id);
                const nextQueue = queue.map((q) => (q.id === id ? { ...q, ...patch } : q));
                setQueue(nextQueue);
                const targetChannelId = target?.channelId || activeChannel.id;
                if (patch.metrics !== undefined || patch.status !== undefined) {
                  const learned = computeChannelLearnedInsights(nextQueue, targetChannelId);
                  setChannelStore((prev) => ({
                    ...prev,
                    channels: prev.channels.map((c) =>
                      c.id === targetChannelId ? { ...c, learnedInsights: learned } : c,
                    ),
                  }));
                }
                if (patch.status === 'posted' && target) {
                  recordChannelUsed(targetChannelId, [
                    {
                      id: target.id,
                      title: target.title,
                      status: 'posted',
                      sourceUrl: target.sourceUrl,
                      streamUrl: target.streamUrl,
                    },
                  ]);
                }
              }}
              onRemoveQueueItem={(id) => {
                const target = queue.find((q) => q.id === id);
                const nextQueue = queue.filter((q) => q.id !== id);
                setQueue(nextQueue);
                if (target?.metrics?.views) {
                  const targetChannelId = target.channelId || activeChannel.id;
                  const learned = computeChannelLearnedInsights(nextQueue, targetChannelId);
                  setChannelStore((prev) => ({
                    ...prev,
                    channels: prev.channels.map((c) =>
                      c.id === targetChannelId ? { ...c, learnedInsights: learned } : c,
                    ),
                  }));
                }
              }}
              onGoDiscover={() => setActiveTab('discover')}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 border-t border-slate-200 bg-white/95 backdrop-blur px-1 py-1"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] font-medium cursor-pointer ${
                active ? 'text-indigo-700' : 'text-slate-500'
              }`}
            >
              <Icon className="h-4 w-4" strokeWidth={active ? 2.2 : 1.75} />
              <span className="truncate max-w-full px-0.5">{item.label.split(' ')[0]}</span>
            </button>
          );
        })}
      </nav>

      {/* Notification Toast */}
      {toast && (
        <div
          role="status"
          className="fixed top-16 right-4 z-50 max-w-xs rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg sm:right-6"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-900">{toast.title}</div>
              <div className="mt-0.5 text-xs text-slate-600 leading-snug">{toast.message}</div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
      {/* Channel Profile Modal */}
      {channelModalState && (
        <ChannelModal
          mode={channelModalState.mode}
          initialChannel={channelModalState.channel}
          canDelete={channels.length > 1}
          onClose={() => setChannelModalState(null)}
          onSave={handleSaveChannel}
          onDelete={handleDeleteChannel}
        />
      )}
    </div>
  );
}
