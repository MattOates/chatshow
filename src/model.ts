import { read, write } from './storage.js';
import type { LanguageModel } from 'ai';

export interface ModelSettings {
  /** `anthropic`, or `openai-compatible` (OpenAI, OpenRouter, Ollama, LM Studio, Groq, Gemini's OpenAI endpoint…). */
  provider: 'anthropic' | 'openai-compatible';
  model: string;
  apiKey?: string;
  /** Required for openai-compatible. */
  baseURL?: string;
}

/**
 * Builds an AI SDK model from settings. Provider packages are optional peers, loaded on demand
 * (inside `try`, so bundlers only warn when one isn't installed).
 * For anything else, pass your own AI SDK `LanguageModel` to the element's `model` property.
 */
export async function createModel(s: ModelSettings): Promise<LanguageModel> {
  if (s.provider === 'anthropic') {
    let sdk: typeof import('@ai-sdk/anthropic');
    try { sdk = await import('@ai-sdk/anthropic'); } catch { throw new Error('Anthropic models need @ai-sdk/anthropic: npm i @ai-sdk/anthropic'); }
    // The API key stays in this browser; Anthropic requires this header to allow direct browser calls.
    return sdk.createAnthropic({ apiKey: s.apiKey, baseURL: s.baseURL, headers: { 'anthropic-dangerous-direct-browser-access': 'true' } })(s.model);
  }
  let sdk: typeof import('@ai-sdk/openai-compatible');
  try { sdk = await import('@ai-sdk/openai-compatible'); } catch { throw new Error('This provider needs @ai-sdk/openai-compatible: npm i @ai-sdk/openai-compatible'); }
  if (!s.baseURL) throw new Error('openai-compatible needs a baseURL');
  return sdk.createOpenAICompatible({ name: 'openai-compatible', baseURL: s.baseURL, apiKey: s.apiKey })(s.model);
}

const SETTINGS_KEY = 'chatshow:model';
export const loadSettings = (): ModelSettings | undefined => read<ModelSettings | null>(SETTINGS_KEY, null) ?? undefined;
export const saveSettings = (s: ModelSettings | undefined) =>
  write(SETTINGS_KEY, s);
