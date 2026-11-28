// SPDX-License-Identifier: AGPL-3.0-only
import {
  AiChatMessage,
  AiGenerateResult,
  AiProviderConfig,
  AiStructuredDecision,
  IAiProvider,
} from '../types.js';

function parseStructuredDecision(rawText: string): AiStructuredDecision {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      parsed = JSON.parse(match[0]) as Record<string, unknown>;
    }
  }

  if (!parsed || typeof parsed.reply !== 'string') {
    throw new Error('INVALID_AI_JSON_RESPONSE');
  }

  const validReasons = new Set([
    'visitor_requested_human',
    'out_of_knowledge',
    'transactional_action',
    'complaint_or_urgent',
  ]);
  const rawReason = typeof parsed.handoff_reason === 'string' ? parsed.handoff_reason : undefined;
  const handoffReason =
    rawReason && validReasons.has(rawReason)
      ? (rawReason as AiStructuredDecision['handoff_reason'])
      : undefined;

  const rawConfidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0.8;
  const confidence = Math.max(0, Math.min(1, rawConfidence));

  return {
    reply: parsed.reply.trim(),
    should_handoff: Boolean(parsed.should_handoff),
    handoff_reason: handoffReason,
    handoff_summary:
      typeof parsed.handoff_summary === 'string'
        ? parsed.handoff_summary.trim().slice(0, 220)
        : undefined,
    confidence,
  };
}

function isDeepSeekUrl(baseUrl: string): boolean {
  return baseUrl.toLowerCase().includes('deepseek.com');
}

function mapHttpStatusToErrorCode(status: number): string {
  switch (status) {
    case 401:
    case 403:
      return 'INVALID_API_KEY';
    case 402:
      return 'INSUFFICIENT_BALANCE';
    case 404:
      return 'MODEL_NOT_FOUND';
    case 422:
      return 'INVALID_PARAMETERS';
    case 429:
      return 'RATE_LIMITED';
    case 500:
    case 503:
      return 'PROVIDER_OVERLOADED';
    default:
      return 'PROVIDER_UNREACHABLE';
  }
}

export class OpenAiCompatibleProvider implements IAiProvider {
  private normalizeBaseUrl(baseUrl?: string): string {
    return (baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  }

  async generateDecision(messages: AiChatMessage[], cfg: AiProviderConfig): Promise<AiGenerateResult> {
    const start = Date.now();
    const baseUrl = this.normalizeBaseUrl(cfg.baseUrl);
    const model = cfg.model || (isDeepSeekUrl(baseUrl) ? 'deepseek-chat' : 'gpt-4o-mini');

    for (let attempt = 0; attempt < 2; attempt++) {
      const remainingMs = cfg.timeoutMs - (Date.now() - start);
      if (attempt > 0 && remainingMs < 2500) {
        break;
      }

      const controller = new AbortController();
      const attemptTimeout = attempt === 0 ? cfg.timeoutMs : remainingMs;
      const timer = setTimeout(() => controller.abort(), Math.max(1000, attemptTimeout));

      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.3,
            max_tokens: 1024,
            stream: false,
            response_format: { type: 'json_object' },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          throw new Error(mapHttpStatusToErrorCode(res.status));
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };

        const rawText = data.choices?.[0]?.message?.content || '';
        if (rawText.trim().length === 0) {
          if (attempt === 0 && cfg.timeoutMs - (Date.now() - start) >= 2500) {
            continue;
          }
          throw new Error('INVALID_AI_JSON_RESPONSE');
        }

        const decision = parseStructuredDecision(rawText);

        return {
          decision,
          inputTokens: Number(data.usage?.prompt_tokens || 0),
          outputTokens: Number(data.usage?.completion_tokens || 0),
          latencyMs: Date.now() - start,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Error('INVALID_AI_JSON_RESPONSE');
  }

  async createEmbedding(text: string, cfg: AiProviderConfig): Promise<number[] | null> {
    const trimmed = text.trim();
    const baseUrl = this.normalizeBaseUrl(cfg.baseUrl);
    const embeddingModel = (cfg.embeddingModel || '').trim();
    if (!trimmed || !cfg.apiKey || !embeddingModel || isDeepSeekUrl(baseUrl)) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 6000));

    try {
      const res = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: embeddingModel,
          input: trimmed.slice(0, 4000),
        }),
        signal: controller.signal,
      });

      if (!res.ok) return null;

      const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const vec = data.data?.[0]?.embedding;
      return Array.isArray(vec) ? vec : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(cfg: AiProviderConfig): Promise<{ ok: boolean; errorCode?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 10000));
    try {
      const baseUrl = this.normalizeBaseUrl(cfg.baseUrl);
      const model = cfg.model || (isDeepSeekUrl(baseUrl) ? 'deepseek-chat' : 'gpt-4o-mini');
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with valid JSON: {"ok":true}' }],
          response_format: { type: 'json_object' },
          max_tokens: 32,
          stream: false,
          temperature: 0,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        return { ok: false, errorCode: mapHttpStatusToErrorCode(res.status) };
      }
      return { ok: true };
    } catch {
      return { ok: false, errorCode: 'PROVIDER_UNREACHABLE' };
    } finally {
      clearTimeout(timer);
    }
  }
}

