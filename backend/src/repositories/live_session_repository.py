"""Repository for YouTube Live & Retransmission sessions."""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def create_live_session(
    db: AsyncSession,
    *,
    user_id: str,
    youtube_url: str,
    video_id: Optional[str],
    title: Optional[str],
    mode: str,
    is_live_source: bool,
    was_live_source: bool,
    duration_seconds: Optional[int],
    segment_seconds: int = 240,
    overlap_seconds: int = 15,
    team_id: Optional[str] = None,
) -> Dict[str, Any]:
    session_id = str(uuid.uuid4())
    query = text(
        """
        INSERT INTO live_sessions (
            id, user_id, team_id, youtube_url, video_id, title, mode,
            status, is_live_source, was_live_source, duration_seconds,
            segment_seconds, overlap_seconds
        )
        VALUES (
            :id, :user_id, :team_id, :youtube_url, :video_id, :title, :mode,
            'pending', :is_live_source, :was_live_source, :duration_seconds,
            :segment_seconds, :overlap_seconds
        )
        RETURNING *
        """
    )
    res = await db.execute(
        query,
        {
            "id": session_id,
            "user_id": user_id,
            "team_id": team_id,
            "youtube_url": youtube_url,
            "video_id": video_id,
            "title": title,
            "mode": mode,
            "is_live_source": is_live_source,
            "was_live_source": was_live_source,
            "duration_seconds": duration_seconds,
            "segment_seconds": segment_seconds,
            "overlap_seconds": overlap_seconds,
        },
    )
    await db.commit()
    return dict(res.mappings().one())


async def get_live_session(
    db: AsyncSession,
    session_id: str,
) -> Optional[Dict[str, Any]]:
    res = await db.execute(
        text("SELECT * FROM live_sessions WHERE id = :id"),
        {"id": session_id},
    )
    row = res.mappings().first()
    return dict(row) if row else None


async def list_live_sessions(
    db: AsyncSession,
    user_id: str,
    limit: int = 25,
) -> List[Dict[str, Any]]:
    res = await db.execute(
        text(
            """
            SELECT * FROM live_sessions
            WHERE user_id = :user_id
            ORDER BY created_at DESC
            LIMIT :limit
            """
        ),
        {"user_id": user_id, "limit": limit},
    )
    return [dict(r) for r in res.mappings().all()]


async def update_live_session_status(
    db: AsyncSession,
    session_id: str,
    *,
    status: Optional[str] = None,
    total_segments: Optional[int] = None,
    processed_segments_inc: int = 0,
    stop_requested: Optional[bool] = None,
    error_message: Optional[str] = None,
    ended: bool = False,
) -> None:
    sets: List[str] = ["updated_at = NOW()"]
    params: Dict[str, Any] = {"id": session_id}
    if status is not None:
        sets.append("status = :status")
        params["status"] = status
    if total_segments is not None:
        sets.append("total_segments = :total_segments")
        params["total_segments"] = total_segments
    if processed_segments_inc:
        sets.append("processed_segments = processed_segments + :inc")
        params["inc"] = processed_segments_inc
    if stop_requested is not None:
        sets.append("stop_requested = :stop_requested")
        params["stop_requested"] = stop_requested
    if error_message is not None:
        sets.append("error_message = :error_message")
        params["error_message"] = error_message
    if ended:
        sets.append("ended_at = NOW()")

    query = text(f"UPDATE live_sessions SET {', '.join(sets)} WHERE id = :id")
    await db.execute(query, params)
    await db.commit()


async def list_session_tasks_with_clips(
    db: AsyncSession,
    session_id: str,
) -> List[Dict[str, Any]]:
    res = await db.execute(
        text(
            """
            SELECT id, status, progress, progress_message, generated_clips_ids,
                   source_metadata, created_at, updated_at
            FROM tasks
            WHERE live_session_id = :session_id
            ORDER BY created_at ASC
            """
        ),
        {"session_id": session_id},
    )
    return [dict(r) for r in res.mappings().all()]
