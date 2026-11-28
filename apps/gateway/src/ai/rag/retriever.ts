// SPDX-License-Identifier: AGPL-3.0-only
import pg from 'pg';
import { KnowledgeChunk } from '../types.js';
import { cosineSimilarity } from './chunker.js';

export interface RetrieveParams {
  channelId: string;
  tenantId: string;
  queryText: string;
  queryEmbedding: number[] | null;
  topK: number;
}

const SEARCH_STOPWORDS = new Set([
  'kak', 'min', 'halo', 'hai', 'mau', 'tanya', 'dong', 'gak', 'ga', 'nggak',
  'tidak', 'bisa', 'apa', 'apakah', 'bagaimana', 'gimana', 'yang', 'untuk',
  'buat', 'dan', 'atau', 'di', 'ke', 'dari', 'ini', 'itu', 'saya', 'aku',
  'kami', 'kita', 'ya', 'nih', 'sih', 'aja', 'saja', 'ada', 'nya', 'tolong',
  'minta', 'info', 'the', 'is', 'are', 'to', 'of', 'for', 'in', 'on', 'a',
  'an', 'how', 'what', 'can', 'do', 'does', 'hi', 'hello', 'please',
]);

export function extractSearchTokens(queryText: string): string[] {
  const rawTokens = queryText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => /^[a-z0-9]{2,32}$/.test(t));

  if (rawTokens.length === 0) return [];

  const filtered = rawTokens.filter((t) => !SEARCH_STOPWORDS.has(t));
  const selected = filtered.length > 0 ? filtered : rawTokens;
  return Array.from(new Set(selected)).slice(0, 12);
}

/**
 * Hybrid RAG Retriever over PostgreSQL 17:
 * Combines Vector Cosine Similarity, OR-prefix PostgreSQL Full-Text Search (to_tsquery),
 * and source_title + content overlap for casual Indonesian/English queries.
 */
export class HybridRagRetriever {
  constructor(private pool: pg.Pool) {}

  async retrieve(params: RetrieveParams): Promise<KnowledgeChunk[]> {
    const { channelId, tenantId, queryText, queryEmbedding, topK } = params;
    const cleanQuery = queryText.trim();
    if (!cleanQuery) return [];

    const queryTokens = extractSearchTokens(cleanQuery);
    if (queryTokens.length === 0) return [];

    const tsQueryStr = queryTokens.map((tok) => `${tok}:*`).join(' | ');

    const res = await this.pool.query(
      `
      SELECT
        c.chunk_id,
        c.source_id,
        c.content,
        c.embedding,
        s.title AS source_title,
        s.source_type,
        ts_rank(c.search_tsv, to_tsquery('simple', $3)) AS fts_rank
      FROM channel_knowledge_chunks c
      JOIN channel_knowledge_sources s ON s.source_id = c.source_id
      WHERE c.channel_id = $1
        AND c.tenant_id = $2
        AND s.is_active = true
        AND s.sync_status = 'ready'
      ORDER BY fts_rank DESC, c.chunk_index ASC
      LIMIT 250
    `,
      [channelId, tenantId, tsQueryStr]
    );

    if (res.rows.length === 0) return [];

    let maxFts = 0;
    for (const row of res.rows) {
      const r = Number(row.fts_rank || 0);
      if (r > maxFts) maxFts = r;
    }

    const scored: KnowledgeChunk[] = res.rows.map((row) => {
      const content = String(row.content);
      const sourceTitle = String(row.source_title || '');
      const rawFts = Number(row.fts_rank || 0);
      const normFts = maxFts > 0 ? rawFts / maxFts : 0;

      const rowEmbedding = Array.isArray(row.embedding)
        ? (row.embedding as number[]).map(Number)
        : null;

      const lowerContent = content.toLowerCase();
      const lowerTitle = sourceTitle.toLowerCase();
      let contentHits = 0;
      let titleHits = 0;
      for (const tok of queryTokens) {
        if (lowerContent.includes(tok)) contentHits++;
        if (lowerTitle.includes(tok)) titleHits++;
      }
      const contentOverlap = contentHits / queryTokens.length;
      const titleOverlap = titleHits / queryTokens.length;

      let score = 0;
      if (queryEmbedding && rowEmbedding && rowEmbedding.length === queryEmbedding.length) {
        const cosine = Math.max(0, cosineSimilarity(queryEmbedding, rowEmbedding));
        score = 0.6 * cosine + 0.3 * normFts + 0.1 * titleOverlap;
      } else {
        score =
          maxFts > 0
            ? 0.5 * normFts + 0.35 * contentOverlap + 0.15 * titleOverlap
            : 0.7 * contentOverlap + 0.3 * titleOverlap;
      }

      return {
        chunkId: String(row.chunk_id),
        sourceId: String(row.source_id),
        sourceTitle,
        sourceType: row.source_type as KnowledgeChunk['sourceType'],
        content,
        score,
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.filter((c) => c.score > 0.01).slice(0, topK);
  }
}

