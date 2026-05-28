"use client";

import { motion, AnimatePresence } from "framer-motion";
import {
    Shield, Activity, CheckCircle2,
    RefreshCw, Clock, History, XCircle,
    Loader2, AlertTriangle, Zap, ChevronDown, GitBranch,
    Play, Brain, Wrench,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useState, useEffect, useCallback } from "react";

// ── Types ──────────────────────────────────────────────────────────────────────

type Tab = "standalone" | "monitor" | "history";

type AlertSource   = "prometheus" | "pagerduty" | "loki" | "grafana";
type Severity      = "critical" | "high" | "medium" | "low";
type Playbook      = "auto" | "rollback" | "restart" | "scale" | "flush_pool" | "isolate_node";

interface JobStatus {
    job_id:             string;
    status:             string;
    phase:              string | null;
    incident_id:        string | null;
    error:              string | null;
    created_at:         string | null;
    completed_at:       string | null;
    duration_s:         number | null;
    confidence:         number | null;
    root_cause:         string | null;
    auto_remediable:    boolean | null;
    remediation_status: string | null;
    actions_taken:      string[] | null;
    normalised:         boolean | null;
}

interface PipelineHistory {
    pipeline_id:   string;
    status:        string;
    current_stage: string | null;
    stages:        Record<string, string>;
    service:       string;
    started_at:    string | null;
    completed_at:  string | null;
}

// ── Constants ──────────────────────────────────────────────────────────────────

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000/api/v1";

const SOURCES: { value: AlertSource; label: string }[] = [
    { value: "prometheus", label: "Prometheus" },
    { value: "pagerduty",  label: "PagerDuty"  },
    { value: "loki",       label: "Loki"        },
    { value: "grafana",    label: "Grafana"     },
];

const SEVERITIES: { value: Severity; label: string; color: string }[] = [
    { value: "critical", label: "Critical", color: "text-rose-400"   },
    { value: "high",     label: "High",     color: "text-orange-400" },
    { value: "medium",   label: "Medium",   color: "text-amber-400"  },
    { value: "low",      label: "Low",      color: "text-emerald-400"},
];

const PLAYBOOKS: { value: Playbook; label: string; description: string }[] = [
    { value: "auto",         label: "Auto",         description: "Agent picks best playbook" },
    { value: "rollback",     label: "Rollback",     description: "kubectl rollout undo" },
    { value: "restart",      label: "Restart",      description: "kubectl rollout restart" },
    { value: "scale",        label: "Scale",        description: "Double replica count" },
    { value: "flush_pool",   label: "Flush Pool",   description: "Reset connection pool" },
    { value: "isolate_node", label: "Isolate Node", description: "Cordon + drain node" },
];

const container = { hidden: { opacity: 0 }, visible: { opacity: 1, transition: { staggerChildren: 0.08 } } };
const item      = { hidden: { opacity: 0, y: 16 }, visible: { opacity: 1, y: 0 } };

// ── Helpers ────────────────────────────────────────────────────────────────────

function authHeaders(): Record<string, string> {
    const token = typeof window !== "undefined" ? localStorage.getItem("auth_token") : null;
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (token) h["Authorization"] = `Bearer ${token}`;
    return h;
}

function statusColor(s: string) {
    switch (s) {
        case "completed": case "resolved": case "success":  return "bg-emerald-500/10 text-emerald-400";
        case "failed":    case "escalated":                  return "bg-rose-500/10 text-rose-400";
        case "running":   case "analyzing": case "remediating": return "bg-cyan-500/10 text-cyan-400";
        case "queued":                                       return "bg-amber-500/10 text-amber-400";
        default:                                             return "bg-white/5 text-muted-foreground";
    }
}

function statusDot(s: string) {
    switch (s) {
        case "completed": case "resolved": case "success":  return "bg-emerald-400";
        case "failed":    case "escalated":                  return "bg-rose-400";
        case "running":   case "analyzing": case "remediating": return "bg-cyan-400 animate-pulse";
        case "queued":                                       return "bg-amber-400 animate-pulse";
        default:                                             return "bg-white/20";
    }
}

function phaseIcon(phase: string | null) {
    switch (phase) {
        case "ingest":    return <Zap        className="w-3.5 h-3.5" />;
        case "rca":       return <Brain      className="w-3.5 h-3.5" />;
        case "remediate": return <Wrench     className="w-3.5 h-3.5" />;
        default:          return <Activity   className="w-3.5 h-3.5" />;
    }
}

function severityColor(severity: string) {
    switch (severity) {
        case "critical": return "bg-rose-500/10 text-rose-400 border-rose-500/20";
        case "high":     return "bg-orange-500/10 text-orange-400 border-orange-500/20";
        case "medium":   return "bg-amber-500/10 text-amber-400 border-amber-500/20";
        case "low":      return "bg-emerald-500/10 text-emerald-400 border-emerald-500/20";
        default:         return "bg-white/5 text-muted-foreground border-white/10";
    }
}

// ── Job Result Card ────────────────────────────────────────────────────────────

function JobCard({ job, onRemediate }: { job: JobStatus; onRemediate?: (incidentId: string) => void }) {
    return (
        <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="rounded-xl border border-white/8 bg-white/[0.02] p-4 space-y-3"
        >
            {/* Top row */}
            <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-1.5 text-muted-foreground">
                    {phaseIcon(job.phase)}
                    <span className="text-xs font-mono">{job.job_id.slice(0, 20)}</span>
                </div>
                <Badge className={`text-[10px] border-0 ml-auto ${statusColor(job.status)}`}>
                    {job.status}
                </Badge>
                {job.phase && (
                    <Badge className="text-[10px] bg-white/5 text-muted-foreground border-0 capitalize">
                        {job.phase}
                    </Badge>
                )}
            </div>

            {/* Incident ID */}
            {job.incident_id && (
                <p className="text-[11px] text-muted-foreground font-mono">
                    incident: <span className="text-white/60">{job.incident_id}</span>
                </p>
            )}

            {/* RCA results */}
            {job.root_cause && (
                <div className="bg-white/5 rounded-lg p-3 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Root Cause</p>
                    <p className="text-sm text-white leading-snug">{job.root_cause}</p>
                    {job.confidence !== null && (
                        <div className="flex items-center gap-2 mt-1">
                            <div className="flex-1 h-1.5 bg-white/10 rounded-full overflow-hidden">
                                <div
                                    className={`h-full rounded-full transition-all ${job.confidence >= 0.8 ? "bg-emerald-400" : job.confidence >= 0.5 ? "bg-amber-400" : "bg-rose-400"}`}
                                    style={{ width: `${(job.confidence * 100).toFixed(0)}%` }}
                                />
                            </div>
                            <span className={`text-xs font-medium ${job.confidence >= 0.8 ? "text-emerald-400" : job.confidence >= 0.5 ? "text-amber-400" : "text-rose-400"}`}>
                                {(job.confidence * 100).toFixed(0)}% confidence
                            </span>
                        </div>
                    )}
                    {job.auto_remediable !== null && (
                        <p className="text-[11px] mt-1">
                            <span className="text-muted-foreground">Auto-remediable: </span>
                            <span className={job.auto_remediable ? "text-emerald-400" : "text-amber-400"}>
                                {job.auto_remediable ? "Yes" : "No — human review needed"}
                            </span>
                        </p>
                    )}
                </div>
            )}

            {/* Remediation results */}
            {job.remediation_status && (
                <div className="bg-white/5 rounded-lg p-3 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Remediation</p>
                    <Badge className={`text-[10px] border-0 ${statusColor(job.remediation_status)}`}>
                        {job.remediation_status}
                    </Badge>
                    {job.actions_taken && job.actions_taken.length > 0 && (
                        <ul className="mt-1.5 space-y-1">
                            {job.actions_taken.map((a, i) => (
                                <li key={i} className="text-xs text-white/70 flex items-start gap-1.5">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                                    {a}
                                </li>
                            ))}
                        </ul>
                    )}
                    {job.normalised !== null && (
                        <p className="text-[11px]">
                            <span className="text-muted-foreground">Metrics normalised: </span>
                            <span className={job.normalised ? "text-emerald-400" : "text-rose-400"}>
                                {job.normalised ? "Yes" : "No — escalated"}
                            </span>
                        </p>
                    )}
                </div>
            )}

            {/* Error */}
            {job.error && (
                <p className="text-xs text-rose-400 bg-rose-500/5 rounded p-2 border border-rose-500/15">
                    {job.error}
                </p>
            )}

            {/* Footer */}
            <div className="flex items-center gap-3 pt-1">
                {job.duration_s !== null && (
                    <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {job.duration_s.toFixed(1)}s
                    </span>
                )}
                {job.created_at && (
                    <span className="text-[10px] text-muted-foreground">
                        {new Date(job.created_at).toLocaleTimeString()}
                    </span>
                )}
                {/* Manual remediate button — only if RCA done and incident_id present and no remediation yet */}
                {job.phase === "rca" && job.status === "completed" && job.incident_id && onRemediate && (
                    <Button
                        onClick={() => onRemediate(job.incident_id!)}
                        className="ml-auto bg-violet-500/10 text-violet-400 border border-violet-500/20 hover:bg-violet-500/20 text-xs h-7 px-3"
                    >
                        <Wrench className="w-3 h-3 mr-1" /> Remediate
                    </Button>
                )}
            </div>
        </motion.div>
    );
}

// ── Standalone Tab ─────────────────────────────────────────────────────────────

function StandaloneTab() {
    // Form fields
    const [source,    setSource]    = useState<AlertSource>("prometheus");
    const [service,   setService]   = useState("");
    const [severity,  setSeverity]  = useState<Severity>("high");
    const [alertName, setAlertName] = useState("");
    const [rawLog,    setRawLog]    = useState("");

    // Submission state
    const [submitting, setSubmitting] = useState(false);
    const [error,      setError]      = useState<string | null>(null);
    const [jobs,       setJobs]       = useState<JobStatus[]>([]);

    // Remediate modal state
    const [remIncident,  setRemIncident]  = useState<string | null>(null);
    const [remPlaybook,  setRemPlaybook]  = useState<Playbook>("auto");
    const [remSubmitting,setRemSubmitting]= useState(false);
    const [remError,     setRemError]     = useState<string | null>(null);

    // Poll active jobs
    const pollJob = useCallback(async (jobId: string) => {
        const MAX_POLLS = 120;
        let polls = 0;
        const interval = setInterval(async () => {
            polls++;
            try {
                const res = await fetch(`${API_BASE}/agents/sre/jobs/${jobId}`, {
                    headers: authHeaders(), credentials: "include",
                });
                if (!res.ok) { clearInterval(interval); return; }
                const data: JobStatus = await res.json();
                setJobs(prev => {
                    const idx = prev.findIndex(j => j.job_id === jobId);
                    if (idx === -1) return [...prev, data];
                    const next = [...prev];
                    next[idx] = data;
                    return next;
                });
                if (data.status === "completed" || data.status === "failed") {
                    clearInterval(interval);
                }
            } catch { clearInterval(interval); }
            if (polls >= MAX_POLLS) clearInterval(interval);
        }, 3000);
    }, []);

    async function handleIngest() {
        if (!service.trim())   { setError("Service name is required."); return; }
        if (!alertName.trim()) { setError("Alert name is required."); return; }
        setError(null);
        setSubmitting(true);
        try {
            const res = await fetch(`${API_BASE}/agents/sre/ingest`, {
                method: "POST",
                headers: authHeaders(),
                credentials: "include",
                body: JSON.stringify({
                    source,
                    service:    service.trim(),
                    severity,
                    alert_name: alertName.trim(),
                    labels:     rawLog ? { raw_log: rawLog } : {},
                    annotations: {},
                    raw_payload: {},
                }),
            });
            const json = await res.json();
            if (!res.ok) { setError(json.detail ?? "Failed to ingest alert."); return; }

            // Add placeholder job immediately
            const placeholder: JobStatus = {
                job_id:             json.job_id,
                status:             "queued",
                phase:              "ingest",
                incident_id:        json.incident_id ?? null,
                error:              null,
                created_at:         new Date().toISOString(),
                completed_at:       null,
                duration_s:         null,
                confidence:         null,
                root_cause:         null,
                auto_remediable:    null,
                remediation_status: null,
                actions_taken:      null,
                normalised:         null,
            };
            setJobs(prev => [placeholder, ...prev]);
            pollJob(json.job_id);
        } catch (e) {
            setError(e instanceof Error ? e.message : "Network error");
        } finally {
            setSubmitting(false);
        }
    }

    async function handleRemediate() {
        if (!remIncident) return;
        setRemSubmitting(true);
        setRemError(null);
        try {
            const res = await fetch(`${API_BASE}/agents/sre/remediate`, {
                method: "POST",
                headers: authHeaders(),
                credentials: "include",
                body: JSON.stringify({ incident_id: remIncident, playbook: remPlaybook }),
            });
            const json = await res.json();
            if (!res.ok) { setRemError(json.detail ?? "Remediation failed."); return; }

            const placeholder: JobStatus = {
                job_id:             json.job_id,
                status:             "queued",
                phase:              "remediate",
                incident_id:        remIncident,
                error:              null,
                created_at:         new Date().toISOString(),
                completed_at:       null,
                duration_s:         null,
                confidence:         null,
                root_cause:         null,
                auto_remediable:    null,
                remediation_status: null,
                actions_taken:      null,
                normalised:         null,
            };
            setJobs(prev => [placeholder, ...prev]);
            pollJob(json.job_id);
            setRemIncident(null);
        } catch (e) {
            setRemError(e instanceof Error ? e.message : "Network error");
        } finally {
            setRemSubmitting(false);
        }
    }

    return (
        <div className="space-y-5">
            {/* Ingest form */}
            <Card className="bg-card border-white/8">
                <CardHeader>
                    <CardTitle className="text-white text-base flex items-center gap-2">
                        <Zap className="w-4 h-4 text-cyan-400" />
                        Ingest Alert
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    {/* Source + Severity row */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs text-muted-foreground mb-1.5 block">Alert Source</label>
                            <div className="relative">
                                <select
                                    value={source}
                                    onChange={e => setSource(e.target.value as AlertSource)}
                                    className="w-full appearance-none bg-white/5 border border-white/10 text-white text-sm rounded-lg px-3 py-2 pr-8 focus:outline-none focus:border-cyan-500/50"
                                >
                                    {SOURCES.map(s => (
                                        <option key={s.value} value={s.value} className="bg-[#0a0f1a]">
                                            {s.label}
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                            </div>
                        </div>
                        <div>
                            <label className="text-xs text-muted-foreground mb-1.5 block">Severity</label>
                            <div className="relative">
                                <select
                                    value={severity}
                                    onChange={e => setSeverity(e.target.value as Severity)}
                                    className="w-full appearance-none bg-white/5 border border-white/10 text-white text-sm rounded-lg px-3 py-2 pr-8 focus:outline-none focus:border-cyan-500/50"
                                >
                                    {SEVERITIES.map(s => (
                                        <option key={s.value} value={s.value} className="bg-[#0a0f1a]">
                                            {s.label}
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                            </div>
                        </div>
                    </div>

                    {/* Service + Alert name */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs text-muted-foreground mb-1.5 block">Service Name</label>
                            <Input
                                value={service}
                                onChange={e => setService(e.target.value)}
                                placeholder="api / worker / db"
                                className="bg-white/5 border-white/10 text-white placeholder:text-muted-foreground font-mono text-sm"
                            />
                        </div>
                        <div>
                            <label className="text-xs text-muted-foreground mb-1.5 block">Alert Name</label>
                            <Input
                                value={alertName}
                                onChange={e => setAlertName(e.target.value)}
                                placeholder="HighCPU / OOMKilled"
                                className="bg-white/5 border-white/10 text-white placeholder:text-muted-foreground font-mono text-sm"
                            />
                        </div>
                    </div>

                    {/* Optional raw log */}
                    <div>
                        <label className="text-xs text-muted-foreground mb-1.5 block">
                            Raw Log / Context <span className="text-white/30">(optional)</span>
                        </label>
                        <textarea
                            value={rawLog}
                            onChange={e => setRawLog(e.target.value)}
                            rows={3}
                            placeholder="Paste relevant log lines or error trace…"
                            className="w-full bg-white/5 border border-white/10 text-white text-xs rounded-lg px-3 py-2 font-mono placeholder:text-muted-foreground focus:outline-none focus:border-cyan-500/50 resize-none"
                        />
                    </div>

                    {error && (
                        <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
                            {error}
                        </p>
                    )}

                    <Button
                        onClick={handleIngest}
                        disabled={submitting}
                        className="w-full bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 hover:bg-cyan-500/25 transition-all"
                    >
                        {submitting
                            ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Ingesting…</>
                            : <><Play    className="w-4 h-4 mr-2" /> Ingest &amp; Analyse</>
                        }
                    </Button>
                </CardContent>
            </Card>

            {/* Jobs from this session */}
            {jobs.length > 0 && (
                <div className="space-y-3">
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-1">Session Jobs</p>
                    {jobs.map(job => (
                        <JobCard
                            key={job.job_id}
                            job={job}
                            onRemediate={incId => setRemIncident(incId)}
                        />
                    ))}
                </div>
            )}

            {/* Remediate modal */}
            <AnimatePresence>
                {remIncident && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
                        onClick={() => setRemIncident(null)}
                    >
                        <motion.div
                            initial={{ scale: 0.95, y: 12 }}
                            animate={{ scale: 1, y: 0 }}
                            exit={{ scale: 0.95, y: 12 }}
                            className="bg-[#0d1117] border border-white/10 rounded-2xl p-6 w-full max-w-md mx-4 space-y-4"
                            onClick={e => e.stopPropagation()}
                        >
                            <div className="flex items-center gap-2">
                                <Wrench className="w-5 h-5 text-violet-400" />
                                <h3 className="text-white font-semibold">Manual Remediation</h3>
                            </div>
                            <p className="text-xs text-muted-foreground font-mono">incident: {remIncident}</p>

                            <div>
                                <label className="text-xs text-muted-foreground mb-2 block">Playbook</label>
                                <div className="grid grid-cols-2 gap-2">
                                    {PLAYBOOKS.map(p => (
                                        <button
                                            key={p.value}
                                            onClick={() => setRemPlaybook(p.value)}
                                            className={`text-left p-2.5 rounded-lg border text-xs transition-all ${remPlaybook === p.value ? "bg-violet-500/15 border-violet-500/40 text-violet-300" : "bg-white/5 border-white/8 text-muted-foreground hover:border-white/20"}`}
                                        >
                                            <p className="font-medium">{p.label}</p>
                                            <p className="text-[10px] opacity-70 mt-0.5">{p.description}</p>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {remError && (
                                <p className="text-xs text-rose-400 bg-rose-500/5 rounded p-2 border border-rose-500/15">{remError}</p>
                            )}

                            <div className="flex gap-2 pt-1">
                                <Button
                                    onClick={() => setRemIncident(null)}
                                    className="flex-1 bg-white/5 text-muted-foreground border border-white/10 hover:bg-white/10"
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={handleRemediate}
                                    disabled={remSubmitting}
                                    className="flex-1 bg-violet-500/15 text-violet-400 border border-violet-500/30 hover:bg-violet-500/25"
                                >
                                    {remSubmitting
                                        ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Sending…</>
                                        : <><Wrench  className="w-4 h-4 mr-2" /> Execute</>
                                    }
                                </Button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

// ── Monitor Tab ────────────────────────────────────────────────────────────────

function MonitorTab() {
    const [jobId,      setJobId]      = useState("");
    const [polledJob,  setPolledJob]  = useState<JobStatus | null>(null);
    const [polling,    setPolling]    = useState(false);
    const [pollError,  setPollError]  = useState<string | null>(null);

    // Quick actions: restart/rollback by incident_id
    const [incidentId,    setIncidentId]    = useState("");
    const [actionPlaybook,setActionPlaybook]= useState<Playbook>("restart");
    const [actionLoading, setActionLoading] = useState(false);
    const [actionResult,  setActionResult]  = useState<{ ok: boolean; text: string } | null>(null);

    async function handlePoll() {
        if (!jobId.trim()) return;
        setPolling(true);
        setPollError(null);
        try {
            const res = await fetch(`${API_BASE}/agents/sre/jobs/${jobId.trim()}`, {
                headers: authHeaders(), credentials: "include",
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setPollError(err.detail ?? "Job not found.");
                return;
            }
            setPolledJob(await res.json());
        } catch (e) {
            setPollError(e instanceof Error ? e.message : "Network error");
        } finally {
            setPolling(false);
        }
    }

    async function handleQuickAction() {
        if (!incidentId.trim()) return;
        setActionLoading(true);
        setActionResult(null);
        try {
            const res = await fetch(`${API_BASE}/agents/sre/remediate`, {
                method: "POST",
                headers: authHeaders(),
                credentials: "include",
                body: JSON.stringify({ incident_id: incidentId.trim(), playbook: actionPlaybook }),
            });
            const json = await res.json();
            if (!res.ok) {
                setActionResult({ ok: false, text: json.detail ?? "Failed." });
                return;
            }
            setActionResult({ ok: true, text: `Job ${json.job_id?.slice(0, 12)} queued` });
        } catch (e) {
            setActionResult({ ok: false, text: e instanceof Error ? e.message : "Network error" });
        } finally {
            setActionLoading(false);
            setTimeout(() => setActionResult(null), 6000);
        }
    }

    return (
        <div className="space-y-5">
            {/* Job poll */}
            <Card className="bg-card border-white/8">
                <CardHeader>
                    <CardTitle className="text-white text-base flex items-center gap-2">
                        <Activity className="w-4 h-4 text-amber-400" />
                        Poll Job Status
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex gap-2">
                        <Input
                            value={jobId}
                            onChange={e => setJobId(e.target.value)}
                            onKeyDown={e => e.key === "Enter" && handlePoll()}
                            placeholder="ingest_abc123 / rca_abc123 / rem_abc123"
                            className="bg-white/5 border-white/10 text-white placeholder:text-muted-foreground font-mono text-sm flex-1"
                        />
                        <Button
                            onClick={handlePoll}
                            disabled={polling}
                            className="bg-amber-500/10 text-amber-400 border border-amber-500/20 hover:bg-amber-500/20 shrink-0"
                        >
                            {polling ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                        </Button>
                    </div>
                    {pollError && (
                        <p className="text-xs text-rose-400">{pollError}</p>
                    )}
                    {polledJob && <JobCard job={polledJob} />}
                </CardContent>
            </Card>

            {/* Quick actions */}
            <Card className="bg-card border-white/8">
                <CardHeader>
                    <CardTitle className="text-white text-base flex items-center gap-2">
                        <Wrench className="w-4 h-4 text-violet-400" />
                        Quick Remediation
                        <span className="text-xs text-muted-foreground font-normal ml-1">Run a playbook against an incident</span>
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div>
                        <label className="text-xs text-muted-foreground mb-1.5 block">Incident ID</label>
                        <Input
                            value={incidentId}
                            onChange={e => setIncidentId(e.target.value)}
                            placeholder="inc_abc123def456"
                            className="bg-white/5 border-white/10 text-white placeholder:text-muted-foreground font-mono text-sm"
                        />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {PLAYBOOKS.map(p => (
                            <button
                                key={p.value}
                                onClick={() => setActionPlaybook(p.value)}
                                className={`text-left p-2.5 rounded-lg border text-xs transition-all ${actionPlaybook === p.value ? "bg-violet-500/15 border-violet-500/40 text-violet-300" : "bg-white/5 border-white/8 text-muted-foreground hover:border-white/20"}`}
                            >
                                <p className="font-medium">{p.label}</p>
                                <p className="text-[10px] opacity-70 mt-0.5">{p.description}</p>
                            </button>
                        ))}
                    </div>

                    <AnimatePresence>
                        {actionResult && (
                            <motion.div
                                initial={{ opacity: 0, y: -6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -6 }}
                                className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm ${actionResult.ok ? "bg-emerald-500/5 border-emerald-500/20 text-emerald-400" : "bg-rose-500/5 border-rose-500/20 text-rose-400"}`}
                            >
                                {actionResult.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
                                {actionResult.text}
                            </motion.div>
                        )}
                    </AnimatePresence>

                    <div className="flex gap-2">
                        <Button
                            onClick={handleQuickAction}
                            disabled={actionLoading || !incidentId.trim()}
                            className="bg-violet-500/10 text-violet-400 border border-violet-500/20 hover:bg-violet-500/20 w-full"
                        >
                            {actionLoading
                                ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Queuing…</>
                                : <><Wrench  className="w-4 h-4 mr-2" /> Execute {PLAYBOOKS.find(p => p.value === actionPlaybook)?.label}</>
                            }
                        </Button>
                    </div>
                </CardContent>
            </Card>
        </div>
    );
}

// ── History Tab ────────────────────────────────────────────────────────────────

function HistoryTab() {
    const [sreJobs,         setSreJobs]         = useState<JobStatus[]>([]);
    const [pipelineHistory, setPipelineHistory] = useState<PipelineHistory[]>([]);
    const [sreLoading,      setSreLoading]      = useState(false);
    const [pipelineLoading, setPipelineLoading] = useState(false);
    const [sreError,        setSreError]        = useState<string | null>(null);
    const [pipelineError,   setPipelineError]   = useState<string | null>(null);

    const fetchSreHistory = useCallback(async () => {
        setSreLoading(true);
        setSreError(null);
        try {
            const res = await fetch(`${API_BASE}/agents/sre/history?limit=20`, {
                headers: authHeaders(), credentials: "include",
            });
            if (!res.ok) { setSreError("Failed to load SRE history."); return; }
            const data = await res.json();
            setSreJobs(data.jobs ?? []);
        } catch { setSreError("Network error."); }
        finally { setSreLoading(false); }
    }, []);

    const fetchPipelineHistory = useCallback(async () => {
        setPipelineLoading(true);
        setPipelineError(null);
        try {
            const res = await fetch(`${API_BASE}/agents/pipeline/history?limit=20`, {
                headers: authHeaders(), credentials: "include",
            });
            if (!res.ok) { setPipelineError("Failed to load pipeline history."); return; }
            const data = await res.json();
            setPipelineHistory(data.pipelines ?? []);
        } catch { setPipelineError("Network error."); }
        finally { setPipelineLoading(false); }
    }, []);

    useEffect(() => {
        fetchSreHistory();
        fetchPipelineHistory();
    }, [fetchSreHistory, fetchPipelineHistory]);

    const STAGE_LABELS: Record<string, string> = {
        sre_monitor:     "SRE Monitor",
        testing_initial: "Initial Tests",
        code_refactor:   "Refactor",
        testing_verify:  "Verify",
        sre_remediate:   "SRE Restart",
    };

    return (
        <div className="space-y-6">
            {/* SRE Job History */}
            <Card className="bg-card border-white/5">
                <CardHeader className="flex flex-row items-center justify-between">
                    <CardTitle className="text-white text-base flex items-center gap-2">
                        <Shield className="w-4 h-4 text-cyan-400" />
                        SRE Job History
                    </CardTitle>
                    <Button
                        onClick={fetchSreHistory}
                        disabled={sreLoading}
                        className="bg-white/5 text-muted-foreground border border-white/10 hover:bg-white/10 text-xs h-8"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${sreLoading ? "animate-spin" : ""}`} />
                        Refresh
                    </Button>
                </CardHeader>
                <CardContent>
                    {sreLoading ? (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground py-10 justify-center">
                            <Loader2 className="w-4 h-4 animate-spin" /> Loading…
                        </div>
                    ) : sreError ? (
                        <div className="flex items-center gap-2 text-sm text-rose-400 py-6 justify-center">
                            <AlertTriangle className="w-4 h-4" /> {sreError}
                        </div>
                    ) : sreJobs.length === 0 ? (
                        <div className="text-center py-12 space-y-2">
                            <History className="w-8 h-8 text-muted-foreground/30 mx-auto" />
                            <p className="text-sm text-muted-foreground">No SRE jobs yet.</p>
                            <p className="text-xs text-muted-foreground/50">Ingest an alert or run the autonomous pipeline.</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {sreJobs.map((job, i) => (
                                <motion.div
                                    key={job.job_id}
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: i * 0.04 }}
                                    className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/5 hover:border-white/10 transition-all"
                                >
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(job.status)}`} />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="text-sm text-white font-mono">{job.job_id.slice(0, 18)}</span>
                                            <Badge className={`text-[10px] border-0 ${statusColor(job.status)}`}>{job.status}</Badge>
                                            {job.phase && (
                                                <Badge className="text-[10px] bg-white/5 text-muted-foreground border-0 capitalize flex items-center gap-1">
                                                    {phaseIcon(job.phase)} {job.phase}
                                                </Badge>
                                            )}
                                        </div>
                                        {job.root_cause && (
                                            <p className="text-xs text-muted-foreground mt-0.5 truncate">{job.root_cause}</p>
                                        )}
                                        {job.incident_id && (
                                            <p className="text-[10px] text-muted-foreground/60 font-mono mt-0.5">{job.incident_id}</p>
                                        )}
                                    </div>
                                    <div className="text-right shrink-0 space-y-0.5">
                                        {job.confidence !== null && (
                                            <p className="text-xs text-cyan-400">{(job.confidence * 100).toFixed(0)}% conf.</p>
                                        )}
                                        {job.duration_s !== null && (
                                            <p className="text-[10px] text-muted-foreground">{job.duration_s.toFixed(1)}s</p>
                                        )}
                                        <p className="text-[10px] text-muted-foreground">
                                            {job.created_at ? new Date(job.created_at).toLocaleTimeString() : "—"}
                                        </p>
                                    </div>
                                </motion.div>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Pipeline History */}
            <Card className="bg-card border-white/5">
                <CardHeader className="flex flex-row items-center justify-between">
                    <CardTitle className="text-white text-base flex items-center gap-2">
                        <GitBranch className="w-4 h-4 text-amber-400" />
                        Autonomous Pipeline History
                    </CardTitle>
                    <Button
                        onClick={fetchPipelineHistory}
                        disabled={pipelineLoading}
                        className="bg-white/5 text-muted-foreground border border-white/10 hover:bg-white/10 text-xs h-8"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${pipelineLoading ? "animate-spin" : ""}`} />
                        Refresh
                    </Button>
                </CardHeader>
                <CardContent>
                    {pipelineLoading ? (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground py-10 justify-center">
                            <Loader2 className="w-4 h-4 animate-spin" /> Loading…
                        </div>
                    ) : pipelineError ? (
                        <div className="flex items-center gap-2 text-sm text-rose-400 py-6 justify-center">
                            <AlertTriangle className="w-4 h-4" /> {pipelineError}
                        </div>
                    ) : pipelineHistory.length === 0 ? (
                        <div className="text-center py-12 space-y-2">
                            <GitBranch className="w-8 h-8 text-muted-foreground/30 mx-auto" />
                            <p className="text-sm text-muted-foreground">No pipeline runs yet.</p>
                            <p className="text-xs text-muted-foreground/50">Go to Autonomous Pipeline and run one.</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {pipelineHistory.map((p, i) => {
                                const stageEntries = Object.entries(p.stages ?? {});
                                return (
                                    <motion.div
                                        key={p.pipeline_id}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ delay: i * 0.04 }}
                                        className="p-3 rounded-xl bg-white/[0.02] border border-white/5 hover:border-white/10 transition-all space-y-2"
                                    >
                                        <div className="flex items-center gap-3 flex-wrap">
                                            <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(p.status)}`} />
                                            <span className="text-sm text-white font-mono">{p.pipeline_id}</span>
                                            <Badge className={`text-[10px] border-0 ${statusColor(p.status)}`}>{p.status}</Badge>
                                            <span className="text-[10px] text-muted-foreground ml-auto">
                                                {p.started_at ? new Date(p.started_at).toLocaleString() : "—"}
                                            </span>
                                        </div>
                                        {/* Stage pills */}
                                        {stageEntries.length > 0 && (
                                            <div className="flex flex-wrap gap-1.5">
                                                {stageEntries.map(([stage, status]) => (
                                                    <span
                                                        key={stage}
                                                        className={`text-[10px] px-2 py-0.5 rounded-full border ${
                                                            status === "completed" ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" :
                                                            status === "failed"    ? "bg-rose-500/10 text-rose-400 border-rose-500/20" :
                                                            status === "running"   ? "bg-cyan-500/10 text-cyan-400 border-cyan-500/20" :
                                                            status === "skipped"   ? "bg-white/5 text-muted-foreground/50 border-white/5" :
                                                            "bg-white/5 text-muted-foreground border-white/8"
                                                        }`}
                                                    >
                                                        {STAGE_LABELS[stage] ?? stage}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                    </motion.div>
                                );
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function SREAgentPage() {
    const [tab, setTab] = useState<Tab>("standalone");

    const tabs: { id: Tab; label: string; icon: React.ElementType }[] = [
        { id: "standalone", label: "Standalone",  icon: Zap     },
        { id: "monitor",    label: "Job Monitor", icon: Activity },
        { id: "history",    label: "History",     icon: History  },
    ];

    return (
        <motion.div variants={container} initial="hidden" animate="visible" className="space-y-6">

            {/* ── Header ─────────────────────────────────────────────────── */}
            <motion.div variants={item} className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center">
                        <Shield className="w-6 h-6 text-cyan-400" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-white">SRE Agent</h1>
                        <p className="text-muted-foreground text-sm">
                            Ingest alerts · Root-cause analysis · Auto-remediation
                        </p>
                    </div>
                </div>
                <Badge className="bg-emerald-500/10 text-emerald-400 border-emerald-500/20">
                    <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse mr-1.5" />
                    Active
                </Badge>
            </motion.div>

            {/* ── Phase explanation pills ─────────────────────────────────── */}
            <motion.div variants={item} className="flex flex-wrap gap-2">
                {[
                    { icon: Zap,   label: "1. Ingest",    desc: "Alert → incident_id",  color: "text-cyan-400 bg-cyan-500/10 border-cyan-500/20"   },
                    { icon: Brain, label: "2. RCA",       desc: "LLM root-cause",       color: "text-violet-400 bg-violet-500/10 border-violet-500/20" },
                    { icon: Wrench,label: "3. Remediate", desc: "kubectl playbook",      color: "text-amber-400 bg-amber-500/10 border-amber-500/20"  },
                ].map(({ icon: Icon, label, desc, color }) => (
                    <div key={label} className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs ${color}`}>
                        <Icon className="w-3.5 h-3.5" />
                        <span className="font-medium">{label}</span>
                        <span className="opacity-60">{desc}</span>
                    </div>
                ))}
            </motion.div>

            {/* ── Tabs ───────────────────────────────────────────────────── */}
            <motion.div variants={item} className="flex gap-1 bg-white/5 border border-white/8 rounded-xl p-1 w-fit">
                {tabs.map(t => (
                    <button
                        key={t.id}
                        onClick={() => setTab(t.id)}
                        className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${tab === t.id ? "bg-white/10 text-white shadow" : "text-muted-foreground hover:text-white"}`}
                    >
                        <t.icon className="w-4 h-4" />
                        {t.label}
                    </button>
                ))}
            </motion.div>

            {/* ── Tab content ────────────────────────────────────────────── */}
            <AnimatePresence mode="wait">
                <motion.div
                    key={tab}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.15 }}
                >
                    {tab === "standalone" && <StandaloneTab />}
                    {tab === "monitor"    && <MonitorTab    />}
                    {tab === "history"    && <HistoryTab    />}
                </motion.div>
            </AnimatePresence>
        </motion.div>
    );
}
