// SPDX-License-Identifier: AGPL-3.0-only
import pg from 'pg';
import { Channel, ChatMessage, Tenant, VisitorSession } from '@bintangstudiodigital/livechat-sdk';
import { config } from '../config/index.js';
import { DatabaseMigrator } from './migrator.js';
import { agentRouter } from '../routing/router.js';
import { wabaManager } from '../meta/connection.js';
import { initUsageGate } from '../usage/index.js';
import { initAiOrchestrator } from '../ai/index.js';
import { MaintenanceScheduler } from '../jobs/scheduler.js';
import {
  IChannelRepository,
  IDatabase,
  IMessageRepository,
  ISessionRepository,
  ITenantRepository,
} from './types.js';

const { Pool } = pg;

export class PostgresDatabase implements IDatabase {
  private pool: pg.Pool;

  tenants: ITenantRepository;
  channels: IChannelRepository;
  sessions: ISessionRepository;
  messages: IMessageRepository;

  constructor() {
    this.pool = new Pool({
      connectionString: config.db.url,
      max: config.db.maxConnections, // Respect connection budgeting
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    this.tenants = new PostgresTenantRepository(this.pool);
    this.channels = new PostgresChannelRepository(this.pool);
    this.sessions = new PostgresSessionRepository(this.pool);
    this.messages = new PostgresMessageRepository(this.pool);
  }

  getPool(): pg.Pool {
    return this.pool;
  }

  async init(): Promise<void> {
    try {
      console.log(`[Database] Connecting to PostgreSQL at: ${config.db.url.replace(/:[^:@]+@/, ':***@')}`);
      const migrator = new DatabaseMigrator(this.pool);
      await migrator.runMigrations();

      // Initialize pool references in modular services
      agentRouter.setPool(this.pool);
      wabaManager.setPool(this.pool);
      initUsageGate(this.pool);
      initAiOrchestrator(this.pool);

      // Start background maintenance scheduler
      const scheduler = new MaintenanceScheduler(this.pool);
      scheduler.start();

      console.log('[Database] PostgreSQL schema migration and initialization completed successfully.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Database] Failed to initialize PostgreSQL database:', msg);
      throw err;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PostgresTenantRepository implements ITenantRepository {
  constructor(private pool: pg.Pool) {}

  async get(tenantId: string): Promise<Tenant | undefined> {
    const res = await this.pool.query('SELECT * FROM tenants WHERE tenant_id = $1', [tenantId]);
    if (res.rows.length === 0) return undefined;
    return this.mapRow(res.rows[0]);
  }

  async save(tenant: Tenant): Promise<Tenant> {
    const q = `
      INSERT INTO tenants (tenant_id, name, status, created_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (tenant_id) DO UPDATE SET
        name = EXCLUDED.name,
        status = EXCLUDED.status
    `;
    await this.pool.query(q, [tenant.tenantId, tenant.name, tenant.status, tenant.createdAt]);
    return tenant;
  }

  async list(): Promise<Tenant[]> {
    const res = await this.pool.query('SELECT * FROM tenants ORDER BY created_at DESC');
    return res.rows.map((r) => this.mapRow(r));
  }

  private mapRow(r: Record<string, unknown>): Tenant {
    return {
      tenantId: String(r.tenant_id),
      name: String(r.name),
      status: (r.status as Tenant['status']) || 'active',
      planTier: r.plan_tier ? (String(r.plan_tier) as Tenant['planTier']) : undefined,
      subscriptionStatus: r.subscription_status
        ? (String(r.subscription_status) as Tenant['subscriptionStatus'])
        : undefined,
      planOverrides: (r.plan_overrides as Record<string, unknown>) || undefined,
      createdAt: Number(r.created_at),
    };
  }
}

class PostgresChannelRepository implements IChannelRepository {
  constructor(private pool: pg.Pool) {}

  async get(channelId: string): Promise<Channel | undefined> {
    const res = await this.pool.query(
      `
      SELECT c.*, ai.enabled AS ai_enabled, ai.assistant_name
      FROM channels c
      LEFT JOIN channel_ai_configs ai ON ai.channel_id = c.channel_id
      WHERE c.channel_id = $1
    `,
      [channelId]
    );
    if (res.rows.length === 0) return undefined;
    return this.mapRow(res.rows[0]);
  }

  async getByCsPhone(csPhone: string): Promise<Channel[]> {
    const normPhone = csPhone.replace(/\D/g, '');
    const res = await this.pool.query(
      `
      SELECT c.*, ai.enabled AS ai_enabled, ai.assistant_name
      FROM channels c
      LEFT JOIN channel_ai_configs ai ON ai.channel_id = c.channel_id
      WHERE c.cs_phone = $1 AND c.status = $2
    `,
      [normPhone, 'active']
    );
    return res.rows.map((r) => this.mapRow(r));
  }

  async save(channel: Channel): Promise<Channel> {
    const q = `
      INSERT INTO channels (
        channel_id, tenant_id, name, business_name, cs_phone, allowed_domains, welcome_message,
        waba_connection_id, routing_mode, reassign_after_sec, reminder_after_sec, max_pre_reply_outbound,
        keepalive_enabled, offline_capture_enabled, business_hours_enabled, timezone, schedule, away_message,
        primary_color, accent_color, logo_url, status, created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
      ON CONFLICT (channel_id) DO UPDATE SET
        name = EXCLUDED.name,
        business_name = EXCLUDED.business_name,
        cs_phone = COALESCE(NULLIF(EXCLUDED.cs_phone, ''), channels.cs_phone),
        allowed_domains = COALESCE(EXCLUDED.allowed_domains, channels.allowed_domains),
        welcome_message = COALESCE(EXCLUDED.welcome_message, channels.welcome_message),
        waba_connection_id = COALESCE(EXCLUDED.waba_connection_id, channels.waba_connection_id),
        status = EXCLUDED.status
    `;
    const normPhone = (channel.csPhone || '').replace(/\D/g, '');
    await this.pool.query(q, [
      channel.channelId,
      channel.tenantId,
      channel.name,
      channel.businessName,
      normPhone || null,
      channel.allowedDomains || ['*'],
      channel.welcomeMessage || null,
      channel.wabaConnectionId || null,
      channel.routingMode || 'round_robin',
      channel.reassignAfterSec ?? 180,
      channel.reminderAfterSec ?? 300,
      channel.maxPreReplyOutbound ?? 2,
      channel.keepaliveEnabled ?? false,
      channel.offlineCaptureEnabled ?? true,
      channel.businessHoursEnabled ?? false,
      channel.timezone || 'Asia/Jakarta',
      channel.schedule ? JSON.stringify(channel.schedule) : null,
      channel.awayMessage || null,
      channel.primaryColor || '#00E5FF',
      channel.accentColor || '#2563EB',
      channel.logoUrl || null,
      channel.status,
      channel.createdAt,
    ]);
    return channel;
  }

  async list(): Promise<Channel[]> {
    const res = await this.pool.query(
      `
      SELECT c.*, ai.enabled AS ai_enabled, ai.assistant_name
      FROM channels c
      LEFT JOIN channel_ai_configs ai ON ai.channel_id = c.channel_id
      ORDER BY c.created_at DESC
    `
    );
    return res.rows.map((r) => this.mapRow(r));
  }

  private mapRow(r: Record<string, unknown>): Channel {
    return {
      channelId: String(r.channel_id),
      tenantId: String(r.tenant_id),
      name: String(r.name),
      businessName: String(r.business_name),
      csPhone: String(r.cs_phone || ''),
      wabaConnectionId: r.waba_connection_id ? String(r.waba_connection_id) : undefined,
      routingMode: r.routing_mode ? String(r.routing_mode) : 'round_robin',
      reassignAfterSec: r.reassign_after_sec !== undefined ? Number(r.reassign_after_sec) : 180,
      reminderAfterSec: r.reminder_after_sec !== undefined ? Number(r.reminder_after_sec) : 300,
      maxPreReplyOutbound:
        r.max_pre_reply_outbound !== undefined ? Number(r.max_pre_reply_outbound) : 2,
      keepaliveEnabled: Boolean(r.keepalive_enabled),
      offlineCaptureEnabled:
        r.offline_capture_enabled === undefined ? true : Boolean(r.offline_capture_enabled),
      businessHoursEnabled: Boolean(r.business_hours_enabled),
      timezone: r.timezone ? String(r.timezone) : 'Asia/Jakarta',
      schedule: (r.schedule as Channel['schedule']) || undefined,
      awayMessage: r.away_message ? String(r.away_message) : undefined,
      primaryColor: r.primary_color ? String(r.primary_color) : undefined,
      accentColor: r.accent_color ? String(r.accent_color) : undefined,
      logoUrl: r.logo_url ? String(r.logo_url) : undefined,
      allowedDomains: (r.allowed_domains as string[]) || ['*'],
      welcomeMessage: r.welcome_message ? String(r.welcome_message) : undefined,
      aiEnabled: Boolean(r.ai_enabled),
      assistantName: r.assistant_name ? String(r.assistant_name) : undefined,
      status: (r.status as 'active' | 'suspended') || 'active',
      createdAt: Number(r.created_at),
    };
  }
}

class PostgresSessionRepository implements ISessionRepository {
  constructor(private pool: pg.Pool) {}

  async get(sessionId: string): Promise<VisitorSession | undefined> {
    const res = await this.pool.query('SELECT * FROM chat_sessions WHERE session_id = $1', [sessionId]);
    if (res.rows.length === 0) return undefined;
    const r = res.rows[0];

    // Fetch messages for this session
    const msgRes = await this.pool.query(
      'SELECT * FROM chat_messages WHERE session_id = $1 ORDER BY timestamp ASC',
      [sessionId]
    );

    const messages: ChatMessage[] = msgRes.rows.map((m) => ({
      id: m.id,
      sessionId: m.session_id,
      sender: m.sender,
      text: m.text,
      wamid: m.wamid || undefined,
      status: m.status,
      timestamp: Number(m.timestamp),
    }));

    return {
      sessionId: r.session_id,
      channelId: r.channel_id,
      tenantId: r.tenant_id,
      csPhone: r.cs_phone || undefined,
      clientId: r.client_id,
      visitorName: r.visitor_name,
      pageUrl: r.page_url,
      referrer: r.referrer || undefined,
      userAgent: r.user_agent || undefined,
      createdAt: Number(r.created_at),
      lastActiveAt: Number(r.last_active_at),
      messages,
      wamidToLocalIds: {},
      assignedAgentId: r.assigned_agent_id || undefined,
      sessionCode: r.short_code || undefined,
      relayState: r.relay_state || 'idle',
      preReplyOutboundCount: Number(r.pre_reply_outbound || 0),
      notifiedAt: r.notified_at ? Number(r.notified_at) : undefined,
      visitorContact: r.visitor_contact || undefined,
      chatMode: r.chat_mode === 'ai' ? 'ai' : 'human',
      aiTurnCount: Number(r.ai_turn_count || 0),
      aiEscalatedAt: r.ai_escalated_at ? Number(r.ai_escalated_at) : undefined,
      aiHandoffReason: r.ai_handoff_reason || undefined,
      aiHandoffSummary: r.ai_handoff_summary || undefined,
    } as VisitorSession;
  }

  async save(session: VisitorSession): Promise<VisitorSession> {
    const q = `
      INSERT INTO chat_sessions (
        session_id, channel_id, tenant_id, cs_phone, client_id, visitor_name, page_url, referrer, user_agent,
        created_at, last_active_at, assigned_agent_id, short_code, relay_state, pre_reply_outbound,
        notified_at, visitor_contact, chat_mode, ai_turn_count, ai_escalated_at, ai_handoff_reason, ai_handoff_summary
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
      ON CONFLICT (session_id) DO UPDATE SET
        cs_phone = COALESCE(EXCLUDED.cs_phone, chat_sessions.cs_phone),
        page_url = EXCLUDED.page_url,
        referrer = EXCLUDED.referrer,
        visitor_name = EXCLUDED.visitor_name,
        last_active_at = EXCLUDED.last_active_at,
        assigned_agent_id = COALESCE(EXCLUDED.assigned_agent_id, chat_sessions.assigned_agent_id),
        short_code = COALESCE(EXCLUDED.short_code, chat_sessions.short_code),
        relay_state = EXCLUDED.relay_state,
        pre_reply_outbound = EXCLUDED.pre_reply_outbound,
        notified_at = COALESCE(EXCLUDED.notified_at, chat_sessions.notified_at),
        visitor_contact = COALESCE(EXCLUDED.visitor_contact, chat_sessions.visitor_contact),
        chat_mode = EXCLUDED.chat_mode,
        ai_turn_count = EXCLUDED.ai_turn_count,
        ai_escalated_at = COALESCE(EXCLUDED.ai_escalated_at, chat_sessions.ai_escalated_at),
        ai_handoff_reason = COALESCE(EXCLUDED.ai_handoff_reason, chat_sessions.ai_handoff_reason),
        ai_handoff_summary = COALESCE(EXCLUDED.ai_handoff_summary, chat_sessions.ai_handoff_summary)
    `;
    await this.pool.query(q, [
      session.sessionId,
      session.channelId,
      session.tenantId,
      session.csPhone || null,
      session.clientId,
      session.visitorName,
      session.pageUrl,
      session.referrer || null,
      session.userAgent || null,
      session.createdAt,
      session.lastActiveAt,
      session.assignedAgentId || null,
      session.sessionCode || null,
      session.relayState || 'idle',
      session.preReplyOutboundCount ?? 0,
      session.notifiedAt || null,
      session.visitorContact || null,
      session.chatMode || 'human',
      session.aiTurnCount ?? 0,
      session.aiEscalatedAt || null,
      session.aiHandoffReason || null,
      session.aiHandoffSummary || null,
    ]);
    return session;
  }

  async delete(sessionId: string): Promise<void> {
    await this.pool.query('DELETE FROM chat_sessions WHERE session_id = $1', [sessionId]);
  }

  async getActiveByChannels(channelIds: string[], thresholdMs: number): Promise<VisitorSession[]> {
    if (channelIds.length === 0) return [];
    const minTime = Date.now() - thresholdMs;

    const res = await this.pool.query(
      'SELECT * FROM chat_sessions WHERE channel_id = ANY($1) AND last_active_at >= $2',
      [channelIds, minTime]
    );

    return res.rows.map((r) => ({
      sessionId: r.session_id,
      channelId: r.channel_id,
      tenantId: r.tenant_id,
      csPhone: r.cs_phone,
      clientId: r.client_id,
      visitorName: r.visitor_name,
      pageUrl: r.page_url,
      referrer: r.referrer || undefined,
      userAgent: r.user_agent || undefined,
      createdAt: Number(r.created_at),
      lastActiveAt: Number(r.last_active_at),
      messages: [],
      wamidToLocalIds: {},
    }));
  }

  async cleanupExpired(ttlMs: number): Promise<number> {
    const minTime = Date.now() - ttlMs;
    const res = await this.pool.query('DELETE FROM chat_sessions WHERE last_active_at < $1', [minTime]);
    return res.rowCount || 0;
  }
}

class PostgresMessageRepository implements IMessageRepository {
  constructor(private pool: pg.Pool) {}

  async add(message: ChatMessage): Promise<ChatMessage> {
    const q = `
      INSERT INTO chat_messages (id, session_id, sender, text, wamid, status, timestamp)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        wamid = EXCLUDED.wamid
    `;
    await this.pool.query(q, [
      message.id,
      message.sessionId,
      message.sender,
      message.text,
      message.wamid || null,
      message.status,
      message.timestamp,
    ]);
    return message;
  }

  async getBySession(sessionId: string): Promise<ChatMessage[]> {
    const res = await this.pool.query(
      'SELECT * FROM chat_messages WHERE session_id = $1 ORDER BY timestamp ASC',
      [sessionId]
    );
    return res.rows.map((m) => ({
      id: m.id,
      sessionId: m.session_id,
      sender: m.sender,
      text: m.text,
      wamid: m.wamid || undefined,
      status: m.status,
      timestamp: Number(m.timestamp),
    }));
  }

  async linkWamidToLocals(wamid: string, sessionId: string, localIds: string[]): Promise<void> {
    const now = Date.now();
    // 1. Record mapping
    await this.pool.query(
      `INSERT INTO wamid_mappings (wamid, session_id, local_ids, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (wamid) DO UPDATE SET local_ids = $3`,
      [wamid, sessionId, localIds, now]
    );

    // 2. Update status of local messages in chat_messages
    if (localIds.length > 0) {
      await this.pool.query(
        `UPDATE chat_messages
         SET status = 'sent', wamid = $1
         WHERE id = ANY($2)`,
        [wamid, localIds]
      );
    }
  }

  async markWamidAsRead(wamid: string): Promise<{ sessionId: string; markedLocalIds: string[] } | undefined> {
    // 1. Get mapped local IDs and session
    const mapRes = await this.pool.query('SELECT session_id, local_ids FROM wamid_mappings WHERE wamid = $1', [wamid]);
    if (mapRes.rows.length === 0) return undefined;

    const sessionId = mapRes.rows[0].session_id;
    const localIds: string[] = mapRes.rows[0].local_ids || [];

    // 2. Mark messages read
    await this.pool.query(
      `UPDATE chat_messages
       SET status = 'read'
       WHERE wamid = $1 OR id = ANY($2)`,
      [wamid, localIds]
    );

    return { sessionId, markedLocalIds: localIds };
  }

  async getSessionIdByWamid(wamid: string): Promise<string | undefined> {
    const res = await this.pool.query('SELECT session_id FROM wamid_mappings WHERE wamid = $1', [wamid]);
    if (res.rows.length === 0) return undefined;
    return res.rows[0].session_id;
  }
}
