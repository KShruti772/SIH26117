import os
import json
import sqlite3
import logging
import contextvars
from datetime import datetime, timezone
from typing import Optional, Dict, Any, List

from backend.app.config.settings import settings
from backend.security.database import get_db_path

logger = logging.getLogger("aegis.audit")
logger.setLevel(logging.INFO)

# Context variables for automatic request correlation and user tracking
request_id_var = contextvars.ContextVar("request_id", default="")
current_user_var = contextvars.ContextVar("current_user", default=None)

# Allowed actions taxonomy
VALID_ACTIONS = {
    # Authentication Actions
    "AUTH_LOGIN",
    "LOGIN_SUCCESS",
    "LOGIN_FAILED",
    "AUTH_REGISTER",
    "AUTH_LOGOUT",
    "LOGOUT",
    "AUTH_CHANGE_PASSWORD",
    "PASSWORD_CHANGE",
    "PASSWORD_CHANGED",
    "PASSWORD_RESET",
    "USER_PASSWORD_RESET",

    # Model Operations
    "MODEL_LOAD",
    "MODEL_LOAD_STARTED",
    "MODEL_LOADED",
    "MODEL_UNLOAD",
    "MODEL_UNLOAD_STARTED",
    "MODEL_UNLOADED",
    "MODEL_SWITCH",
    "MODEL_SELECTED",
    "MODEL_TESTED",
    "MODEL_INFERENCE",
    "MODEL_INFERENCE_STARTED",
    "MODEL_INFERENCE_COMPLETED",
    "MODEL_INFERENCE_FAILED",
    "MODEL_ROUTED",

    # RAG Actions
    "RAG_SEARCH",
    "RAG_QUERY",
    "RAG_QUERY_STARTED",
    "RAG_QUERY_COMPLETED",
    "RAG_QUERY_FAILED",
    "RAG_DOCUMENT_UPLOAD",
    "RAG_DOCUMENT_INDEX",
    "DOCUMENT_INGEST",
    "DOCUMENT_UPLOADED",
    "DOCUMENT_INDEXED",
    "DOCUMENT_DELETED",
    "DOCUMENT_ACCESS_DENIED",
    "DOCUMENT_ACCESS_GRANTED",
    "DOCUMENT_ACCESS_REVOKED",
    "DOCUMENT_SHARED",
    "DOCUMENT_DUPLICATE_DETECTED",
    "DOCUMENT_VERSION_CREATED",
    "DOCUMENT_VERSION_COMPARED",
    "DOCUMENT_INCREMENTAL_INDEXED",
    "DOCUMENT_ANALYZED",
    "DOCUMENT_UPLOAD_STARTED",
    "DOCUMENT_UPLOAD_COMPLETED",
    "DOCUMENT_UPLOAD_FAILED",
    "DOCUMENT_INDEX_STARTED",
    "DOCUMENT_INDEX_COMPLETED",
    "DOCUMENT_INDEX_FAILED",
    "DOCUMENT_INGESTION_STARTED",
    "DOCUMENT_INGESTION_COMPLETED",
    "DOCUMENT_INGESTION_FAILED",
    "OCR_PROCESS",

    # Execution & Workflows
    "VISION_ANALYSIS",
    "SANDBOX_EXECUTION",
    "SANDBOX_EXECUTION_STARTED",
    "SANDBOX_EXECUTION_COMPLETED",
    "SANDBOX_EXECUTION_FAILED",
    "SANDBOX_FILE_CREATED",
    "DOCUMENT_GENERATION",
    "DOCUMENT_GENERATED",
    "DOCUMENT_GENERATION_STARTED",
    "DOCUMENT_GENERATION_COMPLETED",
    "DOCUMENT_GENERATION_FAILED",
    "ARTIFACT_REUSED",
    "DOCUMENT_DOWNLOADED",
    "DOCUMENT_DOWNLOAD_STARTED",
    "DOCUMENT_DOWNLOAD_COMPLETED",
    "DOCUMENT_DOWNLOAD_FAILED",
    "AGENT_EXECUTION",
    "AGENT_PLAN_CREATED",
    "AGENT_REPLAN",
    "AGENT_COMPLETED",
    "AGENT_FAILED",
    "PLAN_CREATED",
    "PLAN_STEP_STARTED",
    "PLAN_STEP_COMPLETED",
    "PLAN_STEP_FAILED",
    "PLAN_REPLAN_STARTED",
    "PLAN_REPLAN_COMPLETED",
    "PLAN_VERIFICATION",
    "PLAN_COMPLETED",
    "PLAN_FAILED",
    "TOOL_EXECUTION_STARTED",
    "TOOL_EXECUTION_COMPLETED",
    "TOOL_EXECUTION_FAILED",
    "TOOL_EXECUTION_RECOVERED",
    "TOOL_EVALUATION_SKIPPED",
    "CHAT_REQUEST",
    "CHAT_RESPONSE",
    "VERIFICATION",

    # User Administration, Departments & System Security
    "ADMIN_OPERATION",
    "USER_PROVISION",
    "USER_PROVISIONED",
    "USER_CREATED",
    "USER_ROLE_CHANGE",
    "USER_ROLE_UPDATED",
    "ROLE_CHANGED",
    "USER_ENABLE",
    "USER_DISABLE",
    "USER_DISABLED",
    "USER_ENABLED",
    "USER_STATUS_UPDATED",
    "USER_DEPARTMENT_CHANGED",
    "DEPARTMENT_CREATED",
    "DEPARTMENT_UPDATED",
    "DEPARTMENT_DEACTIVATED",
    "SECURITY_CONFIGURATION_CHANGE",
    "AUTHORIZATION_DENIED",
    "AUTHORIZATION_FAILURE",

    # Conversation & Context Actions
    "CONVERSATION_CREATED",
    "CONVERSATION_UPDATED",
    "CONVERSATION_DELETED",
    "CONVERSATION_MESSAGE_CREATED",
    "CHAT_CONVERSATION_CREATED",
    "CHAT_MESSAGE_CREATED",
    "PROMPT_EDITED",
    "PROMPT_EDIT",
    "PROMPT_COPIED",
    "CONTEXT_RETRIEVED",
    "CONTEXT_TRUNCATED",
    "TASK_CONTEXT_RESOLVED",

    # Human-In-The-Loop (HITL) & Approval Actions
    "APPROVAL_REQUESTED",
    "APPROVAL_GRANTED",
    "APPROVAL_MODIFIED",
    "APPROVAL_REJECTED",
    "APPROVAL_EXPIRED",
    "APPROVAL_FAILED",
    "WAITING_FOR_HUMAN",
    "APPROVAL_RESUMED",
    "APPROVAL_RESUME_DENIED",

    # Access Request Actions
    "ACCESS_REQUESTED",
    "ACCESS_GRANTED",
    "ACCESS_REJECTED",

    # Evidence Validation, Adaptive Recovery & Epistemic Actions
    "EVIDENCE_REQUIREMENT",
    "EVIDENCE_VALIDATION",
    "EVIDENCE_VALIDATION_STARTED",
    "EVIDENCE_VALIDATED",
    "EVIDENCE_GAP_DETECTED",
    "EVIDENCE_GAP_CONFIRMED",
    "EPISTEMIC_VIOLATION_BLOCKED",
    "EXTRACTION_ATTEMPT",
    "EXTRACTION_RECOVERY",
    "EXTRACTION_FAILURE",
    "ANALYSIS_STARTED",
    "ANALYSIS_VERIFIED",
    "ANALYSIS_FAILED",
    "ANALYSIS_VERIFICATION",
    "ANALYSIS_REPLAN",
    "CALCULATION_PERFORMED",
    "ANALYSIS_CONFLICT_DETECTED",
    "ARTIFACT_VERIFICATION_STARTED",
    "ARTIFACT_VERIFICATION_FAILED",
    "ARTIFACT_VERIFIED",
    "ARTIFACT_VERIFICATION"
}

# Allowed status taxonomy
VALID_STATUSES = {
    "success",
    "failure"
}

# Allowed metadata keys allowlist to prevent leaks
ALLOWED_METADATA_KEYS = {
    "model_id",
    "model",
    "capability",
    "duration_ms",
    "status",
    "result",
    "error_category",
    "filename",
    "file_size",
    "chunk_count",
    "page_count",
    "query_length",
    "prompt_length",
    "sandbox_exit_code",
    "sandbox_timeout",
    "step_id",
    "step_type",
    "step_count",
    "observation",
    "reasons",
    "reason",
    "allowed_roles",
    "attempted_role",
    "owner_id",
    "operation",
    "session_id",
    "score",
    "citation_count",
    "replan_count",
    "request_id",
    "username",
    "user_id",
    "role",
    "is_active",
    "action",
    "target_user",
    "details",
    "title",
    "new_title",
    "success",
    "id",
    "document_id",
    "artifact_id",
    "file_id",
    "run_id",
    "execution_id",
    "conversation_id",
    "output_format",
    "format",
    "mime_type",
    "target_format",
    "source_format",
    "source_count",
    "source_document_ids",
    "source_filename",
    "resource_type",
    "resource_id",
    "content_hash",
    "error",
    "error_detail",
    "query",
    "original_filename",
    "attempted_by",
    "latency_ms",
    "rag_used",
    "verification",
    "verification_status",
    "tools_used",
    "execution_status",
    "artifacts_count",
    "message_id",
    "feature",
    "language",
    "code_hash",
    "stdout",
    "stderr",
    "task_type",
    "evidence_state",
    "evidence_count",
    "missing_parameters",
    "is_sufficient",
    "strategy",
    "attempt",
    "recovery_strategy",
    "evidence_gap",
    "verification_status",
    "replan_reason",
    "replan_count",
    "unsupported_claims",
    "selected_model",
    "switched",
    "fallback_used",
    "required_capabilities",
    "matched_capabilities",
    "context_messages_used",
    "context_documents_used",
    "context_artifacts_used",
    "context_truncated",
    "context_token_estimate",
    "memory_source_count",
    "resolution_type",
    "target_doc_id",
    "target_artifact_id",
    "initial_model",
    "routing_reason",
    "load_status",
    "inference_model",
    "lines_count",
    "script_filename",
    "exit_code",
    "department_id",
    "department_name",
    "plan_id",
    "total_steps",
    "current_step",
    "planning_budget",
    "verification_state",
    "goal",
    "action_type",
    "evidence_count",
    "failure_category",
    "previous_department",
    "target_department_id",
    "target_department_name",
    "target_user_id",
    "granted_to_user",
    "granted_to_department",
    "visibility",
    "permission",
    "permission_id",
    "duplicate_of",
    "duplicate_detected",
    "canonical_document_id",
    "timed_out",
    "approval_id",
    "reviewer_id",
    "reviewer_username",
    "reviewer_role",
    "approval_status",
    "rejection_reason",
    "requester_id",
    "requester_username",
    "attempted_plan_id",
    "bound_plan_id",
    "user_dept",
    "req_dept",
    "review_notes",
    "reviewer_notes",
    "resolution",
    "attempted_by_role",
    "attempted_by_id",
    "is_waiting_for_human",
    "tool",
    "original_failure",
    "recovery_strategy",
    "recovery_result",
    "necessity",
    "failed_step",
    "version",
    "logical_document_id",
    "parent_document_id",
    "is_latest",
    "version_notes",
    "is_duplicate",
    "base_document_id",
    "target_document_id",
    "base_version",
    "target_version",
    "pages_unchanged",
    "pages_changed",
    "pages_added",
    "pages_removed",
    "chunks_reused",
    "chunks_computed",
    "is_identical",
    "comparison_summary",
    "source_version_id",
    "source_version",
    "source_logical_document_id",
    "source_content_hash",
    "request_fingerprint",
    "reused_artifact_id",
    "reused_from_owner_id",
    "reuse_status",
    "reused",
    "request_type",
    "resource_id",
    "resource_type",
    "permission_requested",
    "access_request_id",
    "target_user_id",
    "target_username",
    "target_department_id",
    "reviewer_id",
    "reviewer_username",
    "rejection_reason",
    "parameter_count",
    "conflict_count",
    "calculation_count",
    "consequence_level",
    "requires_hitl",
    "gate_reason",
    "artifact_path",
    "artifact_verified",
    "verification_errors",
    "source_copied_flag",
    "evidence_item_count",
    "missing_count",
    "parameters_exceeded",
    "claim_count"
}

# Forbidden substring patterns in keys/values (defense in depth)
FORBIDDEN_PATTERNS = {
    "password",
    "passhash",
    "token",
    "auth_token",
    "access_token",
    "refresh_token",
    "secret",
    "api_key",
    "bearer",
    "authorization_header",
    "private_key",
}

def get_request_id() -> str:
    """Retrieves current request ID from context."""
    return request_id_var.get() or ""

def set_request_id(request_id: str) -> None:
    """Sets current request ID in context."""
    request_id_var.set(request_id)

def get_current_audit_user() -> Optional[Dict[str, Any]]:
    """Retrieves current authenticated user details from context."""
    return current_user_var.get()

def set_current_audit_user(user: Any) -> None:
    """Sets current authenticated user in context."""
    current_user_var.set(user)

class AuditLogger:
    """Service providing local append-only audit trail logging in SQLite database."""
    
    @staticmethod
    def log_event(
        action: str,
        component: str,
        status: str,
        user_id: Optional[int] = None,
        username: Optional[str] = None,
        role: Optional[str] = None,
        resource: Optional[str] = None,
        duration_ms: Optional[int] = None,
        request_id: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None
    ) -> None:
        """Appends audit event to SQLite database. Parameterized SQL prevents injection."""
        
        # 1. Validate action & status taxonomy
        if action not in VALID_ACTIONS:
            logger.error(f"Audit Log Rejected: Invalid action name '{action}'")
            return
            
        if status not in VALID_STATUSES:
            logger.error(f"Audit Log Rejected: Invalid status value '{status}'")
            return

        # 2. Extract correlation attributes from context if omitted by caller
        req_id = request_id or get_request_id()
        
        ctx_user = get_current_audit_user()
        if ctx_user:
            try:
                # Support sqlite3.Row dict-like mapping
                if user_id is None:
                    user_id = ctx_user["id"]
                if username is None:
                    username = ctx_user["username"]
                if role is None:
                    role = ctx_user["role"]
            except Exception:
                pass

        # 3. Sanitize metadata (strictly allowlist keys, exclude confidential prompts/tokens/secrets)
        sanitized_meta = {}
        if metadata and isinstance(metadata, dict):
            for k, v in metadata.items():
                if k in ALLOWED_METADATA_KEYS:
                    k_str = str(k).lower()
                    if any(p in k_str for p in FORBIDDEN_PATTERNS):
                        continue
                    # Value bounding and security inspection
                    if isinstance(v, str):
                        v_lower = v.lower()
                        # Reject strings that look like Bearer tokens, JWTs, or API keys
                        if (v_lower.startswith("bearer ") or 
                            v_lower.startswith("sk-") or 
                            v_lower.startswith("ghp_") or 
                            v_lower.startswith("eyjhbgci") or 
                            v_lower.startswith("api_key_") or
                            v_lower.startswith("sec_key_")):
                            continue
                        sanitized_meta[k] = v
                    elif isinstance(v, (int, float, bool)) or v is None:
                        sanitized_meta[k] = v
                    elif isinstance(v, list):
                        sanitized_meta[k] = [
                            x for x in v[:25] 
                            if not (isinstance(x, str) and (x.lower().startswith("bearer ") or "eyj" in x.lower()))
                        ]
                    elif isinstance(v, dict):
                        sanitized_meta[k] = {
                            sk: sv
                            for sk, sv in list(v.items())[:15]
                            if sk in ALLOWED_METADATA_KEYS and not any(p in str(sk).lower() for p in FORBIDDEN_PATTERNS)
                        }
                    else:
                        sanitized_meta[k] = str(v)
                    
        # Limit metadata size & serialize
        serialized_meta = None
        if sanitized_meta:
            try:
                serialized_meta = json.dumps(sanitized_meta, default=str)
                if len(serialized_meta) > 1000:
                    serialized_meta = serialized_meta[:997] + "..."
            except Exception:
                serialized_meta = None

        # 4. Insert into database with HMAC-SHA256 hash chaining for cryptographic tamper-evidence
        try:
            import hmac
            import hashlib
            db_path = get_db_path()
            # Normalize parameters to sqlite-supported primitives
            norm_user_id = int(user_id) if isinstance(user_id, (int, float)) and not isinstance(user_id, bool) else (None if user_id is None else str(user_id))
            norm_username = str(username) if username is not None else None
            norm_role = str(role) if role is not None else None
            norm_resource = str(resource) if resource is not None else None
            norm_req_id = str(req_id) if req_id is not None else None
            norm_duration_ms = int(duration_ms) if isinstance(duration_ms, (int, float)) and not isinstance(duration_ms, bool) else None

            conn = sqlite3.connect(db_path, timeout=15.0, check_same_thread=False)
            try:
                cursor = conn.cursor()
                cursor.execute("SELECT entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1")
                last_row = cursor.fetchone()
                prev_hash = last_row[0] if (last_row and last_row[0]) else "GENESIS_ROOT_HASH"
                
                timestamp_str = datetime.now(timezone.utc).isoformat()
                data_to_hash = f"{prev_hash}|{timestamp_str}|{norm_user_id}|{norm_username}|{norm_role}|{action}|{component}|{norm_resource}|{status}|{norm_req_id}|{norm_duration_ms}|{serialized_meta}"
                entry_hash = hmac.new(
                    settings.SECRET_KEY.encode("utf-8"),
                    data_to_hash.encode("utf-8"),
                    hashlib.sha256
                ).hexdigest()

                cursor.execute("""
                    INSERT INTO audit_logs (
                        timestamp, user_id, username, role, action, component, 
                        resource, status, request_id, duration_ms, metadata_json,
                        previous_hash, entry_hash
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    timestamp_str, norm_user_id, norm_username, norm_role, action, component,
                    norm_resource, status, norm_req_id, norm_duration_ms, serialized_meta,
                    prev_hash, entry_hash
                ))
                conn.commit()
            finally:
                conn.close()
        except Exception as e:
            # Fail-safe: Log error to stderr but prevent crashing main application thread
            logger.error(f"Fail-Safe Audit Logging Alert: Database insert failed: {e}")

    @staticmethod
    def query_audit_logs(
        action: Optional[str] = None,
        username: Optional[str] = None,
        status: Optional[str] = None,
        request_id: Optional[str] = None,
        search: Optional[str] = None,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: int = 200
    ) -> List[Dict[str, Any]]:
        """Queries local audit logs using parameterized queries for admin dashboards."""
        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            cursor = conn.cursor()
            query = "SELECT * FROM audit_logs WHERE 1=1"
            params = []
            
            if action:
                query += " AND action = ?"
                params.append(action)
            if username:
                query += " AND username = ?"
                params.append(username)
            if status:
                query += " AND status = ?"
                params.append(status)
            if request_id:
                query += " AND request_id = ?"
                params.append(request_id)
            if start_date:
                query += " AND timestamp >= ?"
                params.append(start_date)
            if end_date:
                query += " AND timestamp <= ?"
                params.append(end_date)
            if search:
                query += " AND (username LIKE ? OR action LIKE ? OR component LIKE ? OR request_id LIKE ?)"
                search_param = f"%{search}%"
                params.extend([search_param, search_param, search_param, search_param])
                
            query += " ORDER BY id DESC LIMIT ?"
            params.append(limit)
            
            cursor.execute(query, params)
            rows = cursor.fetchall()
            return [dict(row) for row in rows]
        finally:
            conn.close()

    @staticmethod
    def verify_chain_integrity() -> Dict[str, Any]:
        """Recalculates cryptographic HMAC hash chain across all audit entries to verify tamper-evidence."""
        import hmac
        import hashlib
        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM audit_logs ORDER BY id ASC")
            rows = cursor.fetchall()
            
            expected_prev = "GENESIS_ROOT_HASH"
            total = len(rows)
            
            for row in rows:
                row_dict = dict(row)
                prev_h = row_dict.get("previous_hash")
                entry_h = row_dict.get("entry_hash")
                
                # Unchained legacy records
                if not entry_h:
                    continue

                if prev_h != expected_prev:
                    return {
                        "status": "TAMPERED",
                        "total_records": total,
                        "tampered_record_id": row_dict["id"],
                        "reason": f"Previous hash mismatch on record ID {row_dict['id']}"
                    }
                    
                data_to_hash = f"{prev_h}|{row_dict['timestamp']}|{row_dict['user_id']}|{row_dict['username']}|{row_dict['role']}|{row_dict['action']}|{row_dict['component']}|{row_dict['resource']}|{row_dict['status']}|{row_dict['request_id']}|{row_dict['duration_ms']}|{row_dict['metadata_json']}"
                expected_entry = hmac.new(
                    settings.SECRET_KEY.encode("utf-8"),
                    data_to_hash.encode("utf-8"),
                    hashlib.sha256
                ).hexdigest()

                if entry_h != expected_entry:
                    return {
                        "status": "TAMPERED",
                        "total_records": total,
                        "tampered_record_id": row_dict["id"],
                        "reason": f"Entry hash mismatch on record ID {row_dict['id']}"
                    }
                    
                expected_prev = entry_h

            return {
                "status": "INTACT",
                "total_records": total,
                "tampered_record_id": None,
                "reason": "Cryptographic HMAC chain verified successfully across all audit entries."
            }
        finally:
            conn.close()
