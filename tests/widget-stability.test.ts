// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { channelRegistry } from '../apps/gateway/src/channel/registry.js';
import { RealtimeHub } from '../apps/gateway/src/realtime/sse.js';
import { sessionStore } from '../apps/gateway/src/session/store.js';
import { BsdLiveChatWidget } from '../packages/widget/src/widget-core.js';

describe('Widget & Gateway SSE Stability (v2.1.2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('calls reply.hijack() on SSE register so Fastify 5 does not close stream prematurely', async () => {
    await channelRegistry.registerChannel({
      channelId: 'default',
      tenantId: 'tnt_default',
      name: 'General Support',
      businessName: 'Bintang Studio Support',
      csPhone: '6285121090886',
      allowedDomains: ['https://bintangstudio.tech'],
      status: 'active',
      createdAt: Date.now(),
    });

    const hub = new RealtimeHub();
    const session = await sessionStore.getOrCreate(
      'ses_sse_hijack_test',
      'cli_sse_test',
      'default',
      'https://bintangstudio.tech/id'
    );

    const reqEmitter = new EventEmitter();
    const mockReq = {
      query: { session_id: session.sessionId },
      headers: { origin: 'https://bintangstudio.tech' },
      raw: reqEmitter,
    } as unknown as FastifyRequest<{ Querystring: { session_id: string } }>;

    const hijackSpy = vi.fn();
    const writtenChunks: string[] = [];
    const mockReply = {
      hijack: hijackSpy,
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
      raw: {
        setHeader: vi.fn(),
        flushHeaders: vi.fn(),
        write: vi.fn((chunk: string) => {
          writtenChunks.push(chunk);
          return true;
        }),
      },
    } as unknown as FastifyReply;

    hub.register(mockReq, mockReply);

    expect(hijackSpy).toHaveBeenCalledTimes(1);
    expect(hub.getConnectionCount()).toBe(1);
    expect(writtenChunks.some((c) => c.includes('event: connected'))).toBe(true);

    // Clean up SSE client
    reqEmitter.emit('close');
    expect(hub.getConnectionCount()).toBe(0);
  });

  it('skips renderMessages during syncMessages when history and metadata are unchanged', async () => {
    const storageMap = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
      removeItem: (k: string) => storageMap.delete(k),
    });

    const widget = new BsdLiveChatWidget({
      gatewayUrl: 'https://chat.bintangstudio.tech',
      channelId: 'default',
      welcomeMessage: 'Halo!',
      lang: 'id',
    });

    const internal = widget as unknown as {
      sessionId: string;
      clientId: string;
      isOpen: boolean;
      messages: Array<{ id: string; sessionId: string; sender: string; text: string; timestamp: number; status: string }>;
      renderMessages: (opts?: { forceScrollBottom?: boolean }) => void;
      syncMessages: () => Promise<void>;
      updateHeaderStatus: () => void;
    };

    const initialMessages = [
      {
        id: 'm1',
        sessionId: 'ses_sync_1',
        sender: 'visitor',
        text: 'Halo',
        timestamp: 1000,
        status: 'sent',
      },
      {
        id: 'm2',
        sessionId: 'ses_sync_1',
        sender: 'ai',
        text: 'Halo! Ada yang bisa dibantu?',
        timestamp: 2000,
        status: 'delivered',
      },
    ];

    internal.sessionId = 'ses_sync_1';
    internal.clientId = 'cli_sync_1';
    internal.isOpen = true;
    internal.messages = [...initialMessages];

    vi.spyOn(internal, 'updateHeaderStatus').mockImplementation(() => {});
    const renderSpy = vi.spyOn(internal, 'renderMessages').mockImplementation(() => {});

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          session_id: 'ses_sync_1',
          session_token: 'tok_1',
          channel_id: 'default',
          status: 'restored',
          business_name: 'Bintang Studio Support',
          welcome_message: 'Halo!',
          history: initialMessages,
          ai_enabled: false,
          chat_mode: 'human',
          relay_state: 'idle',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    // 1. Unchanged history & metadata -> must NOT re-render
    await internal.syncMessages();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).not.toHaveBeenCalled();

    // 2. Changed history (new message arrived) -> MUST render once without forceScrollBottom
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_id: 'ses_sync_1',
          session_token: 'tok_1',
          channel_id: 'default',
          status: 'restored',
          business_name: 'Bintang Studio Support',
          welcome_message: 'Halo!',
          history: [
            ...initialMessages,
            {
              id: 'm3',
              sessionId: 'ses_sync_1',
              sender: 'agent',
              text: 'Halo kak, kami siap membantu.',
              timestamp: 3000,
              status: 'delivered',
            },
          ],
          ai_enabled: false,
          chat_mode: 'human',
          relay_state: 'idle',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await internal.syncMessages();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledWith({ forceScrollBottom: false });
  });
});
