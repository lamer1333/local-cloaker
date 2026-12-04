import React, { useState, useRef } from "react";

const PIPELINE_BASE = import.meta.env.VITE_PIPELINE_BASE ?? "http://localhost:4002";

type Mode = "normal" | "aggressive";

interface Result {
  url: string;
  params: Record<string, unknown>;
  time: number;
}

export default function CoverTool() {
  const [mode, setMode] = useState<Mode>("normal");
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileObj = useRef<File | null>(null);

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    fileObj.current = f;
    setPreview(URL.createObjectURL(f));
    setResult(null);
    setError(null);
  }

  async function process() {
    if (!fileObj.current) return;
    setLoading(true);
    setError(null);
    setResult(null);
    const t0 = Date.now();
    try {
      const fd = new FormData();
      fd.append("image", fileObj.current);
      fd.append("mode", mode);
      fd.append("width", "1080");
      fd.append("height", "1920");
      const res = await fetch(`${PIPELINE_BASE}/process/cover`, {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? res.statusText);
      }
      const params = JSON.parse(res.headers.get("X-Cover-Params") ?? "{}");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setResult({ url, params, time: Date.now() - t0 });
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={s.wrap}>
      <div style={s.card}>
        <div style={s.badge}>COVER PROCESSOR</div>
        <h2 style={s.title}>Image uniquization</h2>
        <p style={s.sub}>Загрузи фото → получи уникальный файл с новым pHash</p>

        {/* upload zone */}
        <div
          style={{ ...s.dropzone, ...(preview ? s.dropzoneHasImg : {}) }}
          onClick={() => fileRef.current?.click()}
        >
          {preview ? (
            <img src={preview} style={s.thumb} alt="preview" />
          ) : (
            <>
              <div style={s.uploadIcon}>↑</div>
              <div style={s.uploadLabel}>Нажми чтобы выбрать фото</div>
              <div style={s.uploadSub}>PNG · JPG · WebP</div>
            </>
          )}
        </div>
        <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onFile} />

        {/* mode toggle */}
        <div style={s.modeRow}>
          {(["normal", "aggressive"] as Mode[]).map(m => (
            <button
              key={m}
              style={{ ...s.modeBtn, ...(mode === m ? s.modeBtnActive : {}) }}
              onClick={() => setMode(m)}
            >
              {m === "normal" ? "🟢 Normal" : "🔴 Aggressive"}
            </button>
          ))}
        </div>
        <div style={s.modeDesc}>
          {mode === "normal"
            ? "modulate + metadata strip — незаметно, быстро"
            : "+ crop 1–3px + subpixel noise ±2 — максимальный Hamming distance"}
        </div>

        {/* process button */}
        <button
          style={{ ...s.btn, ...(!preview || loading ? s.btnDisabled : {}) }}
          onClick={process}
          disabled={!preview || loading}
        >
          {loading ? "Обрабатываю..." : "Обработать →"}
        </button>

        {error && <div style={s.error}>{error}</div>}

        {/* result */}
        {result && (
          <div style={s.result}>
            <div style={s.resultHdr}>
              <span style={s.resultBadge}>✓ готово за {result.time}ms</span>
              <a href={result.url} download="cover_unique.png" style={s.downloadBtn}>
                ↓ Скачать PNG
              </a>
            </div>
            <div style={s.compareRow}>
              <div style={s.compareCol}>
                <div style={s.compareLabel}>оригинал</div>
                <img src={preview!} style={s.compareImg} alt="original" />
              </div>
              <div style={s.compareDivider}>→</div>
              <div style={s.compareCol}>
                <div style={s.compareLabel}>уникальный</div>
                <img src={result.url} style={s.compareImg} alt="result" />
              </div>
            </div>
            <div style={s.params}>
              <div style={s.paramsTitle}>параметры рендера</div>
              {Object.entries(result.params).map(([k, v]) => (
                <div key={k} style={s.paramRow}>
                  <span style={s.paramKey}>{k}</span>
                  <span style={s.paramVal}>{String(v)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  wrap: { minHeight: "100vh", background: "#080a0f", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "32px 16px", fontFamily: "'SF Mono','Fira Code',monospace" },
  card: { background: "#0d0f16", border: "1px solid #1a1e2e", borderRadius: 14, padding: "28px 32px", width: 580, maxWidth: "100%" },
  badge: { display: "inline-block", background: "#0f1f2a", color: "#38bdf8", fontSize: 10, fontWeight: 700, letterSpacing: 2, padding: "3px 10px", borderRadius: 4, marginBottom: 14 },
  title: { margin: "0 0 6px", fontSize: 20, fontWeight: 600, color: "#e8ecf5" },
  sub: { margin: "0 0 20px", fontSize: 12, color: "#4a5168", lineHeight: 1.6 },
  dropzone: { border: "1px dashed #1e2540", borderRadius: 10, padding: "32px 20px", textAlign: "center", cursor: "pointer", marginBottom: 16, transition: "border-color .2s" },
  dropzoneHasImg: { padding: 8, border: "1px solid #1e2540" },
  thumb: { width: "100%", maxHeight: 220, objectFit: "contain", borderRadius: 6 },
  uploadIcon: { fontSize: 28, color: "#2a3050", marginBottom: 8 },
  uploadLabel: { color: "#6070a0", fontSize: 13 },
  uploadSub: { color: "#2a3050", fontSize: 11, marginTop: 4 },
  modeRow: { display: "flex", gap: 8, marginBottom: 8 },
  modeBtn: { flex: 1, padding: "8px 0", borderRadius: 7, border: "1px solid #1a1e2e", background: "#111420", color: "#4a5168", fontSize: 12, cursor: "pointer", fontFamily: "inherit" },
  modeBtnActive: { border: "1px solid #1d4a7a", background: "#0a1a2a", color: "#38bdf8" },
  modeDesc: { fontSize: 11, color: "#3a4060", marginBottom: 18, lineHeight: 1.5 },
  btn: { width: "100%", background: "#1d4ed8", color: "#fff", border: "none", borderRadius: 8, padding: "11px 0", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", marginBottom: 12 },
  btnDisabled: { background: "#111420", color: "#2a3050", cursor: "not-allowed" },
  error: { background: "#1a0808", border: "1px solid #7f1d1d", color: "#f87171", borderRadius: 6, padding: "10px 12px", fontSize: 12, marginBottom: 12 },
  result: { borderTop: "1px solid #1a1e2e", paddingTop: 16 },
  resultHdr: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 },
  resultBadge: { fontSize: 11, color: "#4ade80", background: "#0a1a0a", border: "1px solid #1a3a1a", borderRadius: 4, padding: "2px 8px" },
  downloadBtn: { fontSize: 12, color: "#38bdf8", background: "#0a1420", border: "1px solid #1a3050", borderRadius: 6, padding: "5px 12px", textDecoration: "none" },
  compareRow: { display: "flex", gap: 12, alignItems: "center", marginBottom: 16 },
  compareCol: { flex: 1 },
  compareDivider: { color: "#2a3050", fontSize: 20, flexShrink: 0 },
  compareLabel: { fontSize: 10, color: "#3a4060", letterSpacing: 1, marginBottom: 4, textTransform: "uppercase" },
  compareImg: { width: "100%", height: 160, objectFit: "contain", borderRadius: 6, background: "#0a0c10", border: "1px solid #1a1e2e" },
  params: { background: "#080a0f", borderRadius: 8, padding: "12px 14px", border: "1px solid #12151f" },
  paramsTitle: { fontSize: 10, color: "#3a4060", letterSpacing: 1, textTransform: "uppercase", marginBottom: 8 },
  paramRow: { display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 },
  paramKey: { color: "#4a5580" },
  paramVal: { color: "#7090c0", fontWeight: 600 },
};
