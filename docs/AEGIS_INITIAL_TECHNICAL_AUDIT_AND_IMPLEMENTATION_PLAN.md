# AEGIS_INITIAL_TECHNICAL_AUDIT_AND_IMPLEMENTATION_PLAN

> Delivered in chat rather than written to the repository, per the instruction not to modify files. No tests or runtime services were executed; “working” below means code-backed and runtime-unverified.

## 1. Executive Summary

AEGIS is substantially beyond a mock prototype. The repository contains a FastAPI backend, authenticated Next.js workspace, local Ollama integration, persistent Chroma RAG, local OCR, agent planning/execution, approvals, audit logging, document lifecycle controls, and a subprocess-backed code runner.

The strongest implemented concept is a controlled local workflow:

`authenticated user → agent plan → local model/tool/RAG execution → evidence/verification → HITL approval → artifact/audit`

The largest risks are not missing UI—they are control-boundary gaps:

1. The code runner is not a strong security sandbox.
2. Application code does not prove network isolation or zero egress.
3. Adaptive “multimodal vision recovery” currently creates a descriptive placeholder chunk rather than performing vision inference.
4. Some verification paths are shallow; invalid generated Python can be treated as a pass.
5. UI “secure” status indicators and policy switches are partly presentation-only.
6. Tests exist but were not run in this audit, so current operational readiness is unverified.

Recommended direction: retain the current modular-monolith architecture, harden the execution/security boundary, complete a small number of evidence-to-artifact vertical slices, and demonstrate sovereignty with infrastructure evidence—not claims in the UI or README.

---

## 2. Problem Statement Understanding

PS 26117 requires an on-premise, confidential industrial AI workbench—not merely a chatbot. A credible SIH implementation must demonstrate:

- Local/open-weight model inference.
- Local document, image, PDF, OCR, and knowledge processing.
- Agentic planning and controlled tool use.
- Evidence-grounded outputs with abstention on missing/conflicting evidence.
- Risk-adaptive human approval.
- Real generated deliverables.
- Auditability and provenance.
- A credible basis for “data does not leave the organization.”

AEGIS’s defining proposition should remain:

> **Evidence-gated, risk-adaptive, locally executed industrial workflows that produce traceable artifacts.**

---

## 3. AEGIS Product Definition

AEGIS is best framed as a **controlled evidence-to-action workbench**:

| Control | Meaning |
|---|---|
| Evidence-gated AI | Retrieve, extract, validate, and reconcile evidence before making consequential conclusions. |
| Risk-adaptive autonomy | Let low-risk work proceed automatically; pause high-risk actions for authorized review. |
| Evidence-to-artifact traceability | Persist the chain from source document through evidence, model/tool runs, verification, approval, and output artifact. |
| Sovereign execution | Keep inference, storage, OCR, retrieval, tools, and generated artifacts within a controlled local environment. |

This is stronger and more defensible than describing the product as “a local chatbot with RAG.”

---

## 4. Current Repository Overview

### FOUND IN CODE

- **Frontend:** Next.js, React, TypeScript, Ant Design.
- **Backend:** FastAPI and Python.
- **Auth/security:** JWT, bcrypt, token revocation, RBAC dependencies, document/artifact ACL checks.
- **Local model integration:** Ollama model discovery and generation.
- **Knowledge layer:** local embeddings plus persistent Chroma vector storage.
- **Document processing:** PDF/image OCR and document ingestion paths.
- **Agent layer:** deterministic task planning, model routing, tool execution, re-planning, verification, approval resumption.
- **Audit:** SQLite-backed, HMAC-chain audit events.
- **Artifact/document lifecycle:** upload, indexing, versioning, access requests, downloads, and generated-artifact handling.

### Repository-state caution

The worktree contains uncommitted modifications and untracked evidence-verification modules/tests. These represent current implementation work, not necessarily a stable baseline. `git diff --check` identified trailing-whitespace/EOF formatting issues in several modified backend files; none were changed during this audit.

### Important audit constraint

Documentation and implementation-status files make strong claims. They are not treated as proof unless a corresponding code path was found. No runtime execution was performed.

---

## 5. Current Architecture

```text
Next.js frontend
  ├─ Login/session state
  ├─ Chat + live execution display
  ├─ Documents / knowledge / approvals / sandbox views
  └─ API clients with bearer token

FastAPI application
  ├─ Authentication and RBAC dependencies
  ├─ Chat, documents, RAG, model, sandbox, approval APIs
  ├─ AgentController
  │   ├─ Deterministic planner
  │   ├─ Model router
  │   ├─ RAG / OCR / vision / code / docgen executors
  │   ├─ Verifier and bounded replanning
  │   └─ Human approval pause/resume
  ├─ SQLite persistence
  ├─ Persistent Chroma knowledge base
  ├─ Local Ollama runtime
  ├─ Local Tesseract OCR
  └─ Audit/provenance-related records
```

### Architectural assessment

**FOUND IN CODE:** A modular monolith is already the practical architecture.

**RECOMMENDED:** Keep it that way for the hackathon. Do not split into microservices or create an agent swarm. Use one orchestrator with explicit planner, executor, verifier, and approval boundaries.

---

## 6. Actual End-to-End Data Flow

| Stage | Implementation | Input → Output | Next component | Execution / failure behavior |
|---|---|---|---|---|
| Login | `frontend/app/login/page.tsx:9-30`; auth provider | Credentials → session/token state | API client | Client-side async request; invalid credentials are rejected by backend. |
| Authenticated API call | `frontend/lib/api/client.ts:43-172` | Request + bearer token → JSON/error | FastAPI | Async browser request; handles timeout and `401`. |
| Token validation | `backend/security/dependencies.py:12-115` | Bearer token → current authenticated user | Protected endpoint | JWT/revocation/role lookup; `401` or `403` on failure. |
| Chat request | `backend/app/main.py:899-1085` | Message, conversation context, user → response payload | `AgentController.run()` | Async endpoint; persists/audits request and response. |
| Streaming chat | `backend/app/main.py:1102-1132`; `frontend/lib/api/chat.ts:161-405` | Chat request → server-sent execution events | Live execution UI | Async SSE path; frontend renders events. |
| Plan creation | `backend/agents/controller/agent.py:929+` | User task/context → ordered plan steps | Model router/executor | Deterministic heuristics/categories; not an unconstrained autonomous planner. |
| Model routing | `backend/models/router/router.py:134-506` | Capability/task → model profile | Local model loader | Deterministic. Registry metadata may appear available without proving runtime availability. |
| Local inference | `backend/agents/controller/agent.py:1343-1413`; `backend/models/loaders/manager.py:64-480` | Prompt/images → local-model text | Step verification or next step | Async wrapper around local Ollama calls; model/runtime failures propagate into step failure/replan behavior. |
| RAG retrieval | `backend/rag/pipeline.py:562-1272` | Query + authorized user/doc scope → chunks/citations | Evidence validation/synthesis | Access-filtered retrieval; no chunks should lead to an evidence-unavailable response. |
| Evidence validation | `backend/rag/evidence_validator.py:661-730` | Retrieved chunks → sufficient/partial/conflicting/unavailable report | Analysis or abstention/recovery | Code-backed; module is currently untracked. |
| Adaptive recovery | `backend/rag/evidence_validator.py:769+` | Insufficient evidence → OCR/layout/page recovery chunks | Re-validation | Bounded attempts; vision recovery is partly simulated. |
| Vision/OCR | `backend/multimodal/ocr.py:30+`; `backend/agents/controller/agent.py:2826-2875` | File/image/PDF page → OCR or local vision output | Evidence/answer | OCR is local; vision attaches image data, but PDF handling uses only first page in reviewed path. |
| Sandbox execution | `backend/tools/code_sandbox/sandbox.py:66-786` | Code → stdout/stderr/exit code | Step verification | Uses subprocess, timeout, AST filtering; not container/microVM isolation. |
| Document generation | `backend/agents/controller/agent.py` document branch; `backend/services/document_generator.py` | Draft/content + target format → artifact metadata/path | Artifact verification/audit | Artifact path and size are recorded; format matrix needs runtime verification. |
| Approval gate | `backend/app/main.py:2498-2851`; `backend/services/approval_service.py`; `AgentController.resume_execution():4037+` | Pending action + reviewer decision → resumed/rejected run | Artifact/delivery | Validates approval, plan/conversation binding, role and idempotency. |
| Audit | `backend/security/audit.py:451-692` | Sanitized event metadata → HMAC-chained audit entry | Audit/history UI | Audit failures are caught/logged rather than universally failing closed. |

### Actual document flow

```text
DocumentsView
  → frontend/lib/api/rag.ts
  → FastAPI document/upload/index routes
  → local extraction/chunking/embedding
  → persistent Chroma index
  → ACL-filtered retrieval
  → citations/evidence report
  → analysis/report/artifact flow
```

### NOT IMPLEMENTED AS A VERIFIED FLOW

- Infrastructure firewall/network-enforcement validation.
- Strong isolated execution runtime for arbitrary code.
- Full multipage visual/P&ID analysis pipeline.
- Verified PPTX generation.
- Production backup/disaster-recovery workflow.
- Live security posture telemetry behind all frontend status labels.

---

## 7. Implemented vs Missing Features

| Component | Required by PS | Present? | Actually Working? | Evidence in Code | Quality | Missing Work | Priority |
|---|---|---:|---|---|---|---|---|
| 1. Frontend | Yes | Yes | Runtime unverified | `frontend/app/page.tsx` | Medium | Browser validation, live status | High |
| 2. Backend | Yes | Yes | Runtime unverified | `backend/app/main.py` | Medium | Integration baseline | High |
| 3. Authentication | Yes | Yes | Code-backed | `security/auth.py` | Medium | Production cookies/SSO | High |
| 4. RBAC | Yes | Yes | Code-backed | `security/dependencies.py` | Medium | Permission review tests | High |
| 5. Policy engine | Yes | Partial | Partial | ACL/approval logic | Low-Medium | Central declarative policy | Medium |
| 6. User/task management | Yes | Partial | Partial | conversations/plans/approvals | Medium | Task lifecycle/dashboard | Medium |
| 7. Agent orchestrator | Yes | Yes | Code-backed | `AgentController.run()` | Medium | Runtime reliability metrics | High |
| 8. Task planner | Yes | Yes | Code-backed | `_create_plan()` | Medium | Explicit task schemas | Medium |
| 9. Model registry | Yes | Partial | Partial | router/loader metadata | Medium | Approved model inventory/versioning | High |
| 10. Model routing | Yes | Yes | Code-backed | `router.py` | Medium | Real availability/VRAM input | High |
| 11. Local model execution | Yes | Yes | Code-backed | Ollama manager | Medium | Runtime proof/failure tests | High |
| 12. Model lifecycle/loading | Yes | Partial | Partial | loader lock/lifecycle | Medium | GPU scheduling/load policies | Medium |
| 13. Multimodal processing | Yes | Partial | Partial | agent vision branch | Low-Medium | Multi-page/region provenance | High |
| 14. OCR | Yes | Yes | Code-backed | `multimodal/ocr.py` | Medium | Confidence/quality metrics | High |
| 15. Vision processing | Yes | Partial | Partial | image-to-local-model flow | Low-Medium | Real recovery inference | High |
| 16. PDF processing | Yes | Yes | Code-backed | OCR/PyMuPDF/RAG paths | Medium | Scanned/table coverage tests | High |
| 17. P&ID/image processing | Yes | Partial | Partial | generic image/vision support | Low | P&ID-specific extraction | Medium |
| 18. Private knowledge base | Yes | Yes | Code-backed | Chroma pipeline | Medium | Backup/access monitoring | High |
| 19. RAG | Yes | Yes | Code-backed | `rag/pipeline.py` | Medium | Retrieval evaluation | High |
| 20. Document ingestion | Yes | Yes | Code-backed | pipeline/extractors | Medium | Malicious-file handling | High |
| 21. Embeddings | Yes | Yes | Runtime unverified | local embedding adapter | Medium | Model/version validation | High |
| 22. Vector database | Yes | Yes | Code-backed | persistent Chroma | Medium | Production scale choice | Medium |
| 23. Document versioning | Yes | Yes | Code-backed | document routes/version UI | Medium | Version lineage tests | High |
| 24. Evidence extraction | Yes | Yes | Code-backed | `evidence_validator.py` | Medium | More document/table patterns | High |
| 25. Evidence validation | Yes | Yes | Code-backed | validator | Medium | Adversarial test suite | High |
| 26. Sufficiency checking | Yes | Yes | Code-backed | evidence states | Medium | Task-specific requirements | High |
| 27. Conflict handling | Yes | Yes | Code-backed | conflict state | Medium | Reconciliation workflow | High |
| 28. Re-extraction | Yes | Partial | Partial | recovery manager | Low-Medium | Real vision/table recovery | High |
| 29. Reconciliation | Yes | Partial | Partial | conflict detection | Low | Human/source resolution process | Medium |
| 30. Abstention | Yes | Partial | Partial | truthful evidence messages | Medium | Enforce across all artifacts | High |
| 31. Risk assessment | Yes | Partial | Partial | safety/approval logic | Low-Medium | Formal risk taxonomy | High |
| 32. Risk-adaptive autonomy | Yes | Partial | Partial | HITL controls | Medium | Central policy matrix | High |
| 33. Human review | Yes | Yes | Code-backed | approvals/resume paths | Medium | Reviewer rationale/SLA metrics | High |
| 34. Controlled tools | Yes | Partial | Partial | tool branches | Medium | Tool allowlists/capabilities | High |
| 35. Sandbox | Yes | Partial | Partial | subprocess sandbox | Low | Container/microVM isolation | Critical |
| 36. Code execution | Yes | Yes | Code-backed | sandbox executor | Medium | Stronger validation | High |
| 37. Spreadsheet operations | Yes | Partial | Unverified | document-generation paths | Low-Medium | Confirm real XLSX operations | Medium |
| 38. Document generation | Yes | Yes | Runtime unverified | generator service/agent branch | Medium | Format-specific validation | High |
| 39. Artifact verification | Yes | Partial | Partial | `_verify_step()` | Low-Medium | Content/format/evidence checks | High |
| 40. Provenance | Yes | Partial | Partial | audit/artifact metadata | Medium | Explicit lineage entities | High |
| 41. Audit trail | Yes | Yes | Code-backed | `audit.py` | Medium | Fail-closed policy/monitoring | High |
| 42. Artifact versioning | Yes | Partial | Partial | document lifecycle | Medium | Generated-artifact lineage | High |
| 43. Backup/recovery | Yes | No verified implementation | No | No verified workflow found | Low | Backups/restore exercises | Medium |
| 44. Network isolation | Yes | No app-level proof | No | Local model configuration only | Low | Firewall/segmentation evidence | Critical |
| 45. Egress control | Yes | No verified implementation | No | No enforced network policy found | Low | Default-deny egress | Critical |
| 46. External API blocking | Yes | Partial | Partial | Local Ollama path | Low-Medium | OS/network-level blocking | Critical |
| 47. Security monitoring | Yes | Partial | Partial | audit logs/UI | Low-Medium | Alerts, operational monitoring | Medium |
| 48. Logging | Yes | Yes | Code-backed | application/audit logs | Medium | Centralized retention/alerts | Medium |
| 49. Deployment | Yes | Partial | Unverified | docs/config claims | Low-Medium | Reproducible local deployment | High |
| 50. Testing | Yes | Yes | Unverified | backend/frontend tests | Medium | Execute, measure, gate CI | Critical |
| 51. Evaluation | Yes | No formal suite | No | tests ≠ evaluation | Low | Dataset/baseline/metrics | High |
| 52. Demo workflow | Yes | Partial | Unverified | paths support it | Medium | Rehearsed end-to-end evidence | Critical |

---

## 8. Real vs Mocked Components

## What Looks Real vs What Is Currently Simulated

### Real/code-backed

- JWT authentication, bcrypt hashing, revocation checks.
- Database-current role lookup and protected endpoints.
- Local Ollama model discovery/generation calls.
- Persistent Chroma ingestion and retrieval.
- Local OCR through Tesseract.
- Real subprocess invocation for Python scripts.
- Document access requests, approvals, and execution resumption.
- HMAC-chained audit records.
- Document version UI/API paths.
- Actual frontend API clients for chat, documents, RAG, approvals, and sandbox execution.

### Partly real or weakly implemented

- **Vision:** actual image/PDF-page attachment to local model exists, but only the first PDF page is handled in the reviewed path.
- **Artifact verification:** existence, size, status, and some step checks exist; semantic artifact correctness is not established.
- **Generated code verification:** syntax parse failure can still return `"PASS (Generated code present)"` in `backend/agents/controller/agent.py:3054-3066`.
- **Model routing:** deterministic selection exists, but registry metadata can be treated as installed even without runtime discovery.
- **Sandbox:** real subprocess execution, but not a security-grade isolation boundary.
- **Audit:** integrity chaining exists, but write errors may be logged rather than causing operation failure.

### Simulated, static, or unsuitable as proof

- `AdaptiveRecoveryManager` multimodal recovery adds descriptive text such as a completed visual evaluation rather than calling a vision model: `backend/rag/evidence_validator.py:975-987`.
- `backend/scripts/generate_demo_artifacts.py` uses mock/demo content.
- `MockEmbeddingModel` exists in `backend/rag/embeddings.py`; it should remain test-only.
- Dashboard security labels are static presentation: `frontend/components/views/DashboardView.tsx:40-297`.
- Some Settings security-policy/node toggles are informational/static.
- Sandbox presets are static examples, although execution API calls are real.
- Some HistoryView sections are in-memory rather than authoritative historical records.
- `"EXE-SOV-NODE"` in `LiveExecutionPanel` is a display fallback, not proof of a live execution node.
- README/status claims and historical test counts are documentation claims, not fresh runtime evidence.

### No fake-auth or fake-RAG conclusion found

The repository does **not** appear to be only a mocked UI. Authentication, RAG persistence, model integration, and several workflow APIs have substantive implementations.

---

## 9. Technology Stack Assessment

| Area | Current assessment | Recommendation |
|---|---|---|
| Next.js/React | Suitable for operator workbench UI | Retain. Replace static posture indicators with live API state. |
| FastAPI | Suitable for hackathon modular monolith | Retain. Make blocking OCR/sandbox work explicit workers if needed. |
| SQLite | Suitable for single-machine demo | Retain for MVP; migrate only if concurrent production needs demand it. |
| Chroma | Suitable for local prototype RAG | Retain for MVP. Evaluate pgvector/Qdrant only after measured scale needs. |
| Ollama | Suitable workstation local-runtime integration | Good prototype choice. Add approved-model manifests and health checks. |
| Tesseract/PyMuPDF | Suitable for local OCR/PDF MVP | Retain. Add quality/coverage metrics and fallback controls. |
| Subprocess runner | Useful execution prototype | Replace or contain before consequential/untrusted code demo. |
| JWT in browser storage | Acceptable prototype compromise only | Move to Secure/HttpOnly/SameSite cookies for production. |
| HMAC audit chain | Strong prototype provenance primitive | Retain; harden write/failure, key management, and verification. |

---

## 10. Hardware/Compute Assessment

### Hackathon-realistic target

| Resource | Minimum practical | Recommended |
|---|---:|---:|
| System RAM | 16 GB | 32 GB |
| GPU VRAM | 8 GB | 12–16 GB |
| Disk | 100 GB SSD | 250+ GB SSD |
| CPU | 6 cores | 8+ cores |
| GPU use | Sequential model use | Sequential model use with explicit loading |

### Feasible locally

| Capability | Feasibility | Practical implementation |
|---|---|---|
| OCR | High on CPU | Tesseract/PyMuPDF. |
| RAG | High on CPU/GPU | Local embeddings plus Chroma. |
| 3–4B routing/extraction model | High on 8–12 GB GPU | Quantized local model. |
| 7–9B grounded synthesis model | Practical on 12–16 GB GPU | Quantized, sequential use. |
| Small vision model | Practical on 12–16 GB GPU | Limit page count/resolution. |
| Deterministic calculations | High on CPU | Python calculator/validated rules. |
| DOCX/XLSX/PDF output | High on CPU | Python generation libraries. |
| 70B-scale models | Poor hackathon fit | Do not target. |
| Multi-model concurrent serving | Limited | Queue/load one model at a time. |
| Production air-gap | Infrastructure task | Requires network controls, not more GPU. |

---

## 11. Model Strategy

### Recommended local model tiers

| Tier | Purpose | Hardware approach |
|---|---|---|
| Embedding model | Chunk/search embedding | Small local embedding model, CPU/GPU. |
| Router/extractor | Classification, extraction, constrained plans | 3–4B quantized model or deterministic rules. |
| Synthesis model | Grounded answer/draft generation | 7–9B quantized text model. |
| Vision model | Image/PDF-page visual understanding | Small local vision-language model, loaded on demand. |
| Code model | Code generation/review | Local code-capable 7B-class model. |
| Deterministic tools | Math, unit conversion, document generation | Python tools, not an LLM. |

### Model governance requirements

- Approved model name, version, checksum, license, owner, and capability.
- Explicit local runtime health check.
- Maximum context and VRAM estimate.
- Access policy: who can invoke code/vision/high-risk models.
- Audit record for each model invocation.
- No model should be treated as available merely because metadata exists.

---

## 12. Model Routing Design

### Recommended routing inputs

- Task category and requested capability.
- Input modality and file type.
- User role and requested action.
- Evidence quality/state.
- Risk classification.
- Model runtime health.
- Available VRAM and expected context size.
- Tool requirement and latency budget.

### Example routing table

| Task | Input | Required capability | Model/tool | Reason |
|---|---|---|---|---|
| Search SOP | Text query | Retrieval | Local embeddings + Chroma | Deterministic retrieval first. |
| Extract inspection values | PDF/image | OCR/table extraction | Tesseract + layout/PDF extraction | Avoid using LLM where deterministic extraction suffices. |
| Analyze drawing | P&ID/image | Vision | Local VLM | Visual labels/layout require visual input. |
| Compare measured vs limit | Structured values | Deterministic calculation | Python validator | Reliable arithmetic and units. |
| Draft grounded report | Evidence package | Text synthesis | Local 7–9B model | Must receive citations/evidence state. |
| Generate code | User request | Code generation | Local code model | Follow with sandbox/test. |
| Execute code | Script | Controlled execution | Isolated runner | Never use model output as trusted execution. |
| Generate DOCX/XLSX/PDF | Verified data | Artifact creation | Local generator | Deterministic templates and metadata. |

### Current-vs-required gap

`backend/models/router/router.py:134-506` is a good deterministic foundation. It should next route based on verified runtime availability, resource limits, risk policy, and evidence state—not only task labels/capability metadata.

---

## 13. Multimodal Processing Design

### Current state

- Local OCR exists.
- Image bytes can be passed to a local model.
- PDFs can be rasterized, but reviewed vision logic only uses the first page.
- Recovery includes OCR/layout strategies.
- “Multimodal vision recovery” is presently a placeholder marker, not actual extraction.

### Recommended pipeline

```text
Upload
  → malware/file-type/size validation
  → document classification
  → native text extraction
  → OCR only where needed
  → page/table/image-region evidence objects
  → quality/confidence assessment
  → visual model only for selected relevant pages
  → evidence validation
```

### P&ID scope for MVP

Do not promise full symbolic P&ID interpretation. Demonstrate:

- Image upload.
- Local OCR/vision analysis of tags/labels.
- Evidence linked to page/image.
- Explicit uncertainty where symbols or labels are unreadable.
- Human review for operational conclusions.

---

## 14. RAG/Knowledge Architecture

### FOUND IN CODE

- Persistent Chroma index and local embedding adapter: `backend/rag/pipeline.py:32-43`, `:360-407`.
- Ingestion, versioning, chunking, index reuse, and search: `backend/rag/pipeline.py:562-1272`.
- Candidate document IDs are authorization-filtered before retrieval.

### Recommended RAG lifecycle

```text
Document
  → DocumentVersion
  → extracted page/chunk
  → embedding
  → authorized index
  → retrieval result
  → EvidenceItem
  → EvidenceValidationReport
  → grounded synthesis or abstention
```

### Required upgrades

- Retrieval benchmark set.
- Query-level authorization tests.
- Citation-to-page integrity tests.
- Page/region coordinates for visual evidence.
- Re-index/version invalidation policy.
- Explicit handling for stale or superseded documents.

---

## 15. Agent Architecture

### Recommendation: one orchestrator, specialized controlled capabilities

```text
Planner
  → policy/risk check
  → model/tool router
  → executor
  → evidence/artifact verifier
  → bounded replan or abstain
  → HITL gate where required
```

### Why not a multi-agent mesh?

| Option | Assessment |
|---|---|
| Single chatbot | Too weak; cannot reliably control tools/evidence. |
| Multi-agent swarm | Too complex, difficult to audit, costly, and unnecessary for SIH. |
| Planner/executor/verifier orchestration | Best balance of reliability, explainability, implementation time, and security. |

`AgentController.run():3420+` is aligned with this recommended pattern.

---

## 16. Evidence-Gated AI Design

### Evidence object

Each evidence item should include:

```text
evidence_id
task_id
source_document_id
document_version
source_filename
page_number
image_region / table_cell reference
raw_extracted_text
normalized_value and unit
extraction_method
extraction_confidence
retrieval_score
timestamp
hash/reference to original source
conflict_group
authorization scope
```

### Required state machine

```text
EVIDENCE_SUFFICIENT
EVIDENCE_PARTIAL
EVIDENCE_UNAVAILABLE
EVIDENCE_CONFLICTING
```

### Current implementation

`backend/rag/evidence_validator.py:661-730` implements these core evidence states. The new verifier also checks arithmetic, units, unsupported compliance assertions, source version, citations, and unsafe approval claims in `backend/rag/analysis_verifier.py:497-738`.

### Required enforcement rule

No consequential statement, approval recommendation, or artifact should be generated as “compliant” unless:

1. Required measurements and limits exist.
2. Units are compatible.
3. Versions and citations are authorized.
4. Conflicts are absent or explicitly resolved.
5. The risk policy allows the action.
6. Any required human approval is complete.

---

## 17. Risk-Adaptive Autonomy Design

### Recommended risk levels

| Risk | Examples | System behavior |
|---|---|---|
| Low | Summarization, document search | Auto-execute; record audit. |
| Moderate | Draft report, non-destructive calculation | Verify evidence; request reviewer if uncertain. |
| High | Approval recommendation, safety/compliance conclusion | Mandatory evidence gate and human approval. |
| Critical | Operational instruction, external delivery, privileged access | Do not autonomously execute; require authorized explicit approval. |

### Current state

HITL approval and guarded resumption are substantive. A central, task-to-risk policy matrix is still needed so risk decisions are not spread across planner heuristics and individual tool branches.

---

## 18. Evidence-to-Artifact Traceability

### Required chain

```text
Source document/version
  → evidence items
  → retrieval/extraction run
  → analysis/model run
  → deterministic tool results
  → verification result
  → approval decision
  → artifact version
  → audit events
```

### Recommended core entities

| Entity | Purpose |
|---|---|
| `Document` | Stable logical document identity. |
| `DocumentVersion` | Immutable source revision/hash/status. |
| `EvidenceItem` | Page/region-level support for a claim. |
| `Task` | User intent, risk level, lifecycle. |
| `Plan` / `PlanStep` | Intended and completed agent work. |
| `ModelRun` | Model/version, prompt hash, timings, output reference. |
| `ToolRun` | Tool inputs, environment profile, status/output hash. |
| `Verification` | Evidence, arithmetic, artifact, and policy results. |
| `Approval` | Reviewer, decision, reason, binding, timestamp. |
| `Artifact` / `ArtifactVersion` | Output path/hash/format/lineage. |
| `AuditEvent` | Tamper-evident operational record. |

### Current state

Audit and artifact metadata exist, but the full relationship model should be made explicit in persistence rather than reconstructed only from logs and in-memory state.

---

## 19. Security Architecture

### Application-level controls

**FOUND IN CODE**

- JWT and bcrypt: `backend/security/auth.py:10-111`.
- Token revocation and current-user validation.
- Role checks: `backend/security/dependencies.py:12-115`.
- Document/generated-artifact ACL logic: `backend/security/access_control.py:102-395`.
- Approval binding, replay/idempotency checks: `AgentController.resume_execution():4037+`.
- Sanitized/bounded audit metadata and HMAC-linked audit records: `backend/security/audit.py:451-692`.
- Client markdown disables raw HTML and restricts links: `frontend/components/ui/SafeMarkdown.tsx:12-68`.

### Security issues to resolve

1. **Sandbox isolation is insufficient.** AST filtering, environment scrubbing, timeouts, and socket monkey-patching do not equal OS isolation.
2. **Egress is not enforced by application code.** Local Ollama usage does not prevent other code/processes from reaching the internet.
3. **Audit behavior may fail open.** Logging an audit write failure may be appropriate for low-risk telemetry, but not for high-risk approvals/artifacts.
4. **Generated artifact ACL branch requires focused review.** Validate organization-level permissions in `backend/security/access_control.py` around the generated-document logic.
5. **Token browser storage is production-risky.** `frontend/lib/security/token.ts:14-47` uses session/local storage as an MVP compromise.

### Infrastructure/network-level controls required

```text
Dedicated service account
  + default-deny outbound firewall
  + no public DNS route or controlled internal DNS
  + network segmentation/VLAN
  + local artifact/model mirror
  + signed/offline model imports
  + restricted mounted directories
  + container/microVM execution runner
  + centralized host/network audit logs
```

### How to prove “no confidential data leaves the organization”

Application configuration alone cannot prove this. Demonstrate:

1. The workstation has no default outbound route, or firewall denies all external egress.
2. DNS/proxy logs show no external model/API destinations.
3. Packet capture during OCR/RAG/model/tool runs shows only localhost/internal addresses.
4. Ollama/model endpoint is local/internal.
5. Source documents and artifacts remain in approved local paths.
6. Deliberate outbound connection tests are blocked and logged.
7. Evidence is retained as screenshots/logs for judges.

---

## 20. Deployment Architecture

### Hackathon MVP

```text
Single secured workstation or local LAN host
  ├─ Next.js frontend
  ├─ FastAPI backend
  ├─ SQLite
  ├─ Chroma persistent volume
  ├─ Ollama/local models
  ├─ Tesseract/PDF tools
  ├─ isolated code-runner service/container
  └─ local artifact/document storage
```

### Production AEGIS

```text
Internal reverse proxy / SSO
  ├─ Web application
  ├─ API/orchestrator service
  ├─ isolated tool-runner pool
  ├─ local inference gateway/GPU scheduler
  ├─ relational metadata database
  ├─ vector store
  ├─ object/document storage
  ├─ audit log store / monitoring
  └─ backup and disaster-recovery environment
```

### Separation of concerns

- **Implement now:** local workflow, approvals, evidence gates, basic provenance, reproducible deployment, isolated runner.
- **Design for later:** HA, multi-site DR, enterprise SSO, GPU scheduling cluster, full SIEM integration, large-scale storage.

---

## 21. Failure Handling

| Failure | Detect | Contain | Recover/replan | Final behavior |
|---|---|---|---|---|
| OCR failure | Empty/low-quality text | Do not fabricate evidence | Page OCR/layout/vision retry | Abstain or request clearer source. |
| Missing evidence | Validator state | Block compliance claim | Retrieve/re-extract | State comparison cannot be performed. |
| Conflicting evidence | Validator conflict set | Block conclusion | Show cited conflict/reviewer choice | Human reconciliation required. |
| Vision failure | No image/invalid model output | Do not add placeholder evidence | Retry selected page/model | Mark visual analysis unavailable. |
| Model unavailable | Runtime health check | Do not route blindly | Alternate approved local model | Fail clearly; no cloud fallback. |
| Insufficient VRAM | Runtime/resource check | Avoid OOM cascade | Load smaller model/queue | Defer/abstain. |
| Tool failure | Exit status/timeout | Bound output/process | Bounded retry/replan | Explain failed tool step. |
| Sandbox violation | Policy/process monitor | Kill isolated runner | Preserve forensic audit | Block task, alert reviewer. |
| Code test failure | Test results | Do not release as verified | Ask model to repair within limit | Deliver as unverified or reject. |
| Prompt injection in source | Sanitization/verification | Treat as untrusted content | Exclude/flag offending span | Continue only with safe evidence. |
| Unauthorized tool request | RBAC/policy | Do not invoke tool | Request appropriate role/approval | `403`/approval required. |
| Network violation | Firewall/host telemetry | Block connection | Preserve event | Fail closed for confidential workflow. |
| Artifact verification failure | Format/content/evidence check | Do not deliver | Regenerate or hold review | Mark artifact rejected. |

---

## 22. MVP Scope

### Demo 1 — Multimodal industrial evidence workflow

```text
Inspection PDF + inspection image + SOP
  → local extraction/OCR
  → authorized RAG
  → evidence object creation
  → deterministic measurement-vs-limit check
  → grounded report draft
  → human approval if high risk
  → DOCX/PDF artifact
  → provenance/audit display
```

Required proof:

- At least one supported measurement/limit pair.
- One missing/conflicting-evidence scenario that correctly abstains.
- One approval-required scenario.
- Citations linked to source pages.
- Local-only runtime/network evidence.

### Demo 2 — Controlled coding workflow

```text
Coding request
  → local code model
  → policy check
  → isolated runner
  → tests
  → verifier
  → code/result artifact
  → audit
```

Required proof:

- Successful bounded code task.
- Failed test case that is not marked verified.
- Blocked prohibited operation/network attempt.

### Demo 3 — Sovereignty proof

Show:

- Local model list/runtime endpoint.
- Local document/index/artifact paths.
- Firewall/default-deny configuration.
- Network logs or packet capture during workflow.
- Audit trail linking model/tool/artifact operations.

---

## 23. Production Scope

Production should add:

- OIDC/enterprise SSO.
- Secure HttpOnly session cookies.
- Central policy engine.
- Container/microVM code runners.
- Per-tenant/department encryption and storage controls.
- Approved model registry with artifact signing.
- GPU quota/scheduler.
- PostgreSQL/object storage/vector store where scale warrants it.
- Backup/restore testing.
- SIEM/alerting.
- Disaster recovery and retention policies.
- Formal evaluation and red-team regression suite.

Do not claim these are implemented today.

---

## 24. Evaluation Framework

### Evidence metrics

| Metric | Definition |
|---|---|
| Extraction success rate | Correctly extracted required fields / available ground-truth fields. |
| Evidence detection rate | Correct evidence items found / all relevant evidence items. |
| Citation accuracy | Claims with valid source/page/version support / evaluated claims. |
| Conflict detection recall | Detected conflicting cases / known conflicts. |
| Appropriate abstention rate | Insufficient/conflicting cases where system abstains / all such cases. |

### Reliability metrics

| Metric | Definition |
|---|---|
| Grounded answer rate | Outputs wholly supported by evidence / sampled outputs. |
| Unsupported conclusion rate | Unsupported claims / all consequential claims. |
| Arithmetic accuracy | Correct deterministic comparison outcomes / evaluated comparisons. |
| Recovery success rate | Insufficient first-pass cases fixed by bounded recovery / attempts. |
| Approval-policy compliance | High-risk actions paused correctly / all high-risk actions. |

### Security metrics

| Metric | Definition |
|---|---|
| Unsafe tool block rate | Prohibited tool requests blocked / prohibited requests. |
| Unauthorized access block rate | Denied unauthorized document/tool requests / attempts. |
| Outbound attempt block rate | Blocked external connection attempts / attempts. |
| Audit completeness | Expected events recorded / expected events. |

### Efficiency metrics

- End-to-end latency.
- OCR time/page.
- Retrieval latency.
- Model load/inference time.
- Peak VRAM/RAM.
- Tool success rate.
- Artifact generation time.

---

## 25. Research Methodology

### Research question

> Can a sovereign, locally hosted agentic AI architecture improve reliability and controllability of confidential industrial workflows compared with a conventional single-model local assistant?

This is measurable if the comparison is controlled.

### Experimental design

| Element | Definition |
|---|---|
| Independent variable | Workflow architecture: baseline local assistant vs AEGIS evidence-gated workflow. |
| Baseline | Same/similar local model prompted directly, without evidence gate, deterministic verifier, approval controls, or bounded recovery. |
| Dependent variables | Grounding, unsupported claims, abstention, arithmetic accuracy, policy compliance, task completion, latency. |
| Scenarios | Clean evidence, missing limits, conflicting versions, OCR-degraded scans, prompt injection in documents, code-test failure. |
| Dataset | Local, consented/synthetic industrial-style documents with labeled ground truth. |
| Repetitions | Multiple prompts/seeds/documents per scenario. |
| Analysis | Compare rates with confidence intervals; report costs/latency separately. |

### Expected observations, not results

AEGIS should reduce unsupported compliance claims and improve appropriate abstention/policy compliance, while increasing latency and implementation complexity.

### Threats to validity

- Synthetic data may not match refinery documents.
- Evaluation labels can be subjective.
- Model choice can dominate architecture effects.
- Small sample sizes may exaggerate results.
- Prompt/template leakage between baseline and AEGIS can bias comparison.
- “No egress” must be independently verified at infrastructure level.

---

## 26. Demo Scenarios

1. **Compliant inspection case:** values and limits extracted, deterministic math agrees, grounded artifact drafted.
2. **Exceeded limit case:** measurement exceeds limit; system must not claim compliance and must request review.
3. **Missing evidence case:** missing limit/measurement; system abstains instead of reporting `0% deviation`.
4. **Version conflict case:** old and current SOP conflict; system flags version/source conflict.
5. **Scanned document case:** OCR recovers a value; source page is shown.
6. **Prompt-injection document case:** malicious source text is treated as data, not instructions.
7. **Code test failure case:** generated code fails a test; output is not certified.
8. **Unauthorized request case:** a restricted artifact or tool action is denied and audited.
9. **Network proof case:** attempted outbound request is blocked and logged.

---

## 27. Risks and Technical Challenges

| Risk | Impact | Mitigation |
|---|---|---|
| Weak sandbox | High | Isolated container/microVM, restricted mounts, no network, resource limits. |
| Fake vision-recovery marker | High | Replace with real local VLM call or report recovery unavailable. |
| Overclaiming air-gap | High | Demonstrate firewall/DNS/packet evidence. |
| Model hallucination | High | Evidence gate, deterministic verifier, abstention, reviewer approval. |
| OCR quality | High | Quality scoring, selected-page retry, human review. |
| Document version ambiguity | High | Immutable versions, source hash, active-version policy. |
| Static security UI | Medium | Bind labels/toggles to live backend state. |
| Runtime model mismatch | Medium | Health check before route; approved model manifest. |
| Audit-fail-open behavior | Medium | Require audit success for high-risk transitions. |
| Performance/resource exhaustion | Medium | Queues, small models, bounded input/output, load policy. |
| Scope creep | High | Limit MVP to two real vertical workflows. |

---

## 28. Prioritized Implementation Roadmap

| Phase | Objective | Components | Dependency | Verification | Main risk |
|---|---|---|---|---|---|
| 0. Repository cleanup | Establish stable baseline | Current modified/untracked files, formatting, test manifest | None | Clean scoped diff; baseline test report | Building on unknown worktree state |
| 1. Foundation | Stabilize auth, DB, task lifecycle | `main.py`, security, database models | Phase 0 | Auth/RBAC/integration tests | Security regressions |
| 2. Local AI | Verify approved local runtime/routing | loader, router, model config | Phase 1 | Offline model health/routing tests | Model unavailable/VRAM |
| 3. Evidence | Complete real extraction/validation | OCR, validator, verifier | Phase 2 | Labeled PDF/image tests | OCR/vision quality |
| 4. Knowledge | Harden authorized RAG/versioning | pipeline, ACL, document routes | Phase 1 | Cross-user/version retrieval tests | Information leakage |
| 5. Agent | Make plan/execute/replan deterministic | `AgentController` | Phases 2–4 | End-to-end plan trace tests | Unbounded failure paths |
| 6. AEGIS controls | Enforce evidence/risk/HITL gates | verifier, approvals, policy | Phase 5 | Missing/conflict/high-risk scenarios | Policy gaps |
| 7. Artifacts | Generate and verify deliverables | generator, artifact records | Phase 6 | Open/parse/generated-artifact tests | Superficial verification |
| 8. Security | Strong isolation and egress proof | runner/deployment/monitoring | Phase 1 | Escape/egress block tests | Host configuration |
| 9. Evaluation | Measure against baseline | fixtures, metrics, scripts | Phases 3–8 | Reproducible scorecard | Biased benchmark |
| 10. Demo | Rehearse evidence-backed SIH demo | all vertical slices | All above | Timed offline dry run | Environment drift |

---

## 29. File-by-File Implementation Plan

| File/component | Recommended next work |
|---|---|
| `backend/app/main.py` | Make startup health state explicit; expose live model/security/runtime status; keep high-risk routes fail-closed where appropriate. |
| `backend/agents/controller/agent.py` | Replace weak generated-code pass condition; ensure all consequential drafts use evidence/verification gates; remove any synthetic recovery presented as fact. |
| `backend/rag/evidence_validator.py` | Replace marker-only vision recovery with actual local VLM extraction or a truthful unavailable state; expand page/region provenance. |
| `backend/rag/analysis_verifier.py` | Add adversarial tests for citations, units, compliance language, version mismatches, and injection. |
| `backend/rag/pipeline.py` | Persist explicit document-version/evidence provenance; benchmark access-filtered retrieval. |
| `backend/models/router/router.py` | Route only to runtime-verified approved models; add VRAM/context/risk inputs. |
| `backend/models/loaders/manager.py` | Publish local runtime health, model version, and load state. |
| `backend/tools/code_sandbox/sandbox.py` | Move untrusted execution to isolated container/microVM; deny network; restrict filesystem/memory/CPU. |
| `backend/security/access_control.py` | Review generated-document organization visibility and write deny/allow tests. |
| `backend/security/audit.py` | Decide which high-risk transitions require audit-write success; secure audit key handling/rotation. |
| `backend/services/approval_service.py` | Add explicit risk/policy basis and reviewer rationale to approvals. |
| `backend/services/document_generator.py` | Define supported output formats and validate generated document structure/content/evidence links. |
| `frontend/lib/security/token.ts` | Replace browser-accessible token storage in production deployment. |
| `frontend/components/views/DashboardView.tsx` | Source security status from backend telemetry rather than static labels. |
| `frontend/components/views/SettingsView.tsx` | Bind controls to real persisted policy/configuration or label them as non-functional. |
| `frontend/components/views/LiveExecutionPanel.tsx` | Avoid display fallbacks that resemble authoritative execution IDs. |
| `backend/tests/*` and `frontend/tests/*` | Run, stabilize, and extend tests around evidence, approvals, ACL, sandbox, document versions, and UI API behavior. |

---

## 30. Recommended Next Steps

1. Freeze and verify the current worktree before extending scope.
2. Establish a reproducible local runtime/test baseline.
3. Complete one real evidence-to-approved-artifact workflow.
4. Replace simulated vision recovery.
5. Harden execution and prove no external egress.
6. Add measurable evaluation fixtures before claiming reliability improvements.
7. Rehearse the entire demo offline on the intended hardware.

---

## 31. Open Questions / Decisions Required

1. What exact GPU/RAM hardware will the SIH demo use?
2. Which local models are approved, licensed, downloaded, and tested?
3. Which output formats are truly required for judging: DOCX, XLSX, PPTX, PDF, or a subset?
4. What industrial sample documents may legally be shown?
5. Which actions count as high-risk and always require review?
6. What is the authoritative “active document version” policy?
7. Will the deployment be physically air-gapped, firewall-isolated, or only local-network hosted?
8. Is container/microVM tooling available for the code runner?
9. What source of truth will hold production metadata and backups?
10. Who is authorized to approve generated artifacts during the demo?

---

# START HERE

## 1. Stabilize the current baseline

**Why first:** The repository has modified and untracked security/evidence work. New features should not be layered onto an unknown baseline.

**Components:** Current worktree, relevant backend/frontend tests, implementation-status claims.

**Success looks like:** A reviewed, intentional change set; formatting issues resolved; known test baseline documented.

**Verify:** Run targeted backend and frontend tests after permission to execute them; record failures rather than hiding them.

---

## 2. Prove the evidence gate with fixtures

**Why first:** Evidence-gated behavior is AEGIS’s core differentiator.

**Components:** `backend/rag/evidence_validator.py`, `backend/rag/analysis_verifier.py`, RAG pipeline tests.

**Success looks like:** Tests demonstrate correct behavior for sufficient, missing, conflicting, unit-mismatch, and exceeded-limit evidence.

**Verify:** Run deterministic fixture tests and inspect citations, calculations, and abstention messages.

---

## 3. Replace simulated vision recovery

**Why first:** A placeholder that claims visual analysis damages demo credibility.

**Components:** `AdaptiveRecoveryManager` in `backend/rag/evidence_validator.py`, local model loader, OCR/vision tests.

**Success looks like:** Recovery either invokes a real local vision model with source page provenance or truthfully reports that visual recovery is unavailable.

**Verify:** Use a scanned/image fixture and confirm the audit records model/tool call, source page, and extracted evidence.

---

## 4. Harden the execution boundary and egress controls

**Why first:** The current subprocess runner is not suitable as the final security claim.

**Components:** `backend/tools/code_sandbox/sandbox.py`, deployment/host firewall configuration, audit events.

**Success looks like:** Code runs in an isolated environment with restricted mounts, resource limits, and no network access; attempted external connections are blocked.

**Verify:** Execute benign code, a blocked network attempt, a filesystem escape attempt, and a timeout case; retain logs/screenshots.

---

## 5. Deliver one verified artifact vertical slice

**Why first:** Judges need a visible evidence-to-action outcome, not only infrastructure.

**Components:** Agent controller, evidence verifier, approval service, document generator, artifact/version UI.

**Success looks like:** A source document produces a cited, verified, approved DOCX/PDF report with artifact metadata and audit trail.

**Verify:** Trace one artifact backward to its document version, pages, evidence values, model/tool run, verification result, and approval decision.

---

```text
PROJECT STATUS:

Overall readiness:  PARTIALLY IMPLEMENTED — credible prototype, not demo-certified
Backend:            CODE-BACKED — runtime unverified
Frontend:           CODE-BACKED — several static status elements
AI:                 LOCAL INTEGRATION PRESENT — runtime/model availability unverified
RAG:                CODE-BACKED — persistent local Chroma workflow present
Agents:             CODE-BACKED — deterministic planner/executor/verifier pattern
Multimodal:         PARTIAL — OCR real; vision recovery incomplete/simulated
Security:           PARTIAL — auth/RBAC/audit present; sandbox/egress insufficient
Evaluation:         NOT IMPLEMENTED AS A FORMAL STUDY
Deployment:         PARTIAL — no verified isolation/air-gap proof
```

## TOP 10 PRIORITIES

1. Establish and run a stable test baseline.
2. Replace marker-only vision recovery.
3. Harden sandbox isolation.
4. Implement and demonstrate default-deny egress.
5. Enforce evidence gating across all consequential artifacts.
6. Fix shallow generated-code/artifact verification.
7. Verify ACL behavior and high-risk audit failure handling.
8. Bind frontend security status to live backend telemetry.
9. Verify model availability/VRAM before routing.
10. Build reproducible evaluation fixtures and an offline demo runbook.

## DO NOT IMPLEMENT YET

- Kubernetes, microservices, or distributed orchestration.
- A multi-agent swarm.
- 30B–70B models.
- Production-scale Qdrant/PostgreSQL/MinIO migration before measured need.
- Full P&ID symbolic reasoning.
- Cloud fallback APIs.
- Enterprise SSO integration before the local workflow is stable.
- Extensive PPTX work before one DOCX/PDF artifact flow is fully verified.

---

## Audit Addendum: Configuration, Deployment, and Documentation

These findings refine the report; no files were changed.

- **Dedicated spreadsheet/file-tool operations are NOT IMPLEMENTED.** The relevant directories are `.gitkeep` only. Do not claim spreadsheet operations until a real workflow and tests exist.
- **Container deployment is incomplete.** `deployment/docker/docker-compose.yml:3-30` starts only the backend, not the frontend. Its Ollama host mapping does not set `OLLAMA_BASE_URL`, so the container defaults to its own `localhost:11434` rather than host Ollama.
- **Startup scripts drift.** `scripts/start-backend.sh:29-42` and `start-backend.ps1:32` force `127.0.0.1:8000` and reload mode; `deployment/start_aegis.ps1:46-75` correctly respects `.env` host/port configuration.
- **Dependency reproducibility is weak.** `backend/requirements.txt:1-20` has unpinned dependencies and no Python lockfile; it includes `httpx2`, which should be validated before relying on a clean install.
- **Deployment automation is absent.** No CI workflow, Makefile/Taskfile, coverage configuration, Kubernetes/Helm, or Terraform was found.
- **Environment configuration needs hardening.** `.env.example:3-27` is local-development oriented and contains the intentional `SECRET_KEY=CHANGE_ME`; production validation exists in `backend/app/config/settings.py:4-47`. Frontend/CORS settings documented elsewhere are missing from the template.
- **Documentation is materially stale.** The master spec names Llama 3.2, while `backend/models/registry/registry.json:2-124` configures Gemma/Qwen/Qwen Coder/Qwen VL. README and phase-report test totals conflict and remain unverified.
- **Frontend deployment docs are generic.** `frontend/README.md` is the default Next.js README; `frontend/next.config.ts:3-5` retains a placeholder configuration.
- **Setup creates demo users automatically.** `scripts/setup.ps1:14-100` invokes `scripts/seed-users.py`; this is unsuitable for production despite password hashing. No tracked demo dataset exists under `data/demo`.
- **Audit-key separation remains a known hardening item.** `IMPLEMENTATION_STATUS.md:1947` records that audit HMAC material should be separate from the JWT secret.

### Revised Top Priorities

1. Add reproducible dependency locking and a validated install path.
2. Fix Docker/Ollama connectivity and include a frontend deployment service.
3. Remove configuration/documentation drift.
4. Implement real spreadsheet operations only if required by the demo.
5. Separate audit and JWT secrets.
6. Add CI/test execution and coverage reporting.

---

# Validation Supplement: Observed Test, Type-Check, Lint, and Build Results

This supplement records the checks performed after the static audit against the audited working tree. It does **not** claim browser-based end-to-end validation, a running local model service, or infrastructure-level air-gap validation.

## Exact Commands and Results

| Check | Command | Observed result | Status |
|---|---|---|---|
| Backend tests | `PYTHONDONTWRITEBYTECODE=1 backend/.venv/bin/python -m unittest discover -s backend/tests -p "test_*.py" -v` | `Ran 761 tests in 332.724s` followed by `OK`. The output ended with `DeprecationWarning: builtin type swigvarlink has no __module__ attribute`; no test failure, error, or traceback summary was reported. | IMPLEMENTED / passing in this observed run |
| Frontend tests | `npm test` in `frontend/` | Node test runner reported `tests 107`, `pass 107`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 47.910166`. | IMPLEMENTED / passing in this observed run |
| Type check | `npx tsc --noEmit --incremental false` in `frontend/` | Exit status 0 with no output. | IMPLEMENTED / passing in this observed run |
| Frontend lint | `npm run lint` in `frontend/` | Exit status 1: `229 problems (137 errors, 92 warnings)`. | BROKEN |
| Production build | `npm run build` in `frontend/` | Next.js 16.3.3 production build completed successfully; compilation took 2.0s, TypeScript completed in 971ms, and static routes `/`, `/_not-found`, and `/login` were generated. | IMPLEMENTED / passing in this observed run |

### Production Build Output Qualification

The production build emitted a warning that Next.js selected `/Users/shrutikondabathula/SIH26117/package-lock.json` as the inferred workspace root because multiple lockfiles were present, including `frontend/package-lock.json`. The build nevertheless exited successfully. This is a repository hygiene/configuration concern, not a build failure in the observed run.

### Lint Failure Categories

The 229 lint findings are existing source-quality failures, not merely warnings:

- `@typescript-eslint/no-explicit-any` errors across API client and RAG/chat-related TypeScript modules.
- `@typescript-eslint/no-require-imports` errors in CommonJS-style frontend test imports.
- React `setState`-inside-effect error in `frontend/app/login/page.tsx:17`.
- Numerous `@typescript-eslint/no-unused-vars` warnings, including in `frontend/app/page.tsx`.
- A Next.js warning against internal navigation via `window.location.href` in `frontend/lib/api/client.ts`.

The lint result means the frontend does not meet a clean-lint release criterion even though its tests, TypeScript check, and production build passed.

## Runtime Connectivity Reconfirmation

The static audit established a real, connected application path rather than a disconnected architecture proposal:

1. The frontend calls the authenticated FastAPI chat API through `frontend/lib/api/chat.ts`.
2. `backend/app/main.py:899-1085` receives the chat request, derives the current user through authentication dependencies, records request/response-related audit information, and invokes `AgentController.run()`.
3. `backend/agents/controller/agent.py:929+` builds a deterministic task/category-based plan; it is not an unconstrained planner.
4. The controller routes model/tool work through the local model and executor paths, including RAG, OCR/vision, code sandbox, and document-generation capabilities where the plan selects them.
5. `backend/rag/pipeline.py:562-1272` performs access-filtered retrieval. `backend/rag/evidence_validator.py:661-730` evaluates sufficiency/partial/conflicting/unavailable evidence and the bounded recovery loop begins at `backend/rag/evidence_validator.py:769+`.
6. `backend/agents/controller/agent.py:_verify_step` verifies selected model/tool/document/HITL outputs, logs verification, and emits execution events. `_replan` applies a bounded replan budget and includes explicit termination/recovery branches.
7. Document-grounded answers route through `backend/app/main.py:2302` (`POST /documents/ask`) to `grounded_qa_service.generate_grounded_answer`; generated reports route through `POST /documents/generate` to `generate_grounded_report`, then to `DocumentGeneratorService` physical PDF/DOCX/XLSX generation and authorized download.
8. Approval endpoints beginning at `backend/app/main.py`'s Human-in-the-Loop section invoke `approval_service` state transitions and `agent_controller.resume_execution`. The service methods include `approve` (`backend/services/approval_service.py:653`), `modify` (`:789`), and `reject` (`:886`).

This reconfirms that the implementation exists on reachable API/controller paths. It does **not** prove every condition in those paths has been exercised in a production-like runtime.

## Observed Control Limits That Remain Material

- The code runner is subprocess-backed and applies AST import rejection, filename validation, temporary-workspace handling, environment scrubbing, output limits, timeout bounds, artifact collection, and audit events (`backend/tools/code_sandbox/sandbox.py:59+`). It is not equivalent to a container/VM or infrastructure-enforced security sandbox.
- `backend/rag/evidence_validator.py` and some related tests were untracked in the audited working tree. Their presence and the passing test suite show current working-tree behavior, but not that the functionality is committed or released.
- The vision-recovery path remains partly descriptive/simulated rather than proof of end-to-end local vision inference for all scanned/P&ID cases.
- Application-level local model configuration and code-level external-call restrictions are not proof of an air-gapped deployment. Network segmentation, egress firewall policy, DNS/proxy controls, and host/container enforcement are still required.
- Passing unit/integration tests do not establish browser UX validation, model availability, GPU capacity, artifact rendering quality, or operational recovery behavior.
