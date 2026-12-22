"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Empty,
  Space,
  Spin,
  Tag,
  Timeline,
  Tooltip,
  Typography
} from "antd";
import {
  BranchesOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  EyeOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileWordOutlined,
  HistoryOutlined,
  KeyOutlined,
  LockOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { ragApi, DocumentInfo, GeneratedDocument } from "../../lib/api/rag";
import { env } from "../../lib/config/env";
import { getToken } from "../../lib/security/token";

interface DocumentVersionDrawerProps {
  open: boolean;
  document: DocumentInfo | null;
  onClose: () => void;
  onAnalyze?: (doc: DocumentInfo) => void;
  onRequestAccess?: (resourceId: string, resourceType?: string) => void;
}

export default function DocumentVersionDrawer({
  open,
  document,
  onClose,
  onAnalyze,
  onRequestAccess
}: DocumentVersionDrawerProps) {
  const { message } = App.useApp();
  const [versions, setVersions] = useState<DocumentInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const versionRequest = useRef(0);
  const invalidateVersions = useCallback(() => { versionRequest.current++; }, []);
  const documentId = document?.id;
  const downloadPending = useRef(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadVersions = useCallback(async () => {
    if (!documentId) return;
    const request = ++versionRequest.current;
    setLoading(true);
    setError(null);
    try {
      const data = await ragApi.getDocumentVersions(documentId);
      if (request !== versionRequest.current) return;
      // Sort versions ascending by version number for the tree view
      const sorted = [...data].sort((a, b) => (a.version || 1) - (b.version || 1));
      setVersions(sorted);
    } catch (err: any) {
      if (request !== versionRequest.current) return;
      setError(err.message || "Unable to load document version history.");
      setVersions([]);
    } finally {
      if (request === versionRequest.current) setLoading(false);
    }
  }, [documentId]);

  useEffect(() => {
    setActionError(null);
    if (open && documentId) {
      loadVersions();
    } else {
      setVersions([]);
      setError(null);
      setLoading(false);
    }
    return invalidateVersions;
  }, [open, documentId, loadVersions, invalidateVersions]);

  const handleOpenSource = async (doc: DocumentInfo) => {
    const request = versionRequest.current;
    setActionError(null);
    try {
      const token = getToken();
      const res = await fetch(`${env.apiUrl}/documents/${doc.id}/preview`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail || "Preview request failed.");
      const blob = await res.blob();
      if (request !== versionRequest.current) return;
      const url = window.URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e: any) {
      if (request !== versionRequest.current) return;
      setActionError(e.message || "Failed to open document preview.");
      message.error(e.message || "Failed to open document preview.");
    }
  };

  const handleDownload = async (doc: DocumentInfo) => {
    if (downloadPending.current) return;
    const request = versionRequest.current;
    downloadPending.current = true;
    setDownloadingId(doc.id);
    setActionError(null);
    try {
      await ragApi.downloadUploadedDocument(doc.id, doc.filename);
      message.success(`Downloaded '${doc.filename}'`);
    } catch (e: any) {
      if (request === versionRequest.current) setActionError(e.message || "Failed to download document.");
      message.error(e.message || "Failed to download document.");
    } finally {
      downloadPending.current = false;
      setDownloadingId(null);
    }
  };

  const getStatusTag = (status?: string) => {
    const s = status?.toLowerCase();
    if (s?.includes("fail") || s?.includes("error")) {
      return <Tag color="error" className="font-mono text-[10px] uppercase font-bold">FAILED</Tag>;
    }
    if (s?.includes("process") || s?.includes("ingest")) {
      return <Tag color="processing" className="font-mono text-[10px] uppercase font-bold">UPDATING</Tag>;
    }
    if (s === "indexed") return <Tag color="success" className="font-mono text-[10px] uppercase font-bold">INDEXED</Tag>;
    return <Tag color="default" className="font-mono text-[10px] uppercase font-bold">{status || "STATUS NOT REPORTED"}</Tag>;
  };

  return (
    <Drawer
      title={
        <div className="flex items-center space-x-2.5">
          <HistoryOutlined className="text-blue-400 text-lg" />
          <div>
            <Typography.Text strong className="text-slate-100 block text-base">
              Version History
            </Typography.Text>
            <span className="text-xs text-slate-400 font-mono">
              {document?.filename || "Document Family"}
            </span>
          </div>
        </div>
      }
      placement="right"
      size={560}
      open={open}
      onClose={onClose}
      className="bg-[#050811] text-slate-100"
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          onClick={loadVersions}
          loading={loading}
        >
          Refresh
        </Button>
      }
    >
      {actionError && <Alert role="alert" type="error" showIcon title="Document action failed" description={actionError} />}
      {loading ? (
        <div className="py-20 text-center" role="status" aria-live="polite">
          <Spin size="large" />
          <p className="mt-4 text-xs text-slate-400 font-mono">Retrieving version lineage...</p>
        </div>
      ) : error ? (
        <div role="alert" className="p-4 bg-red-950/40 border border-red-800/80 rounded-lg text-red-300 text-sm">
          <p className="font-semibold mb-1">Error Loading Version History</p>
          <p className="text-xs text-red-400">{error}</p>
          {error.toLowerCase().includes("denied") || error.toLowerCase().includes("access") ? (
            <Button
              size="small"
              type="primary"
              className="mt-3 bg-red-600 font-semibold"
              icon={<KeyOutlined />}
              onClick={() => onRequestAccess && document && onRequestAccess(document.id, "SOURCE_DOCUMENT")}
            >
              Request Access
            </Button>
          ) : null}
        </div>
      ) : versions.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="No version records found for this document family."
        />
      ) : (
        <div className="space-y-6">
          {/* Logical Document Hierarchy Header */}
          <div className="p-4 bg-[#080d1a] border border-slate-800 rounded-lg">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs uppercase font-bold tracking-wider text-slate-400 flex items-center gap-1.5">
                <BranchesOutlined className="text-blue-400" />
                Lineage Tree
              </span>
              <Tag color="cyan" className="font-mono text-[11px] font-bold">
                {versions.length} {versions.length === 1 ? "Version" : "Versions"}
              </Tag>
            </div>
            <div className="font-mono text-xs text-slate-300 bg-[#050811] p-2.5 rounded border border-slate-800/80 whitespace-pre-wrap">
              {document?.filename || "Document"}
              {versions.map((v, idx) => {
                const isLast = idx === versions.length - 1;
                const prefix = isLast ? " └── " : " ├── ";
                const isLatest = v.is_latest === true;
              const isViewed = v.id === document?.id;
                return `\n${prefix}Version ${v.version ?? "not reported"}${isLatest ? " (Latest)" : ""}${isViewed ? " (Viewed)" : ""}`;
              })}
            </div>
          </div>

          {/* Timeline of Versions */}
          <Timeline
            className="aegis-version-timeline pl-2"
            items={versions.map((v) => {
              const isLatest = v.is_latest === true;
              const isViewed = v.id === document?.id;
              const vNum = v.version ?? "?";
              const formattedDate = v.uploaded_at
                ? new Date(typeof v.uploaded_at === "number" ? v.uploaded_at * 1000 : v.uploaded_at).toLocaleString()
                : "Not reported";

              return {
                dot: isLatest ? (
                  <CheckCircleOutlined className="text-blue-400 text-base" />
                ) : (
                  <ClockCircleOutlined className="text-slate-500 text-sm" />
                ),
                children: (
                  <Card
                    size="small"
                    className={`mb-4 border transition-all ${
                      isViewed
                        ? "bg-[#091124] border-blue-500/60 shadow-md shadow-blue-950/30"
                        : "bg-[#080d1a] border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2">
                        <Tag
                          color={isViewed ? "blue" : "default"}
                          className="font-mono font-bold text-xs px-2 py-0.5"
                        >
                          v{vNum}
                        </Tag>
                        {isLatest && (
                          <Tag color="green" className="font-mono text-[10px] font-bold uppercase">
                            Latest Version
                          </Tag>
                        )}
                        {isViewed && <Tag color="blue">Viewed Version</Tag>}
                        {getStatusTag(v.status)}
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono">
                        {formattedDate}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs text-slate-400 my-2.5 bg-[#050811] p-2 rounded border border-slate-800/60">
                      <div>
                        <span className="text-slate-500 block text-[10px] uppercase font-mono">Indexing Status:</span>
                        <span className="font-semibold text-slate-200">
                          {v.status === "indexed" ? "Indexed" : v.status || "Unknown"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px] uppercase font-mono">Vector Chunks:</span>
                        <span className="font-mono text-slate-200">
                          {v.chunk_count != null || v.chunks != null ? `${v.chunk_count ?? v.chunks} chunks` : "Not reported"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px] uppercase font-mono">File Size:</span>
                        <span className="font-mono text-slate-200">
                          {v.file_size ? `${(v.file_size / 1024).toFixed(1)} KB` : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[10px] uppercase font-mono">Visibility:</span>
                        <span className="text-slate-200 font-semibold">
                          {v.visibility || "Not reported"}
                        </span>
                      </div>
                    </div>

                    {v.version_notes && (
                      <div className="text-xs text-slate-300 italic mb-3 bg-blue-950/20 p-2 rounded border border-blue-900/40">
                        "{v.version_notes}"
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                      <Space size="small">
                        <Button
                          size="small"
                          type="text"
                          icon={<EyeOutlined />}
                          onClick={() => handleOpenSource(v)}
                          className="text-slate-300 hover:text-blue-400 text-xs"
                        >
                          Preview
                        </Button>
                        <Button
                          size="small"
                          type="text"
                          icon={<RobotOutlined />}
                          onClick={() => onAnalyze && onAnalyze(v)}
                          className="text-slate-300 hover:text-indigo-400 text-xs"
                        >
                          Analyze
                        </Button>
                        {v.can_download ? (
                          <Button
                            size="small"
                            type="text"
                            icon={<DownloadOutlined />}
                            loading={downloadingId === v.id}
                            disabled={downloadingId !== null}
                            onClick={() => handleDownload(v)}
                            className="text-slate-300 hover:text-emerald-400 text-xs"
                          >
                            Download
                          </Button>
                        ) : (
                          <Tooltip title="You do not have permission to download this specific version.">
                            <Button
                              size="small"
                              type="text"
                              icon={<LockOutlined />}
                              onClick={() => onRequestAccess && onRequestAccess(v.id, "SOURCE_DOCUMENT")}
                              className="text-amber-400 hover:text-amber-300 text-xs"
                            >
                              Request Access
                            </Button>
                          </Tooltip>
                        )}
                      </Space>
                    </div>
                  </Card>
                )
              };
            })}
          />
        </div>
      )}
    </Drawer>
  );
}
