// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Splits text into overlapping chunks suitable for hybrid RAG indexing.
 */
export function chunkText(rawText: string, maxChars = 800, overlapChars = 150): string[] {
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const safeOverlap = Math.min(Math.max(0, overlapChars), Math.floor(maxChars / 2));
  const chunks: string[] = [];
  let start = 0;

  while (start < normalized.length) {
    let end = Math.min(start + maxChars, normalized.length);

    if (end < normalized.length) {
      const slice = normalized.slice(start, end);
      const breakCandidates = [
        slice.lastIndexOf('\n\n'),
        slice.lastIndexOf('\n'),
        slice.lastIndexOf('. '),
        slice.lastIndexOf('? '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf(' '),
      ];
      const minBreak = Math.floor(maxChars * 0.45);
      const bestBreak = breakCandidates.find((idx) => idx >= minBreak);
      if (bestBreak !== undefined && bestBreak > 0) {
        end = start + bestBreak + 1;
      }
    }

    const piece = normalized.slice(start, end).trim();
    if (piece.length > 0) {
      chunks.push(piece);
    }

    if (end >= normalized.length) break;
    const nextStart = Math.max(start + 1, end - safeOverlap);
    start = nextStart;
  }

  return chunks;
}

/**
 * Computes cosine similarity between two equal-length vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

