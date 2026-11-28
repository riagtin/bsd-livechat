// SPDX-License-Identifier: AGPL-3.0-only
import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  InitSessionRequest,
  InitSessionResponse,
  OfflineContactRequest,
  SendMessageRequest,
  SendMessageResponse,
} from '@bintangstudiodigital/livechat-sdk';
import { getAiOrchestrator } from '../ai/index.js';
import { channelRegistry } from '../channel/registry.js';
import { getDatabase } from '../database/index.js';
import { messageDebouncer } from '../debounce/debouncer.js';
import { realtimeHub } from '../realtime/sse.js';
import { agentRouter } from '../routing/router.js';
import { sessionStore } from '../session/store.js';
import {
  generateSessionId,
  createSessionToken,
  verifySessionToken,
} from '../session/token.js';

const DEFAULT_AWAY_MESSAGE =
  'Saat ini tim kami sedang di luar jam operasional. Silakan tinggalkan nama serta email atau nomor WhatsApp Anda agar kami dapat segera menghubungi kembali.';

export const clientRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  /**
   * Initialize or restore a visitor session bound to a specific channel
   */
  fastify.post<{ Body: InitSessionRequest }>('/session', {
    config: {
      rateLimit: {
        max: 15,
        timeWindow: '1 minute',
      },
    },
  }, async (req, reply) => {
    const {
      channel_id,
      client_id,
      existing_session_id,
      page_url,
      referrer,
      user_agent,
      visitor_name,
    } = req.body;

    if (!client_id && !existing_session_id) {
      return reply.status(400).send({ error: 'Missing client_id or existing_session_id' });
    }

    const targetChannelId = channel_id || 'default';
    let channel = channelRegistry.getChannel(targetChannelId);

    if (!channel) {
      await channelRegistry.syncFromDatabase(true);
      channel = channelRegistry.getChannel(targetChannelId);
    }

    if (!channel) {
      return reply.status(404).send({ error: `Channel '${targetChannelId}' not found.` });
    }

    if (channel.status !== 'active') {
      return reply.status(403).send({ error: `Channel '${targetChannelId}' is currently suspended.` });
    }

    // Validate domain origin security for this specific channel
    const origin = req.headers.origin as string | undefined;
    if (origin && !channelRegistry.isDomainAllowedForChannel(channel.channelId, origin)) {
      // Force sync from DB in case domain was just added in Console
      await channelRegistry.syncFromDatabase(true);
      if (!channelRegistry.isDomainAllowedForChannel(channel.channelId, origin)) {
        return reply.status(403).send({
          error: `Origin '${origin}' is not authorized for channel '${channel.channelId}'.`,
        });
      }
    }

    // H2: Use existing session ID if active in store; otherwise generate fresh CSPRNG session ID
    let sessionId: string;
    let isRestored = false;

    if (existing_session_id && sessionStore.get(existing_session_id)) {
      sessionId = existing_session_id;
      isRestored = true;
    } else {
      sessionId = generateSessionId();
    }

    const session = await sessionStore.getOrCreate(
      sessionId,
      client_id || sessionId,
      channel.channelId,
      page_url || '/',
      referrer,
      user_agent || (req.headers['user-agent'] as string),
      visitor_name
    );

    // H2: Sign session token with HMAC-SHA256
    const sessionToken = createSessionToken(session.sessionId, channel.channelId);

    const aiConfig = await getAiOrchestrator().getChannelAiConfig(channel.channelId);

    const response: InitSessionResponse = {
      session_id: session.sessionId,
      session_token: sessionToken,
      channel_id: session.channelId,
      status: isRestored ? 'restored' : 'connected',
      business_name: channel.businessName,
      welcome_message: channel.welcomeMessage,
      history: session.messages,
      ai_enabled: Boolean(channel.aiEnabled || aiConfig?.enabled),
      assistant_name: aiConfig?.assistantName || channel.assistantName,
      chat_mode: session.chatMode || 'human',
      relay_state: session.relayState || 'idle',
      away_message: channel.awayMessage,
    };

    return reply.send(response);
  });

  /**
   * Real-time Server-Sent Events (SSE) Stream
   * Protected with session_token (H2)
   */
  fastify.get<{ Querystring: { session_id: string; token?: string } }>('/stream', async (req, reply) => {
    const { session_id: sessionId, token } = req.query;

    if (!sessionId) {
      return reply.status(400).send({ error: 'Missing session_id parameter.' });
    }

    // H2: Verify session token for SSE stream
    const verified = verifySessionToken(token);
    if (!verified || verified.sid !== sessionId) {
      return reply.status(401).send({ error: 'Unauthorized: Invalid or expired stream token.' });
    }

    const session = sessionStore.get(sessionId);
    if (!session) {
      return reply.status(404).send({ error: 'Session not found or expired.' });
    }

    // Validate origin for this channel
    const origin = req.headers.origin as string | undefined;
    if (origin && !channelRegistry.isDomainAllowedForChannel(session.channelId, origin)) {
      return reply.status(403).send({ error: `Origin '${origin}' is not authorized for channel '${session.channelId}'.` });
    }

    realtimeHub.register(req, reply);
    return reply;
  });

  /**
   * Send a message from web visitor -> Queued into debouncer -> Forwarded to CS WhatsApp of the channel
   * Protected with session_token (H2)
   */
  fastify.post<{ Body: SendMessageRequest }>('/message', {
    config: {
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
      },
    },
  }, async (req, reply) => {
    const { session_id: sessionId, text, local_id, session_token: bodyToken } = req.body;

    if (!sessionId || !text || !text.trim()) {
      return reply.status(400).send({ error: 'Missing session_id or message text' });
    }

    // H2: Verify session token from header (X-Session-Token) or body (session_token)
    const headerToken = req.headers['x-session-token'] as string | undefined;
    const token = headerToken || bodyToken;
    const verified = verifySessionToken(token);

    if (!verified || verified.sid !== sessionId) {
      return reply.status(401).send({ error: 'Unauthorized: Invalid or expired session token.' });
    }

    const session = sessionStore.get(sessionId);
    if (!session) {
      return reply.status(404).send({ error: 'Session not found or expired' });
    }

    // Validate domain origin security for this specific channel
    const origin = req.headers.origin as string | undefined;
    if (origin && !channelRegistry.isDomainAllowedForChannel(session.channelId, origin)) {
      return reply.status(403).send({
        error: `Origin '${origin}' is not authorized for channel '${session.channelId}'.`,
      });
    }

    const cleanText = text.trim();
    const localId =
      local_id || `msg_local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    // 1. Add to session history
    await sessionStore.addVisitorMessage(sessionId, localId, cleanText);

    const channel =
      channelRegistry.getChannel(session.channelId) || channelRegistry.getChannel('default')!;
    const tenant = channelRegistry.getTenant(channel.tenantId);
    const orchestrator = getAiOrchestrator();

    const useAi = await orchestrator.shouldHandleWithAi(session, channel, tenant);

    if (useAi) {
      // Process AI turn asynchronously so visitor receives fast HTTP 200 and live SSE typing indicator
      const aiConfig = await orchestrator.getChannelAiConfig(channel.channelId);
      const assistantName = aiConfig?.assistantName || channel.assistantName;

      setImmediate(async () => {
        try {
          realtimeHub.emitAiTyping(sessionId, true, assistantName);
          const outcome = await orchestrator.handleVisitorMessage({
            session,
            channel,
            tenant,
            text: cleanText,
          });
          realtimeHub.emitAiTyping(sessionId, false, assistantName);

          if (outcome.action === 'replied') {
            session.aiTurnCount = (session.aiTurnCount || 0) + 1;
            session.relayState = 'ai_handling';
            const visitorMsg = session.messages.find((m) => m.id === localId);
            if (visitorMsg && visitorMsg.status === 'queued') {
              visitorMsg.status = 'sent';
              getDatabase().messages.add(visitorMsg).catch(() => {});
            }
            const aiMsg = await sessionStore.addAiMessage(sessionId, outcome.reply);
            if (aiMsg) {
              realtimeHub.emitMessage(sessionId, aiMsg);
            }
            return;
          }

          // Handoff triggered (automatic AI detection, max turns, quota, or provider fallback)
          session.chatMode = 'human';
          session.aiEscalatedAt = Date.now();
          session.aiHandoffReason = outcome.reason;
          session.aiHandoffSummary = outcome.summary;

          if (!outcome.silent && outcome.transitionReply) {
            const transMsg = await sessionStore.addAiMessage(sessionId, outcome.transitionReply);
            if (transMsg) {
              realtimeHub.emitMessage(sessionId, transMsg);
            }
          }

          // Evaluate business hours ONLY upon human handoff (AI works 24/7)
          if (!agentRouter.isWithinBusinessHours(channel)) {
            await sessionStore.markSessionOfflineHeld(sessionId, [localId]);
            realtimeHub.emitSessionMode(sessionId, 'human', 'offline');
            realtimeHub.emitOfflineMode(
              sessionId,
              channel.awayMessage || DEFAULT_AWAY_MESSAGE,
              'outside_hours'
            );
            return;
          }

          session.relayState = 'idle';
          realtimeHub.emitSessionMode(sessionId, 'human', 'idle');

          messageDebouncer.enqueue(
            sessionId,
            session.channelId,
            localId,
            cleanText,
            session.visitorName,
            session.pageUrl,
            outcome.summary
          );
        } catch (err: unknown) {
          realtimeHub.emitAiTyping(sessionId, false, assistantName);
          console.warn(
            `[ClientRoute] AI background processing error for session ${sessionId}:`,
            err instanceof Error ? err.message : String(err)
          );
          session.chatMode = 'human';
          messageDebouncer.enqueue(
            sessionId,
            session.channelId,
            localId,
            cleanText,
            session.visitorName,
            session.pageUrl
          );
        }
      });

      const aiResponse: SendMessageResponse = {
        message_id: localId,
        status: 'ai_processing',
        timestamp: Date.now(),
      };
      return reply.send(aiResponse);
    }

    // 2. Human mode: if outside business hours, transition cleanly to Mode Offline without calling Meta
    if (channel && !agentRouter.isWithinBusinessHours(channel)) {
      await sessionStore.markSessionOfflineHeld(sessionId, [localId]);
      realtimeHub.emitOfflineMode(
        sessionId,
        channel.awayMessage || DEFAULT_AWAY_MESSAGE,
        'outside_hours'
      );
      const offlineResp: SendMessageResponse = {
        message_id: localId,
        status: 'offline_held',
        timestamp: Date.now(),
      };
      return reply.send(offlineResp);
    }

    // 3. Enqueue into debouncer with channelId
    messageDebouncer.enqueue(
      sessionId,
      session.channelId,
      localId,
      cleanText,
      session.visitorName,
      session.pageUrl
    );

    const response: SendMessageResponse = {
      message_id: localId,
      status: 'queued_debouncing',
      timestamp: Date.now(),
    };

    return reply.send(response);
  });

  /**
   * Capture offline visitor contact details (Mode Offline)
   * Protected with session_token (H2)
   */
  fastify.post<{ Body: OfflineContactRequest }>('/offline-contact', {
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
      },
    },
  }, async (req, reply) => {
    const {
      session_id: sessionId,
      session_token: bodyToken,
      visitor_name: visitorName,
      visitor_contact: visitorContact,
    } = req.body;

    if (!sessionId || !visitorName?.trim() || !visitorContact?.trim()) {
      return reply.status(400).send({ error: 'INVALID_OFFLINE_CONTACT' });
    }

    const headerToken = req.headers['x-session-token'] as string | undefined;
    const verified = verifySessionToken(headerToken || bodyToken);
    if (!verified || verified.sid !== sessionId) {
      return reply.status(401).send({ error: 'UNAUTHORIZED_SESSION' });
    }

    const session = sessionStore.get(sessionId);
    if (!session) {
      return reply.status(404).send({ error: 'SESSION_NOT_FOUND' });
    }

    const origin = req.headers.origin as string | undefined;
    if (origin && !channelRegistry.isDomainAllowedForChannel(session.channelId, origin)) {
      return reply.status(403).send({ error: 'ORIGIN_NOT_AUTHORIZED' });
    }

    await sessionStore.setOfflineContact(sessionId, visitorName.trim(), visitorContact.trim());
    return reply.send({ status: 'saved' });
  });
};
