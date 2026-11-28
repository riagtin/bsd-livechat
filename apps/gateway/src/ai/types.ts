// SPDX-License-Identifier: AGPL-3.0-only
import {
  AiHandoffReason,
  AiTone,
  Channel,
  Tenant,
  VisitorSession,
} from '@bintangstudiodigital/livechat-sdk';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiStructuredDecision {
  reply: string;
  should_handoff: boolean;
  handoff_reason?: Exclude<
    AiHandoffReason,
    'max_turns_reached' | 'quota_exhausted' | 'provider_fallback'
  >;
  handoff_summary?: string;
  confidence: number;
}

export interface AiProviderConfig {
  provider: 'gemini' | 'openai_compatible';
  apiKey: string;
  model: string;
  embeddingModel?: string;
  baseUrl?: string;
  timeoutMs: number;
}

export interface AiGenerateResult {
  decision: AiStructuredDecision;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export interface IAiProvider {
  generateDecision(messages: AiChatMessage[], cfg: AiProviderConfig): Promise<AiGenerateResult>;
  createEmbedding(text: string, cfg: AiProviderConfig): Promise<number[] | null>;
  testConnection(cfg: AiProviderConfig): Promise<{ ok: boolean; errorCode?: string }>;
}

export interface ChannelAiConfig {
  channelId: string;
  tenantId: string;
  enabled: boolean;
  assistantName: string;
  tone: AiTone;
  businessProfile?: string;
  customGuardrails?: string;
  handoffMessage?: string;
  maxAiTurns: number;
  confidenceThreshold: number;
  keyMode: 'platform' | 'byo';
  byoProvider?: 'gemini' | 'openai_compatible';
  byoModel?: string;
  byoEmbeddingModel?: string;
  byoBaseUrl?: string;
  byoApiKeyEnc?: string;
  byoApiKeyHint?: string;
  byoKeyVersion: number;
  updatedAt: number;
  createdAt: number;
}

export interface KnowledgeChunk {
  chunkId: string;
  sourceId: string;
  sourceTitle: string;
  sourceType: 'faq' | 'product' | 'pdf' | 'txt' | 'url';
  content: string;
  score: number;
}

export type AiTurnOutcome =
  | {
      action: 'replied';
      reply: string;
      assistantName: string;
      sourcesUsed: Array<{ title: string; sourceType: string }>;
      inputTokens: number;
      outputTokens: number;
    }
  | {
      action: 'handoff';
      reason: AiHandoffReason;
      transitionReply?: string;
      summary: string;
      silent: boolean;
      assistantName?: string;
    };

export interface AiSimulateInput {
  tenantId: string;
  channelId: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface AiSimulateResult {
  reply: string;
  shouldHandoff: boolean;
  handoffReason?: AiHandoffReason;
  handoffSummary?: string;
  sourcesUsed: Array<{ title: string; sourceType: string }>;
  latencyMs: number;
  assistantName: string;
}

export interface IAiOrchestrator {
  shouldHandleWithAi(session: VisitorSession, channel: Channel, tenant?: Tenant): Promise<boolean>;
  getChannelAiConfig(channelId: string): Promise<ChannelAiConfig | undefined>;
  invalidateChannelCache(channelId: string): void;
  handleVisitorMessage(params: {
    session: VisitorSession;
    channel: Channel;
    tenant?: Tenant;
    text: string;
  }): Promise<AiTurnOutcome>;
  simulate(input: AiSimulateInput): Promise<AiSimulateResult>;
}

export class NoOpAiOrchestrator implements IAiOrchestrator {
  async shouldHandleWithAi(): Promise<boolean> {
    return false;
  }

  async getChannelAiConfig(): Promise<ChannelAiConfig | undefined> {
    return undefined;
  }

  invalidateChannelCache(): void {}

  async handleVisitorMessage(): Promise<AiTurnOutcome> {
    return {
      action: 'handoff',
      reason: 'provider_fallback',
      summary: '',
      silent: true,
    };
  }

  async simulate(): Promise<AiSimulateResult> {
    return {
      reply: '',
      shouldHandoff: true,
      handoffReason: 'provider_fallback',
      sourcesUsed: [],
      latencyMs: 0,
      assistantName: 'Asisten Toko',
    };
  }
}

