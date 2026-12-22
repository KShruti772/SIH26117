"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Drawer, Modal } from "antd";
import Sidebar, { TabId } from "../components/layout/Sidebar";
import AppShell from "../components/layout/AppShell";
import AuthGuard from "../components/layout/AuthGuard";
import { chatApi, ConversationSession, RoutingTelemetry, ExecutionEvent, ExecutionPlan, PlanStep } from "../lib/api/chat";
import {
  ragApi,
  DocumentInfo,
  RagQueryResponse,
  RagSearchResult,
  GroundedAnswerResponse,
  KnowledgeBaseGenerationResult
} from "../lib/api/rag";
import { parseGenerationIntent } from "../lib/rag/intent";
import { modelsApi, ModelProfile, ModelTestResult } from "../lib/api/models";
import { sandboxApi, SandboxExecutionResponse } from "../lib/api/sandbox";
import { auditApi, AuditLog, AuditSummary } from "../lib/api/audit";
import { usersApi, UserProfile } from "../lib/api/users";
import { healthApi, SystemHealthResponse } from "../lib/api/health";
import { useAuth } from "../components/providers/AuthProvider";
import Card from "../components/ui/Card";
import StatusBadge from "../components/ui/StatusBadge";
import Button from "../components/ui/Button";
import SafeMarkdown from "../components/ui/SafeMarkdown";
import DashboardView from "../components/views/DashboardView";
import AboutView from "../components/views/AboutView";
import SettingsView from "../components/views/SettingsView";
import DocumentsView from "../components/views/DocumentsView";
import KnowledgeBaseView from "../components/views/KnowledgeBaseView";
import ModelsView from "../components/views/ModelsView";
import SandboxView, { SandboxHistoryItem } from "../components/views/SandboxView";
import HistoryView, { KnowledgeHistoryItem } from "../components/views/HistoryView";
import ApprovalsView from "../components/views/ApprovalsView";
import { approvalsApi, ApprovalStatusType, ApprovalResolutionResult } from "../lib/api/approvals";
import { apiFetchBlob, triggerBrowserBlobDownload } from "../lib/api/client";
import { env } from "../lib/config/env";
import ChatSidebar from "../components/views/ChatSidebar";
import AuditRecordDrawer from "../components/views/AuditRecordDrawer";
import AssistantContextPanel from "../components/views/assistant/AssistantContextPanel";
import LiveExecutionPanel from "../components/views/LiveExecutionPanel";
import { 
  ShieldCheck, 
  Bot, 
  Plus, 
  Terminal, 
  Cpu, 
  Database, 
  History, 
  Lock, 
  FileText, 
  HardDrive, 
  Settings as SettingsIcon,
  MessageSquareCode,
  Activity,
  Zap,
  Server,
  KeyRound,
  FileCheck,
  Send,
  AlertCircle,
  FileSignature,
  FileSpreadsheet,
  FileCode,
  Shield,
  File,
  Layers,
  Sparkles,
  ChevronDown,
  RefreshCw,
  Search,
  ChevronRight,
  Upload,
  CheckCircle2,
  User,
  Key,
  XCircle,
  Trash2,
  AlertTriangle,
  LayoutDashboard,
  Unlock,
  Code,
  Download,
  Play,
  Pencil,
  Copy,
  Check,
  Clock
} from "lucide-react";

function assistantRequestFailed(value: { success?: boolean; agent_state?: string; error_detail?: string; metadata?: Record<string, unknown>; plan?: { status?: string }; execution_events?: ExecutionEvent[]; sandbox_execution?: { success?: boolean } }): boolean {
  const state = value.agent_state || value.metadata?.agent_state;
  return value.success === false || Boolean(value.error_detail) || value.metadata?.success === false
    || ["FAILED", "PARTIAL", "CANCELLED"].includes(String(state || ""))
    || ["FAILED", "PARTIAL", "CANCELLED"].includes(value.plan?.status || "")
    || value.execution_events?.at(-1)?.event_type === "EXECUTION_FAILED";
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  contentKind?: "answer" | "diagnostic";
  timestamp: Date;
  status: "sending" | "success" | "error";
  sources?: Array<{ filename: string; page_number: number; text?: string; distance?: number }>;
  verification?: string;
  request_id?: string;
  duration_ms?: number;
  rag_used?: boolean;
  model_id?: string;
  error_detail?: string;
  task_type?: string;
  document_ids?: string[];
  execution_id?: string;
  execution_events?: ExecutionEvent[];
  plan?: ExecutionPlan;
  routing_info?: RoutingTelemetry;
  sandbox_execution?: any;
  metadata?: Record<string, any>;
}

function formatTaskType(taskType?: string) {
  if (!taskType) return "General Reasoning";
  switch (taskType) {
    case "DOCUMENT_QA":
      return "Document QA";
    case "DOCUMENT_SUMMARY":
      return "Document Summary";
    case "CODING":
      return "Coding";
    case "CALCULATION":
      return "Calculation";
    case "VISION_ANALYSIS":
      return "Vision Analysis";
    case "TOOL_EXECUTION":
      return "Tool Execution";
    case "GENERAL_TEXT":
    default:
      return "General Reasoning";
  }
}

const SAMPLE_QUERIES = [
  { label: "Code Sandbox Task", text: "write python code to compute the first 10 Fibonacci numbers" },
  { label: "Knowledge RAG Search", text: "search company manual for emergency safety procedures" },
  { label: "Scanned Document OCR", text: "analyze scanned document invoice.pdf to extract total fees" }
];

function formatBytes(bytes: number, decimals = 2) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function renderWhenPresent<T>(value: T | null, render: (value: T) => React.ReactNode) {
  return value === null ? null : render(value);
}

function LandingPage() {
  const workflows = [
    { icon: FileText, title: "Evidence-backed document analysis", text: "Ask questions about procedures, manuals and engineering documents, then inspect the source references behind the answer." },
    { icon: Database, title: "Authorised knowledge retrieval", text: "Search organisational knowledge within your permitted document scope, with evidence available for closer review." },
    { icon: FileSignature, title: "Traceable report preparation", text: "Prepare document-based reports and download generated deliverables for review and further work." },
    { icon: Code, title: "Controlled code execution", text: "Run Python tasks in a restricted execution environment and inspect returned output and execution details." },
    { icon: FileCheck, title: "Human approval", text: "Review proposed actions, revise or reject them, and resume workflows that require an authorised human decision." },
  ];
  const steps = [
    { title: "Authorised sources", text: "Start with documents you are permitted to use." },
    { title: "Retrieval and evidence", text: "Find relevant material and inspect its references." },
    { title: "AI-assisted work", text: "Analyse, prepare a report or run a code task." },
    { title: "Review and output", text: "Review the result and approve gated actions." },
    { title: "Audit trail", text: "Inspect recorded operations in the audit ledger." },
  ];

  return (
    <div className="aegis-landing" id="top">
      <a className="aegis-landing-skip" href="#landing-main">Skip to main content</a>
      <header className="aegis-landing-header" style={{ background: "var(--element-bg)" }}>
        <div className="aegis-landing-width aegis-landing-header-inner">
          <a href="#top" className="aegis-landing-brand" aria-label="AEGIS home">
            <span className="aegis-landing-mark"><ShieldCheck aria-hidden="true" size={22} /></span>
            <span><strong>AEGIS</strong><span className="aegis-landing-brand-copy">Sovereign AI Workbench</span></span>
          </a>
          <nav className="aegis-landing-nav" aria-label="Main navigation">
            <a href="#workflows">Workflows</a>
            <a href="#how-it-works">How it works</a>
            <a href="/login" className="aegis-landing-cta aegis-landing-cta-small" style={{ background: "var(--accent-primary)", color: "var(--background)", borderColor: "var(--accent-primary)" }}>Sign in <ChevronRight aria-hidden="true" size={16} /></a>
          </nav>
        </div>
      </header>

      <main id="landing-main" tabIndex={-1}>
        <section className="aegis-landing-width aegis-landing-hero" style={{ paddingBlock: "clamp(48px, 7vw, 112px)", gap: "clamp(32px, 5vw, 64px)" }} aria-labelledby="landing-title">
          <div className="aegis-landing-hero-copy">
            <p className="aegis-landing-eyebrow" style={{ color: "var(--accent-primary)" }}>Confidential industrial knowledge work</p>
            <h1 id="landing-title" style={{ fontSize: "clamp(36px, 4.6vw, 64px)", letterSpacing: "-.045em", lineHeight: 1.08 }}>Sovereign Evidence-to-Action Workbench</h1>
            <p className="aegis-landing-lead">A private AI workbench for analysing authorised documents, preparing traceable outputs and carrying out controlled AI-assisted work.</p>
            <div className="aegis-landing-actions">
              <a href="/login" className="aegis-landing-cta" style={{ background: "var(--accent-primary)", color: "var(--background)", borderColor: "var(--accent-primary)", minHeight: 48 }}>Sign in to workbench <ChevronRight aria-hidden="true" size={18} /></a>
              <a href="#product-preview" className="aegis-landing-secondary" style={{ padding: "10px 16px", border: "1px solid var(--card-border)", borderRadius: "var(--radius-md)", background: "var(--panel-bg)" }}>See the workspace <ChevronDown aria-hidden="true" size={16} /></a>
            </div>
            <p className="aegis-landing-deployment">Designed for organisation-managed, on-premise deployment.</p>
            <ul className="aegis-landing-principles" aria-label="Product principles">
              <li><FileText aria-hidden="true" size={17} /> Evidence traceability</li>
              <li><FileCheck aria-hidden="true" size={17} /> Human oversight</li>
              <li><Terminal aria-hidden="true" size={17} /> Controlled execution</li>
            </ul>
          </div>

          <figure id="product-preview" className="aegis-landing-preview" style={{ borderColor: "var(--card-border)", boxShadow: "0 20px 48px rgba(0, 0, 0, .18)" }}>
            <div className="aegis-landing-preview-bar"><span><Layers aria-hidden="true" size={17} /> AEGIS workspace</span><span>Interface preview</span></div>
            <div className="aegis-landing-preview-layout">
              <div className="aegis-landing-preview-rail">
                <p>Knowledge</p>
                <ul aria-label="Workspaces shown in preview">
                  <li><FileText aria-hidden="true" size={16} /> Documents</li>
                  <li className="aegis-landing-preview-selected"><Database aria-hidden="true" size={16} /> Knowledge Base</li>
                  <li><FileCheck aria-hidden="true" size={16} /> Human Approvals</li>
                  <li><Terminal aria-hidden="true" size={16} /> Sandbox</li>
                </ul>
              </div>
              <div className="aegis-landing-preview-content">
                <h2>Knowledge Base</h2>
                <p>Review answers alongside source evidence.</p>
                <div className="aegis-landing-preview-scope"><span>Document scope</span><strong>Your authorised document collection</strong></div>
                <div className="aegis-landing-preview-query"><Search aria-hidden="true" size={17} /><span>Your document question appears here.</span></div>
                <div className="aegis-landing-preview-answer"><span className="aegis-landing-preview-label">Answer and evidence</span><p>Responses and document references appear together when supporting evidence is available.</p><div className="aegis-landing-preview-source"><FileText aria-hidden="true" size={17} /><span>Source document · Page reference</span></div></div>
              </div>
            </div>
            <figcaption>Illustrative layout of the existing Knowledge Base. No live session, document data or runtime status is shown.</figcaption>
          </figure>
        </section>

        <section id="workflows" className="aegis-landing-section aegis-landing-width aegis-landing-workflows" aria-labelledby="workflows-title">
          <div className="aegis-landing-section-intro">
            <p className="aegis-landing-eyebrow" style={{ color: "var(--accent-primary)" }}>One workspace, practical outcomes</p>
            <h2 id="workflows-title">From organisational knowledge to reviewable work.</h2>
            <p>Built for the documents, decisions and technical tasks that matter in manufacturing, refining and engineering environments.</p>
          </div>
          <ul className="aegis-landing-workflow-grid">
            {workflows.map(({ icon: Icon, title, text }) => (
              <li key={title} style={{ padding: "var(--space-6)", background: "var(--panel-bg)", border: "1px solid var(--card-border)", borderRadius: "var(--radius-lg)" }}><Icon className="aegis-landing-workflow-icon" aria-hidden="true" size={24} /><h3>{title}</h3><p>{text}</p></li>
            ))}
          </ul>
        </section>

        <section id="how-it-works" className="aegis-landing-method" aria-labelledby="method-title">
          <div className="aegis-landing-width aegis-landing-section">
            <div className="aegis-landing-section-intro"><p className="aegis-landing-eyebrow" style={{ color: "var(--accent-primary)" }}>How it works</p><h2 id="method-title">Keep evidence in view at every step.</h2><p>A connected path from permitted source material to an output you can inspect.</p></div>
            <ol className="aegis-landing-steps">
              {steps.map(({ title, text }, index) => <li key={title} style={{ padding: "20px 16px", borderTopColor: "var(--accent-primary)", background: "var(--panel-bg)", borderRadius: "var(--radius-md)" }}><span className="aegis-landing-step-number" aria-hidden="true">0{index + 1}</span><h3>{title}</h3><p>{text}</p></li>)}
            </ol>
          </div>
        </section>

        <section id="oversight" className="aegis-landing-width aegis-landing-section" aria-labelledby="oversight-title">
          <div className="aegis-landing-section-intro"><p className="aegis-landing-eyebrow" style={{ color: "var(--accent-primary)" }}>Designed for accountable work</p><h2 id="oversight-title">Evidence, execution and oversight belong together.</h2></div>
          <div className="aegis-landing-differentiators">
            <article style={{ padding: "var(--space-6)", border: "1px solid var(--card-border)", borderRadius: "var(--radius-lg)", background: "var(--panel-bg)" }}><h3>Inspect the basis of an answer</h3><p>Review document references and supporting material alongside generated responses, rather than relying on the answer alone.</p></article>
            <article style={{ padding: "var(--space-6)", border: "1px solid var(--card-border)", borderRadius: "var(--radius-lg)", background: "var(--panel-bg)" }}><h3>Keep actions reviewable</h3><p>Inspect execution details and use human approval for gated workflows before continuing to an output.</p></article>
            <article style={{ padding: "var(--space-6)", border: "1px solid var(--card-border)", borderRadius: "var(--radius-lg)", background: "var(--panel-bg)" }}><h3>Manage your deployment boundary</h3><p>AEGIS is designed for local inference and organisation-managed knowledge storage. Network isolation and active controls depend on deployment configuration.</p></article>
          </div>
        </section>
      </main>

      <footer className="aegis-landing-footer">
        <div className="aegis-landing-width aegis-landing-footer-inner">
          <div><strong>AEGIS</strong><p>Sovereign Evidence-to-Action Workbench</p><p className="aegis-landing-project">SIH 2026 · Problem statement SIH26117</p></div>
          <nav aria-label="Footer navigation"><a href="#workflows">Explore workflows</a><a href="#how-it-works">How it works</a><a href="/login">Sign in to AEGIS</a></nav>
          <div className="aegis-landing-access"><h2>Need access?</h2><p>Contact your organisation&apos;s AEGIS administrator to provision an account and assign your role and department. Access is managed by your organisation.</p></div>
        </div>
      </footer>
    </div>
  );
}

export default function Home() {
  const router = useRouter();
  const { user, loading, refreshProfile } = useAuth();
  const workspaceReady = !loading && !!user && !user.must_change_password;
  const userRole = (user?.role || "user").toLowerCase();
  const isAuthorizedReviewer = ["admin", "reviewer", "supervisor", "lead"].includes(userRole);
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [targetApprovalId, setTargetApprovalId] = useState<string | null>(null);

  // Chat states
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [editingPrompt, setEditingPrompt] = useState<{ id: string; originalText: string } | null>(null);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);
  const [liveExecutionEvents, setLiveExecutionEvents] = useState<ExecutionEvent[]>([]);
  const [liveExecutionPlan, setLiveExecutionPlan] = useState<ExecutionPlan | undefined>(undefined);
  const [liveExecutionId, setLiveExecutionId] = useState<string | undefined>(undefined);
  
  // Deliverable & Artifact download states
  const [downloadingDocId, setDownloadingDocId] = useState<string | null>(null);
  const [downloadedDocId, setDownloadedDocId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownloadArtifact = async (art: any) => {
    const artId = art?.id || art?.artifact_id;
    const fallbackFilename = art?.filename || art?.artifact_name || "deliverable.pdf";
    const downloadKey = artId || fallbackFilename;

    if (downloadingDocId) return; // Prevent duplicate clicks
    setDownloadingDocId(downloadKey);
    setDownloadError(null);

    try {
      if (artId) {
        if (art.download_url && art.download_url.includes("/sandbox/artifacts/")) {
          await ragApi.downloadSandboxArtifact(artId, fallbackFilename);
        } else {
          await ragApi.downloadGeneratedDocument(artId, fallbackFilename);
        }
      } else if (art.download_url) {
        const matchGen = art.download_url.match(/\/documents\/generated\/([^\/]+)\/download/);
        const matchUploaded = art.download_url.match(/\/documents\/([^\/]+)\/download/);
        const matchSandbox = art.download_url.match(/\/sandbox\/artifacts\/([^\/]+)\/download/);

        if (matchGen) {
          await ragApi.downloadGeneratedDocument(matchGen[1], fallbackFilename);
        } else if (matchSandbox) {
          await ragApi.downloadSandboxArtifact(matchSandbox[1], fallbackFilename);
        } else if (matchUploaded) {
          await ragApi.downloadUploadedDocument(matchUploaded[1], fallbackFilename);
        } else {
          const { blob, filename: serverName } = await apiFetchBlob(art.download_url, {}, fallbackFilename);
          triggerBrowserBlobDownload(blob, serverName || fallbackFilename);
        }
      } else {
        throw new Error("Document is no longer available.");
      }

      setDownloadedDocId(downloadKey);
      setTimeout(() => {
        setDownloadedDocId((prev) => (prev === downloadKey ? null : prev));
      }, 3000);
    } catch (err: any) {
      console.error("Artifact download failed:", err);
      setDownloadError(err.message || "Unable to download the document. Please retry.");
    } finally {
      setDownloadingDocId(null);
    }
  };
  
  // RAG / Knowledge Base states
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgressStage, setUploadProgressStage] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [lastUploadDoc, setLastUploadDoc] = useState<DocumentInfo | null>(null);
  const [uploadFailedStage, setUploadFailedStage] = useState<string | null>(null);
  const [reindexingDocId, setReindexingDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [conversationSearchQuery, setConversationSearchQuery] = useState("");
  const composingPrompt = useRef(false);
  const [docStatusFilter, setDocStatusFilter] = useState("");
  const [docTypeFilter, setDocTypeFilter] = useState("");

  // Interactive RAG Query states
  const [ragQueryText, setRagQueryText] = useState("");
  const [ragTopK, setRagTopK] = useState<number>(5);
  const [ragSelectedDocId, setRagSelectedDocId] = useState<string | null>(null);
  const [showHowItWorks, setShowHowItWorks] = useState<boolean>(false);
  const [ragQueryLoading, setRagQueryLoading] = useState(false);
  const [ragQueryResponse, setRagQueryResponse] = useState<GroundedAnswerResponse | RagQueryResponse | KnowledgeBaseGenerationResult | null>(null);
  const [ragQueryError, setRagQueryError] = useState<string | null>(null);

  // Model management states
  const [modelRegistry, setModelRegistry] = useState<ModelProfile[]>([]);
  const [currentModel, setCurrentModel] = useState<ModelProfile | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [swappingModelId, setSwappingModelId] = useState<string | null>(null);
  const [swapMessage, setSwapMessage] = useState<{ type: "success" | "info" | "error"; text: string } | null>(null);
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);

  // Sandbox state variables
  const [sandboxCode, setSandboxCode] = useState<string>("");
  const [sandboxExecuting, setSandboxExecuting] = useState<boolean>(false);
  const [sandboxResponse, setSandboxResponse] = useState<SandboxExecutionResponse | null>(null);
  const [sandboxErrorMsg, setSandboxErrorMsg] = useState<string | null>(null);

  // Audit states
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditLogsLoading, setAuditLogsLoading] = useState<boolean>(true);
  const [auditLogsError, setAuditLogsError] = useState<string | null>(null);
  const [auditActionFilter, setAuditActionFilter] = useState<string>("");
  const [auditStatusFilter, setAuditStatusFilter] = useState<string>("");
  const [auditSearchQuery, setAuditSearchQuery] = useState<string>("");
  const [auditUserFilter, setAuditUserFilter] = useState<string>("");
  const [auditStartDateFilter, setAuditStartDateFilter] = useState<string>("");
  const [auditEndDateFilter, setAuditEndDateFilter] = useState<string>("");
  
  // Real Audit Summary and Health Checks
  const [auditSummary, setAuditSummary] = useState<AuditSummary | null>(null);
  const [auditSummaryError, setAuditSummaryError] = useState<string | null>(null);
  const [selectedAuditLog, setSelectedAuditLog] = useState<AuditLog | null>(null);
  const [healthStatus, setHealthStatus] = useState<SystemHealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Access Control states (admin only)
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [usersSearchQuery, setUsersSearchQuery] = useState("");
  const [provisionForm, setProvisionForm] = useState({ username: "", password: "", role: "user" });
  const [provisionSuccess, setProvisionSuccess] = useState<string | null>(null);
  const [provisionError, setProvisionError] = useState<string | null>(null);
  const [passwordResetTarget, setPasswordResetTarget] = useState<UserProfile | null>(null);
  const [newPasswordResetValue, setNewPasswordResetValue] = useState("");
  const [resetSuccess, setResetSuccess] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetInvalid, setResetInvalid] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const resetPendingRef = useRef(false);
  const resetCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (resetCloseTimer.current) clearTimeout(resetCloseTimer.current); }, []);

  const closePasswordReset = () => {
    if (resetPendingRef.current) return;
    if (resetCloseTimer.current) clearTimeout(resetCloseTimer.current);
    setPasswordResetTarget(null);
    setNewPasswordResetValue("");
    setResetSuccess(null);
    setResetError(null);
    setResetInvalid(false);
  };

  // Change Password states (force password change flow)
  const [passwordForm, setPasswordForm] = useState({ old_password: "", new_password: "", confirm_password: "" });
  const [passwordChangeError, setPasswordChangeError] = useState<string | null>(null);
  const [passwordChangeSuccess, setPasswordChangeSuccess] = useState<string | null>(null);
  const [passwordChanging, setPasswordChanging] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const followMessages = useRef(true);
  const scrollToBottom = () => {
    if (!followMessages.current) return;
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    messagesEndRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  };

  useEffect(() => {
    if (activeTab === "chat") {
      scrollToBottom();
    }
  }, [messages, activeTab]);

  const documentListRequest = useRef(0);
  // Load document list
  const loadDocuments = useCallback(async () => {
    if (!workspaceReady) return;
    const request = ++documentListRequest.current;
    setDocumentsLoading(true);
    setDocumentsError(null);
    try {
      const docs = await ragApi.listDocuments();
      if (request === documentListRequest.current) setDocuments(docs);
    } catch (err: any) {
      if (request === documentListRequest.current) setDocumentsError(err.message || "Failed to load knowledge base documents.");
    } finally {
      if (request === documentListRequest.current) setDocumentsLoading(false);
    }
  }, [workspaceReady]);

  useEffect(() => () => { documentListRequest.current++; }, [workspaceReady, user?.id]);

  useEffect(() => {
    if (workspaceReady && (activeTab === "rag" || activeTab === "documents" || activeTab === "dashboard")) {
      loadDocuments();
    }
  }, [activeTab, workspaceReady, user?.id, loadDocuments]);

  // Load models metadata
  const loadModelsData = useCallback(async () => {
    if (!workspaceReady) return;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const [registry, current] = await Promise.allSettled([
        modelsApi.listRegistry(),
        modelsApi.getCurrentModel()
      ]);
      if (registry.status === "fulfilled") setModelRegistry(registry.value);
      else setModelsError(registry.reason?.message || "Failed to load dynamic models registry.");
      if (current.status === "fulfilled") setCurrentModel(current.value);
      else {
        setCurrentModel(null);
        const noActiveModel = current.reason?.status === 503 && current.reason?.detail === "No active local model is currently reported by the inference runtime.";
        if (!noActiveModel && registry.status === "fulfilled") setModelsError(current.reason?.message || "Failed to load active model information.");
      }
    } catch (err: any) {
      setModelsError(err.message || "Failed to load dynamic models registry.");
    } finally {
      setModelsLoading(false);
    }
  }, [workspaceReady]);

  useEffect(() => {
    if (workspaceReady && (activeTab === "models" || activeTab === "dashboard")) {
      loadModelsData();
    }
  }, [activeTab, workspaceReady, user?.id, loadModelsData]);

  // Load audit logs
  const loadAuditLogs = useCallback(async () => {
    if (!workspaceReady || user?.role !== "admin") return;
    setAuditLogsLoading(true);
    setAuditLogsError(null);
    try {
      const logs = await auditApi.getLogs();
      setAuditLogs(logs);
    } catch (err: any) {
      setAuditLogsError(err.message || "Failed to retrieve append-only audit ledger.");
    } finally {
      setAuditLogsLoading(false);
    }
  }, [workspaceReady, user?.role]);

  // Health failures and audit-summary failures are independent.
  const loadAuditSummaryAndHealth = async () => {
    if (!workspaceReady) return;
    setHealthLoading(true);
    setHealthError(null);
    setHealthStatus(null);
    try {
      setHealthStatus(await healthApi.getHealth());
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : "Unable to load system health.");
    } finally {
      setHealthLoading(false);
    }

    if (user?.role === "admin") {
      setAuditSummaryError(null);
      setAuditSummary(null);
      try {
        setAuditSummary(await auditApi.getSummary());
      } catch (err) {
        setAuditSummaryError(err instanceof Error ? err.message : "Unable to load audit summary.");
      }
    }
  };

  useEffect(() => {
    if (workspaceReady) {
      loadAuditSummaryAndHealth();
    }
  }, [activeTab, workspaceReady, user?.id, user?.role]);

  useEffect(() => {
    if (workspaceReady && user?.role === "admin" && (activeTab === "audit" || activeTab === "dashboard")) {
      loadAuditLogs();
    }
  }, [activeTab, workspaceReady, user?.id, user?.role, loadAuditLogs]);

  // Load users on entry, preserving the administrator restriction.
  const loadUsersList = useCallback(async () => {
    if (!workspaceReady || user?.role !== "admin") return;
    setUsersLoading(true);
    setUsersError(null);
    try {
      const list = await usersApi.listUsers();
      setUsersList(list);
    } catch (err: unknown) {
      setUsersError(err instanceof Error ? err.message : "Failed to list local user registry.");
    } finally {
      setUsersLoading(false);
    }
  }, [workspaceReady, user?.role]);

  useEffect(() => {
    if (activeTab === "access") void loadUsersList();
  }, [activeTab, loadUsersList, user?.id]);

  // Models switcher trigger
  const handleSelectModel = async (modelId: string) => {
    if (swappingModelId || modelsLoading) return;
    setSwappingModelId(modelId);
    setSwapMessage({ type: "info", text: "Swapping weights and initializing loader lock..." });
    try {
      await modelsApi.switchModel(modelId);
      await loadModelsData();
      setSwapMessage({ type: "success", text: `Loaded model '${modelId}' successfully.` });
    } catch (err: any) {
      setSwapMessage({ type: "error", text: err.message || "Failed allocating model to VRAM." });
    } finally {
      setSwappingModelId(null);
    }
  };

  // Controlled test inference trigger
  const handleTestInference = async (modelId?: string) => {
    setTestingModelId(modelId || "active");
    setTestResult(null);
    try {
      const res = await modelsApi.testInference(modelId);
      setTestResult(res);
    } catch (err: any) {
      setTestResult({
        status: "FAIL",
        model: modelId || "active",
        latency_ms: null,
        error: err.message || "Model test inference failed."
      });
    } finally {
      setTestingModelId(null);
    }
  };

  // Conversation session states
  const [conversations, setConversations] = useState<ConversationSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [conversationsLoading, setConversationsLoading] = useState<boolean>(true);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);

  // Cross-workspace history states
  const [sandboxHistory, setSandboxHistory] = useState<SandboxHistoryItem[]>([]);
  const [knowledgeHistory, setKnowledgeHistory] = useState<KnowledgeHistoryItem[]>([]);

  const conversationEpoch = useRef(0);
  const conversationListRequest = useRef(0);
  const sendPending = useRef(false);
  const [conversationDetailLoading, setConversationDetailLoading] = useState(false);
  const loadConversations = async (restoreSelection = true) => {
    if (!workspaceReady) return;
    const request = ++conversationListRequest.current;
    const epoch = conversationEpoch.current;
    setConversationsLoading(true);
    setConversationsError(null);
    try {
      const list = await chatApi.listConversations();
      if (request !== conversationListRequest.current) return;
      setConversations(list);
      if (epoch !== conversationEpoch.current || !restoreSelection) return;

      // Auto-restore active session from localStorage if present
      const savedSessionId = typeof window !== "undefined" ? localStorage.getItem("aegis_active_session_id") : null;
      if (savedSessionId && list.some((c) => c.id === savedSessionId)) {
        if (activeSessionId !== savedSessionId) {
          handleSelectConversation(savedSessionId);
        }
      } else if (list.length > 0) {
        if (!activeSessionId || !list.some((c) => c.id === activeSessionId)) {
          handleSelectConversation(list[0].id);
        }
      } else {
        setActiveSessionId(null);
        if (typeof window !== "undefined") {
          localStorage.removeItem("aegis_active_session_id");
        }
        setMessages([]);
      }
    } catch (err: any) {
      if (request === conversationListRequest.current) setConversationsError(err.message || "Unable to load conversations.");
    } finally {
      if (request === conversationListRequest.current) setConversationsLoading(false);
    }
  };

  const handleSelectConversation = async (sessionId: string) => {
    const epoch = ++conversationEpoch.current;
    sendPending.current = false;
    setChatLoading(false);
    setConversationDetailLoading(true);
    setMessages([]);
    setActiveSessionId(sessionId);
    if (typeof window !== "undefined") {
      localStorage.setItem("aegis_active_session_id", sessionId);
    }
    setChatError(null);
    try {
      const conv = await chatApi.getConversation(sessionId);
      if (epoch !== conversationEpoch.current) return;
      if (!conv || !Array.isArray(conv.messages)) throw new Error("Conversation details were not returned by the backend.");
      if (conv && conv.messages) {
        setMessages(
          conv.messages.map((m) => {
            const meta = m.metadata || {};
            const routingInfo = m.routing_info || {
              task_type: m.task_type || meta.task_type,
              selected_model: m.model_id || meta.selected_model,
              routing: "automatic",
              switched: meta.switched,
              reason: meta.routing_reason,
              rag_used: m.rag_used
            };
            return {
              id: m.id,
              role: m.role,
              content: m.content,
              timestamp: new Date(m.timestamp),
              status: m.role === "assistant" && assistantRequestFailed(m) ? "error" : "success",
              sources: m.sources,
              verification: m.verification,
              request_id: m.request_id,
              duration_ms: m.duration_ms,
              rag_used: m.rag_used,
              model_id: m.model_id,
              error_detail: m.error_detail,
              task_type: m.task_type || meta.task_type,
              document_ids: m.document_ids || meta.document_ids,
              execution_id: m.execution_id || meta.execution_id,
              execution_events: m.execution_events || meta.execution_events,
              plan: m.plan || meta.plan,
              routing_info: routingInfo,
              sandbox_execution: m.sandbox_execution || meta.sandbox_execution,
              metadata: meta
            };
          })
        );
      }
    } catch (err: any) {
      if (epoch === conversationEpoch.current) setChatError(err.message || "Unable to load this conversation.");
    } finally {
      if (epoch === conversationEpoch.current) setConversationDetailLoading(false);
    }
  };

  const handleNewConversation = async () => {
    const epoch = ++conversationEpoch.current;
    sendPending.current = false;
    setChatLoading(false);
    setConversationDetailLoading(false);
    setMessages([]);
    try {
      const newConv = await chatApi.createConversation();
      if (epoch !== conversationEpoch.current) return;
      setActiveSessionId(newConv.id);
      if (typeof window !== "undefined") {
        localStorage.setItem("aegis_active_session_id", newConv.id);
      }
      setMessages([]);
      setChatError(null);
      await loadConversations();
    } catch (err: any) {
      if (epoch === conversationEpoch.current) setChatError(err.message || "Failed to start a new conversation session.");
    }
  };

  const handleDeleteConversation = async (sessionId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      await chatApi.deleteConversation(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        if (typeof window !== "undefined") {
          localStorage.removeItem("aegis_active_session_id");
        }
        setMessages([]);
      }
      await loadConversations();
    } catch (err: any) {
      setConversationsError(err.message || "Failed to delete conversation.");
    }
  };

  // Dynamic HITL Approval Status Cache
  const [approvalStatusCache, setApprovalStatusCache] = useState<Record<string, string>>({});

  // Bounded Polling Effect for Active Pending HITL Approvals in Active Conversation
  useEffect(() => {
    if (!workspaceReady || !activeSessionId) return;

    // Find any assistant message that has an approval_id or is waiting for human review
    const waitingMsg = messages.find(
      (m) =>
        m.role === "assistant" &&
        (m.metadata?.approval_id ||
          m.metadata?.agent_state === "WAITING_FOR_HUMAN" ||
          m.metadata?.is_waiting_for_human ||
          m.verification === "PENDING_APPROVAL" ||
          (typeof m.content === "string" && (
            m.content.includes("appr_") ||
            m.content.includes("WAITING_FOR_HUMAN") ||
            m.content.includes("Human-in-the-Loop") ||
            m.content.includes("Execution paused")
          )))
    );

    if (!waitingMsg) return;

    const approvalId =
      waitingMsg.metadata?.approval_id ||
      (typeof waitingMsg.content === "string" ? waitingMsg.content.match(/appr_[a-zA-Z0-9_-]+/)?.[0] : null);

    // If there is already a subsequent message with completed/rejected state, no need to poll
    const waitingIndex = messages.indexOf(waitingMsg);
    const hasSubsequentResolved = messages.slice(waitingIndex + 1).some(
      (m) =>
        m.role === "assistant" &&
        (m.metadata?.agent_state === "COMPLETED" ||
          m.metadata?.agent_state === "REJECTED" ||
          m.metadata?.agent_state === "FAILED" ||
          m.verification === "PASS" ||
          m.verification === "REJECTED" ||
          m.verification === "FAIL")
    );

    if (hasSubsequentResolved) {
      return;
    }

    const pollingEpoch = conversationEpoch.current;
    let pollCount = 0;
    const maxPolls = 60; // 120 seconds maximum (2s interval)
    let isCancelled = false;

    const intervalId = setInterval(async () => {
      if (isCancelled) return;
      pollCount += 1;
      if (pollCount > maxPolls) {
        clearInterval(intervalId);
        return;
      }

      try {
        const execStatusRes = await chatApi.getExecutionStatus(activeSessionId);
        if (isCancelled || pollingEpoch !== conversationEpoch.current || !execStatusRes) return;

        const currentStatus = execStatusRes.approval_status || execStatusRes.execution_status;
        const resolvedApprovalId = execStatusRes.approval_id || approvalId;
        if (resolvedApprovalId && currentStatus) {
          setApprovalStatusCache((prev) => ({ ...prev, [resolvedApprovalId]: currentStatus }));
        }

        if (
          execStatusRes.execution_status === "COMPLETED" ||
          execStatusRes.execution_status === "REJECTED" ||
          execStatusRes.execution_status === "FAILED" ||
          execStatusRes.execution_status === "APPROVED" ||
          execStatusRes.execution_status === "MODIFIED" ||
          currentStatus === "APPROVED" ||
          currentStatus === "MODIFIED" ||
          currentStatus === "REJECTED" ||
          currentStatus === "EXPIRED" ||
          currentStatus === "FAILED"
        ) {
          // Fetch updated authoritative conversation from backend
          const updatedConv = await chatApi.getConversation(activeSessionId);
          if (isCancelled || pollingEpoch !== conversationEpoch.current) return;

          if (updatedConv && updatedConv.messages) {
            const freshMessages: Message[] = updatedConv.messages.map((m) => {
              const meta = m.metadata || {};
              const routingInfo = m.routing_info || {
                task_type: m.task_type || meta.task_type,
                selected_model: m.model_id || meta.selected_model,
                routing: "automatic",
                switched: meta.switched,
                reason: meta.routing_reason,
                rag_used: m.rag_used,
              };
              return {
                id: m.id,
                role: m.role,
                content: m.content,
                timestamp: new Date(m.timestamp),
                status: m.role === "assistant" && assistantRequestFailed(m) ? "error" : "success",
                sources: m.sources,
                verification: m.verification,
                request_id: m.request_id,
                duration_ms: m.duration_ms,
                rag_used: m.rag_used,
                model_id: m.model_id,
                error_detail: m.error_detail,
                task_type: m.task_type || meta.task_type,
                document_ids: m.document_ids || meta.document_ids,
                execution_id: m.execution_id || meta.execution_id,
                execution_events: m.execution_events || meta.execution_events,
                plan: m.plan || meta.plan,
                routing_info: routingInfo,
                sandbox_execution: m.sandbox_execution || meta.sandbox_execution,
                metadata: meta,
              };
            });

            const hasNewResolved =
              freshMessages.length > messages.length ||
              freshMessages.some(
                (m) =>
                  m.role === "assistant" &&
                  (m.metadata?.agent_state === "COMPLETED" ||
                    m.metadata?.agent_state === "REJECTED" ||
                    m.metadata?.agent_state === "FAILED" ||
                    m.metadata?.artifact ||
                    m.verification === "PASS" ||
                    m.verification === "REJECTED" ||
                    m.verification === "FAIL")
              );

            if (hasNewResolved) {
              setMessages(freshMessages);
              clearInterval(intervalId);
            }
          }
        }
      } catch (err) {
        // Safe silent catch on transient network error during bounded poll
      }
    }, 2000);

    return () => {
      isCancelled = true;
      clearInterval(intervalId);
    };
  }, [activeSessionId, messages, workspaceReady, user?.id]);

  useEffect(() => {
    if (workspaceReady && (activeTab === "chat" || activeTab === "history" || activeTab === "dashboard")) {
      loadConversations();
    }
  }, [activeTab, workspaceReady, user?.id]);

  // Prompt Copy / Edit actions
  const handleCopyPrompt = async (messageId: string, content: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(content);
        setCopiedPromptId(messageId);
        setTimeout(() => {
          setCopiedPromptId((prev) => (prev === messageId ? null : prev));
        }, 2000);
      }
    } catch (err) {
      console.error("Failed to copy prompt:", err);
    }
  };

  const handleStartEditPrompt = (messageId: string, content: string) => {
    setEditingPrompt({ id: messageId, originalText: content });
    setInputMessage(content);
  };

  const handleCancelEditPrompt = () => {
    setEditingPrompt(null);
    setInputMessage("");
  };

  // Chat message submit (normal or prompt edit) with live execution event streaming
  const handleSendMessage = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || composingPrompt.current || chatLoading || sendPending.current || conversationDetailLoading) return;
    sendPending.current = true;
    const epoch = conversationEpoch.current;

    setChatError(null);
    const userMsg: Message = {
      id: `msg_${Date.now()}`,
      role: "user",
      content: trimmed,
      timestamp: new Date(),
      status: "success"
    };

    const assistantMsgId = `msg_${Date.now() + 1}`;
    const assistantMsgPlaceholder: Message = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      timestamp: new Date(),
      status: "sending"
    };

    const isEditing = Boolean(editingPrompt && activeSessionId);
    const editTargetId = editingPrompt?.id;
    setEditingPrompt(null);

    setLiveExecutionEvents([]);
    setLiveExecutionPlan(undefined);
    setLiveExecutionId(undefined);

    setMessages((prev) => [...prev, userMsg, assistantMsgPlaceholder]);
    setInputMessage("");
    setChatLoading(true);

    const onStreamEvent = (evt: ExecutionEvent) => {
      if (epoch !== conversationEpoch.current) return;
      setLiveExecutionEvents((prev) => [...prev, evt]);
      if (evt.execution_id) {
        setLiveExecutionId(evt.execution_id);
      }
      if (evt.metadata && evt.metadata.plan) {
        setLiveExecutionPlan(evt.metadata.plan);
      }
      if (evt.step_id !== undefined) {
        setLiveExecutionPlan((prevPlan) => {
          if (!prevPlan) return prevPlan;
          const updatedSteps = prevPlan.steps.map((st) => {
            if (st.step_id === evt.step_id) {
              let newStatus = st.status;
              if (evt.event_type === "STEP_STARTED") newStatus = "RUNNING";
              else if (evt.event_type === "STEP_COMPLETED") newStatus = "COMPLETED";
              else if (evt.event_type === "STEP_FAILED") newStatus = "FAILED";
              return {
                ...st,
                status: newStatus,
                selected_model: evt.metadata?.model_id || st.selected_model,
                duration_ms: evt.metadata?.duration_ms ?? st.duration_ms,
                verification_result: evt.metadata?.verification_result ?? st.verification_result,
                is_replan: evt.metadata?.is_replan ?? st.is_replan,
              };
            }
            return st;
          });
          return { ...prevPlan, steps: updatedSteps };
        });
      }
    };

    try {
      let response;
      if (isEditing && activeSessionId && editTargetId) {
        try {
          response = await chatApi.editPromptStream(activeSessionId, editTargetId, trimmed, currentModel?.model_id, onStreamEvent);
        } catch {
          if (epoch !== conversationEpoch.current) return;
          // Fallback to non-streaming edit
          response = await chatApi.editPrompt(activeSessionId, editTargetId, trimmed, currentModel?.model_id);
        }
      } else {
        try {
          response = await chatApi.sendMessageStream(trimmed, activeSessionId || undefined, onStreamEvent);
        } catch {
          if (epoch !== conversationEpoch.current) return;
          // Fallback to non-streaming chat
          response = await chatApi.sendMessage(trimmed, activeSessionId || undefined);
        }
      }
      if (epoch !== conversationEpoch.current) return;
      if (response.session_id) {
        setActiveSessionId(response.session_id);
        if (typeof window !== "undefined") {
          localStorage.setItem("aegis_active_session_id", response.session_id);
        }
      }
      const isRagUsed = response.rag_used ?? (response.sources && response.sources.length > 0);
      const selectedModel = response.routing_info?.selected_model || response.model_info?.model_id || currentModel?.model_id || "NOT REPORTED";
      const taskType = response.routing_info?.task_type || "GENERAL_TEXT";
      const assistantMetadata = {
        approval_id: response.approval_id,
        plan_id: response.plan_id,
        agent_state: response.agent_state,
        is_waiting_for_human: response.is_waiting_for_human,
        artifact: response.artifact,
        artifacts: response.artifacts,
        ...(response.metadata || {}),
      };
      
      setMessages((prev) => 
        prev.map((msg) => 
          msg.id === assistantMsgId 
            ? {
                ...msg,
                content: response.answer,
                contentKind: "answer",
                status: assistantRequestFailed(response) ? "error" : "success",
                sources: response.sources,
                verification: response.verification || "UNVERIFIED",
                request_id: response.request_id,
                duration_ms: response.duration_ms,
                rag_used: isRagUsed,
                model_id: selectedModel,
                task_type: taskType,
                execution_id: response.execution_id,
                execution_events: response.execution_events,
                plan: response.plan,
                routing_info: response.routing_info,
                sandbox_execution: response.sandbox_execution,
                metadata: assistantMetadata,
              }
            : msg
        )
      );
      await loadConversations(false);
    } catch (err: any) {
      if (epoch !== conversationEpoch.current) return;
      setMessages((prev) => 
        prev.map((msg) => 
          msg.id === assistantMsgId 
            ? {
                ...msg,
                content: err.message || "Failed to generate local AI reasoning response.",
                contentKind: "diagnostic",
                status: "error",
                error_detail: err.detail || err.message
              }
            : msg
        )
      );
      // The failed message is the primary error presentation; keep workspace errors separate.
    } finally {
      if (epoch === conversationEpoch.current) { sendPending.current = false; setChatLoading(false); }
    }
  };

  // Ingestion upload submit
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
    }
  };

  const handleUploadFile = async (e?: React.FormEvent, visibility: string = "PRIVATE") => {
    if (e && e.preventDefault) e.preventDefault();
    if (!selectedFile || uploading) return;

    setUploading(true);
    setUploadSuccess(null);
    setUploadError(null);
    setLastUploadDoc(null);
    setUploadFailedStage(null);
    setUploadProgressStage("DOCUMENT UPLOAD");

    try {
      setUploadProgressStage("TEXT EXTRACTION");
      await new Promise(r => setTimeout(r, 150));
      
      setUploadProgressStage("EMBEDDING");
      const doc = await ragApi.ingestDocument(selectedFile, visibility);
      setLastUploadDoc(doc);
      
      setUploadProgressStage("CHROMADB COMMIT");
      await new Promise(r => setTimeout(r, 150));
      
      if (doc.is_duplicate) {
        setUploadSuccess("Existing document version detected.");
      } else if (doc.version && doc.version > 1) {
        setUploadSuccess(`Updated document version detected (v${doc.version}).`);
      } else {
        setUploadSuccess(`Ingested and indexed '${selectedFile.name}' successfully into local ChromaDB with ${visibility} visibility.`);
      }
      setSelectedFile(null);
      loadDocuments();
    } catch (err: any) {
      setUploadFailedStage("Embedding Generation");
      setUploadError(err.message || "Document indexing failed.");
    } finally {
      setUploading(false);
      setUploadProgressStage(null);
    }
  };

  const ragRequest = useRef(0);
  const ragRequestPending = useRef(false);
  const invalidateRag = useCallback(() => { ragRequest.current++; }, []);
  useEffect(() => {
    ragRequest.current++;
    ragRequestPending.current = false;
    setRagQueryLoading(false);
    setRagQueryResponse(null);
    setRagQueryError(null);
    return invalidateRag;
  }, [ragSelectedDocId, invalidateRag]);

  const handleExecuteRagQuery = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const queryText = ragQueryText.trim();
    if (!queryText || ragQueryLoading || ragRequestPending.current) return;
    ragRequestPending.current = true;
    const request = ++ragRequest.current;
    setRagQueryLoading(true);
    setRagQueryError(null);
    setRagQueryResponse(null);

    // 1. Check if user input is a Document Generation Request
    const intent = parseGenerationIntent(queryText, documents, ragSelectedDocId);

    if (intent.isGeneration) {
      if (intent.error) {
        setRagQueryError(intent.error);
        if (request === ragRequest.current) { ragRequestPending.current = false; setRagQueryLoading(false); }
        return;
      }

      try {
        const genDoc = await ragApi.generateReport({
          title: intent.title,
          topic: intent.topic,
          format: intent.format,
          document_id: intent.documentId,
          session_id: activeSessionId || undefined,
        });

        if (request !== ragRequest.current) return;
        const genResult: KnowledgeBaseGenerationResult = {
          isGenerationResult: true,
          generatedDocument: genDoc,
          sourceFilename: intent.sourceFilename,
          query: queryText,
        };

        setRagQueryResponse(genResult);
        setKnowledgeHistory((prev) => [
          {
            id: `kh_${Date.now()}`,
            query: queryText,
            timestamp: new Date().toISOString(),
            response: genResult as any,
          },
          ...prev.slice(0, 19),
        ]);

        // Refresh documents list to sync newly generated report
        loadDocuments();
      } catch (err: any) {
        if (request !== ragRequest.current) return;
        const safeError = err.detail?.message || err.detail || err.message || "Failed generating intelligence report.";
        setRagQueryError(typeof safeError === "string" ? safeError : JSON.stringify(safeError));
      } finally {
        if (request === ragRequest.current) { ragRequestPending.current = false; setRagQueryLoading(false); }
      }
      return;
    }

    // 2. Standard Grounded QA Request
    try {
      const res = await ragApi.askDocument(
        queryText,
        ragSelectedDocId || undefined,
        activeSessionId || undefined,
        ragTopK
      );
      if (request !== ragRequest.current) return;
      setRagQueryResponse(res);
      setKnowledgeHistory((prev) => [
        {
          id: `kh_${Date.now()}`,
          query: queryText,
          timestamp: new Date().toISOString(),
          response: res,
        },
        ...prev.slice(0, 19),
      ]);
    } catch (err: any) {
      if (request !== ragRequest.current) return;
      const safeError = err.detail?.message || err.detail || err.message || "Failed executing document analysis search.";
      setRagQueryError(typeof safeError === "string" ? safeError : JSON.stringify(safeError));
    } finally {
      if (request === ragRequest.current) { ragRequestPending.current = false; setRagQueryLoading(false); }
    }
  };

  const handleReindex = async (docId: string) => {
    setReindexingDocId(docId);
    try {
      await ragApi.reindexDocument(docId);
      alert("Successfully re-indexed knowledge document.");
      loadDocuments();
    } catch (err: any) {
      alert(`Re-index failed: ${err.message}`);
    } finally {
      setReindexingDocId(null);
    }
  };

  const handleDelete = async (docId: string, filename: string) => {
    if (!confirm(`Are you sure you want to permanently delete knowledge base file '${filename}'?`)) return;
    setDeletingDocId(docId);
    try {
      await ragApi.deleteDocument(docId);
      loadDocuments();
    } catch (err: any) {
      alert(`Delete failed: ${err.message}`);
    } finally {
      setDeletingDocId(null);
    }
  };

  // Code Sandbox script run
  const handleExecuteSandbox = async () => {
    if (sandboxExecuting || !sandboxCode.trim()) return;
    setSandboxExecuting(true);
    setSandboxErrorMsg(null);
    setSandboxResponse(null);
    try {
      const res = await sandboxApi.execute({ code: sandboxCode });
      setSandboxResponse(res);
      setSandboxHistory((prev) => [
        {
          id: `sh_${Date.now()}`,
          code: sandboxCode,
          language: "python",
          timestamp: new Date().toISOString(),
          response: res,
          error: null
        },
        ...prev.slice(0, 19)
      ]);
    } catch (err: any) {
      const errMsg = err.message || "Subprocess execution faulted.";
      setSandboxErrorMsg(errMsg);
      setSandboxHistory((prev) => [
        {
          id: `sh_${Date.now()}`,
          code: sandboxCode,
          language: "python",
          timestamp: new Date().toISOString(),
          response: null,
          error: errMsg
        },
        ...prev.slice(0, 19)
      ]);
    } finally {
      setSandboxExecuting(false);
    }
  };

  // Admin user provisioning submit
  const handleProvisionUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvisionSuccess(null);
    setProvisionError(null);
    if (!provisionForm.username || !provisionForm.password) {
      setProvisionError("Username and password are required.");
      return;
    }
    try {
      await usersApi.provisionUser(provisionForm);
      setProvisionSuccess(`Provisioned user '${provisionForm.username}' successfully.`);
      setProvisionForm({ username: "", password: "", role: "user" });
      loadUsersList();
    } catch (err: any) {
      setProvisionError(err.message || "Failed provisioning user account.");
    }
  };

  const handleUpdateUserStatus = async (username: string, active: boolean) => {
    try {
      await usersApi.updateUserStatus(username, active);
      loadUsersList();
    } catch (err: any) {
      alert(`Failed changing status: ${err.message}`);
    }
  };

  const handleUpdateUserRole = async (username: string, role: string) => {
    try {
      await usersApi.updateUserRole(username, role);
      loadUsersList();
    } catch (err: any) {
      alert(`Failed changing role: ${err.message}`);
    }
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetPendingRef.current || resetSuccess || !passwordResetTarget) return;
    setResetError(null);
    setResetInvalid(false);
    if (!newPasswordResetValue) {
      setResetInvalid(true);
      setResetError("Enter a new password.");
      return;
    }
    resetPendingRef.current = true;
    setResetPending(true);
    try {
      await usersApi.resetPassword(passwordResetTarget.username, newPasswordResetValue);
      setResetSuccess(`Successfully reset password for user '${passwordResetTarget.username}'.`);
      setNewPasswordResetValue("");
      resetCloseTimer.current = setTimeout(closePasswordReset, 2000);
    } catch (err: any) {
      setResetInvalid(err.status === 400 || err.status === 422);
      setResetError(err.message || "Password reset failed.");
    } finally {
      resetPendingRef.current = false;
      setResetPending(false);
    }
  };

  // Change password for logged-in user
  const handleUserChangePassword = async (e?: React.FormEvent | Record<string, unknown>) => {
    if (e && "preventDefault" in e && typeof e.preventDefault === "function") {
      e.preventDefault();
    }
    setPasswordChangeError(null);
    setPasswordChangeSuccess(null);
    if (!passwordForm.old_password || !passwordForm.new_password) {
      setPasswordChangeError("All password fields are required.");
      return;
    }
    if (passwordForm.new_password !== passwordForm.confirm_password) {
      setPasswordChangeError("New password verification check mismatch.");
      return;
    }
    if (passwordForm.new_password.length < 8) {
      setPasswordChangeError("New password must be at least 8 characters.");
      return;
    }
    setPasswordChanging(true);
    try {
      await usersApi.changePassword({
        old_password: passwordForm.old_password,
        new_password: passwordForm.new_password
      });
      setPasswordChangeSuccess("Password updated successfully. Authorized grant active.");
      setPasswordForm({ old_password: "", new_password: "", confirm_password: "" });
      setTimeout(async () => {
        await refreshProfile();
      }, 1500);
    } catch (err: any) {
      setPasswordChangeError(err.message || "Password change rejected.");
    } finally {
      setPasswordChanging(false);
    }
  };

  // Dynamic content switch renderer
  const renderTabContent = () => {
    switch (activeTab) {
      case "dashboard": {
        const recentLogs = auditLogs.slice(0, 6);
        const activeModelName = currentModel?.display_name || currentModel?.model_id || "No active model reported";

        return (
          <DashboardView
            username={user?.username}
            role={user?.role}
            activeModelName={activeModelName}
            documentCount={documents.length}
            documentsLoading={documentsLoading}
            documentsError={documentsError}
            conversationCount={conversations.length}
            conversationsLoading={conversationsLoading}
            conversationsError={conversationsError}
            modelsLoading={modelsLoading}
            modelsError={modelsError}
            health={healthStatus}
            healthLoading={healthLoading}
            healthError={healthError}
            activityLoading={auditLogsLoading}
            activityError={auditLogsError}
            recentLogs={recentLogs}
            latestMessage={messages.length ? { content: messages[messages.length - 1].content, sourceCount: messages[messages.length - 1].sources?.length } : undefined}
            onNavigate={setActiveTab}
            onNewConversation={handleNewConversation}
          />
        );
      }

      case "chat": {
        const activeSession = conversations.find(c => c.id === activeSessionId);
        const activeModelDisplay = currentModel?.display_name || currentModel?.model_id || "No active model reported";

        return (
          <div className="aegis-operational-view aegis-assistant-view space-y-6 font-sans max-w-[1600px] mx-auto pb-6">
            {/* Assistant identity and only the two persistent deployment signals. */}
            <div className="p-2 sm:px-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center space-x-3">
                  <div className="h-10 w-10 rounded-xl bg-blue-500/10 border border-blue-500/25 flex items-center justify-center text-blue-400 shrink-0 shadow-lg shadow-blue-500/5">
                    <Bot className="h-5 w-5" />
                  </div>
                  <div>
                    <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-100">
                      AI Assistant
                    </h1>
                    <p className="aegis-secondary-copy mt-0.5">
                      Work with the configured inference runtime and authorized organizational knowledge.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2.5 py-1 bg-blue-500/10 border border-blue-500/25 text-blue-300 rounded-md text-xs font-semibold flex items-center space-x-1.5">
                  <span className="h-2 w-2 rounded-full bg-blue-400" />
                  <span>Inference locality not reported</span>
                </span>
                <span className="px-2.5 py-1 bg-indigo-500/10 border border-indigo-500/25 text-indigo-300 rounded-md text-xs font-semibold flex items-center space-x-1.5">
                  <span className="h-2 w-2 rounded-full bg-indigo-400" />
                  <span>DEPLOYMENT CONFIGURATION</span>
                </span>
              </div>
            </div>

            <Drawer
              title="Conversations"
              placement="left"
              open={historyDrawerOpen}
              onClose={() => setHistoryDrawerOpen(false)}
              size={360}
              className="aegis-conversation-drawer"
              styles={{ body: { padding: 0 } }}
            >
              <ChatSidebar
                title={null}
                conversations={conversations}
                activeSessionId={activeSessionId}
                loading={conversationsLoading}
                error={conversationsError}
                onSelectConversation={(sessionId) => {
                  void handleSelectConversation(sessionId);
                  setHistoryDrawerOpen(false);
                }}
                onNewConversation={() => {
                  void handleNewConversation();
                  setHistoryDrawerOpen(false);
                }}
                onDeleteConversation={handleDeleteConversation}
                onRetry={loadConversations}
                searchQuery={conversationSearchQuery}
                setSearchQuery={setConversationSearchQuery}
              />
            </Drawer>

            {/* Conversation is primary; history is available through the drawer above. */}
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_280px] gap-6 items-start">

              {/* Conversation workspace */}
              <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-xl flex flex-col overflow-hidden min-w-0">
                {/* Active Session Sub-Header Bar */}
                <div className="aegis-assistant-session-header px-6 py-3.5 border-b border-slate-800/80 bg-[#090e1a]/90 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <Bot className="h-4.5 w-4.5 text-blue-400 shrink-0" />
                    <span className="text-sm font-semibold text-slate-100 break-words">
                      {activeSession?.title || "New conversation"}
                    </span>
                  </div>

                  <div className="flex items-center space-x-3">
                    <button
                      type="button"
                      onClick={() => setHistoryDrawerOpen(true)}
                      className="aegis-assistant-history-trigger"
                      aria-label="Open conversation history"
                      title="Open conversation history"
                    >
                      <History className="h-3.5 w-3.5" />
                      <span>History</span>
                    </button>
                    <span className="text-xs text-slate-400 max-w-[240px] break-all" title={activeModelDisplay}>
                      {activeModelDisplay}
                    </span>
                  </div>
                </div>

                {chatError && <div role="alert" className="text-sm text-rose-300 px-4">{chatError}</div>}
                {conversationDetailLoading && <div role="status" aria-live="polite" className="px-4 py-2">Loading conversation details…</div>}
                {/* Message Stream Area */}
                <div onScroll={(event) => { const area = event.currentTarget; followMessages.current = area.scrollHeight - area.scrollTop - area.clientHeight < 80; }} className="flex-1 overflow-y-auto p-4 sm:p-8 space-y-8" style={{ maxHeight: "75dvh", scrollbarGutter: "stable" }}>
                  {messages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center max-w-2xl mx-auto space-y-6 py-12 font-sans">
                      <div className="h-12 w-12 rounded-xl bg-blue-500/10 border border-blue-500/25 flex items-center justify-center text-blue-400 mx-auto shadow-lg shadow-blue-500/5">
                        <ShieldCheck className="h-6 w-6" />
                      </div>
                      
                      <div className="space-y-1.5">
                        <h3 className="text-lg font-bold text-slate-100">
                          AEGIS AI Assistant
                        </h3>
                        <p className="text-base text-slate-400 leading-relaxed max-w-lg">
                          Ask questions about authorized organizational knowledge. Inference uses the configured runtime.
                        </p>
                      </div>

                      {/* Suggested Query Chips */}
                      <div className="space-y-2.5 w-full pt-4 border-t border-slate-800/80">
                        <span className="text-xs font-semibold text-slate-400 block text-center uppercase tracking-wider">
                          Suggested Organizational Queries
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          {[
                            "What protective equipment must manufacturing employees wear?",
                            "What is our emergency shutdown procedure?",
                            "Summarize the employee leave policy."
                          ].map((promptText, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setInputMessage(promptText)}
                              className="p-4 bg-[var(--element-bg)] border border-[var(--card-border)] hover:border-blue-500/40 rounded-lg text-sm text-slate-300 hover:text-slate-100 transition-all text-left font-sans cursor-pointer"
                            >
                              "{promptText}"
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {messages.map((msg) => {
                        const isUser = msg.role === "user";

                        return (
                          <div key={msg.id} className={`flex flex-col space-y-1.5 ${isUser ? "items-end" : "items-start"}`}>
                            <div className="flex items-center space-x-2 text-xs font-semibold text-slate-400 px-1">
                              <span className={isUser ? "text-blue-400 font-bold" : "text-emerald-400 font-bold"}>
                                {isUser ? "YOU" : "AEGIS"}
                              </span>
                              <span>•</span>
                              <span className="font-mono text-xs text-slate-500">{msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                            </div>

                            <div className={`max-w-[92%] sm:max-w-[88%] ${
                              isUser 
                                ? "aegis-assistant-user-message text-slate-100 font-sans"
                                : "aegis-assistant-response text-slate-100 font-sans"
                            }`}>
                              {msg.status === "sending" ? (
                                <LiveExecutionPanel
                                  status="sending"
                                  executionId={liveExecutionId}
                                  executionEvents={liveExecutionEvents}
                                  plan={liveExecutionPlan}
                                  modelId={currentModel?.model_id}
                                />
                              ) : msg.status === "error" ? (
                                <div role="alert" className="space-y-2 text-xs text-rose-300 font-sans">
                                  <div className="flex items-center space-x-2 font-bold text-rose-400">
                                    <AlertCircle className="h-4.5 w-4.5 shrink-0" />
                                    <span>{(msg.metadata?.agent_state === "PARTIAL" || msg.plan?.status === "PARTIAL") && msg.content?.trim() && msg.contentKind !== "diagnostic" && msg.content !== msg.error_detail ? "Unable to complete this request — partial answer returned." : "Unable to complete this request."}</span>
                                  </div>
                                  {msg.content?.trim() && (msg.contentKind === "diagnostic" || msg.content === msg.error_detail || !(msg.contentKind === "answer" || msg.metadata?.agent_state === "PARTIAL" || msg.plan?.status === "PARTIAL")
                                    ? <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                                    : <div className="aegis-assistant-answer" style={{ fontSize: "var(--font-size-body)", lineHeight: 1.8 }}><SafeMarkdown content={msg.content} /></div>)}
                                  {msg.error_detail && msg.error_detail !== msg.content && <details className="aegis-assistant-details"><summary>Request diagnostics</summary><p className="whitespace-pre-wrap">{msg.error_detail}</p></details>}
                                  {msg.execution_events?.length || msg.plan ? <LiveExecutionPanel status="error" executionId={msg.execution_id} executionEvents={msg.execution_events} plan={msg.plan} durationMs={msg.duration_ms} defaultExpanded={false} /> : null}
                                  {Boolean(msg.sources?.length) && <details className="aegis-assistant-sources aegis-assistant-details"><summary>Returned sources (support not established)</summary><div className="space-y-3 pt-3">{msg.sources?.map((source, index) => <section key={index} className="space-y-1"><div className="flex gap-2"><span>{source.filename}</span>{Number.isFinite(source.page_number) && <span>Page {source.page_number}</span>}</div>{source.text && <p className="whitespace-pre-wrap">{source.text}</p>}</section>)}</div></details>}
                                </div>
                              ) : (
                                <>
                                  {/* Answer status is concise; routing detail stays below the answer. */}
                                  {!isUser && (
                                    <div className="aegis-assistant-response-status">
                                      {msg.metadata?.evidence_state === "EVIDENCE_CONFLICTING" ? <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-amber-400" /> : <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                                      <span>{msg.metadata?.is_waiting_for_human || msg.metadata?.agent_state === "WAITING_FOR_HUMAN" ? "Awaiting human review — execution not completed" : msg.metadata?.evidence_state === "EVIDENCE_CONFLICTING" ? "Conflicting evidence — review limitations" : msg.metadata?.knowledge_basis === "visual_inference" ? "Visual inference — support not established" : msg.metadata?.knowledge_basis === "general_knowledge" ? "General knowledge" : msg.rag_used ? "Retrieved sources — inspect evidence support" : "Evidence support not reported"}</span>
                                    </div>
                                  )}

                                  <div className="aegis-assistant-answer" style={{ fontSize: "var(--font-size-body)", lineHeight: 1.8 }}>
                                    {isUser ? msg.content : <SafeMarkdown content={msg.content} />}
                                  </div>

                                  {/* Live Execution Panel for Assistant Message History Replay */}
                                  {!isUser && ((msg.execution_events && msg.execution_events.length > 0) || (msg.metadata?.execution_events && msg.metadata.execution_events.length > 0) || (msg.plan?.steps && msg.plan.steps.length > 0) || (msg.metadata?.plan?.steps && msg.metadata.plan.steps.length > 0)) && (
                                    <LiveExecutionPanel
                                      status={msg.status}
                                      executionId={msg.execution_id || msg.metadata?.execution_id}
                                      executionEvents={msg.execution_events || msg.metadata?.execution_events || []}
                                      plan={msg.plan || msg.metadata?.plan}
                                      durationMs={msg.duration_ms || msg.metadata?.duration_ms}
                                      modelId={msg.model_id || msg.metadata?.selected_model}
                                      defaultExpanded={false}
                                      className="mt-3"
                                    />
                                  )}

                                  {/* User Prompt Actions: Edit & Copy */}
                                  {isUser && (
                                    <div className="flex items-center justify-end space-x-2 pt-2 border-t border-blue-400/15 text-xs font-sans mt-2">
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditPrompt(msg.id, msg.content)}
                                        className="px-2 py-1 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 hover:text-blue-100 rounded flex items-center space-x-1 cursor-pointer transition-colors border border-blue-500/20"
                                        title="Edit prompt"
                                        aria-label="Edit prompt"
                                      >
                                        <Pencil className="h-3 w-3" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleCopyPrompt(msg.id, msg.content)}
                                        className="px-2 py-1 bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-slate-100 rounded flex items-center space-x-1 cursor-pointer transition-colors border border-slate-700/60"
                                        title="Copy prompt"
                                        aria-label="Copy prompt"
                                      >
                                        {copiedPromptId === msg.id ? (
                                          <>
                                            <Check className="h-3 w-3 text-emerald-400" />
                                            <span className="text-emerald-300 font-semibold">Copied</span>
                                          </>
                                        ) : (
                                          <>
                                            <Copy className="h-3 w-3" />
                                            <span>Copy</span>
                                          </>
                                        )}
                                      </button>
                                    </div>
                                  )}

                                  {/* Sandbox material is retained but does not displace the answer. */}
                                  {!isUser && (msg.sandbox_execution || msg.metadata?.sandbox_execution) ? (
                                    (() => {
                                      const sb = msg.sandbox_execution || msg.metadata?.sandbox_execution;
                                      const isSuccess = sb.status === "SUCCESS" || sb.success;
                                      const artifacts = sb.artifacts || [];
                                      return (
                                        <details className="aegis-assistant-details">
                                          <summary>Sandbox execution {isSuccess ? "completed" : "failed"}</summary>
                                          <div className="space-y-3 pt-3">
                                          {/* Generated Code Section */}
                                          {sb.code && (
                                            <div className="space-y-1.5">
                                              <div className="flex items-center justify-between text-xs font-mono font-bold text-slate-400 uppercase tracking-wider">
                                                <span className="flex items-center space-x-1">
                                                  <Code className="h-3.5 w-3.5 text-blue-400" />
                                                  <span>GENERATED PYTHON CODE</span>
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setSandboxCode(sb.code);
                                                    setActiveTab("sandbox");
                                                  }}
                                                  className="text-xs text-blue-400 hover:text-blue-300 flex items-center space-x-1 cursor-pointer bg-blue-500/10 hover:bg-blue-500/20 px-2 py-0.5 rounded transition-all font-sans"
                                                >
                                                  <Play className="h-3 w-3" />
                                                  <span>Open in Sandbox</span>
                                                </button>
                                              </div>
                                              <pre className="p-3 bg-[#060a14] border border-slate-800/90 rounded-xl text-xs font-mono text-emerald-300 overflow-x-auto whitespace-pre leading-relaxed">
                                                <code>{sb.code}</code>
                                              </pre>
                                            </div>
                                          )}

                                          {/* Real Sandbox Execution Telemetry Card */}
                                            <div className={`p-3 rounded-lg border font-mono text-xs space-y-2 ${
                                            isSuccess 
                                              ? "bg-[#060e18]/90 border-emerald-500/30" 
                                              : "bg-[#180808]/90 border-red-500/30"
                                          }`}>
                                            <div className="flex items-center justify-between border-b border-white/10 pb-2">
                                              <div className="flex items-center space-x-2">
                                                <Terminal className={`h-4 w-4 ${isSuccess ? "text-emerald-400" : "text-red-400"}`} />
                                                <span className="font-bold text-xs uppercase tracking-wide text-slate-200">
                                                  SANDBOX EXECUTION
                                                </span>
                                                {sb.filename && (
                                                  <span className="px-2 py-0.5 rounded bg-blue-950/60 text-blue-300 text-xs font-mono border border-blue-800/60">
                                                    File: {sb.filename}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="flex items-center space-x-2">
                                                <span className={`px-2 py-0.5 rounded text-xs font-bold uppercase ${
                                                  isSuccess ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40" : "bg-red-500/20 text-red-300 border border-red-500/40"
                                                }`}>
                                                  {sb.status || (isSuccess ? "SUCCESS" : "FAILED")}
                                                </span>
                                                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 text-xs font-bold">
                                                  Exit code: {sb.exit_code}
                                                </span>
                                                {sb.duration_ms !== undefined && (
                                                  <span className="text-xs text-slate-400">
                                                    Duration: {sb.duration_ms} ms
                                                  </span>
                                                )}
                                              </div>
                                            </div>

                                            {/* STDOUT */}
                                            {sb.stdout && sb.stdout.trim() && (
                                              <div className="space-y-1">
                                                <span className="text-xs text-slate-400 font-bold uppercase tracking-wider block">
                                                  STDOUT:
                                                </span>
                                                <pre className="p-2.5 bg-black/60 rounded-lg text-slate-100 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed border border-white/5">
                                                  <code>{sb.stdout}</code>
                                                </pre>
                                              </div>
                                            )}

                                            {/* STDERR / ERROR */}
                                            {(sb.stderr || sb.error) && (
                                              <div className="space-y-1">
                                                <span className="text-xs text-red-400 font-bold uppercase tracking-wider block">
                                                  STDERR / ERROR:
                                                </span>
                                                <pre className="p-2.5 bg-red-950/40 rounded-lg text-red-300 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed border border-red-900/50">
                                                  <code>{sb.stderr || sb.error}</code>
                                                </pre>
                                              </div>
                                            )}

                                            {/* Generated Artifacts */}
                                            {artifacts.length > 0 && (
                                              <div className="space-y-1.5 pt-1 border-t border-white/10">
                                                <span className="text-xs text-indigo-300 font-bold uppercase tracking-wider block">
                                                  GENERATED ARTIFACTS ({artifacts.length}):
                                                </span>
                                                <div className="space-y-1">
                                                  {artifacts.map((art: any, aidx: number) => {
                                                    const artId = art.id || art.artifact_id;
                                                    const key = artId || art.filename;
                                                    const isDownloading = downloadingDocId === key;
                                                    const isDownloaded = downloadedDocId === key;
                                                    return (
                                                      <div key={aidx} className="flex items-center justify-between p-2 bg-indigo-950/30 border border-indigo-500/20 rounded-lg">
                                                        <div className="flex items-center space-x-2 truncate">
                                                          <FileText className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                                                          <span className="text-slate-200 text-xs truncate">{art.filename}</span>
                                                          <span className="text-xs text-slate-400">({Math.round((art.file_size || 0) / 1024 * 10) / 10} KB)</span>
                                                        </div>
                                                        <button
                                                          type="button"
                                                          disabled={isDownloading}
                                                          onClick={() => handleDownloadArtifact(art)}
                                                          className="px-2 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-bold flex items-center space-x-1 shrink-0 cursor-pointer disabled:opacity-70 font-sans"
                                                        >
                                                          {isDownloading ? (
                                                            <>
                                                              <RefreshCw className="h-3 w-3 animate-spin" />
                                                              <span>Downloading...</span>
                                                            </>
                                                          ) : isDownloaded ? (
                                                            <>
                                                              <CheckCircle2 className="h-3 w-3 text-emerald-300" />
                                                              <span>Downloaded</span>
                                                            </>
                                                          ) : (
                                                            <>
                                                              <Download className="h-3 w-3" />
                                                              <span>Download</span>
                                                            </>
                                                          )}
                                                        </button>
                                                      </div>
                                                    );
                                                  })}
                                                </div>
                                              </div>
                                            )}
                                          </div>
                                          </div>
                                        </details>
                                      );
                                    })()
                                  ) : null}

                                  {/* Clean Sources List */}
                                  {!isUser && msg.sources && msg.sources.length > 0 && (
                                    <div className="aegis-assistant-sources border-t border-slate-800/80 pt-3 space-y-2 text-xs">
                                      <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                                        Sources
                                      </div>
                                      <div className="space-y-1">
                                        {msg.sources.map((source, idx) => (
                                          <div key={idx} className="flex items-center space-x-2 text-slate-300 text-xs">
                                            <span className="text-blue-400">•</span>
                                            <span>{source.filename}</span>
                                            {Number.isFinite(source.page_number) && <span className="aegis-technical-metadata">Page {source.page_number}</span>}
                                          </div>
                                        ))}
                                      </div>

                                      {/* Collapsible Evidence Passages */}
                                      <details className="pt-2 text-xs cursor-pointer">
                                        <summary className="text-xs font-mono text-slate-500 hover:text-slate-300 select-none">
                                          ▸ View evidence passages ({msg.sources.length})
                                        </summary>
                                        <div className="space-y-2 pt-2">
                                          {msg.sources.map((src, idx) => (
                                            <div key={idx} className="p-3 bg-[#080d1a] border border-slate-800/80 rounded-lg space-y-1 text-xs">
                                              <div className="flex items-center justify-between text-xs font-semibold text-blue-300 border-b border-slate-800/80 pb-1">
                                                <span>{src.filename}</span>
                                                {Number.isFinite(src.page_number) && <span className="text-slate-400 font-mono text-xs">Page {src.page_number}</span>}
                                              </div>
                                              {src.text && (
                                                <p className="text-slate-300 text-xs italic leading-relaxed pt-1 whitespace-pre-wrap">
                                                  "{src.text}"
                                                </p>
                                              )}
                                            </div>
                                          ))}
                                        </div>
                                      </details>
                                    </div>
                                  )}

                                  {/* Interactive HITL Approval Gate Banner */}
                                   {!isUser && (msg.metadata?.approval_id || msg.metadata?.agent_state === "WAITING_FOR_HUMAN" || msg.metadata?.is_waiting_for_human || msg.verification === "PENDING_APPROVAL" || (typeof msg.content === "string" && (msg.content.includes("appr_") || msg.content.includes("WAITING_FOR_HUMAN") || msg.content.includes("Human-in-the-Loop") || msg.content.includes("Execution paused")))) && (
                                     (() => {
                                       const matchedId = msg.metadata?.approval_id || (typeof msg.content === "string" ? msg.content.match(/appr_[a-zA-Z0-9_-]+/)?.[0] : null);
                                       const msgIdx = messages.indexOf(msg);
                                       const subsequentMessages = msgIdx >= 0 ? messages.slice(msgIdx + 1) : [];
                                       const subsequentAssistant = subsequentMessages.find((m) => m.role === "assistant" && matchedId && m.metadata?.approval_id === matchedId);
                                       
                                       const isSubsequentCompleted = Boolean(subsequentAssistant && (
                                         subsequentAssistant.metadata?.agent_state === "COMPLETED"
                                       ));
                                       const isSubsequentRejected = Boolean(subsequentAssistant && (
                                         subsequentAssistant.metadata?.agent_state === "REJECTED" ||
                                         subsequentAssistant.verification === "REJECTED" ||
                                         (typeof subsequentAssistant.content === "string" && subsequentAssistant.content.includes("rejected"))
                                       ));
                                       
                                       const cachedStatus = matchedId ? approvalStatusCache[matchedId] : null;
                                       const isCompleted = msg.metadata?.agent_state === "COMPLETED" || isSubsequentCompleted || cachedStatus === "COMPLETED";
                                       const isRejected = msg.metadata?.agent_state === "REJECTED" || isSubsequentRejected || cachedStatus === "REJECTED";
                                       const isModified = cachedStatus === "MODIFIED" && !isCompleted && !isRejected;
                                       const isResuming = (cachedStatus === "APPROVED" || isModified) && !isCompleted && !isRejected;

                                       const renderWorkflowLifecycle = (stage: "WAITING_FOR_HUMAN" | "RESUMING" | "COMPLETED" | "REJECTED" | "MODIFIED") => {
                                         const steps = [
                                           { label: "AI Task", status: "completed" },
                                           { label: "Review Requested", status: "completed" },
                                           { label: "Human Decision Required", status: "completed" },
                                           {
                                             label: "Human Review",
                                             status: stage === "WAITING_FOR_HUMAN" ? "active_amber" : stage === "REJECTED" ? "rejected" : "completed",
                                           },
                                           {
                                             label: stage === "REJECTED" ? "Stopped" : stage === "MODIFIED" ? "Modified" : "Review Decision",
                                             status: stage === "WAITING_FOR_HUMAN" ? "pending" : stage === "REJECTED" ? "rejected" : "completed",
                                           },
                                           {
                                             label: stage === "MODIFIED" ? "Replanning" : "Execution Resumed",
                                             status: stage === "RESUMING" ? "active_blue" : stage === "COMPLETED" ? "completed" : "pending",
                                           },
                                           {
                                             label: "Execution Reported Complete",
                                             status: stage === "COMPLETED" ? "completed" : stage === "RESUMING" ? "active_blue" : "pending",
                                           },
                                           {
                                             label: "Review Outcome Recorded",
                                             status: stage === "COMPLETED" ? "completed" : "pending",
                                           },
                                           {
                                             label: "Inspect Returned Artifacts",
                                             status: stage === "COMPLETED" ? "completed" : "pending",
                                           },
                                         ];

                                         return (
                                           <div className="pt-2 border-t border-white/[0.08] overflow-x-auto pb-1">
                                             <div className="flex items-center min-w-max space-x-1 sm:space-x-1.5 text-xs font-mono">
                                               {steps.map((st, i) => (
                                                 <React.Fragment key={i}>
                                                   <div
                                                     className={`flex items-center space-x-1 px-2 py-0.5 rounded border transition-all ${
                                                       st.status === "completed"
                                                         ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-300"
                                                         : st.status === "active_amber"
                                                         ? "bg-amber-950/60 border-amber-500/50 text-amber-200 font-bold animate-pulse shadow-sm shadow-amber-500/10"
                                                         : st.status === "active_blue"
                                                         ? "bg-blue-950/60 border-blue-500/50 text-blue-200 font-bold animate-pulse shadow-sm shadow-blue-500/10"
                                                         : st.status === "rejected"
                                                         ? "bg-rose-950/60 border-rose-500/40 text-rose-300 font-bold"
                                                         : "bg-slate-900/40 border-slate-800 text-slate-500"
                                                     }`}
                                                   >
                                                     {st.status === "completed" ? (
                                                       <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                                                     ) : st.status === "active_amber" ? (
                                                       <Shield className="h-3 w-3 text-amber-400 shrink-0" />
                                                     ) : st.status === "active_blue" ? (
                                                       <RefreshCw className="h-3 w-3 text-blue-400 shrink-0 animate-spin" />
                                                     ) : st.status === "rejected" ? (
                                                       <XCircle className="h-3 w-3 text-rose-400 shrink-0" />
                                                     ) : (
                                                       <span className="h-1.5 w-1.5 rounded-full bg-slate-600 shrink-0" />
                                                     )}
                                                     <span>{st.label}</span>
                                                   </div>
                                                   {i < steps.length - 1 && (
                                                     <span className={`text-xs ${st.status === "completed" ? "text-emerald-500/60" : "text-slate-700"}`}>
                                                       →
                                                     </span>
                                                   )}
                                                 </React.Fragment>
                                               ))}
                                             </div>
                                           </div>
                                         );
                                       };

                                       if (isCompleted) return null; // Handled by separate card

                                       if (isRejected) {
                                         return (
                                           <div className="mt-3.5 p-4 bg-rose-500/10 border border-rose-500/40 rounded-xl space-y-3 text-xs shadow-lg">
                                             <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/20 pb-3">
                                               <div className="flex items-center space-x-2.5">
                                                 <div className="h-8 w-8 rounded-lg bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-300 shrink-0">
                                                   <XCircle className="h-4.5 w-4.5" />
                                                 </div>
                                                 <div>
                                                   <div className="font-bold text-rose-200 uppercase tracking-wider text-xs flex items-center space-x-2">
                                                     <span>Approval Rejected — Execution Halted</span>
                                                     <span className="text-xs font-mono px-2 py-0.5 bg-rose-950/80 border border-rose-500/40 text-rose-300 rounded font-bold">
                                                       REJECTED
                                                     </span>
                                                   </div>
                                                   <p className="text-xs text-rose-300/80 mt-0.5">
                                                     The backend reports this review was rejected.
                                                   </p>
                                                 </div>
                                               </div>
                                             </div>
                                             <p className="text-xs text-slate-300 leading-relaxed font-sans">
                                               The review was rejected. No artifact or execution outcome is inferred from that decision alone.
                                             </p>
                                             {renderWorkflowLifecycle("REJECTED")}
                                           </div>
                                         );
                                       }

                                       if (isModified) {
                                         return (
                                           <div className="mt-3.5 p-4 bg-purple-500/10 border border-purple-500/40 rounded-xl space-y-3 text-xs shadow-lg">
                                             <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-500/20 pb-3">
                                               <div className="flex items-center space-x-2.5">
                                                 <div className="h-8 w-8 rounded-lg bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-300 shrink-0">
                                                   <RefreshCw className="h-4.5 w-4.5 animate-spin" />
                                                 </div>
                                                 <div>
                                                   <div className="font-bold text-purple-200 uppercase tracking-wider text-xs flex items-center space-x-2">
                                                     <span>Human Modification Requested</span>
                                                     <span className="text-xs font-mono px-2 py-0.5 bg-purple-950/80 border border-purple-500/40 text-purple-300 rounded font-bold">
                                                       MODIFIED
                                                     </span>
                                                   </div>
                                                   <p className="text-xs text-purple-300/80 mt-0.5">
                                                     The backend reports reviewer modifications. Execution progress is reported separately.
                                                   </p>
                                                 </div>
                                               </div>
                                             </div>
                                             <p className="text-xs text-slate-300 leading-relaxed font-sans">
                                               Inspect the revised request and subsequent backend execution outcome. Modifications do not establish completion or verification.
                                             </p>
                                             {renderWorkflowLifecycle("MODIFIED")}
                                           </div>
                                         );
                                       }

                                       if (isResuming) {
                                         return (
                                           <div className="mt-3.5 p-4 bg-blue-500/10 border border-blue-500/40 rounded-xl space-y-3 text-xs shadow-lg animate-pulse">
                                             <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-500/20 pb-3">
                                               <div className="flex items-center space-x-2.5">
                                                 <div className="h-8 w-8 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-300 shrink-0">
                                                   <RefreshCw className="h-4.5 w-4.5 animate-spin" />
                                                 </div>
                                                 <div>
                                                   <div className="font-bold text-blue-200 uppercase tracking-wider text-xs flex items-center space-x-2">
                                                     <span>Approval Recorded — Awaiting Execution Outcome</span>
                                                     <span className="text-xs font-mono px-2 py-0.5 bg-blue-950/80 border border-blue-500/40 text-blue-300 rounded font-bold">
                                                       RESUMING
                                                     </span>
                                                   </div>
                                                   <p className="text-xs text-blue-300/80 mt-0.5">
                                                     The backend reports approval. Compilation and artifact verification have not been established by this status.
                                                   </p>
                                                 </div>
                                               </div>
                                             </div>
                                             <p className="text-xs text-slate-300 leading-relaxed font-sans">
                                               Inspect the subsequent backend response for execution status and any returned artifact metadata.
                                             </p>
                                             {renderWorkflowLifecycle("RESUMING")}
                                           </div>
                                         );
                                       }

                                       return (
                                         <div className="mt-3.5 p-4 bg-amber-500/10 border border-amber-500/40 rounded-xl space-y-3.5 text-xs shadow-lg">
                                           <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 pb-3">
                                             <div className="flex items-center space-x-2.5">
                                               <div className="h-8 w-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-300 shrink-0">
                                                 <Shield className="h-4.5 w-4.5" />
                                               </div>
                                               <div>
                                                 <div className="font-bold text-amber-200 uppercase tracking-wider text-xs flex items-center space-x-2">
                                                   <span>Human Approval Required</span>
                                                   <span className="text-xs font-mono px-2 py-0.5 bg-amber-950/80 border border-amber-500/40 text-amber-300 rounded font-bold">
                                                     WAITING FOR HUMAN
                                                   </span>
                                                 </div>
                                                 <p className="text-xs text-amber-300/80 mt-0.5">
                                                   AEGIS has reached a consequential workflow boundary.
                                                 </p>
                                               </div>
                                             </div>

                                             {isAuthorizedReviewer ? (
                                               <button
                                                 type="button"
                                                 onClick={() => {
                                                   if (matchedId) setTargetApprovalId(matchedId);
                                                   setActiveTab("approvals");
                                                 }}
                                                 className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs flex items-center justify-center space-x-1.5 shrink-0 shadow transition-all cursor-pointer font-sans"
                                               >
                                                 <span>Review Approval Gate</span>
                                                 <ChevronRight className="h-3.5 w-3.5" />
                                               </button>
                                             ) : (
                                               <span className="px-3 py-1.5 rounded-lg bg-amber-950/60 border border-amber-500/30 text-amber-300 text-xs font-mono flex items-center space-x-1.5">
                                                 <Clock className="h-3.5 w-3.5 text-amber-400" />
                                                 <span>Awaiting Department Reviewer</span>
                                               </span>
                                             )}
                                           </div>

                                           <p className="text-xs text-slate-300 leading-relaxed font-sans">
                                             The backend has requested human review. Inspect the proposed draft and sources before deciding; a pending review does not establish factual verification.
                                           </p>

                                           <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-2.5 bg-[#080d1a]/80 border border-amber-500/20 rounded-lg text-xs font-mono">
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Status</span>
                                               <span className="text-amber-300 font-semibold">WAITING FOR HUMAN</span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Requester</span>
                                               <span className="text-slate-200 font-semibold truncate block" title={user?.username || "Authorized Operator"}>
                                                 {user?.username || "Authorized Operator"}
                                               </span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Department</span>
                                               <span className="text-slate-200 font-semibold truncate block" title={user?.department_name || "Operations"}>
                                                 {user?.department_name || "Operations"}
                                               </span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Approval ID</span>
                                               <span className="text-amber-300 font-semibold truncate block" title={matchedId || "Pending"}>
                                                 {matchedId || "Pending"}
                                               </span>
                                             </div>
                                           </div>

                                           <div className="flex items-center space-x-2 text-xs text-slate-400 font-sans border-t border-amber-500/15 pt-2.5">
                                             <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                             <span>Your work is safely paused. No final deliverable has been published yet.</span>
                                           </div>

                                           {renderWorkflowLifecycle("WAITING_FOR_HUMAN")}
                                         </div>
                                       );
                                     })()
                                   )}

                                   {/* Compiled Deliverable Card */}
                                   {!isUser && (msg.metadata?.artifact || (msg.metadata?.artifacts && msg.metadata.artifacts.length > 0)) && (
                                     (() => {
                                       const art = msg.metadata.artifact || msg.metadata.artifacts[0];
                                       const artId = art?.id || art?.artifact_id;
                                       const artFilename = art?.filename || art?.artifact_name;
                                       if (!art || !artFilename) return null;
                                       const artTitle = art?.title || (artFilename ? artFilename.replace(/\.[^/.]+$/, "").replace(/_/g, " ") : "Industrial Deliverable");
                                       const formatName = String(art.format || artFilename.split(".").pop() || "pdf").toUpperCase();
                                       const downloadKey = artId || artFilename;
                                       const isDownloadingThis = downloadingDocId === downloadKey;
                                       const isDownloadedThis = downloadedDocId === downloadKey;
                                       const fileSizeFormatted = art.file_size ? `${Math.round(art.file_size / 1024 * 10) / 10} KB` : "Not reported";

                                       return (
                                         <div className="mt-4 rounded-xl border border-emerald-500/40 bg-[#071318]/90 p-4 shadow-lg space-y-3 font-sans">
                                           <div className="flex items-center justify-between border-b border-emerald-500/20 pb-2.5">
                                             <div className="flex items-center space-x-2 text-xs font-bold uppercase tracking-wider text-emerald-300">
                                               <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                                               <span>Artifact Reported by Backend</span>
                                             </div>
                                             <span className="rounded bg-emerald-950/80 border border-emerald-500/40 px-2 py-0.5 text-xs font-mono font-bold text-emerald-300">
                                               DELIVERABLE
                                             </span>
                                           </div>

                                           <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                                             <div className="flex items-start space-x-3 min-w-0">
                                               <div className="h-10 w-10 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0 mt-0.5">
                                                 <FileText className="h-5 w-5" />
                                               </div>
                                               <div className="min-w-0 space-y-0.5">
                                                 <div className="text-xs text-slate-400 uppercase font-semibold tracking-wider">Final deliverable</div>
                                                 <div className="font-bold text-slate-100 text-sm capitalize truncate">{artTitle}</div>
                                                 <div className="font-mono text-xs text-slate-400 truncate">{artFilename}</div>
                                               </div>
                                             </div>

                                             <div className="shrink-0 flex sm:flex-col items-end justify-between sm:justify-center gap-2">
                                               <button
                                                 type="button"
                                                 disabled={isDownloadingThis}
                                                 onClick={() => handleDownloadArtifact(art)}
                                                 className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center space-x-2 transition-all cursor-pointer shadow-md font-sans ${
                                                   isDownloadedThis
                                                     ? "bg-emerald-800 text-emerald-100 border border-emerald-500/50"
                                                     : isDownloadingThis
                                                     ? "bg-emerald-950 border border-emerald-600/50 text-emerald-300 cursor-wait opacity-80"
                                                     : "bg-emerald-600 hover:bg-emerald-500 text-white hover:shadow-emerald-500/25"
                                                 }`}
                                               >
                                                 {isDownloadingThis ? (
                                                   <>
                                                     <RefreshCw className="h-4 w-4 animate-spin" />
                                                     <span>Downloading...</span>
                                                   </>
                                                 ) : isDownloadedThis ? (
                                                   <>
                                                     <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                                                     <span>Downloaded</span>
                                                   </>
                                                 ) : (
                                                   <>
                                                     <Download className="h-4 w-4" />
                                                     <span>Download Document</span>
                                                   </>
                                                 )}
                                               </button>
                                             </div>
                                           </div>

                                           <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-emerald-500/15 text-xs font-mono">
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Format</span>
                                               <span className="text-emerald-300 font-bold px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/30 inline-block mt-0.5">
                                                 {formatName}
                                               </span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Size</span>
                                               <span className="text-slate-200 font-semibold inline-block mt-0.5">{fileSizeFormatted}</span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Artifact status</span>
                                               <span className="text-emerald-400 font-semibold flex items-center space-x-1 mt-0.5">
                                                 <CheckCircle2 className="h-3 w-3 inline" />
                                                 <span>Artifact metadata returned</span>
                                               </span>
                                             </div>
                                             <div>
                                               <span className="text-slate-400 text-xs block uppercase">Review reference</span>
                                               <span className="text-emerald-300 font-semibold flex items-center space-x-1 mt-0.5">
                                                 <ShieldCheck className="h-3 w-3 inline" />
                                                 <span>{msg.metadata?.approval_id ? "Review reference returned" : "Not reported"}</span>
                                               </span>
                                             </div>
                                           </div>

                                           {downloadError && downloadingDocId === null && (
                                             <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 text-xs flex items-center space-x-2">
                                               <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                                               <span>{downloadError}</span>
                                             </div>
                                           )}
                                         </div>
                                       );
                                     })()
                                   )}

                                   {/* Technical telemetry is preserved only when supplied by the backend. */}
                                   {!isUser && (
                                     (msg.task_type || msg.routing_info?.task_type || msg.model_id || msg.routing_info?.selected_model || msg.routing_info?.routing || msg.routing_info?.rag_used !== undefined || msg.rag_used !== undefined || msg.sandbox_execution || msg.metadata?.sandbox_execution || msg.duration_ms !== undefined) && (
                                       <details className="aegis-assistant-details">
                                         <summary>Execution details</summary>
                                         <dl className="aegis-assistant-telemetry-grid">
                                           {(msg.task_type || msg.routing_info?.task_type) && <><dt>Task</dt><dd>{formatTaskType(msg.task_type || msg.routing_info?.task_type)}</dd></>}
                                           {(msg.model_id || msg.routing_info?.selected_model) && <><dt>Model</dt><dd>{msg.model_id || msg.routing_info?.selected_model}</dd></>}
                                           {msg.routing_info?.routing && <><dt>Routing</dt><dd>{msg.routing_info.routing}</dd></>}
                                           {(msg.rag_used !== undefined || msg.routing_info?.rag_used !== undefined) && <><dt>Retrieval</dt><dd>{(msg.rag_used ?? msg.routing_info?.rag_used) ? "Used — support assessed separately" : "Not used"}</dd></>}
                                           {(msg.sandbox_execution || msg.metadata?.sandbox_execution) && <><dt>Sandbox</dt><dd>{(msg.sandbox_execution || msg.metadata?.sandbox_execution)?.success ? "Completed" : "Failed"}</dd></>}
                                           {msg.duration_ms !== undefined && <><dt>Duration</dt><dd>{msg.duration_ms} ms</dd></>}
                                         </dl>
                                       </details>
                                     )
                                   )}
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      <div ref={messagesEndRef} />
                    </div>
                  )}
                </div>

                {/* Bottom Input Composer */}
                <div style={{ padding: "var(--space-6)", background: "var(--element-bg)", borderColor: "var(--card-border)" }} className="aegis-assistant-composer shrink-0 space-y-2">
                  {editingPrompt && (
                    <div className="flex items-center justify-between px-3.5 py-2 bg-blue-950/50 border border-blue-500/30 rounded-lg text-xs text-blue-300 font-sans shadow-sm animate-fadeIn">
                      <div className="flex items-center space-x-2">
                        <Pencil className="h-3.5 w-3.5 text-blue-400 shrink-0" />
                        <span className="font-semibold text-slate-100">Editing previous prompt</span>
                        <span className="text-xs text-slate-400 font-mono hidden sm:inline">• Original preserved in history</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleCancelEditPrompt}
                        className="text-xs text-slate-400 hover:text-slate-200 px-2 py-0.5 rounded hover:bg-white/5 cursor-pointer font-sans transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSendMessage(inputMessage);
                    }}
                    className="space-y-2"
                  >
                    <div className={`relative bg-[#080d1a] border rounded-xl p-3 focus-within:ring-2 focus-within:ring-blue-500/40 transition-all flex items-end justify-between ${
                      editingPrompt ? "border-blue-500/40 shadow-[0_0_15px_rgba(59,130,246,0.1)]" : "border-slate-800"
                    }`}>
                      <textarea
                        rows={2}
                        maxLength={1000}
                        onCompositionStart={() => { composingPrompt.current = true; }}
                        onCompositionEnd={() => { composingPrompt.current = false; }}
                        value={inputMessage}
                        onChange={(e) => setInputMessage(e.target.value.slice(0, 1000))}
                        placeholder={editingPrompt ? "Modify prompt and click Update & Run..." : "Ask AEGIS..."}
                        disabled={chatLoading || conversationDetailLoading}
                        aria-label="Ask AEGIS"
                        aria-describedby="aegis-composer-help aegis-composer-limit"
                        className="w-full bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none font-sans resize-none leading-relaxed pr-10"
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !composingPrompt.current && !e.nativeEvent?.isComposing && e.nativeEvent?.keyCode !== 229) {
                            e.preventDefault();
                            handleSendMessage(inputMessage);
                          }
                        }}
                      />
                      
                      <div className="flex items-center space-x-2 shrink-0">
                        <span className="text-xs text-slate-500 font-mono select-none pr-1">
                          {inputMessage.length}/1000
                        </span>

                        {editingPrompt ? (
                          <div className="flex items-center space-x-1.5">
                            <button
                              type="button"
                              onClick={handleCancelEditPrompt}
                              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={!inputMessage.trim() || chatLoading || conversationDetailLoading}
                              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold flex items-center space-x-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow"
                              title="Update & Run"
                              aria-busy={chatLoading}
                            >
                              <span>Update & Run</span>
                              <Send className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="submit"
                            disabled={!inputMessage.trim() || chatLoading || conversationDetailLoading}
                            className="h-9 w-9 rounded-lg bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                            title="Send Message"
                            aria-label="Send Message"
                            aria-busy={chatLoading}
                          >
                            <Send className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                    <p id="aegis-composer-help" className="aegis-secondary-copy">{chatLoading ? "Input is disabled while the request runs." : "Enter to send · Shift+Enter for a new line."}</p>
                    <p id="aegis-composer-limit" role="status" aria-live="polite" className="aegis-secondary-copy">{inputMessage.length >= 1000 ? "1,000-character limit reached. Shorten your message to add more text." : "Maximum 1,000 characters."}</p>
                  </form>
                </div>
              </div>

              <AssistantContextPanel
                documents={documents}
                currentModel={currentModel}
                isAdmin={user?.role === "admin"}
                onOpenDocuments={() => setActiveTab("documents")}
                onOpenModels={() => setActiveTab("models")}
              />
            </div>
          </div>
        );
      }
      case "rag": {
        return (
          <KnowledgeBaseView
            documents={documents}
            loading={documentsLoading}
            error={documentsError}
            query={ragQueryText}
            setQuery={setRagQueryText}
            topK={ragTopK}
            setTopK={setRagTopK}
            selectedDocId={ragSelectedDocId}
            setSelectedDocId={setRagSelectedDocId}
            onSearch={() => handleExecuteRagQuery({ preventDefault: () => {} } as React.FormEvent)}
            searching={ragQueryLoading}
            result={ragQueryResponse}
            queryError={ragQueryError}
            history={knowledgeHistory}
            onSelectHistory={(item) => {
              ragRequest.current++;
              ragRequestPending.current = false;
              setRagQueryLoading(false);
              setRagQueryError(item.response ? null : "Details are unavailable for this history record.");
              setRagQueryText(item.query);
              setRagQueryResponse(item.response);
            }}
            onRefreshDocuments={loadDocuments}
          />
        );
      }

      case "documents": {
        return (
          <DocumentsView
            documents={documents}
            loading={documentsLoading}
            error={documentsError}
            file={selectedFile}
            uploading={uploading}
            uploadProgressStage={uploadProgressStage}
            uploadSuccess={uploadSuccess}
            uploadError={uploadError}
            uploadResult={lastUploadDoc}
            search={docSearchQuery}
            setSearch={setDocSearchQuery}
            status={docStatusFilter}
            setStatus={setDocStatusFilter}
            type={docTypeFilter}
            setType={setDocTypeFilter}
            onFile={setSelectedFile}
            onUpload={(vis?: string) => handleUploadFile(undefined, vis || "PRIVATE")}
            currentUser={user}
            onAnalyze={(document) => {
              setRagSelectedDocId(document.id);
              setActiveTab("rag");
            }}
            onRefresh={loadDocuments}
            onReindex={handleReindex}
            onDelete={handleDelete}
            reindexing={reindexingDocId}
            deleting={deletingDocId}
          />
        );
      }

      case "models": {
        const runtimeState = healthLoading ? "checking" : healthError ? "unavailable" : healthStatus?.services?.ai_runtime === "healthy" ? "available" : healthStatus?.services?.ai_runtime === "degraded" ? "unavailable" : "unknown";
        return (
          <ModelsView
            models={modelRegistry}
            current={currentModel}
            loading={modelsLoading}
            error={modelsError}
            runtimeState={runtimeState}
            switching={swappingModelId}
            testing={testingModelId}
            test={testResult}
            onSelect={handleSelectModel}
            onTest={handleTestInference}
          />
        );
      }

      case "sandbox": {
        return (
          <SandboxView
            code={sandboxCode}
            setCode={setSandboxCode}
            executing={sandboxExecuting}
            response={sandboxResponse}
            error={sandboxErrorMsg}
            onExecute={handleExecuteSandbox}
            history={sandboxHistory}
            onSelectHistory={(item) => {
              setSandboxCode(item.code);
              setSandboxResponse(item.response);
              setSandboxErrorMsg(item.error || null);
            }}
            onClearHistory={() => setSandboxHistory([])}
          />
        );
      }

      case "history": {
        return (
          <HistoryView
            conversations={conversations}
            conversationsLoading={conversationsLoading}
            conversationsError={conversationsError}
            onRefreshConversations={loadConversations}
            onSelectConversation={handleSelectConversation}
            onDeleteConversation={handleDeleteConversation}
            sandboxHistory={sandboxHistory}
            onSelectSandbox={(item) => {
              setSandboxCode(item.code);
              setSandboxResponse(item.response);
              setSandboxErrorMsg(item.error || null);
            }}
            onClearSandboxHistory={() => setSandboxHistory([])}
            knowledgeHistory={knowledgeHistory}
            onSelectKnowledge={(item) => {
              ragRequest.current++;
              ragRequestPending.current = false;
              setRagQueryLoading(false);
              setRagQueryError(item.response ? null : "Details are unavailable for this history record.");
              setRagQueryText(item.query);
              setRagQueryResponse(item.response);
            }}
            onClearKnowledgeHistory={() => setKnowledgeHistory([])}
            onNavigateTab={setActiveTab}
          />
        );
      }

      case "audit": {
        const filteredLogs = auditLogs.filter((log) => {
          const matchesAction = auditActionFilter ? log.action === auditActionFilter : true;
          const matchesStatus = auditStatusFilter ? log.status === auditStatusFilter : true;
          const matchesUser = auditUserFilter ? log.username?.toLowerCase().includes(auditUserFilter.toLowerCase()) : true;
          const matchesSearch = auditSearchQuery 
            ? (log.username?.toLowerCase().includes(auditSearchQuery.toLowerCase()) || 
               log.request_id?.toLowerCase().includes(auditSearchQuery.toLowerCase()) ||
               log.component?.toLowerCase().includes(auditSearchQuery.toLowerCase()) ||
               log.action?.toLowerCase().includes(auditSearchQuery.toLowerCase()))
            : true;
          return matchesAction && matchesStatus && matchesUser && matchesSearch;
        });

        const totalEvts = auditSummary?.total_events ?? "Not available";
        const successEvts = auditSummary?.successful_events ?? "Not available";
        const failedEvts = auditSummary?.failed_actions ?? "Not available";
        const securityEvts = auditSummary?.security_events ?? "Not available";
        const aiEvts = auditSummary?.ai_operations ?? "Not available";
        const ragEvts = auditSummary?.rag_events ?? "Not available";
        const sandboxEvts = auditSummary?.sandbox_events ?? "Not available";

        return (
          <div className="aegis-operational-view aegis-audit-view space-y-8 animate-fadeIn font-sans max-w-[var(--content-width)] mx-auto" style={{ overflowWrap: "anywhere" }}>
            {/* Page Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[var(--card-border)] pb-6 gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-100">Audit Ledger</h1>
                <p className="text-sm text-slate-450 mt-1 leading-relaxed">
                  Recorded security and AI runtime events.
                </p>
              </div>
              <Button
                variant="ghost"
                onClick={() => {
                  loadAuditLogs();
                  loadAuditSummaryAndHealth();
                }}
                disabled={auditLogsLoading}
                icon={<RefreshCw className={`h-3.5 w-3.5 ${auditLogsLoading ? "animate-spin text-blue-400" : ""}`} />}
                className="h-9 px-4 text-xs"
              >
                Refresh
              </Button>
            </div>

            {/* 7 KPI Metrics Row */}
            <div className="space-y-4">
              <h2 className="text-base font-semibold text-slate-200">Audit Ledger Summary</h2>
              {auditSummaryError && (
                <div className="bg-rose-500/5 border border-rose-500/15 p-4 rounded-lg text-xs text-rose-400">
                  Unable to load authoritative audit totals. {auditSummaryError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-4">
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Total Events</span>
                  <span className="text-xl font-bold text-slate-100 font-sans">{auditLogsLoading ? "..." : totalEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">SQLite DB</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Successful</span>
                  <span className="text-xl font-bold text-emerald-400 font-sans">{auditLogsLoading ? "..." : successEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Status: Success</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Failed</span>
                  <span className="text-xl font-bold text-rose-455 font-sans">{auditLogsLoading ? "..." : failedEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Status: Failure</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Security</span>
                  <span className="text-xl font-bold text-blue-400 font-sans">{auditLogsLoading ? "..." : securityEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Auth & Roles</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">AI Runtime</span>
                  <span className="text-xl font-bold text-purple-400 font-sans">{auditLogsLoading ? "..." : aiEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Models & Agent</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">RAG Events</span>
                  <span className="text-xl font-bold text-indigo-400 font-sans">{auditLogsLoading ? "..." : ragEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Search & Ingest</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-4 flex flex-col justify-between min-h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Sandbox</span>
                  <span className="text-xl font-bold text-amber-400 font-sans">{auditLogsLoading ? "..." : sandboxEvts}</span>
                  <span className="text-xs text-slate-400 block font-mono">Code Exec</span>
                </div>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--card-border)] pb-3">
                <h3 className="text-sm font-semibold text-slate-200">Filter Audit Events</h3>
                {(auditActionFilter || auditStatusFilter || auditSearchQuery || auditUserFilter || auditStartDateFilter || auditEndDateFilter) && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setAuditActionFilter("");
                      setAuditStatusFilter("");
                      setAuditSearchQuery("");
                      setAuditUserFilter("");
                      setAuditStartDateFilter("");
                      setAuditEndDateFilter("");
                    }}
                    className="h-7 text-xs text-slate-400 hover:text-slate-200"
                  >
                    Clear Filters
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
                {/* Search */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Search</label>
                  <input
                    type="text"
                    value={auditSearchQuery}
                    onChange={(e) => setAuditSearchQuery(e.target.value)}
                    placeholder="Keyword..."
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 placeholder-slate-600 focus:outline-none focus:border-blue-500/30 transition-all font-sans"
                  />
                </div>

                {/* User */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">User</label>
                  <input
                    type="text"
                    value={auditUserFilter}
                    onChange={(e) => setAuditUserFilter(e.target.value)}
                    placeholder="Username..."
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 placeholder-slate-600 focus:outline-none focus:border-blue-500/30 transition-all font-sans"
                  />
                </div>

                {/* Action */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Action</label>
                  <select
                    value={auditActionFilter}
                    onChange={(e) => setAuditActionFilter(e.target.value)}
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 focus:outline-none focus:border-blue-500/30 cursor-pointer font-sans"
                  >
                    <option value="">All Actions</option>
                    <option value="AUTH_LOGIN">AUTH_LOGIN</option>
                    <option value="LOGIN_SUCCESS">LOGIN_SUCCESS</option>
                    <option value="LOGIN_FAILED">LOGIN_FAILED</option>
                    <option value="AUTH_REGISTER">AUTH_REGISTER</option>
                    <option value="AUTH_LOGOUT">AUTH_LOGOUT</option>
                    <option value="LOGOUT">LOGOUT</option>
                    <option value="AUTH_CHANGE_PASSWORD">AUTH_CHANGE_PASSWORD</option>
                    <option value="PASSWORD_CHANGED">PASSWORD_CHANGED</option>
                    <option value="AUTHORIZATION_DENIED">AUTHORIZATION_DENIED</option>
                    <option value="MODEL_LOAD">MODEL_LOAD</option>
                    <option value="MODEL_UNLOAD">MODEL_UNLOAD</option>
                    <option value="MODEL_SWITCH">MODEL_SWITCH</option>
                    <option value="MODEL_SELECTED">MODEL_SELECTED</option>
                    <option value="MODEL_TESTED">MODEL_TESTED</option>
                    <option value="RAG_SEARCH">RAG_SEARCH</option>
                    <option value="RAG_QUERY">RAG_QUERY</option>
                    <option value="DOCUMENT_INGEST">DOCUMENT_INGEST</option>
                    <option value="DOCUMENT_UPLOADED">DOCUMENT_UPLOADED</option>
                    <option value="DOCUMENT_INDEXED">DOCUMENT_INDEXED</option>
                    <option value="DOCUMENT_DELETED">DOCUMENT_DELETED</option>
                    <option value="CONVERSATION_CREATED">CONVERSATION_CREATED</option>
                    <option value="CONVERSATION_DELETED">CONVERSATION_DELETED</option>
                    <option value="CHAT_REQUEST">CHAT_REQUEST</option>
                    <option value="SANDBOX_EXECUTION">SANDBOX_EXECUTION</option>
                    <option value="USER_PROVISIONED">USER_PROVISIONED</option>
                    <option value="USER_CREATED">USER_CREATED</option>
                    <option value="USER_STATUS_UPDATED">USER_STATUS_UPDATED</option>
                    <option value="USER_ROLE_UPDATED">USER_ROLE_UPDATED</option>
                    <option value="ROLE_CHANGED">ROLE_CHANGED</option>
                    <option value="USER_PASSWORD_RESET">USER_PASSWORD_RESET</option>
                    <option value="APPROVAL_REQUESTED">APPROVAL_REQUESTED</option>
                    <option value="APPROVAL_APPROVED">APPROVAL_APPROVED</option>
                    <option value="APPROVAL_MODIFIED">APPROVAL_MODIFIED</option>
                    <option value="APPROVAL_REJECTED">APPROVAL_REJECTED</option>
                    <option value="APPROVAL_RESUMED">APPROVAL_RESUMED</option>
                    <option value="APPROVAL_DENIED">APPROVAL_DENIED</option>
                  </select>
                </div>

                {/* Status */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Status</label>
                  <select
                    value={auditStatusFilter}
                    onChange={(e) => setAuditStatusFilter(e.target.value)}
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 focus:outline-none focus:border-blue-500/30 cursor-pointer font-sans"
                  >
                    <option value="">All Statuses</option>
                    <option value="success">Success</option>
                    <option value="failure">Failure</option>
                  </select>
                </div>

                {/* Start Date */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Start Date</label>
                  <input
                    type="date"
                    value={auditStartDateFilter}
                    onChange={(e) => setAuditStartDateFilter(e.target.value)}
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 focus:outline-none focus:border-blue-500/30 transition-all font-mono text-xs"
                  />
                </div>

                {/* End Date */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">End Date</label>
                  <input
                    type="date"
                    value={auditEndDateFilter}
                    onChange={(e) => setAuditEndDateFilter(e.target.value)}
                    className="w-full p-2.5 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-slate-200 focus:outline-none focus:border-blue-500/30 transition-all font-mono text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Live Event Table */}
            <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 space-y-5">
              <div className="border-b border-[var(--card-border)] pb-3">
                <h3 className="text-base font-semibold text-slate-200">Append-Only Application Audit Log</h3>
                <p className="text-xs text-slate-450 mt-1">Application event records stored in local SQLite database.</p>
              </div>

              {auditLogsError && (
                <div className="bg-rose-500/5 border border-rose-500/15 p-4 rounded-lg space-y-2 text-xs text-rose-400">
                  <div className="flex items-start space-x-2 font-semibold">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                    <span>AUDIT LEDGER ERROR</span>
                  </div>
                  <p className="text-xs text-slate-400 pl-6 leading-relaxed">
                    Unable to fetch audit events from local SQLite database.
                  </p>
                  <details className="pl-6 text-xs text-slate-500 cursor-pointer pt-1">
                    <summary className="font-mono hover:text-slate-400">View technical details</summary>
                    <pre className="mt-2 p-2 bg-black/40 border border-[var(--card-border)] rounded text-rose-300 font-mono whitespace-pre-wrap overflow-x-auto">
                      {auditLogsError}
                    </pre>
                  </details>
                </div>
              )}

              {healthStatus && healthStatus.services.audit_ledger === "inactive" ? (
                <div className="text-center py-16 border border-dashed border-rose-500/20 rounded-lg text-rose-400 space-y-2 bg-rose-500/5">
                  <AlertCircle className="h-8 w-8 text-rose-400 mx-auto opacity-70" />
                  <p className="text-sm font-bold text-rose-300 uppercase tracking-wider">AUDIT LEDGER UNAVAILABLE</p>
                  <p className="text-xs text-slate-400">The local audit database connection is currently offline or unreachable.</p>
                </div>
              ) : auditLogsLoading && filteredLogs.length === 0 ? (
                <div className="text-center py-16 text-slate-400 space-y-3 animate-pulse bg-black/10 rounded-lg">
                  <RefreshCw className="h-5 w-5 animate-spin mx-auto text-blue-400" />
                  <span className="text-xs font-mono uppercase font-bold tracking-wider">Querying SQLite audit database...</span>
                </div>
              ) : filteredLogs.length === 0 ? (
                <div className="text-center py-16 border border-dashed border-[var(--card-border)] rounded-lg text-slate-500 space-y-2">
                  <History className="h-8 w-8 text-slate-600 mx-auto opacity-40" />
                  <p className="text-sm font-bold text-slate-300 uppercase tracking-wider">NO AUDIT EVENTS RECORDED</p>
                  <p className="text-xs text-slate-500">No recorded activity is currently available.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs leading-normal">
                    <thead>
                      <tr className="border-b border-[var(--card-border)] text-slate-500 uppercase tracking-widest text-xs font-bold">
                        <th className="py-3 px-4">Timestamp</th>
                        <th className="py-3 px-4">Event ID</th>
                        <th className="py-3 px-4">Action</th>
                        <th className="py-3 px-4">User</th>
                        <th className="py-3 px-4">Role</th>
                        <th className="py-3 px-4">Component</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Request ID</th>
                        <th className="py-3 px-4 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 text-slate-300">
                      {filteredLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-white/5 transition-colors">
                          <td className="py-4 px-4 text-xs text-slate-400 font-mono">
                            {new Date(log.timestamp).toLocaleString()}
                          </td>
                          <td className="py-4 px-4 font-mono font-semibold text-slate-200 text-xs">
                            #{log.id}
                          </td>
                          <td className="py-4 px-4 font-semibold text-blue-400 font-mono text-xs">
                            {log.action}
                          </td>
                          <td className="py-4 px-4 font-semibold text-slate-200">
                            {log.username || "System Process"}
                          </td>
                          <td className="py-4 px-4 uppercase text-xs text-slate-400 font-mono">
                            {log.role || "SYSTEM"}
                          </td>
                          <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                            {log.component}
                          </td>
                          <td className="py-4 px-4">
                            <StatusBadge
                              status={log.status === "success" ? "healthy" : "error"}
                              label={log.status.toUpperCase()}
                            />
                          </td>
                          <td className="py-4 px-4 text-slate-500 font-mono text-xs truncate max-w-[100px]">
                            {log.request_id || "N/A"}
                          </td>
                          <td className="py-4 px-4 text-right">
                            <Button
                              variant="secondary"
                              onClick={() => setSelectedAuditLog(log)}
                              className="h-7 px-2.5 text-xs"
                            >
                              View Details
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Event Detail Drawer Panel */}
            <AuditRecordDrawer
              log={selectedAuditLog}
              open={Boolean(selectedAuditLog)}
              onClose={() => setSelectedAuditLog(null)}
            />
          </div>
        );
      }

      case "access": {
        const filteredUsers = usersList.filter((u) => 
          u.username.toLowerCase().includes(usersSearchQuery.toLowerCase())
        );

        const totalUsers = usersList.length;
        const activeUsers = usersList.filter(u => u.is_active !== false).length;
        const inactiveUsers = usersList.filter(u => u.is_active === false).length;
        const adminUsers = usersList.filter(u => u.role === "admin").length;

        return (
          <div className="aegis-operational-view aegis-access-view space-y-8 animate-fadeIn font-sans max-w-[var(--content-width)] mx-auto" style={{ overflowWrap: "anywhere" }}>
            {/* Page Header & Administrator Domain Scope Banner */}
            <div className="border-b border-[var(--card-border)] pb-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold tracking-tight text-slate-100">User Management</h1>
                  <p className="text-sm text-slate-450 mt-1 leading-relaxed">
                    Manage authorized accounts and their assigned roles.
                  </p>
                </div>
                {user && (
                  <div className="bg-[var(--panel-bg)] border border-blue-500/20 rounded-lg px-4 py-2.5 flex items-center space-x-3 text-xs font-mono shadow-sm">
                    <Shield className="h-4 w-4 text-blue-400 shrink-0" />
                    <div>
                      <div className="text-slate-200">
                        Administrator: <span className="font-bold text-blue-400">{user.username}</span>
                      </div>
                      <div className="text-xs text-slate-400">
                        Domain: <span className="text-emerald-400 font-bold uppercase">{user.department_name || "Administration"}</span> | Scope: <span className="text-slate-300">{user.department_name ? `${user.department_name} users only` : "System scope"}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* User Management KPI Row */}
            <div className="space-y-4">
              <h2 className="text-base font-bold text-slate-200">Account overview</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 flex flex-col justify-between h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Total Users</span>
                  <span className="text-2xl font-bold text-slate-100 mt-2 block font-sans">
                    {usersLoading ? "..." : usersError ? "Unavailable" : totalUsers}
                  </span>
                  <span className="text-xs text-slate-400 block font-mono">Registered Node Accounts</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 flex flex-col justify-between h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Active</span>
                  <span className="text-2xl font-bold text-emerald-400 mt-2 block font-sans">
                    {usersLoading ? "..." : usersError ? "Unavailable" : activeUsers}
                  </span>
                  <span className="text-xs text-slate-400 block font-mono">Operational Access Granted</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 flex flex-col justify-between h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Inactive</span>
                  <span className="text-2xl font-bold text-rose-455 mt-2 block font-sans">
                    {usersLoading ? "..." : usersError ? "Unavailable" : inactiveUsers}
                  </span>
                  <span className="text-xs text-slate-400 block font-mono">Disabled Credentials</span>
                </div>
                <div className="bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 flex flex-col justify-between h-28 hover:border-slate-800 transition-colors">
                  <span className="text-xs font-medium text-slate-400">Administrators</span>
                  <span className="text-2xl font-bold text-blue-400 mt-2 block font-sans">
                    {usersLoading ? "..." : usersError ? "Unavailable" : adminUsers}
                  </span>
                  <span className="text-xs text-slate-400 block font-mono">Full Control Scope</span>
                </div>
              </div>
            </div>

            {/* Provision Form & User Table Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
              {/* Provision Form */}
              <div className="lg:col-span-1 bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 space-y-5">
                <div className="border-b border-[var(--card-border)] pb-3">
                  <h3 className="text-base font-semibold text-slate-200">Provision Operator</h3>
                  <p className="text-xs text-slate-450 mt-1">
                    New operators receive local credentials mapped to authorized node role scopes.
                  </p>
                </div>

                {/* Administrator Department Context / Security Gate */}
                {!user?.department_id && !user?.department_name ? (
                  <div className="bg-amber-500/10 border border-amber-500/20 p-4 rounded-lg space-y-2 text-amber-400 text-xs">
                    <div className="flex items-start space-x-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                      <span>Department Assignment Required</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Administrator department is not configured. User provisioning is unavailable until a department is assigned.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Admin Domain</span>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded bg-blue-500/10 text-blue-400 border border-blue-500/20 font-mono">
                          [ {user.department_name || `Dept #${user.department_id}`} ] (READ ONLY)
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-tight">
                        New users provisioned by this administrator will belong to <strong className="text-slate-200">{user.department_name || `Dept #${user.department_id}`}</strong>.
                      </p>
                    </div>

                    <form onSubmit={handleProvisionUser} className="space-y-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-300 block">Username ID</label>
                        <input
                          type="text"
                          value={provisionForm.username}
                          onChange={(e) => setProvisionForm({ ...provisionForm, username: e.target.value })}
                          placeholder="e.g. op_john_doe"
                          className="w-full p-3 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-blue-500/30 transition-all font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-300 block">Temporary Password</label>
                        <input
                          type="password"
                          value={provisionForm.password}
                          onChange={(e) => setProvisionForm({ ...provisionForm, password: e.target.value })}
                          placeholder="Minimum 8 characters"
                          className="w-full p-3 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-blue-500/30 transition-all font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-300 block">Operator Role</label>
                        <select
                          value={provisionForm.role}
                          onChange={(e) => setProvisionForm({ ...provisionForm, role: e.target.value })}
                          className="w-full p-3 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-blue-500/30 cursor-pointer font-sans"
                        >
                          <option value="user">User (Standard Operator)</option>
                          <option value="admin">Admin (System Controller)</option>
                        </select>
                      </div>

                      <Button
                        type="submit"
                        variant="primary"
                        disabled={!provisionForm.username || !provisionForm.password}
                        className="w-full h-10 mt-2"
                      >
                        Provision User
                      </Button>
                    </form>
                  </>
                )}

                {provisionSuccess && (
                  <div className="bg-emerald-500/5 border border-emerald-500/15 p-4 rounded-lg flex items-start space-x-3 text-emerald-400 text-xs">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{provisionSuccess}</span>
                  </div>
                )}

                {provisionError && (
                  <div className="bg-rose-500/5 border border-rose-500/15 p-4 rounded-lg space-y-2 text-xs text-rose-400">
                    <div className="flex items-start space-x-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                      <span>User provisioning failed</span>
                    </div>
                    <p className="text-xs text-slate-400 pl-6 leading-relaxed">
                      Please check the input parameters and confirm user uniqueness.
                    </p>
                    <details className="pl-6 text-xs text-slate-500 cursor-pointer pt-1">
                      <summary className="font-mono hover:text-slate-400">View technical details</summary>
                      <pre className="mt-2 p-2 bg-black/40 border border-[var(--card-border)] rounded text-rose-300 font-mono whitespace-pre-wrap overflow-x-auto">
                        {provisionError}
                      </pre>
                    </details>
                  </div>
                )}
              </div>

              {/* User List Table */}
              <div className="lg:col-span-2 bg-[var(--panel-bg)] border border-[var(--card-border)] rounded-lg p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[var(--card-border)] pb-4 gap-4">
                  <div>
                    <h3 className="text-base font-semibold text-slate-200">Registered Node Users</h3>
                    <p className="text-xs text-slate-450 mt-1">Authorized operator identities logged into local authentication stores.</p>
                  </div>
                  <Button
                    variant="ghost"
                    onClick={loadUsersList}
                    disabled={usersLoading}
                    icon={<RefreshCw className={`h-3.5 w-3.5 ${usersLoading ? "animate-spin text-blue-400" : ""}`} />}
                    className="h-8 text-xs px-3"
                  >
                    Refresh List
                  </Button>
                </div>

                {/* Filter Search Input */}
                <div className="relative w-full">
                  <Search className="h-4 w-4 absolute left-3 top-3 text-slate-500" />
                  <input
                    type="text"
                    value={usersSearchQuery}
                    onChange={(e) => setUsersSearchQuery(e.target.value)}
                    placeholder="Search users by username..."
                    className="w-full pl-9 pr-4 py-2 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500/30 transition-all font-sans"
                  />
                </div>

                {usersError && (
                  <div className="bg-rose-500/5 border border-rose-500/15 p-4 rounded-lg space-y-2 text-xs text-rose-400">
                    <div className="flex items-start space-x-2 font-semibold">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                      <span>User registry query failed</span>
                    </div>
                    <p className="text-xs text-slate-400 pl-6 leading-relaxed">
                      Unable to fetch registered operator list from local database.
                    </p>
                    <details className="pl-6 text-xs text-slate-500 cursor-pointer pt-1">
                      <summary className="font-mono hover:text-slate-400">View technical details</summary>
                      <pre className="mt-2 p-2 bg-black/40 border border-[var(--card-border)] rounded text-rose-300 font-mono whitespace-pre-wrap overflow-x-auto">
                        {usersError}
                      </pre>
                    </details>
                  </div>
                )}

                {usersError ? null : filteredUsers.length === 0 && !usersLoading ? (
                  <div className="text-center py-16 border border-dashed border-[var(--card-border)] rounded-lg text-slate-500 space-y-2">
                    <User className="h-8 w-8 text-slate-600 mx-auto opacity-40" />
                    <p className="text-sm font-bold text-slate-300 uppercase tracking-wider">No operator records found</p>
                    <p className="text-xs text-slate-500">No users match your active search filter query.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs leading-normal">
                      <thead>
                        <tr className="border-b border-[var(--card-border)] text-slate-500 uppercase tracking-widest text-xs font-bold">
                          <th className="py-3 px-4">Username</th>
                          <th className="py-3 px-4">Role</th>
                          <th className="py-3 px-4">Department</th>
                          <th className="py-3 px-4">Status</th>
                          <th className="py-3 px-4">Password Policy</th>
                          <th className="py-3 px-4">Created</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-slate-300">
                        {filteredUsers.map((u) => (
                          <tr key={u.id} className="hover:bg-white/5 transition-colors">
                            <td className="py-4 px-4 font-semibold text-slate-200 font-mono">{u.username}</td>
                            <td className="py-4 px-4">
                              <select
                                value={u.role}
                                onChange={(e) => handleUpdateUserRole(u.username, e.target.value)}
                                className="bg-[var(--element-bg)] border border-[var(--card-border)] rounded px-2 py-1 text-xs text-slate-200 cursor-pointer focus:outline-none focus:border-blue-500/30 font-sans"
                              >
                                <option value="user">User</option>
                                <option value="admin">Admin</option>
                              </select>
                            </td>
                            <td className="py-4 px-4 font-mono text-xs">
                              <span className="px-2 py-0.5 rounded bg-blue-500/5 border border-blue-500/15 text-blue-300">
                                {u.department_name || (u.department_id ? `Dept #${u.department_id}` : "Unassigned")}
                              </span>
                            </td>
                            <td className="py-4 px-4">
                              <button
                                onClick={() => handleUpdateUserStatus(u.username, !u.is_active)}
                                className="cursor-pointer"
                              >
                                <StatusBadge 
                                  status={u.is_active ? "healthy" : "offline"} 
                                  label={u.is_active ? "ACTIVE" : "DISABLED"} 
                                />
                              </button>
                            </td>
                            <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                              {u.must_change_password ? "MUST CHANGE" : "NORMAL"}
                            </td>
                            <td className="py-4 px-4 text-slate-400 font-mono text-xs">
                              {u.created_at ? new Date(u.created_at).toLocaleDateString() : "N/A"}
                            </td>
                            <td className="py-4 px-4 text-right">
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setPasswordResetTarget(u);
                                  setResetSuccess(null);
                                  setResetError(null);
                                  setNewPasswordResetValue("");
                                }}
                                className="h-7 px-2.5 text-xs"
                              >
                                Reset Password
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            {/* Password Reset Confirmation Modal */}
            <Modal
              open={Boolean(passwordResetTarget)}
              title="Reset Operator Password"
              onCancel={closePasswordReset}
              footer={null}
              keyboard={!resetPending}
              mask={{ closable: !resetPending }}
              closable={!resetPending}
            >
                <div className="space-y-5">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Setting a reset password for user <strong className="text-slate-200 font-mono">{passwordResetTarget?.username}</strong> will update credentials and set the password change flag.
                  </p>

                  <form onSubmit={handleResetUserPassword} className="space-y-4">
                    <div className="space-y-1.5">
                      <label htmlFor="admin-reset-password" className="text-xs font-semibold text-slate-300 block">New Password</label>
                      <input
                        type="password"
                        id="admin-reset-password"
                        autoComplete="new-password"
                        disabled={resetPending || Boolean(resetSuccess)}
                        aria-invalid={resetInvalid}
                        aria-describedby={resetError ? "admin-reset-error" : undefined}
                        value={newPasswordResetValue}
                        onChange={(e) => setNewPasswordResetValue(e.target.value)}
                        placeholder="Minimum 8 characters"
                        className="w-full p-3 bg-[var(--element-bg)] border border-[var(--card-border)] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-blue-500/30 transition-all font-mono"
                      />
                    </div>
                    <div className="flex flex-wrap justify-end gap-3 pt-2">
                      <Button 
                        type="button" 
                        variant="ghost" 
                        onClick={closePasswordReset}
                        disabled={resetPending}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        variant="primary"
                        loading={resetPending}
                        disabled={resetPending || Boolean(resetSuccess) || !newPasswordResetValue}
                      >
                        {resetPending ? "Resetting password…" : "Apply Password Reset"}
                      </Button>
                    </div>
                  </form>

                  {resetPending && <p role="status" aria-live="polite">Resetting password…</p>}
                  {resetSuccess && (
                    <div role="status" aria-live="polite" className="bg-emerald-500/5 border border-emerald-500/15 p-4 rounded-lg flex items-start space-x-3 text-emerald-400 text-xs">
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{resetSuccess}</span>
                    </div>
                  )}

                  {resetError && (
                    <div id="admin-reset-error" role="alert" className="bg-rose-500/5 border border-rose-500/15 p-4 rounded-lg space-y-2 text-xs text-rose-400">
                      <div className="flex items-start space-x-2 font-semibold">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                        <span>Password reset failed</span>
                      </div>
                      <p className="text-xs text-slate-400 pl-6 leading-relaxed">
                        {resetError}
                      </p>
                    </div>
                  )}
                </div>
            </Modal>
          </div>
        );
      }

      case "approvals": {
        return (
          <ApprovalsView
            initialApprovalId={targetApprovalId}
            onClearInitialId={() => setTargetApprovalId(null)}
            onNavigateToTab={(tab) => setActiveTab(tab as TabId)}
            onApprovalResolved={async (apprId, res) => {
              if (apprId) {
                setApprovalStatusCache((prev) => ({ ...prev, [apprId]: res.status }));
              }
              await loadConversations();
              if (activeSessionId) {
                await handleSelectConversation(activeSessionId);
              }
            }}
          />
        );
      }

      case "about": {
        return <AboutView />;
      }

      case "settings": {
        return (
          <SettingsView
            passwordForm={passwordForm}
            setPasswordForm={setPasswordForm}
            onSubmit={handleUserChangePassword}
            loading={passwordChanging}
            success={passwordChangeSuccess}
            error={passwordChangeError}
          />
        );
      }

      default:
        return null;
    }
  };

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="aegis-auth-state h-screen w-screen bg-[#070c14] flex flex-col items-center justify-center space-y-4 font-mono select-none">
        <div className="relative flex items-center justify-center">
          <div className="absolute h-12 w-12 rounded-full border border-blue-500/20 animate-ping opacity-60" />
          <div className="h-10 w-10 rounded bg-blue-500/5 border border-blue-500/20 flex items-center justify-center text-blue-400">
            <ShieldCheck className="h-5 w-5 animate-pulse" />
          </div>
        </div>
        <span>Restoring your session…</span>
      </div>
    );
  }

  // Gated public view when credentials not present
  if (!user) {
    return <LandingPage />;
  }

  // Gated forced password change panel
  if (user.must_change_password) {
    return (
      <div className="aegis-auth-state h-screen w-screen bg-[#070c14] flex items-center justify-center p-4 font-mono">
        <div className="w-full max-w-[420px] bg-[#090e1a] border border-white/5 rounded p-8 space-y-6">
          <div className="flex flex-col items-center text-center">
            <div className="h-10 w-10 rounded bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-500 mb-3 animate-bounce">
              <Key className="h-5 w-5" />
            </div>
            <h2 className="text-sm font-bold tracking-widest text-slate-100 uppercase">FORCE PASSWORD CHANGE</h2>
            <p className="text-[10px] text-slate-500 mt-1 uppercase tracking-wider leading-relaxed">
              Your security credentials were provisioned by an administrator. You must set a personal security key before accessing the workbench.
            </p>
          </div>

          <form onSubmit={handleUserChangePassword} className="space-y-4">
            <div className="space-y-1">
              <label className="text-[9px] font-bold text-slate-550 block uppercase tracking-wider">Current Password</label>
              <input
                type="password"
                value={passwordForm.old_password}
                onChange={(e) => setPasswordForm({ ...passwordForm, old_password: e.target.value })}
                placeholder="Enter current credentials key"
                className="w-full px-3 py-2 bg-[#080c14] border border-white/5 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500/35"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-bold text-slate-550 block uppercase tracking-wider">New Personal Password</label>
              <input
                type="password"
                value={passwordForm.new_password}
                onChange={(e) => setPasswordForm({ ...passwordForm, new_password: e.target.value })}
                placeholder="Min 8 characters key"
                className="w-full px-3 py-2 bg-[#080c14] border border-white/5 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500/35"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-bold text-slate-550 block uppercase tracking-wider">Verify New Password</label>
              <input
                type="password"
                value={passwordForm.confirm_password}
                onChange={(e) => setPasswordForm({ ...passwordForm, confirm_password: e.target.value })}
                placeholder="Re-enter new credentials key"
                className="w-full px-3 py-2 bg-[#080c14] border border-white/5 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500/35"
              />
            </div>

            <button
              type="submit"
              disabled={passwordChanging}
              className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white rounded text-xs font-bold transition-all flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              {passwordChanging ? "Saving..." : "UPDATE SECURITY KEY & CONTINUE"}
            </button>
          </form>

          {passwordChangeSuccess && (
            <div className="bg-emerald-500/5 border border-emerald-500/15 p-3 rounded text-emerald-450 text-[10px] text-center">
              {passwordChangeSuccess}
            </div>
          )}

          {passwordChangeError && (
            <div className="bg-rose-500/5 border border-rose-500/15 p-3 rounded text-rose-455 text-[10px] text-center">
              Error: {passwordChangeError}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Active Application Shell
  return (
    <AuthGuard>
      <AppShell
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        currentModelName={currentModel?.display_name}
        documentCount={documents.length}
      >
        {renderTabContent()}
      </AppShell>
    </AuthGuard>
  );
}
