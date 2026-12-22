# Implementation Roadmap

This plan builds on the existing AEGIS code. Each phase is gated by acceptance evidence; do not claim production readiness based on UI completion.

## Phase 1 — Stabilize Existing Implementation

1. **Baseline reproducibility** — Priority Critical. Objective: establish repeatable backend/frontend build and tests. Work: run full backend suite, frontend `npm test`, lint/build in a clean environment; record failures and required local services/models. Dependencies: pinned environment. Existing: `backend/tests`, `frontend/tests`, manifests. New: CI workflow and test environment guide. Acceptance: repeatable green baseline or tracked failures; no test alters real data.
2. **API/data lifecycle hardening** — Priority High. Audit route validation, errors, upload bounds, DB transactions, migrations and deletion semantics. Existing: `backend/app/main.py`, `security/database.py`, `agents/conversations.py`. New: migration/version policy if absent. Acceptance: route contract and failure-path tests; deterministic recovery from interrupted operations.

## Phase 2 — Core AI Infrastructure

1. **Model inventory and lifecycle** — Priority High. Verify registry entries against licensed, checksummed offline artifacts and supported Ollama tags. Existing: `models/registry/*`, `models/loaders/manager.py`. New: signed model manifest/import tool. Acceptance: offline install and reproducible model discovery/load/unload.
2. **Routing evaluation** — Priority High. Define task taxonomy and benchmark routing correctness, latency, memory and fallback. Existing: `models/router/router.py`, `/models/route`. New: evaluation dataset/report. Acceptance: deterministic decisions and explicit no-compatible-model behavior across target workloads.

## Phase 3 — Agentic AI Engine

1. **Tool policy and execution state** — Priority Critical. Formalize typed tool schemas, authorization outside model output, timeouts, idempotency, durable state and recovery. Existing: `agents/controller/agent.py`, `context_manager.py`, approvals. New: tool policy module and state transition docs as needed. Acceptance: replay/recovery and unauthorized-tool tests; human approval for consequential tools.
2. **Planning quality** — Priority High. Add bounded plans, step budgets, evidence requirements, cancellation and failure recovery. Acceptance: adversarial prompt injection and truthful completion suite.

## Phase 4 — Document Intelligence

1. **OCR quality pipeline** — Priority High. Add page quality detection, preprocessing, language configuration and evaluation; explicitly classify handwriting support. Existing: `multimodal/ocr.py`, `rag/extractors.py`. Acceptance: scored representative printed/scanned corpus and safe limits.
2. **Vision/drawing workflow** — Priority High. Connect uploads through local vision-capable model with page/image provenance and drawing-specific evaluation. Existing: loader optional image input and document routes. New: multimodal service/contracts. Acceptance: local-only end-to-end image test with citations/uncertainty.

## Phase 5 — Local Knowledge Intelligence

1. **RAG governance** — Priority High. Validate tenant/department filters, index lifecycle, source citations, reindex/deletion consistency and retrieval quality. Existing: `rag/*`, document access routes. Acceptance: cross-user adversarial tests, reproducible benchmark, deletion removes vectors and metadata.
2. **Offline model provisioning** — Priority High. Package embedding model and tokenizer artifacts with checksums. Acceptance: clean air-gapped startup without network access.

## Phase 6 — Deliverable Generation

1. **PPTX support** — Priority Medium. Implement generator and wire it into `main.py` and agent format policy using existing `python-pptx`. Acceptance: valid downloadable deck, ownership checks, malformed-input and output tests.
2. **Artifact correctness** — Priority Medium. Validate DOCX/PDF/XLSX content, formula injection behavior, naming, size limits and lifecycle. Existing: `tools/document_generators/generators.py`, `services/document_generator.py`. Acceptance: generated files open in standard readers and are authorization-protected.

## Phase 7 — Enterprise Security

1. **Isolation and identity** — Priority Critical. Enforce network egress deny, strengthen production secret provisioning, evaluate enterprise identity/MFA, and replace subprocess trust assumptions with OS isolation. Existing: `settings.py`, Compose, auth and sandbox. New: hardened runtime profile/policies. Acceptance: documented threat model, egress test, sandbox escape/resource tests, complete RBAC matrix.
2. **Audit/privacy** — Priority High. Define immutable audit export, retention, encryption and secure deletion/backup policy. Acceptance: tamper, restore, retention and access tests.

## Phase 8 — Production Readiness

1. **Operations** — Priority High. Add metrics, tracing, alerting, capacity tests, readiness checks, backup/restore and upgrade/rollback. Existing: `/health`, logging, deployment files. Acceptance: measured SLO/load profile and successful restore drill.
2. **GPU target validation** — Priority High. Benchmark target mid-range GPU with model sizes, quantization, concurrency and context lengths. Acceptance: published latency/VRAM results and safe admission limits.
3. **Release/security supply chain** — Priority High. Build offline package mirror, dependency/model manifest, vulnerability review, signed image and SBOM. Acceptance: reproducible install from approved artifacts only.
