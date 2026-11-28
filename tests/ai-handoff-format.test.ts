// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { formatHandoffMessage } from '../apps/gateway/src/ai/handoff.js';
import { MetaClient } from '../apps/gateway/src/meta/client.js';

describe('AI-to-Human WhatsApp Handoff Message Formatting (Meta Template Safety)', () => {
  const metaClient = new MetaClient();

  it('formats full readable summary when 24-hour service window is open', () => {
    const text = formatHandoffMessage({
      businessName: 'Toko Mawar',
      shortCode: 'A7F9BC',
      summary: 'Pengunjung menanyakan pesanan grosir 50 pcs kemeja linen.',
      lastVisitorText: 'Bisa kirim ke Surabaya besok?',
      isWindowOpen: true,
    });

    expect(text).toContain('[Ringkasan Asisten]');
    expect(text).toContain('50 pcs kemeja linen');
    expect(text).toContain('Bisa kirim ke Surabaya besok?');
  });

  it('formats compact single-line <= 300 chars safe for Meta Utility Template {{5}} when window is closed', () => {
    const longSummary =
      'Pengunjung menanyakan detail paket grosir 50 pcs kemeja linen warna navy dan putih, termasuk estimasi ongkos kirim ke Surabaya dan diskon khusus reseller.';
    const longVisitorMsg =
      'Halo min,\nsaya mau pesan 50 pcs\tkemeja linen buat dikirim ke Surabaya besok pagi ya. Mohon info total tagihannya berapa?'.repeat(
        2
      );

    const formatted = formatHandoffMessage({
      businessName: 'Toko Mawar',
      shortCode: 'A7F9BC',
      summary: longSummary,
      lastVisitorText: longVisitorMsg,
      isWindowOpen: false,
    });

    const sanitized = metaClient.sanitizeTemplateVariable(formatted, 300);

    expect(sanitized.length).toBeLessThanOrEqual(300);
    expect(sanitized).not.toContain('\n');
    expect(sanitized).not.toContain('\r');
    expect(sanitized).not.toContain('\t');
    expect(sanitized).not.toMatch(/\s{2,}/);
    expect(sanitized).toContain('[Ringkasan]');
  });
});

