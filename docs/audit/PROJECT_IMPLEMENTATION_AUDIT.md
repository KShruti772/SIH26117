# Project Implementation Audit — SIH 26117

**Scope:** source inspection of the repository as present on 2026-12-23. No runtime tests were executed for this audit. This is not a runtime air-gap certification.

## Executive assessment

This is a substantial local-first prototype named AEGIS: a Next.js UI calls a FastAPI service, which persists identity, conversations, audit, approvals and document metadata in SQLite, uses a JSON model registry and local Ollama HTTP runtime, Chroma plus a local SentenceTransformer for retrieval, and provides OCR, sandbox and artifact generation services. Many flows have backend logic and dedicated tests. The code does not establish an air-gapped production deployment: Docker publishes the backend port, allows host-gateway access, and runtime network behavior/configuration must be verified on target infrastructure. No external cloud LLM integration was found in the inspected model loader, but repository-wide runtime verification remains outstanding.

## Components and flows

- Frontend: Next.js 16 / React 19, app-router pages and view components under `frontend/app` and `frontend/components`; API wrappers under `frontend/lib/api` use configured backend base URL and token handling. `frontend/AGENTS.md` contains Next-specific instructions; no frontend files were changed.
- API: `backend/app/main.py` constructs FastAPI, CORS and request-ID middleware; includes auth/departments routers and defines conversation, chat, document, RAG, approval, model, sandbox and health routes. Main chat execution is `_run_chat_impl` (line 816), called by `/chat` and `/chat/stream`.
- Auth: `backend/security/auth.py` uses bcrypt and PyJWT; `auth_router.py`, `dependencies.py`, `access_control.py` and `models.py` provide authentication and authorization. Many document and conversation routes enforce user ownership; inspect every route before production certification.
- Model runtime: `ModelRegistryManager` validates local JSON profile metadata; `ModelLoaderManager` invokes Ollama via `urllib` at configured `OLLAMA_BASE_URL`; `ModelRouter` chooses candidates using task/capability metadata. `registry.json` is configuration, not proof weights are installed or model quality verified. Dynamic discovery merges `/api/tags`; registration persistence/runtime lifecycle should be checked against registry routes.
- Agent: `backend/agents/controller/agent.py` and `source_grounding.py`, plus `context_manager.py`, implement controller/planning/execution, grounding and context. `AgentController` is wired in `main.py` with local RAG, sandbox, generators and approvals. This is application-level orchestration, not evidence of a general-purpose agent framework.
- RAG: `backend/rag/embeddings.py` loads local embedding model; `pipeline.py` creates `AegisRagService` with persistence path; `grounded_qa.py` combines retrieval and routed local generation. Document upload, reindex, query and ask routes are in `main.py`. Startup raises if local embedding model unavailable.
- OCR: `backend/multimodal/ocr.py` wraps pytesseract/Tesseract and PyMuPDF rendering. Presence of OCR is not handwriting or engineering drawing understanding. Model loader accepts optional image payloads, but a complete vision workflow depends on installed compatible model and route-to-image data flow.
- Sandbox: `backend/tools/code_sandbox/sandbox.py` uses subprocess execution and records executions/artifacts; `/sandbox/execute` is authenticated. Its name and tests do not prove OS-level isolation. Production needs container/OS policy enforcement and hostile-code validation.
- Generation: `backend/tools/document_generators/generators.py` provides DOCX/XLSX/PDF. PPTX dependency exists (`python-pptx`) but no generator is wired in `main.py` (`doc_generators` contains only docx/xlsx/pdf). `backend/services/document_generator.py` has additional report code.
- Persistence: SQLite via `backend/security/database.py` and conversation manager; Chroma persistence configured through settings. Deployment mounts `data/private`, `vectorstore`, and `outputs`.

## Feature status (source-inspected)

| Feature | Status | Evidence / limitation |
|---|---|---|
| Local authentication, JWT, bcrypt | PARTIALLY IMPLEMENTED | `security/auth.py`, `auth_router.py`; no enterprise identity integration verified. |
| RBAC / ownership checks | PARTIALLY IMPLEMENTED | `security/dependencies.py`, `access_control.py`, route checks; exhaustive negative-path runtime verification not performed. |
| Conversations / streaming chat | IMPLEMENTED BUT NOT VERIFIED | `main.py` conversation routes and `_run_chat_impl`; source and tests exist, tests not run here. |
| Local Ollama inference | IMPLEMENTED BUT NOT VERIFIED | `models/loaders/manager.py`; requires separate Ollama service and locally installed model. |
| Multiple model registry/routing | PARTIALLY IMPLEMENTED | registry/router and `/models/route`; runtime availability/capability declarations and selection quality need validation. |
| Dynamic model registration | PARTIALLY IMPLEMENTED | runtime discovery exists; metadata registry is JSON and update durability/administrative lifecycle requires route-level review. |
| Agent planning/tool execution/HITL | PARTIALLY IMPLEMENTED | controller, sandbox, approval service/routes; production safety and recovery not certified. |
| Document upload, access, versioning | IMPLEMENTED BUT NOT VERIFIED | `/documents/*` in `main.py`, access-control modules and tests. |
| Local RAG and grounded QA | IMPLEMENTED BUT NOT VERIFIED | `rag/*`, Chroma and sentence-transformers; model files and corpus behavior required. |
| OCR of scanned PDFs/images | PARTIALLY IMPLEMENTED | Tesseract + PyMuPDF; handwriting/layout/drawing semantics not established. |
| Image/vision inference | PARTIALLY IMPLEMENTED | loader supports images; end-to-end UI/API workflow and actual vision model availability not proven. |
| Sandbox code execution | PARTIALLY IMPLEMENTED | subprocess service; no demonstrated OS/container boundary from source evidence reviewed. |
| DOCX/PDF/XLSX generation | IMPLEMENTED BUT NOT VERIFIED | generator classes wired; no tests executed. |
| PPTX generation | NOT IMPLEMENTED | dependency listed, no wired generator found. |
| Air-gap / outbound prevention | NOT VERIFIED | setting `ALLOW_EXTERNAL_APIS=False` alone is not network enforcement; deployment and runtime need egress tests. |
| Audit trail | PARTIALLY IMPLEMENTED | `security/audit.py`, DB and verification endpoints/tests; tamper resistance and operational retention require review. |
| Observability | PARTIALLY IMPLEMENTED | Python logging, request IDs, audit, `/health`; no metrics/tracing stack observed. |
| Mid-range GPU support | NOT VERIFIED | registry contains resource estimates; no benchmark or hardware validation. |

## Reliability/testing evidence

Backend has many `backend/tests/test_*.py` files; frontend uses Node test runner via `frontend/package.json`. Tests cover authentication, routing, RAG, OCR, sandbox, approvals, audit, document access and other behaviors by filename. Their existence is not pass evidence. The audit did not execute tests. Manual acceptance scripts exist and are not automated CI proof. Recommended next step: run backend suite in an isolated disposable environment with required local models/services, then frontend test/lint/build, recording exact environment and outcomes.

## Principal technical risks

1. Sovereignty is a deployment property: enforce host/container egress deny, verify DNS/socket traffic and software update/telemetry behavior, and document exceptions. `ALLOW_EXTERNAL_APIS` is not itself a firewall.
2. `SECRET_KEY` defaults to `CHANGE_ME` outside production; production startup rejects it, but development deployments remain weak if exposed. Set secrets through protected deployment secret management.
3. Subprocess sandbox must be treated as arbitrary code execution until OS-level isolation, resource limits, filesystem/network policy and privilege separation are demonstrated.
4. Startup eagerly initializes embedding/RAG services, creating availability and cold-start coupling to model files.
5. SQLite and local filesystem persistence simplify a single-node prototype but constrain concurrency, HA, backup/restore and large-corpus operations.
6. PPTX is not implemented despite dependency presence; handwritten OCR, drawing interpretation, robust multimodal ingestion and GPU benchmarks remain unverified/missing.
7. Settings include broad development CORS origins; production origin policy and deployment binding must be explicitly set.
8. Dependency lock/version provenance, offline installation, CVE review and model artifact checksums/signatures are not evidenced by the inspected manifests.

## Current architecture

See `CURRENT_ARCHITECTURE.md` for Mermaid diagrams and flow details. Coverage and security evidence are separated in their dedicated reports.
