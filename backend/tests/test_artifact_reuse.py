import os
import shutil
import tempfile
import unittest
import asyncio
import uuid
import sqlite3
import json
from unittest.mock import MagicMock, AsyncMock, patch

from backend.app.config.settings import settings
from backend.security.database import init_db, get_db_path
from backend.rag.embeddings import MockEmbeddingModel
from backend.rag.pipeline import AegisRagService
from backend.rag.grounded_qa import GroundedQAService
from backend.services.document_generator import DocumentGeneratorService, compute_request_fingerprint
from backend.services.approval_service import ApprovalService
from backend.security.audit import AuditLogger
from backend.security.dependencies import get_current_user
from fastapi.testclient import TestClient
from backend.app.main import app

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

class TestAegisArtifactReuse(unittest.TestCase):
    """
    Verification test suite for AEGIS Phase 3: Generated Artifact Reuse.
    Covers:
    1. same source version + same request -> reuse
    2. same source version + different request -> new analysis
    3. different source version + same request -> new analysis
    4. stale artifact not returned as current
    5. authorized user can reuse
    6. unauthorized user cannot reuse
    7. no duplicate physical artifact created
    8. concurrent identical requests do not create duplicate artifacts
    9. approved artifact reuse
    10. rejected artifact not reused incorrectly
    11. HITL approval remains version-bound
    12. audit event generated
    13. HMAC chain intact
    14. existing generated document tests still pass
    """

    @classmethod
    def setUpClass(cls):
        cls.test_dir = tempfile.mkdtemp()
        cls.vectorstore_path = os.path.join(cls.test_dir, "test_vectorstore")
        cls.docs_dir = os.path.join(cls.test_dir, "test_docs")
        cls.generated_dir = os.path.join(cls.test_dir, "test_generated")
        os.makedirs(cls.vectorstore_path, exist_ok=True)
        os.makedirs(cls.docs_dir, exist_ok=True)
        os.makedirs(cls.generated_dir, exist_ok=True)

        cls.v1_path = os.path.join(cls.docs_dir, "maintenance.pdf")
        with open(cls.v1_path, "w", encoding="utf-8") as f:
            f.write("Maintenance Manual Version 1: Check turbine pressure every 4 hours. Maximum threshold 140 PSI.")

        cls.v2_path = os.path.join(cls.docs_dir, "maintenance_v2.pdf")
        with open(cls.v2_path, "w", encoding="utf-8") as f:
            f.write("Maintenance Manual Version 2: Check turbine pressure every 2 hours. Maximum threshold 160 PSI. Cooling delta adjusted.")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.test_dir, ignore_errors=True)

    def setUp(self):
        self.orig_auth_db = settings.AUTH_DB_PATH
        self.db_path = os.path.join(self.test_dir, f"test_reuse_{uuid.uuid4().hex[:8]}.db")
        settings.AUTH_DB_PATH = self.db_path
        init_db()

        self.embedding_model = MockEmbeddingModel(dimension=384)
        self.rag_service = AegisRagService(
            embedding_model=self.embedding_model,
            persist_directory=self.vectorstore_path,
            safe_directories=[self.test_dir]
        )
        if self.rag_service.collection.count() > 0:
            all_ids = self.rag_service.collection.get()["ids"]
            if all_ids:
                self.rag_service.collection.delete(ids=all_ids)

        self.mock_loader = MagicMock()
        self.mock_loader.generate = AsyncMock(return_value=json.dumps({
            "Executive Summary": "Turbine inspection parameters verified.",
            "Key Findings": "Pressure threshold 140 PSI.",
            "Detailed Analysis": "Detailed operational metrics analysis.",
            "Risks and Operational Issues": "Adhere strictly to hourly inspections.",
            "Recommendations": "Maintain preventive service schedule."
        }))

        self.doc_generator = DocumentGeneratorService(output_dir=self.generated_dir)
        self.qa_service = GroundedQAService(
            rag_service=self.rag_service,
            loader_manager=self.mock_loader,
            doc_generator=self.doc_generator
        )

        self.client = TestClient(app)
        self.user_a = MockUser({"id": 101, "username": "engineer_a", "role": "user", "department_id": 1, "department_name": "Engineering"})
        self.user_b = MockUser({"id": 102, "username": "engineer_b", "role": "user", "department_id": 1, "department_name": "Engineering"})
        self.user_c = MockUser({"id": 103, "username": "finance_c", "role": "user", "department_id": 2, "department_name": "Finance"})
        self.admin = MockUser({"id": 999, "username": "admin", "role": "admin", "department_id": 1, "department_name": "Engineering"})

    def tearDown(self):
        app.dependency_overrides.clear()
        settings.AUTH_DB_PATH = self.orig_auth_db
        if os.path.exists(self.db_path):
            try:
                os.remove(self.db_path)
            except Exception:
                pass

    def test_01_same_source_version_same_request_reuses_artifact(self):
        """1. Same source version + same request -> reuses existing artifact without re-running LLM."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # First request: generates Report R1
        res1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))
        self.assertFalse(res1.get("reused", False))
        self.assertEqual(self.mock_loader.generate.call_count, 1)
        r1_id = res1["id"]
        r1_file = res1["file_path"]
        self.assertTrue(os.path.exists(r1_file))

        # Second request: identical source version + identical analytical intent
        res2 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare an inspection approval note.",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        # Must reuse R1
        self.assertTrue(res2.get("reused", False))
        self.assertEqual(res2["id"], r1_id)
        self.assertEqual(res2["reused_artifact_id"], r1_id)
        # LLM call count must STILL be 1 (zero additional LLM calls)
        self.assertEqual(self.mock_loader.generate.call_count, 1)

    def test_02_same_source_version_different_request_triggers_new_analysis(self):
        """2. Same source version + different request -> triggers new analysis and creates distinct artifact."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # Request 1: Inspection approval note
        res1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))
        self.assertFalse(res1.get("reused", False))

        # Request 2: Materially different engineering calculation request
        self.mock_loader.generate.return_value = json.dumps({
            "Executive Summary": "Vibration deviation calculated at 4.2mm/s.",
            "Key Findings": "Thermodynamic cooling delta exceeds threshold.",
            "Detailed Analysis": "Vibration harmonic frequency analysis.",
            "Risks and Operational Issues": "Bearing wear risk.",
            "Recommendations": "Re-align turbine shaft."
        })
        res2 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Vibration Deviation Analysis",
            topic="Calculate vibration deviation and prepare an engineering analysis report",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        self.assertFalse(res2.get("reused", False))
        self.assertNotEqual(res1["id"], res2["id"])
        self.assertEqual(self.mock_loader.generate.call_count, 2)

    def test_03_different_source_version_same_request_triggers_new_analysis(self):
        """3. Different source version + same request -> triggers new analysis."""
        # Ingest Version 1
        doc_v1_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # Generate report on Version 1
        res1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_v1_id,
            current_user=self.user_a
        ))
        self.assertFalse(res1.get("reused", False))

        # Ingest Version 2 (same filename, modified content)
        doc_v2_id = self.rag_service.ingest_document(
            self.v2_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )
        self.assertNotEqual(doc_v1_id, doc_v2_id)

        # Request report on Version 2
        res2 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_v2_id,
            current_user=self.user_a
        ))

        # Must NOT reuse V1 artifact for V2
        self.assertFalse(res2.get("reused", False))
        self.assertNotEqual(res1["id"], res2["id"])
        self.assertEqual(self.mock_loader.generate.call_count, 2)

    def test_04_stale_artifact_not_returned_as_current_version(self):
        """4. Stale artifact from V1 is not returned when querying active/current document family."""
        doc_v1_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        res_v1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_v1_id,
            current_user=self.user_a
        ))

        # Upload Version 2
        doc_v2_id = self.rag_service.ingest_document(
            self.v2_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # Request by filename / active document family
        res_current = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_v2_id,
            current_user=self.user_a
        ))

        self.assertFalse(res_current.get("reused", False))
        self.assertNotEqual(res_v1["id"], res_current["id"])

        # Specifically querying historical V1 doc_id can still reuse V1 artifact
        res_v1_retry = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_v1_id,
            current_user=self.user_a
        ))
        self.assertTrue(res_v1_retry.get("reused", False))
        self.assertEqual(res_v1_retry["id"], res_v1["id"])

    def test_05_authorized_colleague_can_reuse_department_artifact(self):
        """5. Authorized colleague in the same department can reuse department-level artifact."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # User A generates report
        res_a = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))
        self.assertFalse(res_a.get("reused", False))

        # User B (same department) requests the report
        res_b = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_b
        ))

        self.assertTrue(res_b.get("reused", False))
        self.assertEqual(res_b["id"], res_a["id"])

    def test_06_unauthorized_user_cannot_reuse_or_detect_confidential_artifact(self):
        """6. Unauthorized user cannot reuse private artifact or detect its existence."""
        # User A ingests PRIVATE document
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="PRIVATE",
            original_filename="maintenance.pdf"
        )

        # User A generates report
        res_a = asyncio.run(self.qa_service.generate_grounded_report(
            title="Confidential Turbine Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))
        self.assertIsNotNone(res_a)

        # User C (Finance department, unauthorized) attempts to generate report on User A's private doc
        with self.assertRaises(PermissionError):
            asyncio.run(self.qa_service.generate_grounded_report(
                title="Confidential Turbine Report",
                topic="Prepare inspection approval note",
                format_type="pdf",
                document_id=doc_id,
                current_user=self.user_c
            ))

    def test_07_no_duplicate_physical_artifact_created(self):
        """7. Multiple reuse calls do not create duplicate physical files on disk."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        # Count initial files
        files_before = len(os.listdir(self.generated_dir))

        # Generate report 1
        res1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Turbine Inspection Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        files_after_1 = len(os.listdir(self.generated_dir))
        self.assertEqual(files_after_1, files_before + 1)

        # Re-request 4 times
        for _ in range(4):
            res = asyncio.run(self.qa_service.generate_grounded_report(
                title="Turbine Inspection Report",
                topic="Prepare inspection approval note",
                format_type="pdf",
                document_id=doc_id,
                current_user=self.user_a
            ))
            self.assertTrue(res.get("reused", False))

        files_after_5 = len(os.listdir(self.generated_dir))
        # Total files on disk must remain strictly 1
        self.assertEqual(files_after_5, files_after_1)

    def test_08_concurrent_identical_requests_do_not_create_duplicate_artifacts(self):
        """8. Concurrent identical requests do not create duplicate artifacts."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        files_before = len(os.listdir(self.generated_dir))

        async def run_concurrent():
            tasks = [
                self.qa_service.generate_grounded_report(
                    title="Concurrent Turbine Report",
                    topic="Prepare inspection approval note",
                    format_type="pdf",
                    document_id=doc_id,
                    current_user=self.user_a
                )
                for _ in range(4)
            ]
            return await asyncio.gather(*tasks)

        results = asyncio.run(run_concurrent())
        self.assertEqual(len(results), 4)

        # All results must reference the same artifact ID
        first_id = results[0]["id"]
        for r in results:
            self.assertEqual(r["id"], first_id)

        files_after = len(os.listdir(self.generated_dir))
        self.assertEqual(files_after, files_before + 1)

    def test_09_approved_artifact_reuse(self):
        """9. Approved HITL artifact is reloaded and reused cleanly."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            original_filename="maintenance.pdf"
        )

        # Create report marked as APPROVED
        fingerprint = compute_request_fingerprint(
            task_type="DOCUMENT_ANALYSIS",
            topic_or_instructions="Prepare inspection approval note",
            format_type="pdf",
            source_doc_id=doc_id,
            source_content_hash=self.rag_service.get_document(doc_id)["content_hash"]
        )

        rep = self.doc_generator.create_report(
            title="Approved Turbine Report",
            sections={"Executive Summary": "Approved summary."},
            sources=[],
            format_type="pdf",
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            visibility="ORGANIZATION",
            source_document_ids=[doc_id],
            source_content_hash=self.rag_service.get_document(doc_id)["content_hash"],
            source_version=1,
            request_fingerprint=fingerprint,
            approval_id="appr_test_123",
            approval_status="APPROVED"
        )

        # Check reuse
        reused = self.doc_generator.find_reusable_artifact(
            request_fingerprint=fingerprint,
            format_type="pdf",
            source_doc_info=self.rag_service.get_document(doc_id),
            current_user=self.user_a
        )
        self.assertIsNotNone(reused)
        self.assertTrue(reused.get("reused", False))
        self.assertEqual(reused["id"], rep["id"])

    def test_10_rejected_artifact_not_reused_incorrectly(self):
        """10. Rejected HITL artifact is excluded from reuse."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            original_filename="maintenance.pdf"
        )

        fingerprint = compute_request_fingerprint(
            task_type="DOCUMENT_ANALYSIS",
            topic_or_instructions="Prepare rejected note",
            format_type="pdf",
            source_doc_id=doc_id,
            source_content_hash=self.rag_service.get_document(doc_id)["content_hash"]
        )

        rep = self.doc_generator.create_report(
            title="Rejected Turbine Report",
            sections={"Executive Summary": "Flawed summary."},
            sources=[],
            format_type="pdf",
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            visibility="ORGANIZATION",
            source_document_ids=[doc_id],
            source_content_hash=self.rag_service.get_document(doc_id)["content_hash"],
            source_version=1,
            request_fingerprint=fingerprint,
            approval_id="appr_rejected_456",
            approval_status="REJECTED"
        )

        # find_reusable_artifact must skip rejected artifact
        reused = self.doc_generator.find_reusable_artifact(
            request_fingerprint=fingerprint,
            format_type="pdf",
            source_doc_info=self.rag_service.get_document(doc_id),
            current_user=self.user_a
        )
        self.assertIsNone(reused)

    def test_11_hitl_approval_remains_version_bound(self):
        """11. HITL approval on V1 is not treated as approval for V2."""
        doc_v1_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            original_filename="maintenance.pdf"
        )

        doc_v1_info = self.rag_service.get_document(doc_v1_id)
        fingerprint_v1 = compute_request_fingerprint(
            task_type="DOCUMENT_ANALYSIS",
            topic_or_instructions="Prepare inspection note",
            format_type="pdf",
            source_doc_id=doc_v1_id,
            source_content_hash=doc_v1_info["content_hash"]
        )

        # V1 artifact approved
        self.doc_generator.create_report(
            title="Turbine Report V1",
            sections={"Executive Summary": "V1 verified."},
            sources=[],
            format_type="pdf",
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            visibility="ORGANIZATION",
            source_document_ids=[doc_v1_id],
            source_content_hash=doc_v1_info["content_hash"],
            source_version=1,
            request_fingerprint=fingerprint_v1,
            approval_id="appr_v1",
            approval_status="APPROVED"
        )

        # Ingest V2
        doc_v2_id = self.rag_service.ingest_document(
            self.v2_path,
            owner_id=101,
            owner_username="engineer_a",
            original_filename="maintenance.pdf"
        )
        doc_v2_info = self.rag_service.get_document(doc_v2_id)

        # Attempt to reuse with V2 doc info
        reused = self.doc_generator.find_reusable_artifact(
            request_fingerprint=fingerprint_v1,
            format_type="pdf",
            source_doc_info=doc_v2_info,
            current_user=self.user_a,
            require_latest=True
        )
        # Must return None because approval was for V1, not V2
        self.assertIsNone(reused)

    def test_12_audit_records_artifact_reused_event(self):
        """12. Audit ledger records ARTIFACT_REUSED event with safe identifiers."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="ORGANIZATION",
            original_filename="maintenance.pdf"
        )

        # Generate initially
        res1 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Audited Turbine Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        # Second call reuses artifact
        res2 = asyncio.run(self.qa_service.generate_grounded_report(
            title="Audited Turbine Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))
        self.assertTrue(res2.get("reused", False))

        # Check audit database for ARTIFACT_REUSED
        conn = sqlite3.connect(get_db_path())
        conn.row_factory = sqlite3.Row
        c = conn.cursor()
        c.execute("SELECT * FROM audit_logs WHERE action = 'ARTIFACT_REUSED' ORDER BY timestamp DESC LIMIT 1")
        row = c.fetchone()
        self.assertIsNotNone(row)
        meta = json.loads(row["metadata_json"])
        self.assertEqual(meta.get("reused_artifact_id"), res1["id"])
        self.assertEqual(meta.get("reused"), True)
        self.assertIn("request_fingerprint", meta)
        conn.close()

    def test_13_audit_ledger_hmac_chain_integrity(self):
        """13. Cryptographic HMAC audit chain integrity is verified as INTACT."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            original_filename="maintenance.pdf"
        )

        asyncio.run(self.qa_service.generate_grounded_report(
            title="HMAC Integrity Turbine Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        asyncio.run(self.qa_service.generate_grounded_report(
            title="HMAC Integrity Turbine Report",
            topic="Prepare inspection approval note",
            format_type="pdf",
            document_id=doc_id,
            current_user=self.user_a
        ))

        audit_status = AuditLogger.verify_chain_integrity()
        self.assertEqual(audit_status["status"], "INTACT")
        self.assertIsNone(audit_status.get("tampered_record_id"))

    def test_14_rest_api_generate_and_download_reused_artifact(self):
        """14. End-to-end FastAPI POST /documents/generate and GET /documents/generated/{id}/download."""
        doc_id = self.rag_service.ingest_document(
            self.v1_path,
            owner_id=101,
            owner_username="engineer_a",
            owner_department_id=1,
            owner_department_name="Engineering",
            visibility="DEPARTMENT",
            original_filename="maintenance.pdf"
        )

        app.dependency_overrides[get_current_user] = lambda: self.user_a

        with patch("backend.app.main.grounded_qa_service", self.qa_service):
            payload = {
                "title": "API Turbine Report",
                "topic": "Prepare inspection approval note",
                "format": "pdf",
                "document_id": doc_id
            }

            # 1. Initial generation
            resp1 = self.client.post("/documents/generate", json=payload)
            self.assertEqual(resp1.status_code, 200)
            data1 = resp1.json()
            self.assertFalse(data1.get("reused", False))
            art_id = data1["id"]

            # 2. Second request (reused)
            resp2 = self.client.post("/documents/generate", json=payload)
            self.assertEqual(resp2.status_code, 200)
            data2 = resp2.json()
            self.assertTrue(data2.get("reused", False))
            self.assertEqual(data2["id"], art_id)

            # 3. Download generated file
            dl_resp = self.client.get(f"/documents/generated/{art_id}/download")
            self.assertEqual(dl_resp.status_code, 200)
            self.assertEqual(dl_resp.headers.get("content-type"), "application/pdf")
            self.assertGreater(len(dl_resp.content), 0)

if __name__ == "__main__":
    unittest.main()
