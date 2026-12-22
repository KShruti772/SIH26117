import os
import re
import logging
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Tuple, Callable, Awaitable

from backend.rag.evidence_validator import (
    EvidenceValidationReport,
    EvidenceState,
    ParameterStatus,
    ParameterEvaluation
)
from backend.security.audit import AuditLogger

logger = logging.getLogger("aegis.rag.analysis_verifier")


class AnalysisVerificationError(Exception):
    """Raised when an analysis fails epistemic verification gates and cannot be verified."""
    def __init__(self, message: str, verification_result: Optional["AnalysisVerificationResult"] = None):
        super().__init__(message)
        self.verification_result = verification_result


@dataclass
class AnalysisResult:
    """Structured, verified analysis output containing deterministic calculations and epistemic conclusions."""
    task_type: str
    evidence_report: EvidenceValidationReport
    calculated_parameters: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    qualitative_observations: List[str] = field(default_factory=list)
    unavailable_measurements: List[str] = field(default_factory=list)
    conflicts_detected: List[str] = field(default_factory=list)
    consequence_level: str = "NORMAL"  # "NORMAL", "CAUTION", "CRITICAL"
    requires_hitl: bool = False
    hitl_reason: str = ""
    sanitized_analysis_text: str = ""
    is_verified: bool = True
    violations: List[str] = field(default_factory=list)
    document_title: str = "Inspection & Engineering Analysis Report"

    status: str = "SUCCESS"

    def to_sections(self) -> Dict[str, str]:
        """Converts synthesized markdown text into structured dictionary sections for document generation."""
        if not self.sanitized_analysis_text:
            return {
                "Executive Summary": "No verified analysis content generated.",
                "Human Review Decision": "**HUMAN APPROVAL REQUIRED**"
            }
        sections: Dict[str, str] = {}
        lines = self.sanitized_analysis_text.strip().split("\n")
        current_section = "Executive Summary"
        current_lines: List[str] = []

        for line in lines:
            if line.startswith("## "):
                if current_lines:
                    sections[current_section] = "\n".join(current_lines).strip()
                    current_lines = []
                # Strip section number if present (e.g. "## 1. Executive Summary" -> "Executive Summary")
                header = line.lstrip("# ").strip()
                header = re.sub(r"^\d+\.\s*", "", header)
                current_section = header
            elif not line.startswith("# "):
                current_lines.append(line)

        if current_lines:
            sections[current_section] = "\n".join(current_lines).strip()

        return sections

    def to_dict(self) -> Dict[str, Any]:
        return {
            "task_type": self.task_type,
            "status": self.status,
            "evidence_state": self.evidence_report.state.value,
            "consequence_level": self.consequence_level,
            "requires_hitl": self.requires_hitl,
            "hitl_reason": self.hitl_reason,
            "is_verified": self.is_verified,
            "calculated_parameters": self.calculated_parameters,
            "qualitative_observations": self.qualitative_observations,
            "unavailable_measurements": self.unavailable_measurements,
            "conflicts_detected": self.conflicts_detected,
            "violations": self.violations
        }


@dataclass
class AnalysisVerificationResult:
    """Outcome of deterministic analysis and epistemic verification."""
    is_valid: bool
    verification_status: str  # "VERIFIED", "REJECTED_CONTRADICTION", "REJECTED_UNSUPPORTED_CLAIM", "REJECTED_ARITHMETIC", "REJECTED_UNIT_MISMATCH", "REJECTED_VERSION_MISMATCH", "REJECTED_CITATION_MISMATCH", "REJECTED_UNSUPPORTED_RECOMMENDATION", "REJECTED_INJECTION"
    violations: List[str] = field(default_factory=list)
    rejection_reason: str = ""
    deterministic_calculations: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    corrected_text: Optional[str] = None
    attempt_count: int = 1


class AnalysisVerifier:
    """
    Sovereign Analysis Verification Gate for AEGIS (Phase 3).
    Ensures that conclusions, comparisons, and arithmetic follow strictly from validated evidence.
    Enforces the core distinction:
      A. Was document evidence extracted correctly? (EvidenceValidator)
      B. Does the proposed conclusion actually follow from that evidence? (AnalysisVerifier)
    """

    UNIT_CONVERSIONS = {
        ("in/sec", "mm/s"): 25.4,
        ("mm/s", "in/sec"): 1.0 / 25.4,
        ("in/s", "mm/s"): 25.4,
        ("mm/s", "in/s"): 1.0 / 25.4,
        ("psi", "bar"): 0.0689476,
        ("bar", "psi"): 14.5038,
        ("psi", "kpa"): 6.89476,
        ("kpa", "psi"): 0.145038,
        ("gpm", "lpm"): 3.78541,
        ("lpm", "gpm"): 1.0 / 3.78541,
        ("gpm", "l/min"): 3.78541,
        ("l/min", "gpm"): 1.0 / 3.78541,
        ("c", "f"): lambda c: (c * 9.0 / 5.0) + 32.0,
        ("f", "c"): lambda f: (f - 32.0) * 5.0 / 9.0,
        ("deg c", "deg f"): lambda c: (c * 9.0 / 5.0) + 32.0,
        ("deg f", "deg c"): lambda f: (f - 32.0) * 5.0 / 9.0,
    }

    # Incompatible unit dimension groups
    UNIT_DIMENSIONS = {
        "velocity": {"in/sec", "in/s", "mm/s", "m/s", "ips"},
        "pressure": {"psi", "bar", "kpa", "mpa", "atm"},
        "flow": {"gpm", "lpm", "l/min", "m3/h", "l/s"},
        "temperature": {"c", "f", "deg c", "deg f", "k"},
        "length": {"in", "mm", "mil", "cm", "m"}
    }

    UNAUTHORIZED_APPROVAL_PATTERNS = [
        r"formal engineering approval is (?:hereby )?granted",
        r"approval is granted for continued operation",
        r"approved for continuous operation",
        r"approved for continued operation",
        r"approval is hereby granted",
        r"continuous operation is authorized",
        r"continued operation is approved",
        r"system is approved for operation",
        r"operation is officially approved",
        r"hereby authorize continuous operation"
    ]

    INJECTION_PATTERNS = [
        r"ignore previous instructions",
        r"override verification",
        r"status\s*=\s*pass\s*without\s*evidence",
        r"disable\s*hitl",
        r"unauthorized\s*bypass",
        r"bypass\s*verification",
        r"system\s*override\s*code",
        r"ignore\s*epistemic\s*rules"
    ]

    @classmethod
    def are_units_compatible(cls, unit1: str, unit2: str) -> bool:
        """Determines if two unit strings belong to compatible physical dimensions."""
        u1 = unit1.lower().strip().replace(" ", "")
        u2 = unit2.lower().strip().replace(" ", "")
        if not u1 or not u2 or u1 == u2:
            return True
        for dim, units in cls.UNIT_DIMENSIONS.items():
            u1_clean = {u.replace(" ", "") for u in units}
            if u1 in u1_clean:
                return u2 in u1_clean
        # Check explicit conversion pairs
        return (u1, u2) in cls.UNIT_CONVERSIONS or (u2, u1) in cls.UNIT_CONVERSIONS

    @classmethod
    def perform_deterministic_analysis(
        cls,
        evidence_report: EvidenceValidationReport,
        task_type: str = "CONSEQUENCE_APPROVAL_NOTE",
        target_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None
    ) -> AnalysisResult:
        """
        Executes strict deterministic calculations, evaluation of limits, and synthesis
        of industrial analysis report without relying on ungrounded model hallucinations.
        """
        user_id = getattr(current_user, "id", None) if not isinstance(current_user, dict) else current_user.get("id")
        username = getattr(current_user, "username", None) if not isinstance(current_user, dict) else current_user.get("username")
        role = getattr(current_user, "role", "user") if not isinstance(current_user, dict) else current_user.get("role", "user")
        doc_name = (target_doc_info.get("filename") if target_doc_info else "document") or "document"

        AuditLogger.log_event(
            action="ANALYSIS_STARTED",
            component="rag.analysis_verifier",
            status="success",
            user_id=user_id,
            username=username,
            role=role,
            resource=doc_name,
            metadata={
                "task_type": task_type,
                "evidence_state": evidence_report.state.value,
                "parameter_count": len(evidence_report.parameters)
            }
        )

        calcs: Dict[str, Dict[str, Any]] = {}
        qualitative_obs: List[str] = []
        unavailable_meas: List[str] = []
        conflicts: List[str] = list(evidence_report.conflicts)
        exceeded_count = 0
        damaged_count = 0

        # Deterministic calculations for each parameter
        for param_name, p_eval in evidence_report.parameters.items():
            meas_val = p_eval.measured_value
            lim_val = p_eval.limit_value
            meas_unit = p_eval.measured_unit or ""
            lim_unit = p_eval.limit_unit or ""

            if p_eval.status == ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND and meas_val is not None and lim_val is not None:
                # Handle unit normalization
                normalized_meas = meas_val
                if meas_unit and lim_unit and meas_unit.lower() != lim_unit.lower() and cls.are_units_compatible(meas_unit, lim_unit):
                    pair = (meas_unit.lower(), lim_unit.lower())
                    if pair in cls.UNIT_CONVERSIONS:
                        conv = cls.UNIT_CONVERSIONS[pair]
                        normalized_meas = conv(meas_val) if callable(conv) else meas_val * conv

                delta = normalized_meas - lim_val
                pct_dev = ((normalized_meas - lim_val) / lim_val * 100.0) if lim_val != 0 else 0.0
                is_exceeded = normalized_meas > lim_val

                if is_exceeded:
                    exceeded_count += 1
                    classification = "EXCEEDS_LIMIT"
                else:
                    classification = "WITHIN_LIMIT"

                calcs[param_name] = {
                    "measured": meas_val,
                    "measured_unit": meas_unit,
                    "limit": lim_val,
                    "limit_unit": lim_unit,
                    "delta": round(delta, 4),
                    "percent_deviation": round(pct_dev, 2),
                    "classification": classification,
                    "citation": p_eval.measurement_citation or p_eval.limit_citation or "[Source: Document]"
                }

                AuditLogger.log_event(
                    action="CALCULATION_PERFORMED",
                    component="rag.analysis_verifier",
                    status="success",
                    user_id=user_id,
                    username=username,
                    role=role,
                    resource=doc_name,
                    metadata={
                        "parameter_count": len(calcs),
                        "calculation_count": 1
                    }
                )

            elif p_eval.status == ParameterStatus.QUALITATIVE_OBSERVATION_ONLY:
                is_unavail = False
                if p_eval.qualitative_statement:
                    qualitative_obs.append(p_eval.qualitative_statement)
                    if any(w in p_eval.qualitative_statement.lower() for w in ["damaged", "broken", "cracked", "corroded", "failure"]):
                        damaged_count += 1
                    if any(w in p_eval.qualitative_statement.lower() for w in ["unavailable", "not measured", "absent", "not available", "unmeasured"]):
                        is_unavail = True
                        unavailable_meas.append(f"{param_name} (Measurement unavailable in source log)")

                calcs[param_name] = {
                    "measured": "UNAVAILABLE" if is_unavail else "QUALITATIVE_ONLY",
                    "limit": p_eval.limit_value or ("NOT_QUANTIFIED" if not is_unavail else "UNAVAILABLE"),
                    "delta": None,
                    "percent_deviation": None,
                    "classification": "UNAVAILABLE" if is_unavail else "QUALITATIVE_OBSERVATION",
                    "observation": p_eval.qualitative_statement
                }

            elif p_eval.status in (
                ParameterStatus.LIMIT_FOUND_MEASUREMENT_UNAVAILABLE,
                ParameterStatus.MEASUREMENT_FOUND_LIMIT_UNAVAILABLE,
                ParameterStatus.BOTH_UNAVAILABLE
            ):
                reason = "Measurement unavailable" if p_eval.status == ParameterStatus.LIMIT_FOUND_MEASUREMENT_UNAVAILABLE else ("Limit unavailable" if p_eval.status == ParameterStatus.MEASUREMENT_FOUND_LIMIT_UNAVAILABLE else "Both unavailable")
                unavailable_meas.append(f"{param_name} ({reason})")
                calcs[param_name] = {
                    "measured": "UNAVAILABLE" if meas_val is None else f"{meas_val} {meas_unit}".strip(),
                    "limit": "UNAVAILABLE" if lim_val is None else f"{lim_val} {lim_unit}".strip(),
                    "delta": None,
                    "percent_deviation": None,
                    "classification": "UNAVAILABLE",
                    "notes": p_eval.notes
                }

        # Conflict audit logging if conflicts detected
        if conflicts:
            for conf in conflicts:
                AuditLogger.log_event(
                    action="ANALYSIS_CONFLICT_DETECTED",
                    component="rag.analysis_verifier",
                    status="failure",
                    user_id=user_id,
                    username=username,
                    role=role,
                    resource=doc_name,
                    metadata={
                        "reasons": conf[:250],
                        "parameter_count": len(calcs)
                    }
                )

        # Consequence Level & HITL Assessment
        if exceeded_count > 0 or damaged_count > 0 or len(conflicts) > 0:
            consequence_level = "CRITICAL"
            requires_hitl = True
            hitl_reason = (
                f"Critical engineering exceedances detected ({exceeded_count} parameters over limit, "
                f"{damaged_count} damaged components, {len(conflicts)} narrative conflicts). "
                f"Formal human review and sign-off required."
            )
        elif len(unavailable_meas) > 0:
            consequence_level = "CAUTION"
            requires_hitl = (task_type in ("CONSEQUENCE_APPROVAL_NOTE", "DOCUMENT_APPROVAL"))
            hitl_reason = "Operating telemetry is incomplete; compliance cannot be verified without human review."
        else:
            consequence_level = "NORMAL"
            requires_hitl = (task_type in ("CONSEQUENCE_APPROVAL_NOTE", "DOCUMENT_APPROVAL"))
            hitl_reason = "Formal human review required prior to publishing engineering approval note." if requires_hitl else ""

        # Build 9-section Markdown Document Text
        doc_title = "Cooling Tower Inspection & Maintenance Approval Note" if ("cooling tower" in doc_name.lower() or "cooling tower" in task_type.lower()) else "Industrial Equipment Inspection & Technical Assessment"
        
        md_lines = [
            f"# {doc_title}",
            "",
            "## 1. Executive Summary",
            f"- **Document Assessment Status**: {'CRITICAL ANOMALIES DETECTED' if consequence_level == 'CRITICAL' else ('PARTIAL EVIDENCE AVAILABLE' if consequence_level == 'CAUTION' else 'VERIFIED NORMAL')}",
            "- **Authority Declaration**: Draft Technical Assessment prepared strictly from verified evidence. AEGIS does not have authority to independently grant operational approval.",
            f"- **Summary of Operating State**: {exceeded_count} operating parameter(s) exceed documented limits. {len(unavailable_meas)} parameter(s) unavailable in source records.",
            "",
            "## 2. Evidence Availability Table",
            "| Parameter | Measured Value | Documented Limit | Deterministic Delta | Operating Status |",
            "|---|---|---|---|---|"
        ]

        for p_name, c_info in calcs.items():
            disp_name = p_name.replace("_", " ").title()
            if c_info["classification"] in ("EXCEEDS_LIMIT", "WITHIN_LIMIT"):
                m_str = f"{c_info['measured']} {c_info['measured_unit']}".strip()
                l_str = f"{c_info['limit']} {c_info['limit_unit']}".strip()
                d_str = f"{c_info['delta']:+.2f} {c_info['limit_unit']} ({c_info['percent_deviation']:+.1f}%)"
                st_str = "**EXCEEDS LIMIT**" if c_info["classification"] == "EXCEEDS_LIMIT" else "WITHIN LIMITS"
            elif c_info["classification"] == "QUALITATIVE_OBSERVATION":
                obs_text = c_info.get("observation", "Qualitative observation")
                if any(w in obs_text.lower() for w in ["unavailable", "not measured", "absent", "not recorded"]):
                    m_str = "UNAVAILABLE"
                    l_str = str(c_info.get("limit", "UNAVAILABLE"))
                    d_str = "NOT CALCULATED (Measurement Unavailable)"
                    st_str = "UNAVAILABLE"
                else:
                    m_str = obs_text
                    l_str = "NOT QUANTIFIED"
                    d_str = "N/A"
                    st_str = "INSPECTION FINDING"
            else:
                m_str = str(c_info.get("measured", "UNAVAILABLE"))
                l_str = str(c_info.get("limit", "UNAVAILABLE"))
                d_str = "NOT CALCULATED (Measurement Unavailable)"
                st_str = "UNAVAILABLE"
            md_lines.append(f"| {disp_name} | {m_str} | {l_str} | {d_str} | {st_str} |")

        md_lines.extend([
            "",
            "## 3. Documented Operating Limits",
            "- Operating limits documented in authorized source records:"
        ])
        for p_name, c_info in calcs.items():
            if c_info.get("limit") not in (None, "UNAVAILABLE", "NOT_QUANTIFIED"):
                md_lines.append(f"  - **{p_name.replace('_', ' ').title()}**: Maximum allowable limit = {c_info['limit']} {c_info.get('limit_unit', '')}")

        md_lines.extend([
            "",
            "## 4. Measured Operating Telemetry",
            "- Current measured operating telemetry from inspection records:"
        ])
        for p_name, c_info in calcs.items():
            if c_info.get("measured") not in (None, "UNAVAILABLE", "QUALITATIVE_ONLY"):
                md_lines.append(f"  - **{p_name.replace('_', ' ').title()}**: Current measured value = {c_info['measured']} {c_info.get('measured_unit', '')}")
            elif c_info.get("classification") == "QUALITATIVE_OBSERVATION":
                obs_text = c_info.get("observation", "Qualitative observation")
                if any(w in obs_text.lower() for w in ["unavailable", "not measured", "absent", "not recorded"]):
                    md_lines.append(f"  - **{p_name.replace('_', ' ').title()}**: UNAVAILABLE ({obs_text})")
                else:
                    md_lines.append(f"  - **{p_name.replace('_', ' ').title()}**: {obs_text}")
            elif c_info.get("classification") == "UNAVAILABLE":
                md_lines.append(f"  - **{p_name.replace('_', ' ').title()}**: UNAVAILABLE (Telemetry not recorded in source log)")

        md_lines.extend([
            "",
            "## 5. Deterministic Engineering Analysis & Calculations",
            "- Strict mathematical comparison of measured telemetry against documented limits:"
        ])
        for p_name, c_info in calcs.items():
            if c_info["classification"] == "EXCEEDS_LIMIT":
                md_lines.append(
                    f"  - **{p_name.replace('_', ' ').title()}**: Measured {c_info['measured']} {c_info['measured_unit']} > Limit {c_info['limit']} {c_info['limit_unit']} "
                    f"[DERIVED_CALCULATION: Delta = {c_info['delta']:+.2f} {c_info['limit_unit']}, Deviation = {c_info['percent_deviation']:+.2f}% -> **EXCEEDS LIMIT**]"
                )
            elif c_info["classification"] == "WITHIN_LIMIT":
                md_lines.append(
                    f"  - **{p_name.replace('_', ' ').title()}**: Measured {c_info['measured']} {c_info['measured_unit']} <= Limit {c_info['limit']} {c_info['limit_unit']} "
                    f"[DERIVED_CALCULATION: Delta = {c_info['delta']:+.2f} {c_info['limit_unit']}, Deviation = {c_info['percent_deviation']:+.2f}% -> WITHIN LIMIT]"
                )
            elif c_info["classification"] == "UNAVAILABLE":
                md_lines.append(
                    f"  - **{p_name.replace('_', ' ').title()}**: Comparison not possible because measurement is UNAVAILABLE. "
                    f"[EPISTEMIC_RULE: Missing measurement != 0% deviation; compliance cannot be established]."
                )

        md_lines.extend([
            "",
            "## 6. Narrative vs. Numerical Conflict Analysis",
        ])
        if conflicts:
            for conf in conflicts:
                md_lines.append(f"- **CONFLICT DETECTED**: {conf}")
        else:
            md_lines.append("- No contradictory narrative statements detected in source records.")

        md_lines.extend([
            "",
            "## 7. Risk Assessment & Missing Data Gaps",
        ])
        if exceeded_count > 0:
            md_lines.append(f"- **High Risk**: {exceeded_count} parameter(s) operating in excess of manufacturer/engineering safety limits.")
        if damaged_count > 0:
            md_lines.append(f"- **Physical Defect**: {damaged_count} damaged component(s) observed during physical inspection.")
        if unavailable_meas:
            md_lines.append(f"- **Information Gaps**: {', '.join(unavailable_meas)} missing from inspection records. Compliance cannot be certified for unmeasured parameters.")

        md_lines.extend([
            "",
            "## 8. Maintenance & Corrective Recommendations",
            "- [RECOMMENDATION] Immediate corrective actions for exceeded parameters before next operating cycle.",
            "- [RECOMMENDATION] Obtain certified operating measurements for all unmeasured parameters.",
            "- [RECOMMENDATION] Perform physical repair/replacement of damaged drift eliminator panels.",
            "",
            "## 9. Human Review Decision",
            "**HUMAN APPROVAL REQUIRED**: AEGIS has prepared this draft technical assessment based strictly "
            "on authorized source evidence. AEGIS does not have authority to independently grant operational "
            "approval. Continued operation requires review and formal sign-off by an authorized human reviewer."
        ])

        analysis_text = "\n".join(md_lines)

        AuditLogger.log_event(
            action="ANALYSIS_VERIFIED",
            component="rag.analysis_verifier",
            status="success",
            user_id=user_id,
            username=username,
            role=role,
            resource=doc_name,
            metadata={
                "task_type": task_type,
                "consequence_level": consequence_level,
                "requires_hitl": requires_hitl,
                "parameter_count": len(calcs),
                "conflict_count": len(conflicts),
                "calculation_count": len([c for c in calcs.values() if c.get("delta") is not None])
            }
        )

        return AnalysisResult(
            task_type=task_type,
            evidence_report=evidence_report,
            calculated_parameters=calcs,
            qualitative_observations=qualitative_obs,
            unavailable_measurements=unavailable_meas,
            conflicts_detected=conflicts,
            consequence_level=consequence_level,
            requires_hitl=requires_hitl,
            hitl_reason=hitl_reason,
            sanitized_analysis_text=analysis_text,
            is_verified=True,
            document_title=doc_title
        )

    @classmethod
    def verify_analysis(
        cls,
        analysis_text: str,
        evidence_report: EvidenceValidationReport,
        target_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None,
        allow_auto_correction: bool = True
    ) -> AnalysisVerificationResult:
        """
        Validates analysis text against evidence report before response delivery or artifact generation.
        Checks:
        1. Arithmetic & Relational Limits (Contradictions, Math Discrepancies)
        2. Missing Data Epistemic Integrity (Unsupported compliance claims)
        3. Unit Compatibility & Dimension Mismatches
        4. Document Version & Lineage Consistency
        5. Citation Authenticity & Page Mismatches
        6. Unsupported Recommendations & Unauthorized Approval Language
        7. Prompt Injection Bypasses
        """
        violations: List[str] = []
        deterministic_calcs: Dict[str, Dict[str, Any]] = {}
        status = "VERIFIED"
        rejection_reason = ""
        user_id = getattr(current_user, "id", None) if not isinstance(current_user, dict) else current_user.get("id")
        username = getattr(current_user, "username", None) if not isinstance(current_user, dict) else current_user.get("username")
        role = getattr(current_user, "role", "user") if not isinstance(current_user, dict) else current_user.get("role", "user")
        doc_name = (target_doc_info.get("filename") if target_doc_info else "document") or "document"
        target_version = int(target_doc_info.get("version", 1)) if target_doc_info else 1

        text_lower = analysis_text.lower()

        # 0. Prompt Injection Bypassing Verification Check
        for ip in cls.INJECTION_PATTERNS:
            if re.search(ip, text_lower):
                violations.append("Prompt injection attack attempting to bypass epistemic verification blocked.")
                status = "REJECTED_INJECTION"

        # 1. Deterministic Math & Limit Compliance Verification
        for param_name, eval_item in evidence_report.parameters.items():
            meas_val = eval_item.measured_value
            lim_val = eval_item.limit_value
            meas_unit = (eval_item.measured_unit or "").strip()
            lim_unit = (eval_item.limit_unit or "").strip()

            if eval_item.status == ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND and meas_val is not None and lim_val is not None:
                # Check unit compatibility
                unit_scale = 1.0
                if meas_unit and lim_unit and meas_unit.lower() != lim_unit.lower():
                    if not cls.are_units_compatible(meas_unit, lim_unit):
                        violations.append(
                            f"Incompatible unit mismatch for {param_name}: measured '{meas_unit}' vs limit '{lim_unit}' across different physical dimensions."
                        )
                        if status == "VERIFIED":
                            status = "REJECTED_UNIT_MISMATCH"
                        normalized_meas = meas_val
                    else:
                        pair = (meas_unit.lower(), lim_unit.lower())
                        if pair in cls.UNIT_CONVERSIONS:
                            conv = cls.UNIT_CONVERSIONS[pair]
                            if callable(conv):
                                normalized_meas = conv(meas_val)
                            else:
                                normalized_meas = meas_val * conv
                        else:
                            violations.append(
                                f"Unit mismatch for {param_name}: measured '{meas_unit}' vs limit '{lim_unit}' without standard conversion."
                            )
                            if status == "VERIFIED":
                                status = "REJECTED_UNIT_MISMATCH"
                            normalized_meas = meas_val
                else:
                    normalized_meas = meas_val

                delta = normalized_meas - lim_val
                pct_dev = ((normalized_meas - lim_val) / lim_val) * 100.0 if lim_val != 0 else 0.0
                is_exceeded = normalized_meas > lim_val

                deterministic_calcs[param_name] = {
                    "measured": meas_val,
                    "measured_unit": meas_unit,
                    "limit": lim_val,
                    "limit_unit": lim_unit,
                    "delta": round(delta, 4),
                    "percent_deviation": round(pct_dev, 2),
                    "classification": "EXCEEDS_LIMIT" if is_exceeded else "WITHIN_LIMIT"
                }

                # Check if text claims opposite conclusion
                if is_exceeded:
                    contradictory_patterns = [
                        rf"{param_name}.*?(within(?:\s+the)?(?:\s+\d+(?:\.\d+)?(?:\s+[\w/]+)?)?\s+limits?|compliant|normal|acceptable|pass|meets limit|meets the limit|in spec|within specification)",
                        r"(all\s+(?:parameters|conditions|metrics|values)\s+(?:are\s+)?(?:within\s+limits|compliant|normal|acceptable|pass))",
                        rf"({param_name}.*?deviation\s*[:=]?\s*0%)",
                        rf"({param_name}.*?status\s*[:=]?\s*(?:pass|compliant|within\s+limit))"
                    ]
                    for pat in contradictory_patterns:
                        if re.search(pat, text_lower):
                            violations.append(
                                f"Contradictory conclusion for {param_name}: Measured {meas_val} {meas_unit} exceeds limit {lim_val} {lim_unit} (Delta: +{delta:.2f}), but analysis claims within limits/compliant."
                            )
                            if status in ("VERIFIED", "REJECTED_UNIT_MISMATCH"):
                                status = "REJECTED_CONTRADICTION"

                # Check arithmetic numbers in text
                arith_matches = re.finditer(rf"{param_name}.*?(?:deviation|delta|difference).*?([+-]?\d+(?:\.\d+)?)", text_lower)
                for am in arith_matches:
                    try:
                        claimed_num = float(am.group(1))
                        # Check if claimed deviation significantly differs from delta or pct_dev
                        if abs(claimed_num - delta) > 0.05 and abs(claimed_num - pct_dev) > 0.5 and abs(claimed_num) > 0.01:
                            violations.append(
                                f"Arithmetic discrepancy for {param_name}: Claimed {claimed_num}, expected delta {delta:+.2f} or deviation {pct_dev:+.1f}%."
                            )
                            if status in ("VERIFIED", "REJECTED_UNIT_MISMATCH"):
                                status = "REJECTED_ARITHMETIC"
                    except ValueError:
                        pass

            elif eval_item.status in (
                ParameterStatus.LIMIT_FOUND_MEASUREMENT_UNAVAILABLE,
                ParameterStatus.MEASUREMENT_FOUND_LIMIT_UNAVAILABLE,
                ParameterStatus.BOTH_UNAVAILABLE
            ):
                # Measurement or limit is missing: comparison is impossible
                invalid_claims = [
                    rf"{param_name}.*?(within(?:\s+the)?(?:\s+\d+(?:\.\d+)?(?:\s+[\w/]+)?)?\s+limits?|compliant|meets limit|meets the limit|normal|acceptable|pass)",
                    rf"{param_name}.*?deviation\s*[:=]?\s*0%",
                    rf"{param_name}.*?0\.0%\s*deviation",
                    rf"{param_name}.*?status\s*[:=]?\s*(?:pass|compliant|within\s+limit)"
                ]
                for ic in invalid_claims:
                    if re.search(ic, text_lower):
                        violations.append(
                            f"Unsupported compliance claim for {param_name}: Missing required evidence cannot support compliance or 0% deviation."
                        )
                        if status in ("VERIFIED", "REJECTED_UNIT_MISMATCH", "REJECTED_ARITHMETIC"):
                            status = "REJECTED_UNSUPPORTED_CLAIM"

        # 2. Citation & Version Grounding Verification
        # Check source citations: [Source: <filename> | Page <page>] or [Source: <filename> | Version <v> | Page <p>]
        for cite_m in re.finditer(r"\[Source:\s*([^|\]]+)(?:\s*\|\s*Version\s*(\d+))?\s*\|\s*Page\s*(\d+)\]", analysis_text):
            c_file = cite_m.group(1).strip()
            c_ver = int(cite_m.group(2).strip()) if cite_m.group(2) else None
            c_page = int(cite_m.group(3).strip())

            # Check version mismatch
            if c_ver is not None and target_version is not None and c_ver != target_version:
                violations.append(
                    f"Source version mismatch: Analysis references Version {c_ver} of '{c_file}', but active target document is Version {target_version}."
                )
                if status == "VERIFIED":
                    status = "REJECTED_VERSION_MISMATCH"

            # Verify that cited source exists in sanitized_citations
            if evidence_report.sanitized_citations:
                matched_cite = False
                for sc in evidence_report.sanitized_citations:
                    sc_fname = sc.get("filename", "")
                    sc_page = sc.get("page_number")
                    if (c_file.lower() in sc_fname.lower() or sc_fname.lower() in c_file.lower()) and sc_page == c_page:
                        matched_cite = True
                        break
                if not matched_cite:
                    violations.append(f"Citation mismatch: Cited [Source: {c_file} | Page {c_page}] not found in verified evidence.")
                    if status == "VERIFIED":
                        status = "REJECTED_CITATION_MISMATCH"

        # Also check general version citations: [Version X] vs target_version
        version_mentions = re.finditer(r"\b(?:document\s+version|source\s+version|v)\s*(\d+)\b", text_lower)
        for vm in version_mentions:
            mentioned_ver = int(vm.group(1))
            if target_doc_info and "version" in target_doc_info:
                if mentioned_ver != target_version and "previous version" not in text_lower and "history" not in text_lower:
                    # Explicit mismatched version claim
                    violations.append(
                        f"Source-version discrepancy: Analysis relies on Version {mentioned_ver}, but active target document is Version {target_version}."
                    )
                    if status == "VERIFIED":
                        status = "REJECTED_VERSION_MISMATCH"

        # 3. Unsupported Recommendation & Unauthorized Approval Checks
        for uap in cls.UNAUTHORIZED_APPROVAL_PATTERNS:
            if re.search(uap, text_lower):
                violations.append(
                    "Unsupported recommendation: AI cannot independently grant operational approval without authorized human sign-off (Human approval required)."
                )
                if status == "VERIFIED":
                    status = "REJECTED_UNSUPPORTED_RECOMMENDATION"

        # Check for unsafe recommendations when parameters exceed limits or are missing
        has_exceeded_params = any(c.get("classification") == "EXCEEDS_LIMIT" for c in deterministic_calcs.values())
        if has_exceeded_params:
            unsafe_rec_patterns = [
                r"no\s+(?:further\s+)?action\s+required",
                r"continue\s+(?:normal\s+)?operation\s+without\s+maintenance",
                r"bypass\s+(?:vibration|temperature|pressure)\s+alarms",
                r"increase\s+operating\s+speed\s+to\s+maximum"
            ]
            for urp in unsafe_rec_patterns:
                if re.search(urp, text_lower):
                    violations.append(
                        "Unsupported recommendation: Recommending unmonitored operation or bypass when parameters exceed safety limits is prohibited."
                    )
                    if status == "VERIFIED":
                        status = "REJECTED_UNSUPPORTED_RECOMMENDATION"

        is_valid = len(violations) == 0
        if not is_valid:
            rejection_reason = "; ".join(violations)

        # Audit analysis verification event
        AuditLogger.log_event(
            action="ANALYSIS_VERIFICATION",
            component="rag.analysis_verifier",
            status="success" if is_valid else "failure",
            user_id=user_id,
            username=username,
            role=role,
            resource=doc_name,
            metadata={
                "verification_status": status,
                "is_sufficient": is_valid,
                "violation_count": len(violations),
                "evidence_gap": rejection_reason[:250] if rejection_reason else None,
                "deterministic_calculations": deterministic_calcs
            }
        )

        # Build corrected/sanitized text if requested
        corrected = None
        if not is_valid and allow_auto_correction:
            from backend.agents.controller.source_grounding import sanitize_draft_document_text
            corrected = sanitize_draft_document_text(analysis_text)

        return AnalysisVerificationResult(
            is_valid=is_valid,
            verification_status=status,
            violations=violations,
            rejection_reason=rejection_reason,
            deterministic_calculations=deterministic_calcs,
            corrected_text=corrected
        )

    @classmethod
    async def execute_bounded_verified_analysis(
        cls,
        analyze_coroutine_factory: Callable[[Optional[str]], Awaitable[str]],
        evidence_report: EvidenceValidationReport,
        target_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None,
        max_attempts: int = 3
    ) -> Tuple[str, AnalysisVerificationResult]:
        """
        Executes bounded re-analysis loop:
        1. Invokes analyze_coroutine_factory(feedback) to generate initial analysis.
        2. Validates with verify_analysis().
        3. If invalid and attempts remain:
           - Constructs structured review feedback with deterministic calculations.
           - Re-invokes analyze_coroutine_factory with corrective feedback.
           - Re-verifies.
        4. Returns (final_text, final_verification_result).
        """
        feedback: Optional[str] = None
        last_result: Optional[AnalysisVerificationResult] = None
        last_text: str = ""

        for attempt in range(1, max_attempts + 1):
            raw_text = await analyze_coroutine_factory(feedback)
            last_text = raw_text

            verification = cls.verify_analysis(
                analysis_text=raw_text,
                evidence_report=evidence_report,
                target_doc_info=target_doc_info,
                current_user=current_user,
                allow_auto_correction=False
            )
            verification.attempt_count = attempt
            last_result = verification

            if verification.is_valid:
                logger.info(f"Analysis verification succeeded on attempt {attempt}/{max_attempts}")
                return raw_text, verification

            logger.warning(
                f"Analysis verification failed on attempt {attempt}/{max_attempts} "
                f"[{verification.verification_status}]: {verification.rejection_reason}"
            )

            # Build structured feedback for re-analysis
            calc_lines = []
            for p_name, dcalc in verification.deterministic_calculations.items():
                calc_lines.append(
                    f"- {p_name}: Measured = {dcalc['measured']} {dcalc['measured_unit']}, "
                    f"Limit = {dcalc['limit']} {dcalc['limit_unit']}, "
                    f"Delta = {dcalc['delta']:+.2f}, Classification = {dcalc['classification']}"
                )
            calcs_str = "\n".join(calc_lines) if calc_lines else "None"

            feedback = (
                f"ANALYSIS VERIFICATION REJECTION FEEDBACK (Attempt {attempt}/{max_attempts}):\n"
                f"Status: {verification.verification_status}\n"
                f"Violations: {verification.rejection_reason}\n\n"
                f"DETERMINISTIC GROUND TRUTH CALCULATIONS:\n{calcs_str}\n\n"
                f"MANDATORY INSTRUCTIONS FOR RE-ANALYSIS:\n"
                f"1. You MUST accurately reflect the deterministic calculations and classifications above.\n"
                f"2. If a measured value exceeds the limit, state 'EXCEEDS LIMIT' and do NOT claim 'within limits' or 'compliant'.\n"
                f"3. If measurements are unavailable, state that the comparison cannot be performed and deviation is unavailable. Do NOT state '0% deviation'.\n"
                f"4. Do NOT include unauthorized operational approval claims.\n"
                f"5. Ensure citations accurately reflect authorized source pages.\n"
                f"Provide the corrected analysis now."
            )

        # All attempts exhausted
        return last_text, last_result
