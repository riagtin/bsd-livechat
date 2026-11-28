// SPDX-License-Identifier: AGPL-3.0-only
import { IAiProvider } from '../types.js';
import { GeminiProvider } from './gemini.js';
import { OpenAiCompatibleProvider } from './openai-compatible.js';

const geminiProvider = new GeminiProvider();
const openAiProvider = new OpenAiCompatibleProvider();

export function getAiProvider(provider: 'gemini' | 'openai_compatible'): IAiProvider {
  return provider === 'openai_compatible' ? openAiProvider : geminiProvider;
}

export { GeminiProvider, OpenAiCompatibleProvider };

