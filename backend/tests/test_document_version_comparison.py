"""
AEGIS — Document Version Comparison & Incremental Indexing Test Suite (Phase 2)
Verifies page-level/chunk-level fingerprints, embedding reuse, diff metrics,
version-isolated RAG retrieval, error consistency, and audit integrity.
"""

import os
import io
import json
import time
import shutil
import sqlite3
import hashlib
import tempfile
import unittest
from fastapi.testclient import TestClient

from backend.app.main import app, rag_service
from backend.security.database import get_db_path, init_db
from backend.security.audit import AuditLogger
from backend.security.dependencies import get_current_user
from backend.app.config.settings import settings


class MockUser(dict):
    """Mock user object providing both dict and attribute access."""
    def __init__(self, data):
        super().__init__(data)
        self.__dict__.update(data)

    def get(self, key, default=None):
        return super().get(key, default)


class TestDocumentVersionComparisonAndIncrementalIndexing(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original_db_path = settings.AUTH_DB_PATH
        cls.test_dir = tempfile.mkdtemp()
        cls.db_path = os.path.join(cls.test_dir, "test_doc_comparison.db")
        settings.AUTH_DB_PATH = cls.db_path
        init_db()

        # Seed users in test database
        conn = sqlite3.connect(cls.db_path)
        try:
            conn.execute(
                "INSERT INTO users (id, username, password_hash, role, department_id, department_name, is_active) "
                "VALUES (101, 'engineer_alice', 'hash', 'engineer', 1, 'Engineering', 1)"
            )
            conn.execute(
                "INSERT INTO users (id, username, password_hash, role, department_id, department_name, is_active) "
                "VALUES (102, 'qa_bob', 'hash', 'analyst', 2, 'Quality Assurance', 1)"
            )
            conn.execute(
                "INSERT INTO users (id, username, password_hash, role, department_id, department_name, is_active) "
                "VALUES (1, 'admin', 'hash', 'admin', 1, 'Engineering', 1)"
            )
            conn.commit()
        finally:
            conn.close()

        cls.user_alice = MockUser({
            "id": 101,
            "username": "engineer_alice",
            "role": "engineer",
            "department_id": 1,
            "department_name": "Engineering"
        })
        cls.user_bob = MockUser({
            "id": 102,
            "username": "qa_bob",
            "role": "analyst",
            "department_id": 2,
            "department_name": "Quality Assurance"
        })

    @classmethod
    def tearDownClass(cls):
        settings.AUTH_DB_PATH = cls.original_db_path
        try:
            shutil.rmtree(cls.test_dir)
        except Exception:
            pass

    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.upload_dir = os.path.abspath("data/knowledge_base")
        os.makedirs(self.upload_dir, exist_ok=True)

    def tearDown(self):
        app.dependency_overrides.clear()

    def test_01_identical_document_comparison(self):
        """Test 1: Comparing identical document versions returns is_identical=True, pages_changed=0."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Generator Specs\nSection 1: Rated speed 3600 RPM.\n\n# Section 2\nNominal voltage 13.8 kV."
        
        resp = self.client.post(
            "/documents/upload",
            files={"file": ("gen_specs.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.assertEqual(resp.status_code, 200)
        doc_id = resp.json()["id"]

        # Compare document against itself
        comp_resp = self.client.get(f"/documents/{doc_id}/compare/{doc_id}")
        self.assertEqual(comp_resp.status_code, 200)
        diff = comp_resp.json()
        self.assertTrue(diff["is_identical"])
        self.assertEqual(diff["pages_changed"], 0)
        self.assertEqual(diff["pages_added"], 0)
        self.assertEqual(diff["pages_removed"], 0)

    def test_02_one_changed_page_comparison(self):
        """Test 2: Modifying one page records 1 page changed and reuses unchanged page embeddings."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        # Multi-section document simulating discrete pages
        doc_v1 = (
            "# Section 1: Overview\nStandard industrial gas turbine installation overview.\n\n"
            "# Section 2: Vibration Thresholds\nAllowable RMS vibration amplitude is 2.5 mm/s.\n\n"
            "# Section 3: Lubrication Protocol\nUse synthetic oil ISO VG 320 quarterly."
        ).encode("utf-8")

        doc_v2 = (
            "# Section 1: Overview\nStandard industrial gas turbine installation overview.\n\n"
            "# Section 2: Vibration Thresholds\nRevised allowable RMS vibration amplitude is 1.8 mm/s under ISO 10816-3.\n\n"
            "# Section 3: Lubrication Protocol\nUse synthetic oil ISO VG 320 quarterly."
        ).encode("utf-8")

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("turbine_manual.md", io.BytesIO(doc_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.assertEqual(resp1.status_code, 200)
        v1_id = resp1.json()["id"]

        # Upload revised version (Section 2 changed)
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("turbine_manual.md", io.BytesIO(doc_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT", "version_notes": "Updated vibration limits"}
        )
        self.assertEqual(resp2.status_code, 200)
        v2_id = resp2.json()["id"]
        self.assertEqual(resp2.json()["version"], 2)

        # Check comparison
        comp_resp = self.client.get(f"/documents/{v1_id}/compare/{v2_id}")
        self.assertEqual(comp_resp.status_code, 200)
        diff = comp_resp.json()
        self.assertFalse(diff["is_identical"])
        self.assertEqual(diff["pages_changed"], 1)
        self.assertEqual(diff["pages_unchanged"], 2)
        self.assertEqual(diff["pages_added"], 0)
        self.assertEqual(diff["pages_removed"], 0)
        self.assertTrue(diff["chunks_reused"] > 0)

    def test_03_added_page_comparison(self):
        """Test 3: Adding a new section/page reports 1 added page."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        doc_v1 = (
            "# Section 1: Introduction\nBasic system operation.\n\n"
            "# Section 2: Controls\nPID controller parameters."
        ).encode("utf-8")

        doc_v2 = (
            "# Section 1: Introduction\nBasic system operation.\n\n"
            "# Section 2: Controls\nPID controller parameters.\n\n"
            "# Section 3: Emergency Procedures\nEmergency trip setpoint at 115% overspeed."
        ).encode("utf-8")

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("control_system.md", io.BytesIO(doc_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        v1_id = resp1.json()["id"]

        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("control_system.md", io.BytesIO(doc_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        v2_id = resp2.json()["id"]

        comp_resp = self.client.get(f"/documents/{v1_id}/compare/{v2_id}")
        self.assertEqual(comp_resp.status_code, 200)
        diff = comp_resp.json()
        self.assertEqual(diff["pages_added"], 1)
        self.assertEqual(diff["pages_unchanged"], 2)
        self.assertEqual(diff["pages_removed"], 0)

    def test_04_removed_page_comparison(self):
        """Test 4: Removing a section/page reports 1 removed page."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        doc_v1 = (
            "# Section 1: Scope\nApplies to unit 1.\n\n"
            "# Section 2: Obsolete Commissioning\nLegacy test steps.\n\n"
            "# Section 3: Decommissioning\nEnd of life disposal."
        ).encode("utf-8")

        doc_v2 = (
            "# Section 1: Scope\nApplies to unit 1.\n\n"
            "# Section 3: Decommissioning\nEnd of life disposal."
        ).encode("utf-8")

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("lifecycle_guide.md", io.BytesIO(doc_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        v1_id = resp1.json()["id"]

        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("lifecycle_guide.md", io.BytesIO(doc_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        v2_id = resp2.json()["id"]

        comp_resp = self.client.get(f"/documents/{v1_id}/compare/{v2_id}")
        self.assertEqual(comp_resp.status_code, 200)
        diff = comp_resp.json()
        self.assertEqual(diff["pages_removed"], 1)
        self.assertEqual(diff["pages_unchanged"], 2)

    def test_05_multiple_changed_pages_comparison(self):
        """Test 5: Multiple modified sections are tracked accurately."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        doc_v1 = (
            "# Section 1\nAlpha baseline parameter 10.\n\n"
            "# Section 2\nBeta baseline parameter 20.\n\n"
            "# Section 3\nGamma baseline parameter 30."
        ).encode("utf-8")

        doc_v2 = (
            "# Section 1\nAlpha revised parameter 15.\n\n"
            "# Section 2\nBeta revised parameter 25.\n\n"
            "# Section 3\nGamma baseline parameter 30."
        ).encode("utf-8")

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("multi_param.md", io.BytesIO(doc_v1), "text/markdown")}
        )
        v1_id = resp1.json()["id"]

        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("multi_param.md", io.BytesIO(doc_v2), "text/markdown")}
        )
        v2_id = resp2.json()["id"]

        diff = rag_service.compare_document_versions(v1_id, v2_id)
        self.assertEqual(diff["pages_changed"], 2)
        self.assertEqual(diff["pages_unchanged"], 1)

    def test_06_same_filename_different_content_returns_comparison_summary(self):
        """Test 6: Same filename upload returns comparison_summary inside upload response."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        v1_bytes = b"# Pump Maintenance\nGrease bearing every 500 hours."
        v2_bytes = b"# Pump Maintenance\nGrease bearing every 250 hours under heavy dust environment."

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("pump_maint.md", io.BytesIO(v1_bytes), "text/markdown")}
        )
        self.assertEqual(resp1.status_code, 200)

        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("pump_maint.md", io.BytesIO(v2_bytes), "text/markdown")}
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["version"], 2)
        self.assertIsNotNone(data2.get("comparison_summary"))
        self.assertEqual(data2["comparison_summary"]["pages_changed"], 1)

    def test_07_different_filename_same_content_detects_duplicate_with_zero_changes(self):
        """Test 7: Different filename with identical bytes detected as duplicate."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Static Asset Checklist\nPressure gauge calibration check."

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("checklist_orig.md", io.BytesIO(content), "text/markdown")}
        )
        v1_id = resp1.json()["id"]

        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("checklist_copy.md", io.BytesIO(content), "text/markdown")}
        )
        self.assertEqual(resp2.status_code, 200)
        self.assertTrue(resp2.json().get("is_duplicate"))
        self.assertEqual(resp2.json()["id"], v1_id)

    def test_08_rag_retrieves_current_version_without_stale_chunks(self):
        """Test 8: Querying for current version retrieves only Version 2 chunks and ignores stale Version 1."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        doc_v1 = b"# Turbine Operating Temp\nMaximum continuous exhaust temperature is 520 C."
        doc_v2 = b"# Turbine Operating Temp\nMaximum continuous exhaust temperature is 590 C for peak load."

        h_v1 = hashlib.sha256(doc_v1).hexdigest()
        h_v2 = hashlib.sha256(doc_v2).hexdigest()

        self.client.post(
            "/documents/upload",
            files={"file": ("exhaust_temp.md", io.BytesIO(doc_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("exhaust_temp.md", io.BytesIO(doc_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )

        # Query targeting Version 2 specifically via version parameter
        v2_results = rag_service.search(
            "maximum continuous exhaust temperature",
            top_k=3,
            accessible_document_ids=[h_v1, h_v2],
            version=2
        )
        self.assertTrue(len(v2_results) > 0)
        self.assertEqual(v2_results[0]["metadata"]["version"], 2)
        self.assertIn("590 C", v2_results[0]["text"])
        self.assertNotIn("520 C", v2_results[0]["text"])

    def test_09_old_version_remains_queryable_where_authorized(self):
        """Test 9: Historical Version 1 remains queryable when requested explicitly."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        doc_v1 = b"# Historical Boiler Spec\nPrimary steam pressure limit 120 bar."
        doc_v2 = b"# Historical Boiler Spec\nPrimary steam pressure limit 160 bar."

        h_v1 = hashlib.sha256(doc_v1).hexdigest()
        h_v2 = hashlib.sha256(doc_v2).hexdigest()

        self.client.post(
            "/documents/upload",
            files={"file": ("boiler_spec.md", io.BytesIO(doc_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("boiler_spec.md", io.BytesIO(doc_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )

        v1_results = rag_service.search(
            "primary steam pressure limit",
            top_k=3,
            accessible_document_ids=[h_v1, h_v2],
            version=1
        )
        self.assertTrue(len(v1_results) > 0)
        self.assertEqual(v1_results[0]["metadata"]["version"], 1)
        self.assertIn("120 bar", v1_results[0]["text"])

    def test_10_unauthorized_cross_version_retrieval_blocked(self):
        """Test 10: Unauthorized user cannot compare or retrieve private versions."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Private Engineering Blueprint V1\nSecret blade airfoil geometry."
        content_v2 = b"# Private Engineering Blueprint V2\nSecret blade airfoil revised geometry."

        r1 = self.client.post(
            "/documents/upload",
            files={"file": ("private_airfoil.md", io.BytesIO(content_v1), "text/markdown")},
            data={"visibility": "PRIVATE"}
        )
        v1_id = r1.json()["id"]

        r2 = self.client.post(
            "/documents/upload",
            files={"file": ("private_airfoil.md", io.BytesIO(content_v2), "text/markdown")},
            data={"visibility": "PRIVATE"}
        )
        v2_id = r2.json()["id"]

        # QA Bob attempts comparison of Alice's private documents
        app.dependency_overrides[get_current_user] = lambda: self.user_bob
        comp_resp = self.client.get(f"/documents/{v1_id}/compare/{v2_id}")
        self.assertEqual(comp_resp.status_code, 403)

    def test_11_indexing_failure_leaves_consistent_state(self):
        """Test 11: Uploading an empty file fails cleanly and does not corrupt existing version lineage."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Valid Work Order\nReplace transformer bushing."

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("work_order.md", io.BytesIO(content_v1), "text/markdown")}
        )
        self.assertEqual(resp1.status_code, 200)
        v1_id = resp1.json()["id"]

        # Attempt to upload empty content
        fail_resp = self.client.post(
            "/documents/upload",
            files={"file": ("work_order.md", io.BytesIO(b""), "text/markdown")}
        )
        self.assertEqual(fail_resp.status_code, 400)

        # Verify Version 1 remains intact as latest
        v1_doc = rag_service.get_document(v1_id)
        self.assertIsNotNone(v1_doc)
        self.assertTrue(v1_doc["is_latest"])

    def test_12_retry_does_not_create_duplicate_index_entries(self):
        """Test 12: Re-uploading identical file after completed indexing reuses existing canonical index."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Flare Stack Inspection\nPilot burner flame sensor resistance 450 ohms."

        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("flare_stack.md", io.BytesIO(content), "text/markdown")}
        )
        self.assertEqual(resp1.status_code, 200)
        id1 = resp1.json()["id"]

        # Immediate retry
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("flare_stack.md", io.BytesIO(content), "text/markdown")}
        )
        self.assertEqual(resp2.status_code, 200)
        self.assertEqual(resp2.json()["id"], id1)
        self.assertTrue(resp2.json()["is_duplicate"])

        # Confirm exactly 1 set of chunks exists in ChromaDB for id1
        chunks = rag_service.get_document_chunks(id1)
        self.assertEqual(len(chunks), 1)

    def test_13_audit_records_version_incremental_and_comparison_events(self):
        """Test 13: Audit ledger contains DOCUMENT_VERSION_COMPARED and DOCUMENT_INCREMENTAL_INDEXED events."""
        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT action FROM audit_logs WHERE action IN ('DOCUMENT_VERSION_COMPARED', 'DOCUMENT_INCREMENTAL_INDEXED')")
            actions = [r[0] for r in cursor.fetchall()]
            self.assertIn("DOCUMENT_VERSION_COMPARED", actions)
            self.assertIn("DOCUMENT_INCREMENTAL_INDEXED", actions)
        finally:
            conn.close()

    def test_14_audit_ledger_hmac_chain_integrity(self):
        """Test 14: Cryptographic HMAC chain verified as INTACT across all entries."""
        res = AuditLogger.verify_chain_integrity()
        self.assertEqual(res["status"], "INTACT")
        self.assertIsNone(res["tampered_record_id"])


if __name__ == "__main__":
    unittest.main()
