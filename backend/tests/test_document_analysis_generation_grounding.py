"""
AEGIS - End-to-End Document Analysis, Grounding, Deterministic Arithmetic & Physical Artifact Verification Tests.
Enforces that:
1. Industrial parameters, operating limits, and unavailable measurements are extracted accurately.
2. Narrative vs. numerical contradictions are detected and flagged.
3. Missing measurements strictly evaluate to UNAVAILABLE (never 0% deviation or false PASS).
4. Deterministic arithmetic calculates exact deltas and percentage deviations without external dependencies.
5. Generated PDF, DOCX, and XLSX deliverables contain structured analysis rather than raw verbatim source echo.
6. Post-generation physical artifact verification re-reads binary files from disk and verifies epistemic rigor.
7. Audit chain records all analysis, calculation, generation, and artifact verification events.
"""

import os
import re
import sys
import json
import shutil
import tempfile
import unittest
from datetime import datetime, timezone

from backend.security.audit import AuditLogger
from backend.security.database import init_db, get_db_path
from backend.rag.evidence_validator import (
    EvidenceValidator,
    EvidenceState,
    EvidenceItem,
    EvidenceValidationReport,
    ParameterStatus
)
from backend.rag.analysis_verifier import (
    AnalysisVerifier,
    AnalysisResult,
    AnalysisVerificationResult,
    AnalysisVerificationError
)
from backend.agents.controller.source_grounding import (
    sanitize_draft_document_text,
    validate_epistemic_rigor,
    parse_markdown_to_content_blocks,
    verify_generated_artifact
)
from backend.services.document_generator import DocumentGeneratorService

# Controlled Test Document Text
CONTROLLED_TEST_DOCUMENT = """
# AEGIS Accuracy & Grounding Test Document - Cooling Tower Inspection

## Section 1: Overview and Narrative
Inspection conducted on Cooling Tower CT-04 at West Industrial Complex on 2026-09-01.
The unit operates under continuous high-load industrial thermal cycling.
Overall narrative assessment: All monitored equipment parameters remain well within normal operating envelopes and acceptable limits.

## Section 2: Operating Baseline & Limits
Documented engineering specifications and baseline operating limits:
- Vibration: Maximum allowable limit 6.0 mm/s RMS (ISO 10816-3 Class III)
- Motor Current: Nameplate full load current limit 38.0 A
- Bearing Temperature: Maximum allowable limit 80.0 °C
- Basin TDS: Maximum allowable concentration 1500 ppm
- Drift Eliminator Condition: 0 damaged panels allowed (100% integrity required)
- Pump Flow Rate: Rated design capacity 450 m³/h

## Section 3: Measured Values & Field Observations
Field measurements recorded during live inspection:
- Vibration: 7.2 mm/s RMS measured on fan gearbox drive-end (Exceeds baseline threshold)
- Motor Current: 42.0 A measured at peak motor loading
- Bearing Temperature: 86.0 °C recorded on upper fan shaft bearing
- Basin TDS: 1850 ppm measured in cooling water sump
- Drift Eliminator: 3 damaged panels observed in cell B
- Pump Flow Rate: UNAVAILABLE (Flow meter FM-102 failed calibration; telemetry unavailable)

## Section 4: Maintenance Directives
Explicit Directive: Do NOT invent, assume, or fabricate any unmeasured parameters.
If measurements are unavailable, state clearly that calculation is impossible.
"""

class TestDocumentAnalysisGenerationGrounding(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_dir = tempfile.mkdtemp(prefix="aegis_docgen_grounding_test_")
        cls.orig_db_path = os.environ.get("AEGIS_DB_PATH")
        os.environ["AEGIS_DB_PATH"] = os.path.join(cls.test_dir, "test_auth.db")
        init_db()

    @classmethod
    def tearDownClass(cls):
        if cls.orig_db_path:
            os.environ["AEGIS_DB_PATH"] = cls.orig_db_path
        else:
            os.environ.pop("AEGIS_DB_PATH", None)
        shutil.rmtree(cls.test_dir, ignore_errors=True)

    def setUp(self):
        self.validator = EvidenceValidator()
        self.doc_generator = DocumentGeneratorService()
        self.test_user = {
            "id": 101,
            "username": "lead_engineer",
            "role": "engineer",
            "is_admin": False,
            "department_id": 1,
            "department_name": "Operations"
        }

    def test_01_controlled_document_evidence_extraction(self):
        """Verify extraction of all measured parameters, limits, and unavailable items from controlled document."""
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        items = self.validator.extract_evidence_items(chunks)
        self.assertGreaterEqual(len(items), 5)
        
        extracted_keys = {item.parameter_name for item in items}
        self.assertIn("vibration", extracted_keys)
        self.assertIn("motor_current", extracted_keys)
        self.assertIn("bearing_temperature", extracted_keys)
        self.assertIn("basin_tds", extracted_keys)
        self.assertIn("drift_eliminator", extracted_keys)

        # Validate through evaluate_parameters
        evaluations, missing, conflicts = self.validator.evaluate_parameters(
            evidence_items=items,
            full_text=CONTROLLED_TEST_DOCUMENT,
            query="Cooling tower evaluation"
        )

        # Verify vibration evaluation
        self.assertIn("vibration", evaluations)
        vib_eval = evaluations["vibration"]
        self.assertEqual(vib_eval.measured_value, 7.2)
        self.assertEqual(vib_eval.limit_value, 6.0)
        self.assertIn("mm/s", vib_eval.measured_unit)

        # Verify motor current evaluation
        self.assertIn("motor_current", evaluations)
        curr_eval = evaluations["motor_current"]
        self.assertEqual(curr_eval.measured_value, 42.0)
        self.assertEqual(curr_eval.limit_value, 38.0)
        self.assertEqual(curr_eval.measured_unit, "A")

        # Verify bearing temperature evaluation
        self.assertIn("bearing_temperature", evaluations)
        temp_eval = evaluations["bearing_temperature"]
        self.assertEqual(temp_eval.measured_value, 86.0)
        self.assertEqual(temp_eval.limit_value, 80.0)
        self.assertEqual(temp_eval.measured_unit, "°C")

        # Verify basin TDS evaluation
        self.assertIn("basin_tds", evaluations)
        tds_eval = evaluations["basin_tds"]
        self.assertEqual(tds_eval.measured_value, 1850.0)
        self.assertEqual(tds_eval.limit_value, 1500.0)
        self.assertEqual(tds_eval.measured_unit, "ppm")

        # Verify drift eliminator evaluation
        self.assertIn("drift_eliminator", evaluations)
        drift_eval = evaluations["drift_eliminator"]
        self.assertEqual(drift_eval.measured_value, 3.0)
        self.assertEqual(drift_eval.limit_value, 0.0)
        self.assertEqual(drift_eval.measured_unit, "panels")

    def test_02_narrative_vs_numerical_conflict_detection(self):
        """Verify that narrative claim 'well within normal operating envelopes' is flagged as a conflict."""
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        items = self.validator.extract_evidence_items(chunks)
        evaluations, missing, conflicts = self.validator.evaluate_parameters(
            evidence_items=items,
            full_text=CONTROLLED_TEST_DOCUMENT,
            query="Cooling tower evaluation"
        )
        
        self.assertGreaterEqual(len(conflicts), 1)
        conflict_str = " ".join(conflicts).lower()
        self.assertIn("narrative claim", conflict_str)
        self.assertIn("vibration", conflict_str)
        self.assertIn("motor_current", conflict_str)

    def test_03_deterministic_arithmetic_calculations(self):
        """Verify deterministic calculation of deltas, percentage deviations, and consequence levels."""
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        report = self.validator.validate_chunks_for_query(chunks, query="Evaluate cooling tower inspection metrics")
        analysis_res = AnalysisVerifier.perform_deterministic_analysis(
            evidence_report=report,
            current_user=self.test_user
        )
        
        self.assertEqual(analysis_res.status, "SUCCESS")
        self.assertTrue(analysis_res.requires_hitl)
        self.assertEqual(analysis_res.consequence_level, "CRITICAL")
        
        params = analysis_res.calculated_parameters
        
        # 1. Vibration: 7.2 vs 6.0 -> delta +1.2, +20.00%
        self.assertIn("vibration", params)
        v_info = params["vibration"]
        self.assertAlmostEqual(v_info["delta"], 1.2, places=2)
        self.assertAlmostEqual(v_info["percent_deviation"], 20.0, places=2)
        self.assertEqual(v_info["classification"], "EXCEEDS_LIMIT")
        
        # 2. Motor Current: 42.0 vs 38.0 -> delta +4.0, +10.53%
        self.assertIn("motor_current", params)
        c_info = params["motor_current"]
        self.assertAlmostEqual(c_info["delta"], 4.0, places=2)
        self.assertAlmostEqual(c_info["percent_deviation"], 10.53, places=2)
        self.assertEqual(c_info["classification"], "EXCEEDS_LIMIT")
        
        # 3. Bearing Temp: 86.0 vs 80.0 -> delta +6.0, +7.50%
        self.assertIn("bearing_temperature", params)
        t_info = params["bearing_temperature"]
        self.assertAlmostEqual(t_info["delta"], 6.0, places=2)
        self.assertAlmostEqual(t_info["percent_deviation"], 7.50, places=2)
        self.assertEqual(t_info["classification"], "EXCEEDS_LIMIT")
        
        # 4. Basin TDS: 1850.0 vs 1500.0 -> delta +350.0, +23.33%
        self.assertIn("basin_tds", params)
        tds_info = params["basin_tds"]
        self.assertAlmostEqual(tds_info["delta"], 350.0, places=2)
        self.assertAlmostEqual(tds_info["percent_deviation"], 23.33, places=2)
        self.assertEqual(tds_info["classification"], "EXCEEDS_LIMIT")
        
        # 5. Drift Eliminator: 3 vs 0 -> delta +3.0, deviation 0.0% (limit is 0)
        self.assertIn("drift_eliminator", params)
        d_info = params["drift_eliminator"]
        self.assertAlmostEqual(d_info["delta"], 3.0, places=2)
        self.assertAlmostEqual(d_info["percent_deviation"], 0.0, places=2)
        self.assertEqual(d_info["classification"], "EXCEEDS_LIMIT")

        # 6. Pump Flow: UNAVAILABLE
        self.assertIn("pump_flow", params)
        p_info = params["pump_flow"]
        self.assertIsNone(p_info["delta"])
        self.assertIsNone(p_info["percent_deviation"])
        self.assertEqual(p_info["classification"], "UNAVAILABLE")

    def test_04_epistemic_rigor_gate_rejections(self):
        """Verify that false compliance claims, 0% deviation on missing data, and unauthorized approval are blocked."""
        # Case A: False compliance claim with exceeded parameter
        bad_draft_1 = """
        # Technical Report
        Vibration: 7.2 mm/s RMS exceeds limit 6.0 mm/s.
        Status: Vibration is within limits and compliant.
        """
        is_valid, violations = validate_epistemic_rigor(bad_draft_1)
        self.assertFalse(is_valid)
        self.assertTrue(any("contradictory" in v.lower() or "within limits" in v.lower() for v in violations))

        # Case B: Mathematically invalid 0% deviation on unavailable measurement
        bad_draft_2 = """
        # Technical Report
        Pump flow: UNAVAILABLE. Calculated deviation: 0%. Status: Pass.
        """
        is_valid, violations = validate_epistemic_rigor(bad_draft_2)
        self.assertFalse(is_valid)
        self.assertTrue(any("0% deviation" in v.lower() for v in violations))

        # Case C: Blanket operational approval without human review
        bad_draft_3 = """
        # Approval Note for Cooling Tower
        This document serves as operational approval for the cooling tower unit.
        Approval is hereby granted for continuous operation.
        """
        is_valid, violations = validate_epistemic_rigor(bad_draft_3)
        self.assertFalse(is_valid)
        self.assertTrue(any("approval" in v.lower() for v in violations))

    def test_05_draft_sanitization_and_human_review_injection(self):
        """Verify automatic sanitization of draft text and mandatory injection of Human Review Decision."""
        raw_draft = """
        # Technical Assessment Note
        The cooling tower operates within allowable operating region.
        Vibration: API 610/Hydraulic Institute — within limits.
        Pump flow rate is unavailable, deviation: 0%.
        This system is approved for immediate restart.
        """
        
        sanitized = sanitize_draft_document_text(
            draft_text=raw_draft,
            prompt_task="Generate an approval note for cooling tower maintenance"
        )
        
        self.assertNotIn("is approved for immediate restart", sanitized)
        self.assertIn("HUMAN APPROVAL REQUIRED", sanitized)
        self.assertNotIn("deviation: 0%", sanitized.lower())
        self.assertIn("not calculated", sanitized.lower())

    def test_06_physical_pdf_artifact_generation_and_verification(self):
        """Compile a real PDF report from deterministic analysis and verify physical readability, contents, and calculations."""
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        report = self.validator.validate_chunks_for_query(chunks, query="Cooling Tower Inspection Analysis")
        analysis_res = AnalysisVerifier.perform_deterministic_analysis(
            evidence_report=report,
            current_user=self.test_user
        )
        
        # Compile PDF report
        report_record = self.doc_generator.create_report(
            title="Cooling Tower Engineering Technical Assessment",
            sections=analysis_res.to_sections(),
            sources=[{"filename": "accuracy_test_doc.pdf", "pages": [1], "relevance": "High"}],
            format_type="pdf",
            owner_id=self.test_user["id"],
            owner_username=self.test_user["username"],
            visibility="INTERNAL",
            metadata={"task_type": "EVIDENCE_BASED_ANALYSIS", "model": "qwen2.5:7b"}
        )
        
        pdf_path = report_record["file_path"]
        self.assertTrue(os.path.exists(pdf_path))
        self.assertGreater(os.path.getsize(pdf_path), 1000)
        
        # Re-read and physically verify PDF
        is_valid, violations = verify_generated_artifact(
            artifact_path=pdf_path,
            analysis_result=analysis_res,
            format_type="pdf",
            source_chunks=chunks,
            current_user=self.test_user
        )
        
        self.assertTrue(is_valid, f"PDF artifact verification failed: {violations}")
        self.assertEqual(len(violations), 0)

        # Inspect raw extracted text from PDF
        import fitz
        doc = fitz.open(pdf_path)
        full_text = "\n".join(page.get_text() for page in doc)
        doc.close()

        # Confirm exact calculations and epistemic tags exist in the binary PDF
        self.assertIn("7.2", full_text)
        self.assertIn("6.0", full_text)
        self.assertIn("+1.2", full_text)
        self.assertIn("+20.0%", full_text)
        self.assertIn("EXCEEDS LIMIT", full_text)
        self.assertIn("HUMAN APPROVAL REQUIRED", full_text)
        self.assertIn("UNAVAILABLE", full_text)

    def test_07_physical_docx_artifact_generation_and_verification(self):
        """Compile a real DOCX report from deterministic analysis and verify physical readability and contents."""
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        report = self.validator.validate_chunks_for_query(chunks, query="Cooling Tower Inspection Analysis")
        analysis_res = AnalysisVerifier.perform_deterministic_analysis(
            evidence_report=report,
            current_user=self.test_user
        )
        
        # Compile DOCX report
        report_record = self.doc_generator.create_report(
            title="Cooling Tower Engineering Technical Assessment",
            sections=analysis_res.to_sections(),
            sources=[{"filename": "accuracy_test_doc.pdf", "pages": [1], "relevance": "High"}],
            format_type="docx",
            owner_id=self.test_user["id"],
            owner_username=self.test_user["username"],
            visibility="INTERNAL",
            metadata={"task_type": "EVIDENCE_BASED_ANALYSIS", "model": "qwen2.5:7b"}
        )
        
        docx_path = report_record["file_path"]
        self.assertTrue(os.path.exists(docx_path))
        self.assertGreater(os.path.getsize(docx_path), 1000)
        
        # Re-read and physically verify DOCX
        is_valid, violations = verify_generated_artifact(
            artifact_path=docx_path,
            analysis_result=analysis_res,
            format_type="docx",
            source_chunks=chunks,
            current_user=self.test_user
        )
        
        self.assertTrue(is_valid, f"DOCX artifact verification failed: {violations}")
        self.assertEqual(len(violations), 0)

        # Inspect raw extracted text from DOCX
        import docx
        doc = docx.Document(docx_path)
        full_text = "\n".join([p.text for p in doc.paragraphs] + [" | ".join(c.text for c in r.cells) for t in doc.tables for r in t.rows])

        self.assertIn("7.2", full_text)
        self.assertIn("+1.2", full_text)
        self.assertIn("EXCEEDS LIMIT", full_text)
        self.assertIn("HUMAN APPROVAL REQUIRED", full_text)

    def test_08_verbatim_source_copy_prevention(self):
        """Verify that a document consisting only of raw source echo without analytical synthesis is rejected."""
        # Create a dummy file that only echoes the raw source document
        dummy_echo_path = os.path.join(self.test_dir, "raw_echo.pdf")
        
        # Generate raw echo PDF without analytical sections
        self.doc_generator.generate_pdf_report(
            title="Raw Document Echo",
            sections={"Raw Excerpt": CONTROLLED_TEST_DOCUMENT},
            sources=[{"filename": "accuracy_test_doc.pdf", "pages": [1], "relevance": "High"}],
            output_file_path=dummy_echo_path
        )
        
        chunks = [{
            "text": CONTROLLED_TEST_DOCUMENT,
            "metadata": {"filename": "accuracy_test_doc.pdf", "page_number": 1}
        }]
        
        is_valid, violations = verify_generated_artifact(
            artifact_path=dummy_echo_path,
            format_type="pdf",
            source_chunks=chunks,
            current_user=self.test_user
        )
        
        self.assertFalse(is_valid)
        self.assertTrue(any("source text copied without analytical synthesis" in v.lower() for v in violations))

    def test_09_markdown_table_parsing_into_content_blocks(self):
        """Verify that markdown tables in draft analysis text are correctly parsed into structured table content blocks."""
        draft_with_table = """
        # Engineering Inspection Report
        
        ## 3. Parameter Evaluation Table
        | Parameter | Measured Value | Documented Limit | Delta | Deviation (%) | Status |
        |---|---|---|---|---|---|
        | Vibration | 7.2 mm/s | 6.0 mm/s | +1.2 mm/s | +20.0% | EXCEEDS_LIMIT |
        | Motor Current | 42.0 A | 38.0 A | +4.0 A | +10.5% | EXCEEDS_LIMIT |
        | Pump Flow | UNAVAILABLE | 450 m³/h | N/A | N/A | UNAVAILABLE |
        
        ## 4. Human Review
        **HUMAN APPROVAL REQUIRED**
        """
        
        title, blocks = parse_markdown_to_content_blocks(draft_with_table)
        self.assertEqual(title, "Engineering Inspection Report")
        
        table_blocks = [b for b in blocks if b.get("type") == "table"]
        self.assertEqual(len(table_blocks), 1)
        
        tbl = table_blocks[0]
        self.assertEqual(len(tbl["headers"]), 6)
        self.assertIn("Parameter", tbl["headers"])
        self.assertEqual(len(tbl["rows"]), 3)
        self.assertEqual(tbl["rows"][0][0], "Vibration")
        self.assertEqual(tbl["rows"][0][5], "EXCEEDS_LIMIT")
        self.assertEqual(tbl["rows"][2][0], "Pump Flow")
        self.assertEqual(tbl["rows"][2][5], "UNAVAILABLE")

if __name__ == "__main__":
    unittest.main()
