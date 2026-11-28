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

export class GeminiProvider implements IAiProvider {
  async generateDecision(messages: AiChatMessage[], cfg: AiProviderConfig): Promise<AiGenerateResult> {
    const start = Date.now();
    const systemParts = messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

    try {
      const model = encodeURIComponent(cfg.model || 'gemini-2.5-flash');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
          contents,
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.3,
            maxOutputTokens: 700,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`GEMINI_HTTP_${res.status}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };

      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const decision = parseStructuredDecision(rawText);

      return {
        decision,
        inputTokens: Number(data.usageMetadata?.promptTokenCount || 0),
        outputTokens: Number(data.usageMetadata?.candidatesTokenCount || 0),
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async createEmbedding(text: string, cfg: AiProviderConfig): Promise<number[] | null> {
    const trimmed = text.trim();
    if (!trimmed || !cfg.apiKey) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 6000));

    try {
      const model = cfg.embeddingModel || 'text-embedding-004';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          content: { parts: [{ text: trimmed.slice(0, 4000) }] },
        }),
        signal: controller.signal,
      });

      if (!res.ok) return null;

      const data = (await res.json()) as { embedding?: { values?: number[] } };
      return Array.isArray(data.embedding?.values) ? data.embedding.values : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(cfg: AiProviderConfig): Promise<{ ok: boolean; errorCode?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 8000));
    try {
      const model = encodeURIComponent(cfg.model || 'gemini-2.5-flash');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Balas JSON {"ok":true}' }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 32 },
        }),
        signal: controller.signal,
      });

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        return { ok: false, errorCode: 'INVALID_API_KEY' };
      }
      if (res.status === 404) {
        return { ok: false, errorCode: 'MODEL_NOT_FOUND' };
      }
      if (!res.ok) {
        return { ok: false, errorCode: 'PROVIDER_UNREACHABLE' };
      }
      return { ok: true };
    } catch {
      return { ok: false, errorCode: 'PROVIDER_UNREACHABLE' };
    } finally {
      clearTimeout(timer);
    }
  }
}

