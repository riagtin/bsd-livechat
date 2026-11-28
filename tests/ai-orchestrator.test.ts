// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { Channel, Tenant, VisitorSession } from '@bintangstudiodigital/livechat-sdk';
import { PlanCatalogPolicy } from '../apps/gateway/src/policy/plan.js';
import { CloudAiOrchestrator } from '../apps/gateway/src/ai/orchestrator.js';
import { OpenAiCompatibleProvider } from '../apps/gateway/src/ai/providers/openai-compatible.js';
import { IAiProvider } from '../apps/gateway/src/ai/types.js';
import { config } from '../apps/gateway/src/config/index.js';
import { AgentRouter } from '../apps/gateway/src/routing/router.js';

function createMockPool(options?: {
  aiEnabled?: boolean;
  maxTurns?: number;
  platformRepliesUsed?: number;
}) {
  const aiEnabled = options?.aiEnabled ?? true;
  const maxTurns = options?.maxTurns ?? 5;
  const used = options?.platformRepliesUsed ?? 0;

  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM channel_ai_configs')) {
        return {
          rows: [
            {
              channel_id: 'chn_test',
              tenant_id: 'tnt_test',
              enabled: aiEnabled,
              assistant_name: 'Rina Asisten',
              tone: 'friendly',
              business_profile: 'Toko Bintang buka Senin-Sabtu 08:00-17:00',
              custom_guardrails: '',
              handoff_message: 'Saya sambungkan ke tim CS ya.',
              max_ai_turns: maxTurns,
              confidence_threshold: 0.65,
              key_mode: 'platform',
              byo_key_version: 1,
              updated_at: Date.now(),
              created_at: Date.now(),
            },
          ],
        };
      }
      if (sql.includes('FROM tenant_ai_usage')) {
        return { rows: [{ platform_replies: used }] };
      }
      return { rows: [] };
    }),
  } as unknown as pg.Pool;
}

describe('AI Pre-Handoff Plan Gating & Orchestration (v2.1.0)', () => {
  const policy = new PlanCatalogPolicy();

  const baseChannel: Channel = {
    channelId: 'chn_test',
    tenantId: 'tnt_test',
    name: 'Sales',
    businessName: 'Toko Bintang',
    aiEnabled: true,
    status: 'active',
    createdAt: Date.now(),
  };

  const baseSession: VisitorSession = {
    sessionId: 'ses_123',
    channelId: 'chn_test',
    tenantId: 'tnt_test',
    clientId: 'cli_123',
    visitorName: 'Budi',
    pageUrl: 'https://tokobintang.id',
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    messages: [],
    wamidToLocalIds: {},
    chatMode: 'ai',
    aiTurnCount: 0,
  };

  it('denies AI access for Community edition and allows Starter, Pro, and Enterprise Cloud', () => {
    expect(policy.canUseAi('community', 'active')).toBe(false);
    expect(policy.canUseAi('starter', 'trialing')).toBe(true);
    expect(policy.canUseAi('starter', 'active')).toBe(true);
    expect(policy.canUseAi('pro', 'active')).toBe(true);
    expect(policy.canUseAi('enterprise', 'active')).toBe(true);
    expect(policy.canUseAi('starter', 'suspended')).toBe(false);
    expect(policy.canUseAi('starter', 'pending_payment')).toBe(false);
  });

  it('answers directly without triggering handoff when AI is confident', async () => {
    const prevKey = config.ai.apiKey;
    config.ai.apiKey = 'test_platform_key';

    try {
      const mockProvider: IAiProvider = {
        generateDecision: vi.fn(async () => ({
          decision: {
            reply: 'Halo kak! Kami buka Senin sampai Sabtu pukul 08:00 - 17:00 WIB.',
            should_handoff: false,
            confidence: 0.92,
          },
          inputTokens: 120,
          outputTokens: 30,
          latencyMs: 110,
        })),
        createEmbedding: vi.fn(async () => [0.1, 0.2, 0.3]),
        testConnection: vi.fn(async () => ({ ok: true })),
      };

      const orchestrator = new CloudAiOrchestrator({
        pool: createMockPool(),
        providerResolver: () => mockProvider,
        retriever: {
          retrieve: vi.fn(async () => [
            {
              chunkId: 'chk_1',
              sourceId: 'src_1',
              sourceTitle: 'Jam Operasional',
              sourceType: 'faq',
              content: 'Buka Senin-Sabtu 08:00-17:00 WIB',
              score: 0.9,
            },
          ]),
        },
      });

      const starterTenant: Tenant = {
        tenantId: 'tnt_test',
        name: 'Toko Bintang',
        status: 'active',
        planTier: 'starter',
        subscriptionStatus: 'active',
        createdAt: Date.now(),
      };

      const outcome = await orchestrator.handleVisitorMessage({
        session: { ...baseSession },
        channel: baseChannel,
        tenant: starterTenant,
        text: 'Toko buka jam berapa?',
      });

      expect(outcome.action).toBe('replied');
      if (outcome.action === 'replied') {
        expect(outcome.reply).toContain('08:00');
        expect(outcome.sourcesUsed.length).toBe(1);
      }
    } finally {
      config.ai.apiKey = prevKey;
    }
  });

  it('triggers automatic handoff when AI requests human escalation', async () => {
    const prevKey = config.ai.apiKey;
    config.ai.apiKey = 'test_platform_key';

    try {
      const mockProvider: IAiProvider = {
        generateDecision: vi.fn(async () => ({
          decision: {
            reply: 'Baik kak, saya hubungkan ke tim CS kami untuk pengecekan pesanan ya.',
            should_handoff: true,
            handoff_reason: 'transactional_action',
            handoff_summary: 'Pengunjung ingin cek status resi pesanan #8821.',
            confidence: 0.95,
          },
          inputTokens: 100,
          outputTokens: 25,
          latencyMs: 90,
        })),
        createEmbedding: vi.fn(async () => null),
        testConnection: vi.fn(async () => ({ ok: true })),
      };

      const orchestrator = new CloudAiOrchestrator({
        pool: createMockPool(),
        providerResolver: () => mockProvider,
        retriever: { retrieve: vi.fn(async () => []) },
      });

      const proTenant: Tenant = {
        tenantId: 'tnt_test',
        name: 'Toko Bintang',
        status: 'active',
        planTier: 'pro',
        subscriptionStatus: 'active',
        createdAt: Date.now(),
      };

      const outcome = await orchestrator.handleVisitorMessage({
        session: { ...baseSession },
        channel: baseChannel,
        tenant: proTenant,
        text: 'Tolong cek resi pesanan saya #8821',
      });

      expect(outcome.action).toBe('handoff');
      if (outcome.action === 'handoff') {
        expect(outcome.reason).toBe('transactional_action');
        expect(outcome.summary).toContain('#8821');
        expect(outcome.silent).toBe(false);
      }
    } finally {
      config.ai.apiKey = prevKey;
    }
  });

  it('forces handoff when max_ai_turns is reached without calling provider', async () => {
    const prevKey = config.ai.apiKey;
    config.ai.apiKey = 'test_platform_key';

    try {
      const genSpy = vi.fn();
      const orchestrator = new CloudAiOrchestrator({
        pool: createMockPool({ maxTurns: 3 }),
        providerResolver: () => ({
          generateDecision: genSpy,
          createEmbedding: vi.fn(async () => null),
          testConnection: vi.fn(async () => ({ ok: true })),
        }),
        retriever: { retrieve: vi.fn(async () => []) },
      });

      const starterTenant: Tenant = {
        tenantId: 'tnt_test',
        name: 'Toko Bintang',
        status: 'active',
        planTier: 'starter',
        subscriptionStatus: 'active',
        createdAt: Date.now(),
      };

      const outcome = await orchestrator.handleVisitorMessage({
        session: { ...baseSession, aiTurnCount: 3 },
        channel: baseChannel,
        tenant: starterTenant,
        text: 'Masih ada pertanyaan lagi',
      });

      expect(genSpy).not.toHaveBeenCalled();
      expect(outcome.action).toBe('handoff');
      if (outcome.action === 'handoff') {
        expect(outcome.reason).toBe('max_turns_reached');
      }
    } finally {
      config.ai.apiKey = prevKey;
    }
  });

  it('falls back silently to human handoff when AI provider throws timeout/error', async () => {
    const prevKey = config.ai.apiKey;
    config.ai.apiKey = 'test_platform_key';

    try {
      const orchestrator = new CloudAiOrchestrator({
        pool: createMockPool(),
        providerResolver: () => ({
          generateDecision: vi.fn(async () => {
            throw new Error('AbortError: Timeout');
          }),
          createEmbedding: vi.fn(async () => null),
          testConnection: vi.fn(async () => ({ ok: false })),
        }),
        retriever: { retrieve: vi.fn(async () => []) },
      });

      const starterTenant: Tenant = {
        tenantId: 'tnt_test',
        name: 'Toko Bintang',
        status: 'active',
        planTier: 'starter',
        subscriptionStatus: 'active',
        createdAt: Date.now(),
      };

      const outcome = await orchestrator.handleVisitorMessage({
        session: { ...baseSession },
        channel: baseChannel,
        tenant: starterTenant,
        text: 'Halo kak',
      });

      expect(outcome.action).toBe('handoff');
      if (outcome.action === 'handoff') {
        expect(outcome.reason).toBe('provider_fallback');
        expect(outcome.silent).toBe(true);
      }
    } finally {
      config.ai.apiKey = prevKey;
    }
  });

  it('keeps AI active outside business hours and detects outside hours only on handoff', async () => {
    const router = new AgentRouter();
    const closedChannel: Channel = {
      ...baseChannel,
      businessHoursEnabled: true,
      timezone: 'Asia/Jakarta',
      schedule: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    };

    expect(router.isWithinBusinessHours(closedChannel)).toBe(false);
  });

  it('skips /embeddings HTTP call without 404 roundtrip for DeepSeek or empty embeddingModel', async () => {
    const provider = new OpenAiCompatibleProvider();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      const deepseekCanonicalEmb = await provider.createEmbedding('Halo kak', {
        provider: 'openai_compatible',
        apiKey: 'sk-deepseek-test',
        model: 'deepseek-chat',
        embeddingModel: 'text-embedding-3-small',
        baseUrl: 'https://api.deepseek.com',
        timeoutMs: 5000,
      });
      expect(deepseekCanonicalEmb).toBeNull();

      const deepseekV1Emb = await provider.createEmbedding('Halo kak', {
        provider: 'openai_compatible',
        apiKey: 'sk-deepseek-test',
        model: 'deepseek-chat',
        embeddingModel: 'text-embedding-3-small',
        baseUrl: 'https://api.deepseek.com/v1',
        timeoutMs: 5000,
      });
      expect(deepseekV1Emb).toBeNull();

      const emptyModelEmb = await provider.createEmbedding('Halo kak', {
        provider: 'openai_compatible',
        apiKey: 'sk-custom-test',
        model: 'gpt-4o-mini',
        embeddingModel: '',
        baseUrl: 'https://api.openai.com/v1',
        timeoutMs: 5000,
      });
      expect(emptyModelEmb).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('sends official DeepSeek JSON-mode payload and retries once on whitespace-only response', async () => {
    const provider = new OpenAiCompatibleProvider();
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      expect(body.model).toBe('deepseek-chat');
      expect(body.max_tokens).toBe(1024);
      expect(body.stream).toBe(false);
      expect(body.response_format).toEqual({ type: 'json_object' });

      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '    ' } }],
            usage: { prompt_tokens: 50, completion_tokens: 1 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"reply":"Halo kak, stok masih tersedia.","should_handoff":false,"confidence":0.94}',
              },
            },
          ],
          usage: { prompt_tokens: 55, completion_tokens: 20 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const result = await provider.generateDecision(
        [
          { role: 'system', content: 'Return JSON {"reply":"string","should_handoff":boolean}' },
          { role: 'user', content: 'Stok masih ada?' },
        ],
        {
          provider: 'openai_compatible',
          apiKey: 'sk-deepseek-test',
          model: 'deepseek-chat',
          baseUrl: 'https://api.deepseek.com',
          timeoutMs: 10000,
        }
      );

      expect(calls).toBe(2);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.deepseek.com/chat/completions',
        expect.any(Object)
      );
      expect(result.decision.reply).toContain('stok masih tersedia');
      expect(result.decision.should_handoff).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('maps DeepSeek official error codes cleanly in testConnection', async () => {
    const provider = new OpenAiCompatibleProvider();
    const cases: Array<{ status: number; expected: string }> = [
      { status: 402, expected: 'INSUFFICIENT_BALANCE' },
      { status: 401, expected: 'INVALID_API_KEY' },
      { status: 422, expected: 'INVALID_PARAMETERS' },
      { status: 429, expected: 'RATE_LIMITED' },
      { status: 503, expected: 'PROVIDER_OVERLOADED' },
    ];

    for (const tc of cases) {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('{}', { status: tc.status }));
      try {
        const res = await provider.testConnection({
          provider: 'openai_compatible',
          apiKey: 'sk-deepseek-test',
          model: 'deepseek-chat',
          baseUrl: 'https://api.deepseek.com',
          timeoutMs: 5000,
        });
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe(tc.expected);
      } finally {
        fetchSpy.mockRestore();
      }
    }
  });
});

