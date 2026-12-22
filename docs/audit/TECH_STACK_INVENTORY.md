# Technology Stack Inventory

Versions below are manifest-pinned/ranged values, not proof of installed runtime versions. Python dependencies: `backend/requirements.txt`; JS dependencies: `frontend/package.json` and lockfiles.

| Category | Technology | Use and integration | Recommendation |
|---|---|---|---|
| Frontend | Next.js 16.3.3, React 19.2.8, TypeScript 5 | `frontend/app`, components, client API | Retain; verify offline build and supported deployment. |
| UI | Ant Design 6, lucide-react, react-markdown 10, remark-gfm 4 | UI components and safe markdown view | Retain with dependency review. |
| Backend | Python, FastAPI 0.141.1, Uvicorn 0.52.4 | `backend/app/main.py`, auth router, HTTP API | Retain; add production server/process policy and API contract tests. |
| Validation/config | Pydantic 2.13.4, pydantic-settings 2.15.0, python-dotenv 1.2.3 | API schemas/settings | Retain; validate deployment configuration explicitly. |
| Database | SQLite (stdlib `sqlite3`) | `security/database.py`, conversation and service persistence | Suitable prototype/single node; evaluate PostgreSQL for concurrency/HA. |
| LLM serving | Ollama local HTTP runtime | `models/loaders/manager.py`, `OLLAMA_BASE_URL` | Integrated client; actual daemon/model installation is external prerequisite. |
| Models | Open-weight models named in `backend/models/registry/registry.json` | Registry metadata; runtime tags discovered from Ollama | Inspect registry for selection; weights/quality/licensing/hardware not verified here. |
| Routing/agent | Custom `ModelRouter`, `AgentController`, context manager | Local project code; no LangChain/LlamaIndex dependency observed | Retain if tests and policy controls validate; make plans/tool schemas auditable. |
| Embeddings/RAG | sentence-transformers 3.3.0, ChromaDB | `rag/embeddings.py`, `rag/pipeline.py` | Integrated; ensure model artifacts preloaded and persistence backed up. |
| OCR/PDF input | pytesseract 0.3.13, PyMuPDF 1.25.3, pypdf, Pillow 12.3.0 | `multimodal/ocr.py`, extractors | OCR integrated; native Tesseract binary/language packs required; handwriting/layout not proven. |
| File generation | python-docx 1.1.2, openpyxl 3.1.5, reportlab 4.3.1 | document generators | DOCX/XLSX/PDF wired. |
| Slide generation | python-pptx 1.0.2 | Listed only; no wired generator found | Implement and test before claiming PPTX. |
| Auth/security | bcrypt 4.1.2, PyJWT 2.8.0, CORS middleware | `security/auth.py`, route dependencies | Integrated; harden secrets, deployment identity, cookie/token lifecycle. |
| Sandbox | Python subprocess (stdlib) | `tools/code_sandbox/sandbox.py` | Integrated execution; not sufficient evidence of secure isolation. |
| Deployment | Dockerfile and Compose; PowerShell/batch launchers | `deployment/`, `scripts/` | Local deployment exists; enforce egress policy and validate mounts/secrets. |
| Testing | unittest/pytest-style backend tests; Node built-in test runner | `backend/tests`, `frontend/tests` | Present; audit did not run. |
| Monitoring | logging, request ID, audit events, `/health` | Backend | Basic only; add metrics/tracing/alerts and retention controls. |
| Other dependency | `httpx2` | Listed; specific use not established in inspected code | Confirm necessity, provenance and supported package identity. |

No cloud LLM provider or external telemetry SDK was identified in the inspected implementation. This does not prove the deployed system makes no outbound calls.
