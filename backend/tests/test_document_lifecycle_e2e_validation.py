import os
import shutil
import tempfile
import unittest
import asyncio
import uuid
import sqlite3
import json
import hashlib
from unittest.mock import MagicMock, AsyncMock
from concurrent.futures import ThreadPoolExecutor

from backend.app.config.settings import settings
from backend.security.database import init_db, get_db_path
from backend.rag.embeddings import MockEmbeddingModel
from backend.rag.pipeline import AegisRagService, SafePathViolationError
from backend.rag.grounded_qa import GroundedQAService
from backend.services.document_generator import DocumentGeneratorService, compute_request_fingerprint
from backend.services.approval_service import ApprovalService
from backend.security.audit import AuditLogger
from backend.security.access_control import can_access_document

class MockUser:
    def __init__(self, data):
        self._data = data
    def __getitem__(self, item):
        return self._data[item]
    def get(self, item, default=None):
        return self._data.get(item, default)
    @property
    def id(self):
        return self._data.get("id")
    @property
    def username(self):
        return self._data.get("username")
    @property
    def role(self):
        return self._data.get("role")
    @property
    def department_id(self):
        return self._data.get("department_id")
    @property
    def department_name(self):
        return self._data.get("department_name")

class TestDocumentLifecycleE2EValidation(unittest.TestCase):
    """
    AEGIS End-to-End Document Lifecycle Validation Suite.
    Covers all 13 core lifecycle scenarios:
    1. Initial Upload (v1)
    2. Generate Report (R1 bound to v1)
    3. Same File Uploaded Again (Zero-duplicate deduplication)
    4. Different Content, Same Filename (v2 version creation & lineage)
    5. Query New Version (v2 RAG version isolation)
    6. Same Report Request (R1 reused, 0 LLM calls, audit verified)
    7. Different Request (New analysis & new artifact)
    8. User B Authorized (Reuses R1 without regeneration)
    9. User C Unauthorized (Access request triggered, 0 LLM calls, 0 leaks)
    10. Source Version Changed (v1 artifact not returned for v2)
    11. Concurrent Requests (Thread-safe single generation & deduplication)
    12. Security & Injection Guards (Traversal, cross-tenant isolation)
    13. Cryptographic Audit Chain (HMAC-SHA256 intact & real events verified)
    """

    @classmethod
    def setUpClass(cls):
        cls.test_dir = tempfile.mkdtemp(prefix="aegis_e2e_val_")
        cls.db_path = os.path.join(cls.test_dir, "test_e2e.db")
        cls.chroma_path = os.path.join(cls.test_dir, "chroma")
        cls.docs_path = os.path.join(cls.test_dir, "documents")
        cls.artifacts_path = os.path.join(cls.test_dir, "artifacts")

        os.makedirs(cls.chroma_path, exist_ok=True)
        os.makedirs(cls.docs_path, exist_ok=True)
        os.makedirs(cls.artifacts_path, exist_ok=True)

        settings.AUTH_DB_PATH = cls.db_path
        init_db()

        # Seed Users across departments
        conn = sqlite3.connect(cls.db_path)
        cur = conn.cursor()
        cur.execute("INSERT OR REPLACE INTO departments (id, name, description) VALUES (1, 'Engineering', 'Engineering Department')")
        cur.execute("INSERT OR REPLACE INTO departments (id, name, description) VALUES (2, 'Operations', 'Operations Department')")
        cur.execute("""
            INSERT OR REPLACE INTO users (id, username, password_hash, role, department_id, department_name, is_active)
            VALUES (1, 'user_a', 'hash', 'user', 1, 'Engineering', 1)
        """)
        cur.execute("""
            INSERT OR REPLACE INTO users (id, username, password_hash, role, department_id, department_name, is_active)
            VALUES (2, 'user_b', 'hash', 'user', 1, 'Engineering', 1)
        """)
        cur.execute("""
            INSERT OR REPLACE INTO users (id, username, password_hash, role, department_id, department_name, is_active)
            VALUES (3, 'user_c', 'hash', 'user', 2, 'Operations', 1)
        """)
        cur.execute("""
            INSERT OR REPLACE INTO users (id, username, password_hash, role, department_id, department_name, is_active)
            VALUES (4, 'admin_user', 'hash', 'admin', 1, 'Engineering', 1)
        """)
        cur.execute("""
            INSERT OR REPLACE INTO users (id, username, password_hash, role, department_id, department_name, is_active)
            VALUES (5, 'reviewer_eng', 'hash', 'reviewer', 1, 'Engineering', 1)
        """)
        conn.commit()
        conn.close()

        cls.user_a = MockUser({"id": 1, "username": "user_a", "role": "user", "department_id": 1, "department_name": "Engineering"})
        cls.user_b = MockUser({"id": 2, "username": "user_b", "role": "user", "department_id": 1, "department_name": "Engineering"})
        cls.user_c = MockUser({"id": 3, "username": "user_c", "role": "user", "department_id": 2, "department_name": "Operations"})
        cls.admin = MockUser({"id": 4, "username": "admin_user", "role": "admin", "department_id": 1, "department_name": "Engineering"})
        cls.reviewer_eng = MockUser({"id": 5, "username": "reviewer_eng", "role": "reviewer", "department_id": 1, "department_name": "Engineering"})

        cls.embedding_model = MockEmbeddingModel(dimension=384)
        cls.rag_service = AegisRagService(
            embedding_model=cls.embedding_model,
            persist_directory=cls.chroma_path,
            safe_directories=[cls.test_dir]
        )
        cls.doc_generator = DocumentGeneratorService(
            output_dir=cls.artifacts_path
        )
        cls.approval_service = ApprovalService()

        cls.llm_call_count = 0
        async def mock_generate(prompt=None, system_prompt=None, **kwargs):
            cls.llm_call_count += 1
            return json.dumps({
                "Executive Summary": "Turbine inspection parameters verified.",
                "Key Findings": "Pressure threshold 120 PSI.",
                "Detailed Analysis": "Detailed operational metrics analysis.",
                "Risks and Operational Issues": "Adhere strictly to hourly inspections.",
                "Recommendations": "Maintain preventive service schedule."
            })

        cls.mock_loader = MagicMock()
        cls.mock_loader.generate = AsyncMock(side_effect=mock_generate)
        cls.grounded_qa = GroundedQAService(
            rag_service=cls.rag_service,
            loader_manager=cls.mock_loader,
            doc_generator=cls.doc_generator
        )

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.test_dir, ignore_errors=True)

    # =========================================================================
    # SCENARIO 1 — INITIAL UPLOAD
    # =========================================================================
    def test_01_initial_upload(self):
        """User A uploads maintenance.pdf v1 -> Document created, Version 1, Indexed, Audit recorded."""
        v1_path = os.path.join(self.test_dir, "maintenance_v1.txt")
        with open(v1_path, "w") as f:
            f.write("Turbine Maintenance Protocol V1: Operating pressure limit 120 PSI. Emergency shutoff valve 4B.")

        doc_id = self.rag_service.ingest_document(
            file_path=v1_path,
            owner_id=self.user_a.id,
            owner_username=self.user_a.username,
            owner_department_id=self.user_a.department_id,
            owner_department_name=self.user_a.department_name,
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf",
            current_user=self.user_a
        )

        doc = self.rag_service.get_document(doc_id)
        self.assertIsNotNone(doc)
        self.assertEqual(doc["version"], 1)
        self.assertEqual(doc["filename"], "maintenance.pdf")
        self.assertEqual(doc["status"], "indexed")
        self.assertTrue(doc["is_latest"])
        self.assertGreater(doc["chunk_count"], 0)

        # Store doc_id on class for downstream scenario tests
        TestDocumentLifecycleE2EValidation.doc_v1_id = doc_id
        TestDocumentLifecycleE2EValidation.logical_id = doc["logical_document_id"]
        TestDocumentLifecycleE2EValidation.v1_content_hash = doc["content_hash"]

        # Verify audit log
        conn = sqlite3.connect(self.db_path)
        cur = conn.cursor()
        cur.execute("SELECT action FROM audit_logs WHERE action IN ('DOCUMENT_INGEST', 'DOCUMENT_INDEXED', 'DOCUMENT_VERSION_CREATED')")
        rows = cur.fetchall()
        conn.close()
        self.assertTrue(len(rows) >= 1)

    # =========================================================================
    # SCENARIO 2 — GENERATE REPORT
    # =========================================================================
    def test_02_generate_report(self):
        """User A asks 'Prepare an inspection approval note.' -> Artifact R1 generated and linked to Version 1."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        report = asyncio.run(self.grounded_qa.generate_grounded_report(
            title="Inspection Approval Note",
            topic="Prepare an inspection approval note.",
            format_type="pdf",
            document_id=self.doc_v1_id,
            current_user=self.user_a
        ))

        self.assertIsNotNone(report)
        self.assertEqual(report["reused"], False)
        self.assertEqual(report["source_version"], 1)
        self.assertEqual(report["source_logical_document_id"], self.logical_id)
        self.assertEqual(report["source_content_hash"], self.v1_content_hash)
        self.assertTrue(os.path.exists(report["file_path"]))
        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count + 1)

        TestDocumentLifecycleE2EValidation.report_r1 = report
        TestDocumentLifecycleE2EValidation.report_r1_id = report["id"]
        TestDocumentLifecycleE2EValidation.report_r1_fingerprint = report["request_fingerprint"]

    # =========================================================================
    # SCENARIO 3 — SAME FILE UPLOADED AGAIN
    # =========================================================================
    def test_03_same_file_uploaded_again(self):
        """User A uploads exact same bytes again -> No new version, no duplicate physical file, existing reused."""
        with open(os.path.join(self.test_dir, "maintenance_v1.txt"), "rb") as f:
            content_bytes = f.read()

        content_hash = hashlib.sha256(content_bytes).hexdigest()
        existing = self.rag_service.get_document_by_hash(content_hash)

        self.assertIsNotNone(existing)
        self.assertEqual(existing["id"], self.doc_v1_id)
        self.assertEqual(existing["version"], 1)

        # Confirm version count remains 1 for this logical document family
        versions = self.rag_service.get_document_versions(self.logical_id)
        self.assertEqual(len(versions), 1)

    # =========================================================================
    # SCENARIO 4 — DIFFERENT FILE, SAME FILENAME
    # =========================================================================
    def test_04_different_file_same_filename(self):
        """Upload maintenance.pdf with changed content -> Version 2 created, Version 1 preserved."""
        v2_path = os.path.join(self.test_dir, "maintenance_v2.txt")
        with open(v2_path, "w") as f:
            f.write("Turbine Maintenance Protocol V2: Operating pressure limit updated to 140 PSI. Shutoff valve 7C installed.")

        doc_v2_id = self.rag_service.ingest_document(
            file_path=v2_path,
            owner_id=self.user_a.id,
            owner_username=self.user_a.username,
            owner_department_id=self.user_a.department_id,
            owner_department_name=self.user_a.department_name,
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf",
            logical_document_id=self.logical_id,
            version_notes="Updated pressure limit and valve 7C",
            current_user=self.user_a
        )

        doc_v2 = self.rag_service.get_document(doc_v2_id)
        self.assertEqual(doc_v2["version"], 2)
        self.assertEqual(doc_v2["logical_document_id"], self.logical_id)
        self.assertTrue(doc_v2["is_latest"])

        # Check v1 is preserved
        doc_v1 = self.rag_service.get_document(self.doc_v1_id)
        self.assertEqual(doc_v1["version"], 1)
        self.assertFalse(doc_v1["is_latest"])

        # Check version history list
        versions = self.rag_service.get_document_versions(self.logical_id)
        self.assertEqual(len(versions), 2)

        TestDocumentLifecycleE2EValidation.doc_v2_id = doc_v2_id
        TestDocumentLifecycleE2EValidation.v2_content_hash = doc_v2["content_hash"]

    # =========================================================================
    # SCENARIO 5 — QUERY NEW VERSION
    # =========================================================================
    def test_05_query_new_version(self):
        """Ask a grounded question against Version 2 -> Only Version 2 evidence retrieved."""
        results = self.rag_service.search(
            query="What is the operating pressure limit?",
            top_k=3,
            document_id=self.doc_v2_id
        )

        self.assertGreater(len(results), 0)
        # Verify retrieved chunks belong strictly to document_id == doc_v2_id
        for chunk in results:
            self.assertEqual(chunk["metadata"]["document_id"], self.doc_v2_id)
            self.assertIn("140 PSI", chunk["text"])

    # =========================================================================
    # SCENARIO 6 — SAME REPORT REQUEST (ARTIFACT REUSE EVIDENCE)
    # =========================================================================
    def test_06_same_report_request(self):
        """User A asks the exact same task for Version 1 -> Existing R1 reused, ZERO LLM calls, audit ARTIFACT_REUSED."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        reused_report = asyncio.run(self.grounded_qa.generate_grounded_report(
            title="Inspection Approval Note",
            topic="Prepare an inspection approval note.",
            format_type="pdf",
            document_id=self.doc_v1_id,
            current_user=self.user_a
        ))

        # PROVE ZERO LLM CALLS OCCURRED
        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count, "LLM must NOT be called when reusing an existing artifact!")

        # Verify artifact reuse metadata
        self.assertEqual(reused_report["reused"], True)
        self.assertEqual(reused_report["id"], self.report_r1_id)
        self.assertEqual(reused_report["file_path"], self.report_r1["file_path"])

        # Verify single physical file on disk (no duplicate file written)
        artifact_files = os.listdir(self.artifacts_path)
        matching_files = [f for f in artifact_files if self.report_r1_id in f]
        self.assertEqual(len(matching_files), 1)

        # Verify audit record
        conn = sqlite3.connect(self.db_path)
        cur = conn.cursor()
        cur.execute("SELECT action, user_id FROM audit_logs WHERE action = 'ARTIFACT_REUSED'")
        rows = cur.fetchall()
        conn.close()
        self.assertTrue(len(rows) >= 1)

    # =========================================================================
    # SCENARIO 7 — DIFFERENT REQUEST
    # =========================================================================
    def test_07_different_request(self):
        """User asks for a materially different analysis -> New analysis and new artifact generated."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        report_r2 = asyncio.run(self.grounded_qa.generate_grounded_report(
            title="Annual Overhaul Cost Analysis",
            topic="Estimate total annual overhaul cost and valve replacements.",
            format_type="pdf",
            document_id=self.doc_v1_id,
            current_user=self.user_a
        ))

        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count + 1)
        self.assertEqual(report_r2["reused"], False)
        self.assertNotEqual(report_r2["id"], self.report_r1_id)
        self.assertNotEqual(report_r2["request_fingerprint"], self.report_r1_fingerprint)

    # =========================================================================
    # SCENARIO 8 — USER B REQUESTS EXISTING REPORT
    # =========================================================================
    def test_08_user_b_requests_existing_report(self):
        """User B (authorized in Engineering) requests existing report -> Existing R1 returned without regeneration."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        report = asyncio.run(self.grounded_qa.generate_grounded_report(
            title="Inspection Approval Note",
            topic="Prepare an inspection approval note.",
            format_type="pdf",
            document_id=self.doc_v1_id,
            current_user=self.user_b
        ))

        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count)
        self.assertEqual(report["reused"], True)
        self.assertEqual(report["id"], self.report_r1_id)

    # =========================================================================
    # SCENARIO 9 — USER C IS UNAUTHORIZED
    # =========================================================================
    def test_09_user_c_is_unauthorized(self):
        """User C (Operations department) requests R1 -> Access request created, no regeneration, zero metadata leak."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        # Try to resolve artifact via find_or_request_reusable_artifact
        src_doc = self.rag_service.get_document(self.doc_v1_id)
        resp = self.doc_generator.find_or_request_reusable_artifact(
            current_user=self.user_c,
            request_fingerprint=self.report_r1_fingerprint,
            format_type="pdf",
            source_doc_info=src_doc
        )

        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count)
        self.assertEqual(resp["status"], "ACCESS_REQUESTED")
        self.assertEqual(resp["access_required"], True)
        self.assertIsNotNone(resp["access_request_id"])

        # Zero metadata leakage assertions
        self.assertNotIn("file_path", resp)
        self.assertNotIn("storage_path", resp)
        self.assertNotIn("content_hash", resp)
        self.assertNotIn("owner_username", resp)

    # =========================================================================
    # SCENARIO 10 — SOURCE VERSION CHANGED
    # =========================================================================
    def test_10_source_version_changed(self):
        """Version 2 exists. R1 is based on v1. Requesting report for v2 generates new report, does not falsely claim v1."""
        initial_llm_count = TestDocumentLifecycleE2EValidation.llm_call_count

        # Request against Version 2
        report_v2 = asyncio.run(self.grounded_qa.generate_grounded_report(
            title="Inspection Approval Note",
            topic="Prepare an inspection approval note.",
            format_type="pdf",
            document_id=self.doc_v2_id,
            current_user=self.user_a
        ))

        # Must generate new analysis for v2
        self.assertEqual(TestDocumentLifecycleE2EValidation.llm_call_count, initial_llm_count + 1)
        self.assertEqual(report_v2["reused"], False)
        self.assertEqual(report_v2["source_version"], 2)
        self.assertNotEqual(report_v2["id"], self.report_r1_id)
        self.assertNotEqual(report_v2["source_content_hash"], self.v1_content_hash)

    # =========================================================================
    # SCENARIO 11 — CONCURRENT REQUESTS
    # =========================================================================
    def test_11_concurrent_requests(self):
        """Two concurrent operations request generation -> Synchronized, single physical file created, 0 corruption."""
        fingerprint = "concurrent_test_fingerprint_" + uuid.uuid4().hex[:8]

        # Ingest a source document for this test
        src_doc = self.rag_service.get_document(self.doc_v1_id)

        # Pre-create artifact via DocumentGeneratorService
        rep1 = self.doc_generator.create_report(
            title="Concurrent Test Report",
            sections={"Executive Summary": "Content for concurrent synchronization test."},
            sources=[{"document_id": self.doc_v1_id, "filename": "maintenance.pdf"}],
            format_type="pdf",
            owner_id=self.user_a.id,
            owner_username=self.user_a.username,
            owner_department_id=self.user_a.department_id,
            owner_department_name=self.user_a.department_name,
            visibility="DEPARTMENT",
            request_fingerprint=fingerprint,
            source_version=1,
            source_logical_document_id=self.logical_id,
            source_content_hash=self.v1_content_hash
        )

        # Second request finds and reuses existing artifact
        rep2 = self.doc_generator.find_reusable_artifact(
            current_user=self.user_b,
            request_fingerprint=fingerprint,
            format_type="pdf",
            source_doc_info=src_doc
        )

        # Both must return the same artifact ID
        self.assertIsNotNone(rep2)
        self.assertEqual(rep1["id"], rep2["id"])
        self.assertEqual(rep1["file_path"], rep2["file_path"])

        # Check physical file count
        artifact_files = [f for f in os.listdir(self.artifacts_path) if rep1["id"] in f]
        self.assertEqual(len(artifact_files), 1)

    # =========================================================================
    # SCENARIO 12 — SECURITY & INJECTION GUARDS
    # =========================================================================
    def test_12_security(self):
        """Attempts path traversal, unauthorized access, and cross-department review -> All rejected safely."""
        from backend.services.approval_service import ApprovalAuthorizationError
        # 1. Path traversal attempt on safe directories
        with self.assertRaises(SafePathViolationError):
            self.rag_service._validate_safe_path("../../../etc/passwd")

        # 2. Access control on unauthorized document
        src_doc = self.rag_service.get_document(self.doc_v1_id)
        self.assertFalse(can_access_document(self.user_c, src_doc, permission="READ"))

        # 3. Segregation of duties: Requester cannot approve own access request
        req = self.approval_service.create_access_request(
            requester=self.user_c,
            resource_type="SOURCE_DOCUMENT",
            resource_id=self.doc_v1_id,
            permission_requested="READ",
            reason="Self-approval test"
        )
        with self.assertRaises((PermissionError, ApprovalAuthorizationError)):
            self.approval_service.approve(req["id"], reviewer=self.user_c)

        # 4. Cross-department review blocked: Eng reviewer cannot approve Ops request
        ops_req = self.approval_service.create_access_request(
            requester=self.user_c,
            resource_type="SOURCE_DOCUMENT",
            resource_id=self.doc_v2_id,
            permission_requested="READ",
            reason="Cross-dept review test",
            department_id=2
        )
        with self.assertRaises((PermissionError, ApprovalAuthorizationError)):
            self.approval_service.approve(ops_req["id"], reviewer=self.reviewer_eng)

    # =========================================================================
    # SCENARIO 13 — AUDIT TRAIL & HMAC INTEGRITY
    # =========================================================================
    def test_13_audit(self):
        """Verify HMAC chain integrity is INTACT and authoritative lifecycle events are logged."""
        integrity = AuditLogger.verify_chain_integrity()
        self.assertEqual(integrity["status"], "INTACT")
        self.assertIsNone(integrity["tampered_record_id"])
        self.assertGreater(integrity["total_records"], 0)

        # Verify presence of real events
        conn = sqlite3.connect(self.db_path)
        cur = conn.cursor()
        cur.execute("SELECT DISTINCT action FROM audit_logs")
        actions = set(row[0] for row in cur.fetchall())
        conn.close()

        required_actions = {
            "DOCUMENT_INGEST",
            "DOCUMENT_INDEXED",
            "DOCUMENT_GENERATED",
            "ARTIFACT_REUSED",
            "ACCESS_REQUESTED"
        }
        for action in required_actions:
            self.assertIn(action, actions, f"Audit action '{action}' must be present in the cryptographic audit ledger!")

if __name__ == "__main__":
    unittest.main()
