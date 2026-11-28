-- =====================================================================
-- 003_ai_assistant.sql — Integrasi Asisten AI Pre-Handoff & Hybrid RAG
-- =====================================================================

-- 1. Konfigurasi AI per Channel
CREATE TABLE IF NOT EXISTS channel_ai_configs (
    channel_id VARCHAR(64) PRIMARY KEY REFERENCES channels(channel_id) ON DELETE CASCADE,
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT false,
    assistant_name VARCHAR(80) NOT NULL DEFAULT 'Asisten Toko',
    tone VARCHAR(16) NOT NULL DEFAULT 'friendly'
        CHECK (tone IN ('friendly', 'casual', 'formal')),
    business_profile TEXT,                          -- Profil usaha, keunggulan, jam kirim, kebijakan
    custom_guardrails TEXT,                         -- Batasan: hal yang tidak boleh dijanjikan AI
    handoff_message TEXT,                           -- Pesan transisi ramah saat dialihkan ke CS
    max_ai_turns SMALLINT NOT NULL DEFAULT 5
        CHECK (max_ai_turns BETWEEN 1 AND 20),
    confidence_threshold REAL NOT NULL DEFAULT 0.65,
    -- Mode kunci API (Pro/Enterprise dapat memilih 'byo')
    key_mode VARCHAR(16) NOT NULL DEFAULT 'platform'
        CHECK (key_mode IN ('platform', 'byo')),
    byo_provider VARCHAR(32)
        CHECK (byo_provider IS NULL OR byo_provider IN ('gemini', 'openai_compatible')),
    byo_model VARCHAR(128),
    byo_embedding_model VARCHAR(128),
    byo_base_url TEXT,
    byo_api_key_enc TEXT,                           -- AES-256-GCM via encryptToken()
    byo_api_key_hint VARCHAR(16),                   -- 4 karakter terakhir untuk tampilan UI
    byo_key_version SMALLINT NOT NULL DEFAULT 1,
    updated_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_configs_tenant ON channel_ai_configs (tenant_id);

-- 2. Sumber Pengetahuan per Channel (FAQ, Produk/Harga, PDF, TXT, URL)
CREATE TABLE IF NOT EXISTS channel_knowledge_sources (
    source_id VARCHAR(64) PRIMARY KEY,
    channel_id VARCHAR(64) NOT NULL REFERENCES channels(channel_id) ON DELETE CASCADE,
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    source_type VARCHAR(16) NOT NULL
        CHECK (source_type IN ('faq', 'product', 'pdf', 'txt', 'url')),
    title VARCHAR(255) NOT NULL,                    -- Pertanyaan FAQ / Nama Produk / Nama File / Judul Web
    content TEXT NOT NULL,                          -- Jawaban FAQ / Deskripsi Produk / Ringkasan teks
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,    -- Produk: {price, currency, sku, category, url}; File: {fileName, sizeBytes}; URL: {url}
    is_active BOOLEAN NOT NULL DEFAULT true,
    sync_status VARCHAR(16) NOT NULL DEFAULT 'ready'
        CHECK (sync_status IN ('processing', 'ready', 'failed')),
    error_code VARCHAR(64),                         -- Kode terstruktur untuk dipetakan ke pesan humanis UI
    chunk_count INT NOT NULL DEFAULT 0,
    last_synced_at BIGINT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_sources_channel ON channel_knowledge_sources (channel_id, source_type, is_active);
CREATE INDEX IF NOT EXISTS idx_kb_sources_tenant ON channel_knowledge_sources (tenant_id);

-- 3. Potongan Teks (Chunks) & Indeks Hybrid RAG (Full-Text + Vector)
CREATE TABLE IF NOT EXISTS channel_knowledge_chunks (
    chunk_id VARCHAR(64) PRIMARY KEY,
    source_id VARCHAR(64) NOT NULL REFERENCES channel_knowledge_sources(source_id) ON DELETE CASCADE,
    channel_id VARCHAR(64) NOT NULL REFERENCES channels(channel_id) ON DELETE CASCADE,
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    chunk_index INT NOT NULL DEFAULT 0,
    content TEXT NOT NULL,
    token_estimate INT NOT NULL DEFAULT 0,
    embedding REAL[],                               -- Vektor embedding (nullable jika provider tanpa embedding)
    search_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
    created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_channel ON channel_knowledge_chunks (channel_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_source ON channel_knowledge_chunks (source_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_tsv ON channel_knowledge_chunks USING GIN (search_tsv);

-- 4. Perluasan Tabel Sesi untuk State AI & Handoff
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS chat_mode VARCHAR(16) NOT NULL DEFAULT 'human';
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS ai_turn_count SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS ai_escalated_at BIGINT;
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS ai_handoff_reason VARCHAR(64);
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS ai_handoff_summary TEXT;

DO $$ BEGIN
  ALTER TABLE chat_sessions ADD CONSTRAINT chk_chat_sessions_mode
    CHECK (chat_mode IN ('ai', 'human'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5. Ledger Pemakaian AI Bulanan per Tenant (Kuota & Analitik Deflection)
CREATE TABLE IF NOT EXISTS tenant_ai_usage (
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    period_ym VARCHAR(7) NOT NULL,                  -- '2026-11'
    platform_replies INT NOT NULL DEFAULT 0,        -- Dihitung terhadap kuota paket bulanan
    byo_replies INT NOT NULL DEFAULT 0,             -- Tidak mengurangi kuota platform
    ai_resolved_sessions INT NOT NULL DEFAULT 0,    -- Sesi selesai tanpa eskalasi ke WA
    handoff_sessions INT NOT NULL DEFAULT 0,        -- Sesi yang dialihkan ke CS manusia
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (tenant_id, period_ym)
);

