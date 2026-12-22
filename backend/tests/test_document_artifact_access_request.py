import os
import io
import json
import sqlite3
import unittest
from unittest.mock import patch, MagicMock
from fastapi.testclient import TestClient

from backend.app.main import app, approval_service
from backend.security.database import get_db_path, init_db
from backend.security.auth import hash_password, create_access_token
from backend.security.models import ApprovalStatus, ApprovalActionType
from backend.security.audit import AuditLogger
from backend.services.document_generator import DocumentGeneratorService, compute_request_fingerprint
from backend.services.approval_service import (
    ApprovalService,
    ApprovalAuthorizationError,
    InvalidStateTransitionError
)
from backend.security.access_control import (
    can_access_document,
    can_access_generated_document
)


class TestDocumentArtifactAccessRequest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_db()
        cls.client = TestClient(app)
        cls.db_path = get_db_path()
        cls.doc_generator = DocumentGeneratorService()
        cls.approval_service = ApprovalService()

    def setUp(self):
        conn = sqlite3.connect(self.db_path, timeout=15.0)
        try:
            cursor = conn.cursor()
            
            # Clean existing test artifacts, permissions, and approvals
            cursor.execute("DELETE FROM document_permissions")
            cursor.execute("DELETE FROM approval_requests")
            cursor.execute("DELETE FROM generated_documents")
            cursor.execute("DELETE FROM documents")
            cursor.execute("DELETE FROM users WHERE username LIKE 'acc_%'")
            cursor.execute("DELETE FROM departments WHERE name LIKE 'Acc_%'")
            
            # Setup test departments
            cursor.execute("INSERT INTO departments (name, description, is_active) VALUES ('Acc_Operations', 'Ops', 1)")
            self.ops_dept_id = cursor.lastrowid
            
            cursor.execute("INSERT INTO departments (name, description, is_active) VALUES ('Acc_Engineering', 'Eng', 1)")
            self.eng_dept_id = cursor.lastrowid

            cursor.execute("INSERT INTO departments (name, description, is_active) VALUES ('Acc_HSE', 'HSE', 1)")
            self.hse_dept_id = cursor.lastrowid

            # Setup test users
            # 1. Ops Admin (Reviewer for Ops)
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_ops_admin', ?, 'admin', ?, 'Acc_Operations', 1)
            """, (hash_password("OpsAdminPass123!"), self.ops_dept_id))
            self.ops_admin_id = cursor.lastrowid
            self.ops_admin = {"id": self.ops_admin_id, "username": "acc_ops_admin", "role": "admin", "department_id": self.ops_dept_id, "is_admin": True}

            # 2. Ops Reviewer (Supervisor in Ops)
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_ops_reviewer', ?, 'reviewer', ?, 'Acc_Operations', 1)
            """, (hash_password("OpsRevPass123!"), self.ops_dept_id))
            self.ops_reviewer_id = cursor.lastrowid
            self.ops_reviewer = {"id": self.ops_reviewer_id, "username": "acc_ops_reviewer", "role": "reviewer", "department_id": self.ops_dept_id, "is_admin": False}

            # 3. Ops User (Requester in Ops)
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_ops_user', ?, 'user', ?, 'Acc_Operations', 1)
            """, (hash_password("OpsUserPass123!"), self.ops_dept_id))
            self.ops_user_id = cursor.lastrowid
            self.ops_user = {"id": self.ops_user_id, "username": "acc_ops_user", "role": "user", "department_id": self.ops_dept_id, "is_admin": False}

            # 4. Eng User (Requester in Engineering)
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_eng_user', ?, 'user', ?, 'Acc_Engineering', 1)
            """, (hash_password("EngUserPass123!"), self.eng_dept_id))
            self.eng_user_id = cursor.lastrowid
            self.eng_user = {"id": self.eng_user_id, "username": "acc_eng_user", "role": "user", "department_id": self.eng_dept_id, "is_admin": False}

            # 5. Eng Reviewer (Reviewer in Engineering)
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_eng_reviewer', ?, 'reviewer', ?, 'Acc_Engineering', 1)
            """, (hash_password("EngRevPass123!"), self.eng_dept_id))
            self.eng_reviewer_id = cursor.lastrowid
            self.eng_reviewer = {"id": self.eng_reviewer_id, "username": "acc_eng_reviewer", "role": "reviewer", "department_id": self.eng_dept_id, "is_admin": False}

            # 6. Global System Admin
            cursor.execute("""
                INSERT INTO users (username, password_hash, role, department_id, department_name, is_active)
                VALUES ('acc_super_admin', ?, 'admin', NULL, 'Administration', 1)
            """, (hash_password("SuperAdmin123!"),))
            self.super_admin_id = cursor.lastrowid
            self.super_admin = {"id": self.super_admin_id, "username": "acc_super_admin", "role": "admin", "department_id": None, "is_admin": True}

            # Setup an existing confidential document owned by Ops
            self.doc_content_bytes = b"Turbine maintenance manual with confidential operational limits."
            import hashlib
            self.doc_hash = hashlib.sha256(self.doc_content_bytes).hexdigest()
            cursor.execute("""
                INSERT INTO documents (
                    id, filename, source_path, content_hash, file_size, status,
                    owner_id, owner_username, owner_department_id, visibility,
                    logical_document_id, version, is_latest
                ) VALUES (?, 'turbine_manual.pdf', '/tmp/turbine_manual.pdf', ?, ?, 'indexed', ?, 'acc_ops_user', ?, 'PRIVATE', ?, 1, 1)
            """, (self.doc_hash, self.doc_hash, len(self.doc_content_bytes), self.ops_user_id, self.ops_dept_id, self.doc_hash))

            conn.commit()
        finally:
            conn.close()

        # Setup an existing report artifact generated for Ops
        self.fingerprint = compute_request_fingerprint(
            task_type="DOCUMENT_ANALYSIS",
            topic_or_instructions="Inspect turbine bearing wear limits",
            format_type="pdf",
            source_content_hash=self.doc_hash
        )
        self.existing_report = self.doc_generator.create_report(
            title="Turbine Inspection Report",
            sections={"Key Findings": "Bearing clearance is 0.05mm, within tolerance."},
            sources=[{"filename": "turbine_manual.pdf", "page_number": 1, "relevance": "High"}],
            format_type="pdf",
            owner_id=self.ops_user_id,
            owner_username="acc_ops_user",
            owner_department_id=self.ops_dept_id,
            visibility="PRIVATE",
            source_logical_document_id=self.doc_hash,
            source_version=1,
            source_content_hash=self.doc_hash,
            request_fingerprint=self.fingerprint
        )

    def test_01_authorized_user_gets_existing_artifact(self):
        """Scenario 1: Authorized owner/user gets existing artifact with reused: True, skipping regeneration."""
        res = self.doc_generator.find_or_request_reusable_artifact(
            request_fingerprint=self.fingerprint,
            format_type="pdf",
            source_doc_info={"version": 1, "is_latest": 1, "content_hash": self.doc_hash},
            current_user=self.ops_user
        )
        self.assertIsNotNone(res)
        self.assertTrue(res.get("reused"))
        self.assertEqual(res.get("id"), self.existing_report["id"])

    def test_02_unauthorized_user_gets_access_request_flow(self):
        """Scenario 2: Unauthorized user requesting an existing report gets access-request flow without LLM execution."""
        res = self.doc_generator.find_or_request_reusable_artifact(
            request_fingerprint=self.fingerprint,
            format_type="pdf",
            source_doc_info={"version": 1, "is_latest": 1, "content_hash": self.doc_hash},
            current_user=self.eng_user
        )
        self.assertIsNotNone(res)
        self.assertEqual(res.get("status"), "ACCESS_REQUESTED")
        self.assertTrue(res.get("access_required"))
        self.assertFalse(res.get("reused"))
        self.assertIsNotNone(res.get("access_request_id"))

        # Verify access request exists in database
        req = self.approval_service.get_request(res["access_request_id"])
        self.assertIsNotNone(req)
        self.assertEqual(req["status"], ApprovalStatus.WAITING_FOR_HUMAN.value)
        self.assertEqual(req["action_type"], ApprovalActionType.ACCESS_REQUEST.value)
        self.assertEqual(req["requester_id"], self.eng_user_id)
        self.assertEqual(req["resource_id"], self.existing_report["id"])

    def test_03_unauthorized_user_cannot_infer_confidential_metadata(self):
        """Scenario 3: Response to unauthorized user does not disclose confidential metadata, paths, or contents."""
        res = self.doc_generator.find_or_request_reusable_artifact(
            request_fingerprint=self.fingerprint,
            format_type="pdf",
            source_doc_info={"version": 1, "is_latest": 1, "content_hash": self.doc_hash},
            current_user=self.eng_user
        )
        # Check payload does not contain confidential internals
        self.assertNotIn("file_path", res)
        self.assertNotIn("owner_username", res)
        self.assertNotIn("sections", res)
        self.assertNotIn("Bearing clearance is 0.05mm", json.dumps(res))
        self.assertIn("message", res)

    def test_04_reviewer_can_approve(self):
        """Scenario 4: Authorized department reviewer approves access request -> transitions to APPROVED and grants permission."""
        # Create access request for eng_user on the report
        access_req = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req_id = access_req["id"]

        # Ops Reviewer approves it
        approved = self.approval_service.approve(approval_id=req_id, reviewer=self.ops_reviewer)
        self.assertEqual(approved["status"], ApprovalStatus.APPROVED.value)
        self.assertEqual(approved["reviewer_id"], self.ops_reviewer_id)

        # Verify document_permissions table has explicit grant
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        cursor.execute(
            "SELECT permission FROM document_permissions WHERE document_id = ? AND user_id = ?",
            (self.existing_report["id"], self.eng_user_id)
        )
        row = cursor.fetchone()
        conn.close()
        self.assertIsNotNone(row)
        self.assertEqual(row[0], "READ")

        # Now eng_user has authorized access
        can_access = can_access_generated_document(self.eng_user, self.existing_report["id"])
        self.assertTrue(can_access)

    def test_05_reviewer_can_reject(self):
        """Scenario 5: Authorized reviewer rejects access request -> transitions to REJECTED and resource remains inaccessible."""
        access_req = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req_id = access_req["id"]

        rejected = self.approval_service.reject(
            approval_id=req_id,
            reviewer=self.ops_reviewer,
            rejection_reason="Access denied due to operational classification."
        )
        self.assertEqual(rejected["status"], ApprovalStatus.REJECTED.value)
        self.assertEqual(rejected["rejection_reason"], "Access denied due to operational classification.")

        # Eng user remains strictly inaccessible
        can_access = can_access_generated_document(self.eng_user, self.existing_report["id"])
        self.assertFalse(can_access)

    def test_06_requester_cannot_approve_own_request(self):
        """Scenario 6: Segregation of duties prevents requester from approving their own access request."""
        # Even if ops_admin is requester, they cannot approve their own request
        access_req = self.approval_service.create_access_request(
            requester=self.ops_admin,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req_id = access_req["id"]

        with self.assertRaises(ApprovalAuthorizationError):
            self.approval_service.approve(approval_id=req_id, reviewer=self.ops_admin)

    def test_07_cross_department_restrictions(self):
        """Scenario 7: Reviewer from Department A cannot approve access request for resource in Department B."""
        access_req = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req_id = access_req["id"]

        # Eng Reviewer attempts to approve an Ops department request -> should fail
        with self.assertRaises(ApprovalAuthorizationError):
            self.approval_service.approve(approval_id=req_id, reviewer=self.eng_reviewer)

    def test_08_admin_behavior(self):
        """Scenario 8: System admin (aegis_admin) can approve/reject access requests across any department."""
        access_req = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req_id = access_req["id"]

        # Super admin approves across department boundaries
        approved = self.approval_service.approve(approval_id=req_id, reviewer=self.super_admin)
        self.assertEqual(approved["status"], ApprovalStatus.APPROVED.value)
        self.assertEqual(approved["reviewer_id"], self.super_admin_id)

    def test_09_access_applies_to_existing_artifact_without_regeneration(self):
        """Scenario 9: Once access is granted, user receives the exact existing artifact without regeneration."""
        # Initial check: eng_user gets access request
        res1 = self.doc_generator.find_or_request_reusable_artifact(
            request_fingerprint=self.fingerprint,
            format_type="pdf",
            source_doc_info={"version": 1, "is_latest": 1, "content_hash": self.doc_hash},
            current_user=self.eng_user
        )
        self.assertEqual(res1.get("status"), "ACCESS_REQUESTED")
        req_id = res1["access_request_id"]

        # Approve the request
        self.approval_service.approve(approval_id=req_id, reviewer=self.ops_reviewer)

        # Subsequent check: eng_user now gets the EXACT existing report with reused: True
        res2 = self.doc_generator.find_or_request_reusable_artifact(
            request_fingerprint=self.fingerprint,
            format_type="pdf",
            source_doc_info={"version": 1, "is_latest": 1, "content_hash": self.doc_hash},
            current_user=self.eng_user
        )
        self.assertIsNotNone(res2)
        self.assertTrue(res2.get("reused"))
        self.assertEqual(res2["id"], self.existing_report["id"])
        self.assertEqual(res2["file_path"], self.existing_report["file_path"])

    def test_10_concurrent_access_requests_handled_safely(self):
        """Scenario 10: Concurrent access requests for same user/resource return existing active request without duplication."""
        req1 = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        req2 = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="GENERATED_DOCUMENT",
            resource_id=self.existing_report["id"],
            department_id=self.ops_dept_id
        )
        self.assertEqual(req1["id"], req2["id"])

    def test_11_audit_integrity(self):
        """Scenario 11: ACCESS_REQUESTED, ACCESS_GRANTED, and ACCESS_REJECTED are logged and HMAC chain is INTACT."""
        # Request access
        req = self.approval_service.create_access_request(
            requester=self.eng_user,
            resource_type="SOURCE_DOCUMENT",
            resource_id=self.doc_hash,
            department_id=self.ops_dept_id
        )
        # Approve access
        self.approval_service.approve(approval_id=req["id"], reviewer=self.ops_reviewer)

        # Request another access to test reject
        req2 = self.approval_service.create_request(
            requester=self.eng_user,
            action_type=ApprovalActionType.ACCESS_REQUEST,
            proposed_payload={"resource_id": "other_doc"},
            resource_type="SOURCE_DOCUMENT",
            resource_id="other_doc",
            department_id=self.ops_dept_id
        )
        self.approval_service.reject(approval_id=req2["id"], reviewer=self.ops_reviewer, rejection_reason="Classified")

        # Verify HMAC chain integrity
        integrity = AuditLogger.verify_chain_integrity()
        self.assertEqual(integrity["status"], "INTACT")
        self.assertIsNone(integrity["tampered_record_id"])

    def test_12_rest_api_access_request_and_review_flow(self):
        """Scenario 12: REST API endpoints for requesting access and approving work end-to-end."""
        eng_token = create_access_token(subject="acc_eng_user", role="user")
        ops_rev_token = create_access_token(subject="acc_ops_reviewer", role="reviewer")

        # 1. Eng User submits access request via REST API
        resp = self.client.post(
            f"/api/documents/{self.doc_hash}/request-access",
            headers={"Authorization": f"Bearer {eng_token}"},
            json={"resource_type": "SOURCE_DOCUMENT", "resource_id": self.doc_hash, "permission": "READ", "reason": "Need for audit"}
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "ACCESS_REQUESTED")
        req_id = data["access_request_id"]

        # 2. Ops Reviewer views pending approvals
        resp_list = self.client.get(
            "/api/approvals/pending",
            headers={"Authorization": f"Bearer {ops_rev_token}"}
        )
        self.assertEqual(resp_list.status_code, 200)
        approvals = resp_list.json()["approvals"]
        matching = [a for a in approvals if a["id"] == req_id]
        self.assertTrue(len(matching) > 0)

        # 3. Ops Reviewer approves request via REST API
        resp_appr = self.client.post(
            f"/api/approvals/{req_id}/approve",
            headers={"Authorization": f"Bearer {ops_rev_token}"},
            json={"notes": "Approved for audit"}
        )
        self.assertEqual(resp_appr.status_code, 200)
        self.assertEqual(resp_appr.json()["status"], "APPROVED")

        # 4. Eng user can now access document permissions
        resp_perm = self.client.get(
            f"/documents/{self.doc_hash}/permissions",
            headers={"Authorization": f"Bearer {eng_token}"}
        )
        self.assertEqual(resp_perm.status_code, 200)


if __name__ == "__main__":
    unittest.main()
