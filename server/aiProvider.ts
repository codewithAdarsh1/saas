import { GoogleGenAI } from '@google/genai';

export type AIProviderChoice = 'auto' | 'gemini' | 'groq';

export interface AIProviderStatus {
  groqConfigured: boolean;
  groqModel: string;
  geminiConfigured: boolean;
  geminiModel: string;
  activeDefault: 'groq' | 'gemini' | 'none';
}

export interface AIChatCitation {
  url: string;
  title: string;
}

export interface AIResult {
  text: string;
  provider: 'groq' | 'gemini';
  model: string;
  citations: AIChatCitation[];
}

const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const DEFAULT_GEMINI_LITE_MODEL = 'gemini-3.5-flash-lite';

let cachedGemini: GoogleGenAI | null = null;
let heliumCooldownUntil = 0;
let googleSearchCooldownUntil = 0;
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

function isQuotaError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return lower.includes('429') || lower.includes('rate limit') || lower.includes('quota') || lower.includes('resource_exhausted');
}

export function isGoogleSearchAvailable(): boolean {
  return Date.now() >= googleSearchCooldownUntil;
}

function getGeminiClient(): GoogleGenAI {
  if (!cachedGemini) {
    cachedGemini = new GoogleGenAI({
      apiKey: process.env['GEMINI_API_KEY'],
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedGemini;
}

export function getAIProviderStatus(): AIProviderStatus {
  const groqConfigured = Boolean(process.env['GROQ_API_KEY']?.trim());
  const geminiConfigured = Boolean(process.env['GEMINI_API_KEY']?.trim());
  return {
    groqConfigured,
    groqModel: (process.env['GROQ_MODEL'] || DEFAULT_GROQ_MODEL).trim(),
    geminiConfigured,
    geminiModel: DEFAULT_GEMINI_MODEL,
    activeDefault: geminiConfigured ? 'gemini' : groqConfigured ? 'groq' : 'none',
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function callGroq(params: {
  system: string;
  prompt: string;
  jsonMode?: boolean;
  maxTokens?: number;
}): Promise<AIResult> {
  const apiKey = process.env['GROQ_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured in Settings > Secrets.');
  }
  const model = (process.env['GROQ_MODEL'] || DEFAULT_GROQ_MODEL).trim();
  const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: params.system },
        { role: 'user', content: params.prompt },
      ],
      temperature: 0.6,
      max_tokens: params.maxTokens ?? 1800,
      ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: AbortSignal.timeout(25_000),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  if (!resp.ok) {
    throw new Error(data.error?.message || `Groq API error (${resp.status})`);
  }
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error('Empty response from Groq.');
  }
  return { text, provider: 'groq', model, citations: [] };
}

async function callGemini(params: {
  system: string;
  prompt: string;
  useSearch?: boolean;
  jsonSchema?: Record<string, unknown>;
  jsonMode?: boolean;
  timeoutMs?: number;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  preferLite?: boolean;
}): Promise<AIResult> {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  const ai = getGeminiClient();

  const shouldUseSearch =
    Boolean(params.useSearch) &&
    !params.jsonSchema &&
    !params.jsonMode &&
    Date.now() >= googleSearchCooldownUntil;

  const modelOrder: string[] =
    params.preferLite || Date.now() < heliumCooldownUntil
      ? [DEFAULT_GEMINI_LITE_MODEL]
      : [DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_LITE_MODEL];

  let lastError: Error | null = null;
  for (const modelName of modelOrder) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: modelName,
          system_instruction: params.system,
          input: params.prompt,
          store: false,
          ...(modelName === DEFAULT_GEMINI_MODEL && params.thinkingLevel
            ? { generation_config: { thinking_level: params.thinkingLevel } }
            : modelName === DEFAULT_GEMINI_LITE_MODEL && (params.preferLite || params.thinkingLevel === 'minimal' || params.thinkingLevel === 'low')
              ? { generation_config: { thinking_level: 'minimal' } }
              : {}),
          ...(shouldUseSearch ? { tools: [{ type: 'google_search' }] } : {}),
          ...(params.jsonSchema
            ? {
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: params.jsonSchema,
                },
              }
            : params.jsonMode
              ? {
                  response_format: {
                    type: 'text',
                    mime_type: 'application/json',
                  },
                }
              : {}),
        }),
        params.timeoutMs ?? (modelName === DEFAULT_GEMINI_LITE_MODEL ? 18_000 : 28_000),
        `Gemini (${modelName}) request`,
      );
      const text = (interaction.output_text || '').trim();
      if (!text) {
        throw new Error(`Empty response from ${modelName}.`);
      }
      const citations: AIChatCitation[] = [];
      const seen = new Set<string>();
      const steps =
        (
          interaction as {
            steps?: Array<{
              type?: string;
              content?: Array<{
                type?: string;
                annotations?: Array<{ type?: string; url?: string; title?: string }>;
              }>;
            }>;
          }
        ).steps ?? [];
      for (const step of steps) {
        if (step?.type !== 'model_output') continue;
        for (const block of step.content ?? []) {
          if (block?.type !== 'text') continue;
          for (const ann of block.annotations ?? []) {
            if (ann?.type !== 'url_citation' || !ann.url) continue;
            try {
              const parsed = new URL(ann.url);
              if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
              const norm = parsed.toString();
              if (seen.has(norm)) continue;
              seen.add(norm);
              citations.push({ url: norm, title: (ann.title || parsed.hostname).slice(0, 120) });
            } catch {
              continue;
            }
          }
        }
      }
      return {
        text,
        provider: 'gemini',
        model: modelName,
        citations: citations.slice(0, 10),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = err instanceof Error ? err : new Error(msg);
      if (shouldUseSearch && isQuotaError(msg)) {
        googleSearchCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
      }
      if (modelName === DEFAULT_GEMINI_MODEL && isQuotaError(msg)) {
        heliumCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new Error('Gemini request failed.');
}

export async function runAI(params: {
  provider?: AIProviderChoice;
  system: string;
  prompt: string;
  useSearch?: boolean;
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  maxTokens?: number;
  timeoutMs?: number;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  preferLite?: boolean;
}): Promise<AIResult> {
  const status = getAIProviderStatus();
  const choice: AIProviderChoice = params.provider ?? 'auto';
  const order: Array<'gemini' | 'groq'> =
    choice === 'groq'
      ? ['groq']
      : choice === 'gemini'
        ? ['gemini']
        : ['gemini', 'groq'];

  const errors: string[] = [];
  for (const p of order) {
    if (p === 'gemini' && !status.geminiConfigured) {
      if (choice === 'gemini') errors.push('GEMINI_API_KEY is not configured in Settings > Secrets.');
      continue;
    }
    if (p === 'groq' && !status.groqConfigured) {
      if (choice === 'groq') errors.push('GROQ_API_KEY is not configured in Settings > Secrets.');
      continue;
    }
    try {
      if (p === 'gemini') {
        return await callGemini({
          system: params.system,
          prompt: params.prompt,
          useSearch: params.useSearch,
          jsonSchema: params.jsonSchema,
          jsonMode: params.jsonMode,
          timeoutMs: params.timeoutMs,
          thinkingLevel: params.thinkingLevel,
          preferLite: params.preferLite,
        });
      }
      return await callGroq({
        system: params.system,
        prompt: params.prompt,
        jsonMode: params.jsonMode || Boolean(params.jsonSchema),
        maxTokens: params.maxTokens,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${p.toUpperCase()}: ${msg}`);
    }
  }
  if (errors.length === 0) {
    throw new Error('No AI provider key configured. Check Settings > Secrets.');
  }
  throw new Error(errors.join(' | '));
}

export function extractJsonObject<T>(raw: string): T {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const slice = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  return JSON.parse(slice) as T;
}
