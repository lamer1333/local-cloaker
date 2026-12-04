/**
 * CloakView — mirrors CloakView-BM5EFN9R.js from camuflageads.com.
 *
 * Flow:
 *   1. detectBotJS() — browser-side fingerprinting before any server call
 *   2. POST /cloak-proxy  → get {destination, mode, bot}
 *      (js_bot=1 appended to query when JS fingerprinting triggered)
 *   3. POST /cloak-track (init)
 *   4. Render destination:
 *      - mode "iframe"  → <iframe src=destination>
 *      - mode "proxy"   → fetch HTML → srcdoc sandbox + __cloakNav handler
 *   5. setInterval ping /cloak-track every 10 s
 *   6. on unload → cloak-track end
 */
import React, { useEffect, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:4001";
const PING_INTERVAL_MS = 10_000;
const WHITE_FALLBACK = "https://example.com";

interface Props {
  tk: string;
  u: string;
  cid: string;
}

type Mode = "iframe" | "proxy";

interface ProxyResponse {
  destination: string;
  mode: Mode;
  bot: boolean;
}

// ── Browser-side bot detection ────────────────────────────────────────────────
// Returns true when signals indicate a headless browser or Meta crawler.
// Runs BEFORE the /cloak-proxy call so bots never reach the offer even if the
// server-side check is misconfigured.
async function detectBotJS(): Promise<boolean> {
  // 1. navigator.webdriver — set by Puppeteer / Playwright / Selenium
  if (navigator.webdriver) return true;

  // 2. Zero or tiny screen — headless default viewport (e.g. 0×0, 1×1)
  if (screen.width < 50 || screen.height < 50) return true;

  // 3. outerWidth + outerHeight both 0 — headless Chrome before paint
  if (window.outerWidth === 0 && window.outerHeight === 0) return true;

  // 4. Chromium UA but no window.chrome — Puppeteer / CDP without stealth
  const isChromiumUA = /chrome|chromium|crios/i.test(navigator.userAgent);
  if (isChromiumUA && !("chrome" in window)) return true;

  // 5. No language preferences — bots often omit navigator.languages
  if (!navigator.languages || navigator.languages.length === 0) return true;

  // 6. Mobile UA without touch support — Meta's mobile crawler fingerprint
  const isMobileUA = /mobile|android|iphone|ipad/i.test(navigator.userAgent);
  if (isMobileUA && navigator.maxTouchPoints === 0) return true;

  // 7. WebGL software renderer — headless GPU fallback (SwiftShader / llvmpipe)
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") ??
      canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info") as {
        UNMASKED_RENDERER_WEBGL: number;
      } | null;
      if (ext) {
        const renderer = gl.getParameter(
          ext.UNMASKED_RENDERER_WEBGL
        ) as string;
        if (
          /swiftshader|llvmpipe|virtualbox|vmware|mesa offscreen/i.test(
            renderer
          )
        ) {
          return true;
        }
      }
    }
  } catch {
    // WebGL unavailable — not conclusive on its own, skip
  }

  return false;
}

export default function CloakView({ tk, u, cid }: Props) {
  const [destination, setDestination] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("iframe");
  const [proxySrc, setProxySrc] = useState<string | null>(null);
  const startTime = useRef(Date.now());
  const pingRef = useRef<number | null>(null);

  // ── Track helper ──────────────────────────────────────────────────────────
  const track = (event: "init" | "ping" | "end") => {
    const duration_seconds = (Date.now() - startTime.current) / 1000;
    navigator.sendBeacon(
      `${API_BASE}/cloak-track`,
      JSON.stringify({
        click_id: cid,
        token: tk,
        event,
        duration_seconds,
        path: window.location.pathname,
      })
    );
  };

  // ── Init: browser fingerprinting → cloak-proxy ───────────────────────────
  useEffect(() => {
    if (!tk || !u) return;

    const run = async () => {
      try {
        const jsBot = await detectBotJS();

        const params = new URLSearchParams({ tk, u, cid });
        if (jsBot) params.set("js_bot", "1");

        const resp = await fetch(`${API_BASE}/cloak-proxy?${params}`, {
          method: "POST",
          headers: { "x-cloak-ua": navigator.userAgent },
        });

        const data: ProxyResponse = await resp.json();

        // Redirect to white page when server OR JS fingerprint says bot
        if (data.bot || jsBot) {
          window.location.replace(data.destination ?? WHITE_FALLBACK);
          return;
        }

        setMode(data.mode ?? "iframe");
        setDestination(data.destination);
        track("init");

        // Start ping timer
        pingRef.current = window.setInterval(
          () => track("ping"),
          PING_INTERVAL_MS
        );
      } catch (err) {
        console.error("cloak-proxy failed:", err);
        // Fallback: show destination directly
        setMode("iframe");
        setDestination(decodeURIComponent(u));
      }
    };

    run();

    return () => {
      if (pingRef.current !== null) clearInterval(pingRef.current);
      track("end");
    };
  }, [tk, u, cid]);

  // ── Proxy mode: fetch destination HTML and sandbox it ─────────────────────
  useEffect(() => {
    if (mode !== "proxy" || !destination) return;

    fetch(destination)
      .then((r) => r.text())
      .then((html) => setProxySrc(html))
      .catch(() => {
        // Fallback to iframe if proxy fetch fails
        setMode("iframe");
      });
  }, [mode, destination]);

  // ── __cloakNav postMessage handler (proxy mode navigation) ───────────────
  useEffect(() => {
    const handler = (evt: MessageEvent) => {
      if (evt.data?.type === "__cloakNav" && evt.data?.url) {
        setDestination(evt.data.url);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  if (!destination) {
    return (
      <div style={{ background: "#fff", width: "100vw", height: "100vh" }} />
    );
  }

  if (mode === "proxy" && proxySrc) {
    return (
      <iframe
        srcDoc={proxySrc}
        sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
        style={fullscreenStyle}
        title="content"
        allow="*"
      />
    );
  }

  // Default: iframe mode
  return (
    <iframe
      src={destination}
      style={fullscreenStyle}
      title="content"
      allow="*"
    />
  );
}

const fullscreenStyle: React.CSSProperties = {
  position: "fixed",
  top: 0,
  left: 0,
  width: "100vw",
  height: "100vh",
  border: "none",
  display: "block",
};
