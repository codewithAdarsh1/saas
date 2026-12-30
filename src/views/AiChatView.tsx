import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Globe, Loader2, Send, Trash2 } from 'lucide-react';
import type { AIProviderChoice, PinSearchResult, ScrapeStats } from '../types/studio';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Array<{ url: string; title: string }>;
  isError?: boolean;
  createdAt: string;
}

interface AiChatViewProps {
  messages: ChatMessage[];
  query: string;
  results: PinSearchResult[];
  scrapeStats: ScrapeStats | null;
  aiProvider: AIProviderChoice;
  onChangeMessages: (next: ChatMessage[]) => void;
}

const STARTER_PROMPTS = [
  'Analyze my scraped 30s+ videos and pick the top 3 to post first',
  'Write 5 viral 0–3s opening hooks for videos over 60 seconds',
  'How do I maximize watch time past the 30-second mark on Shorts and Reels?',
  'Build a 7-day monetization posting schedule across 5 platforms',
];

export const AiChatView: React.FC<AiChatViewProps> = ({
  messages,
  query,
  results,
  scrapeStats,
  aiProvider,
  onChangeMessages,
}) => {
  const [input, setInput] = useState('');
  const [useSearch, setUseSearch] = useState(true);
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const sendPrompt = async (promptText: string) => {
    const text = promptText.trim();
    if (!text || sending) return;
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    onChangeMessages(nextHistory);
    setInput('');
    setSending(true);

    const contextSummary =
      results.length > 0
        ? `Current niche query: "${query}"
Funnel: scanned ${scrapeStats?.totalScanned ?? results.length}, blocked <30s: ${scrapeStats?.droppedShort ?? 0}, qualified: ${results.length}, avg duration: ${scrapeStats?.avgDurationSec ?? 0}s.
Top videos: ${results
            .slice(0, 6)
            .map((v) => `"${v.title}" (${v.durationSec ?? 0}s, ${v.reactions ?? 0} rx, ${v.outlierRatio ?? 0}x outlier, score ${v.viralScore ?? 0})`)
            .join('; ')}`
        : '';

    try {
      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          useSearch,
          context: contextSummary,
          messages: nextHistory.slice(-10).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.reply) {
        throw new Error(data.error || 'AI strategist returned an error.');
      }
      const replyMsg: ChatMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        citations: Array.isArray(data.citations) ? data.citations : [],
        createdAt: new Date().toISOString(),
      };
      onChangeMessages([...nextHistory, replyMsg]);
    } catch (err) {
      const errMsg: ChatMessage = {
        id: `e_${Date.now()}`,
        role: 'assistant',
        content: err instanceof Error ? err.message : 'Unable to reach AI strategist.',
        isError: true,
        createdAt: new Date().toISOString(),
      };
      onChangeMessages([...nextHistory, errMsg]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[calc(100vh-140px)] flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">AI Growth Strategist</h1>
          <p className="mt-1 text-sm text-slate-600">
            Connected to your scraped 30s+ dataset with optional live web search grounding.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-700 whitespace-nowrap">
            <input
              type="checkbox"
              checked={useSearch}
              onChange={(e) => setUseSearch(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
            />
            <Globe className="h-3.5 w-3.5 text-slate-500" />
            Web Search
          </label>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => onChangeMessages([])}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Chat Stream */}
      <div className="flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-slate-900">Ask about your niche, hooks, or monetization</p>
            <p className="mt-1 max-w-md text-xs text-slate-500">
              {results.length > 0
                ? `Loaded context from ${results.length} qualified videos in "${query}".`
                : 'Tip: Run a search in Discover first so answers cite your exact scraped numbers.'}
            </p>
            <div className="mt-5 grid w-full max-w-2xl grid-cols-1 gap-2 sm:grid-cols-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => sendPrompt(prompt)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800 cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[82%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-indigo-600 text-white'
                    : msg.isError
                      ? 'border border-red-200 bg-red-50 text-red-800'
                      : 'border border-slate-200 bg-slate-50 text-slate-800'
                }`}
              >
                <div className="whitespace-pre-wrap">{msg.content}</div>
                {msg.citations && msg.citations.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-2 border-t border-slate-200/80 pt-2 text-[11px]">
                    {msg.citations.map((c) => (
                      <a
                        key={c.url}
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-indigo-700 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {c.title}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
        {sending && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
              Analyzing...
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendPrompt(input);
        }}
        className="flex items-center gap-2"
      >
        <label htmlFor="ai-chat-input" className="sr-only">
          Message AI strategist
        </label>
        <input
          id="ai-chat-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask for viral hooks, retention fixes, RPM strategy, or ffmpeg help..."
          className="flex-1 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/15"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          <Send className="h-4 w-4" />
          Send
        </button>
      </form>
    </div>
  );
};
