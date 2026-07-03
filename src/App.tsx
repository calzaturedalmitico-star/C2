import { useState, useEffect, useCallback, useMemo, useRef } from "react";

// ── Black-Scholes (European Put) + Delta con Tipi espliciti ────────────────────────
function normCDF(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const q = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  return x >= 0 ? 1 - q * p : q * p;
}

function bsPut(S: number, K: number, T: number, sig: number, r: number = 0.05): number {
  if (T <= 0) return Math.max(K - S, 0);
  if (sig <= 0.001) return Math.max(K - S, 0) * Math.exp(-r * T);
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + sig * sig / 2) * T) / (sig * sq);
  const d2 = d1 - sig * sq;
  return K * Math.exp(-r * T) * normCDF(-d2) - S * normCDF(-d1);
}

function bsPutDelta(S: number, K: number, T: number, sig: number, r: number = 0.05): number {
  if (T <= 0) return S < K ? -1 : 0;
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + sig * sig / 2) * T) / (sig * sq);
  return normCDF(d1) - 1;
}

// ── Fallback snapshot ─────────────────────────────────────────
const FALLBACK = {
  index: 63399.68, future: 63399.68, eurUsd: 1.1422, ts: null,
  rows: [
    { K: 30000, ask: 590.79, iv: 0.695 },
    { K: 35000, ask: 870.63, iv: 0.629 },
    { K: 40000, ask: 1274.84, iv: 0.571 },
    { K: 45000, ask: 1896.73, iv: 0.526 },
    { K: 50000, ask: 2829.55, iv: 0.491 },
    { K: 54000, ask: 3917.48, iv: 0.472 },
    { K: 55000, ask: 4197.69, iv: 0.465 },
    { K: 56000, ask: 4539.66, iv: 0.461 },
    { K: 58000, ask: 5285.98, iv: 0.454 },
    { K: 60000, ask: 6032.24, iv: 0.443 },
    { K: 62000, ask: 6996.15, iv: 0.441 },
    { K: 64000, ask: 7791.05, iv: 0.435 },
  ],
};

const EXPIRY_LABEL = "25DEC26";
const EXPIRY_DATE  = new Date("2026-12-25T08:00:00Z");
const OCT5_DATE    = new Date("2026-10-05T00:00:00Z");
const T_SELL       = 81 / 365;
const SCENARIOS_EXP = [55000, 52000, 50000, 48000, 45000, 42000, 40000];
const EUR_BUDGET   = 10000;

const DERIBIT = "https://www.deribit.com/api/v2/public";
const FX_URL  = "https://api.frankfurter.app/latest?from=EUR&to=USD";

const PRESETS = [
  { label: "Stallo", btc: 55000, iv: 65,  desc: "BTC $55K — IV +50% vs oggi" },
  { label: "Base",   btc: 50000, iv: 82,  desc: "BTC $50K — IV ×1.9, media storica" },
  { label: "Bear",   btc: 45000, iv: 96,  desc: "BTC $45K — crash moderato" },
  { label: "Crash",  btc: 40000, iv: 108, desc: "BTC $40K — dump tipo FTX" },
];

const HIST = [
  { date: "Nov 2018", price: "$3.2K",  iv: "~100%", mult: "×1.8", note: "Bear market 2018" },
  { date: "Mar 2020", price: "$3.8K",  iv: "~145%", mult: "×2.5", note: "COVID crash" },
  { date: "Giu 2022", price: "$17.6K", iv: "~85%",  mult: "×1.7", note: "Crollo Luna/UST" },
  { date: "Nov 2022", price: "$15.6K", iv: "~110%", mult: "×2.1", note: "Crollo FTX" },
  { date: "Set 2023", price: "$24.9K", iv: "~72%",  mult: "×1.5", note: "Correzione FED" },
];

async function fetchJSON(url: string, ms: number = 9000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status + " su " + url.split("/")[2]);
    return await res.json();
  } finally { 
    clearTimeout(id); 
  }
}

async function loadLive() {
  const idxRes = await fetchJSON(`${DERIBIT}/get_index_price?index_name=btc_usd`);
  const index = idxRes?.result?.index_price;
  if (!index) throw new Error("Indice BTC non disponibile");

  const chainRes = await fetchJSON(`${DERIBIT}/get_book_summary_by_currency?currency=BTC&kind=option`, 12000);
  const list = chainRes?.result;
  if (!Array.isArray(list) || !list.length) throw new Error("Catena opzioni vuota");

  const puts = list.filter((o: any) => {
    const n = o.instrument_name || "";
    return n.includes(`-${EXPIRY_LABEL}-`) && n.endsWith("-P");
  });

  let future = index;
  const rows = puts.map((o: any) => {
    const parts = o.instrument_name.split("-");
    const K = parseInt(parts[2], 10);
    const under = o.underlying_price || index;
    if (under) future = under;
    const askB  = (o.ask_price && o.ask_price > 0) ? o.ask_price : (o.mark_price || 0);
    const markB = o.mark_price || 0;
    return {
      K,
      ask: askB * under,
      mark: markB * under,
      iv: (o.mark_iv ?? 50) / 100,
      hasRealAsk: !!(o.ask_price && o.ask_price > 0),
    };
  }).filter(r => Number.isFinite(r.K) && r.K >= 20000 && r.ask > 0)
    .filter(r => r.K >= index * 0.45 && r.K <= index * 1.08)
    .sort((a: any, b: any) => a.K - b.K);

  let eurUsd = null;
  try {
    const fx = await fetchJSON(FX_URL, 5000);
    if (fx?.rates?.USD) eurUsd = fx.rates.USD;
  } catch (e) {}

  return { index, future, rows, eurUsd, ts: new Date() };
}

const $f   = (n: number) => Math.abs(Math.round(n)).toLocaleString("en-US");
const pS   = (n: number, r: number) => `${n >= 0 ? "+" : "-"}€${$f(n / r)}`;
const pSU  = (n: number) => `${n >= 0 ? "+" : "-"}$${$f(n)}`;
const pct  = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(0)}%`;
const kS   = (n: number) => `$${(n / 1000).toFixed(1).replace(".0", "")}K`;
const col  = (n: number) => n > 500 ? "#00DDA0" : n > 0 ? "#55BB88" : "#FF4060";
const bg   = (n: number) => n > 0 ? "#00DDA012" : "#FF305010";
const chip = (n: number) => ({ display: "inline-block", padding: "2px 8px", borderRadius: 3, fontSize: 10, fontWeight: 800, fontFamily: "monospace", background: bg(n), color: col(n) });

export default function App() {
  const [tab, setTab] = useState(1);
  const [btcSim, setBtcSim] = useState(50000);
  const [ivP, setIvP] = useState(82);
  const [eurOverride, setEurOverride] = useState<number | null>(null);
  const [live, setLive] = useState<any>(null);       
  const [status, setStatus] = useState("loading");
  const [, setErrMsg] = useState(""); 
  const [auto, setAuto] = useState(true);
  const everLoaded = useRef(false);

  // -- Modal State per Dettagli Live Deribit --
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedK, setSelectedK] = useState<number | null>(null);
  const [tickerData, setTickerData] = useState<any>(null);
  const [loadingTicker, setLoadingTicker] = useState(false);

  const refresh = useCallback(async () => {
    // FIX APPLICATO QUI: rimosso prev non utilizzato
    setStatus(everLoaded.current ? "refreshing" : "loading");
    try {
      const data = await loadLive();
      setLive(data);
      everLoaded.current = true;
      setStatus("live");
      setErrMsg("");
    } catch (e: any) {
      setErrMsg(e?.message || "Errore di rete");
      setStatus(everLoaded.current ? "stale" : "error");
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(refresh, 30000);
    return () => clearInterval(id);
  }, [auto, refresh]);

  const openOptionDetails = async (K: number) => {
    setSelectedK(K);
    setModalOpen(true);
    setTickerData(null);
    setLoadingTicker(true);
    try {
      const instName = `BTC-${EXPIRY_LABEL}-${K}-P`;
      const res = await fetchJSON(`${DERIBIT}/ticker?instrument_name=${instName}`, 5000);
      setTickerData(res.result);
    } catch (e) {
      console.error(e);
    }
    setLoadingTicker(false);
  };

  const closeModal = () => {
    setModalOpen(false);
    setSelectedK(null);
    setTickerData(null);
  };

  const haveLive   = !!live;
  const BTC_FUT    = haveLive ? live.future : FALLBACK.future;
  const BTC_IDX    = haveLive ? live.index  : FALLBACK.index;
  const rawRows    = haveLive ? live.rows   : FALLBACK.rows;
  const liveEurUsd = haveLive ? live.eurUsd : null;
  const eurRate    = eurOverride ?? liveEurUsd ?? FALLBACK.eurUsd;
  const bud        = EUR_BUDGET * eurRate;

  const now = new Date();
  const daysToExpiry = Math.max(0, Math.round((EXPIRY_DATE.getTime() - now.getTime()) / 86400000));
  const daysToOct5   = Math.round((OCT5_DATE.getTime() - now.getTime()) / 86400000);
  const T_today = Math.max(daysToExpiry / 365, 0.0005);

  const rows = useMemo(() => rawRows.map((o: any) => {
    const n    = bud / o.ask; 
    const cost = bud;       
    const be   = o.K - o.ask;
    const delta= bsPutDelta(BTC_FUT, o.K, T_today, o.iv);
    const expPnl = SCENARIOS_EXP.map(s => Math.max(o.K - s, 0) * n - cost);
    const v1   = bsPut(btcSim, o.K, T_SELL, ivP / 100);
    const tot  = v1 * n;
    const pnl  = tot - cost;
    const r    = cost > 0 ? (pnl / cost) * 100 : -100;
    return { ...o, n, cost, be, delta, expPnl, v1, tot, pnl, r };
  }), [rawRows, bud, BTC_FUT, T_today, btcSim, ivP]);

  const sorted = useMemo(() => [...rows].sort((a: any, b: any) => b.pnl - a.pnl), [rows]);
  const best   = sorted[0] || rows[0];
  const drop   = best ? ((1 - btcSim / BTC_FUT) * 100) : 0;
  const isP    = (pr: any) => btcSim === pr.btc && ivP === pr.iv;
  const actP   = PRESETS.find(p => isP(p));

  const atmRow = useMemo(() => {
    if (!rows.length) return null;
    return rows.reduce((a: any, b: any) => Math.abs(a.K - BTC_FUT) < Math.abs(b.K - BTC_FUT) ? a : b);
  }, [rows, BTC_FUT]);

  const ivNowPct = atmRow ? (atmRow.iv * 100).toFixed(1) : "—";

  const STATUS_META: Record<string, any> = {
    loading:    { dot: "#F5A623", text: "🔵 Connessione a Deribit...", sub: "primo caricamento" },
    refreshing: { dot: "#00DDA0", text: "🟢 LIVE", sub: "aggiornamento in corso..." },
    live:       { dot: "#00DDA0", text: "🟢 LIVE", sub: "dati di mercato in tempo reale" },
    stale:      { dot: "#F5A623", text: "🟡 LIVE (dati precedenti)", sub: "ultimo refresh fallito, riprovo..." },
    error:      { dot: "#FF4060", text: "🟠 OFFLINE", sub: "uso snapshot offline — simulazioni sbloccate" },
  };
  
  const sm = STATUS_META[status];

  const G: any = {
    root: { background: "#05070A", minHeight: "100vh", color: "#C0CDE0", fontFamily: "system-ui,sans-serif", fontSize: 13 },
    hdr: { background: "#08090E", borderBottom: "1px solid #101828", padding: "10px 16px", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
    title: { fontWeight: 900, fontSize: 13, color: "#F5A623", letterSpacing: ".08em", fontFamily: "monospace" },
    bdg: (g: boolean, x: boolean) => ({ background: g ? "#1A1400" : x ? "#001A0A" : "#0D1120", border: `1px solid ${g ? "#F5A62350" : x ? "#00AA5040" : "#1C2438"}`, borderRadius: 4, padding: "3px 9px", color: g ? "#F5A623" : x ? "#00CC66" : "#7090B8", fontSize: 11, fontFamily: "monospace" }),
    liveBar: { background: "#070A10", borderBottom: "1px solid #0F1525", padding: "7px 16px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
    dot: (c: string) => ({ width: 7, height: 7, borderRadius: "50%", background: c, display: "inline-block", boxShadow: `0 0 6px ${c}` }),
    liveTxt: (c: string) => ({ fontSize: 11, fontWeight: 800, color: c, fontFamily: "monospace" }),
    subTxt: { fontSize: 10, color: "#344060" },
    refreshBtn: { padding: "3px 10px", borderRadius: 5, border: "1px solid #1C2438", background: "#0D1120", color: "#7090B0", cursor: "pointer", fontSize: 10, fontFamily: "monospace", fontWeight: 700 },
    autoLbl: { display: "flex", alignItems: "center", gap: 4, fontSize: 10, color: "#3A4A68", cursor: "pointer" },
    errTxt: { fontSize: 10, color: "#FF6070", fontFamily: "monospace" },
    tabRow: { display: "flex", padding: "10px 16px 0", borderBottom: "1px solid #14192C", gap: 2 },
    tb: (a: boolean) => ({ padding: "7px 14px", borderRadius: "7px 7px 0 0", border: `1px solid ${a ? "#14192C" : "transparent"}`, cursor: "pointer", fontSize: 12, fontWeight: 600, background: a ? "#0D1120" : "transparent", color: a ? "#C8D0E4" : "#445068", borderBottomColor: a ? "#0D1120" : "transparent" }),
    body: { padding: "14px 16px" },
    card: { background: "#0B0E18", border: "1px solid #14192C", borderRadius: 10, padding: 14, marginBottom: 12 },
    note: { background: "#08090D", border: "1px solid #0F1420", borderRadius: 8, padding: "9px 14px", marginBottom: 12, fontSize: 11, color: "#3A4A60", lineHeight: 1.75 },
    tbl: { width: "100%", borderCollapse: "collapse" },
    th: (l: boolean) => ({ padding: "6px 8px", textAlign: l ? "left" : "right", fontSize: 10, color: "#344060", borderBottom: "1px solid #141928", letterSpacing: ".05em", textTransform: "uppercase", whiteSpace: "nowrap" }),
    td: (l: boolean) => ({ padding: "6px 8px", textAlign: l ? "left" : "right", fontSize: 12, fontFamily: "monospace", borderBottom: "1px solid #0C1018", whiteSpace: "nowrap" }),
    tdK: { padding: "6px 8px", textAlign: "left", fontSize: 13, fontFamily: "monospace", borderBottom: "1px solid #0C1018", color: "#F5A623", fontWeight: 700 },
    sl: { width: "100%", accentColor: "#F5A623", height: 4, margin: "5px 0", cursor: "pointer" },
    cl: { display: "flex", justifyContent: "space-between", marginBottom: 5, fontSize: 11, color: "#5870A0" },
    cv: { fontFamily: "monospace", color: "#F5A623", fontWeight: 800, fontSize: 16 },
    ch: { display: "flex", justifyContent: "space-between", fontSize: 10, color: "#2A3650", marginTop: 2 },
    btC: (a: boolean) => ({ padding: "5px 11px", borderRadius: 5, border: `1px solid ${a ? "#F5A623" : "#1C2438"}`, background: a ? "#1A1400" : "#0B0E18", color: a ? "#F5A623" : "#506080", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "monospace" }),
    eurIn: { background: "#0D1120", border: "1px solid #2A3650", borderRadius: 5, color: "#F5A623", padding: "3px 7px", fontSize: 12, fontFamily: "monospace", width: 68, textAlign: "center", outline: "none" },
    bestBox: { background: "#0B0E18", border: "1px solid #F5A62330", borderRadius: 10, padding: "12px 16px", marginBottom: 12, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" },
  };

  const Stat = ({ label, val, color }: { label: string, val: string | number, color: string }) => (
    <div style={{ display: 'flex', flexDirection: 'column', background: '#0D1120', padding: '8px 12px', borderRadius: 6, border: '1px solid #14192C' }}>
      <span style={{ fontSize: 10, color: '#4A5A78', marginBottom: 2 }}>{label}</span>
      <span style={{ fontSize: 13, fontFamily: 'monospace', fontWeight: 700, color: color }}>{val}</span>
    </div>
  );

  return (
    <div style={G.root}>
      {/* ── HEADER ───────────────────────────────────────── */}
      <div style={G.hdr}>
        <span style={G.title}>₿ BTC PUT ANALYZER · LIVE</span>
        <span style={G.bdg(true, false)}>BTC fut. ${(BTC_FUT / 1000).toFixed(2)}K <span style={{ opacity: .5 }}>(25Dic26)</span></span>
        <span style={G.bdg(false, false)}>Index ${(BTC_IDX / 1000).toFixed(2)}K</span>
        <span style={G.bdg(false, true)}>€10.000 → ${$f(bud)}</span>
        <span style={G.bdg(false, false)}>IV ATM ~{ivNowPct}%</span>
        <span style={G.bdg(false, false)}>{daysToExpiry}gg a scad. · {daysToOct5}gg a 5 Ott</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
          <span style={{ fontSize: 10, color: "#3A4A68" }}>EUR/USD:</span>
          <input type="number" value={Number(eurRate).toFixed(4)} step="0.0001" min="0.8" max="1.6"
            onChange={e => setEurOverride(+e.target.value)} style={G.eurIn} />
          {eurOverride != null &&
            <button onClick={() => setEurOverride(null)} style={{ ...G.refreshBtn, padding: "3px 7px" }} title="Torna al tasso live">↺</button>}
          <span style={{ fontSize: 9, color: eurOverride != null ? "#F5A623" : (liveEurUsd ? "#00CC66" : "#445068") }}>
            {eurOverride != null ? "manuale" : (liveEurUsd ? "live" : "fallback")}
          </span>
        </div>
      </div>

      {/* ── LIVE STATUS BAR ──────────────────────────────── */}
      <div style={G.liveBar}>
        <span style={G.dot(sm.dot)} />
        <span style={G.liveTxt(sm.dot)}>{sm.text}</span>
        <span style={G.subTxt}>{sm.sub}</span>
        {live?.ts && <span style={G.subTxt}>· agg. {live.ts.toLocaleTimeString("it-IT")}</span>}
        <button onClick={refresh} style={G.refreshBtn} disabled={status === "loading" || status === "refreshing"}>
          🔄 Aggiorna ora
        </button>
        <label style={G.autoLbl}>
          <input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} style={{ accentColor: "#F5A623" }} />
          auto-refresh 30s
        </label>
      </div>

      {/* ── TABS ─────────────────────────────────────────── */}
      <div style={G.tabRow}>
        {["📅 A Scadenza", "🎯 5 Ottobre (BS)", "📜 IV Storici"].map((t, i) => (
          <button key={i} style={G.tb(tab === i)} onClick={() => setTab(i)}>{t}</button>
        ))}
      </div>

      <div style={G.body}>

        {/* ═════════════ TAB 0: EXPIRY ═════════════ */}
        {tab === 0 && <>
          <div style={G.note}>
            P&L a scadenza (25 Dic 2026) — solo valore intrinseco. Budget investito: <strong>€10.000 fisso</strong>.
            <br />💡 <strong>Clicca su una riga</strong> per vedere le Greche (Delta, Gamma, Theta, Vega) aggiornate in tempo reale.
          </div>
          <div style={G.card}>
            <div style={{ overflowX: "auto" }}>
              <table style={G.tbl}>
                <thead><tr>
                  <th style={G.th(true)}>Strike</th>
                  <th style={G.th(false)}>Ask live</th>
                  <th style={G.th(false)}>N° contratti</th>
                  <th style={G.th(false)}>Costo €</th>
                  <th style={G.th(false)}>Break-even</th>
                  {SCENARIOS_EXP.map(s => <th key={s} style={G.th(false)}>{kS(s)}</th>)}
                </tr></thead>
                <tbody>
                  {rows.map((o: any) => (
                    <tr key={o.K} onClick={() => openOptionDetails(o.K)} title="Clicca per dettagli Live" style={{ cursor: "pointer", borderBottom: "1px solid transparent" }} onMouseEnter={e => e.currentTarget.style.background = "#0E121E"} onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                      <td style={G.tdK}>${(o.K / 1000).toFixed(0)}K</td>
                      <td style={{ ...G.td(false), color: o.hasRealAsk === false ? "#F5A623" : "#4A70A8" }}>${o.ask.toFixed(0)}</td>
                      <td style={G.td(false)}>{o.n.toFixed(2)}×</td>
                      <td style={{ ...G.td(false), color: "#4A70A8" }}>€{$f(o.cost / eurRate)}</td>
                      <td style={{ ...G.td(false), color: "#3A4A68" }}>{kS(o.be)}</td>
                      {o.expPnl.map((p: number, i: number) => (
                        <td key={i} style={{ ...G.td(false), color: p > 0 ? col(p) : p === 0 ? "#2A3650" : "#FF3050", fontWeight: p > 0 ? 700 : 400 }}>
                          {Math.abs(p) < 1 ? <span style={{ color: "#1A2030" }}>—</span> : pS(p, eurRate)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>}

        {/* ═════════════ TAB 1: OCT 5 ═════════════ */}
        {tab === 1 && <>
          <div style={{ ...G.card, padding: "9px 14px" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 11, color: "#3A4A68" }}>Scenari:</span>
              {PRESETS.map((pr: any) => (
                <button key={pr.label} style={G.btC(isP(pr))}
                  onClick={() => { setBtcSim(pr.btc); setIvP(pr.iv); }}>
                  {pr.label}
                </button>
              ))}
              <span style={{ fontSize: 11, color: "#2A3650", marginLeft: 4 }}>
                {actP ? actP.desc : "Scenario personalizzato"}
              </span>
            </div>
          </div>

          <div style={G.card}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
              <div>
                <div style={G.cl}><span>📍 BTC il 5 Ottobre</span><span style={G.cv}>{kS(btcSim)}</span></div>
                <input type="range" min={32000} max={Math.round(BTC_FUT * 1.1 / 500) * 500} step={500} value={btcSim}
                  onChange={e => setBtcSim(+e.target.value)} style={G.sl} />
                <div style={G.ch}>
                  <span>$32K</span>
                  <span style={{ color: drop > 1 ? "#FF4060" : drop < -1 ? "#00DDA0" : "#344060" }}>
                    {Math.abs(drop) > 0.3 ? `${drop > 0 ? "−" : "+"}${Math.abs(drop).toFixed(1)}% da oggi` : "≈ invariato"}
                  </span>
                  <span>{kS(Math.round(BTC_FUT * 1.1 / 500) * 500)}</span>
                </div>
              </div>
              <div>
                <div style={G.cl}><span>⚡ IV il 5 Ottobre</span><span style={G.cv}>{ivP}%</span></div>
                <input type="range" min={30} max={140} step={1} value={ivP}
                  onChange={e => setIvP(+e.target.value)} style={G.sl} />
                <div style={G.ch}>
                  <span>30%</span>
                  <span style={{ color: ivP > Number(ivNowPct) + 5 ? "#00DDA0" : "#344060" }}>
                    vs ATM oggi: {ivNowPct}%
                  </span>
                  <span>140%</span>
                </div>
              </div>
            </div>
          </div>

          {best && <div style={G.bestBox}>
            <span style={{ fontSize: 11, color: "#5070A0", fontWeight: 700 }}>🏆 MIGLIORE</span>
            <span style={{ fontFamily: "monospace", fontSize: 18, fontWeight: 900, color: "#F5A623" }}>
              ${(best.K / 1000).toFixed(0)}K PUT ×{best.n.toFixed(2)}
            </span>
            <div>
              <div style={{ fontFamily: "monospace", fontSize: 22, fontWeight: 900, color: "#00CC66" }}>{pS(best.pnl, eurRate)}</div>
              <div style={{ fontFamily: "monospace", fontSize: 13, color: col(best.pnl) }}>{pSU(best.pnl)} · {pct(best.r)}</div>
            </div>
            <div style={{ fontSize: 11, color: "#3A4A68", display: "flex", flexDirection: "column", gap: 3 }}>
              <span>Investito: €{$f(best.cost / eurRate)} (${$f(best.cost)})</span>
              <span>Val./contr: ${$f(best.v1)}</span>
              <span>Ricavo tot: €{$f(best.tot / eurRate)}</span>
            </div>
          </div>}

          <div style={G.card}>
            <div style={{ overflowX: "auto" }}>
              <table style={G.tbl}>
                <thead><tr>
                  <th style={G.th(true)}>Strike</th>
                  <th style={G.th(false)}>Ask live</th>
                  <th style={G.th(false)}>N° contratti</th>
                  <th style={G.th(false)}>Investito €</th>
                  <th style={G.th(false)}>IV ask</th>
                  <th style={G.th(false)}>Δ sim.</th>
                  <th style={G.th(false)}>Val./contr</th>
                  <th style={G.th(false)}>Valore tot €</th>
                  <th style={G.th(false)}>P&L €</th>
                  <th style={G.th(false)}>Rend. %</th>
                </tr></thead>
                <tbody>
                  {sorted.map((o: any, idx: number) => (
                    <tr key={o.K} onClick={() => openOptionDetails(o.K)} title="Clicca per Greche e Dati Live" style={{ background: idx === 0 ? "#0E1525" : "transparent", cursor: "pointer" }} onMouseEnter={e => e.currentTarget.style.background = "#0E121E"} onMouseLeave={e => e.currentTarget.style.background = idx === 0 ? "#0E1525" : "transparent"}>
                      <td style={G.tdK}>{idx === 0 && <span style={{ marginRight: 4 }}>★</span>}${(o.K / 1000).toFixed(0)}K</td>
                      <td style={{ ...G.td(false), color: o.hasRealAsk === false ? "#F5A623" : "#506080" }}>${o.ask.toFixed(0)}</td>
                      <td style={G.td(false)}>{o.n.toFixed(2)}×</td>
                      <td style={{ ...G.td(false), color: "#4060A0" }}>€{$f(o.cost / eurRate)}</td>
                      <td style={{ ...G.td(false), color: "#506080" }}>{(o.iv * 100).toFixed(1)}%</td>
                      <td style={{ ...G.td(false), color: "#4A6090" }}>{o.delta.toFixed(2)}</td>
                      <td style={G.td(false)}>${$f(o.v1)}</td>
                      <td style={{ ...G.td(false), color: "#A0B0D0", fontWeight: 600 }}>€{$f(o.tot / eurRate)}</td>
                      <td style={{ ...G.td(false), color: col(o.pnl), fontWeight: 800 }}>{pS(o.pnl, eurRate)}</td>
                      <td style={G.td(false)}><span style={chip(o.pnl)}>{pct(o.r)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 10, fontSize: 11, color: "#3A4A68", textAlign: "center" }}>
              💡 Clicca su qualsiasi riga per ispezionare le Greche e l'Open Interest in tempo reale.
            </div>
          </div>
        </>}

        {/* ═════════════ TAB 2: HIST IV ═════════════ */}
        {tab === 2 && <>
          <div style={G.card}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#F5A623", marginBottom: 14 }}>
              Bottom ciclici BTC — Comportamento storico della IV
            </div>
            <table style={G.tbl}>
              <thead><tr>
                {["Data", "Prezzo Min", "IV al Bottom", "Moltip.", "Evento"].map((h, i) => (
                  <th key={h} style={G.th(i === 0 || i === 4)}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {HIST.map((h: any) => (
                  <tr key={h.date}>
                    <td style={{ ...G.td(true), color: "#F5A623" }}>{h.date}</td>
                    <td style={{ ...G.td(false), color: "#C8D0E4" }}>{h.price}</td>
                    <td style={{ ...G.td(false), color: "#00DDA0" }}>{h.iv}</td>
                    <td style={{ ...G.td(false), color: "#F5A623" }}>{h.mult}</td>
                    <td style={{ ...G.td(true), color: "#506080" }}>{h.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>}

      </div>

      {/* ── MODAL: OPZIONI E GRECHE LIVE ───────────────────── */}
      {modalOpen && (
        <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', background: 'rgba(5,7,10,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, backdropFilter: 'blur(4px)' }} onClick={closeModal}>
          <div style={{ background: '#0B0E18', border: '1px solid #F5A62350', borderRadius: 12, padding: 24, width: 360, maxWidth: '90%', boxShadow: '0 10px 40px rgba(0,0,0,0.8)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #14192C', paddingBottom: 12, marginBottom: 16 }}>
              <span style={{ fontSize: 18, fontWeight: 900, color: '#F5A623', fontFamily: 'monospace' }}>
                BTC ${(selectedK! / 1000).toFixed(0)}K PUT
              </span>
              <button onClick={closeModal} style={{ background: 'transparent', border: 'none', color: '#7090B0', cursor: 'pointer', fontSize: 18 }}>✖</button>
            </div>

            {loadingTicker && <div style={{ color: '#00DDA0', fontSize: 12, textAlign: 'center', padding: '30px 0', fontFamily: 'monospace' }}>⏳ Contatto Deribit...</div>}
            
            {!loadingTicker && !tickerData && <div style={{ color: '#FF4060', fontSize: 12, textAlign: 'center', padding: '30px 0', fontFamily: 'monospace' }}>⚠ Errore nel recupero dati per questo Strike.</div>}

            {!loadingTicker && tickerData && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                
                {/* Dati di Mercato */}
                <div>
                  <div style={{ fontSize: 11, color: '#5870A0', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8, fontWeight: 600 }}>Dati Mercato (Live)</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <Stat label="Mark Price" val={tickerData.mark_price ? `$${(tickerData.mark_price * tickerData.underlying_price).toFixed(1)}` : 'N/A'} color="#00DDA0" />
                    <Stat label="Volatilità (IV)" val={tickerData.mark_iv ? `${tickerData.mark_iv}%` : 'N/A'} color="#C8D0E4" />
                    <Stat label="Miglior Bid" val={tickerData.best_bid_price ? `$${(tickerData.best_bid_price * tickerData.underlying_price).toFixed(1)}` : 'N/A'} color="#506080" />
                    <Stat label="Miglior Ask" val={tickerData.best_ask_price ? `$${(tickerData.best_ask_price * tickerData.underlying_price).toFixed(1)}` : 'N/A'} color="#506080" />
                    <Stat label="Open Interest" val={`${tickerData.open_interest || 0} BTC`} color="#F5A623" />
                    <Stat label="Vol. 24h" val={`${tickerData.stats?.volume || 0} BTC`} color="#C8D0E4" />
                  </div>
                </div>

                {/* Greche */}
                <div>
                  <div style={{ fontSize: 11, color: '#5870A0', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8, fontWeight: 600 }}>Le Greche (Greeks)</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <Stat label="Δ Delta" val={tickerData.greeks?.delta?.toFixed(4) ?? 'N/A'} color={tickerData.greeks?.delta < 0 ? "#FF4060" : "#00CC66"} />
                    <Stat label="Γ Gamma" val={tickerData.greeks?.gamma?.toFixed(5) ?? 'N/A'} color="#C8D0E4" />
                    <Stat label="Θ Theta (Day)" val={tickerData.greeks?.theta?.toFixed(2) ?? 'N/A'} color="#FF4060" />
                    <Stat label="ν Vega" val={tickerData.greeks?.vega?.toFixed(2) ?? 'N/A'} color="#00DDA0" />
                    <Stat label="ρ Rho" val={tickerData.greeks?.rho?.toFixed(4) ?? 'N/A'} color="#C8D0E4" />
                  </div>
                </div>

              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}