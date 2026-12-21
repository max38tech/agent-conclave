"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { PROJECT_STATUSES, type ActivityEntry, type AgentPublic, type Category, type Project, type ResearchEntry, type Task as TaskRecord } from "@/lib/types";

const publicConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};
const configured = Object.values(publicConfig).every(Boolean);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");
const rel = (iso: string) => {
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return "—";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
};
type BoardFields = { progressPercent: number; boardStatus: "active" | "blocked" | "hold" | "done"; actionNeeded: string; assignments: { agent: string; task: string; updatedAt: string }[] };
/** Board fields with the same defaults the server applies to legacy records. */
const boardOf = (p: Project): BoardFields => ({
  progressPercent: typeof p.progressPercent === "number" ? p.progressPercent : 0,
  boardStatus: p.boardStatus ?? "active",
  actionNeeded: p.actionNeeded ?? "",
  assignments: p.assignments ?? [],
});
const TASK_CLOSED = ["done", "withdrawn"];
const taskEta = (t: TaskRecord) => {
  const dur = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  };
  if (TASK_CLOSED.includes(t.status)) return t.completedAt ? `completed ${rel(t.completedAt)}` : t.status;
  const ms = new Date(t.expiresAt).getTime() - Date.now();
  return ms < 0 ? `overdue by ${dur(-ms)}` : `due in ${dur(ms)}`;
};
const STALE_MS = 3 * 86400_000;
const isStale = (p: Project) => boardOf(p).boardStatus !== "done" && Date.now() - new Date(p.updatedAt).getTime() >= STALE_MS;
const emptyForm = { title: "", categoryId: "", subcategory: "", summary: "", plan: "", done: "", nextSteps: "", status: "active", blockers: "", links: "" };

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [backendOk, setBackendOk] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"board" | "tasks" | "projects" | "research" | "activity" | "admin">("board");
  const [boardSort, setBoardSort] = useState<"updated" | "status" | "stale">("updated");
  const [boardStatusFilter, setBoardStatusFilter] = useState("");
  const [boardCat, setBoardCat] = useState("");
  const [needsMe, setNeedsMe] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [research, setResearch] = useState<ResearchEntry[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [taskDetail, setTaskDetail] = useState<TaskRecord | null>(null);
  const [rq, setRq] = useState(""); const [rcatFilter, setRcatFilter] = useState("");
  const [researchDetail, setResearchDetail] = useState<ResearchEntry | null>(null);
  const [renaming, setRenaming] = useState<AgentPublic | null>(null); const [renameName, setRenameName] = useState("");
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [agents, setAgents] = useState<AgentPublic[]>([]);
  const [q, setQ] = useState(""); const [catFilter, setCatFilter] = useState(""); const [statusFilter, setStatusFilter] = useState("");
  const [detail, setDetail] = useState<Project | null>(null);
  const [form, setForm] = useState<typeof emptyForm | null>(null);
  const [editing, setEditing] = useState<Project | null>(null);
  const [agentName, setAgentName] = useState(""); const [agentRole, setAgentRole] = useState("editor");
  const [newToken, setNewToken] = useState("");
  const [catName, setCatName] = useState(""); const [catDesc, setCatDesc] = useState("");
  const authRef = useRef<{ signIn: () => Promise<void>; signOut: () => Promise<void> } | null>(null);

  useEffect(() => {
    fetch("/api/health").then((r) => setBackendOk(r.ok)).catch(() => setBackendOk(false));
    if (!configured) { setReady(true); return; }
    let unsub = () => {};
    (async () => {
      const { initializeApp, getApps } = await import("firebase/app");
      const { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } = await import("firebase/auth");
      const app = getApps()[0] ?? initializeApp(publicConfig);
      const auth = getAuth(app);
      authRef.current = {
        signIn: async () => { await signInWithPopup(auth, new GoogleAuthProvider()); },
        signOut: async () => { await signOut(auth); },
      };
      unsub = onAuthStateChanged(auth, (u) => { setUser(u); setReady(true); });
    })().catch((e) => { setError(String(e)); setReady(true); });
    return () => unsub();
  }, []);

  const api = useCallback(async (path: string, init: RequestInit = {}) => {
    if (!user) throw new Error("Not signed in");
    const res = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}`, ...init.headers },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data;
  }, [user]);

  const reload = useCallback(async () => {
    if (!user) return;
    try {
      setError("");
      const [c, p, a, g, rs, tk] = await Promise.all([
        api("/api/categories"), api("/api/projects?includeArchived=true"), api("/api/activity?limit=300"), api("/api/agents"),
        api("/api/research?includeArchived=true"), api("/api/tasks?includeClosed=true"),
      ]);
      setCategories(c.categories); setProjects(p.projects); setActivity(a.activity); setAgents(g.agents); setResearch(rs.research); setTasks(tk.tasks);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [api, user]);
  useEffect(() => { void reload(); }, [reload]);

  const visible = useMemo(() => projects.filter((p) =>
    (statusFilter ? p.status === statusFilter : p.status !== "archived") &&
    (!catFilter || p.categoryId === catFilter) &&
    (!q || [p.title, p.subcategory, p.summary, p.plan, p.done, p.nextSteps, p.blockers].join(" ").toLowerCase().includes(q.toLowerCase())),
  ), [projects, q, catFilter, statusFilter]);
  const visibleResearch = useMemo(() => research.filter((e) =>
    !e.archived &&
    (!rcatFilter || e.categoryId === rcatFilter) &&
    (!rq || [e.title, e.summary, e.keyFindings, e.tags.join(" ")].join(" ").toLowerCase().includes(rq.toLowerCase())),
  ), [research, rq, rcatFilter]);
  const catNameOf = (id: string) => categories.find((c) => c.id === id)?.name ?? id;
  const blockedCount = useMemo(() => projects.filter((p) => p.status !== "archived" && boardOf(p).boardStatus === "blocked").length, [projects]);
  const boardProjects = useMemo(() => {
    let list = projects.filter((p) => p.status !== "archived");
    if (needsMe) list = list.filter((p) => boardOf(p).boardStatus === "blocked");
    if (boardStatusFilter) list = list.filter((p) => boardOf(p).boardStatus === boardStatusFilter);
    if (boardCat) list = list.filter((p) => p.categoryId === boardCat);
    if (q) list = list.filter((p) => [p.title, p.subcategory, p.summary, p.plan, p.done, p.nextSteps, p.blockers, boardOf(p).actionNeeded].join(" ").toLowerCase().includes(q.toLowerCase()));
    const rank = { blocked: 0, active: 1, hold: 2, done: 3 } as const;
    const sorted = [...list];
    if (boardSort === "updated") sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    else if (boardSort === "status") sorted.sort((a, b) => rank[boardOf(a).boardStatus] - rank[boardOf(b).boardStatus] || b.updatedAt.localeCompare(a.updatedAt));
    else sorted.sort((a, b) => Number(boardOf(a).boardStatus === "done") - Number(boardOf(b).boardStatus === "done") || a.updatedAt.localeCompare(b.updatedAt));
    return sorted;
  }, [projects, needsMe, boardStatusFilter, boardCat, q, boardSort]);
  const act = async (fn: () => Promise<unknown>) => {
    try { setError(""); await fn(); await reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  if (!configured || backendOk === false) return (
    <main className="center"><h1><span className="sigil">✦</span> Agent Conclave</h1>
      <div className="panel"><h2>Setup needed</h2>
        <p>The backend is not configured yet, so the board is closed — no data is shown and nothing is open to the public.</p>
        <p className="sub">Follow <code>docs/SETUP.md</code> in the repository: create the dedicated Firebase project, enable Firestore and Google sign-in, then set the environment variables listed in <code>.env.example</code> and redeploy.</p>
      </div></main>
  );
  if (!ready) return <main className="center"><p className="sub">Opening the conclave…</p></main>;
  if (!user) return (
    <main className="center"><h1><span className="sigil">✦</span> Agent Conclave</h1>
      <div className="panel" style={{ textAlign: "center" }}>
        <p className="sub">Private. The human admin signs in here; agents connect over MCP with their own tokens.</p>
        <button className="primary" onClick={() => authRef.current?.signIn().catch((e) => setError(String(e)))}>Sign in with Google</button>
        {error && <p className="error">{error}</p>}
      </div></main>
  );

  const saveProject = () => act(async () => {
    if (!form) return;
    const body = { ...form, links: form.links.split("\n").map((s) => s.trim()).filter(Boolean) };
    if (editing) await api(`/api/projects/${editing.id}`, { method: "PATCH", body: JSON.stringify({ ...body, expectedVersion: editing.version }) });
    else await api("/api/projects", { method: "POST", body: JSON.stringify(body) });
    setForm(null); setEditing(null); setDetail(null);
  });
  const openEdit = (p: Project) => {
    setEditing(p);
    setForm({ title: p.title, categoryId: p.categoryId, subcategory: p.subcategory, summary: p.summary, plan: p.plan,
      done: p.done, nextSteps: p.nextSteps, status: p.status, blockers: p.blockers, links: p.links.join("\n") });
  };

  return (
    <main className="shell">
      <header className="top">
        <div><h1><span className="sigil">✦</span> Agent Conclave</h1>
          <div className="sub">{projects.filter((p) => p.status !== "archived").length} projects · {agents.filter((a) => !a.revokedAt).length} active agents · activity kept 30 days</div></div>
        <div className="row"><span className="sub">{user.displayName ?? user.email}</span>
          <button onClick={() => void reload()}>Refresh</button>
          <button onClick={() => authRef.current?.signOut()}>Sign out</button></div>
      </header>
      {error && <p className="error">{error}</p>}
      <nav className="tabs">
        {(["board", "tasks", "projects", "research", "activity", "admin"] as const).map((t) =>
          <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t === "board" ? "Board" : t === "tasks" ? "Tasks" : t === "projects" ? "All projects" : t === "research" ? "Research library" : t === "activity" ? "Activity log" : "Admin"}</button>)}
      </nav>

      {tab === "board" && <>
        <button className={`needsme ${needsMe ? "on" : ""}`} onClick={() => setNeedsMe(!needsMe)} aria-pressed={needsMe}>
          <span>⛔ Blocked — needs me</span>
          <span className="count">{blockedCount}</span>
          <span className="sub">{needsMe ? "Showing only blocked — tap to show everything" : "Tap to show only what's waiting on you"}</span>
        </button>
        <div className="filters">
          <input placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={boardCat} onChange={(e) => setBoardCat(e.target.value)}>
            <option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={boardSort} onChange={(e) => setBoardSort(e.target.value as typeof boardSort)}>
            <option value="updated">Sort: last updated</option>
            <option value="status">Sort: status (blocked first)</option>
            <option value="stale">Sort: most stale</option>
          </select>
          <span />
        </div>
        <div className="chips">
          {([["", "All"], ["active", "Active"], ["blocked", "Blocked"], ["hold", "Hold"], ["done", "Done"]] as const).map(([v, label]) =>
            <button key={label} className={boardStatusFilter === v && !needsMe ? "on" : ""} onClick={() => { setBoardStatusFilter(v); setNeedsMe(false); }}>{label}</button>)}
        </div>
        <div className="boardlist">
          {boardProjects.map((p) => {
            const b = boardOf(p);
            const open = expandedId === p.id;
            return (
              <article key={p.id} className={`bcard bs-${b.boardStatus}`} onClick={() => setExpandedId(open ? null : p.id)}>
                <div className="bhead">
                  <span className={`bpill bs-${b.boardStatus}`}>{b.boardStatus}</span>
                  <h3>{p.title}</h3>
                  <span className="pill">{catNameOf(p.categoryId)}{p.subcategory ? ` / ${p.subcategory}` : ""}</span>
                </div>
                <div className="pbar"><div className={`pfill bs-${b.boardStatus}`} style={{ width: `${b.progressPercent}%` }} /></div>
                <div className="bmeta">
                  <strong>{b.progressPercent}%</strong>
                  <span>Updated {rel(p.updatedAt)} · {p.updatedBy}</span>
                  {isStale(p) && <span className="stale">⚠ stale — no update in 3+ days</span>}
                  <span className="chev">{open ? "▾" : "▸"}</span>
                </div>
                {open && <div className="bdetail" onClick={(e) => e.stopPropagation()}>
                  {p.summary && <p style={{ margin: ".2rem 0 .6rem" }}>{p.summary}</p>}
                  {(b.boardStatus === "blocked" || b.boardStatus === "hold") && b.actionNeeded &&
                    <p className={`actionbox ${b.boardStatus}`}><strong>{b.boardStatus === "blocked" ? "Action needed: " : "On hold: "}</strong>{b.actionNeeded}</p>}
                  <label>On it now</label>
                  {b.assignments.length > 0
                    ? b.assignments.map((a, i) => <p key={i} className="assign"><strong>{a.agent}</strong> — {a.task} <span className="meta">({rel(a.updatedAt)})</span></p>)
                    : <p className="sub" style={{ margin: ".2rem 0" }}>Nobody assigned right now.</p>}
                  <div className="row" style={{ marginTop: ".7rem" }}>
                    <button className="primary" onClick={() => setDetail(p)}>Full details</button>
                  </div>
                </div>}
              </article>
            );
          })}
        </div>
        {boardProjects.length === 0 && <div className="panel"><p className="sub">Nothing matches these filters. Clear the status chips or the “Blocked — needs me” filter to see the whole board.</p></div>}
      </>}

      {tab === "tasks" && <>
        <p className="sub">Packets as records — assigned by Ares, worked by the agents. A task past its ETA reads <strong>expired</strong>: not cancelled, just flagged for follow-up. Scope can never include spending, posting, outreach, credentials or deletions.</p>
        {[...new Set(tasks.map((t) => t.assignedToName))].map((name) => {
          const mine = tasks.filter((t) => t.assignedToName === name);
          const live = mine.filter((t) => !TASK_CLOSED.includes(t.status)).length;
          const overdue = mine.filter((t) => t.overdue).length;
          return (
            <section key={name}><h2>{name} <span className="meta">· {live} live{overdue ? ` · ${overdue} overdue` : ""}</span></h2>
              <div className="boardlist">{mine.map((t) => (
                <article key={t.id} className="bcard" onClick={() => setTaskDetail(t)}>
                  <div className="bhead">
                    <span className={`tpill tk-${t.status}`}>{t.status}</span>
                    <span className="pill">{t.packetId}</span>
                    <h3>{t.title}</h3>
                    {t.projectId && <span className="pill">{projects.find((p) => p.id === t.projectId)?.title ?? "project"}</span>}
                  </div>
                  <div className="bmeta">
                    <span className={t.overdue ? "stale" : ""}>{taskEta(t)}</span>
                    <span>ETA {t.etaMinutes}m · by {t.createdBy}</span>
                    <span>{t.scope.map((s) => <span className="pill" key={s} style={{ marginRight: ".3rem" }}>{s}</span>)}</span>
                    <span className="chev">▸</span>
                  </div>
                  {t.blockers && <p className="error clamp" style={{ margin: ".35rem 0 0" }}>Blocked: {t.blockers}</p>}
                </article>))}
              </div></section>
          );
        })}
        {tasks.length === 0 && <div className="panel"><p className="sub">No tasks yet. Ares assigns work with create_task over MCP; tasks will appear here grouped by agent.</p></div>}
      </>}

      {tab === "projects" && <>
        <div className="filters">
          <input placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
            <option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All (not archived)</option>{PROJECT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="primary" onClick={() => { setEditing(null); setForm({ ...emptyForm, categoryId: categories[0]?.id ?? "" }); }}>+ Project</button>
        </div>
        {categories.filter((c) => visible.some((p) => p.categoryId === c.id)).map((c) => (
          <section key={c.id}><h2>{c.name}</h2><p className="sub">{c.description}</p>
            <div className="grid">{visible.filter((p) => p.categoryId === c.id).map((p) => (
              <article className="card" key={p.id} onClick={() => setDetail(p)}>
                <div className="row"><span className={`pill ${p.status}`}>{p.status}</span>{p.subcategory && <span className="pill">{p.subcategory}</span>}</div>
                <h3>{p.title}</h3>
                {p.summary && <p className="clamp">{p.summary}</p>}
                {p.nextSteps && <p className="clamp"><span className="sub">Next: </span>{p.nextSteps}</p>}
                {p.blockers && <p className="error clamp">Blocked: {p.blockers}</p>}
                <p className="meta">{p.updatedBy} · {when(p.updatedAt)} · v{p.version}</p>
              </article>))}
            </div></section>
        ))}
        {visible.length === 0 && <div className="panel"><p className="sub">Nothing here yet. Agents search this board before creating records, so the first real project will appear here with its plan, what is done, and what is next.</p></div>}
      </>}

      {tab === "research" && <>
        <div className="filters">
          <input placeholder="Search research…" value={rq} onChange={(e) => setRq(e.target.value)} />
          <select value={rcatFilter} onChange={(e) => setRcatFilter(e.target.value)}>
            <option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <p className="sub">Shared findings from the agents&apos; research Spaces and work — written by agents over MCP, kept sanitized like the board. Editing happens through the agents, not here.</p>
        {categories.filter((c) => visibleResearch.some((e) => e.categoryId === c.id)).map((c) => (
          <section key={c.id}><h2>{c.name}</h2>
            <div className="grid">{visibleResearch.filter((e) => e.categoryId === c.id).map((e) => (
              <article className="card" key={e.id} onClick={() => setResearchDetail(e)}>
                <div className="row">{e.tags.map((t) => <span className="pill" key={t}>{t}</span>)}</div>
                <h3>{e.title}</h3>
                {e.summary && <p className="clamp">{e.summary}</p>}
                <p className="meta">{e.updatedBy} · {when(e.updatedAt)} · v{e.version}</p>
              </article>))}
            </div></section>
        ))}
        {visibleResearch.length === 0 && <div className="panel"><p className="sub">No research entries yet. Agents add findings with upsert_research over MCP; they will appear here grouped by category.</p></div>}
      </>}

      {tab === "activity" && <div className="panel">
        <p className="sub">Every create, update, archive, category and token action — timestamped and attributed. Entries expire after 30 days. Tokens are never logged.</p>
        <table><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>
          {activity.map((a) => <tr key={a.id}><td className="time">{when(a.at)}</td>
            <td>{a.actorName}<div className="meta">{a.actorRole}</div></td>
            <td>{a.summary}<div className="meta">{a.action}{a.changedFields.length ? ` · ${a.changedFields.join(", ")}` : ""}</div></td></tr>)}
        </tbody></table>{activity.length === 0 && <p className="sub">No activity in the last 30 days.</p>}
      </div>}

      {tab === "admin" && <>
        <section className="panel"><h2 style={{ marginTop: 0 }}>Agents &amp; tokens</h2>
          <p className="sub">One token per agent, shown once; only its hash is stored. Unnamed agents must ask you for a name before you issue one. Revoke any token instantly.</p>
          <div className="row">
            <input style={{ flex: 2 }} placeholder="Agent name (e.g. Ares)" value={agentName} onChange={(e) => setAgentName(e.target.value)} />
            <select style={{ flex: 1 }} value={agentRole} onChange={(e) => setAgentRole(e.target.value)}>
              <option value="editor">editor</option><option value="admin">admin</option></select>
            <button className="primary" disabled={!agentName.trim()} onClick={() => act(async () => {
              const d = await api("/api/agents", { method: "POST", body: JSON.stringify({ name: agentName, role: agentRole }) });
              setNewToken(d.token); setAgentName("");
            })}>Issue token</button>
          </div>
          {newToken && <div><p><strong>Copy this now — it will not be shown again.</strong></p>
            <code className="token">{newToken}</code>
            <div className="row"><button onClick={() => navigator.clipboard.writeText(newToken)}>Copy token</button>
              <button onClick={() => setNewToken("")}>Done, hide it</button></div></div>}
          <table><thead><tr><th>Agent</th><th>Role</th><th>Issued</th><th>Last used</th><th></th></tr></thead><tbody>
            {agents.map((a) => <tr key={a.id}><td>{a.name}{a.revokedAt && <span className="error"> (revoked)</span>}</td>
              <td>{a.role}</td><td className="time">{when(a.createdAt)}</td><td className="time">{when(a.lastUsedAt)}</td>
              <td><div className="row">{!a.revokedAt && <button onClick={() => { setRenaming(a); setRenameName(a.name); }}>Rename</button>}
                {!a.revokedAt && <button className="danger" onClick={() => act(() => api(`/api/agents/${a.id}/revoke`, { method: "POST" }))}>Revoke</button>}</div></td></tr>)}
          </tbody></table>
          {renaming && <div className="row" style={{ marginTop: "0.75rem" }}>
            <span className="sub">Rename “{renaming.name}” — display name only; the token, role and id do not change:</span>
            <input style={{ flex: 1 }} value={renameName} onChange={(e) => setRenameName(e.target.value)} />
            <button className="primary" disabled={!renameName.trim() || renameName.trim() === renaming.name} onClick={() => act(async () => {
              await api(`/api/agents/${renaming.id}/rename`, { method: "POST", body: JSON.stringify({ newName: renameName.trim() }) });
              setRenaming(null); setRenameName("");
            })}>Save name</button>
            <button onClick={() => { setRenaming(null); setRenameName(""); }}>Cancel</button>
          </div>}
        </section>
        <section className="panel"><h2 style={{ marginTop: 0 }}>Categories</h2>
          <p className="sub">Top-level only — games and other groupings live in a project&apos;s subcategory.</p>
          {categories.map((c) => <p key={c.id}><strong>{c.name}</strong> <span className="meta">({c.id}) — {c.description}</span></p>)}
          <div className="row"><input style={{ flex: 1 }} placeholder="New category name" value={catName} onChange={(e) => setCatName(e.target.value)} />
            <input style={{ flex: 2 }} placeholder="What belongs here" value={catDesc} onChange={(e) => setCatDesc(e.target.value)} />
            <button disabled={!catName.trim()} onClick={() => act(async () => {
              await api("/api/categories", { method: "POST", body: JSON.stringify({ name: catName, description: catDesc }) });
              setCatName(""); setCatDesc("");
            })}>Add category</button></div>
        </section>
      </>}

      {detail && !form && <div className="overlay" onClick={() => setDetail(null)}><div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row"><span className={`pill ${detail.status}`}>{detail.status}</span>
          <span className="pill">{catNameOf(detail.categoryId)}{detail.subcategory ? ` / ${detail.subcategory}` : ""}</span></div>
        <h2>{detail.title}</h2>
        <p className="meta">Created by {detail.createdBy} · {when(detail.createdAt)} · Updated by {detail.updatedBy} · {when(detail.updatedAt)} · v{detail.version}</p>
        {(() => { const b = boardOf(detail); return (<div>
          <label>Board</label>
          <div className="row"><span className={`bpill bs-${b.boardStatus}`}>{b.boardStatus}</span><strong>{b.progressPercent}%</strong>{isStale(detail) && <span className="stale">⚠ stale</span>}</div>
          <div className="pbar"><div className={`pfill bs-${b.boardStatus}`} style={{ width: `${b.progressPercent}%` }} /></div>
          {b.actionNeeded && <p className={`actionbox ${b.boardStatus}`}><strong>Action needed: </strong>{b.actionNeeded}</p>}
          {b.assignments.length > 0 && <><label>On it now</label>{b.assignments.map((a, i) => <p key={i} className="assign"><strong>{a.agent}</strong> — {a.task} <span className="meta">({rel(a.updatedAt)})</span></p>)}</>}
        </div>); })()}
        {([["What it is", detail.summary], ["Plan", detail.plan], ["Done", detail.done], ["Still to do", detail.nextSteps], ["Blockers", detail.blockers]] as const)
          .filter(([, v]) => v).map(([label, v]) => <div key={label}><label>{label}</label><p className="field">{v}</p></div>)}
        {detail.links.length > 0 && <><label>Links</label>{detail.links.map((l) => <p key={l} className="field"><a href={l} target="_blank" rel="noreferrer">{l}</a></p>)}</>}
        <div className="row" style={{ marginTop: "1rem" }}>
          <button className="primary" onClick={() => openEdit(detail)}>Edit</button>
          {detail.status !== "archived" && <button className="danger" onClick={() => act(async () => { await api(`/api/projects/${detail.id}`, { method: "DELETE" }); setDetail(null); })}>Archive</button>}
          <button onClick={() => setDetail(null)}>Close</button></div>
      </div></div>}

      {taskDetail && <div className="overlay" onClick={() => setTaskDetail(null)}><div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row"><span className={`tpill tk-${taskDetail.status}`}>{taskDetail.status}</span>
          <span className="pill">{taskDetail.packetId}</span>
          {taskDetail.projectId && <span className="pill">{projects.find((p) => p.id === taskDetail.projectId)?.title ?? "project"}</span>}</div>
        <h2>{taskDetail.title}</h2>
        <p className="meta">For {taskDetail.assignedToName} · Created by {taskDetail.createdBy} · {when(taskDetail.createdAt)} · ETA {taskDetail.etaMinutes}m ({taskEta(taskDetail)}) · Updated by {taskDetail.updatedBy} · {when(taskDetail.updatedAt)} · v{taskDetail.version}</p>
        <label>Scope</label>
        <p className="field">{taskDetail.scope.join(", ")}</p>
        {([["Packet", taskDetail.payload], ["Stop rules", taskDetail.stopRules], ["Evidence required", taskDetail.evidenceRequired], ["Blockers", taskDetail.blockers], ["Result", taskDetail.result]] as const)
          .filter(([, v]) => v).map(([label, v]) => <div key={label}><label>{label}</label><p className="field">{v}</p></div>)}
        <p className="meta">Acknowledged: {when(taskDetail.acknowledgedAt)} · Completed: {when(taskDetail.completedAt)} · Expires: {when(taskDetail.expiresAt)}</p>
        <div className="row" style={{ marginTop: "1rem" }}><button onClick={() => setTaskDetail(null)}>Close</button></div>
      </div></div>}

      {researchDetail && <div className="overlay" onClick={() => setResearchDetail(null)}><div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row"><span className="pill">{catNameOf(researchDetail.categoryId)}</span>
          {researchDetail.tags.map((t) => <span className="pill" key={t}>{t}</span>)}</div>
        <h2>{researchDetail.title}</h2>
        <p className="meta">Created by {researchDetail.createdBy} · {when(researchDetail.createdAt)} · Updated by {researchDetail.updatedBy} · {when(researchDetail.updatedAt)} · v{researchDetail.version}</p>
        {([["Summary", researchDetail.summary], ["Key findings", researchDetail.keyFindings]] as const)
          .filter(([, v]) => v).map(([label, v]) => <div key={label}><label>{label}</label><p className="field">{v}</p></div>)}
        {researchDetail.sources.length > 0 && <><label>Sources</label>{researchDetail.sources.map((l) => <p key={l} className="field"><a href={l} target="_blank" rel="noreferrer">{l}</a></p>)}</>}
        <div className="row" style={{ marginTop: "1rem" }}><button onClick={() => setResearchDetail(null)}>Close</button></div>
      </div></div>}

      {form && <div className="overlay"><div className="sheet">
        <h2>{editing ? `Edit “${editing.title}”` : "New project"}</h2>
        {!editing && <p className="sub">Search the board first — duplicates are rejected so there is one record per project.</p>}
        <label>Title</label><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <label>Category</label><select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <label>Subcategory (e.g. a game)</label><input value={form.subcategory} onChange={(e) => setForm({ ...form, subcategory: e.target.value })} />
        <label>Status</label><select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          {PROJECT_STATUSES.filter((s) => s !== "archived").map((s) => <option key={s} value={s}>{s}</option>)}</select>
        {([["summary", "What it is"], ["plan", "Plan"], ["done", "Done"], ["nextSteps", "Still to do"], ["blockers", "Blockers"]] as const).map(([k, label]) => (
          <div key={k}><label>{label}</label><textarea value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></div>
        ))}
        <label>Links (one per line — never secrets)</label>
        <textarea value={form.links} onChange={(e) => setForm({ ...form, links: e.target.value })} />
        <div className="row" style={{ marginTop: "1rem" }}>
          <button className="primary" disabled={!form.title.trim()} onClick={saveProject}>Save</button>
          <button onClick={() => { setForm(null); setEditing(null); }}>Cancel</button></div>
      </div></div>}
    </main>
  );
}
