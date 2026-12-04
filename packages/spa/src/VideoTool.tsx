import React, { useState, useRef } from "react";

const PIPELINE_BASE = import.meta.env.VITE_PIPELINE_BASE ?? "http://localhost:4002";

type Mode = "normal" | "aggressive";
type Pipeline = "v1" | "v2";

export default function VideoTool() {
  const [pipeline, setPipeline] = useState<Pipeline>("v1");
  const [mode, setMode] = useState<Mode>("normal");
  const [videoPreview, setVideoPreview] = useState<string | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);

  const videoRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const videoFile = useRef<File | null>(null);
  const coverFile = useRef<File | null>(null);

  function onVideo(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    videoFile.current = f;
    setVideoPreview(URL.createObjectURL(f));
    setResultUrl(null); setError(null);
  }

  function onCover(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    coverFile.current = f;
    setCoverPreview(URL.createObjectURL(f));
  }

  async function process() {
    if (!videoFile.current) return;
    if (pipeline === "v1" && !coverFile.current) return;
    setLoading(true); setError(null); setResultUrl(null); setElapsed(null);
    const t0 = Date.now();

    const steps = pipeline === "v1"
      ? ["Загружаю файлы...", "processCover()...", "buildIntroClip()...", "prepareMainClip()...", "buildTailClip()...", "concat demuxer...", "Финализирую MP4..."]
      : ["Загружаю файлы...", "Определяю кодек...", "Audio DNA break...", "Финализирую MP4..."];

    let si = 0;
    setProgress(steps[0]!);
    const timer = setInterval(() => {
      si = Math.min(si + 1, steps.length - 1);
      setProgress(steps[si]!);
    }, 3000);

    try {
      const fd = new FormData();
      fd.append("video", videoFile.current);
      if (pipeline === "v1" && coverFile.current) fd.append("cover", coverFile.current);
      if (pipeline === "v1") fd.append("aggressive", String(mode === "aggressive"));

      const endpoint = pipeline === "v1" ? "/process/v1" : "/process/v2";
      const res = await fetch(`${PIPELINE_BASE}${endpoint}`, { method: "POST", body: fd });

      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? res.statusText);
      }
      const blob = await res.blob();
      setResultUrl(URL.createObjectURL(blob));
      setElapsed(Date.now() - t0);
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      clearInterval(timer);
      setLoading(false);
      setProgress("");
    }
  }

  const canProcess = pipeline === "v1" ? !!videoFile.current && !!coverFile.current : !!videoFile.current;

  return (
    <div style={s.wrap}>
      <div style={s.card}>
        <div style={s.badge}>VIDEO PROCESSOR</div>
        <h2 style={s.title}>Video uniquization</h2>
        <p style={s.sub}>Загрузи видео → получи уникальный файл с новым pHash + audio DNA</p>

        {/* pipeline */}
        <div style={s.section}>
          <div style={s.sLabel}>PIPELINE</div>
          <div style={s.modeRow}>
            <button style={{ ...s.modeBtn, ...(pipeline === "v1" ? s.modeBtnActive : {}) }} onClick={() => setPipeline("v1")}>
              V1 Normal
            </button>
            <button style={{ ...s.modeBtn, ...(pipeline === "v2" ? s.modeBtnActive : {}) }} onClick={() => setPipeline("v2")}>
              V2 Audio
            </button>
          </div>
          <div style={s.modeDesc}>
            {pipeline === "v1"
              ? "intro clip + main (uniquized) + tail clip (5–15 min) → concat"
              : "MOV/HEVC → H264 convert + audio DNA break (aecho+asetrate+atempo)"}
          </div>
        </div>

        {/* mode (v1 only) */}
        {pipeline === "v1" && (
          <div style={s.section}>
            <div style={s.sLabel}>MODE</div>
            <div style={s.modeRow}>
              {(["normal", "aggressive"] as Mode[]).map(m => (
                <button key={m} style={{ ...s.modeBtn, ...(mode === m ? s.modeBtnActive : {}) }} onClick={() => setMode(m)}>
                  {m === "normal" ? "🟢 Normal" : "🔴 Aggressive"}
                </button>
              ))}
            </div>
            <div style={s.modeDesc}>
              {mode === "normal"
                ? "GOP rand + micro-resize + UUID watermark + audio filter"
                : "+ flash frames (black@0.38) + noise alls=4 + subpixel noise на cover"}
            </div>
          </div>
        )}

        {/* video upload */}
        <div style={s.section}>
          <div style={s.sLabel}>ВИДЕО</div>
          <div style={{ ...s.dropzone, ...(videoPreview ? s.dropzoneActive : {}) }} onClick={() => videoRef.current?.click()}>
            {videoPreview ? (
              <div style={s.fileInfo}>
                <span style={s.fileIcon}>🎬</span>
                <span style={s.fileName}>{videoFile.current?.name}</span>
                <span style={s.fileSize}>{((videoFile.current?.size ?? 0) / 1024 / 1024).toFixed(1)} MB</span>
              </div>
            ) : (
              <>
                <div style={s.uploadIcon}>↑</div>
                <div style={s.uploadLabel}>MP4 · MOV · WebM · AVI</div>
              </>
            )}
          </div>
          <input ref={videoRef} type="file" accept="video/*" style={{ display: "none" }} onChange={onVideo} />
        </div>

        {/* cover upload (v1 only) */}
        {pipeline === "v1" && (
          <div style={s.section}>
            <div style={s.sLabel}>COVER IMAGE</div>
            <div style={{ ...s.dropzone, ...(coverPreview ? s.dropzoneActive : {}) }} onClick={() => coverRef.current?.click()}>
              {coverPreview ? (
                <div style={s.fileInfo}>
                  <img src={coverPreview} style={s.coverThumb} alt="cover" />
                  <span style={s.fileName}>{coverFile.current?.name}</span>
                </div>
              ) : (
                <>
                  <div style={s.uploadIcon}>↑</div>
                  <div style={s.uploadLabel}>PNG · JPG · WebP</div>
                </>
              )}
            </div>
            <input ref={coverRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onCover} />
            <div style={s.coverHint}>⚠ Cover должен содержать CTA-кнопку («Learn more» / «Узнать больше») — добавь в Canva перед загрузкой</div>
          </div>
        )}

        {/* process button */}
        <button
          style={{ ...s.btn, ...(!canProcess || loading ? s.btnDisabled : {}) }}
          onClick={process}
          disabled={!canProcess || loading}
        >
          {loading ? (
            <span style={s.loadingRow}>
              <span style={s.spinner}>⏳</span> {progress}
            </span>
          ) : "Обработать →"}
        </button>

        {error && <div style={s.error}>{error}</div>}

        {resultUrl && (
          <div style={s.result}>
            <div style={s.resultHdr}>
              <span style={s.resultBadge}>✓ готово за {((elapsed ?? 0) / 1000).toFixed(1)}s</span>
              <a href={resultUrl} download="output_unique.mp4" style={s.downloadBtn}>↓ Скачать MP4</a>
            </div>
            <video src={resultUrl} controls style={s.video} />
            <div style={s.hint}>Каждый рендер уникален — новый pHash, новый audio fingerprint, новый UUID watermark</div>
          </div>
        )}
      </div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  wrap: { minHeight: "100vh", background: "#080a0f", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "32px 16px", fontFamily: "'SF Mono','Fira Code',monospace" },
  card: { background: "#0d0f16", border: "1px solid #1a1e2e", borderRadius: 14, padding: "28px 32px", width: 580, maxWidth: "100%" },
  badge: { display: "inline-block", background: "#1a0f2a", color: "#a78bfa", fontSize: 10, fontWeight: 700, letterSpacing: 2, padding: "3px 10px", borderRadius: 4, marginBottom: 14 },
  title: { margin: "0 0 6px", fontSize: 20, fontWeight: 600, color: "#e8ecf5" },
  sub: { margin: "0 0 20px", fontSize: 12, color: "#4a5168", lineHeight: 1.6 },
  section: { marginBottom: 16 },
  sLabel: { fontSize: 10, color: "#3a4060", letterSpacing: 1.5, marginBottom: 6 },
  modeRow: { display: "flex", gap: 8, marginBottom: 6 },
  modeBtn: { flex: 1, padding: "8px 0", borderRadius: 7, border: "1px solid #1a1e2e", background: "#111420", color: "#4a5168", fontSize: 12, cursor: "pointer", fontFamily: "inherit" },
  modeBtnActive: { border: "1px solid #3a2a7a", background: "#1a1030", color: "#a78bfa" },
  modeDesc: { fontSize: 11, color: "#3a4060", lineHeight: 1.5 },
  dropzone: { border: "1px dashed #1e2540", borderRadius: 10, padding: "20px", textAlign: "center" as const, cursor: "pointer" },
  dropzoneActive: { border: "1px solid #2a3060", background: "#0a0c14" },
  fileInfo: { display: "flex", alignItems: "center", gap: 10 },
  fileIcon: { fontSize: 20 },
  fileName: { fontSize: 12, color: "#7090c0", flex: 1, textAlign: "left" as const, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const },
  fileSize: { fontSize: 11, color: "#3a4060" },
  coverThumb: { width: 40, height: 40, objectFit: "cover" as const, borderRadius: 4 },
  uploadIcon: { fontSize: 24, color: "#2a3050", marginBottom: 4 },
  uploadLabel: { color: "#4a5580", fontSize: 12 },
  btn: { width: "100%", background: "#5b21b6", color: "#fff", border: "none", borderRadius: 8, padding: "11px 0", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", marginTop: 4, marginBottom: 12 },
  btnDisabled: { background: "#111420", color: "#2a3050", cursor: "not-allowed" },
  loadingRow: { display: "flex", alignItems: "center", justifyContent: "center", gap: 8 },
  spinner: { animation: "spin 1s linear infinite" },
  error: { background: "#1a0808", border: "1px solid #7f1d1d", color: "#f87171", borderRadius: 6, padding: "10px 12px", fontSize: 12, marginBottom: 12 },
  result: { borderTop: "1px solid #1a1e2e", paddingTop: 16 },
  resultHdr: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  resultBadge: { fontSize: 11, color: "#4ade80", background: "#0a1a0a", border: "1px solid #1a3a1a", borderRadius: 4, padding: "2px 8px" },
  downloadBtn: { fontSize: 12, color: "#a78bfa", background: "#120f20", border: "1px solid #2a1a5a", borderRadius: 6, padding: "5px 12px", textDecoration: "none" },
  video: { width: "100%", borderRadius: 8, background: "#0a0c10", marginBottom: 10 },
  hint: { fontSize: 10, color: "#2a3050", lineHeight: 1.6 },
  coverHint: { fontSize: 11, color: "#7a6020", background: "#1a1500", border: "1px solid #3a2e00", borderRadius: 5, padding: "5px 8px", marginTop: 6, lineHeight: 1.5 },
};
