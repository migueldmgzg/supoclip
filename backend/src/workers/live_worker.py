"""ARQ worker jobs for YouTube Live & Retransmission sessions."""

from __future__ import annotations

import asyncio
import json
import logging
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict

from sqlalchemy import text

from ..database import AsyncSessionLocal
from ..repositories.live_session_repository import (
    get_live_session,
    update_live_session_status,
)
from ..services.live_stream_service import (
    LiveCaptureConfig,
    LiveCaptureSession,
    capture_live_segments,
    download_vod_batch,
    plan_vod_batches,
)

logger = logging.getLogger(__name__)


async def _enqueue_segment_task(
    redis: Any,
    *,
    user_id: str,
    team_id: str | None,
    live_session_id: str,
    segment_index: int,
    segment_path: Path,
    title: str,
) -> str:
    """Create a Task row linked to live_session_id and enqueue process_video_task."""
    task_id = str(uuid.uuid4())
    metadata = {
        "source_type": "live_segment",
        "live_session_id": live_session_id,
        "segment_index": segment_index,
        "title": f"{title} (Part {segment_index + 1})",
        "local_video_path": str(segment_path),
    }
    async with AsyncSessionLocal() as db:
        await db.execute(
            text(
                """
                INSERT INTO tasks (id, user_id, team_id, live_session_id, status, progress, progress_message, source_metadata)
                VALUES (:id, :user_id, :team_id, :live_session_id, 'pending', 0, 'Queued live segment', :meta::jsonb)
                """
            ),
            {
                "id": task_id,
                "user_id": user_id,
                "team_id": team_id,
                "live_session_id": live_session_id,
                "meta": json.dumps(metadata),
            },
        )
        await db.commit()
        await update_live_session_status(
            db,
            live_session_id,
            processed_segments_inc=1,
        )

    await redis.enqueue_job(
        "process_video_task",
        task_id=task_id,
        video_path=str(segment_path),
    )
    return task_id


async def run_live_session_job(ctx: Dict[str, Any], session_id: str) -> None:
    """Execute a live capture (Mode A / DVR) or long-VOD batching (Mode B)."""
    redis = ctx["redis"]
    async with AsyncSessionLocal() as db:
        session_row = await get_live_session(db, session_id)
        if not session_row:
            logger.error("Live session %s not found", session_id)
            return
        await update_live_session_status(db, session_id, status="capturing")

    mode = session_row["mode"]
    url = session_row["youtube_url"]
    title = session_row.get("title") or "YouTube Live"
    user_id = session_row["user_id"]
    team_id = session_row.get("team_id")
    output_dir = Path(tempfile.gettempdir()) / "supoclip_live" / session_id

    try:
        if mode in ("live_now", "live_from_start"):
            cfg = LiveCaptureConfig(
                url=url,
                output_dir=output_dir,
                segment_seconds=int(session_row.get("segment_seconds") or 240),
                overlap_seconds=int(session_row.get("overlap_seconds") or 15),
                from_start=(mode == "live_from_start"),
            )
            capture_session = LiveCaptureSession(config=cfg)

            async def _on_segment(seg_path: Path, idx: int) -> None:
                await _enqueue_segment_task(
                    redis,
                    user_id=user_id,
                    team_id=team_id,
                    live_session_id=session_id,
                    segment_index=idx,
                    segment_path=seg_path,
                    title=title,
                )

            async def _should_stop() -> bool:
                async with AsyncSessionLocal() as check_db:
                    row = await get_live_session(check_db, session_id)
                    return bool(row and row.get("stop_requested"))

            await capture_live_segments(capture_session, _on_segment, should_stop=_should_stop)
            final_status = "stopped" if capture_session.stopped else "completed"
        else:
            duration = int(session_row.get("duration_seconds") or 0)
            batches = plan_vod_batches(
                duration,
                batch_seconds=900,
                overlap_seconds=int(session_row.get("overlap_seconds") or 15),
            )
            async with AsyncSessionLocal() as db:
                await update_live_session_status(
                    db, session_id, status="processing", total_segments=len(batches)
                )

            for idx, (start_s, end_s) in enumerate(batches):
                async with AsyncSessionLocal() as check_db:
                    row = await get_live_session(check_db, session_id)
                    if row and row.get("stop_requested"):
                        break
                batch_path = output_dir / f"vod_batch_{idx:04d}.mp4"
                await asyncio.to_thread(download_vod_batch, url, start_s, end_s, batch_path)
                await _enqueue_segment_task(
                    redis,
                    user_id=user_id,
                    team_id=team_id,
                    live_session_id=session_id,
                    segment_index=idx,
                    segment_path=batch_path,
                    title=title,
                )
            final_status = "completed"

        async with AsyncSessionLocal() as db:
            await update_live_session_status(db, session_id, status=final_status, ended=True)
    except Exception as exc:
        logger.exception("Live session %s failed", session_id)
        async with AsyncSessionLocal() as db:
            await update_live_session_status(
                db,
                session_id,
                status="failed",
                error_message=str(exc),
                ended=True,
            )
