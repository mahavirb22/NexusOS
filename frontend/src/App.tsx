import { useCallback, useEffect, useState } from "react";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Check, ChevronLeft,
  CircleHelp, Cpu, Download, HardDrive, LockKeyhole, LogOut, MemoryStick, Menu,
  Shield, ShieldAlert, ShieldCheck, SlidersHorizontal, TriangleAlert, X,
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { API_URL, api, fetchIncidents, fetchMetrics, getToken, setToken, WS_URL } from "./api";
import type { Incident, Metrics, ProcessInfo, Reading } from "./types";

type Settings = {
  mode: "SIMULATION" | "LIVE";
  protected_processes: string[];
  email_alerts: boolean;
  email_configured: boolean;
};

function useTelemetry() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [history, setHistory] = useState<Reading[]>([]);
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [error, setError] = useState("");

  const update = useCallback((data: Metrics) => {
    setMetrics(data);
    setHistory((previous) => {
      const point = {
        time: data.timestamp,
        cpu: data.cpu,
        memory: data.memory,
        disk: data.disk,
      };
      return [...previous.filter((entry) => entry.time !== point.time), point].slice(-900);
    });
  }, []);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let reconnect: number | undefined;
    let initialConnect: number | undefined;
    fetchMetrics().then((data) => {
      if (active) update(data);
    }).catch((reason: Error) => {
      if (active) setError(reason.message);
    });
    api<{ timestamp: string; cpu: number; memory: number; disk: number }[]>("/api/history").then((items) => {
      if (active) setHistory(items.map(({ timestamp, ...reading }) => ({ time: timestamp, ...reading })));
    }).catch(() => undefined);

    const connect = () => {
      if (!active) return;
      const token = getToken();
      socket = new WebSocket(`${WS_URL}/ws${token ? `?token=${encodeURIComponent(token)}` : ""}`);
      socket.onopen = () => {
        setConnection("live");
        setError("");
      };
      socket.onmessage = (event) => {
        const data = JSON.parse(event.data) as Metrics;
        if (active) update(data);
      };
      socket.onerror = () => {
        if (active) setConnection("offline");
      };
      socket.onclose = () => {
        if (active) {
          setConnection("offline");
          reconnect = window.setTimeout(connect, 2500);
        }
      };
    };
    initialConnect = window.setTimeout(connect, 0);
    return () => {
      active = false;
      if (initialConnect) window.clearTimeout(initialConnect);
      if (reconnect) window.clearTimeout(reconnect);
      socket?.close();
    };
  }, [update]);

  return { metrics, history, connection, error };
}

function Logo() {
  return <Link to="/" className="brand" aria-label="NexusOS home"><span className="brand-mark"><span /></span><span>NEXUS<span className="brand-os">OS</span></span></Link>;
}

function Header({ mode, onLogout }: { mode: string; onLogout: () => void }) {
  const signedIn = Boolean(getToken());
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <header className="site-header">
      <Logo />
      <nav className={`main-nav ${menuOpen ? "mobile-open" : ""}`} aria-label="Main navigation">
        {signedIn ? <>
          <NavLink to="/dashboard" onClick={() => setMenuOpen(false)}>OVERVIEW</NavLink>
          <NavLink to="/incidents" onClick={() => setMenuOpen(false)}>INCIDENTS</NavLink>
          <NavLink to="/settings" onClick={() => setMenuOpen(false)}>SETTINGS</NavLink>
        </> : <>
          <a href="#how-it-works" onClick={() => setMenuOpen(false)}>HOW IT WORKS</a>
          <a href="#live-preview" onClick={() => setMenuOpen(false)}>LIVE PREVIEW</a>
          <a href="#safety" onClick={() => setMenuOpen(false)}>SAFETY</a>
        </>}
      </nav>
      <div className="header-actions">
        {signedIn && <span className="header-mode"><i className={mode === "LIVE" ? "live-dot" : ""} />{mode}</span>}
        {signedIn
          ? <button className="pill-button header-button" onClick={onLogout} aria-label="Sign out"><LogOut size={14} /> SIGN OUT</button>
          : <Link className="pill-button header-button" to="/login">OPEN CONSOLE <ArrowRight size={14} /></Link>}
        <button className="mobile-menu-toggle" onClick={() => setMenuOpen(!menuOpen)} aria-label={menuOpen ? "Close navigation" : "Open navigation"} aria-expanded={menuOpen}>
          {menuOpen ? <X size={17} /> : <Menu size={17} />}
        </button>
      </div>
    </header>
  );
}

function PillButton({ children, to, onClick, className = "" }: {
  children: React.ReactNode; to?: string; onClick?: () => void; className?: string;
}) {
  const classes = `pill-button ${className}`;
  if (to) return <Link to={to} className={classes}>{children}</Link>;
  return <button className={classes} onClick={onClick}>{children}</button>;
}

function ResourceChart({ history, height = 220 }: { history: Reading[]; height?: number }) {
  const data = history.map((point) => ({
    ...point,
    timeLabel: new Date(point.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 10, right: 4, left: -24, bottom: 0 }}>
        <defs>
          <linearGradient id="cpuFill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#bd5b3d" stopOpacity={0.22} />
            <stop offset="95%" stopColor="#bd5b3d" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="#e9e5e0" strokeDasharray="2 5" />
        <XAxis dataKey="timeLabel" tick={{ fill: "#918983", fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={45} />
        <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={{ fill: "#918983", fontSize: 10 }} tickLine={false} axisLine={false} />
        <Tooltip
          contentStyle={{ background: "#fff", border: "1px solid #e8e2dd", borderRadius: 12, fontSize: 12 }}
          formatter={(value: number, name: string) => [`${Number(value).toFixed(1)}%`, name.toUpperCase()]}
          labelStyle={{ color: "#77716c", marginBottom: 4 }}
        />
        <Area type="monotone" dataKey="cpu" stroke="#bd5b3d" strokeWidth={2} fill="url(#cpuFill)" isAnimationActive={false} />
        <Area type="monotone" dataKey="memory" stroke="#4c4946" strokeWidth={1.4} fill="transparent" isAnimationActive={false} />
        <Area type="monotone" dataKey="disk" stroke="#b7aea5" strokeWidth={1.3} fill="transparent" isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function MetricTile({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  return (
    <div className="metric-tile">
      <div className="metric-tile-top"><span>{icon}{label}</span><span className="metric-indicator" /></div>
      <div className="metric-value">{Number(value).toFixed(0)}<small>%</small></div>
      <div className="mini-track"><i style={{ width: `${Math.min(value, 100)}%` }} /></div>
    </div>
  );
}

function LivePreview({ metrics, history }: { metrics: Metrics | null; history: Reading[] }) {
  const process = metrics?.processes?.[0]?.name ?? "Waiting for telemetry";
  return (
    <div className="preview-wrap" id="live-preview">
      <div className="preview-panel">
        <div className="preview-panel-head">
          <span className="preview-live"><i /> LIVE RESOURCE TELEMETRY</span>
          <span className="preview-more">30 MIN <span>⌄</span></span>
        </div>
        <div className="preview-cpu">
          <div className="preview-label">CPU LOAD <strong>{metrics ? `${metrics.cpu.toFixed(0)}%` : "--"}</strong></div>
          <ResourceChart history={history} height={180} />
        </div>
        <div className="preview-tiles">
          <MetricTile label="MEMORY" value={metrics?.memory ?? 0} icon={<MemoryStick size={13} />} />
          <MetricTile label="DISK" value={metrics?.disk ?? 0} icon={<HardDrive size={13} />} />
        </div>
        {metrics?.latest_incident
          ? <Link to="/incidents" className="incident-pill"><TriangleAlert size={14} /><span>Latest incident · {metrics.latest_incident.process_name}</span><ArrowUpRight size={13} /></Link>
          : <div className="incident-pill quiet-pill"><ShieldCheck size={14} /><span>Watching {process}</span><span className="quiet-status">ALL CLEAR</span></div>}
        <div className="corner-badge"><span>{metrics?.mode ?? "SIMULATION"}</span><small>MODE</small></div>
      </div>
      <div className="preview-caption"><span><span className="legend-dot cpu-dot" />CPU <span className="legend-dot ram-dot" />MEMORY <span className="legend-dot disk-dot" />DISK</span><span>REFRESHES EVERY 2 SECONDS</span></div>
    </div>
  );
}

function ProcessTicker({ processes }: { processes: ProcessInfo[] }) {
  const names = processes.length ? processes.slice(0, 5).map((process) => process.name) : ["Collecting live processes"];
  return (
    <div className="ticker" aria-label="Processes being monitored">
      <span className="ticker-label">PROCESS WATCH</span>
      <div className="ticker-window"><div className="ticker-items">{[...names, ...names].map((name, index) => <span className="ticker-item" key={`${index}-${name}`}>{name}<i /></span>)}</div></div>
    </div>
  );
}

function Landing({ metrics, history }: { metrics: Metrics | null; history: Reading[] }) {
  return (
    <main>
      <section className="hero-section">
        <div className="hero-copy">
          <div className="eyebrow"><span /> SELF-HEALING SYSTEM GUARDIAN</div>
          <h1><span>Your server,</span><strong>healing itself.</strong></h1>
          <p className="hero-description">NexusOS watches your system resources, spots unusual behaviour and records a considered response — without touching a process unless you say so.</p>
          <div className="hero-actions">
            <PillButton to="/login">OPEN YOUR DASHBOARD <ArrowRight size={15} /></PillButton>
            <a className="round-link" href="#how-it-works" aria-label="How it works"><ArrowDownRight size={17} /></a>
            <a className="watch-link" href="#how-it-works">HOW IT WORKS</a>
          </div>
          <div className="hero-note"><Shield size={15} /><span>Simulation by default. Your machine stays in control.</span></div>
        </div>
        <LivePreview metrics={metrics} history={history} />
      </section>
      <ProcessTicker processes={metrics?.processes ?? []} />
      <section className="how-section" id="how-it-works">
        <div className="section-intro">
          <div className="eyebrow"><span /> A QUIETER KIND OF OPERATIONS</div>
          <h2>Notice early.<br /><em>Respond with care.</em></h2>
        </div>
        <div className="how-steps">
          <div><span className="step-index">01</span><h3>Observe</h3><p>CPU, memory, disk and top processes are sampled every two seconds.</p></div>
          <div><span className="step-index">02</span><h3>Understand</h3><p>Anomaly detection checks each reading against a learned baseline.</p></div>
          <div><span className="step-index">03</span><h3>Respond</h3><p>Three unusual readings create one incident. Every action is recorded.</p></div>
        </div>
      </section>
      <section className="safety-strip" id="safety"><ShieldCheck size={20} /><span><strong>Safe by design.</strong> SIMULATION mode records actions without changing processes. LIVE mode requires an explicit confirmation.</span><Link to="/login">Read the safeguards <ArrowRight size={14} /></Link></section>
    </main>
  );
}

function Dashboard({ metrics, history, connection, telemetryError }: {
  metrics: Metrics | null; history: Reading[]; connection: string; telemetryError: string;
}) {
  const [spikeError, setSpikeError] = useState("");
  const [spikeLoading, setSpikeLoading] = useState(false);
  const simulate = async (kind: string) => {
    setSpikeError("");
    setSpikeLoading(true);
    try {
      await api("/api/simulate", { method: "POST", body: JSON.stringify({ kind }) });
    } catch (reason) {
      setSpikeError((reason as Error).message);
    } finally {
      setSpikeLoading(false);
    }
  };
  const processes = metrics?.processes ?? [];
  return (
    <main className="app-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span /> SYSTEM OVERVIEW</div><h1>Your machine,<br /><em>in good hands.</em></h1></div>
        <div className={`connection-state ${connection}`}><i />{connection === "live" ? "LIVE MONITORING" : connection === "offline" ? "RECONNECTING" : "CONNECTING"}</div>
      </div>
      {telemetryError && <p className="inline-error">{telemetryError}</p>}
      <div className="resource-summary">
        <ResourceSummary label="PROCESSOR" value={metrics?.cpu ?? 0} icon={<Cpu size={15} />} />
        <ResourceSummary label="MEMORY" value={metrics?.memory ?? 0} icon={<MemoryStick size={15} />} />
        <ResourceSummary label="DISK" value={metrics?.disk ?? 0} icon={<HardDrive size={15} />} />
        <div className="summary-state"><span className={`state-mark ${metrics?.abnormal ? "state-alert" : ""}`} />{metrics?.abnormal ? "UNUSUAL ACTIVITY" : "WITHIN BASELINE"}<small>ISOLATION FOREST</small></div>
      </div>
      <div className="dashboard-grid">
        <section className="chart-section">
          <div className="section-head"><div><div className="eyebrow">RESOURCE TIMELINE</div><h2>Last 30 minutes</h2></div><div className="chart-legend"><span><i className="cpu-dot" />CPU</span><span><i className="ram-dot" />MEMORY</span><span><i className="disk-dot" />DISK</span></div></div>
          <ResourceChart history={history} height={290} />
          <div className="chart-footnote"><span><i className="live-dot" /> Updating every 2 seconds</span><span>{history.length} readings in view</span></div>
        </section>
        <aside className="process-section">
          <div className="section-head"><div><div className="eyebrow">HOST ACTIVITY</div><h2>Top processes</h2></div><Activity size={17} /></div>
          <ProcessList processes={processes} />
        </aside>
      </div>
      <section className="demo-row">
        <div className="demo-copy"><span className="demo-icon"><TriangleAlert size={17} /></span><div><h3>Try a safe simulation</h3><p>Inject three synthetic readings to demonstrate detection and action logging. Nothing on your machine is touched.</p></div></div>
        <div className="demo-controls">
          {["cpu", "memory", "disk"].map((kind) => <button key={kind} className="outline-button" disabled={spikeLoading} onClick={() => simulate(kind)}>{kind === "cpu" ? "CPU spike" : kind === "memory" ? "Memory leak" : "Disk pressure"}</button>)}
        </div>
      </section>
      {spikeError && <p className="inline-error">{spikeError}</p>}
      <div className="dashboard-latest">
        <span className="eyebrow">LATEST INCIDENT</span>
        {metrics?.latest_incident ? <Link to={`/incidents/${metrics.latest_incident.id}`}><span className="latest-severity" />{metrics.latest_incident.process_name}<span>{metrics.latest_incident.root_cause}</span><ArrowRight size={15} /></Link> : <p>No open incidents. The monitor is watching.</p>}
      </div>
    </main>
  );
}

function ResourceSummary({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  return <div className="resource-summary-item"><div>{icon}<span>{label}</span></div><strong>{Number(value).toFixed(1)}<small>%</small></strong><div className="summary-track"><i style={{ width: `${Math.min(value, 100)}%` }} /></div></div>;
}

function ProcessList({ processes }: { processes: ProcessInfo[] }) {
  if (!processes.length) return <div className="empty-note">Process readings will appear here shortly.</div>;
  return <div className="process-list">{processes.slice(0, 6).map((process) => <div className="process-row" key={`${process.pid}-${process.name}`}><span className="process-name"><i />{process.name}</span><span>PID {process.pid}</span><span>{process.cpu.toFixed(1)}% CPU</span></div>)}</div>;
}

function Incidents() {
  const [items, setItems] = useState<Incident[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    fetchIncidents().then(setItems).catch((reason: Error) => setError(reason.message));
  }, []);
  return (
    <main className="app-page">
      <div className="page-heading"><div><div className="eyebrow"><span /> INCIDENT REGISTER</div><h1>Every signal,<br /><em>accounted for.</em></h1></div><span className="incident-count">{items.length} RECORDED</span></div>
      {error && <p className="inline-error">{error}</p>}
      <div className="incident-table">
        <div className="table-heading"><span>PROCESS</span><span>ROOT CAUSE</span><span>RESPONSE</span><span>WHEN</span><span /></div>
        {items.length ? items.map((item) => <Link className="incident-row" key={item.id} to={`/incidents/${item.id}`}><span className="incident-process"><i />{item.process_name}<small>PID {item.pid} · {item.severity}</small></span><span>{item.root_cause}</span><span className="action-label">{item.action}</span><span>{new Date(item.created_at).toLocaleString()}</span><ArrowRight size={15} /></Link>) : !error && <div className="empty-incidents"><ShieldCheck size={24} /><h3>No incidents recorded</h3><p>When three consecutive readings are unusual, an incident and its action are saved here.</p><Link to="/dashboard">View live telemetry <ArrowRight size={14} /></Link></div>}
      </div>
    </main>
  );
}

function IncidentDetail() {
  const { id } = useParams();
  const [item, setItem] = useState<(Incident & { actions: { action: string; mode: string; outcome: string; detail: string; created_at: string }[] }) | null>(null);
  const [error, setError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [resolveError, setResolveError] = useState("");
  useEffect(() => {
    api<typeof item>(`/api/incidents/${id}`).then(setItem).catch((reason: Error) => setError(reason.message));
  }, [id]);
  const download = async () => {
    setDownloadError("");
    try {
      const response = await fetch(`${API_URL}/api/incidents/${id}/report`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!response.ok) throw new Error("Could not download report");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `nexusos-incident-${id}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setDownloadError((reason as Error).message);
    }
  };
  const resolve = async () => {
    setResolveError("");
    try {
      await api(`/api/incidents/${id}/resolve`, { method: "POST" });
      setItem((previous) => previous ? { ...previous, status: "resolved" } : previous);
    } catch (reason) {
      setResolveError((reason as Error).message);
    }
  };
  if (error) return <main className="app-page"><p className="inline-error">{error}</p><Link to="/incidents" className="text-link">Back to incidents</Link></main>;
  if (!item) return <main className="app-page"><div className="loading-line">Loading incident record…</div></main>;
  return (
    <main className="app-page detail-page">
      <Link to="/incidents" className="back-link"><ChevronLeft size={15} /> ALL INCIDENTS</Link>
      <div className="page-heading detail-heading"><div><div className="eyebrow"><span /> INCIDENT #{item.id} · {item.severity.toUpperCase()}</div><h1>{item.process_name}<br /><em>response record.</em></h1></div><div className="detail-actions">{item.status === "open" && <button className="outline-button" onClick={resolve}>MARK RESOLVED</button>}<button className="pill-button" onClick={download}><Download size={15} /> DOWNLOAD PDF</button></div></div>
      {downloadError && <p className="inline-error">{downloadError}</p>}
      {resolveError && <p className="inline-error">{resolveError}</p>}
      <div className="detail-meta"><span>PROCESS ID<strong>{item.pid}</strong></span><span>STATUS<strong>{item.status}</strong></span><span>DETECTED<strong>{new Date(item.created_at).toLocaleString()}</strong></span><span>ACTION<strong>{item.action}</strong></span></div>
      <section className="root-cause-section"><span className="eyebrow">ROOT CAUSE · PLAIN LANGUAGE</span><p>{item.root_cause}</p><div className="incident-metrics"><span>CPU<strong>{item.metrics.cpu.toFixed(1)}%</strong></span><span>MEMORY<strong>{item.metrics.memory.toFixed(1)}%</strong></span><span>DISK<strong>{item.metrics.disk.toFixed(1)}%</strong></span></div></section>
      <section className="action-history"><div className="section-head"><div><div className="eyebrow">AUDIT TRAIL</div><h2>What happened</h2></div></div>{item.actions.map((action, index) => <div className="action-event" key={`${action.created_at}-${index}`}><div className="timeline-dot" /><div><strong>{action.action} · {action.outcome}</strong><p>{action.detail}</p><small>{action.mode} MODE · {new Date(action.created_at).toLocaleString()}</small></div></div>)}</section>
    </main>
  );
}

function Login() {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = await api<{ token: string }>("/api/login", { method: "POST", body: JSON.stringify({ username, password }) });
      setToken(result.token);
      navigate("/dashboard");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="eyebrow"><span /> ADMIN ACCESS</div>
        <h1>Back to<br /><em>your system.</em></h1>
        <p>Sign in with the admin credentials configured in your backend environment.</p>
        <form onSubmit={submit}>
          <label>USERNAME<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label>
          <label>PASSWORD<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
          {error && <p className="inline-error">{error}</p>}
          <button className="pill-button auth-submit" disabled={busy}>{busy ? "SIGNING IN…" : "SIGN IN"}<ArrowRight size={15} /></button>
        </form>
        <div className="auth-foot"><LockKeyhole size={14} /> Credentials are seeded from your backend .env file.</div>
      </section>
      <div className="auth-side"><div className="auth-side-mark"><ShieldCheck size={34} /></div><p>Observe the signal.<br /><em>Stay in control.</em></p><span>SIMULATION MODE IS THE DEFAULT</span></div>
    </main>
  );
}

function SettingsPage({ mode, onModeChange }: { mode: string; onModeChange: (mode: string) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draftMode, setDraftMode] = useState(mode);
  const [protectedText, setProtectedText] = useState("");
  const [alerts, setAlerts] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Settings>("/api/settings").then((result) => {
      setSettings(result);
      setDraftMode(result.mode);
      setProtectedText(result.protected_processes.join(", "));
      setAlerts(result.email_alerts);
      onModeChange(result.mode);
    }).catch((reason: Error) => setError(reason.message));
  }, [onModeChange]);
  const save = async () => {
    setError("");
    setSaved(false);
    let confirmed = false;
    if (draftMode === "LIVE") {
      if (!window.confirm("LIVE mode can suspend or terminate eligible processes. NexusOS will still protect the OS, PID 0/1, itself, its parent, and your protected list. Enable LIVE mode?")) return;
      confirmed = true;
    }
    try {
      const result = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          mode: draftMode,
          confirmed,
          protected_processes: protectedText.split(",").map((name) => name.trim()).filter(Boolean),
          email_alerts: alerts,
        }),
      });
      setSettings(result);
      onModeChange(result.mode);
      setSaved(true);
    } catch (reason) {
      setError((reason as Error).message);
    }
  };
  return (
    <main className="app-page settings-page">
      <div className="page-heading"><div><div className="eyebrow"><span /> GUARDIAN PREFERENCES</div><h1>Set the<br /><em>boundaries.</em></h1></div><SlidersHorizontal size={20} /></div>
      {error && <p className="inline-error">{error}</p>}
      <section className="settings-section">
        <div className="setting-copy"><span className="setting-icon"><Shield size={17} /></span><div><h2>Action mode</h2><p>Simulation logs the selected response without changing any process. Live mode may suspend or terminate an eligible process.</p></div></div>
        <div className="mode-choice">
          <button className={draftMode === "SIMULATION" ? "mode-option selected" : "mode-option"} onClick={() => setDraftMode("SIMULATION")}><span className="choice-dot" /><strong>SIMULATION</strong><small>Recommended · no process changes</small></button>
          <button className={draftMode === "LIVE" ? "mode-option selected" : "mode-option"} onClick={() => setDraftMode("LIVE")}><span className="choice-dot" /><strong>LIVE</strong><small>Explicit confirmation required</small></button>
        </div>
      </section>
      <section className="settings-section">
        <div className="setting-copy"><span className="setting-icon"><ShieldAlert size={17} /></span><div><h2>Protected processes</h2><p>Names on this list will never be suspended or terminated. OS, guardian and parent protection is enforced separately.</p></div></div>
        <div className="setting-control"><label htmlFor="protected">PROCESS NAMES · COMMA SEPARATED</label><textarea id="protected" value={protectedText} onChange={(event) => setProtectedText(event.target.value)} placeholder="e.g. postgres, redis-server" rows={3} /></div>
      </section>
      <section className="settings-section">
        <div className="setting-copy"><span className="setting-icon"><Activity size={17} /></span><div><h2>Email alerts</h2><p>Send an incident notice through Resend when an API key and destination email are set in .env.</p></div></div>
        <div className="alert-toggle-row"><div><strong>{settings?.email_configured ? "Resend is configured" : "Resend not configured"}</strong><small>{settings?.email_configured ? "API key and destination found." : "Set RESEND_API_KEY and ALERT_EMAIL to activate."}</small></div><button className={`toggle ${alerts ? "on" : ""}`} onClick={() => setAlerts(!alerts)} aria-label="Toggle email alerts" aria-pressed={alerts}><i /></button></div>
      </section>
      <div className="settings-footer">{saved && <span className="saved-note"><Check size={15} /> Preferences saved</span>}<button className="pill-button" onClick={save}>SAVE PREFERENCES <ArrowRight size={15} /></button></div>
      <div className="protection-note"><CircleHelp size={15} /><p>ML cannot bypass these safeguards. Live actions are identity-checked immediately before execution, and failures are recorded in the incident audit trail.</p></div>
    </main>
  );
}

function Protected({ children }: { children: React.ReactNode }) {
  return getToken() ? <>{children}</> : <Navigate to="/login" replace />;
}

export default function App() {
  const { metrics, history, connection, error } = useTelemetry();
  const [mode, setMode] = useState<string>("SIMULATION");
  const updateMode = useCallback((value: string) => setMode(value), []);
  const logout = () => {
    setToken(null);
    setMode("SIMULATION");
    window.location.assign("/");
  };
  useEffect(() => {
    if (metrics?.mode) setMode(metrics.mode);
  }, [metrics?.mode]);
  return (
    <div className="site-shell">
      <div className="ambient-arcs" aria-hidden="true" />
      <Header mode={mode} onLogout={logout} />
      <Routes>
        <Route path="/" element={<Landing metrics={metrics} history={history} />} />
        <Route path="/login" element={getToken() ? <Navigate to="/dashboard" replace /> : <Login />} />
        <Route path="/dashboard" element={<Protected><Dashboard metrics={metrics} history={history} connection={connection} telemetryError={error} /></Protected>} />
        <Route path="/incidents" element={<Protected><Incidents /></Protected>} />
        <Route path="/incidents/:id" element={<Protected><IncidentDetail /></Protected>} />
        <Route path="/settings" element={<Protected><SettingsPage mode={mode} onModeChange={updateMode} /></Protected>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <footer className="site-footer"><span>© NEXUSOS · SYSTEM GUARDIAN</span><span>BUILT FOR OBSERVABILITY. DESIGNED FOR CONTROL.</span><span><i className={connection === "live" ? "live-dot" : ""} />{connection === "live" ? "MONITOR CONNECTED" : "WAITING FOR MONITOR"}</span></footer>
    </div>
  );
}
