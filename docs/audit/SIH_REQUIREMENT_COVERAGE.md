# SIH 26117 Requirement Coverage

Statuses describe source evidence only; test suite presence does not mean tests passed.

| Requirement | Current Status | Evidence/File Path | Gap | Priority |
|---|---|---|---|---|
| Sovereign on-premise deployment | PARTIALLY IMPLEMENTED | `deployment/docker/docker-compose.yml`, `backend/models/loaders/manager.py` | Deployment exists; sovereignty runtime not certified | Critical |
| Air-gapped operation | NOT VERIFIED | `settings.py`, compose | No enforced egress boundary evidenced | Critical |
| Multiple open-weight LLM support | PARTIALLY IMPLEMENTED | `models/registry/registry.json`, loader | Ollama registry/runtime dependent; installed models unverified | High |
| Task-based model routing | PARTIALLY IMPLEMENTED | `models/router/router.py`, `/models/route` | Validate routing decisions on workload suite | High |
| Dynamic model registration | PARTIALLY IMPLEMENTED | loader discovery, registry manager | Discovery exists; durable admin registration lifecycle unclear | Medium |
| Agentic multi-step planning | PARTIALLY IMPLEMENTED | `agents/controller/agent.py` | Boundaries, recovery, adversarial validation required | High |
| Local tool execution | PARTIALLY IMPLEMENTED | agent, sandbox and generators | Tool policy and isolation require proof | Critical |
| File reading/writing | PARTIALLY IMPLEMENTED | `main.py` document routes and generators | Validate path/format/size policy and lifecycle | High |
| Sandboxed code execution | PARTIALLY IMPLEMENTED | `tools/code_sandbox/sandbox.py` | OS/container isolation not established | Critical |
| Spreadsheet processing | PARTIALLY IMPLEMENTED | `openpyxl`, extractors/generators | Workflows and formula/security behavior need validation | Medium |
| Internal document search | IMPLEMENTED BUT NOT VERIFIED | `rag/pipeline.py`, `/documents/query` | Test relevance, access filters, corpus scale | High |
| Scanned PDF processing | PARTIALLY IMPLEMENTED | `multimodal/ocr.py`, extractors | Validate OCR quality and file limits | High |
| OCR | PARTIALLY IMPLEMENTED | pytesseract wrapper | Tesseract binary/languages required; no runtime check performed | High |
| Handwritten documents | NOT IMPLEMENTED | No handwriting-specific pipeline evidenced | Add handwriting-capable model and evaluation | Medium |
| Engineering drawings | NOT IMPLEMENTED | No drawing-specific parser/model evidenced | Add vision/layout pipeline and domain evaluation | High |
| Image understanding | PARTIALLY IMPLEMENTED | loader image payload support | End-to-end workflow/model support unverified | High |
| Multimodal processing | PARTIALLY IMPLEMENTED | OCR and optional Ollama image input | Cross-modal workflow incomplete/unverified | High |
| Local RAG knowledge base | IMPLEMENTED BUT NOT VERIFIED | `rag/*`, Chroma | Validate persistence, lifecycle, access and citations | High |
| Word generation | IMPLEMENTED BUT NOT VERIFIED | `DocxGenerator` | Run output validation tests | Medium |
| PDF generation | IMPLEMENTED BUT NOT VERIFIED | `PdfGenerator` | Run output validation tests | Medium |
| PowerPoint generation | NOT IMPLEMENTED | Dependency only; no generator wired in `main.py` | Implement generator and route/agent integration | Low |
| Excel generation | IMPLEMENTED BUT NOT VERIFIED | `XlsxGenerator` | Run output validation tests | Medium |
| Coding execution and verification | PARTIALLY IMPLEMENTED | sandbox, verifier, agent | Isolated execution and success criteria need proof | High |
| Enterprise auth/RBAC | PARTIALLY IMPLEMENTED | `security/*`, route dependencies | Enterprise identity/MFA and exhaustive authorization test | Critical |
| Audit logs | PARTIALLY IMPLEMENTED | `security/audit.py`, `/audit/verify` | Protect storage, retention and independently validate integrity | High |
| Network isolation / external-call prevention | NOT VERIFIED | Ollama configured local; Compose host gateway | Application setting is not network enforcement | Critical |
| Monitoring/observability | PARTIALLY IMPLEMENTED | request ID, logs, `/health` | Metrics, traces, alerts and SLOs absent/unverified | Medium |
| Mid-range GPU deployment | NOT VERIFIED | registry resource estimate metadata | Benchmark target hardware, quantization and concurrency | High |
