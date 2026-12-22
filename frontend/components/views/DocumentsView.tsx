"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Select,
  Space,
  Steps,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload
} from "antd";
import {
  BranchesOutlined,
  CheckCircleOutlined,
  CodeOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileAddOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileWordOutlined,
  GlobalOutlined,
  HistoryOutlined,
  KeyOutlined,
  LockOutlined,
  PictureOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ShareAltOutlined,
  TableOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  UserOutlined,
  WarningOutlined
} from "@ant-design/icons";
import { ragApi, DocumentInfo, GeneratedDocument, DocumentPermission, AccessRequestResponse } from "../../lib/api/rag";
import { authApi, Department, User } from "../../lib/api/auth";
import { env } from "../../lib/config/env";
import { getToken } from "../../lib/security/token";
import DocumentVersionDrawer from "../ui/DocumentVersionDrawer";
import AccessRequestModal from "../ui/AccessRequestModal";

const { Dragger } = Upload;

interface Props {
  documents: DocumentInfo[];
  loading: boolean;
  error: string | null;
  file: File | null;
  uploading: boolean;
  uploadProgressStage?: string | null;
  uploadSuccess: string | null;
  uploadError: string | null;
  uploadResult?: DocumentInfo | null;
  search: string;
  setSearch: (v: string) => void;
  status: string;
  setStatus: (v: string) => void;
  type: string;
  setType: (v: string) => void;
  onFile: (f: File) => void;
  onUpload: (visibility?: string) => void;
  onAnalyze?: (document: DocumentInfo) => void;
  currentUser?: User | null;
  onRefresh: () => void;
  onReindex: (id: string) => void;
  onDelete: (id: string, name: string) => void;
  reindexing: string | null;
  deleting: string | null;
}

export default function DocumentsView(p: Props) {
  const { message } = App.useApp();
  const [activeTab, setActiveTab] = useState<string>("source");
  const [generatedDocs, setGeneratedDocs] = useState<GeneratedDocument[]>([]);
  const [genLoading, setGenLoading] = useState<boolean>(false);
  const [genError, setGenError] = useState<string | null>(null);

  // Ingestion Visibility State
  const [uploadVisibility, setUploadVisibility] = useState<string>("PRIVATE");

  // Version History Drawer State
  const [isVersionDrawerOpen, setIsVersionDrawerOpen] = useState(false);
  const [selectedVersionDoc, setSelectedVersionDoc] = useState<DocumentInfo | null>(null);

  // Access Request Modal State
  const [isAccessModalOpen, setIsAccessModalOpen] = useState(false);
  const [accessResourceId, setAccessResourceId] = useState<string | null>(null);
  const [accessResourceType, setAccessResourceType] = useState<string>("SOURCE_DOCUMENT");

  // Generate Report Modal States
  const [isGenerateModalOpen, setIsGenerateModalOpen] = useState(false);
  const [reportTitle, setReportTitle] = useState("");
  const [reportTopic, setReportTopic] = useState("");
  const [reportFormat, setReportFormat] = useState<string>("pdf");
  const [selectedDocForReport, setSelectedDocForReport] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // Share & Access Control Modal States
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [selectedShareDoc, setSelectedShareDoc] = useState<DocumentInfo | null>(null);
  const [permissionsList, setPermissionsList] = useState<DocumentPermission[]>([]);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [departmentsList, setDepartmentsList] = useState<Department[]>([]);
  const [shareTargetType, setShareTargetType] = useState<"department" | "user">("department");
  const [shareTargetUserId, setShareTargetUserId] = useState<number | undefined>(undefined);
  const [shareTargetDeptId, setShareTargetDeptId] = useState<number | undefined>(undefined);
  const [sharePermissionLevel, setSharePermissionLevel] = useState<string>("READ");
  const [grantingShare, setGrantingShare] = useState(false);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);
  const [dismissUploadState, setDismissUploadState] = useState(false);

  const generatedRequest = useRef(0);
  const loadGeneratedDocuments = useCallback(async () => {
    const request = ++generatedRequest.current;
    setGenLoading(true);
    setGenError(null);
    try {
      const data = await ragApi.listGeneratedDocuments();
      if (request === generatedRequest.current) setGeneratedDocs(data);
    } catch (err: any) {
      if (request === generatedRequest.current) setGenError(err.message || "Failed loading generated reports.");
    } finally {
      if (request === generatedRequest.current) setGenLoading(false);
    }
  }, []);

  const loadDepartments = async () => {
    try {
      const depts = await authApi.listDepartments();
      setDepartmentsList(depts);
    } catch {
      // Non-critical fallback
    }
  };

  const invalidateGenerated = useCallback(() => { generatedRequest.current++; }, []);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => { if (!cancelled) loadGeneratedDocuments(); });
    loadDepartments();
    return () => { cancelled = true; invalidateGenerated(); };
  }, [loadGeneratedDocuments, invalidateGenerated]);

  useEffect(() => {
    if (p.uploadSuccess || p.uploadError || p.uploadResult) {
      setDismissUploadState(false);
    }
  }, [p.uploadSuccess, p.uploadError, p.uploadResult]);

  const actionPending = useRef(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const beginAction = (id: string) => {
    if (actionPending.current) return false;
    actionPending.current = true;
    setActionBusy(id);
    setActionError(null);
    return true;
  };
  const endAction = () => { actionPending.current = false; setActionBusy(null); };

  const handleDownloadGenerated = async (doc: GeneratedDocument) => {
    if (!beginAction(doc.id)) return;
    try {
      await ragApi.downloadGeneratedDocument(doc.id, doc.filename);
      message.success(`Download started for '${doc.filename}'`);
    } catch (e: any) {
      if (e.message?.toLowerCase().includes("denied") || e.message?.toLowerCase().includes("permission")) {
        setAccessResourceId(doc.id);
        setAccessResourceType("GENERATED_DOCUMENT");
        setIsAccessModalOpen(true);
      } else {
        setActionError(e.message || "Document action failed.");
        message.error(e.message || "Failed to download document.");
      }
    } finally { endAction(); }
  };

  const handleDownloadSource = async (doc: DocumentInfo) => {
    if (!beginAction(doc.id)) return;
    try {
      await ragApi.downloadUploadedDocument(doc.id, doc.filename);
      message.success(`Download started for '${doc.filename}'`);
    } catch (e: any) {
      if (e.message?.toLowerCase().includes("denied") || e.message?.toLowerCase().includes("permission")) {
        setAccessResourceId(doc.id);
        setAccessResourceType("SOURCE_DOCUMENT");
        setIsAccessModalOpen(true);
      } else {
        setActionError(e.message || "Document action failed.");
        message.error(e.message || "Failed to download document.");
      }
    } finally { endAction(); }
  };

  const handleOpenSource = async (doc: DocumentInfo) => {
    if (!beginAction(doc.id)) return;
    try {
      const token = getToken();
      const res = await fetch(`${env.apiUrl}/documents/${doc.id}/preview`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        if (res.status === 403) {
          setAccessResourceId(doc.id);
          setAccessResourceType("SOURCE_DOCUMENT");
          setIsAccessModalOpen(true);
          return;
        }
        throw new Error(errJson?.detail || "Preview request failed.");
      }
      const url = window.URL.createObjectURL(await res.blob());
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e: any) {
      setActionError(e.message || "Document action failed.");
        message.error(e.message || "Failed to open document.");
    } finally { endAction(); }
  };

  const handleDeleteGenerated = async (id: string) => {
    try {
      await ragApi.deleteGeneratedDocument(id);
      message.success("Report deleted.");
      loadGeneratedDocuments();
    } catch (e: any) {
      message.error(e.message || "Failed to delete report.");
    }
  };

  const generationPending = useRef(false);
  const handleGenerateSubmit = async () => {
    if (generationPending.current) return;
    if (!reportTitle.trim()) {
      message.warning("Please enter a report title.");
      return;
    }
    generationPending.current = true;
    setGenerating(true);
    try {
      const res = await ragApi.generateReport({
        title: reportTitle.trim(),
        topic: reportTopic.trim() || reportTitle.trim(),
        format: reportFormat,
        document_id: selectedDocForReport || undefined
      });
      if (res.reused) {
        message.info(`Existing report reused for '${reportTitle}' (skipped LLM generation).`);
      } else {
        message.success(`Report '${reportTitle}' generated successfully!`);
      }
      setIsGenerateModalOpen(false);
      setReportTitle("");
      setReportTopic("");
      loadGeneratedDocuments();
      setActiveTab("generated");
    } catch (err: any) {
      message.error(err.message || "Failed generating report.");
    } finally {
      generationPending.current = false;
      setGenerating(false);
    }
  };

  const permissionRequest = useRef(0);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);
  const closeShareModal = () => { permissionRequest.current++; setIsShareModalOpen(false); };
  // Open Share & Permissions Modal
  const openShareModal = async (doc: DocumentInfo) => {
    const request = ++permissionRequest.current;
    setPermissionsList([]);
    setPermissionsError(null);
    setSelectedShareDoc(doc);
    setIsShareModalOpen(true);
    setPermissionsLoading(true);
    try {
      const perms = await ragApi.listPermissions(doc.id);
      if (request === permissionRequest.current) setPermissionsList(perms);
    } catch (err: any) {
      if (request !== permissionRequest.current) return;
      setPermissionsError(err.message || "Failed loading document permissions.");
      message.error(err.message || "Failed loading document permissions.");
      setPermissionsList([]);
    } finally {
      if (request === permissionRequest.current) setPermissionsLoading(false);
    }
  };

  const handleGrantShare = async () => {
    if (!selectedShareDoc) return;
    if (shareTargetType === "department" && !shareTargetDeptId) {
      message.warning("Please select a target department.");
      return;
    }
    if (shareTargetType === "user" && !shareTargetUserId) {
      message.warning("Please enter a target user ID.");
      return;
    }

    const request = permissionRequest.current;
    setGrantingShare(true);
    try {
      await ragApi.shareDocument(selectedShareDoc.id, {
        department_id: shareTargetType === "department" ? shareTargetDeptId : undefined,
        user_id: shareTargetType === "user" ? shareTargetUserId : undefined,
        permission: sharePermissionLevel
      });
      message.success("Access permission granted successfully.");
      const updatedPerms = await ragApi.listPermissions(selectedShareDoc.id);
      if (request === permissionRequest.current) setPermissionsList(updatedPerms);
      setShareTargetUserId(undefined);
    } catch (err: any) {
      message.error(err.message || "Failed to grant access permission.");
    } finally {
      setGrantingShare(false);
    }
  };

  const handleRevokeShare = async (permId: number) => {
    if (!selectedShareDoc) return;
    const request = permissionRequest.current;
    try {
      await ragApi.revokePermission(selectedShareDoc.id, permId);
      message.success("Permission revoked.");
      const updatedPerms = await ragApi.listPermissions(selectedShareDoc.id);
      if (request === permissionRequest.current) setPermissionsList(updatedPerms);
    } catch (err: any) {
      message.error(err.message || "Failed to revoke permission.");
    }
  };

  const handleUpdateVisibility = async (newVisibility: string) => {
    if (!selectedShareDoc) return;
    const request = permissionRequest.current;
    setUpdatingVisibility(true);
    try {
      await ragApi.updateVisibility(selectedShareDoc.id, newVisibility);
      message.success(`Document visibility updated to ${newVisibility}.`);
      if (request === permissionRequest.current) setSelectedShareDoc({ ...selectedShareDoc, visibility: newVisibility });
      p.onRefresh();
    } catch (err: any) {
      message.error(err.message || "Failed to update visibility policy.");
    } finally {
      setUpdatingVisibility(false);
    }
  };

  const types = [
    ...new Set(
      p.documents
        .map((d) => (d.filename.split(".").pop() || "").toUpperCase())
        .filter(Boolean)
    )
  ];

  const sourceRows = p.documents.filter(
    (d) =>
      d.filename.toLowerCase().includes(p.search.toLowerCase()) &&
      (!p.type || (d.filename.split(".").pop() || "").toUpperCase() === p.type) &&
      (!p.status || d.status?.toLowerCase() === p.status.toLowerCase())
  );

  const getFormatIcon = (filename: string, category?: string) => {
    const ext = (filename.split(".").pop() || "").toLowerCase();
    if (ext === "pdf") return <FilePdfOutlined className="text-red-400 text-base" />;
    if (["docx", "doc", "odt", "rtf"].includes(ext)) return <FileWordOutlined className="text-blue-400 text-base" />;
    if (["xlsx", "xls", "csv", "tsv"].includes(ext) || category === "spreadsheet") return <TableOutlined className="text-emerald-400 text-base" />;
    if (["pptx", "ppt", "odp"].includes(ext) || category === "presentation") return <FilePptOutlined className="text-amber-400 text-base" />;
    if (["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif"].includes(ext) || category === "image") return <PictureOutlined className="text-purple-400 text-base" />;
    if (["py", "js", "ts", "java", "c", "cpp", "sql", "sh", "json", "yaml", "xml"].includes(ext) || category === "code") return <CodeOutlined className="text-cyan-400 text-base" />;
    return <FileTextOutlined className="text-slate-400 text-base" />;
  };

  const getVisibilityTag = (visibility?: string) => {
    const vis = visibility?.toUpperCase();
    if (vis === "ORGANIZATION") {
      return (
        <Tag color="green" className="font-mono text-xs font-bold uppercase flex items-center gap-1 w-fit">
          <GlobalOutlined /> Org-Wide
        </Tag>
      );
    }
    if (vis === "DEPARTMENT") {
      return (
        <Tag color="blue" className="font-mono text-xs font-bold uppercase flex items-center gap-1 w-fit">
          <TeamOutlined /> Dept
        </Tag>
      );
    }
    if (vis === "SHARED") {
      return <Tag color="orange" className="font-mono text-xs font-bold uppercase flex items-center gap-1 w-fit"><ShareAltOutlined /> Shared</Tag>;
    }
    if (vis === "PRIVATE") {
      return <Tag color="purple" className="font-mono text-xs font-bold uppercase flex items-center gap-1 w-fit"><LockOutlined /> Private</Tag>;
    }
    return (
      <Tag color="default" className="font-mono text-xs font-bold uppercase flex items-center gap-1 w-fit">
        Access not reported
      </Tag>
    );
  };

  const sourceColumns = [
    {
      title: "Document & Version",
      dataIndex: "filename",
      render: (v: string, d: DocumentInfo) => (
        <div className="flex items-center space-x-2.5">
          {getFormatIcon(v, d.category)}
          <div>
            <div className="flex items-center gap-2">
              <Typography.Text strong className="text-slate-100 block">
                {v}
              </Typography.Text>
              <Tag color={d.is_latest ? "blue" : "default"} className="font-mono text-xs font-bold px-1.5 py-0">
                {d.version != null ? `v${d.version}` : "Version not reported"}{d.is_latest === true ? " (Latest)" : ""}
              </Tag>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-500 font-mono mt-0.5">
              <span>ID: {d.id ? d.id.slice(0, 14) + "..." : "—"}</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedVersionDoc(d);
                  setIsVersionDrawerOpen(true);
                }}
                className="text-cyan-400 hover:text-cyan-300 underline inline-flex items-center gap-1 cursor-pointer bg-transparent border-0 p-0 text-xs"
              >
                <HistoryOutlined /> Lineage
              </button>
            </div>
          </div>
        </div>
      )
    },
    {
      title: "Owner",
      key: "owner_department",
      render: (_: any, d: DocumentInfo) => (
        <div>
          <div className="flex items-center space-x-1.5">
            <TeamOutlined className="text-blue-400 text-xs" />
            <span className="text-xs font-semibold text-slate-200">{d.owner_username || "Not reported"}</span>
          </div>
          <div className="flex items-center space-x-1 text-xs text-slate-400 font-mono mt-0.5">
            <UserOutlined className="text-xs" />
            <span>Authenticated owner</span>
          </div>
        </div>
      )
    },
    {
      title: "Department",
      key: "department",
      render: (_: string, d: DocumentInfo) => <span className="text-xs text-slate-300">{d.owner_department_name || "Not reported"}</span>
    },
    {
      title: "Access",
      dataIndex: "visibility",
      render: (v: string) => getVisibilityTag(v)
    },
    {
      title: "Status",
      dataIndex: "status",
      render: (v: string) => {
        const isError = (v || "").match(/fail|error/i);
        const isProcessing = (v || "").match(/process|ingest/i);
        const color = isError ? "error" : isProcessing ? "processing" : v?.toLowerCase() === "indexed" ? "success" : "default";
        return (
          <Tag color={color} className="font-bold text-xs uppercase font-mono">
            {v ? v.toUpperCase() : "NOT REPORTED"}
          </Tag>
        );
      }
    },
    {
      title: "Updated",
      dataIndex: "uploaded_at",
      render: (v: number | string) => <span className="font-mono text-xs text-slate-400">{v ? new Date(typeof v === "number" ? v * 1000 : v).toLocaleString() : "Not reported"}</span>
    },
    {
      title: "Actions",
      key: "actions",
      render: (_: any, d: DocumentInfo) => (
        <Space size="small">
          <Tooltip title="View version history">
            <Button
              size="small"
              type="text"
              icon={<HistoryOutlined />}
              onClick={() => {
                setSelectedVersionDoc(d);
                setIsVersionDrawerOpen(true);
              }}
              className="text-cyan-400 hover:text-cyan-300"
            >
              Versions
            </Button>
          </Tooltip>
          <Tooltip title="Open document preview">
            <Button size="small" type="text" disabled={actionBusy !== null} onClick={() => handleOpenSource(d)} className="text-slate-300 hover:text-blue-400">Open</Button>
          </Tooltip>
          <Tooltip title="Analyze document">
            <Button size="small" type="text" onClick={() => p.onAnalyze?.(d)} className="text-slate-300 hover:text-blue-400">Analyze</Button>
          </Tooltip>
          {d.can_download ? (
            <Tooltip title="Download Source File">
              <Button
                size="small"
                type="text"
                icon={<DownloadOutlined />}
                aria-label={`Download ${d.filename}`}
              loading={actionBusy === d.id}
                disabled={actionBusy !== null}
                onClick={() => handleDownloadSource(d)}
                className="text-slate-300 hover:text-emerald-400"
              />
            </Tooltip>
          ) : (
            <Tooltip title="Request Access">
              <Button
                size="small"
                type="text"
                icon={<KeyOutlined />}
                onClick={() => {
                  setAccessResourceId(d.id);
                  setAccessResourceType("SOURCE_DOCUMENT");
                  setIsAccessModalOpen(true);
                }}
                className="text-amber-400 hover:text-amber-300"
              >
                Access
              </Button>
            </Tooltip>
          )}
          {d.can_share && <Tooltip title="Manage Access & Permissions">
            <Button
              size="small"
              type="text"
              icon={<ShareAltOutlined />}
              aria-label={`Manage access for ${d.filename}`}
              onClick={() => openShareModal(d)}
              className="text-slate-300 hover:text-indigo-400"
            />
          </Tooltip>}
          {d.can_delete && <Tooltip title="Delete Document">
            <Button
              size="small"
              type="text"
              danger
              icon={<DeleteOutlined />}
              loading={p.deleting === d.id}
              aria-label={`Delete ${d.filename}`}
              onClick={() => p.onDelete(d.id, d.filename)}
            />
          </Tooltip>}
        </Space>
      )
    }
  ];

  const generatedColumns = [
    {
      title: "Generated Report",
      dataIndex: "title",
      render: (v: string, d: GeneratedDocument) => (
        <div className="flex items-start space-x-2.5">
          {d.format === "docx" ? (
            <FileWordOutlined className="text-blue-500 text-lg mt-0.5" />
          ) : (
            <FilePdfOutlined className="text-red-400 text-lg mt-0.5" />
          )}
          <div>
            <Typography.Text strong className="text-slate-100 block">
              {v || d.filename}
            </Typography.Text>
            <span className="text-xs text-slate-500 font-mono block">
              {d.filename} · {d.file_size ? `${(d.file_size / 1024).toFixed(1)} KB` : ""}
            </span>

            {/* Lineage & Reuse Indicators */}
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {d.reused && (
                <Tooltip title="The backend reported reuse of an existing report for this source version.">
                  <Tag color="purple" className="font-mono text-xs font-bold uppercase flex items-center gap-1">
                    <ThunderboltOutlined /> Existing report reused
                  </Tag>
                </Tooltip>
              )}
              {d.source_version && (
                <span className="text-xs font-mono text-slate-400 bg-[var(--element-bg)] px-1.5 py-0.5 rounded border border-slate-800">
                  Generated from Document Version {d.source_version}
                </span>
              )}
              {(d.is_stale || d.newer_version_available) && (
                <Tooltip title="The source document has been updated to a newer revision since this report was generated.">
                  <Tag color="warning" className="font-mono text-xs font-bold uppercase flex items-center gap-1">
                    <WarningOutlined /> Newer source version available
                  </Tag>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      )
    },
    {
      title: "Department & Owner",
      key: "owner_department",
      render: (_: any, d: GeneratedDocument) => (
        <div>
          <div className="flex items-center space-x-1.5">
            <TeamOutlined className="text-blue-400 text-xs" />
            <span className="text-xs font-semibold text-slate-200">
              {d.owner_department_name || "Not reported"}
            </span>
          </div>
          <div className="flex items-center space-x-1 text-xs text-slate-400 font-mono mt-0.5">
            <UserOutlined className="text-xs" />
            <span>{d.owner_username || "Not reported"}</span>
          </div>
        </div>
      )
    },
    {
      title: "Format",
      dataIndex: "format",
      render: (v: string) => (
        <Tag color={v === "docx" ? "blue" : "red"} className="font-mono text-xs uppercase font-bold">
          {v}
        </Tag>
      )
    },
    {
      title: "Created At",
      dataIndex: "created_at",
      render: (v: string) => (
        <span className="font-mono text-xs text-slate-400">
          {v ? new Date(v).toLocaleString() : "—"}
        </span>
      )
    },
    {
      title: "Actions",
      key: "actions",
      render: (_: any, d: GeneratedDocument) => (
        <Space size="small">
          <Button
            size="small"
            type="primary"
            icon={<DownloadOutlined />}
            loading={actionBusy === d.id}
            disabled={actionBusy !== null}
            onClick={() => handleDownloadGenerated(d)}
            className="bg-blue-600 hover:bg-blue-500 text-xs font-semibold"
          >
            Download
          </Button>
          <Button
            size="small"
            type="text"
            danger
            icon={<DeleteOutlined />}
            aria-label={`Delete report ${d.filename}`}
              onClick={() => handleDeleteGenerated(d.id)}
          />
        </Space>
      )
    }
  ];

  return (
    <div className="aegis-view-stack" style={{ gap: "var(--space-8)", overflowWrap: "anywhere" }}>
      {actionBusy && <div role="status" aria-live="polite">Preparing document action…</div>}
      {actionError && <Alert role="alert" type="error" showIcon title="Document action failed" description={actionError} />}
      {/* Header */}
      <section className="aegis-view-heading flex flex-wrap items-center justify-between gap-4 border-b border-[var(--card-border)] pb-4">
        <div>
          <Typography.Title level={2} className="!mb-1 !text-slate-100 flex items-center space-x-2.5">
            <FileTextOutlined className="text-blue-400" />
            <span>Documents & Versions</span>
          </Typography.Title>
          <Typography.Paragraph className="!mb-0 text-slate-400 text-sm">
            Sovereign multi-tenant document repository, version lineage tracking, artifact reuse, and access control.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          <Button
            type="primary"
            icon={<RobotOutlined />}
            onClick={() => setIsGenerateModalOpen(true)}
            className=" font-semibold"
          >
            Generate Grounded Report
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => { p.onRefresh(); loadGeneratedDocuments(); }}>
            Refresh
          </Button>
        </Space>
      </section>

      {p.error && <Alert role="alert" type="error" showIcon title="Unable to load authorized documents" description={p.error} />}
      {p.loading && <div role="status" aria-live="polite">Loading authorized documents…</div>}
      {p.uploading && <div role="status" aria-live="polite">{p.uploadProgressStage || "Uploading document…"}</div>}
      {/* Overview Statistics */}
      <Row gutter={[24, 24]}>
        <Col xs={12} sm={6}>
          <Card className="aegis-panel-card bg-[var(--element-bg)] border-slate-800">
            <Statistic
              title={<span className="text-slate-400 text-xs uppercase font-bold">Accessible Documents</span>}
              value={p.loading ? "Loading…" : p.error ? "Unavailable" : p.documents.length}
              styles={{ content: { color: "#38bdf8", fontWeight: 700 } }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="aegis-panel-card bg-[var(--element-bg)] border-slate-800">
            <Statistic
              title={<span className="text-slate-400 text-xs uppercase font-bold">Vector Chunks</span>}
              value={p.loading ? "Loading…" : p.error ? "Unavailable" : p.documents.every((d) => d.chunk_count != null || d.chunks != null) ? p.documents.reduce((acc, d) => acc + (d.chunk_count ?? d.chunks ?? 0), 0) : "Not reported"}
              styles={{ content: { color: "#34d399", fontWeight: 700 } }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="aegis-panel-card bg-[var(--element-bg)] border-slate-800">
            <Statistic
              title={<span className="text-slate-400 text-xs uppercase font-bold">Generated Reports</span>}
              value={genLoading ? "Loading…" : genError ? "Unavailable" : generatedDocs.length}
              styles={{ content: { color: "#a78bfa", fontWeight: 700 } }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card className="aegis-panel-card bg-[var(--element-bg)] border-slate-800">
            <Statistic
              title={<span className="text-slate-400 text-xs uppercase font-bold">Lineage & Reuse</span>}
              value="Verified V1→Vn"
              styles={{ content: { color: "#fbbf24", fontWeight: 700, fontSize: "1.1rem" } }}
            />
          </Card>
        </Col>
      </Row>

      {/* Main Tabs */}
      <Card className="aegis-panel-card bg-[var(--element-bg)] border-slate-800 shadow-md">
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: "source",
              label: (
                <span className="font-semibold px-2">
                  <FileTextOutlined className="mr-1.5" />
                  Source Documents ({p.documents.length})
                </span>
              ),
              children: (
                <Row gutter={[20, 20]} className="pt-2">
                  {/* Upload & Ingestion Policy Card */}
                  <Col xs={24} lg={8}>
                    <Card
                      title={
                        <Space>
                          <UploadOutlined className="text-blue-400" />
                          <span className="text-slate-200">Ingest New Document</span>
                        </Space>
                      }
                      className="bg-[var(--element-bg)] border-slate-800"
                    >
                      <Steps
                        size="small"
                        current={p.uploadProgressStage === "DOCUMENT UPLOAD" ? 0 : p.uploadProgressStage === "TEXT EXTRACTION" ? 1 : p.uploadProgressStage === "EMBEDDING" || p.uploadProgressStage === "CHROMADB COMMIT" ? 3 : p.file ? 1 : 0}
                        items={[{ title: "Select file" }, { title: "Document info" }, { title: "Access policy" }, { title: "Upload & index" }]}
                        className="mb-4"
                      />
                      <Dragger
                        multiple={false}
                        showUploadList={false}
                        beforeUpload={(file) => {
                          p.onFile(file);
                          return false;
                        }}
                        className="bg-[var(--element-bg)] border-slate-800 hover:border-blue-500/50 p-4"
                      >
                        <p className="ant-upload-drag-icon text-blue-400">
                          <FileAddOutlined className="text-3xl" />
                        </p>
                        <p className="text-slate-200 text-sm font-semibold mb-1">
                          Click or drag file to ingest
                        </p>
                        <p className="text-slate-400 text-xs">
                          PDF, Word, Excel, CSV, PowerPoint, Images, Code
                        </p>
                        <p className="text-slate-500 text-xs mt-1">
                          100% Sovereign · Version Aware · Deduplication
                        </p>
                      </Dragger>

                      {/* Visibility Policy Selector */}
                      <div className="mt-4 p-3 bg-[var(--element-bg)] border border-slate-800 rounded-lg">
                        <label className="block text-xs font-semibold text-slate-300 mb-2">
                          Document Access Policy:
                        </label>
                        <Radio.Group
                          value={uploadVisibility}
                          onChange={(e) => setUploadVisibility(e.target.value)}
                          className="w-full space-y-1.5"
                        >
                          <Radio value="PRIVATE" className="text-slate-300 text-xs block">
                            <span className="font-semibold text-purple-400">PRIVATE:</span> Only you and explicitly shared users/teams
                          </Radio>
                          <Radio value="DEPARTMENT" className="text-slate-300 text-xs block">
                            <span className="font-semibold text-blue-400">DEPARTMENT:</span> All members in your department
                          </Radio>
                          <Radio value="SHARED" className="text-slate-300 text-xs block">
                            <span className="font-semibold text-orange-400">SHARED:</span> Only explicitly authorized users or departments
                          </Radio>
                          <Radio value="ORGANIZATION" className="text-slate-300 text-xs block">
                            <span className="font-semibold text-emerald-400">ORGANIZATION:</span> All enterprise members
                          </Radio>
                        </Radio.Group>
                      </div>

                      <div className="mt-3 text-xs text-slate-400">
                        Uploader department: <span className="font-semibold text-slate-200">{p.currentUser?.department_name || "Not reported by account"}</span>
                      </div>

                      {p.file && (
                        <div className="mt-4 p-3 bg-[var(--element-bg)] border border-slate-800 rounded-lg flex items-center justify-between">
                          <div className="truncate pr-2 text-xs text-slate-200 font-semibold">
                            {p.file.name}
                          </div>
                          <Button
                            type="primary"
                            size="small"
                            loading={p.uploading}
                            onClick={() => p.onUpload(uploadVisibility)}
                            className="bg-blue-600 font-semibold"
                          >
                            Index Document
                          </Button>
                        </div>
                      )}

                      {/* Upload Outcome Notification States */}
                      {!dismissUploadState && (
                        <>
                          {/* Exact Duplicate State */}
                          {p.uploadResult?.is_duplicate ? (
                            <div className="mt-4 p-3.5 bg-blue-950/40 border border-blue-800/80 rounded-lg space-y-2.5">
                              <div className="flex items-center gap-2 text-blue-300 font-semibold text-xs">
                                <SafetyCertificateOutlined className="text-blue-400" />
                                Existing document version detected.
                              </div>
                              <p className="text-slate-300 text-xs leading-relaxed">
                                An identical document version is already indexed in the secure repository.
                              </p>
                              <div className="flex flex-wrap gap-2 pt-1">
                                <Button
                                  size="small"
                                  type="primary"
                                  icon={<EyeOutlined />}
                                  onClick={() => handleOpenSource(p.uploadResult!)}
                                  className="bg-blue-600 font-semibold text-xs"
                                >
                                  View existing document
                                </Button>
                                <Button
                                  size="small"
                                  icon={<HistoryOutlined />}
                                  onClick={() => {
                                    setSelectedVersionDoc(p.uploadResult!);
                                    setIsVersionDrawerOpen(true);
                                  }}
                                  className="text-xs"
                                >
                                  View existing versions
                                </Button>
                                <Button
                                  size="small"
                                  type="text"
                                  onClick={() => setDismissUploadState(true)}
                                  className="text-slate-400 hover:text-slate-200 text-xs"
                                >
                                  Continue using existing indexed version
                                </Button>
                              </div>
                            </div>
                          ) : p.uploadResult && (p.uploadResult.version || 1) > 1 ? (
                            /* Updated Document Version State */
                            <div className="mt-4 p-3.5 bg-emerald-950/40 border border-emerald-800/80 rounded-lg space-y-2.5">
                              <div className="flex items-center gap-2 text-emerald-300 font-semibold text-xs">
                                <BranchesOutlined className="text-emerald-400" />
                                Updated document version detected.
                              </div>
                              <div className="grid grid-cols-3 gap-2 bg-[var(--element-bg)] p-2 rounded border border-[var(--card-border)] text-xs">
                                <div>
                                  <span className="text-slate-500 block text-xs uppercase font-mono">Previous:</span>
                                  <span className="font-mono font-bold text-slate-300">v{(p.uploadResult.version || 2) - 1}</span>
                                </div>
                                <div>
                                  <span className="text-slate-500 block text-xs uppercase font-mono">New:</span>
                                  <span className="font-mono font-bold text-emerald-400">v{p.uploadResult.version}</span>
                                </div>
                                <div>
                                  <span className="text-slate-500 block text-xs uppercase font-mono">Index status:</span>
                                  <span className="font-semibold text-slate-200">{p.uploadResult.status || "Not reported"}</span>
                                </div>
                              </div>
                              <div className="flex gap-2 pt-1">
                                <Button
                                  size="small"
                                  icon={<HistoryOutlined />}
                                  onClick={() => {
                                    setSelectedVersionDoc(p.uploadResult!);
                                    setIsVersionDrawerOpen(true);
                                  }}
                                  className="text-xs"
                                >
                                  View version lineage
                                </Button>
                              </div>
                            </div>
                          ) : p.uploadSuccess ? (
                            <Alert className="mt-4" type="success" showIcon title={p.uploadSuccess} />
                          ) : null}

                          {p.uploadError && (
                            <div className="mt-4 p-3.5 bg-red-950/40 border border-red-800/80 rounded-lg space-y-2">
                              <div className="flex items-center gap-2 text-red-300 font-semibold text-xs">
                                <WarningOutlined className="text-red-400" />
                                Ingestion Failed
                              </div>
                              <p className="text-red-400 text-xs">{p.uploadError}</p>
                              {p.uploadError.toLowerCase().includes("permission") || p.uploadError.toLowerCase().includes("permission to access it") ? (
                                <Button
                                  size="small"
                                  type="primary"
                                  className="bg-amber-600 hover:bg-amber-500 font-semibold text-xs mt-1"
                                  icon={<KeyOutlined />}
                                  onClick={() => {
                                    setAccessResourceId(p.file?.name || "document");
                                    setAccessResourceType("SOURCE_DOCUMENT");
                                    setIsAccessModalOpen(true);
                                  }}
                                >
                                  Request Access
                                </Button>
                              ) : null}
                            </div>
                          )}
                        </>
                      )}
                    </Card>
                  </Col>

                  {/* Document Table */}
                  <Col xs={24} lg={16}>
                    <Space wrap orientation="horizontal" className="mb-4 w-full justify-between">
                      <Input
                        prefix={<SearchOutlined />}
                        aria-label="Search authorized documents"
                        placeholder="Search authorized documents…"
                        value={p.search}
                        onChange={(e) => p.setSearch(e.target.value)}
                        allowClear
                        style={{ width: 220 }}
                        className="bg-[var(--element-bg)] border-slate-700"
                      />
                      <Space wrap>
                        <Select
                          aria-label="Filter documents by status"
                          placeholder="Status"
                          allowClear
                          value={p.status || undefined}
                          onChange={(v) => p.setStatus(v || "")}
                          style={{ width: 120 }}
                          options={[
                            { value: "indexed", label: "Indexed" },
                            { value: "processing", label: "Processing" },
                            { value: "failed", label: "Failed" }
                          ]}
                        />
                        <Select
                          aria-label="Filter documents by file type"
                          placeholder="File type"
                          allowClear
                          value={p.type || undefined}
                          onChange={(v) => p.setType(v || "")}
                          style={{ width: 110 }}
                          options={types.map((v) => ({ value: v, label: v }))}
                        />
                      </Space>
                    </Space>

                    <Table
                      rowKey="id"
                      loading={p.loading}
                      columns={sourceColumns}
                      dataSource={sourceRows}
                      scroll={{ x: 800 }}
                      pagination={{ pageSize: 6, showTotal: (total) => `${total} documents` }}
                      locale={{
                        emptyText: (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description={p.loading ? "Loading authorized documents…" : p.error ? "Documents could not be loaded." : p.documents.length > 0 ? "No documents match the current filters." : "No authorized documents yet."}
                          />
                        )
                      }}
                    />
                  </Col>
                </Row>
              )
            },
            {
              key: "generated",
              label: (
                <span className="font-semibold px-2">
                  <RobotOutlined className="mr-1.5" />
                  Generated Intelligence Reports ({generatedDocs.length})
                </span>
              ),
              children: (
                <div className="pt-2">
                  {genError && (
                    <Alert role="alert" type="error" showIcon title="Failed loading generated reports" description={genError} className="mb-4" />
                  )}
                  <Table
                    rowKey="id"
                    loading={genLoading}
                    columns={generatedColumns}
                    dataSource={generatedDocs}
                    scroll={{ x: 750 }}
                    pagination={{ pageSize: 6 }}
                    locale={{
                      emptyText: (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={genLoading ? "Loading generated reports…" : genError ? "Generated reports could not be loaded." : "No intelligence reports generated yet. Click 'Generate Grounded Report' above."}
                        />
                      )
                    }}
                  />
                </div>
              )
            }
          ]}
        />
      </Card>

      {/* Document Version Lineage Drawer */}
      <DocumentVersionDrawer
        open={isVersionDrawerOpen}
        document={selectedVersionDoc}
        onClose={() => {
          setIsVersionDrawerOpen(false);
          setSelectedVersionDoc(null);
        }}
        onAnalyze={p.onAnalyze}
        onRequestAccess={(resId, resType) => {
          setAccessResourceId(resId);
          setAccessResourceType(resType || "SOURCE_DOCUMENT");
          setIsAccessModalOpen(true);
        }}
      />

      {/* Human-in-the-Loop Access Request Modal */}
      <AccessRequestModal
        open={isAccessModalOpen}
        resourceId={accessResourceId}
        resourceType={accessResourceType}
        onClose={() => {
          setIsAccessModalOpen(false);
          setAccessResourceId(null);
        }}
        onSuccess={() => {
          p.onRefresh();
          loadGeneratedDocuments();
        }}
      />

      {/* Share & Access Control Modal */}
      <Modal
        title={
          <Space>
            <ShareAltOutlined className="text-indigo-400" />
            <span>Document Access & Sharing Policy</span>
          </Space>
        }
        open={isShareModalOpen}
        onCancel={closeShareModal}
        footer={[
          <Button key="close" onClick={closeShareModal}>
            Close
          </Button>
        ]}
        width={680}
      >
        {selectedShareDoc && (
          <div className="space-y-5 py-2">
            {/* Header info */}
            <div className="p-3 bg-[var(--element-bg)] border border-slate-800 rounded-lg">
              <Typography.Text strong className="text-slate-100 block text-sm mb-1">
                {selectedShareDoc.filename}
              </Typography.Text>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span>Owner: <strong className="text-slate-200">{selectedShareDoc.owner_username || "Not reported"}</strong></span>
                <span>Department: <strong className="text-slate-200">{selectedShareDoc.owner_department_name || "Not reported"}</strong></span>
                <span>Current Policy: {getVisibilityTag(selectedShareDoc.visibility)}</span>
                <span className="font-mono text-cyan-400">v{selectedShareDoc.version || 1}</span>
              </div>
            </div>

            {/* Visibility Policy Change */}
            <div className="p-3 bg-[var(--element-bg)] border border-slate-800 rounded-lg">
              <label className="block text-xs font-semibold text-slate-300 mb-2">
                Change Visibility Policy:
              </label>
              <div className="flex items-center gap-3">
                <Select
                  value={selectedShareDoc.visibility || "PRIVATE"}
                  onChange={(v) => handleUpdateVisibility(v)}
                  loading={updatingVisibility}
                  className="flex-1"
                  options={[
                    { value: "PRIVATE", label: "PRIVATE — Only Owner & Explicit Shares" },
                    { value: "DEPARTMENT", label: "DEPARTMENT — Entire Department" },
                    { value: "ORGANIZATION", label: "ORGANIZATION — All Enterprise Users" }
                  ]}
                />
              </div>
            </div>

            {/* Grant Access Section */}
            <div className="p-3 bg-[var(--element-bg)] border border-slate-800 rounded-lg space-y-3">
              <Typography.Text strong className="text-xs text-slate-300 block">
                Grant Explicit Access:
              </Typography.Text>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Select
                  value={shareTargetType}
                  onChange={(v) => setShareTargetType(v)}
                  options={[
                    { value: "department", label: "Department Grant" },
                    { value: "user", label: "User Grant (ID)" }
                  ]}
                />
                {shareTargetType === "department" ? (
                  <Select
                    placeholder="Select Department"
                    value={shareTargetDeptId}
                    onChange={(v) => setShareTargetDeptId(v)}
                    options={departmentsList.map((d) => ({
                      value: d.id,
                      label: `${d.name} (${d.code})`
                    }))}
                  />
                ) : (
                  <InputNumber
                    placeholder="Target User ID"
                    value={shareTargetUserId}
                    onChange={(v) => setShareTargetUserId(v ?? undefined)}
                    className="w-full"
                    min={1}
                  />
                )}
                <Select
                  value={sharePermissionLevel}
                  onChange={(v) => setSharePermissionLevel(v)}
                  options={[
                    { value: "READ", label: "READ (Preview & Search)" },
                    { value: "DOWNLOAD", label: "DOWNLOAD (Download file)" },
                    { value: "USE_IN_RAG", label: "USE_IN_RAG (Knowledge QA)" },
                    { value: "MANAGE", label: "MANAGE (Share & Visibility)" },
                    { value: "FULL_CONTROL", label: "FULL CONTROL (Admin/Delete)" }
                  ]}
                />
              </div>
              <Button
                type="primary"
                size="small"
                loading={grantingShare}
                onClick={handleGrantShare}
                className="bg-indigo-600 font-semibold"
              >
                Grant Access
              </Button>
            </div>

            {permissionsError && <Alert role="alert" type="error" title="Unable to load permissions" description={permissionsError} />}
            {/* Active Permissions List */}
            <div>
              <Typography.Text strong className="text-xs text-slate-300 block mb-2">
                Active Explicit Access Grants ({permissionsList.length})
              </Typography.Text>
              <Table
                rowKey="id"
                size="small"
                loading={permissionsLoading}
                dataSource={permissionsList}
                pagination={false}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={permissionsError ? "Permissions could not be loaded." : "No explicit shares. Visibility policy applies."}
                    />
                  )
                }}
                columns={[
                  {
                    title: "Recipient",
                    key: "recipient",
                    render: (_: any, r: DocumentPermission) => {
                      if (r.department_id) {
                        return (
                          <span className="text-xs text-blue-400 font-semibold flex items-center gap-1">
                            <TeamOutlined /> Dept: {r.department_name || `Dept #${r.department_id}`}
                          </span>
                        );
                      }
                      return (
                        <span className="text-xs text-purple-400 font-semibold flex items-center gap-1">
                          <UserOutlined /> User: {r.user_name || `User #${r.user_id}`}
                        </span>
                      );
                    }
                  },
                  {
                    title: "Permission",
                    dataIndex: "permission",
                    render: (v: string) => (
                      <Tag color="cyan" className="font-mono text-xs font-bold">
                        {v}
                      </Tag>
                    )
                  },
                  {
                    title: "Granted",
                    dataIndex: "created_at",
                    render: (v: string) => (
                      <span className="text-xs text-slate-400 font-mono">
                        {v ? new Date(v).toLocaleDateString() : "—"}
                      </span>
                    )
                  },
                  {
                    title: "Revoke",
                    key: "revoke",
                    render: (_: any, r: DocumentPermission) => (
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={`Revoke permission ${r.id}`}
                        onClick={() => handleRevokeShare(r.id)}
                      />
                    )
                  }
                ]}
              />
            </div>
          </div>
        )}
      </Modal>

      {/* Generate Report Modal */}
      <Modal
        title={
          <Space>
            <RobotOutlined className="text-blue-400" />
            <span>Generate Grounded Intelligence Report</span>
          </Space>
        }
        open={isGenerateModalOpen}
        onCancel={() => { if (!generationPending.current) setIsGenerateModalOpen(false); }}
        closable={!generating}
        keyboard={!generating}
        mask={{ closable: !generating }}
        cancelButtonProps={{ disabled: generating }}
        onOk={handleGenerateSubmit}
        confirmLoading={generating}
        okText="Generate Document"
        okButtonProps={{ className: "bg-blue-600 font-semibold" }}
      >
        <div className="space-y-4 py-3">
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Report Title *
            </label>
            <Input
              placeholder="e.g. Mangalore Refinery Pressure Analysis Report"
              value={reportTitle}
              onChange={(e) => setReportTitle(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Analysis Context / Specific Instructions (Optional)
            </label>
            <Input.TextArea
              rows={3}
              placeholder="e.g. Focus on safety protocols and emergency shutdown steps..."
              value={reportTopic}
              onChange={(e) => setReportTopic(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Target Source Document
            </label>
            <Select
              value={selectedDocForReport || "ALL"}
              onChange={(v) => setSelectedDocForReport(v === "ALL" ? null : v)}
              className="w-full"
              options={[
                { label: "All Accessible Documents", value: "ALL" },
                ...p.documents.map((d) => ({
                  label: `${d.filename} (v${d.version || 1} · ${d.owner_department_name || "General"})`,
                  value: d.id
                }))
              ]}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Output Format
            </label>
            <Radio.Group value={reportFormat} onChange={(e) => setReportFormat(e.target.value)}>
              <Radio value="pdf">PDF Document (.pdf)</Radio>
              <Radio value="docx">Word Document (.docx)</Radio>
            </Radio.Group>
          </div>
        </div>
      </Modal>
    </div>
  );
}
