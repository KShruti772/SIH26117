# Current Architecture

Current-state diagrams reflect source wiring, not a claim of production deployment or runtime success.

## Components

```mermaid
flowchart LR
  U[User] --> FE[Next.js frontend]
  FE -->|HTTP API / bearer token| API[FastAPI backend]
  API --> AUTH[Auth / RBAC]
  API --> DB[(SQLite)]
  API --> RAG[Chroma RAG service]
  API --> AG[AgentController]
  AG --> ROUTER[ModelRouter + JSON registry]
  ROUTER --> LOAD[ModelLoaderManager]
  LOAD -->|HTTP localhost/configured URL| OLLAMA[Ollama runtime]
  AG --> SB[SubprocessSandbox]
  AG --> GEN[DOCX / XLSX / PDF generators]
  API --> OCR[Tesseract + PyMuPDF]
  RAG --> EMB[SentenceTransformer local model]
  RAG --> DB
```

## Request, routing and agent execution

```mermaid
sequenceDiagram
  actor User
  participant UI as Next.js
  participant API as FastAPI /chat
  participant Agent as AgentController
  participant RAG as RAG service
  participant Router as ModelRouter
  participant Ollama as Local Ollama
  participant Tool as Sandbox / generators
  User->>UI: prompt
  UI->>API: authenticated request
  API->>Agent: conversation context and request
  Agent->>RAG: retrieve evidence when needed
  Agent->>Router: task/capability requirements
  Router->>Ollama: selected model inference
  Ollama-->>Agent: model response
  opt planned tool action
    Agent->>Tool: execute action
    Tool-->>Agent: result/artifact
  end
  Agent-->>API: response, execution metadata
  API-->>UI: response/stream
```

## Document and RAG flows

```mermaid
flowchart TD
  Upload[Authenticated document upload] --> Validate[API validation and persistence]
  Validate --> Extract[Extractors: native text / PDF / office files]
  Extract --> OCR{Scanned pages?}
  OCR -->|yes| T[Tesseract OCR, rendered via PyMuPDF]
  OCR -->|no| Text[Extracted text]
  T --> Chunk[Chunk and embed]
  Text --> Chunk
  Chunk --> Embed[Local SentenceTransformer]
  Embed --> Chroma[(Persistent Chroma collection)]
  Ask[Question] --> Retrieve[Permission-aware retrieval]
  Chroma --> Retrieve
  Retrieve --> Ground[Grounded QA + local model]
  Ground --> Answer[Answer with evidence]
```

## Artifact flow

`AgentController` can use wired DOCX, XLSX and PDF generator objects. Generated files and metadata are persisted locally and exposed through authenticated list/download routes. No PowerPoint generator is wired. Exact upload validation, extraction branch coverage, and deployed path permissions require runtime testing.

## Not represented as current guarantees

Air-gap, GPU performance, high availability, secure sandboxing, complete multimodal reasoning and external-call prevention are not established by these diagrams. Compose uses host gateway mapping for Ollama and publishes the backend port; actual egress must be controlled and tested outside the application.
