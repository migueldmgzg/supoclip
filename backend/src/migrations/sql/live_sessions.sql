-- Idempotent migration for YouTube Live & Retransmission sessions
CREATE TABLE IF NOT EXISTS live_sessions (
    id VARCHAR(36) PRIMARY KEY DEFAULT (uuid_generate_v4())::text,
    user_id TEXT NOT NULL,
    team_id VARCHAR(36),
    youtube_url TEXT NOT NULL,
    video_id VARCHAR(64),
    title VARCHAR(255),
    mode VARCHAR(32) NOT NULL DEFAULT 'live_now',
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    is_live_source BOOLEAN NOT NULL DEFAULT FALSE,
    was_live_source BOOLEAN NOT NULL DEFAULT FALSE,
    duration_seconds INTEGER,
    segment_seconds INTEGER NOT NULL DEFAULT 240,
    overlap_seconds INTEGER NOT NULL DEFAULT 15,
    total_segments INTEGER NOT NULL DEFAULT 0,
    processed_segments INTEGER NOT NULL DEFAULT 0,
    stop_requested BOOLEAN NOT NULL DEFAULT FALSE,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_live_sessions_user_id ON live_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_live_sessions_status ON live_sessions(status);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS live_session_id VARCHAR(36);
CREATE INDEX IF NOT EXISTS idx_tasks_live_session_id ON tasks(live_session_id);
