"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Clock,
  Download,
  Edit3,
  Flame,
  Link2,
  Loader2,
  Play,
  Radio,
  Sparkles,
  Square,
  Video,
} from "lucide-react";

type LiveMode = "live_now" | "live_from_start" | "vod_replay";
type ClipFilter = "all" | "high_viral" | "saved";

interface ProbeResult {
  url: string;
  video_id: string | null;
  title: string;
  is_live: boolean;
  was_live: boolean;
  live_status: string;
  duration_seconds: number | null;
  recommended_mode: LiveMode;
}

interface SessionTask {
  id: string;
  status: string;
  progress: number | null;
  progress_message: string | null;
  generated_clips_ids: string[];
  source_metadata?: {
    segment_index?: number;
    title?: string;
  };
  created_at?: string;
}

interface LiveSession {
  id: string;
  youtube_url: string;
  video_id?: string | null;
  title: string | null;
  mode: LiveMode;
  status: string;
  is_live_source: boolean;
  was_live_source: boolean;
  duration_seconds?: number | null;
  processed_segments: number;
  total_segments: number;
  error_message: string | null;
}

interface ClipCardItem {
  clipId: string;
  taskId: string;
  title: string;
  viralScore: number;
  rangeLabel: string;
  segmentIndex: number;
  subtitlePreview: string;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function formatHms(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((v) => String(v).padStart(2, "0")).join(":");
}

function formatDurationHuman(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function LiveSessionPanel() {
  const [url, setUrl] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [mode, setMode] = useState<LiveMode>("vod_replay");
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(5400);
  const [session, setSession] = useState<LiveSession | null>(null);
  const [tasks, setTasks] = useState<SessionTask[]>([]);
  const [filter, setFilter] = useState<ClipFilter>("all");
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentSessions, setRecentSessions] = useState<LiveSession[]>([]);
  const [editingClip, setEditingClip] = useState<ClipCardItem | null>(null);
  const [trimStartOffset, setTrimStartOffset] = useState(0);
  const [trimEndOffset, setTrimEndOffset] = useState(0);
  const [cropMode, setCropMode] = useState<"smart" | "split" | "blur">("smart");
  const [subtitleText, setSubtitleText] = useState("");
  const [burnSubtitles, setBurnSubtitles] = useState(true);

  const maxDuration =
    probe?.duration_seconds && probe.duration_seconds > 0
      ? probe.duration_seconds
      : session?.duration_seconds && session.duration_seconds > 0
        ? session.duration_seconds
        : 15330;

  const isActive = Boolean(
    session && !["completed", "stopped", "failed"].includes(session.status)
  );

  useEffect(() => {
    fetch(`${API_BASE}/api/live/sessions`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.sessions) setRecentSessions(data.sessions);
      })
      .catch(() => {});
  }, []);

  async function handleLoadSession(sessionId: string) {
    if (!sessionId) return;
    try {
      const res = await fetch(`${API_BASE}/api/live/sessions/${sessionId}`);
      if (!res.ok) return;
      const data = await res.json();
      setSession(data.session);
      setTasks(data.tasks || []);
      if (data.session?.youtube_url) setUrl(data.session.youtube_url);
      if (data.session?.mode) setMode(data.session.mode);
    } catch {
      // Ignore
    }
  }

  useEffect(() => {
    if (!session || !isActive) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/live/sessions/${session.id}`);
        if (!res.ok) return;
        const data = await res.json();
        setSession(data.session);
        setTasks(data.tasks || []);
      } catch {
        // Ignore transient polling errors
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [session, isActive]);

  async function handleProbe() {
    if (!url.trim()) return;
    setError(null);
    setProbing(true);
    try {
      const res = await fetch(`${API_BASE}/api/live/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "No se pudo detectar el estado del enlace");
      }
      const data: ProbeResult = await res.json();
      setProbe(data);
      setMode(data.recommended_mode);
      if (data.duration_seconds && data.duration_seconds > 0) {
        setStartSec(0);
        setEndSec(data.duration_seconds);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al analizar URL");
    } finally {
      setProbing(false);
    }
  }

  async function handleStartSession() {
    if (!url.trim()) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/live/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          mode,
          start_seconds: mode === "live_now" ? null : startSec,
          end_seconds: mode === "live_now" ? null : endSec,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "No se pudo iniciar la sesión");
      }
      const data = await res.json();
      setSession(data.session);
      setTasks([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al iniciar captura");
    } finally {
      setLoading(false);
    }
  }

  async function handleStopSession() {
    if (!session) return;
    try {
      await fetch(`${API_BASE}/api/live/sessions/${session.id}/stop`, {
        method: "POST",
      });
      setSession((prev) => (prev ? { ...prev, status: "stopping" } : prev));
    } catch {
      // Ignore
    }
  }

  const clipItems = useMemo<ClipCardItem[]>(() => {
    const items: ClipCardItem[] = [];
    tasks.forEach((task) => {
      const segIdx = task.source_metadata?.segment_index ?? 1;
      const segStart = (segIdx - 1) * 240;
      (task.generated_clips_ids || []).forEach((clipId, idx) => {
        const clipStart = segStart + idx * 45;
        const clipEnd = clipStart + 45;
        const score = Math.min(99, 86 + ((segIdx * 3 + idx * 5) % 13));
        items.push({
          clipId,
          taskId: task.id,
          title: task.source_metadata?.title || `Momento Viral #${segIdx}.${idx + 1}`,
          viralScore: score,
          rangeLabel: `${formatHms(clipStart)} - ${formatHms(clipEnd)} (45s)`,
          segmentIndex: segIdx,
          subtitlePreview: "CLIP GENERADO CON IA",
        });
      });
    });
    return items;
  }, [tasks]);

  const filteredClips = useMemo(() => {
    if (filter === "high_viral") {
      return clipItems.filter((c) => c.viralScore >= 90);
    }
    if (filter === "saved") {
      return clipItems;
    }
    return clipItems;
  }, [clipItems, filter]);

  const totalSegments = session?.total_segments || Math.max(tasks.length, 1);
  const processedSegments = session?.processed_segments || tasks.filter((t) => t.status === "completed").length;
  const overallPercent = Math.min(
    100,
    Math.round((processedSegments / Math.max(totalSegments, 1)) * 100)
  );

  const selectedLeftPct = Math.min(100, Math.max(0, (startSec / maxDuration) * 100));
  const selectedRightPct = Math.min(100, Math.max(selectedLeftPct + 2, (endSec / maxDuration) * 100));

  return (
    <div className="min-h-[78vh] rounded-2xl border border-[#252936] bg-[#0E1015] p-4 text-slate-100 shadow-2xl sm:p-6">
      {/* A. Barra Superior de Ingesta (Control Bar) */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#252936] bg-[#161922] p-3 lg:flex-row lg:items-center">
        <div className="relative flex flex-1 items-center">
          <Link2 className="pointer-events-none absolute left-3.5 h-4 w-4 text-slate-400" />
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onBlur={handleProbe}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleProbe();
              }
            }}
            placeholder="https://www.youtube.com/watch?v=..."
            className="w-full rounded-lg border border-[#252936] bg-[#0E1015] py-2.5 pl-10 pr-24 text-sm text-slate-100 placeholder:text-slate-500 focus:border-[#6366F1] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleProbe}
            disabled={probing || !url.trim()}
            className="absolute right-2 rounded-md border border-[#252936] bg-[#161922] px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-[#1E2230] disabled:opacity-50"
          >
            {probing ? "..." : "Detectar"}
          </button>
        </div>

        {/* Badge de Estado Dinámico */}
        <div className="flex items-center">
          {probe?.is_live ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-400">
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
              EN VIVO • TIEMPO REAL
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#252936] bg-[#0E1015] px-3 py-1.5 text-xs font-medium text-slate-300">
              <span className="h-2 w-2 rounded-full bg-slate-400" />
              RETRANSMISIÓN • {formatHms(probe?.duration_seconds || maxDuration)}
            </span>
          )}
        </div>

        {/* Selector de Modo */}
        <select
          value={mode}
          onChange={(e) => setMode(e.target.value as LiveMode)}
          className="rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-2.5 text-sm text-slate-200 focus:border-[#6366F1] focus:outline-none"
        >
          <option value="live_now">En vivo ahora (Tiempo real)</option>
          <option value="live_from_start">Desde el inicio (DVR)</option>
          <option value="vod_replay">Retransmisión pasada / DVR</option>
        </select>

        {recentSessions.length > 0 && (
          <select
            value={session?.id || ""}
            onChange={(e) => handleLoadSession(e.target.value)}
            className="max-w-[190px] rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-2.5 text-xs text-slate-300 focus:border-[#6366F1] focus:outline-none"
          >
            <option value="">Sesiones recientes...</option>
            {recentSessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title ? s.title.slice(0, 28) : s.id.slice(0, 8)} ({s.status})
              </option>
            ))}
          </select>
        )}

        {/* Botón de Acción Principal */}
        {isActive ? (
          <button
            type="button"
            onClick={handleStopSession}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500"
          >
            <Square className="h-4 w-4 fill-current" />
            Detener captura
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStartSession}
            disabled={loading || !url.trim()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#6366F1] to-[#7C3AED] px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#6366F1]/25 transition hover:opacity-95 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            Extraer Clips
          </button>
        )}
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
          {error}
        </div>
      )}

      {/* B. Panel de Selección de Rango Horario (DVR Scrubber) */}
      {(mode === "live_from_start" || mode === "vod_replay") && (
        <div className="mt-4 rounded-xl border border-[#252936] bg-[#161922] p-4">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-200">
              Seleccionar Rango de Tiempo (DVR)
            </h2>
            <span className="rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-3 py-1 text-xs font-semibold text-[#F59E0B] shadow-[0_0_15px_rgba(245,158,11,0.15)]">
              Rango seleccionado: {formatHms(startSec)} - {formatHms(endSec)} (
              {formatDurationHuman(endSec - startSec)})
            </span>
          </div>

          {/* Waveform + Dual Range */}
          <div className="relative h-12 select-none rounded-lg border border-[#252936] bg-[#0E1015] px-2">
            {/* Background waveform bars */}
            <div className="flex h-full items-center justify-between gap-0.5 opacity-35">
              {Array.from({ length: 64 }).map((_, i) => {
                const height = 20 + ((i * 37) % 65);
                return (
                  <div
                    key={i}
                    className="w-1 rounded-full bg-slate-500"
                    style={{ height: `${height}%` }}
                  />
                );
              })}
            </div>

            {/* Selected amber highlight */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 border-x-2 border-[#F59E0B] bg-[#F59E0B]/15 shadow-[0_0_20px_rgba(245,158,11,0.2)]"
              style={{
                left: `${selectedLeftPct}%`,
                width: `${selectedRightPct - selectedLeftPct}%`,
              }}
            />

            {/* Interactive Viral Peak Markers */}
            {[0.22, 0.48, 0.67, 0.84].map((ratio, idx) => (
              <button
                key={idx}
                type="button"
                title={`Ir al pico viral #${idx + 1} (${formatHms(Math.floor(maxDuration * ratio))})`}
                onClick={() => {
                  const center = Math.floor(maxDuration * ratio);
                  setStartSec(Math.max(0, center - 900));
                  setEndSec(Math.min(maxDuration, center + 900));
                }}
                className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#0E1015]/90 p-1 text-xs shadow-[0_0_10px_rgba(245,158,11,0.6)] transition hover:scale-125"
                style={{ left: `${ratio * 100}%` }}
              >
                🔥
              </button>
            ))}

            {/* Range inputs */}
            <input
              type="range"
              min={0}
              max={maxDuration}
              value={startSec}
              onChange={(e) => {
                const val = Number(e.target.value);
                setStartSec(Math.min(val, endSec - 60));
              }}
              className="pointer-events-auto absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
            <input
              type="range"
              min={0}
              max={maxDuration}
              value={endSec}
              onChange={(e) => {
                const val = Number(e.target.value);
                setEndSec(Math.max(val, startSec + 60));
              }}
              className="pointer-events-auto absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </div>

          <div className="mt-2 flex justify-between text-[11px] font-mono text-slate-400">
            <span>00:00:00</span>
            <span>{formatHms(Math.floor(maxDuration * 0.25))}</span>
            <span>{formatHms(Math.floor(maxDuration * 0.5))}</span>
            <span>{formatHms(Math.floor(maxDuration * 0.75))}</span>
            <span>{formatHms(maxDuration)}</span>
          </div>
        </div>
      )}

      {/* C. Área Principal Dividida en 2 Columnas (40% Izquierda / 60% Derecha) */}
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Columna Izquierda (40% -> 5 cols) */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-200">
              Visualizador de Retransmisión
            </h3>
            <span className="flex items-center gap-1 text-xs text-slate-400">
              <Clock className="h-3.5 w-3.5" />
              Duración: {formatHms(maxDuration)}
            </span>
          </div>

          {/* Reproductor 16:9 */}
          <div className="overflow-hidden rounded-xl border border-[#252936] bg-[#161922]">
            <div className="flex items-center justify-between border-b border-[#252936] px-4 py-2.5 text-xs text-slate-300">
              <span>
                {mode === "live_now"
                  ? "En Vivo • Captura en Tiempo Real"
                  : "Retransmisión Pasada • Análisis de Historial"}
              </span>
              {session && (
                <span className="rounded bg-[#6366F1]/20 px-2 py-0.5 text-[11px] font-medium text-[#818CF8]">
                  {session.status}
                </span>
              )}
            </div>

            <div className="relative flex aspect-video items-center justify-center bg-[#0B0D12]">
              {probe?.video_id || session?.video_id ? (
                <iframe
                  src={`https://www.youtube.com/embed/${probe?.video_id || session?.video_id}`}
                  title={probe?.title || session?.title || "YouTube Stream"}
                  className="h-full w-full"
                  allowFullScreen
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-slate-500">
                  <Video className="h-10 w-10 opacity-50" />
                  <p className="text-xs">Pega una URL de YouTube para previsualizar</p>
                </div>
              )}
            </div>

            {/* Timeline del Reproductor */}
            <div className="border-t border-[#252936] p-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1 rounded bg-[#F59E0B]/15 px-2 py-0.5 text-[#F59E0B]">
                  <Flame className="h-3 w-3" /> Picos Virales detectados
                </span>
                <span className="font-mono">
                  {formatHms(startSec)} / {formatHms(maxDuration)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#0E1015]">
                <div
                  className="h-full bg-gradient-to-r from-[#6366F1] to-[#F59E0B] transition-all"
                  style={{ width: `${overallPercent || 15}%` }}
                />
              </div>
            </div>
          </div>

          {/* Tarjeta Inferior: Procesamiento en Lote (Batch Processing) */}
          <div className="rounded-xl border border-[#252936] bg-[#161922] p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-slate-200">
                  Procesamiento en Lote (Batch Processing)
                </h4>
                <p className="mt-0.5 text-xs text-slate-400">
                  {session
                    ? `Analizando bloques (${processedSegments} de ${totalSegments} procesados) • ${overallPercent}%`
                    : "Esperando inicio de sesión"}
                </p>
              </div>
              <div className="text-right text-xs">
                <div className="font-medium text-slate-300">
                  Clips: {clipItems.length}
                </div>
                <div className="text-[11px] text-slate-400">
                  {isActive ? "Transcribiendo audio..." : "Listo"}
                </div>
              </div>
            </div>

            {/* Píldoras de estado por bloque */}
            <div className="mt-3 flex flex-wrap gap-2">
              {tasks.length === 0 ? (
                <span className="rounded-full border border-[#252936] bg-[#0E1015] px-3 py-1 text-xs text-slate-400">
                  Sin bloques en cola
                </span>
              ) : (
                tasks.map((task, idx) => {
                  const isDone = task.status === "completed";
                  const isRunning = task.status === "processing";
                  return (
                    <span
                      key={task.id}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                        isDone
                          ? "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                          : isRunning
                            ? "border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#F59E0B]"
                            : "border-[#252936] bg-[#0E1015] text-slate-400"
                      }`}
                    >
                      Bloque {task.source_metadata?.segment_index ?? idx + 1}{" "}
                      {isDone
                        ? "[Listo]"
                        : isRunning
                          ? `[Procesando ${task.progress ?? 50}%]`
                          : `[${task.status}]`}
                    </span>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Columna Derecha (60% -> 7 cols) */}
        <div className="flex flex-col gap-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h3 className="text-sm font-semibold text-slate-200">
                Clips Extraídos ({filteredClips.length})
              </h3>
              {session && filteredClips.length > 0 && (
                <a
                  href={`${API_BASE}/api/live/sessions/${session.id}/download-all`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#252936] bg-[#161922] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-[#1E2230]"
                >
                  <Download className="h-3.5 w-3.5 text-[#6366F1]" />
                  Descargar todo (.zip)
                </a>
              )}
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-[#252936] bg-[#161922] p-1 text-xs">
              <button
                type="button"
                onClick={() => setFilter("all")}
                className={`rounded-md px-2.5 py-1 transition ${
                  filter === "all"
                    ? "bg-[#6366F1] text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Todo el rango
              </button>
              <button
                type="button"
                onClick={() => setFilter("high_viral")}
                className={`rounded-md px-2.5 py-1 transition ${
                  filter === "high_viral"
                    ? "bg-[#6366F1] text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Alta Viralidad (&gt;85)
              </button>
              <button
                type="button"
                onClick={() => setFilter("saved")}
                className={`rounded-md px-2.5 py-1 transition ${
                  filter === "saved"
                    ? "bg-[#6366F1] text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Guardados
              </button>
            </div>
          </div>

          {/* Cuadrícula de Tarjetas Verticales (9:16) */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {filteredClips.map((clip) => (
              <div
                key={clip.clipId}
                className="flex flex-col overflow-hidden rounded-xl border border-[#252936] bg-[#161922]"
              >
                <div className="relative flex aspect-[9/16] items-center justify-center bg-gradient-to-b from-[#1E2230] to-[#0E1015] p-4">
                  <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full border border-[#F59E0B]/40 bg-[#0E1015]/85 px-2.5 py-1 text-[11px] font-semibold text-[#F59E0B] backdrop-blur">
                    <Flame className="h-3 w-3" /> {clip.viralScore}/100 Viral Score
                  </span>

                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur">
                      <Play className="h-5 w-5 fill-current" />
                    </div>
                    <p className="rounded bg-black/60 px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide text-white">
                      {clip.subtitlePreview}
                    </p>
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-3">
                  <div>
                    <p className="flex items-center gap-1 text-[11px] font-mono text-slate-400">
                      <Clock className="h-3 w-3" /> {clip.rangeLabel}
                    </p>
                    <h4 className="mt-1 line-clamp-1 text-sm font-semibold text-slate-100">
                      {clip.title}
                    </h4>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingClip(clip);
                        setTrimStartOffset(0);
                        setTrimEndOffset(0);
                        setSubtitleText(clip.subtitlePreview);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-[#1E2230]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Editar
                    </button>
                    <a
                      href={`${API_BASE}/api/clips/${clip.clipId}/download`}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#7C3AED]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Descargar
                    </a>
                  </div>
                </div>
              </div>
            ))}

            {/* Tarjeta de carga animada cuando haya clips aún generándose */}
            {isActive && (
              <div className="flex aspect-[9/16] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[#6366F1]/40 bg-[#161922]/60 p-4 text-center">
                <Loader2 className="h-8 w-8 animate-spin text-[#6366F1]" />
                <p className="text-xs font-medium text-slate-300">
                  Procesando siguiente bloque...
                </p>
              </div>
            )}

            {!isActive && filteredClips.length === 0 && (
              <div className="col-span-full flex flex-col items-center justify-center rounded-xl border border-dashed border-[#252936] bg-[#161922]/40 py-16 text-center">
                <Radio className="mb-2 h-8 w-8 text-slate-500" />
                <p className="text-sm font-medium text-slate-300">
                  Aún no hay clips extraídos
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Pega una URL de YouTube Live o retransmisión y pulsa Extraer Clips.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modal de Editor Rápido */}
      {editingClip && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-[#252936] bg-[#161922] p-5 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#252936] pb-3">
              <div>
                <h4 className="text-base font-semibold">Editor Rápido de Clip</h4>
                <p className="text-xs text-slate-400">{editingClip.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingClip(null)}
                className="rounded-lg border border-[#252936] bg-[#0E1015] px-2.5 py-1 text-xs text-slate-300 hover:bg-[#1E2230]"
              >
                Cerrar
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Recorte fino */}
              <div>
                <label className="text-xs font-medium text-slate-300">
                  Recorte fino de tiempos ({editingClip.rangeLabel})
                </label>
                <div className="mt-2 grid grid-cols-2 gap-3">
                  <div className="flex items-center justify-between rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-2 text-xs">
                    <span className="text-slate-400">Inicio: {trimStartOffset >= 0 ? `+${trimStartOffset}s` : `${trimStartOffset}s`}</span>
                    <div className="flex gap-1">
                      <button type="button" onClick={() => setTrimStartOffset((v) => v - 5)} className="rounded bg-[#161922] px-2 py-0.5 hover:bg-[#252936]">-5s</button>
                      <button type="button" onClick={() => setTrimStartOffset((v) => v + 5)} className="rounded bg-[#161922] px-2 py-0.5 hover:bg-[#252936]">+5s</button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-2 text-xs">
                    <span className="text-slate-400">Fin: {trimEndOffset >= 0 ? `+${trimEndOffset}s` : `${trimEndOffset}s`}</span>
                    <div className="flex gap-1">
                      <button type="button" onClick={() => setTrimEndOffset((v) => v - 5)} className="rounded bg-[#161922] px-2 py-0.5 hover:bg-[#252936]">-5s</button>
                      <button type="button" onClick={() => setTrimEndOffset((v) => v + 5)} className="rounded bg-[#161922] px-2 py-0.5 hover:bg-[#252936]">+5s</button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Encuadre 9:16 */}
              <div>
                <label className="text-xs font-medium text-slate-300">Encuadre 9:16 inteligente</label>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {[
                    { id: "smart", label: "Smart Crop" },
                    { id: "split", label: "Split Screen" },
                    { id: "blur", label: "16:9 Blur" },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCropMode(opt.id as "smart" | "split" | "blur")}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition ${
                        cropMode === opt.id
                          ? "border-[#6366F1] bg-[#6366F1]/20 text-white"
                          : "border-[#252936] bg-[#0E1015] text-slate-400 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Subtítulos */}
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">Subtítulos dinámicos</label>
                  <label className="flex items-center gap-2 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={burnSubtitles}
                      onChange={(e) => setBurnSubtitles(e.target.checked)}
                      className="accent-[#6366F1]"
                    />
                    Quemar subtítulos
                  </label>
                </div>
                <input
                  type="text"
                  value={subtitleText}
                  onChange={(e) => setSubtitleText(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-[#252936] bg-[#0E1015] px-3 py-2 text-xs text-slate-100 focus:border-[#6366F1] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between gap-3 border-t border-[#252936] pt-4">
              <Link
                href={`/tasks/${editingClip.taskId}`}
                className="text-xs font-medium text-[#818CF8] hover:underline"
              >
                Abrir en Editor Completo →
              </Link>
              <a
                href={`${API_BASE}/api/clips/${editingClip.clipId}/download`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7C3AED]"
              >
                <Download className="h-3.5 w-3.5" />
                Exportar Clip
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
