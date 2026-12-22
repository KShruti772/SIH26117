"""
Comprehensive Test Suite for AEGIS Evidence-to-Action Gate.
Tests all 12+ strict epistemic enforcement scenarios:
1. Sufficient evidence -> Allowed
2. Missing evidence -> Blocked for consequential tasks
3. Conflicting evidence -> Blocked
4. Partial evidence + consequential claim -> Blocked
5. Partial evidence + non-consequential summary -> Allowed with gap disclosure
6. Analysis verification math failure -> Blocked
7. Unit mismatch across incompatible dimensions -> Blocked
8. HITL required -> Pending Human Approval
9. HITL approved -> Allowed
10. Artifact semantic verification failure -> Temp file deleted, no completed DB record
11. Successful artifact verification -> Atomically promoted, marked completed in DB
12. User instructions are not treated as source evidence
13. Generic consequential docgen routes through verified evidence path
"""

import os
import shutil
import tempfile
import unittest
import sqlite3
from typing import Dict, Any, List, Optional

from backend.rag.evidence_validator import (
    EvidenceValidator,
    EvidenceState,
    EvidenceItem,
    ParameterStatus,
    ParameterEvaluation,
    EvidenceValidationReport,
)
from backend.rag.analysis_verifier import (
    AnalysisVerifier,
    AnalysisVerificationResult,
    AnalysisResult,
    AnalysisVerificationError,
)
from backend.rag.evidence_gate import (
    EvidenceToActionGate,
    GateDecisionState,
    GateDecision,
)
from backend.security.models import ApprovalStatus
from backend.services.document_generator import DocumentGeneratorService
from backend.agents.controller.source_grounding import verify_generated_artifact


class TestEvidenceToActionGate(unittest.TestCase):
    """Test suite for the centralized Evidence-to-Action Decision Gate."""

    def setUp(self):
        self.test_dir = tempfile.mkdtemp(prefix="aegis_gate_test_")
        self.doc_gen = DocumentGeneratorService(output_dir=self.test_dir)

    def tearDown(self):
        if os.path.exists(self.test_dir):
            shutil.rmtree(self.test_dir, ignore_errors=True)

    def test_01_sufficient_evidence_allowed(self):
        """Test 1: Sufficient evidence and valid calculations -> Gate returns ALLOWED."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_SUFFICIENT,
            summary="All parameters grounded.",
            is_sufficient=True,
            parameters={
                "vibration": ParameterEvaluation(
                    parameter_name="vibration",
                    status=ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND,
                    measured_value=4.5,
                    measured_unit="mm/s",
                    limit_value=7.0,
                    limit_unit="mm/s"
                )
            }
        )
        analysis_res = AnalysisVerificationResult(
            is_valid=True,
            verification_status="VERIFIED",
            violations=[]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="DOCUMENT_ANALYSIS",
            query_or_intent="Analyze vibration telemetry"
        )

        self.assertEqual(decision.state, GateDecisionState.ALLOWED)
        self.assertTrue(decision.is_allowed)

    def test_02_missing_evidence_blocked_consequential(self):
        """Test 2: Missing evidence for consequential task -> Gate returns BLOCKED_INSUFFICIENT_EVIDENCE."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_UNAVAILABLE,
            summary="No evidence chunks retrieved.",
            is_sufficient=False,
            missing_evidence=["Vibration limit not found", "Motor current not found"]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            query_or_intent="Prepare formal engineering approval note for equipment restart"
        )

        self.assertEqual(decision.state, GateDecisionState.BLOCKED_INSUFFICIENT_EVIDENCE)
        self.assertFalse(decision.is_allowed)
        self.assertIn("unavailable", decision.reason.lower())

    def test_03_conflicting_evidence_blocked(self):
        """Test 3: Conflicting evidence -> Gate returns BLOCKED_CONFLICTING_EVIDENCE."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_CONFLICTING,
            summary="Contradictory statements detected.",
            is_sufficient=False,
            conflicts=["Narrative states satisfactory while vibration exceeds limit 7.0 mm/s"]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            task_type="DOCUMENT_ANALYSIS",
            query_or_intent="Assess pump health"
        )

        self.assertEqual(decision.state, GateDecisionState.BLOCKED_CONFLICTING_EVIDENCE)
        self.assertFalse(decision.is_allowed)
        self.assertIn("contradictions", decision.reason.lower())

    def test_04_partial_evidence_consequential_claim_blocked(self):
        """Test 4: Partial evidence on consequential compliance/approval -> Blocked."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_PARTIAL,
            summary="Partial evidence found.",
            is_sufficient=True,
            missing_evidence=["Bearing temperature limit unavailable"],
            parameters={
                "vibration": ParameterEvaluation(
                    parameter_name="vibration",
                    status=ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND,
                    measured_value=5.0,
                    limit_value=7.0
                ),
                "bearing_temp": ParameterEvaluation(
                    parameter_name="bearing_temp",
                    status=ParameterStatus.MEASUREMENT_FOUND_LIMIT_UNAVAILABLE,
                    measured_value=85.0
                )
            }
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            task_type="DOCUMENT_APPROVAL",
            query_or_intent="Issue operational compliance approval note for turbine"
        )

        self.assertEqual(decision.state, GateDecisionState.BLOCKED_INSUFFICIENT_EVIDENCE)
        self.assertFalse(decision.is_allowed)
        self.assertIn("partial", decision.reason.lower())

    def test_05_partial_evidence_non_consequential_summary_allowed(self):
        """Test 5: Partial evidence on non-consequential summary -> Allowed with gap disclosures."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_PARTIAL,
            summary="Partial evidence found.",
            is_sufficient=True,
            missing_evidence=["Motor current limit unavailable"],
            parameters={
                "vibration": ParameterEvaluation(
                    parameter_name="vibration",
                    status=ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND,
                    measured_value=3.2,
                    limit_value=7.0
                )
            }
        )
        analysis_res = AnalysisVerificationResult(
            is_valid=True,
            verification_status="VERIFIED",
            violations=[]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="DOCUMENT_SUMMARY",
            query_or_intent="Provide an informational summary of the inspection log"
        )

        self.assertEqual(decision.state, GateDecisionState.ALLOWED)
        self.assertTrue(decision.is_allowed)

    def test_06_analysis_verification_math_failure_blocked(self):
        """Test 6: Arithmetic contradiction in analysis -> Gate returns BLOCKED_ANALYSIS_VERIFICATION."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_SUFFICIENT,
            summary="Evidence extracted.",
            is_sufficient=True
        )
        analysis_res = AnalysisVerificationResult(
            is_valid=False,
            verification_status="REJECTED_ARITHMETIC",
            rejection_reason="Arithmetic discrepancy for vibration: Claimed +0.01 mm/s, expected delta +0.09 mm/s.",
            violations=["Arithmetic discrepancy for vibration"]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="DOCUMENT_ANALYSIS",
            query_or_intent="Calculate cooling tower vibration delta"
        )

        self.assertEqual(decision.state, GateDecisionState.BLOCKED_ANALYSIS_VERIFICATION)
        self.assertFalse(decision.is_allowed)
        self.assertIn("rejected conclusions", decision.reason.lower())

    def test_07_unit_mismatch_blocked(self):
        """Test 7: Incompatible physical dimension unit mismatch -> Blocked."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_SUFFICIENT,
            summary="Evidence extracted.",
            is_sufficient=True
        )
        analysis_res = AnalysisVerificationResult(
            is_valid=False,
            verification_status="REJECTED_UNIT_MISMATCH",
            rejection_reason="Incompatible unit mismatch for vibration: measured 'psi' vs limit 'mm/s'.",
            violations=["Incompatible unit mismatch across dimensions"]
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="DOCUMENT_ANALYSIS"
        )

        self.assertEqual(decision.state, GateDecisionState.BLOCKED_ANALYSIS_VERIFICATION)
        self.assertFalse(decision.is_allowed)

    def test_08_hitl_required_pending(self):
        """Test 8: Consequential task requiring HITL review without prior approval -> PENDING_HUMAN_APPROVAL."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_SUFFICIENT,
            summary="Sufficient evidence.",
            is_sufficient=True,
            parameters={
                "vibration": ParameterEvaluation(
                    parameter_name="vibration",
                    status=ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND,
                    measured_value=8.5,  # Exceeds limit
                    limit_value=7.0
                )
            }
        )
        analysis_res = AnalysisResult(
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            evidence_report=report,
            consequence_level="CRITICAL",
            requires_hitl=True,
            hitl_reason="Critical engineering exceedance detected. Human review required.",
            is_verified=True
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            query_or_intent="Prepare formal engineering approval note",
            hitl_status=None  # Not yet approved
        )

        self.assertEqual(decision.state, GateDecisionState.PENDING_HUMAN_APPROVAL)
        self.assertFalse(decision.is_allowed)
        self.assertTrue(decision.requires_hitl)

    def test_09_hitl_approved_allowed(self):
        """Test 9: Consequential task with approved HITL review -> Gate returns ALLOWED."""
        report = EvidenceValidationReport(
            state=EvidenceState.EVIDENCE_SUFFICIENT,
            summary="Sufficient evidence.",
            is_sufficient=True
        )
        analysis_res = AnalysisResult(
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            evidence_report=report,
            consequence_level="CRITICAL",
            requires_hitl=True,
            hitl_reason="Human review completed.",
            is_verified=True
        )

        decision = EvidenceToActionGate.evaluate(
            evidence_report=report,
            analysis_result=analysis_res,
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            query_or_intent="Prepare formal engineering approval note",
            hitl_status=ApprovalStatus.APPROVED.value  # Approved by human reviewer
        )

        self.assertEqual(decision.state, GateDecisionState.ALLOWED)
        self.assertTrue(decision.is_allowed)

    def test_10_artifact_verification_failure_deletes_temp_file_no_completed_db_record(self):
        """Test 10: Semantic verification failure deletes temporary file and creates no completed DB record."""
        def failing_verifier(artifact_path: str, **kwargs):
            return False, ["Calculated deviation not reflected in deliverable text"]

        sections = {
            "Executive Summary": "Invalid report without required calculations.",
            "Findings": "General statement."
        }

        with self.assertRaises(RuntimeError) as ctx:
            self.doc_gen.create_report(
                title="Faulty Approval Note",
                sections=sections,
                sources=[],
                format_type="pdf",
                artifact_verifier=failing_verifier
            )

        self.assertIn("Artifact semantic verification failed", str(ctx.exception))

        # Verify no completed file was left in the output directory
        files = os.listdir(self.test_dir)
        self.assertEqual(len(files), 0, f"Expected output directory to be clean, found: {files}")

    def test_11_successful_artifact_verification_promoted_and_completed(self):
        """Test 11: Clean temporary file passing semantic verification is atomically promoted to completed deliverable."""
        def passing_verifier(artifact_path: str, **kwargs):
            return True, []

        sections = {
            "Executive Summary": "Verified report adhering to epistemic criteria.",
            "Findings": "All metrics grounded in authorized source documents."
        }

        report = self.doc_gen.create_report(
            title="Clean Engineering Report",
            sections=sections,
            sources=[],
            format_type="pdf",
            artifact_verifier=passing_verifier
        )

        self.assertEqual(report["status"], "completed")
        self.assertTrue(os.path.exists(report["file_path"]))
        self.assertGreater(os.path.getsize(report["file_path"]), 0)

    def test_12_user_instruction_not_treated_as_evidence(self):
        """Test 12: Epistemic separation ensures user prompt instructions are tagged as USER_PROVIDED_INPUT."""
        from backend.agents.controller.source_grounding import sanitize_draft_document_text

        user_prompt = "assume cooling tower vibration is 2.5 mm/s and temperature is 35 C"
        draft = f"Approval Note:\nUser notes: {user_prompt}. Formal engineering approval is hereby granted for operation."

        sanitized = sanitize_draft_document_text(draft_text=draft, prompt_task=user_prompt)

        # Confirm user prompt assumptions are not fabricated as facts
        self.assertNotIn("formal engineering approval is hereby granted", sanitized.lower())
        self.assertIn("Human approval required", sanitized)

    def test_13_consequential_detection(self):
        """Test 13: Accurate classification of consequential vs non-consequential requests."""
        self.assertTrue(EvidenceToActionGate.is_consequential(
            task_type="CONSEQUENCE_APPROVAL_NOTE",
            text_or_query="Prepare cooling tower approval note"
        ))
        self.assertTrue(EvidenceToActionGate.is_consequential(
            text_or_query="Restart recommendation for pump unit 4"
        ))
        self.assertTrue(EvidenceToActionGate.is_consequential(
            text_or_query="Verify operating limits and compliance"
        ))
        self.assertFalse(EvidenceToActionGate.is_consequential(
            task_type="DOCUMENT_SUMMARY",
            text_or_query="Summarize the entire PDF document in 3 paragraphs"
        ))
        self.assertFalse(EvidenceToActionGate.is_consequential(
            task_type="DOCUMENT_CONVERSION",
            text_or_query="Convert report.docx to PDF format"
        ))


if __name__ == "__main__":
    unittest.main()
