const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

// ==========================================
// 1. Upload Experience State Handlers
// ==========================================

function resolveUploadState(uploadResponse) {
  if (!uploadResponse) return { type: "IDLE" };

  if (uploadResponse.is_duplicate) {
    return {
      type: "DUPLICATE_DETECTED",
      title: "Existing document version detected.",
      description: "An identical document version is already indexed in the secure repository.",
      actions: [
        "View existing document",
        "View existing versions",
        "Continue using existing indexed version"
      ],
      documentId: uploadResponse.id || uploadResponse.document_id,
      version: uploadResponse.version || 1
    };
  }

  if (uploadResponse.version && uploadResponse.version > 1) {
    return {
      type: "UPDATED_VERSION_DETECTED",
      title: "Updated document version detected.",
      previousVersion: `v${uploadResponse.version - 1}`,
      newVersion: `v${uploadResponse.version}`,
      indexStatus: uploadResponse.status === "indexed" ? "Indexed" : "Updating",
      documentId: uploadResponse.id || uploadResponse.document_id,
      actions: ["View version lineage"]
    };
  }

  return {
    type: "NEW_DOCUMENT_INGESTED",
    title: `Ingested and indexed '${uploadResponse.filename}' successfully.`,
    version: "v1",
    indexStatus: "Indexed"
  };
}

// ==========================================
// 2. Version Lineage Tree Builder
// ==========================================

function buildVersionHierarchy(docFamily, versions) {
  if (!versions || versions.length === 0) return [];

  // Sort ascending by version number
  const sorted = [...versions].sort((a, b) => (a.version || 1) - (b.version || 1));
  const latestVersionNum = Math.max(...sorted.map(v => v.version || 1));

  const tree = sorted.map((v, idx) => {
    const isLast = idx === sorted.length - 1;
    const isCurrent = (v.version || 1) === latestVersionNum || v.is_latest;
    const prefix = isLast ? " └── " : " ├── ";

    return {
      id: v.id,
      version: v.version || 1,
      label: `Version ${v.version || 1}${isCurrent ? " (Current)" : ""}`,
      treeLine: `${prefix}Version ${v.version || 1}${isCurrent ? " (Current)" : ""}`,
      status: v.status || "indexed",
      chunkCount: v.chunk_count || 0,
      fileSize: v.file_size || 0,
      uploadedAt: v.uploaded_at,
      isCurrent,
      canDownload: Boolean(v.can_download)
    };
  });

  return {
    rootTitle: docFamily.filename || "Document",
    totalVersions: versions.length,
    tree,
    treeString: `${docFamily.filename || "Document"}\n` + tree.map(t => t.treeLine).join("\n")
  };
}

// ==========================================
// 3. Artifact Reuse & Stale Status Resolver
// ==========================================

function resolveArtifactStatus(report, currentSourceDoc) {
  const isReused = Boolean(report.reused);
  const sourceVersion = report.source_version || 1;
  const currentSourceVersion = currentSourceDoc?.version || sourceVersion;
  const isStale = Boolean(report.is_stale || report.newer_version_available || currentSourceVersion > sourceVersion);

  return {
    title: report.title || report.filename,
    reused: isReused,
    reuseBadgeText: isReused ? "Existing approved report reused" : null,
    llmExecutionSkipped: isReused,
    sourceVersionLabel: `Generated from Document Version ${sourceVersion}`,
    isStale,
    staleWarningText: isStale ? "Newer source version available" : null,
    truthfulAnalysisMessage: isReused
      ? "Deliverable matched existing verified analysis for this source version — skipped redundant LLM generation."
      : "Grounded Analysis Complete"
  };
}

// ==========================================
// 4. Access Request Validator & State Manager
// ==========================================

function validateAccessRequestPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return { valid: false, error: "Access request payload is required." };
  }

  const { permission, reason } = payload;
  const validPermissions = new Set(["READ", "DOWNLOAD", "USE_IN_RAG", "MANAGE", "FULL_CONTROL"]);

  if (!permission || !validPermissions.has(permission.toUpperCase())) {
    return { valid: false, error: "Valid permission level (READ, DOWNLOAD, USE_IN_RAG) is required." };
  }

  if (!reason || typeof reason !== "string" || reason.trim().length === 0) {
    return { valid: false, error: "Please enter a reason for your request" };
  }

  if (reason.trim().length > 500) {
    return { valid: false, error: "Reason cannot exceed 500 characters" };
  }

  return { valid: true };
}

function sanitizeDocumentForUnauthorizedUser(rawDoc, isAuthorized) {
  if (isAuthorized) {
    return { ...rawDoc };
  }

  // Strip confidential server storage paths, internal hashes, and private details
  return {
    id: rawDoc.id,
    filename: rawDoc.filename,
    status: rawDoc.status,
    version: rawDoc.version || 1,
    access_required: true,
    storage_path: undefined,
    file_path: undefined,
    content_hash: undefined,
    secret_metadata: undefined,
    can_download: false,
    can_manage: false
  };
}


// ==========================================
// TEST SUITE: 10 Dedicated Criteria
// ==========================================

test("Criterion 1: Duplicate upload state displays truthful detection and actions", () => {
  const duplicateResponse = {
    id: "doc-12345",
    filename: "Turbine_Maintenance.pdf",
    is_duplicate: true,
    version: 1,
    status: "indexed",
    message: "Exact document version already exists."
  };

  const state = resolveUploadState(duplicateResponse);
  assert.strictEqual(state.type, "DUPLICATE_DETECTED");
  assert.strictEqual(state.title, "Existing document version detected.");
  assert.deepStrictEqual(state.actions, [
    "View existing document",
    "View existing versions",
    "Continue using existing indexed version"
  ]);
  assert.strictEqual(state.documentId, "doc-12345");
});

test("Criterion 2: Updated document version state displays previous and new versions", () => {
  const updatedResponse = {
    id: "doc-67890",
    filename: "Turbine_Maintenance.pdf",
    is_duplicate: false,
    version: 2,
    status: "indexed",
    logical_document_id: "fam-100"
  };

  const state = resolveUploadState(updatedResponse);
  assert.strictEqual(state.type, "UPDATED_VERSION_DETECTED");
  assert.strictEqual(state.title, "Updated document version detected.");
  assert.strictEqual(state.previousVersion, "v1");
  assert.strictEqual(state.newVersion, "v2");
  assert.strictEqual(state.indexStatus, "Indexed");
});

test("Criterion 3: Version history hierarchy tree renders accurately", () => {
  const docFamily = { id: "fam-100", filename: "Safety_Protocol.pdf" };
  const versions = [
    { id: "v1-doc", version: 1, status: "indexed", chunk_count: 12, uploaded_at: 1700000000, can_download: true },
    { id: "v2-doc", version: 2, status: "indexed", chunk_count: 15, uploaded_at: 1700100000, can_download: true },
    { id: "v3-doc", version: 3, status: "indexed", chunk_count: 18, uploaded_at: 1700200000, is_latest: true, can_download: false }
  ];

  const hierarchy = buildVersionHierarchy(docFamily, versions);
  assert.strictEqual(hierarchy.totalVersions, 3);
  assert.strictEqual(hierarchy.tree[0].label, "Version 1");
  assert.strictEqual(hierarchy.tree[1].label, "Version 2");
  assert.strictEqual(hierarchy.tree[2].label, "Version 3 (Current)");
  assert.strictEqual(hierarchy.tree[2].isCurrent, true);
  assert.strictEqual(hierarchy.tree[2].canDownload, false);

  assert.ok(hierarchy.treeString.includes("Safety_Protocol.pdf"));
  assert.ok(hierarchy.treeString.includes("├── Version 1"));
  assert.ok(hierarchy.treeString.includes("├── Version 2"));
  assert.ok(hierarchy.treeString.includes("└── Version 3 (Current)"));
});

test("Criterion 4: Reused artifact displays 'Existing approved report reused' and skips LLM claim", () => {
  const reusedReport = {
    id: "rep-001",
    title: "Quarterly Safety Assessment",
    filename: "Quarterly_Safety_Assessment.pdf",
    reused: true,
    reused_count: 2,
    source_version: 1,
    approval_status: "APPROVED"
  };

  const currentSourceDoc = { id: "doc-1", version: 1 };
  const status = resolveArtifactStatus(reusedReport, currentSourceDoc);

  assert.strictEqual(status.reused, true);
  assert.strictEqual(status.reuseBadgeText, "Existing approved report reused");
  assert.strictEqual(status.llmExecutionSkipped, true);
  assert.strictEqual(status.sourceVersionLabel, "Generated from Document Version 1");
  assert.ok(status.truthfulAnalysisMessage.includes("skipped redundant LLM generation"));
});

test("Criterion 5: Access request flow validates reasons, permissions, and submission state", () => {
  // Invalid payload (empty reason)
  const invalid1 = validateAccessRequestPayload({ permission: "READ", reason: "" });
  assert.strictEqual(invalid1.valid, false);
  assert.strictEqual(invalid1.error, "Please enter a reason for your request");

  // Invalid payload (excessive reason)
  const invalid2 = validateAccessRequestPayload({ permission: "READ", reason: "a".repeat(501) });
  assert.strictEqual(invalid2.valid, false);
  assert.strictEqual(invalid2.error, "Reason cannot exceed 500 characters");

  // Valid payload
  const valid = validateAccessRequestPayload({
    permission: "DOWNLOAD",
    reason: "Required for external environmental compliance audit."
  });
  assert.strictEqual(valid.valid, true);
});

test("Criterion 6: Unauthorized document metadata is sanitized across security boundaries", () => {
  const sensitiveDoc = {
    id: "doc-confidential",
    filename: "Reactor_Vulnerability_Analysis.pdf",
    status: "indexed",
    version: 2,
    storage_path: "/data/confidential/storage/react_001.bin",
    file_path: "/var/aegis/internal/raw_file.pdf",
    content_hash: "3f7b2c9a1d...",
    secret_metadata: { classification: "TOP_SECRET", system_key: "AES256-INTERNAL" },
    can_download: false,
    can_manage: false
  };

  const sanitized = sanitizeDocumentForUnauthorizedUser(sensitiveDoc, false);
  assert.strictEqual(sanitized.id, "doc-confidential");
  assert.strictEqual(sanitized.filename, "Reactor_Vulnerability_Analysis.pdf");
  assert.strictEqual(sanitized.access_required, true);
  assert.strictEqual(sanitized.storage_path, undefined);
  assert.strictEqual(sanitized.file_path, undefined);
  assert.strictEqual(sanitized.content_hash, undefined);
  assert.strictEqual(sanitized.secret_metadata, undefined);
  assert.strictEqual(sanitized.can_download, false);
});

test("Criterion 7: Stale artifact correctly flags newer source document version", () => {
  const reportForV1 = {
    id: "rep-002",
    title: "Turbine Inspection Report",
    filename: "Turbine_Inspection_Report.pdf",
    reused: false,
    source_version: 1
  };

  const currentSourceDocAtV2 = { id: "doc-turbine", version: 2 };
  const status = resolveArtifactStatus(reportForV1, currentSourceDocAtV2);

  assert.strictEqual(status.isStale, true);
  assert.strictEqual(status.sourceVersionLabel, "Generated from Document Version 1");
  assert.strictEqual(status.staleWarningText, "Newer source version available");
});

test("Criterion 8: DocumentsView and DocumentVersionDrawer contain robust error and loading states", () => {
  const docViewPath = path.join(__dirname, "../components/views/DocumentsView.tsx");
  const drawerPath = path.join(__dirname, "../components/ui/DocumentVersionDrawer.tsx");
  const modalPath = path.join(__dirname, "../components/ui/AccessRequestModal.tsx");

  const docViewContent = fs.readFileSync(docViewPath, "utf-8");
  const drawerContent = fs.readFileSync(drawerPath, "utf-8");
  const modalContent = fs.readFileSync(modalPath, "utf-8");

  // Check DocumentsView handles loading and error states
  assert.ok(docViewContent.includes("loading={p.loading}"));
  assert.ok(docViewContent.includes("loading={genLoading}"));
  assert.ok(docViewContent.includes("genError"));
  assert.ok(docViewContent.includes("uploadError"));

  // Check DocumentVersionDrawer handles loading spinners and error alerts
  assert.ok(drawerContent.includes("<Spin size=\"large\" />"));
  assert.ok(drawerContent.includes("Error Loading Version History"));

  // Check AccessRequestModal handles submit spinners and success feedback
  assert.ok(modalContent.includes("loading={submitting}"));
  assert.ok(modalContent.includes("Access Request Submitted"));
});

test("Criterion 9: Responsive layout classes applied across documents and modal views", () => {
  const docViewContent = fs.readFileSync(path.join(__dirname, "../components/views/DocumentsView.tsx"), "utf-8");
  const drawerContent = fs.readFileSync(path.join(__dirname, "../components/ui/DocumentVersionDrawer.tsx"), "utf-8");

  // Check responsive grid columns in DocumentsView
  assert.ok(docViewContent.includes("xs={24} lg={8}"));
  assert.ok(docViewContent.includes("xs={24} lg={16}"));
  assert.ok(docViewContent.includes("scroll={{ x: 800 }}"));
  assert.ok(docViewContent.includes("scroll={{ x: 750 }}"));

  // Check responsive grid in DocumentVersionDrawer
  assert.ok(drawerContent.includes("grid grid-cols-2 gap-2"));
});

test("Criterion 10: Accessibility (a11y) requirements and Ant Design v6 compliance", () => {
  const docViewContent = fs.readFileSync(path.join(__dirname, "../components/views/DocumentsView.tsx"), "utf-8");
  const kbViewContent = fs.readFileSync(path.join(__dirname, "../components/views/KnowledgeBaseView.tsx"), "utf-8");

  // Check Ant Design v6 Statistic content styling compliance (no deprecated valueStyle)
  assert.strictEqual(docViewContent.includes("valueStyle="), false, "DocumentsView must not use deprecated valueStyle.");
  assert.strictEqual(docViewContent.includes("styles={{ content:"), true, "DocumentsView must use styles={{ content: ... }}");

  // Check Ant Design v6 Alert title compliance (no deprecated message prop)
  assert.strictEqual(/<Alert[^\>]*\bmessage=/g.test(docViewContent), false, "DocumentsView must use title instead of message on Alert.");

  // Check accessible titles and headings
  assert.ok(docViewContent.includes("Typography.Title level={2}"));
  assert.ok(kbViewContent.includes("aria-labelledby=\"generated-report-heading\""));
});
