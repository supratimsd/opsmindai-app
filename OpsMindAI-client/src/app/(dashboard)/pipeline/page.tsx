"use client";

import { motion, AnimatePresence } from "framer-motion";
import {
    GitBranch,
    Server,
    Shield,
    Code2,
    TestTube2,
    Rocket,
    CheckCircle2,
    Clock,
    XCircle,
    Loader2,
    Zap,
    RotateCcw,
    Play,
    SkipForward,
    ChevronRight,
    Terminal,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useState, useEffect, useRef, useCallback } from "react";

// ── Types ──────────────────────────────────────────────────────────────────────

type StageStatus = "pending" | "running" | "completed" | "failed" | "skipped";

interface StageInfo {
    id:          string;
    label:       string;
    shortLabel:  string;
    icon:        React.ElementType;
    description: string;
    color:       string;
    glowColor:   string;
}

interface PipelineEvent {
    timestamp: string;
    stage:     string;
    status:    string;
    message:   string;
    details:   Record<string, unknown>;
}

interface PipelineState {
    pipeline_id:   string;
    status:        string;
    current_stage: string | null;
    stages:        Record<string, StageStatus>;
    service:       string;
    error?:        string;
    started_at?:   string;
    completed_at?: string;
}

// ── Stage definitions ──────────────────────────────────────────────────────────

const STAGES: StageInfo[] = [
    {
        id:          "sre_monitor",
        label:       "SRE Monitor & RCA",
        shortLabel:  "SRE Monitor",
        icon:        Shield,
        description: "Ingests alert or log, runs root-cause analysis, classifies bug vs infra issue",
        color:       "violet",
        glowColor:   "rgba(139,92,246,0.5)",
    },
    {
        id:          "testing_initial",
        label:       "Testing Agent",
        shortLabel:  "Initial Tests",
        icon:        TestTube2,
        description: "Runs full test suite against current codebase to surface failures",
        color:       "cyan",
        glowColor:   "rgba(6,182,212,0.5)",
    },
    {
        id:          "code_refactor",
        label:       "Code Refactor",
        shortLabel:  "Refactor",
        icon:        Code2,
        description: "Detects code smells and bugs, generates patches, opens PR",
        color:       "amber",
        glowColor:   "rgba(245,158,11,0.5)",
    },
    {
        id:          "testing_verify",
        label:       "Testing Agent",
        shortLabel:  "Verify Fixes",
        icon:        TestTube2,
        description: "Re-runs test suite to confirm all code fixes pass",
        color:       "cyan",
        glowColor:   "rgba(6,182,212,0.5)",
    },
    {
        id:          "sre_remediate",
        label:       "SRE Remediate",
        shortLabel:  "SRE Restart",
        icon:        Server,
        description: "Executes remediation playbook and restarts the server",
        color:       "emerald",
        glowColor:   "rgba(52,211,153,0.5)",
    },
];

// ── Color maps ─────────────────────────────────────────────────────────────────

const stageCardStyle = (status: StageStatus, color: string) => {
    if (status === "running") {
        const map: Record<string, string> = {
            violet:  "bg-violet-500/10 border-violet-500/60",
            cyan:    "bg-cyan-500/10 border-cyan-500/60",
            amber:   "bg-amber-500/10 border-amber-500/60",
            emerald: "bg-emerald-500/10 border-emerald-500/60",
        };
        return map[color] ?? "bg-cyan-500/10 border-cyan-500/60";
    }
    if (status === "completed") return "bg-emerald-500/5 border-emerald-500/30";
    if (status === "failed")    return "bg-red-500/5 border-red-500/30";
    if (status === "skipped")   return "bg-white/3 border-white/8";
    return "bg-white/3 border-white/8";
};

const stageIconStyle = (status: StageStatus, color: string) => {
    if (status === "running") {
        const map: Record<string, string> = {
            violet:  "text-violet-400 bg-violet-500/15 border-violet-500/30",
            cyan:    "text-cyan-400 bg-cyan-500/15 border-cyan-500/30",
            amber:   "text-amber-400 bg-amber-500/15 border-amber-500/30",
            emerald: "text-emerald-400 bg-emerald-500/15 border-emerald-500/30",
        };
        return map[color] ?? "text-cyan-400 bg-cyan-500/15 border-cyan-500/30";
    }
    if (status === "completed") return "text-emerald-400 bg-emerald-500/10 border-emerald-500/20";
    if (status === "failed")    return "text-red-400 bg-red-500/10 border-red-500/20";
    if (status === "skipped")   return "text-slate-500 bg-white/5 border-white/10";
    return "text-slate-500 bg-white/5 border-white/10";
};

const stageLabelStyle = (status: StageStatus, color: string) => {
    if (status === "running") {
        const map: Record<string, string> = {
            violet:  "text-violet-300",
            cyan:    "text-cyan-300",
            amber:   "text-amber-300",
            emerald: "text-emerald-300",
        };
        return map[color] ?? "text-cyan-300";
    }
    if (status === "completed") return "text-emerald-300";
    if (status === "failed")    return "text-red-300";
    if (status === "skipped")   return "text-slate-500";
    return "text-slate-400";
};

const statusIcon = (status: StageStatus) => {
    switch (status) {
        case "running":   return <Loader2      className="w-4 h-4 animate-spin" />;
        case "completed": return <CheckCircle2 className="w-4 h-4 text-emerald-400" />;
        case "failed":    return <XCircle      className="w-4 h-4 text-red-400" />;
        case "skipped":   return <SkipForward  className="w-4 h-4 text-slate-500" />;
        default:          return <Clock        className="w-4 h-4 text-slate-600" />;
    }
};

const eventDot = (status: string) => {
    switch (status) {
        case "completed": return "bg-emerald-400";
        case "failed":    return "bg-red-400";
        case "started":
        case "progress":  return "bg-cyan-400";
        case "skipped":   return "bg-slate-500";
        default:          return "bg-amber-400";
    }
};

const stageName = (stage: string) =>
    STAGES.find(s => s.id === stage)?.shortLabel ?? stage;

// ── Animations ─────────────────────────────────────────────────────────────────

const container = { hidden: { opacity: 0 }, visible: { opacity: 1, transition: { staggerChildren: 0.08 } } };
const item      = { hidden: { opacity: 0, y: 16 }, visible: { opacity: 1, y: 0 } };

// ── API_BASE ───────────────────────────────────────────────────────────────────

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000/api/v1";

// ── Agent Card ─────────────────────────────────────────────────────────────────

function AgentCard({ stage, status }: { stage: StageInfo; status: StageStatus }) {
    const isRunning   = status === "running";
    const cardStyle   = stageCardStyle(status, stage.color);
    const iconStyle   = stageIconStyle(status, stage.color);
    const labelStyle  = stageLabelStyle(status, stage.color);

    const glowAnim = isRunning ? {
        boxShadow: [
            `0 0 0px ${stage.glowColor.replace("0.5", "0")}`,
            `0 0 32px ${stage.glowColor}`,
            `0 0 0px ${stage.glowColor.replace("0.5", "0")}`,
        ],
    } : {};

    return (
        <motion.div
            animate={glowAnim}
            transition={isRunning ? { duration: 1.6, repeat: Infinity, ease: "easeInOut" } : {}}
            className={`relative rounded-xl border-2 p-4 transition-all duration-500 ${cardStyle}`}
        >
            {/* Blinking pulse ring when active */}
            {isRunning && (
                <motion.div
                    className="absolute inset-0 rounded-xl border-2 border-current opacity-0"
                    animate={{ opacity: [0, 0.6, 0], scale: [1, 1.04, 1] }}
                    transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
                    style={{ borderColor: stage.glowColor }}
                />
            )}

            {/* Icon */}
            <div className={`w-11 h-11 rounded-xl border flex items-center justify-center mb-3 ${iconStyle}`}>
                <stage.icon className="w-5 h-5" />
            </div>

            {/* Label + status icon */}
            <div className="flex items-start justify-between gap-1 mb-1">
                <p className={`text-sm font-semibold leading-tight ${labelStyle}`}>
                    {stage.label}
                </p>
                <span className={iconStyle.split(" ")[0]}>{statusIcon(status)}</span>
            </div>

            {/* Description */}
            <p className="text-[11px] text-muted-foreground leading-relaxed mt-1">
                {stage.description}
            </p>

            {/* Status badge */}
            <div className="mt-3 flex items-center gap-2">
                {isRunning ? (
                    <span className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide uppercase">
                        <motion.span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: stage.glowColor.replace("0.5", "1") }}
                            animate={{ opacity: [1, 0.2, 1] }}
                            transition={{ duration: 0.8, repeat: Infinity }}
                        />
                        <span className={labelStyle}>Active</span>
                    </span>
                ) : (
                    <Badge className="text-[10px] border-0 bg-white/5 text-muted-foreground capitalize px-2">
                        {status}
                    </Badge>
                )}
            </div>
        </motion.div>
    );
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function PipelinePage() {
    const [repoUrl, setRepoUrl]               = useState("");
    const [pipelineId, setPipelineId]         = useState<string | null>(null);
    const [pipelineState, setPipelineState]   = useState<PipelineState | null>(null);
    const [events, setEvents]                 = useState<PipelineEvent[]>([]);
    const [submitting, setSubmitting]         = useState(false);
    const [running, setRunning]               = useState(false);
    const [error, setError]                   = useState<string | null>(null);

    const esRef     = useRef<EventSource | null>(null);
    const logEndRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        logEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [events]);

    useEffect(() => () => { esRef.current?.close(); }, []);

    const connectSSE = useCallback((pid: string) => {
        esRef.current?.close();
        const es = new EventSource(`${API_BASE}/agents/pipeline/stream/${pid}`);
        esRef.current = es;

        es.onmessage = (e) => {
            try {
                const msg = JSON.parse(e.data) as Record<string, unknown>;

                if (msg.type === "state") {
                    setPipelineState(msg.data as PipelineState);
                    return;
                }
                if (msg.type === "done") {
                    setRunning(false);
                    es.close();
                    return;
                }
                if (msg.type === "error") {
                    setError(String(msg.message ?? "Stream error"));
                    setRunning(false);
                    es.close();
                    return;
                }

                const ev = msg as unknown as PipelineEvent;
                setEvents(prev => [...prev, ev]);

                if (ev.stage && ev.stage !== "pipeline") {
                    setPipelineState(prev => {
                        if (!prev) return prev;
                        const newStages = { ...prev.stages };
                        if (ev.status === "started")   newStages[ev.stage] = "running";
                        if (ev.status === "completed") newStages[ev.stage] = "completed";
                        if (ev.status === "failed")    newStages[ev.stage] = "failed";
                        if (ev.status === "skipped")   newStages[ev.stage] = "skipped";
                        return {
                            ...prev,
                            stages:        newStages,
                            current_stage: ev.status === "started" ? ev.stage : prev.current_stage,
                        };
                    });
                }

                if (ev.stage === "pipeline" && (ev.status === "completed" || ev.status === "failed")) {
                    setPipelineState(prev => prev ? { ...prev, status: ev.status } : prev);
                    setRunning(false);
                    es.close();
                }
            } catch { /* ignore malformed */ }
        };

        es.onerror = () => {
            setError("Lost connection to pipeline stream.");
            setRunning(false);
            es.close();
        };
    }, []);

    const handleSubmit = async () => {
        const repo = repoUrl.trim();
        if (!repo) { setError("Enter a GitHub repository URL first."); return; }
        if (!repo.startsWith("https://github.com/")) {
            setError("Only GitHub repositories are supported (https://github.com/...)");
            return;
        }

        setError(null);
        setSubmitting(true);
        setEvents([]);
        setPipelineState(null);
        setPipelineId(null);

        try {
            const token = typeof window !== "undefined" ? localStorage.getItem("auth_token") : null;
            const res = await fetch(`${API_BASE}/agents/pipeline/run`, {
                method:  "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                credentials: "include",
                body: JSON.stringify({
                    input_type: "url",
                    repo_url:   repo,
                }),
            });

            const json = await res.json();
            if (!res.ok) {
                setError(json.detail ?? "Failed to start pipeline.");
                return;
            }

            const pid: string = json.pipeline_id;
            setPipelineId(pid);
            setRunning(true);
            setPipelineState({
                pipeline_id:   pid,
                status:        "queued",
                current_stage: null,
                stages: {
                    sre_monitor:     "pending",
                    testing_initial: "pending",
                    code_refactor:   "pending",
                    testing_verify:  "pending",
                    sre_remediate:   "pending",
                },
                service: "",
            });
            connectSSE(pid);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Network error");
        } finally {
            setSubmitting(false);
        }
    };

    const handleReset = () => {
        esRef.current?.close();
        setPipelineId(null);
        setPipelineState(null);
        setEvents([]);
        setRunning(false);
        setError(null);
        setRepoUrl("");
    };

    const overallStatus = pipelineState?.status ?? "idle";

    return (
        <motion.div variants={container} initial="hidden" animate="visible" className="space-y-6">

            {/* ── Header ─────────────────────────────────────────────────── */}
            <motion.div variants={item} className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
                        <GitBranch className="w-6 h-6 text-amber-400" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-white">Autonomous Pipeline</h1>
                        <p className="text-muted-foreground text-sm">
                            Paste a GitHub repo — agents analyse, fix, and verify your code end-to-end
                        </p>
                    </div>
                </div>
                {pipelineId && (
                    <Button
                        onClick={handleReset}
                        className="bg-white/5 text-white border border-white/10 hover:bg-white/10"
                    >
                        <RotateCcw className="w-4 h-4 mr-2" />
                        New Run
                    </Button>
                )}
            </motion.div>

            {/* ── Input card ─────────────────────────────────────────────── */}
            {!pipelineId && (
                <motion.div variants={item}>
                    <Card className="bg-card border-white/8">
                        <CardHeader>
                            <CardTitle className="text-white text-base flex items-center gap-2">
                                <Zap className="w-4 h-4 text-amber-400" />
                                Trigger Pipeline
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div>
                                <label className="text-xs text-muted-foreground mb-1.5 block">
                                    GitHub Repository URL <span className="text-amber-400/70">(GitHub only)</span>
                                </label>
                                <Input
                                    value={repoUrl}
                                    onChange={e => setRepoUrl(e.target.value)}
                                    onKeyDown={e => e.key === "Enter" && handleSubmit()}
                                    placeholder="https://github.com/org/repo"
                                    className="bg-white/5 border-white/10 text-white placeholder:text-muted-foreground font-mono text-sm"
                                />
                            </div>

                            {error && (
                                <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                                    {error}
                                </p>
                            )}

                            <Button
                                onClick={handleSubmit}
                                disabled={submitting}
                                className="w-full bg-amber-500/15 text-amber-400 border border-amber-500/30 hover:bg-amber-500/25 transition-all"
                            >
                                {submitting ? (
                                    <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Starting…</>
                                ) : (
                                    <><Play className="w-4 h-4 mr-2" /> Run Autonomous Pipeline</>
                                )}
                            </Button>
                        </CardContent>
                    </Card>
                </motion.div>
            )}

            {/* ── Pipeline ID + overall status ───────────────────────────── */}
            {pipelineState && (
                <motion.div variants={item} className="flex items-center gap-3 px-1">
                    {overallStatus === "running" && <Loader2 className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />}
                    {overallStatus === "completed" && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                    {overallStatus === "failed" && <XCircle className="w-4 h-4 text-red-400 shrink-0" />}
                    {(overallStatus === "queued" || overallStatus === "idle") && <Clock className="w-4 h-4 text-amber-400 shrink-0" />}
                    <span className="text-xs text-muted-foreground font-mono">{pipelineId}</span>
                    <Badge className={`ml-1 text-[10px] border-0 capitalize ${
                        overallStatus === "completed" ? "bg-emerald-500/10 text-emerald-400" :
                        overallStatus === "failed"    ? "bg-red-500/10 text-red-400" :
                        overallStatus === "running"   ? "bg-cyan-500/10 text-cyan-400" :
                        "bg-white/5 text-muted-foreground"
                    }`}>
                        {overallStatus}
                    </Badge>
                </motion.div>
            )}

            {/* ── Agent Cards ────────────────────────────────────────────── */}
            {pipelineState && (
                <motion.div variants={item}>
                    {/* On large screens: flex row with arrows; on small: 3-col grid */}
                    <div className="hidden lg:flex items-start gap-2">
                        {STAGES.map((stage, i) => {
                            const status: StageStatus = pipelineState.stages?.[stage.id] ?? "pending";
                            return (
                                <div key={stage.id} className="flex items-center gap-2 flex-1 min-w-0">
                                    <div className="flex-1 min-w-0">
                                        <AgentCard stage={stage} status={status} />
                                    </div>
                                    {i < STAGES.length - 1 && (
                                        <ChevronRight className={`w-4 h-4 shrink-0 transition-colors duration-500 ${
                                            status === "completed" ? "text-emerald-400" : "text-white/15"
                                        }`} />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {/* Mobile / tablet grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 lg:hidden">
                        {STAGES.map((stage) => {
                            const status: StageStatus = pipelineState.stages?.[stage.id] ?? "pending";
                            return <AgentCard key={stage.id} stage={stage} status={status} />;
                        })}
                    </div>
                </motion.div>
            )}

            {/* ── Live Log Section ───────────────────────────────────────── */}
            {pipelineState && (
                <motion.div variants={item}>
                    <Card className="bg-card border-white/8">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-white text-base flex items-center gap-2">
                                <Terminal className="w-4 h-4 text-amber-400" />
                                Pipeline Logs
                                {running && (
                                    <span className="ml-auto flex items-center gap-1.5 text-xs text-cyan-400">
                                        <motion.span
                                            className="w-1.5 h-1.5 rounded-full bg-cyan-400"
                                            animate={{ opacity: [1, 0.2, 1] }}
                                            transition={{ duration: 0.8, repeat: Infinity }}
                                        />
                                        Live
                                    </span>
                                )}
                                {!running && events.length > 0 && (
                                    <span className="ml-auto text-xs text-muted-foreground">
                                        {events.length} events
                                    </span>
                                )}
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="bg-black/30 rounded-lg border border-white/5 p-3 max-h-80 overflow-y-auto font-mono text-xs space-y-1.5">
                                <AnimatePresence initial={false}>
                                    {events.length === 0 && (
                                        <p className="text-muted-foreground py-6 text-center">
                                            Waiting for pipeline events…
                                        </p>
                                    )}
                                    {events.map((ev, i) => (
                                        <motion.div
                                            key={i}
                                            initial={{ opacity: 0, y: 4 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            className="flex items-start gap-3"
                                        >
                                            {/* Dot */}
                                            <span className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${eventDot(ev.status)}`} />
                                            {/* Time */}
                                            <span className="text-muted-foreground shrink-0 w-[72px]">
                                                {new Date(ev.timestamp).toLocaleTimeString()}
                                            </span>
                                            {/* Stage tag */}
                                            <span className="shrink-0 px-1.5 py-0 rounded text-[10px] bg-white/5 text-muted-foreground min-w-[80px] text-center">
                                                {stageName(ev.stage)}
                                            </span>
                                            {/* Message */}
                                            <span className={`flex-1 leading-snug ${
                                                ev.status === "completed" ? "text-emerald-300" :
                                                ev.status === "failed"    ? "text-red-300"     :
                                                ev.status === "started" || ev.status === "progress" ? "text-white" :
                                                "text-muted-foreground"
                                            }`}>
                                                {ev.message}
                                            </span>
                                        </motion.div>
                                    ))}
                                </AnimatePresence>
                                <div ref={logEndRef} />
                            </div>
                        </CardContent>
                    </Card>
                </motion.div>
            )}

            {/* ── Completion / failure banner ────────────────────────────── */}
            <AnimatePresence>
                {overallStatus === "completed" && (
                    <motion.div
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                    >
                        <Card className="bg-emerald-500/5 border border-emerald-500/25">
                            <CardContent className="flex items-center gap-4 p-5">
                                <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
                                <div>
                                    <p className="text-white font-semibold">Pipeline completed successfully</p>
                                    <p className="text-sm text-muted-foreground mt-0.5">
                                        All agents ran — code was analysed, fixed, and verified.
                                    </p>
                                </div>
                                <Button onClick={handleReset} className="ml-auto bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 shrink-0">
                                    <RotateCcw className="w-4 h-4 mr-2" /> New Run
                                </Button>
                            </CardContent>
                        </Card>
                    </motion.div>
                )}

                {overallStatus === "failed" && (
                    <motion.div
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                    >
                        <Card className="bg-red-500/5 border border-red-500/25">
                            <CardContent className="flex items-center gap-4 p-5">
                                <XCircle className="w-8 h-8 text-red-400 shrink-0" />
                                <div>
                                    <p className="text-white font-semibold">Pipeline failed</p>
                                    <p className="text-sm text-muted-foreground mt-0.5">
                                        {pipelineState?.error ?? "An error occurred during the pipeline run."}
                                    </p>
                                </div>
                                <Button onClick={handleReset} className="ml-auto bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 shrink-0">
                                    <RotateCcw className="w-4 h-4 mr-2" /> Retry
                                </Button>
                            </CardContent>
                        </Card>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* ── How-it-works (shown before a run) ─────────────────────── */}
            {!pipelineId && (
                <motion.div variants={item}>
                    <Card className="bg-card border-white/5">
                        <CardHeader>
                            <CardTitle className="text-white text-sm flex items-center gap-2">
                                <Rocket className="w-4 h-4 text-amber-400" />
                                How the pipeline works
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                                {STAGES.map((s, i) => (
                                    <div key={s.id} className="flex flex-col items-center text-center gap-2 p-3 rounded-lg bg-white/3 border border-white/5">
                                        <div className="w-9 h-9 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center">
                                            <s.icon className="w-4 h-4 text-muted-foreground" />
                                        </div>
                                        <div>
                                            <p className="text-[11px] font-semibold text-white">{i + 1}. {s.shortLabel}</p>
                                            <p className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{s.description}</p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </CardContent>
                    </Card>
                </motion.div>
            )}
        </motion.div>
    );
}
