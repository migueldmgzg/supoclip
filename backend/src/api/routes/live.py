"""API routes for YouTube Live & Retransmission sessions (Modes A & B)."""

from __future__ import annotations

import asyncio
import logging
from typing import Literal, Optional

from arq import create_pool
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import Config
from ...database import get_db
from ...repositories.live_session_repository import (
    create_live_session,
    get_live_session,
    list_live_sessions,
    list_session_tasks_with_clips,
    update_live_session_status,
)
from ...services.live_stream_service import probe_youtube_live_status
from ...workers.redis_settings import arq_redis_settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/live", tags=["live"])


class ProbeLiveRequest(BaseModel):
    url: str = Field(..., min_length=1, description="YouTube Live or Replay URL")


class CreateLiveSessionRequest(BaseModel):
    url: str = Field(..., min_length=1)
    mode: Literal["live_now", "live_from_start", "vod_replay"] = "live_now"
    segment_seconds: int = Field(default=240, ge=60, le=900)
    overlap_seconds: int = Field(default=15, ge=0, le=60)
    start_seconds: Optional[int] = Field(default=None, ge=0)
    end_seconds: Optional[int] = Field(default=None, ge=1)
    user_id: str = Field(default="default")
    team_id: Optional[str] = None


@router.post("/probe")
async def probe_live_url(payload: ProbeLiveRequest) -> dict:
    """Detect whether a YouTube URL is currently live, DVR-capable, or a past VOD."""
    try:
        info = await asyncio.to_thread(probe_youtube_live_status, payload.url)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to probe URL: {exc}") from exc

    return {
        "url": info.url,
        "video_id": info.video_id,
        "title": info.title,
        "is_live": info.is_live,
        "was_live": info.was_live,
        "live_status": info.live_status,
        "duration_seconds": info.duration_seconds,
        "recommended_mode": info.recommended_mode,
    }


@router.post("/sessions")
async def start_live_session(
    payload: CreateLiveSessionRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a persistent live_session and enqueue it on the ARQ worker."""
    try:
        info = await asyncio.to_thread(probe_youtube_live_status, payload.url)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid YouTube URL: {exc}") from exc

    session_row = await create_live_session(
        db,
        user_id=payload.user_id,
        team_id=payload.team_id,
        youtube_url=payload.url,
        video_id=info.video_id,
        title=info.title,
        mode=payload.mode,
        is_live_source=info.is_live,
        was_live_source=info.was_live,
        duration_seconds=info.duration_seconds,
        segment_seconds=payload.segment_seconds,
        overlap_seconds=payload.overlap_seconds,
    )

    redis = await create_pool(arq_redis_settings(Config()))
    try:
        await redis.enqueue_job(
            "run_live_session_job",
            session_id=session_row["id"],
            start_seconds=payload.start_seconds,
            end_seconds=payload.end_seconds,
        )
    finally:
        await redis.close()

    return {"session": session_row}


@router.get("/sessions")
async def get_user_live_sessions(
    user_id: str = "default",
    db: AsyncSession = Depends(get_db),
) -> dict:
    """List live/retransmission sessions for a user."""
    sessions = await list_live_sessions(db, user_id=user_id)
    return {"sessions": sessions}


@router.get("/sessions/{session_id}")
async def get_live_session_detail(
    session_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Get a live session and all its grouped tasks/clips."""
    session_row = await get_live_session(db, session_id)
    if not session_row:
        raise HTTPException(status_code=404, detail="Live session not found")
    tasks = await list_session_tasks_with_clips(db, session_id)
    return {"session": session_row, "tasks": tasks}


@router.post("/sessions/{session_id}/stop")
async def stop_live_session(
    session_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Request graceful stop of an active live capture session."""
    session_row = await get_live_session(db, session_id)
    if not session_row:
        raise HTTPException(status_code=404, detail="Live session not found")
    await update_live_session_status(db, session_id, stop_requested=True)
    return {"session_id": session_id, "status": "stopping"}
