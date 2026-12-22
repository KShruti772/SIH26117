"""
AEGIS — Document Identity & Versioning Test Suite
Verifies content-hash identity, version lineage, deduplication security,
and audit integrity for open-weight multimodal on-premise workbench.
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


class TestDocumentIdentityAndVersioning(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original_db_path = settings.AUTH_DB_PATH
        cls.test_dir = tempfile.mkdtemp()
        cls.db_path = os.path.join(cls.test_dir, "test_doc_versioning.db")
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
        cls.user_admin = MockUser({
            "id": 1,
            "username": "admin",
            "role": "admin",
            "department_id": 1,
            "department_name": "Engineering"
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

    def test_01_same_bytes_same_filename_deduplication(self):
        """Case 1: Upload exact same file bytes with same filename reuses existing canonical index."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Maintenance Protocol 2026\nStandard operating turbine lubrication checklist."
        file_hash = hashlib.sha256(content).hexdigest()

        # First upload
        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("maintenance.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.assertEqual(resp1.status_code, 200)
        data1 = resp1.json()
        self.assertEqual(data1["id"], file_hash)
        self.assertEqual(data1["version"], 1)
        self.assertTrue(data1["is_latest"])
        self.assertFalse(data1.get("is_duplicate", False))

        # Second upload with exact same bytes & same filename
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("maintenance.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["id"], file_hash)
        self.assertTrue(data2.get("is_duplicate", False))
        self.assertIn("Exact document version already exists", data2.get("message", ""))
        self.assertEqual(data2["version"], 1)

    def test_02_same_bytes_different_filename_recognizes_duplicate(self):
        """Case 3: Upload exact same file bytes with different filename recognizes content duplicate."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Turbine Sensor Calibration Guide\nFollow ISO-9001 vibration tolerance standards."
        file_hash = hashlib.sha256(content).hexdigest()

        # Upload initial
        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("calibration_v1.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "ORGANIZATION"}
        )
        self.assertEqual(resp1.status_code, 200)

        # Upload exact same bytes with completely different filename as Bob (since ORGANIZATION visibility)
        app.dependency_overrides[get_current_user] = lambda: self.user_bob
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("calibration_renamed_copy.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "ORGANIZATION"}
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["id"], file_hash)
        self.assertTrue(data2.get("is_duplicate", False))
        self.assertIn("Exact document version already exists", data2.get("message", ""))

    def test_03_different_bytes_same_filename_creates_new_version(self):
        """Case 2: Upload different file bytes with same filename creates Version 2 without overwriting Version 1."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Safety Manual 2026\nInitial release of turbine operating safety guidelines."
        content_v2 = b"# Safety Manual 2026 (Revised)\nUpdated emergency shutdown procedures and coolant pressure limits."

        hash_v1 = hashlib.sha256(content_v1).hexdigest()
        hash_v2 = hashlib.sha256(content_v2).hexdigest()
        self.assertNotEqual(hash_v1, hash_v2)

        # Upload Version 1
        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("safety_manual.md", io.BytesIO(content_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT", "version_notes": "Initial draft"}
        )
        self.assertEqual(resp1.status_code, 200)
        data1 = resp1.json()
        self.assertEqual(data1["id"], hash_v1)
        self.assertEqual(data1["version"], 1)
        self.assertTrue(data1["is_latest"])

        # Upload Version 2 with same filename
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("safety_manual.md", io.BytesIO(content_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT", "version_notes": "Added emergency shutdown steps"}
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["id"], hash_v2)
        self.assertEqual(data2["version"], 2)
        self.assertTrue(data2["is_latest"])
        self.assertEqual(data2["parent_document_id"], hash_v1)
        self.assertEqual(data2["logical_document_id"], data1["logical_document_id"])
        self.assertFalse(data2.get("is_duplicate", False))

        # Verify Version 1 in DB has is_latest = 0
        doc_v1 = rag_service.get_document_by_hash(hash_v1)
        self.assertIsNotNone(doc_v1)
        self.assertEqual(doc_v1["version"], 1)
        self.assertFalse(doc_v1["is_latest"])

    def test_04_different_bytes_different_filename_creates_independent_document(self):
        """Case 4: Upload different file bytes with different filename creates independent document family."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_a = b"# Reactor Telemetry Specs\nCore temperature ranges 250C - 380C."
        content_b = b"# Gearbox Lubrication Schedule\nSynthetic oil ISO VG 320 replacement quarterly."

        resp_a = self.client.post(
            "/documents/upload",
            files={"file": ("telemetry_specs.md", io.BytesIO(content_a), "text/markdown")}
        )
        resp_b = self.client.post(
            "/documents/upload",
            files={"file": ("gearbox_schedule.md", io.BytesIO(content_b), "text/markdown")}
        )
        self.assertEqual(resp_a.status_code, 200)
        self.assertEqual(resp_b.status_code, 200)

        data_a = resp_a.json()
        data_b = resp_b.json()
        self.assertNotEqual(data_a["logical_document_id"], data_b["logical_document_id"])
        self.assertEqual(data_a["version"], 1)
        self.assertEqual(data_b["version"], 1)

    def test_05_old_version_remains_addressable_and_downloadable(self):
        """Historical versions must remain downloadable and addressable by their content hash."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Blueprint V1\nInitial turbine stator geometry specifications."
        content_v2 = b"# Blueprint V2\nRevised stator blade curve radius 14.5mm."

        hash_v1 = hashlib.sha256(content_v1).hexdigest()
        hash_v2 = hashlib.sha256(content_v2).hexdigest()

        # Ingest both versions
        self.client.post(
            "/documents/upload",
            files={"file": ("blueprint.md", io.BytesIO(content_v1), "text/markdown")}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("blueprint.md", io.BytesIO(content_v2), "text/markdown")}
        )

        # Download Version 1
        dl_v1 = self.client.get(f"/documents/{hash_v1}/download")
        self.assertEqual(dl_v1.status_code, 200)
        self.assertEqual(dl_v1.content, content_v1)

        # Download Version 2
        dl_v2 = self.client.get(f"/documents/{hash_v2}/download")
        self.assertEqual(dl_v2.status_code, 200)
        self.assertEqual(dl_v2.content, content_v2)

    def test_06_version_history_endpoint_returns_chronological_lineage(self):
        """GET /documents/{id}/versions returns full family lineage."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Motor Wiring Diagram A\nThree phase 480V delta wiring configuration."
        content_v2 = b"# Motor Wiring Diagram B\nThree phase 480V wye wiring configuration with neutral."
        content_v3 = b"# Motor Wiring Diagram C\nThree phase 480V wye configuration with surge suppression."

        hash_v1 = hashlib.sha256(content_v1).hexdigest()
        hash_v2 = hashlib.sha256(content_v2).hexdigest()
        hash_v3 = hashlib.sha256(content_v3).hexdigest()

        # Upload 3 sequential versions
        self.client.post(
            "/documents/upload",
            files={"file": ("motor_wiring.md", io.BytesIO(content_v1), "text/markdown")},
            data={"version_notes": "Rev 1"}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("motor_wiring.md", io.BytesIO(content_v2), "text/markdown")},
            data={"version_notes": "Rev 2"}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("motor_wiring.md", io.BytesIO(content_v3), "text/markdown")},
            data={"version_notes": "Rev 3"}
        )

        # Query version history using any of the version hashes
        hist_resp = self.client.get(f"/documents/{hash_v2}/versions")
        self.assertEqual(hist_resp.status_code, 200)
        versions = hist_resp.json()
        self.assertEqual(len(versions), 3)

        # Ensure ordered by version descending
        self.assertEqual(versions[0]["version"], 3)
        self.assertEqual(versions[0]["id"], hash_v3)
        self.assertTrue(versions[0]["is_latest"])

        self.assertEqual(versions[1]["version"], 2)
        self.assertEqual(versions[1]["id"], hash_v2)
        self.assertFalse(versions[1]["is_latest"])

        self.assertEqual(versions[2]["version"], 1)
        self.assertEqual(versions[2]["id"], hash_v1)
        self.assertFalse(versions[2]["is_latest"])

    def test_07_unauthorized_user_cannot_access_or_download_versions(self):
        """A user in QA Department cannot download or inspect PRIVATE engineering versions."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content = b"# Confidential Patent Claim\nProprietary blade thermal barrier coating composition."
        file_hash = hashlib.sha256(content).hexdigest()

        # Ingest as private engineering document
        self.client.post(
            "/documents/upload",
            files={"file": ("patent_claim.md", io.BytesIO(content), "text/markdown")},
            data={"visibility": "PRIVATE"}
        )

        # QA Bob attempts preview
        app.dependency_overrides[get_current_user] = lambda: self.user_bob
        prev_resp = self.client.get(f"/documents/{file_hash}/preview")
        self.assertEqual(prev_resp.status_code, 403)

        # QA Bob attempts download
        dl_resp = self.client.get(f"/documents/{file_hash}/download")
        self.assertEqual(dl_resp.status_code, 403)

        # QA Bob attempts version history
        ver_resp = self.client.get(f"/documents/{file_hash}/versions")
        self.assertEqual(ver_resp.status_code, 403)

    def test_08_duplicate_detection_on_restricted_file_does_not_leak_metadata(self):
        """Uploading identical bytes of a confidential document owned by another user yields 400 without leaking details."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        confidential_bytes = b"# Highly Classified Defense Contract Specification\nRestricted access only."
        file_hash = hashlib.sha256(confidential_bytes).hexdigest()

        # Alice uploads private confidential file
        self.client.post(
            "/documents/upload",
            files={"file": ("classified_spec.md", io.BytesIO(confidential_bytes), "text/markdown")},
            data={"visibility": "PRIVATE"}
        )

        # Bob uploads the same bytes under a different filename
        app.dependency_overrides[get_current_user] = lambda: self.user_bob
        bob_resp = self.client.post(
            "/documents/upload",
            files={"file": ("my_notes.md", io.BytesIO(confidential_bytes), "text/markdown")},
            data={"visibility": "PRIVATE"}
        )
        self.assertEqual(bob_resp.status_code, 400)
        error_detail = bob_resp.json().get("detail", "")
        self.assertIn("identical content already exists", error_detail)
        # Verify no confidential filenames or owner names are leaked
        self.assertNotIn("classified_spec.md", error_detail)
        self.assertNotIn("engineer_alice", error_detail)

    def test_09_rag_retrieval_respects_access_and_includes_version_metadata(self):
        """RAG query accurately retrieves and attributes chunks to the correct document version."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Turbine Vibration Protocol V1\nAllowable RMS vibration amplitude is 2.5 mm/s for baseline operation."
        content_v2 = b"# Turbine Vibration Protocol V2\nUpdated allowable RMS vibration amplitude is 1.8 mm/s under continuous ISO load."

        hash_v1 = hashlib.sha256(content_v1).hexdigest()
        hash_v2 = hashlib.sha256(content_v2).hexdigest()

        self.client.post(
            "/documents/upload",
            files={"file": ("vibration_protocol.md", io.BytesIO(content_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.client.post(
            "/documents/upload",
            files={"file": ("vibration_protocol.md", io.BytesIO(content_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )

        # Query specific to V2
        results = rag_service.search(
            "allowable RMS vibration amplitude under continuous ISO load",
            top_k=3,
            accessible_document_ids=[hash_v1, hash_v2]
        )
        self.assertTrue(len(results) > 0)
        top_match = results[0]
        self.assertIn("1.8 mm/s", top_match["text"])
        self.assertEqual(top_match["metadata"]["document_id"], hash_v2)
        self.assertEqual(top_match["metadata"]["version"], 2)

    def test_10_audit_ledger_hmac_chain_integrity(self):
        """HMAC audit chain verification passes with DOCUMENT_VERSION_CREATED and DOCUMENT_DUPLICATE_DETECTED events."""
        res = AuditLogger.verify_chain_integrity()
        self.assertEqual(res["status"], "INTACT")

    def test_11_explicit_logical_document_id_creates_version(self):
        """Explicit logical_document_id passed during upload creates the next version in that family."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        content_v1 = b"# Piping Specification Rev A\nStainless steel 316L piping schedule 40."
        content_v2 = b"# Piping Specification Rev B\nStainless steel 316L piping schedule 80 for high pressure loop."

        hash_v1 = hashlib.sha256(content_v1).hexdigest()
        hash_v2 = hashlib.sha256(content_v2).hexdigest()

        # Ingest V1
        resp1 = self.client.post(
            "/documents/upload",
            files={"file": ("piping_v1.md", io.BytesIO(content_v1), "text/markdown")},
            data={"visibility": "DEPARTMENT"}
        )
        self.assertEqual(resp1.status_code, 200)
        v1_logical_id = resp1.json()["logical_document_id"]

        # Ingest V2 with a different filename but explicit logical_document_id
        resp2 = self.client.post(
            "/documents/upload",
            files={"file": ("piping_revised_draft.md", io.BytesIO(content_v2), "text/markdown")},
            data={"visibility": "DEPARTMENT", "logical_document_id": v1_logical_id, "version_notes": "Upgraded to Sch 80"}
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["logical_document_id"], v1_logical_id)
        self.assertEqual(data2["version"], 2)
        self.assertEqual(data2["parent_document_id"], hash_v1)
        self.assertEqual(data2["version_notes"], "Upgraded to Sch 80")

    def test_12_list_documents_includes_version_metadata(self):
        """GET /documents returns all versioning attributes for authorized documents."""
        app.dependency_overrides[get_current_user] = lambda: self.user_alice
        resp = self.client.get("/documents")
        self.assertEqual(resp.status_code, 200)
        docs = resp.json()
        self.assertTrue(len(docs) > 0)
        for d in docs:
            self.assertIn("logical_document_id", d)
            self.assertIn("version", d)
            self.assertIn("is_latest", d)
            self.assertIn("parent_document_id", d)
            self.assertIn("version_notes", d)


if __name__ == "__main__":
    unittest.main()

