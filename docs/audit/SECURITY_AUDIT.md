# Security, Privacy and Sovereignty Audit

## Evidence boundary

This is a static source/configuration review. No packet capture, firewall inspection, dependency scan, penetration test, production configuration review or test execution occurred. Therefore air-gap and no-egress claims remain **NOT VERIFIED**.

## Implemented controls

- Password hashing uses bcrypt; JWT issuance/validation and token revocation use PyJWT and SQLite (`backend/security/auth.py`). Production settings reject the default `SECRET_KEY=CHANGE_ME`.
- Authenticated route dependencies and role checks are present (`security/dependencies.py`, `auth_router.py`). Conversation and document routes include ownership/access checks; audit events record many authorization and execution actions.
- Request ID middleware correlates responses. Audit verification endpoints and tamper-oriented tests exist.
- Document/artifact download routes perform authorization and path checks in several code paths. Upload and document lifecycle routes have size/format/access logic that should be tested adversarially.
- A local Ollama URL is the configured model runtime; no cloud LLM provider was found in reviewed loader code.

## Risks and required verification

| Area | Finding | Required control |
|---|---|---|
| Network sovereignty | `ALLOW_EXTERNAL_APIS=False` is a setting, not an egress control. Compose maps host gateway and exposes backend port. | Deny outbound traffic at host/network/container layer; permit documented local endpoints only; run DNS/socket/packet tests in deployed image. |
| Secrets | Development default secret is weak; `.env` usage is not secret management. | Inject unique secret through protected secret store; rotate and restrict file permissions. |
| Sandbox | Subprocess execution does not inherently isolate host filesystem, network, credentials or kernel. | Unprivileged container/VM, no network, read-only base, isolated workspace, CPU/memory/PID/time limits, syscall policy, cleanup and adversarial tests. |
| Prompt injection | RAG and agent consume untrusted documents/model outputs; source grounding does not remove instruction injection. | Treat retrieved text as data, enforce tool allowlists and authorization independently of model output, require approval for consequential actions. |
| Upload/path safety | Route code includes validation and path boundaries, but all upload/extraction edge cases need test evidence. | Enforce canonical paths, content sniffing, decompression limits, malware scanning policy and strict quotas. |
| RBAC | User ownership and role checks exist, but route-by-route assurance needs execution. | Maintain centralized authorization policy and test every object operation across users/departments/admin. |
| Audit | SQLite audit logging and verification exist. Local writable database is not independently tamper-proof. | Restrict/rotate storage, external immutable export where policy permits, retention and access review. |
| Data retention | Local files, SQLite and Chroma persist. Retention/deletion/backup policies are not evidenced. | Define lifecycle, secure deletion limits, encrypted storage/backup and restore drills. |
| Supply chain | Requirements and lockfiles present; provenance and offline artifact integrity not demonstrated. | Pin/hash Python dependencies, scan advisories, mirror packages, verify model checksums/licenses and signed artifacts. |
| Availability | SQLite, local inference and eager embedding startup are single-node dependencies. | Health/readiness semantics, capacity limits, backup/recovery, failure and load tests. |

## Sovereignty conclusion

The implementation is local-first by design, but production sovereignty is **not established**. A local LLM does not prevent package/model downloads, telemetry from other components, compromised dependencies, administrator access, or outbound network traffic. Certification requires deployment-level egress controls and runtime verification.
