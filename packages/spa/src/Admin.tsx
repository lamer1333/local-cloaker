import React, { useState, useEffect, useCallback } from "react";

const API: string = import.meta.env.VITE_REDIRECT_BASE ?? "http://localhost:4000";

// ── Types ─────────────────────────────────────────────────────────────────────

interface WeightedURL { url: string; weight: number }

interface Rule {
  token: string;
  name: string;
  version: 1 | 2;
  white_urls: WeightedURL[];
  black_urls: WeightedURL[];
  countries: string[] | null;
  devices: string[] | null;
  sources: string[] | null;
  delivery: "302" | "serve";
  c_required: boolean;
  created_at: number;
}

interface RuleStats {
  token: string;
  total: number;
  bots: number;
  humans: number;
  bot_reasons: Record<string, number>;
  last_hit_ts: number | null;
}

interface GlobalStats {
  total: number;
  bots: number;
  humans: number;
  top_tokens: { token: string; cnt: number }[];
  recent_hits: {
    token: string;
    click_id: string | null;
    is_bot: boolean;
    bot_reason: string;
    ip: string;
    ua: string;
    routed_to: string;
    ts: number;
  }[];
}

type Page = "dashboard" | "rules" | "edit";

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(ts: number) {
  return new Date(ts * 1000).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function fmtPct(a: number, b: number) {
  if (!b) return "—";
  return Math.round((a / b) * 100) + "%";
}

function truncate(s: string, n = 40) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function genToken() {
  return Math.random().toString(36).slice(2, 10) + "-" + Math.random().toString(36).slice(2, 6);
}

// ── Blank rule ────────────────────────────────────────────────────────────────

function blankRule(): Omit<Rule, "created_at"> {
  return {
    token: genToken(),
    name: "",
    version: 2,
    white_urls: [{ url: "", weight: 100 }],
    black_urls: [{ url: "", weight: 100 }],
    countries: null,
    devices: null,
    sources: null,
    delivery: "302",
    c_required: true,
  };
}

// ── Main component ────────────────────────────────────────────────────────────

export default function Admin() {
  const [page, setPage] = useState<Page>("dashboard");
  const [rules, setRules] = useState<Rule[]>([]);
  const [stats, setStats] = useState<GlobalStats | null>(null);
  const [editRule, setEditRule] = useState<Omit<Rule, "created_at"> | null>(null);
  const [ruleStats, setRuleStats] = useState<Record<string, RuleStats>>({});
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const showToast = (msg: string, ok = true) => {
    setToast({ msg, ok });
    setTimeout(() => setToast(null), 2800);
  };

  const fetchRules = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${API}/admin/rules`);
      setRules(await r.json());
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchStats = useCallback(async () => {
    const r = await fetch(`${API}/admin/stats`);
    setStats(await r.json());
  }, []);

  const fetchRuleStats = useCallback(async (token: string) => {
    const r = await fetch(`${API}/admin/stats/${token}`);
    const data = await r.json();
    setRuleStats((prev) => ({ ...prev, [token]: data }));
  }, []);

  useEffect(() => {
    fetchRules();
    fetchStats();
  }, [fetchRules, fetchStats]);

  useEffect(() => {
    if (page === "rules") rules.forEach((r) => fetchRuleStats(r.token));
  }, [page, rules, fetchRuleStats]);

  const handleDelete = async (token: string) => {
    if (!confirm(`Удалить правило "${token}"?`)) return;
    await fetch(`${API}/admin/rules/${token}`, { method: "DELETE" });
    showToast("Правило удалено");
    fetchRules();
    fetchStats();
  };

  const handleSave = async (rule: Omit<Rule, "created_at">) => {
    const r = await fetch(`${API}/admin/rules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rule),
    });
    if (r.ok) {
      showToast("Сохранено ✓");
      setPage("rules");
      fetchRules();
      fetchStats();
    } else {
      const err = await r.json();
      showToast(err.error ?? "Ошибка", false);
    }
  };

  const openEdit = (rule?: Rule) => {
    setEditRule(rule ? { ...rule } : blankRule());
    setPage("edit");
  };

  return (
    <div style={s.root}>
      {/* Sidebar */}
      <nav style={s.sidebar}>
        <div style={s.logo}>⚫ Cloaker</div>
        <NavItem label="Dashboard" icon="📊" active={page === "dashboard"} onClick={() => setPage("dashboard")} />
        <NavItem label="Правила" icon="🔗" active={page === "rules" || page === "edit"} onClick={() => setPage("rules")} />
        <div style={s.sidebarBottom}>
          <a style={s.sideLink} href="/tools" target="_blank" rel="noreferrer">🛠 Video Tools</a>
          <a style={s.sideLink} href={`${API}/health`} target="_blank" rel="noreferrer">🩺 API health</a>
        </div>
      </nav>

      {/* Content */}
      <main style={s.main}>
        {page === "dashboard" && stats && (
          <Dashboard stats={stats} rulesCount={rules.length} onGoRules={() => setPage("rules")} />
        )}
        {page === "rules" && (
          <RulesPage
            rules={rules}
            ruleStats={ruleStats}
            loading={loading}
            onNew={() => openEdit()}
            onEdit={openEdit}
            onDelete={handleDelete}
            onRefresh={fetchRules}
          />
        )}
        {page === "edit" && editRule && (
          <EditPage
            rule={editRule}
            isNew={!rules.find((r) => r.token === editRule.token)}
            onChange={setEditRule}
            onSave={handleSave}
            onCancel={() => setPage("rules")}
          />
        )}
      </main>

      {/* Toast */}
      {toast && (
        <div style={{ ...s.toast, background: toast.ok ? "#16a34a" : "#dc2626" }}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ── NavItem ───────────────────────────────────────────────────────────────────

function NavItem({ label, icon, active, onClick }: { label: string; icon: string; active: boolean; onClick: () => void }) {
  return (
    <button style={{ ...s.navItem, ...(active ? s.navItemActive : {}) }} onClick={onClick}>
      <span style={{ marginRight: 8 }}>{icon}</span>{label}
    </button>
  );
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

function Dashboard({ stats, rulesCount, onGoRules }: { stats: GlobalStats; rulesCount: number; onGoRules: () => void }) {
  const botPct = stats.total ? Math.round((stats.bots / stats.total) * 100) : 0;
  const humanPct = stats.total ? Math.round((stats.humans / stats.total) * 100) : 0;

  return (
    <div>
      <h1 style={s.pageTitle}>Dashboard</h1>

      <div style={s.statRow}>
        <StatCard label="Всего хитов" value={stats.total} sub="за всё время" />
        <StatCard label="Боты" value={`${stats.bots} (${botPct}%)`} sub="отфильтровано" color="#f59e0b" />
        <StatCard label="Люди" value={`${stats.humans} (${humanPct}%)`} sub="дошли до оффера" color="#34d399" />
        <StatCard label="Правил" value={rulesCount} sub={<button style={s.linkBtn} onClick={onGoRules}>управлять →</button>} />
      </div>

      {stats.top_tokens.length > 0 && (
        <section style={s.section}>
          <h2 style={s.sectionTitle}>Топ токенов</h2>
          <table style={s.table}>
            <thead>
              <tr>
                <Th>Токен</Th><Th>Хитов</Th>
              </tr>
            </thead>
            <tbody>
              {stats.top_tokens.map((t) => (
                <tr key={t.token} style={s.tr}>
                  <Td><code style={s.code}>{t.token}</code></Td>
                  <Td>{t.cnt}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {stats.recent_hits.length > 0 && (
        <section style={s.section}>
          <h2 style={s.sectionTitle}>Последние хиты</h2>
          <table style={s.table}>
            <thead>
              <tr>
                <Th>Время</Th><Th>Токен</Th><Th>Тип</Th><Th>Причина</Th><Th>IP</Th><Th>Роут</Th>
              </tr>
            </thead>
            <tbody>
              {stats.recent_hits.map((h, i) => (
                <tr key={i} style={s.tr}>
                  <Td>{fmtDate(h.ts)}</Td>
                  <Td><code style={s.code}>{h.token}</code></Td>
                  <Td>
                    <span style={{ ...s.badge, background: h.is_bot ? "#7f1d1d" : "#14532d", color: h.is_bot ? "#fca5a5" : "#86efac" }}>
                      {h.is_bot ? "BOT" : "HUMAN"}
                    </span>
                  </Td>
                  <Td style={{ color: "#94a3b8" }}>{h.bot_reason}</Td>
                  <Td style={{ color: "#94a3b8" }}>{h.ip}</Td>
                  <Td style={{ color: "#94a3b8" }}>{truncate(h.routed_to)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {stats.total === 0 && (
        <div style={s.empty}>
          Хитов пока нет. Создай правило и протестируй ссылку <code style={s.code}>/r/:token</code>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, sub, color }: { label: string; value: React.ReactNode; sub: React.ReactNode; color?: string }) {
  return (
    <div style={s.statCard}>
      <div style={{ ...s.statValue, color: color ?? "#f1f5f9" }}>{value}</div>
      <div style={s.statLabel}>{label}</div>
      <div style={s.statSub}>{sub}</div>
    </div>
  );
}

// ── Rules page ────────────────────────────────────────────────────────────────

function RulesPage({
  rules, ruleStats, loading, onNew, onEdit, onDelete, onRefresh
}: {
  rules: Rule[];
  ruleStats: Record<string, RuleStats>;
  loading: boolean;
  onNew: () => void;
  onEdit: (r: Rule) => void;
  onDelete: (t: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 24 }}>
        <h1 style={{ ...s.pageTitle, margin: 0 }}>Правила</h1>
        <button style={s.btnPrimary} onClick={onNew}>+ Новое правило</button>
        <button style={s.btnGhost} onClick={onRefresh} title="Обновить">↻</button>
      </div>

      {loading && <div style={s.empty}>Загрузка…</div>}

      {!loading && rules.length === 0 && (
        <div style={s.empty}>
          Правил нет. <button style={s.linkBtn} onClick={onNew}>Создать первое →</button>
        </div>
      )}

      {rules.length > 0 && (
        <table style={s.table}>
          <thead>
            <tr>
              <Th>Токен</Th><Th>Имя</Th><Th>Ver</Th><Th>Delivery</Th>
              <Th>Всего</Th><Th>Боты</Th><Th>Люди</Th>
              <Th>Последний хит</Th><Th>Создан</Th><Th></Th>
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => {
              const st = ruleStats[rule.token];
              return (
                <tr key={rule.token} style={s.tr}>
                  <Td>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <code style={s.code}>{rule.token}</code>
                      <CopyBtn text={`${API}/r/${rule.token}`} />
                    </div>
                  </Td>
                  <Td>{rule.name}</Td>
                  <Td>
                    <span style={{ ...s.badge, background: rule.version === 2 ? "#1e3a5f" : "#2d1f47", color: rule.version === 2 ? "#93c5fd" : "#c4b5fd" }}>
                      v{rule.version}
                    </span>
                  </Td>
                  <Td><span style={s.chip}>{rule.delivery}</span></Td>
                  <Td>{st?.total ?? "—"}</Td>
                  <Td style={{ color: "#fca5a5" }}>{st ? `${st.bots} (${fmtPct(st.bots, st.total)})` : "—"}</Td>
                  <Td style={{ color: "#86efac" }}>{st ? `${st.humans} (${fmtPct(st.humans, st.total)})` : "—"}</Td>
                  <Td style={{ color: "#94a3b8", fontSize: 12 }}>{st?.last_hit_ts ? fmtDate(st.last_hit_ts) : "—"}</Td>
                  <Td style={{ color: "#64748b", fontSize: 12 }}>{fmtDate(rule.created_at)}</Td>
                  <Td>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button style={s.iconBtn} onClick={() => onEdit(rule)} title="Редактировать">✏️</button>
                      <button style={{ ...s.iconBtn, color: "#ef4444" }} onClick={() => onDelete(rule.token)} title="Удалить">🗑</button>
                    </div>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button style={s.copyBtn} onClick={copy} title={text}>
      {copied ? "✓" : "⎘"}
    </button>
  );
}

// ── Edit page ─────────────────────────────────────────────────────────────────

function EditPage({
  rule, isNew, onChange, onSave, onCancel
}: {
  rule: Omit<Rule, "created_at">;
  isNew: boolean;
  onChange: (r: Omit<Rule, "created_at">) => void;
  onSave: (r: Omit<Rule, "created_at">) => void;
  onCancel: () => void;
}) {
  const set = <K extends keyof typeof rule>(key: K, val: typeof rule[K]) =>
    onChange({ ...rule, [key]: val });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Validation
    const allUrls = [...rule.white_urls, ...rule.black_urls];
    if (allUrls.some((u) => !u.url.trim())) {
      alert("Заполни все URL");
      return;
    }
    onSave(rule);
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 28 }}>
        <button style={s.btnGhost} onClick={onCancel}>← Назад</button>
        <h1 style={{ ...s.pageTitle, margin: 0 }}>{isNew ? "Новое правило" : `Редактировать: ${rule.token}`}</h1>
      </div>

      <form onSubmit={handleSubmit} style={s.form}>
        {/* Basic */}
        <section style={s.formSection}>
          <h3 style={s.formSectionTitle}>Основное</h3>
          <div style={s.fieldRow}>
            <Field label="Имя" required>
              <input style={s.input} value={rule.name} onChange={(e) => set("name", e.target.value)} placeholder="Кампания FB #1" required />
            </Field>
            <Field label="Токен">
              <div style={{ display: "flex", gap: 6 }}>
                <input style={{ ...s.input, flex: 1, fontFamily: "monospace" }} value={rule.token} onChange={(e) => set("token", e.target.value)} required />
                <button type="button" style={s.btnGhost} onClick={() => set("token", genToken())}>♻</button>
              </div>
              <div style={s.fieldHint}>Итоговая ссылка: <code style={s.code}>{API}/r/{rule.token}</code></div>
            </Field>
          </div>
          <div style={s.fieldRow}>
            <Field label="Версия">
              <SegmentControl
                options={[{ value: "1", label: "V1 — базовый" }, { value: "2", label: "V2 — требует ?c=" }]}
                value={String(rule.version)}
                onChange={(v) => set("version", Number(v) as 1 | 2)}
              />
            </Field>
            <Field label="Delivery">
              <SegmentControl
                options={[{ value: "302", label: "302 Redirect" }, { value: "serve", label: "Proxy serve" }]}
                value={rule.delivery}
                onChange={(v) => set("delivery", v as "302" | "serve")}
              />
            </Field>
            <Field label="Требовать ?c=">
              <SegmentControl
                options={[{ value: "true", label: "Да" }, { value: "false", label: "Нет" }]}
                value={String(rule.c_required)}
                onChange={(v) => set("c_required", v === "true")}
              />
            </Field>
          </div>
        </section>

        {/* White URLs */}
        <section style={s.formSection}>
          <h3 style={s.formSectionTitle}>
            White URLs <span style={s.sectionHint}>(для ботов / FB-модераторов)</span>
          </h3>
          <URLList urls={rule.white_urls} onChange={(urls) => set("white_urls", urls)} />
        </section>

        {/* Black URLs */}
        <section style={s.formSection}>
          <h3 style={s.formSectionTitle}>
            Black URLs <span style={s.sectionHint}>(офферы для реальных людей)</span>
          </h3>
          <URLList urls={rule.black_urls} onChange={(urls) => set("black_urls", urls)} />
        </section>

        <div style={{ display: "flex", gap: 10 }}>
          <button type="submit" style={s.btnPrimary}>{isNew ? "Создать правило" : "Сохранить"}</button>
          <button type="button" style={s.btnGhost} onClick={onCancel}>Отмена</button>
        </div>
      </form>
    </div>
  );
}

function URLList({ urls, onChange }: { urls: WeightedURL[]; onChange: (u: WeightedURL[]) => void }) {
  const update = (i: number, patch: Partial<WeightedURL>) => {
    const next = urls.map((u, idx) => idx === i ? { ...u, ...patch } : u);
    onChange(next);
  };
  const add = () => {
    const usedWeight = urls.reduce((s, u) => s + u.weight, 0);
    const rem = Math.max(0, 100 - usedWeight);
    onChange([...urls, { url: "", weight: rem }]);
  };
  const remove = (i: number) => onChange(urls.filter((_, idx) => idx !== i));

  const totalWeight = urls.reduce((s, u) => s + u.weight, 0);

  return (
    <div>
      {urls.map((u, i) => (
        <div key={i} style={s.urlRow}>
          <input
            style={{ ...s.input, flex: 1 }}
            value={u.url}
            onChange={(e) => update(i, { url: e.target.value })}
            placeholder="https://example.com"
          />
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <input
              style={{ ...s.input, width: 72, textAlign: "center" }}
              type="number"
              min={1}
              max={100}
              value={u.weight}
              onChange={(e) => update(i, { weight: Number(e.target.value) })}
            />
            <span style={{ color: "#64748b", fontSize: 12 }}>%</span>
          </div>
          {urls.length > 1 && (
            <button type="button" style={{ ...s.iconBtn, color: "#ef4444" }} onClick={() => remove(i)}>✕</button>
          )}
        </div>
      ))}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 8 }}>
        <button type="button" style={s.btnGhost} onClick={add}>+ Добавить URL</button>
        <span style={{ fontSize: 12, color: totalWeight === 100 ? "#34d399" : "#f59e0b" }}>
          Сумма весов: {totalWeight}% {totalWeight !== 100 && "(должно быть 100)"}
        </span>
      </div>
    </div>
  );
}

function SegmentControl({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div style={s.segment}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          style={{ ...s.segBtn, ...(value === o.value ? s.segBtnActive : {}) }}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div style={s.field}>
      <label style={s.label}>{label}{required && <span style={{ color: "#ef4444" }}> *</span>}</label>
      {children}
    </div>
  );
}

// ── Table helpers ─────────────────────────────────────────────────────────────

function Th({ children }: { children?: React.ReactNode }) {
  return <th style={s.th}>{children ?? null}</th>;
}

function Td({ children, style }: { children?: React.ReactNode; style?: React.CSSProperties }) {
  return <td style={{ ...s.td, ...style }}>{children ?? null}</td>;
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s: Record<string, React.CSSProperties> = {
  root: {
    display: "flex",
    minHeight: "100vh",
    background: "#0f172a",
    color: "#e2e8f0",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    fontSize: 14,
  },
  sidebar: {
    width: 220,
    minHeight: "100vh",
    background: "#1e293b",
    borderRight: "1px solid #334155",
    display: "flex",
    flexDirection: "column",
    padding: "24px 0",
    flexShrink: 0,
  },
  logo: {
    padding: "0 20px 24px",
    fontSize: 18,
    fontWeight: 700,
    letterSpacing: "-0.5px",
    color: "#f8fafc",
    borderBottom: "1px solid #334155",
    marginBottom: 12,
  },
  navItem: {
    display: "flex",
    alignItems: "center",
    padding: "10px 20px",
    background: "transparent",
    border: "none",
    color: "#94a3b8",
    cursor: "pointer",
    width: "100%",
    textAlign: "left",
    fontSize: 14,
    borderRadius: 0,
    transition: "color 0.15s",
  },
  navItemActive: {
    color: "#f8fafc",
    background: "#0f172a",
    borderLeft: "3px solid #3b82f6",
  },
  sidebarBottom: {
    marginTop: "auto",
    padding: "0 20px",
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  sideLink: {
    color: "#64748b",
    textDecoration: "none",
    fontSize: 12,
  },
  main: {
    flex: 1,
    padding: "32px 40px",
    maxWidth: 1200,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: 700,
    color: "#f8fafc",
    margin: "0 0 24px",
  },
  statRow: {
    display: "flex",
    gap: 16,
    marginBottom: 32,
    flexWrap: "wrap",
  },
  statCard: {
    flex: "1 1 180px",
    background: "#1e293b",
    border: "1px solid #334155",
    borderRadius: 10,
    padding: "20px 24px",
  },
  statValue: {
    fontSize: 28,
    fontWeight: 700,
    lineHeight: 1.2,
  },
  statLabel: {
    color: "#94a3b8",
    fontSize: 12,
    marginTop: 4,
  },
  statSub: {
    color: "#64748b",
    fontSize: 11,
    marginTop: 4,
  },
  section: {
    marginBottom: 32,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: 600,
    color: "#cbd5e1",
    margin: "0 0 12px",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    background: "#1e293b",
    borderRadius: 10,
    overflow: "hidden",
    border: "1px solid #334155",
  },
  th: {
    padding: "10px 14px",
    textAlign: "left",
    fontSize: 11,
    fontWeight: 600,
    color: "#64748b",
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    background: "#0f172a",
    borderBottom: "1px solid #334155",
    whiteSpace: "nowrap",
  },
  td: {
    padding: "10px 14px",
    borderBottom: "1px solid #1e293b",
    color: "#cbd5e1",
    verticalAlign: "middle",
  },
  tr: {
    transition: "background 0.1s",
  },
  badge: {
    display: "inline-block",
    padding: "2px 8px",
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: "0.05em",
  },
  chip: {
    display: "inline-block",
    padding: "2px 7px",
    borderRadius: 4,
    fontSize: 11,
    background: "#334155",
    color: "#94a3b8",
  },
  code: {
    fontFamily: "monospace",
    fontSize: 12,
    color: "#93c5fd",
    background: "#1e3a5f",
    padding: "1px 5px",
    borderRadius: 3,
  },
  empty: {
    color: "#64748b",
    textAlign: "center",
    padding: "60px 0",
    fontSize: 15,
  },
  linkBtn: {
    background: "none",
    border: "none",
    color: "#3b82f6",
    cursor: "pointer",
    fontSize: "inherit",
    padding: 0,
  },
  iconBtn: {
    background: "transparent",
    border: "1px solid #334155",
    borderRadius: 6,
    padding: "4px 8px",
    cursor: "pointer",
    color: "#94a3b8",
    fontSize: 13,
  },
  copyBtn: {
    background: "transparent",
    border: "none",
    cursor: "pointer",
    color: "#64748b",
    fontSize: 11,
    padding: "0 2px",
  },
  btnPrimary: {
    background: "#3b82f6",
    color: "#fff",
    border: "none",
    borderRadius: 7,
    padding: "9px 18px",
    fontWeight: 600,
    fontSize: 14,
    cursor: "pointer",
  },
  btnGhost: {
    background: "transparent",
    color: "#94a3b8",
    border: "1px solid #334155",
    borderRadius: 7,
    padding: "9px 14px",
    fontSize: 14,
    cursor: "pointer",
  },
  toast: {
    position: "fixed",
    bottom: 24,
    right: 24,
    padding: "12px 20px",
    borderRadius: 8,
    color: "#fff",
    fontWeight: 500,
    fontSize: 14,
    boxShadow: "0 4px 20px rgba(0,0,0,0.5)",
    zIndex: 1000,
  },
  form: {
    maxWidth: 820,
  },
  formSection: {
    background: "#1e293b",
    border: "1px solid #334155",
    borderRadius: 10,
    padding: 24,
    marginBottom: 20,
  },
  formSectionTitle: {
    fontSize: 14,
    fontWeight: 600,
    color: "#f1f5f9",
    margin: "0 0 16px",
  },
  sectionHint: {
    color: "#64748b",
    fontWeight: 400,
    fontSize: 12,
  },
  fieldRow: {
    display: "flex",
    gap: 16,
    flexWrap: "wrap",
    marginBottom: 12,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    flex: "1 1 220px",
    minWidth: 0,
  },
  label: {
    fontSize: 12,
    fontWeight: 500,
    color: "#94a3b8",
    textTransform: "uppercase",
    letterSpacing: "0.05em",
  },
  fieldHint: {
    fontSize: 11,
    color: "#64748b",
    marginTop: 4,
  },
  input: {
    background: "#0f172a",
    border: "1px solid #334155",
    borderRadius: 7,
    padding: "9px 12px",
    color: "#f1f5f9",
    fontSize: 14,
    outline: "none",
    width: "100%",
    boxSizing: "border-box",
  },
  urlRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  segment: {
    display: "flex",
    background: "#0f172a",
    border: "1px solid #334155",
    borderRadius: 7,
    overflow: "hidden",
    width: "fit-content",
  },
  segBtn: {
    padding: "8px 14px",
    background: "transparent",
    border: "none",
    color: "#64748b",
    cursor: "pointer",
    fontSize: 13,
    whiteSpace: "nowrap",
  },
  segBtnActive: {
    background: "#3b82f6",
    color: "#fff",
    fontWeight: 600,
  },
};
