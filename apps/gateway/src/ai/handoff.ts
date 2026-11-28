// SPDX-License-Identifier: AGPL-3.0-only

export interface FormatHandoffParams {
  businessName: string;
  shortCode: string;
  summary?: string;
  lastVisitorText: string;
  isWindowOpen: boolean;
}

function sanitizeSingleLine(text: string): string {
  return (text || '')
    .replace(/\r?\n/g, ' | ')
    .replace(/\t/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Formats an AI-to-human handoff payload for WhatsApp CS:
 * - When 24h service window is OPEN: full readable summary + last visitor message.
 * - When 24h service window is CLOSED: compact single-line <= 300 chars safe for Utility Template {{5}}.
 */
export function formatHandoffMessage(params: FormatHandoffParams): string {
  const cleanSummary = (params.summary || '').trim();
  const cleanLast = (params.lastVisitorText || '').trim();

  if (params.isWindowOpen) {
    if (!cleanSummary) {
      return cleanLast;
    }
    return `[Ringkasan Asisten] ${cleanSummary}\n\nPesan terakhir pengunjung:\n${cleanLast}`;
  }

  const singleSummary = sanitizeSingleLine(cleanSummary);
  const singleLast = sanitizeSingleLine(cleanLast);

  if (!singleSummary) {
    return singleLast.slice(0, 300) || '-';
  }

  const combined = `[Ringkasan] ${singleSummary} | Pesan: ${singleLast}`;
  if (combined.length <= 300) {
    return combined;
  }

  const budgetForSummary = Math.min(150, singleSummary.length);
  const trimmedSummary = singleSummary.slice(0, budgetForSummary).trim();
  const prefix = `[Ringkasan] ${trimmedSummary} | Pesan: `;
  const remaining = Math.max(20, 300 - prefix.length);
  return `${prefix}${singleLast.slice(0, remaining)}`.slice(0, 300);
}

