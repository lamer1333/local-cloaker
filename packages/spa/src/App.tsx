import React, { useState } from "react";
import CloakView from "./CloakView";
import ProcessingTool from "./ProcessingTool";
import Admin from "./Admin";

const IS_DEV = import.meta.env.DEV;

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const isView = window.location.pathname === "/_view";
  const isCover = window.location.pathname === "/cover";
  const isVideo = window.location.pathname === "/video";
  const isAdmin = window.location.pathname === "/admin";

  if (isAdmin) return <Admin />;

  if (isCover || isVideo || window.location.pathname === "/tools") return <ProcessingTool />;

  if (isView) {
    return (
      <CloakView
        tk={params.get("tk") ?? ""}
        u={params.get("u") ?? ""}
        cid={params.get("cid") ?? crypto.randomUUID()}
      />
    );
  }

  // В боевом режиме — чёрный экран (для ботов/скраперов FB)
  // В dev режиме — панель тестирования
  if (!IS_DEV) return null;

  return <DevPanel />;
}

// ─── Dev-панель (только в dev режиме, не попадает в production build) ─────────

function DevPanel() {
  const [tk, setTk]   = useState("test-token-001");
  const [u, setU]     = useState("https://example.com");
  const [cid, setCid] = useState("cid-" + Math.random().toString(36).slice(2, 8));

  const viewUrl = `/_view?tk=${encodeURIComponent(tk)}&u=${encodeURIComponent(u)}&cid=${cid}`;

  return (
    <div style={styles.wrap}>
      <div style={styles.card}>
        <div style={styles.badge}>DEV MODE</div>
        <h2 style={styles.title}>local-cloaker SPA</h2>
        <p style={styles.sub}>Корневой маршрут / показывает чёрный экран в production.<br />Контент рендерится только на /_view с параметрами.</p>

        <div style={styles.form}>
          <label style={styles.label}>Token (tk)</label>
          <input style={styles.input} value={tk} onChange={e => setTk(e.target.value)} placeholder="токен правила из БД" />

          <label style={styles.label}>Black URL (u)</label>
          <input style={styles.input} value={u} onChange={e => setU(e.target.value)} placeholder="https://..." />

          <label style={styles.label}>Click ID (cid)</label>
          <input style={styles.input} value={cid} onChange={e => setCid(e.target.value)} placeholder="uuid" />
        </div>

        <a style={styles.btn} href={viewUrl} target="_blank" rel="noreferrer">
          Открыть /_view →
        </a>

        <div style={styles.urlBox}>
          <code style={styles.code}>{viewUrl}</code>
        </div>

        <a style={{ ...styles.btn, background: "#0f2a1a", marginBottom: 10 }} href="/admin" target="_blank" rel="noreferrer">
          ⚙️ Admin Panel →
        </a>

        <a style={{ ...styles.btn, background: "#1a1030", marginBottom: 10 }} href="/tools" target="_blank" rel="noreferrer">
          🖼 Cover &amp; Video Tool →
        </a>

        <div style={styles.ports}>
          <span>redirect-server: <a style={styles.link} href="http://localhost:4000/health" target="_blank">:4000</a></span>
          <span>cloak-api: <a style={styles.link} href="http://localhost:4001/health" target="_blank">:4001</a></span>
          <span>video-pipeline: <a style={styles.link} href="http://localhost:4002/health" target="_blank">:4002</a></span>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    minHeight: "100vh",
    background: "#0a0a0a",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: "'SF Mono', 'Fira Code', monospace",
    color: "#e0e0e0",
  },
  card: {
    background: "#141414",
    border: "1px solid #2a2a2a",
    borderRadius: 12,
    padding: "32px 36px",
    width: 520,
    maxWidth: "90vw",
  },
  badge: {
    display: "inline-block",
    background: "#1a3a1a",
    color: "#4ade80",
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: 1.5,
    padding: "3px 10px",
    borderRadius: 4,
    marginBottom: 16,
  },
  title: {
    margin: "0 0 6px",
    fontSize: 20,
    fontWeight: 600,
    color: "#fff",
  },
  sub: {
    margin: "0 0 24px",
    fontSize: 13,
    color: "#666",
    lineHeight: 1.6,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    marginBottom: 20,
  },
  label: {
    fontSize: 11,
    color: "#555",
    letterSpacing: 0.5,
    marginBottom: -8,
  },
  input: {
    background: "#0d0d0d",
    border: "1px solid #2a2a2a",
    borderRadius: 6,
    padding: "9px 12px",
    color: "#e0e0e0",
    fontSize: 13,
    outline: "none",
  },
  btn: {
    display: "block",
    background: "#1d4ed8",
    color: "#fff",
    textDecoration: "none",
    textAlign: "center",
    padding: "10px 0",
    borderRadius: 7,
    fontSize: 14,
    fontWeight: 600,
    marginBottom: 16,
  },
  urlBox: {
    background: "#0d0d0d",
    border: "1px solid #1f1f1f",
    borderRadius: 6,
    padding: "10px 12px",
    marginBottom: 20,
    wordBreak: "break-all",
  },
  code: {
    fontSize: 11,
    color: "#888",
    fontFamily: "inherit",
  },
  ports: {
    display: "flex",
    gap: 16,
    fontSize: 12,
    color: "#444",
    flexWrap: "wrap",
  },
  link: {
    color: "#555",
    textDecoration: "none",
  },
};
