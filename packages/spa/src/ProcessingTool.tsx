import React, { useState, useRef } from "react";

const PIPELINE_BASE = import.meta.env.VITE_PIPELINE_BASE ?? "http://localhost:4002";

type Tab = "cover" | "video";
type Mode = "normal" | "aggressive";
type Pipeline = "v1" | "v2";

export default function ProcessingTool() {
  const [tab, setTab] = useState<Tab>("cover");

  return (
    <div style={g.page}>
      <div style={g.card}>
        {/* header */}
        <div style={g.header}>
          <div style={g.brand}>
            <span style={g.brandDot} />
            <span style={g.brandText}>local-cloaker</span>
          </div>
          <div style={g.tabBar}>
            <button
              style={{ ...g.tabBtn, ...(tab === "cover" ? g.tabBtnActive : {}) }}
              onClick={() => setTab("cover")}
            >
              🖼&nbsp; Cover Image
            </button>
            <button
              style={{ ...g.tabBtn, ...(tab === "video" ? g.tabBtnVid : {}) }}
              onClick={() => setTab("video")}
            >
              🎬&nbsp; Video
            </button>
          </div>
        </div>

        {/* body */}
        <div style={g.body}>
          {tab === "cover" ? <CoverPanel /> : <VideoPanel />}
        </div>
      </div>
    </div>
  );
}

// ─── COVER PANEL ──────────────────────────────────────────────────────────────

const SIZE_PRESETS = [
  { label: "9:16",   desc: "Stories / Reels / TikTok",  w: 1080, h: 1920 },
  { label: "4:5",    desc: "Instagram portrait",         w: 1080, h: 1350 },
  { label: "1:1",    desc: "Square",                     w: 1080, h: 1080 },
  { label: "1.91:1", desc: "Facebook link",              w: 1200, h: 628  },
];

type BatchItem = {
  id: string; file: File; preview: string;
  status: "pending" | "processing" | "done" | "error";
  resultUrl?: string; time?: number; error?: string;
};

function CoverPanel() {
  const [mode, setMode]                     = useState<Mode>("normal");
  const [sizeIdx, setSizeIdx]               = useState(0);
  const [preview, setPreview]               = useState<string | null>(null);
  const [overlayPreview, setOverlayPreview] = useState<string | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(4);
  const [result, setResult]                 = useState<{ url: string; params: Record<string, unknown>; time: number } | null>(null);
  const [loading, setLoading]               = useState(false);
  const [error, setError]                   = useState<string | null>(null);
  const [batch, setBatch]                   = useState<BatchItem[]>([]);
  const [batchRunning, setBatchRunning]     = useState(false);

  const fileRef    = useRef<HTMLInputElement>(null);
  const batchRef   = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLInputElement>(null);
  const fileObj    = useRef<File | null>(null);
  const overlayObj = useRef<File | null>(null);

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files; if (!files || !files.length) return;
    if (files.length === 1) {
      fileObj.current = files[0]!;
      setPreview(URL.createObjectURL(files[0]!));
      setResult(null); setError(null); setBatch([]);
    } else {
      setBatch(Array.from(files).map(f => ({ id: Math.random().toString(36).slice(2), file: f, preview: URL.createObjectURL(f), status: "pending" })));
      setPreview(null); setResult(null); setError(null); fileObj.current = null;
    }
    e.target.value = "";
  }

  function onBatchDrop(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files; if (!files || !files.length) return;
    setBatch(Array.from(files).map(f => ({ id: Math.random().toString(36).slice(2), file: f, preview: URL.createObjectURL(f), status: "pending" })));
    setPreview(null); setResult(null); setError(null); fileObj.current = null;
    e.target.value = "";
  }

  function onOverlay(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    overlayObj.current = f; setOverlayPreview(URL.createObjectURL(f)); setResult(null);
  }

  async function processOne(file: File) {
    const t0 = Date.now();
    const fd = new FormData();
    fd.append("image", file);
    fd.append("mode", mode);
    fd.append("width",  String(SIZE_PRESETS[sizeIdx]!.w));
    fd.append("height", String(SIZE_PRESETS[sizeIdx]!.h));
    if (overlayObj.current) { fd.append("overlay", overlayObj.current); fd.append("overlayOpacity", String(overlayOpacity / 100)); }
    const res = await fetch(`${PIPELINE_BASE}/process/cover`, { method: "POST", body: fd });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? res.statusText); }
    return { url: URL.createObjectURL(await res.blob()), params: JSON.parse(res.headers.get("X-Cover-Params") ?? "{}"), time: Date.now() - t0 };
  }

  async function process() {
    if (!fileObj.current) return;
    setLoading(true); setError(null); setResult(null);
    try { setResult(await processOne(fileObj.current)); }
    catch (e: unknown) { setError(String(e)); }
    finally { setLoading(false); }
  }

  async function processBatch() {
    if (!batch.length) return;
    setBatchRunning(true);
    setBatch(prev => prev.map(it => ({ ...it, status: "processing", resultUrl: undefined, error: undefined })));
    await Promise.all(batch.map(async item => {
      try { const r = await processOne(item.file); setBatch(p => p.map(it => it.id === item.id ? { ...it, status: "done", resultUrl: r.url, time: r.time } : it)); }
      catch (e: unknown) { setBatch(p => p.map(it => it.id === item.id ? { ...it, status: "error", error: String(e) } : it)); }
    }));
    setBatchRunning(false);
  }

  function downloadAll() {
    batch.filter(it => it.resultUrl).forEach((it, i) => setTimeout(() => {
      const a = document.createElement("a"); a.href = it.resultUrl!;
      a.download = `${it.file.name.replace(/\.[^.]+$/, "")}_unique.png`; a.click();
    }, i * 300));
  }

  const isBatch = batch.length > 0;
  const batchDone = batch.filter(it => it.status === "done").length;

  return (
    <>
      <p style={c.sub}>Уникализация обложки — ломает pHash (Hamming distance ≥ 15)</p>

      {/* controls */}
      <div style={c.controlsRow}>
        {/* режим */}
        <div style={c.ctrlBlock}>
          <div style={c.label}>РЕЖИМ</div>
          <div style={c.seg}>
            {(["normal","aggressive"] as Mode[]).map(m => (
              <button key={m} style={{ ...c.segBtn, ...(mode === m ? (m === "normal" ? c.segBlue : c.segRed) : {}) }} onClick={() => setMode(m)}>
                {m === "normal" ? "Normal" : "Aggressive"}
              </button>
            ))}
          </div>
          <div style={c.hint}>{mode === "normal" ? "modulate + strip metadata" : "+ crop 1–3px + subpixel noise"}</div>
        </div>

        {/* формат */}
        <div style={c.ctrlBlock}>
          <div style={c.label}>ФОРМАТ</div>
          <div style={c.seg}>
            {SIZE_PRESETS.map((p, i) => (
              <button key={p.label} title={`${p.w}×${p.h} · ${p.desc}`}
                style={{ ...c.segBtn, ...(sizeIdx === i ? c.segBlue : {}), padding: "7px 10px", flex: "none" }}
                onClick={() => setSizeIdx(i)}>{p.label}</button>
            ))}
          </div>
          <div style={c.hint}>{SIZE_PRESETS[sizeIdx]!.w}×{SIZE_PRESETS[sizeIdx]!.h} · {SIZE_PRESETS[sizeIdx]!.desc}</div>
        </div>

        {/* кнопка */}
        {!isBatch && (
          <div style={{ marginLeft: "auto", display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
            <button style={{ ...c.btn, ...(!preview || loading ? c.btnOff : {}) }} onClick={process} disabled={!preview || loading}>
              {loading ? "Обрабатываю…" : "Обработать →"}
            </button>
            {result && (
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={c.okBadge}>✓ {result.time}ms</span>
                <a href={result.url} download="cover_unique.png" style={c.dlBtn}>↓ PNG</a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* overlay */}
      <div style={{ marginBottom: 20 }}>
        <div style={c.label}>
          ВТОРОЕ ФОТО <span style={{ color: "#334155", fontWeight: 400 }}>· overlay L6 · 2–6% opacity · необязательно</span>
        </div>
        <div style={{ ...c.overlayBox, ...(overlayPreview ? c.overlayBoxOn : {}) }} onClick={() => overlayRef.current?.click()}>
          {overlayPreview ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <img src={overlayPreview} style={c.thumb28} alt="" />
                <span style={c.fileName}>{overlayObj.current?.name}</span>
                <span style={c.chip}>+Δ pHash</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }} onClick={e => e.stopPropagation()}>
                <span style={c.rangeLabel}>прозрачность</span>
                <input type="range" min={1} max={20} value={overlayOpacity}
                  onChange={e => setOverlayOpacity(Number(e.target.value))}
                  style={{ flex: 1, accentColor: "#3b82f6" }} />
                <span style={c.rangeVal}>{overlayOpacity}%</span>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={c.plusCircle}>＋</div>
              <span style={{ fontSize: 12, color: "#475569" }}>добавить второе фото (накладывается невидимо, ломает pHash дополнительно)</span>
            </div>
          )}
        </div>
        <input ref={overlayRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onOverlay} />
      </div>

      {error && <div style={c.errBox}>{error}</div>}

      {/* batch */}
      {isBatch ? (
        <div>
          <div style={c.batchDrop} onClick={() => batchRef.current?.click()}>
            <span style={{ fontSize: 11, color: "#475569" }}>+ добавить ещё фото</span>
            <input ref={batchRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={onBatchDrop} />
          </div>
          <div style={c.batchList}>
            {batch.map(item => (
              <div key={item.id} style={c.batchRow}>
                <img src={item.preview} style={c.batchThumb} alt="" />
                <span style={c.batchName}>{item.file.name}</span>
                {item.status === "pending"    && <span style={c.batchPend}>ожидание</span>}
                {item.status === "processing" && <span style={{ ...c.batchPend, color: "#60a0d0" }}>⏳</span>}
                {item.status === "error"      && <span style={{ ...c.batchPend, color: "#f87171" }}>✗ {item.error}</span>}
                {item.status === "done"       && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginLeft: "auto" }}>
                    <span style={c.okBadge}>✓ {item.time}ms</span>
                    <a href={item.resultUrl} download={`${item.file.name.replace(/\.[^.]+$/, "")}_unique.png`} style={c.dlBtn}>↓ PNG</a>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button style={{ ...c.btn, flex: 1, ...(batchRunning ? c.btnOff : {}) }} onClick={processBatch} disabled={batchRunning}>
              {batchRunning ? `⏳ ${batchDone}/${batch.length}…` : `Обработать все (${batch.length}) →`}
            </button>
            {batchDone > 0 && !batchRunning && (
              <button style={{ ...c.btn, flex: 1, background: "transparent", border: "1px solid #1e3a5f", color: "#60a0d0" }} onClick={downloadAll}>
                ↓ Скачать все ({batchDone})
              </button>
            )}
            <button style={{ ...c.btn, padding: "10px 16px", background: "transparent", border: "1px solid #1c2130", color: "#475569" }}
              onClick={() => { setBatch([]); setBatchRunning(false); }}>
              Сбросить
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* compare */}
          <div style={c.compareWrap}>
            {/* оригинал */}
            <div style={c.compareCard} onClick={() => fileRef.current?.click()}>
              <div style={c.compareTop}>
                <span style={c.dot} />
                <span style={c.compareTitle}>оригинал</span>
                <span style={c.compareHint}>нажми чтобы выбрать</span>
              </div>
              {preview
                ? <img src={preview} style={c.compareImg} alt="" />
                : <div style={c.comparePh}>
                    <div style={c.phArrow}>↑</div>
                    <div style={c.phText}>PNG · JPG · WebP</div>
                    <div style={c.phSub}>одно фото или несколько сразу</div>
                  </div>
              }
              <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={onFile} />
            </div>

            {/* разделитель */}
            <div style={c.arrowWrap}>
              <div style={c.arrow}>→</div>
              {result && <div style={c.diffPill}>{mode === "aggressive" ? "Δ≥18" : "Δ≥15"}</div>}
            </div>

            {/* результат */}
            <div style={c.compareCard}>
              <div style={c.compareTop}>
                <span style={{ ...c.dot, background: result ? "#22c55e" : "#1e293b", boxShadow: result ? "0 0 6px #22c55e55" : "none" }} />
                <span style={c.compareTitle}>уникальный</span>
                {result && <span style={c.compareHint}>{mode}</span>}
              </div>
              {result
                ? <img src={result.url} style={c.compareImg} alt="" />
                : <div style={c.comparePh}>
                    <div style={{ fontSize: 32, color: "#1e293b", marginBottom: 10 }}>{loading ? "⏳" : "◻"}</div>
                    <div style={c.phText}>{loading ? "обрабатываю…" : "здесь будет результат"}</div>
                  </div>
              }
            </div>
          </div>

          {/* params */}
          {result && (
            <div style={{ marginTop: 16 }}>
              <div style={c.label}>ПАРАМЕТРЫ РЕНДЕРА</div>
              <div style={c.paramBox}>
                {Object.entries(result.params).map(([k, v]) => (
                  <div key={k} style={c.paramRow}>
                    <span style={c.pKey}>{k}</span>
                    <span style={c.pVal}>{String(v)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}

// ─── VIDEO PANEL ──────────────────────────────────────────────────────────────

const V1_STEPS = ["processCover()…", "buildIntroClip()…", "prepareMainClip()…", "buildTailClip()…", "concat demuxer…", "Финализирую MP4…"];
const V2_STEPS = ["Определяю кодек…", "Audio DNA break…", "Финализирую MP4…"];

function VideoPanel() {
  const [pipeline, setPipeline]       = useState<Pipeline>("v1");
  const [mode, setMode]               = useState<Mode>("normal");
  const [videoName, setVideoName]     = useState<string | null>(null);
  const [videoSize, setVideoSize]     = useState(0);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [resultUrl, setResultUrl]     = useState<string | null>(null);
  const [loading, setLoading]         = useState(false);
  const [progress, setProgress]       = useState("");
  const [error, setError]             = useState<string | null>(null);
  const [elapsed, setElapsed]         = useState<number | null>(null);

  const videoRef  = useRef<HTMLInputElement>(null);
  const coverRef  = useRef<HTMLInputElement>(null);
  const videoFile = useRef<File | null>(null);
  const coverFile = useRef<File | null>(null);

  function onVideo(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    videoFile.current = f; setVideoName(f.name); setVideoSize(f.size);
    setResultUrl(null); setError(null);
  }
  function onCover(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    coverFile.current = f; setCoverPreview(URL.createObjectURL(f));
  }

  const canRun = pipeline === "v1" ? !!videoFile.current && !!coverFile.current : !!videoFile.current;

  async function process() {
    if (!canRun) return;
    setLoading(true); setError(null); setResultUrl(null); setElapsed(null);
    const t0 = Date.now();
    const steps = pipeline === "v1" ? V1_STEPS : V2_STEPS;
    let si = 0; setProgress(steps[0]!);
    const timer = setInterval(() => { si = Math.min(si + 1, steps.length - 1); setProgress(steps[si]!); }, 4000);
    try {
      const fd = new FormData();
      fd.append("video", videoFile.current!);
      if (pipeline === "v1" && coverFile.current) fd.append("cover", coverFile.current);
      if (pipeline === "v1") fd.append("aggressive", String(mode === "aggressive"));
      const res = await fetch(`${PIPELINE_BASE}/process/${pipeline}`, { method: "POST", body: fd });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? res.statusText); }
      setResultUrl(URL.createObjectURL(await res.blob())); setElapsed(Date.now() - t0);
    } catch (e: unknown) { setError(String(e)); }
    finally { clearInterval(timer); setLoading(false); setProgress(""); }
  }

  return (
    <>
      <p style={c.sub}>Уникализация видео — новый pHash + audio fingerprint + UUID watermark</p>

      <div style={v.grid}>
        {/* left */}
        <div style={v.left}>
          <div style={c.label}>PIPELINE</div>
          <div style={c.seg}>
            <button style={{ ...c.segBtn, ...(pipeline === "v1" ? c.segPurple : {}) }} onClick={() => setPipeline("v1")}>V1 Normal</button>
            <button style={{ ...c.segBtn, ...(pipeline === "v2" ? c.segPurple : {}) }} onClick={() => setPipeline("v2")}>V2 Audio</button>
          </div>
          <div style={c.hint}>
            {pipeline === "v1" ? "intro + main + tail concat → MP4" : "MOV/HEVC → H264 + audio DNA break"}
          </div>

          {pipeline === "v1" && (
            <>
              <div style={{ ...c.label, marginTop: 18 }}>РЕЖИМ</div>
              <div style={c.seg}>
                {(["normal","aggressive"] as Mode[]).map(m => (
                  <button key={m} style={{ ...c.segBtn, ...(mode === m ? (m === "normal" ? c.segPurple : c.segRed) : {}) }} onClick={() => setMode(m)}>
                    {m === "normal" ? "Normal" : "Aggressive"}
                  </button>
                ))}
              </div>
              <div style={c.hint}>{mode === "normal" ? "GOP rand + micro-resize + UUID watermark" : "+ flash frames + noise alls=4"}</div>
            </>
          )}

          {/* видео */}
          <div style={{ ...c.label, marginTop: 18 }}>ВИДЕО</div>
          <div style={{ ...v.dropzone, ...(videoName ? v.dzFilled : {}) }} onClick={() => videoRef.current?.click()}>
            {videoName
              ? <div style={v.fileRow}><span style={{ fontSize: 22 }}>🎬</span><span style={c.fileName}>{videoName}</span><span style={v.fileSize}>{(videoSize / 1024 / 1024).toFixed(1)} MB</span></div>
              : <><div style={v.upIcon}>↑</div><div style={v.upLabel}>MP4 · MOV · WebM</div></>
            }
          </div>
          <input ref={videoRef} type="file" accept="video/*" style={{ display: "none" }} onChange={onVideo} />

          {/* cover */}
          {pipeline === "v1" && (
            <>
              <div style={{ ...c.label, marginTop: 14 }}>COVER IMAGE</div>
              <div style={{ ...v.dropzone, ...(coverPreview ? v.dzFilled : {}) }} onClick={() => coverRef.current?.click()}>
                {coverPreview
                  ? <div style={v.fileRow}><img src={coverPreview} style={c.thumb28} alt="" /><span style={c.fileName}>{coverFile.current?.name}</span></div>
                  : <><div style={v.upIcon}>↑</div><div style={v.upLabel}>PNG · JPG · WebP</div></>
                }
              </div>
              <input ref={coverRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onCover} />
              <div style={v.warning}>⚠ Cover должен содержать CTA-кнопку («Learn more» / «Узнать больше»)</div>
            </>
          )}

          <button style={{ ...c.btn, ...v.vidBtn, ...(!canRun || loading ? c.btnOff : {}) }} onClick={process} disabled={!canRun || loading}>
            {loading ? `⏳ ${progress}` : "Обработать →"}
          </button>
          {error && <div style={c.errBox}>{error}</div>}
        </div>

        {/* right */}
        <div style={v.right}>
          {resultUrl ? (
            <>
              <div style={v.resHdr}>
                <span style={c.okBadge}>✓ {((elapsed ?? 0) / 1000).toFixed(1)}s</span>
                <a href={resultUrl} download="output_unique.mp4" style={{ ...c.dlBtn, color: "#c4b5fd", borderColor: "#3b2a6a" }}>↓ Скачать MP4</a>
              </div>
              <video src={resultUrl} controls style={v.video} />
              <div style={v.resHint}>Уникальный pHash · новый audio fingerprint · UUID watermark</div>
            </>
          ) : (
            <div style={v.placeholder}>
              <div style={{ fontSize: 48, marginBottom: 14 }}>{loading ? "⏳" : "🎬"}</div>
              <div style={v.phText}>{loading ? progress : "результат появится здесь"}</div>
              {loading && <div style={v.phSub}>видео обрабатывается, это занимает 10–60 сек</div>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ─── GLOBAL STYLES ────────────────────────────────────────────────────────────

const UI   = "'Inter','Segoe UI',system-ui,-apple-system,sans-serif";
const MONO = "'SF Mono','Fira Code',monospace";

const g: Record<string, React.CSSProperties> = {
  page: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #060811 0%, #080d18 50%, #060811 100%)",
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "center",
    padding: "40px 16px 60px",
    fontFamily: UI,
  },
  card: {
    width: 780,
    maxWidth: "100%",
    background: "#0b0f1a",
    border: "1px solid #1a2035",
    borderRadius: 20,
    overflow: "hidden",
    boxShadow: "0 24px 64px rgba(0,0,0,.7), 0 1px 0 #ffffff08 inset",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "16px 24px",
    borderBottom: "1px solid #141928",
    background: "linear-gradient(180deg, #0d1120 0%, #0b0f1a 100%)",
  },
  brand: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontFamily: MONO,
    fontSize: 13,
    fontWeight: 700,
    color: "#64748b",
    letterSpacing: 0.3,
  },
  brandDot: {
    width: 9,
    height: 9,
    borderRadius: "50%",
    background: "#3b82f6",
    boxShadow: "0 0 10px #3b82f6, 0 0 20px #3b82f640",
    flexShrink: 0,
  },
  brandText: {},
  tabBar: {
    display: "flex",
    gap: 4,
    background: "#080c14",
    padding: 4,
    borderRadius: 10,
    border: "1px solid #141928",
  },
  tabBtn: {
    padding: "7px 18px",
    borderRadius: 7,
    border: "none",
    background: "transparent",
    color: "#475569",
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
    fontFamily: UI,
    transition: "all .15s",
    letterSpacing: 0.1,
  },
  tabBtnActive: {
    background: "linear-gradient(180deg, #1e3a6e 0%, #122245 100%)",
    color: "#93c5fd",
    boxShadow: "0 1px 0 #ffffff10 inset, 0 2px 8px #3b82f630",
  },
  tabBtnVid: {
    background: "linear-gradient(180deg, #2d1f5e 0%, #1a1035 100%)",
    color: "#c4b5fd",
    boxShadow: "0 1px 0 #ffffff10 inset, 0 2px 8px #8b5cf630",
  },
  body: {
    padding: "24px 28px 32px",
  },
};

// ─── SHARED COMPONENT STYLES ──────────────────────────────────────────────────

const c: Record<string, React.CSSProperties> = {
  sub: {
    margin: "0 0 22px",
    fontSize: 13,
    color: "#64748b",
    lineHeight: 1.6,
  },
  controlsRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 20,
    marginBottom: 20,
    flexWrap: "wrap" as const,
  },
  ctrlBlock: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 6,
  },
  label: {
    fontSize: 10,
    color: "#64748b",
    letterSpacing: 2,
    fontWeight: 700,
    fontFamily: MONO,
    marginBottom: 4,
  },
  hint: {
    fontSize: 11,
    color: "#334155",
    lineHeight: 1.5,
    maxWidth: 240,
  },

  // segmented
  seg: {
    display: "flex",
    gap: 3,
    background: "#080c14",
    padding: 3,
    borderRadius: 9,
    border: "1px solid #141928",
  },
  segBtn: {
    flex: 1,
    padding: "7px 14px",
    borderRadius: 6,
    border: "none",
    background: "transparent",
    color: "#475569",
    fontSize: 12,
    fontWeight: 500,
    cursor: "pointer",
    fontFamily: UI,
    whiteSpace: "nowrap" as const,
    transition: "all .15s",
  },
  segBlue: {
    background: "linear-gradient(180deg, #1e3a6e 0%, #122245 100%)",
    color: "#93c5fd",
    boxShadow: "0 1px 0 #ffffff10 inset",
  },
  segPurple: {
    background: "linear-gradient(180deg, #2d1f5e 0%, #1a1035 100%)",
    color: "#c4b5fd",
    boxShadow: "0 1px 0 #ffffff10 inset",
  },
  segRed: {
    background: "linear-gradient(180deg, #4a1515 0%, #2d0a0a 100%)",
    color: "#fca5a5",
    boxShadow: "0 1px 0 #ffffff08 inset",
  },

  // overlay zone
  overlayBox: {
    border: "1.5px dashed #1e2a3f",
    borderRadius: 12,
    padding: "14px 16px",
    cursor: "pointer",
    transition: "border-color .2s, background .2s",
    background: "#080c14",
  },
  overlayBoxOn: {
    border: "1.5px solid #1e3a6e",
    background: "#07101e",
  },
  plusCircle: {
    width: 28,
    height: 28,
    borderRadius: "50%",
    background: "#0f1928",
    border: "1px solid #1e2a40",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 16,
    color: "#334155",
    flexShrink: 0,
  },

  // button
  btn: {
    background: "linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)",
    color: "#fff",
    border: "none",
    borderRadius: 9,
    padding: "10px 22px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: UI,
    whiteSpace: "nowrap" as const,
    boxShadow: "0 1px 0 #ffffff20 inset, 0 4px 12px #1d4ed840",
    letterSpacing: 0.1,
  },
  btnOff: {
    background: "#0d1017",
    color: "#1e293b",
    cursor: "not-allowed",
    border: "1px solid #141928",
    boxShadow: "none",
  },
  okBadge: {
    fontSize: 11,
    color: "#4ade80",
    background: "#071a0a",
    border: "1px solid #14451a",
    borderRadius: 6,
    padding: "3px 9px",
    fontFamily: MONO,
    letterSpacing: 0.3,
  },
  dlBtn: {
    fontSize: 12,
    color: "#93c5fd",
    background: "#07101e",
    border: "1px solid #1e3a6e",
    borderRadius: 7,
    padding: "5px 12px",
    textDecoration: "none",
    fontWeight: 500,
  },
  errBox: {
    background: "#120808",
    border: "1px solid #7f1d1d",
    color: "#fca5a5",
    borderRadius: 10,
    padding: "12px 16px",
    fontSize: 12,
    marginBottom: 16,
    lineHeight: 1.6,
  },

  // file
  fileName: {
    fontSize: 12,
    color: "#7c9cc0",
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap" as const,
    textAlign: "left" as const,
  },
  thumb28: {
    width: 28,
    height: 28,
    objectFit: "cover" as const,
    borderRadius: 5,
    flexShrink: 0,
  },
  chip: {
    fontSize: 9,
    color: "#3b82f6",
    background: "#071428",
    border: "1px solid #1e3a6e",
    borderRadius: 4,
    padding: "2px 6px",
    fontFamily: MONO,
    letterSpacing: 0.5,
  },
  rangeLabel: {
    fontSize: 10,
    color: "#475569",
    whiteSpace: "nowrap" as const,
  },
  rangeVal: {
    fontSize: 11,
    color: "#7c9cc0",
    minWidth: 32,
    textAlign: "right" as const,
    fontFamily: MONO,
  },

  // compare
  compareWrap: {
    display: "grid",
    gridTemplateColumns: "1fr 56px 1fr",
    alignItems: "stretch",
    gap: 0,
  },
  compareCard: {
    background: "#080c14",
    border: "1px solid #141928",
    borderRadius: 12,
    overflow: "hidden",
    cursor: "pointer",
  },
  compareTop: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "10px 14px",
    borderBottom: "1px solid #141928",
    background: "#0a0e17",
  },
  compareTitle: {
    fontSize: 10,
    color: "#64748b",
    letterSpacing: 1.5,
    fontFamily: MONO,
    fontWeight: 600,
  },
  compareHint: {
    marginLeft: "auto",
    fontSize: 10,
    color: "#1e293b",
    fontFamily: MONO,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    background: "#334155",
    flexShrink: 0,
  },
  compareImg: {
    width: "100%",
    height: 320,
    objectFit: "contain" as const,
    display: "block",
    background: "#050810",
  },
  comparePh: {
    height: 320,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
  },
  phArrow: {
    fontSize: 28,
    color: "#1a2535",
    marginBottom: 10,
  },
  phText: {
    fontSize: 12,
    color: "#334155",
  },
  phSub: {
    fontSize: 10,
    color: "#1e293b",
    marginTop: 6,
  },
  arrowWrap: {
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  arrow: {
    fontSize: 24,
    color: "#1a2535",
  },
  diffPill: {
    fontSize: 9,
    color: "#4ade80",
    background: "#071a0a",
    border: "1px solid #14451a",
    borderRadius: 6,
    padding: "3px 6px",
    fontFamily: MONO,
    letterSpacing: 0.5,
  },

  // params
  paramBox: {
    background: "#050810",
    borderRadius: 10,
    padding: "12px 16px",
    border: "1px solid #0f1420",
    display: "flex",
    flexWrap: "wrap" as const,
    gap: "4px 28px",
  },
  paramRow: { display: "flex", gap: 8, fontSize: 11 },
  pKey: { color: "#334155", fontFamily: MONO },
  pVal: { color: "#6080a0", fontWeight: 600, fontFamily: MONO },

  // batch
  batchDrop: {
    border: "1.5px dashed #1e2a3f",
    borderRadius: 10,
    padding: "10px 16px",
    cursor: "pointer",
    textAlign: "center" as const,
    marginBottom: 10,
    background: "#080c14",
  },
  batchList: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 4,
    maxHeight: 320,
    overflowY: "auto" as const,
  },
  batchRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    background: "#080c14",
    border: "1px solid #141928",
    borderRadius: 9,
    padding: "8px 12px",
  },
  batchThumb: { width: 36, height: 36, objectFit: "cover" as const, borderRadius: 6, flexShrink: 0 },
  batchName: { fontSize: 12, color: "#7c9cc0", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const },
  batchPend: { fontSize: 10, color: "#334155", marginLeft: "auto", fontFamily: MONO },
};

// ─── VIDEO STYLES ─────────────────────────────────────────────────────────────

const v: Record<string, React.CSSProperties> = {
  grid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 0,
  },
  left: {
    paddingRight: 24,
    borderRight: "1px solid #141928",
  },
  right: {
    paddingLeft: 24,
    display: "flex",
    flexDirection: "column",
  },
  dropzone: {
    border: "1.5px dashed #1e2a3f",
    borderRadius: 11,
    padding: "18px 16px",
    textAlign: "center" as const,
    cursor: "pointer",
    background: "#080c14",
    transition: "border-color .2s",
  },
  dzFilled: {
    border: "1.5px solid #1e3050",
    padding: "12px 16px",
  },
  fileRow: { display: "flex", alignItems: "center", gap: 10 },
  fileSize: { fontSize: 11, color: "#334155" },
  upIcon: { fontSize: 24, color: "#1e293b", marginBottom: 6 },
  upLabel: { fontSize: 12, color: "#475569" },
  warning: {
    fontSize: 11,
    color: "#92731a",
    background: "#110e04",
    border: "1px solid #332900",
    borderRadius: 7,
    padding: "7px 10px",
    marginTop: 8,
    lineHeight: 1.5,
  },
  vidBtn: {
    width: "100%",
    marginTop: 20,
    background: "linear-gradient(180deg, #6d28d9 0%, #5b21b6 100%)",
    boxShadow: "0 1px 0 #ffffff20 inset, 0 4px 12px #6d28d940",
  },
  resHdr: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
    marginTop: 4,
  },
  video: {
    width: "100%",
    borderRadius: 10,
    background: "#050810",
    display: "block",
    marginBottom: 10,
  },
  resHint: { fontSize: 10, color: "#1e293b", lineHeight: 1.6 },
  placeholder: {
    flex: 1,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 240,
    color: "#1e293b",
  },
  phText: { fontSize: 13, color: "#334155" },
  phSub:  { fontSize: 11, color: "#1e293b", marginTop: 8, textAlign: "center" as const },
};
