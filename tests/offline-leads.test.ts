// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { channelRegistry } from '../apps/gateway/src/channel/registry.js';
import { sessionStore } from '../apps/gateway/src/session/store.js';

describe('Offline Mode & Held Leads Persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('marks visitor messages as status = held and relayState = offline on outside hours / offline handoff', async () => {
    await channelRegistry.registerChannel({
      channelId: 'chn_leads_test',
      tenantId: 'tnt_default',
      name: 'Support',
      businessName: 'Bintang Studio Support',
      csPhone: '6285121090886',
      allowedDomains: ['https://bintangstudio.tech'],
      status: 'active',
      createdAt: Date.now(),
    });

    const sessionId = 'ses_offline_leads_1';
    await sessionStore.getOrCreate(
      sessionId,
      'cli_leads_1',
      'chn_leads_test',
      'https://bintangstudio.tech/id'
    );

    const added = await sessionStore.addVisitorMessage(
      sessionId,
      'msg_off_1',
      'Halo kak, saya mau konsultasi paket Enterprise'
    );
    expect(added?.status).toBe('queued');

    await sessionStore.markSessionOfflineHeld(sessionId, ['msg_off_1']);

    const updatedSession = sessionStore.get(sessionId);
    expect(updatedSession?.relayState).toBe('offline');
    expect(updatedSession?.messages.find((m) => m.id === 'msg_off_1')?.status).toBe('held');
  });

  it('saves offline contact details and converts any remaining queued visitor messages to held', async () => {
    await channelRegistry.registerChannel({
      channelId: 'chn_leads_test',
      tenantId: 'tnt_default',
      name: 'Support',
      businessName: 'Bintang Studio Support',
      csPhone: '6285121090886',
      allowedDomains: ['https://bintangstudio.tech'],
      status: 'active',
      createdAt: Date.now(),
    });

    const sessionId = 'ses_offline_leads_2';
    await sessionStore.getOrCreate(
      sessionId,
      'cli_leads_2',
      'chn_leads_test',
      'https://bintangstudio.tech/id/pengpos'
    );
    await sessionStore.addVisitorMessage(sessionId, 'msg_off_2', 'Mau tanya harga PENGPOS');

    const saved = await sessionStore.setOfflineContact(sessionId, 'Andi Pratama', '081234567890');
    expect(saved?.visitorName).toBe('Andi Pratama');
    expect(saved?.visitorContact).toBe('081234567890');
    expect(saved?.relayState).toBe('offline');
    expect(saved?.messages.find((m) => m.id === 'msg_off_2')?.status).toBe('held');
  });
});

