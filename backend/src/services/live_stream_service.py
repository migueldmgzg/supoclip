"""Live stream capture, DVR, and long-VOD batching service.

Supports:
- Mode A (Live Now): yt-dlp + FFmpeg continuous capture into rolling chunks
  with configurable overlap (default 15s) so sentences are not cut mid-phrase.
- Mode B (VOD Replay & Live-from-Start DVR): automatic detection of `is_live`
  and `was_live` via yt-dlp, `--live-from-start` for active streams, and
  ranged batch downloads for multi-hour replays.
"""

from __future__ import annotations

import asyncio
import logging
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Awaitable, Callable, List, Optional, Tuple

import yt_dlp

logger = logging.getLogger(__name__)

SegmentCallback = Callable[[Path, int], Awaitable[None]]


@dataclass
class LiveProbeResult:
    """Metadata detected from a YouTube Live / Replay URL."""

    url: str
    video_id: Optional[str]
    title: str
    is_live: bool
    was_live: bool
    live_status: str
    duration_seconds: Optional[int]
    recommended_mode: str  # "live_now" | "vod_replay"


@dataclass
class LiveCaptureConfig:
    """Configuration for recording a live stream into rolling segments."""

    url: str
    output_dir: Path
    segment_seconds: int = 240
    overlap_seconds: int = 15
    from_start: bool = False
    max_segments: Optional[int] = None
    poll_interval_seconds: float = 3.0


@dataclass
class LiveCaptureSession:
    """Tracks an active live stream capture process."""

    config: LiveCaptureConfig
    process: Optional[subprocess.Popen[bytes]] = None
    stopped: bool = False
    processed_segments: set[Path] = field(default_factory=set)

    def stop(self) -> None:
        """Request graceful stop of the capture process."""
        self.stopped = True
        if self.process and self.process.poll() is None:
            self.process.terminate()


def probe_youtube_live_status(url: str) -> LiveProbeResult:
    """Inspect a YouTube URL via yt-dlp to determine live/DVR/VOD state."""
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if not info:
            raise ValueError(f"Could not extract stream info for: {url}")

        is_live = bool(info.get("is_live"))
        was_live = bool(info.get("was_live"))
        live_status = str(info.get("live_status") or ("is_live" if is_live else "was_live" if was_live else "not_live"))
        duration = info.get("duration")
        recommended = "live_now" if is_live else "vod_replay"

        return LiveProbeResult(
            url=url,
            video_id=info.get("id"),
            title=info.get("title") or "YouTube Live",
            is_live=is_live,
            was_live=was_live,
            live_status=live_status,
            duration_seconds=int(duration) if duration is not None else None,
            recommended_mode=recommended,
        )


def resolve_live_stream_url(url: str) -> Tuple[str, str]:
    """Resolve direct media stream URL and title using yt-dlp."""
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "best[ext=mp4]/best",
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if not info:
            raise ValueError(f"Could not extract stream info for: {url}")
        stream_url = info.get("url")
        if not stream_url:
            raise ValueError(f"No playable stream URL found for: {url}")
        title = info.get("title") or "Live Stream"
        return stream_url, title


def _concat_with_overlap(
    tail_source: Path,
    current_segment: Path,
    output_path: Path,
    overlap_seconds: int,
) -> Path:
    """Prepend the last `overlap_seconds` of `tail_source` onto `current_segment`."""
    tail_clip = output_path.with_name(f"{output_path.stem}_tail.mp4")
    concat_list = output_path.with_name(f"{output_path.stem}_concat.txt")
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-sseof",
                f"-{overlap_seconds}",
                "-i",
                str(tail_source),
                "-c",
                "copy",
                str(tail_clip),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        concat_list.write_text(
            f"file '{tail_clip.as_posix()}'\nfile '{current_segment.as_posix()}'\n",
            encoding="utf-8",
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(output_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return output_path
    finally:
        tail_clip.unlink(missing_ok=True)
        concat_list.unlink(missing_ok=True)


async def capture_live_segments(
    session: LiveCaptureSession,
    on_segment_ready: SegmentCallback,
    should_stop: Optional[Callable[[], Awaitable[bool]]] = None,
) -> None:
    """Record a live stream into segments and invoke callback per finished chunk."""
    cfg = session.config
    cfg.output_dir.mkdir(parents=True, exist_ok=True)

    pattern = str(cfg.output_dir / "raw_segment_%04d.mp4")
    if cfg.from_start:
        # Use yt-dlp --live-from-start piped into ffmpeg segmenter for DVR capture
        yt_cmd = [
            "yt-dlp",
            "--live-from-start",
            "-f",
            "best[ext=mp4]/best",
            "-o",
            "-",
            cfg.url,
        ]
        yt_proc = subprocess.Popen(yt_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            "pipe:0",
            "-c",
            "copy",
            "-f",
            "segment",
            "-segment_time",
            str(cfg.segment_seconds),
            "-reset_timestamps",
            "1",
            "-movflags",
            "+faststart",
            pattern,
        ]
        session.process = subprocess.Popen(
            cmd,
            stdin=yt_proc.stdout,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    else:
        stream_url, title = await asyncio.to_thread(resolve_live_stream_url, cfg.url)
        logger.info("Starting live capture for '%s' (%s)", title, cfg.url)
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            stream_url,
            "-c",
            "copy",
            "-f",
            "segment",
            "-segment_time",
            str(cfg.segment_seconds),
            "-reset_timestamps",
            "1",
            "-movflags",
            "+faststart",
            pattern,
        ]
        session.process = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

    segment_index = 0
    prev_raw: Optional[Path] = None
    try:
        while not session.stopped:
            if should_stop and await should_stop():
                session.stop()

            files = sorted(cfg.output_dir.glob("raw_segment_*.mp4"))
            process_running = session.process.poll() is None
            ready_files = files[:-1] if process_running else files

            for seg_path in ready_files:
                if seg_path in session.processed_segments:
                    continue
                session.processed_segments.add(seg_path)

                deliver_path = seg_path
                if prev_raw is not None and cfg.overlap_seconds > 0:
                    overlapped = cfg.output_dir / f"segment_{segment_index:04d}.mp4"
                    try:
                        deliver_path = await asyncio.to_thread(
                            _concat_with_overlap,
                            prev_raw,
                            seg_path,
                            overlapped,
                            cfg.overlap_seconds,
                        )
                    except Exception:
                        logger.warning("Overlap concat failed for %s; using raw segment", seg_path)
                        deliver_path = seg_path

                prev_raw = seg_path
                await on_segment_ready(deliver_path, segment_index)
                segment_index += 1
                if cfg.max_segments and segment_index >= cfg.max_segments:
                    session.stop()
                    break

            if not process_running:
                break
            await asyncio.sleep(cfg.poll_interval_seconds)
    finally:
        session.stop()


def plan_vod_batches(
    duration_seconds: int,
    batch_seconds: int = 900,
    overlap_seconds: int = 15,
) -> List[Tuple[int, int]]:
    """Split a long VOD into overlapping (start, end) ranges in seconds."""
    if duration_seconds <= 0:
        return [(0, batch_seconds)]
    batches: List[Tuple[int, int]] = []
    start = 0
    while start < duration_seconds:
        end = min(start + batch_seconds, duration_seconds)
        batches.append((start, end))
        if end >= duration_seconds:
            break
        start = max(0, end - overlap_seconds)
    return batches


def download_vod_batch(
    url: str,
    start_seconds: int,
    end_seconds: int,
    output_path: Path,
) -> Path:
    """Download a specific time range of a YouTube VOD using yt-dlp --download-sections."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    section = f"*{start_seconds}-{end_seconds}"
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
        "download_sections": [section],
        "force_keyframes_at_cuts": True,
        "outtmpl": str(output_path),
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        ydl.download([url])
    return output_path
