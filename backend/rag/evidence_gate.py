"""
Sovereign Evidence-to-Action Gate for AEGIS.
Enforces deterministic evidence validation, claim-specific sufficiency, analysis verification,
and Human-in-the-Loop gating before consequential deliverables or actions are permitted.
"""

import os
import re
import logging
from enum import Enum
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Tuple, Union

from backend.rag.evidence_validator import (
    EvidenceState,
    EvidenceValidationReport,
    ParameterStatus,
    ParameterEvaluation,
)
from backend.rag.analysis_verifier import (
    AnalysisVerifier,
    AnalysisVerificationResult,
    AnalysisResult,
    AnalysisVerificationError,
)
from backend.security.models import ApprovalStatus, ApprovalActionType
from backend.security.audit import AuditLogger

logger = logging.getLogger("aegis.rag.evidence_gate")


class GateDecisionState(str, Enum):
    """Authoritative decision states for the Evidence-to-Action Gate."""
    ALLOWED = "ALLOWED"
    BLOCKED_INSUFFICIENT_EVIDENCE = "BLOCKED_INSUFFICIENT_EVIDENCE"
    BLOCKED_CONFLICTING_EVIDENCE = "BLOCKED_CONFLICTING_EVIDENCE"
    BLOCKED_ANALYSIS_VERIFICATION = "BLOCKED_ANALYSIS_VERIFICATION"
    PENDING_HUMAN_APPROVAL = "PENDING_HUMAN_APPROVAL"
    BLOCKED_ARTIFACT_VERIFICATION = "BLOCKED_ARTIFACT_VERIFICATION"


# Consequential intent keywords indicating high-stakes engineering or operational conclusions
CONSEQUENTIAL_PATTERNS = [
    r"\bconsequence\s+approval\s+notes?\b",
    r"\boperational\s+compliance\s+approvals?\b",
    r"\bformal\s+engineering\s+approval\s+notes?\b",
    r"\bcompliance\s+(?:certification|conclusion|finding|assessment|verification|audit|evaluation)\b",
    r"\boperating\s+limits?\b",
    r"\b(grant|issue|certify|approve)\s+(?:operational\s+)?restart\b",
    r"\b(approve|certify)\s+continued\s+operation\b",
    r"\brestart\s+recommendations?\b",
    r"\bconsequence\b"
]

# Non-consequential patterns where informative summaries are permitted under partial evidence
NON_CONSEQUENTIAL_PATTERNS = [
    r"\bsummarize\b",
    r"\bsummary\b",
    r"\boverview\b",
    r"\bformat\b",
    r"\bconvert\b",
    r"\btranslate\b",
    r"\bexplain\b",
    r"\blist\s+all\b",
]


@dataclass
class GateDecision:
    """Outcome of the Evidence-to-Action Gate evaluation."""
    state: GateDecisionState
    is_allowed: bool
    reason: str
    consequence_level: str = "NORMAL"  # "NORMAL", "CAUTION", "CRITICAL"
    requires_hitl: bool = False
    hitl_reason: str = ""
    violations: List[str] = field(default_factory=list)
    missing_evidence: List[str] = field(default_factory=list)
    conflicts: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "state": self.state.value,
            "is_allowed": self.is_allowed,
            "reason": self.reason,
            "consequence_level": self.consequence_level,
            "requires_hitl": self.requires_hitl,
            "hitl_reason": self.hitl_reason,
            "violations": self.violations,
            "missing_evidence": self.missing_evidence,
            "conflicts": self.conflicts,
            "metadata": self.metadata
        }


class EvidenceToActionGate:
    """
    Central Evidence-to-Action Decision Gate.
    Determines whether an action, draft, or deliverable is permitted to proceed,
    must be paused for Human-in-the-Loop review, or must be strictly blocked.
    """

    @classmethod
    def is_consequential(
        cls,
        task_type: Optional[str] = None,
        text_or_query: Optional[str] = None,
        plan_category: Optional[str] = None,
        consequence_level: Optional[str] = None
    ) -> bool:
        """
        Determines whether a task or request is consequential (safety, compliance, approval, operating limits)
        versus non-consequential (ordinary summarization, formatting, document conversion, informational reports).
        """
        if consequence_level == "CRITICAL":
            return True

        norm_task = (task_type or "").upper().strip()
        norm_cat = (plan_category or "").upper().strip()

        if norm_task in (
            "CONSEQUENCE_APPROVAL_NOTE",
            "DOCUMENT_APPROVAL",
            "CRITICAL_ACTION_APPROVAL",
            "SAFETY_ASSESSMENT",
            "COMPLIANCE_EVALUATION"
        ):
            return True

        # Non-consequential explicit handling for general summaries, conversions, reports, docgen, and QA
        non_conseq_tasks = (
            "DOCUMENT_SUMMARY", "DOCUMENT_CONVERSION", "DOCUMENT_QA", "GENERAL_CONVERSATION",
            "REPORT_GENERATION", "DOCUMENT_ANALYSIS", "VISION_ANALYSIS", "DOCUMENT_GENERATION",
            "CATEGORY_A", "CATEGORY_B", "CATEGORY_C", "CATEGORY_D", "CATEGORY_MIXED", "CATEGORY_DOCGEN", "CATEGORY_CODE_GEN"
        )
        if norm_task in non_conseq_tasks or norm_cat in non_conseq_tasks:
            combined_text = f"{text_or_query or ''}".lower()
            consequential_triggers = [
                "grant restart", "approve restart", "certify compliance",
                "consequence approval note", "authorize operation", "approve continued operation",
                "safety critical override", "restart recommendation", "issue operational compliance",
                "formal engineering approval note", "formal operational approval note",
                "operating limits and compliance"
            ]
            if any(c in combined_text for c in consequential_triggers):
                return True
            return False

        combined_text = f"{task_type or ''} {text_or_query or ''} {plan_category or ''}".lower()
        if any(re.search(pat, combined_text) for pat in CONSEQUENTIAL_PATTERNS):
            return True

        return False

    @classmethod
    def evaluate(
        cls,
        evidence_report: Optional[EvidenceValidationReport],
        analysis_result: Optional[Union[AnalysisResult, AnalysisVerificationResult]] = None,
        task_type: str = "DOCUMENT_ANALYSIS",
        query_or_intent: str = "",
        hitl_status: Optional[str] = None,
        target_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None
    ) -> GateDecision:
        """
        Evaluates the Evidence-to-Action decision using verified evidence, analysis verification,
        and human approval state.
        """
        user_id = getattr(current_user, "id", None) if not isinstance(current_user, dict) else current_user.get("id")
        username = getattr(current_user, "username", None) if not isinstance(current_user, dict) else current_user.get("username")
        role = getattr(current_user, "role", "user") if not isinstance(current_user, dict) else current_user.get("role", "user")
        doc_name = (target_doc_info.get("filename") if target_doc_info else "document") or "document"

        # Determine consequence level
        consequence_level = "NORMAL"
        if isinstance(analysis_result, AnalysisResult):
            consequence_level = analysis_result.consequence_level
        elif evidence_report and (evidence_report.conflicts or any(p.status == ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND and p.measured_value is not None and p.limit_value is not None and p.measured_value > p.limit_value for p in evidence_report.parameters.values())):
            consequence_level = "CRITICAL"

        is_conseq = cls.is_consequential(
            task_type=task_type,
            text_or_query=query_or_intent,
            consequence_level=consequence_level
        )

        norm_hitl = (hitl_status or "").upper().strip()
        is_hitl_approved = norm_hitl in (ApprovalStatus.APPROVED.value, ApprovalStatus.MODIFIED.value, "COMPLETED")

        missing_evidence: List[str] = []
        conflicts: List[str] = []
        violations: List[str] = []

        if evidence_report:
            missing_evidence = list(evidence_report.missing_evidence)
            conflicts = list(evidence_report.conflicts)

        # 1. Analysis Verification Check (Math discrepancies, unit mismatches always block)
        if analysis_result:
            if isinstance(analysis_result, AnalysisVerificationResult):
                if not analysis_result.is_valid:
                    violations = list(analysis_result.violations)
                    reason = f"Analysis verification gate rejected conclusions: {analysis_result.rejection_reason}"
                    cls._log_gate_audit(
                        action="EPISTEMIC_VIOLATION_BLOCKED",
                        status="failure",
                        user_id=user_id,
                        username=username,
                        role=role,
                        resource=doc_name,
                        reason=reason
                    )
                    return GateDecision(
                        state=GateDecisionState.BLOCKED_ANALYSIS_VERIFICATION,
                        is_allowed=False,
                        reason=reason,
                        consequence_level=consequence_level,
                        violations=violations
                    )
            elif isinstance(analysis_result, AnalysisResult):
                if not analysis_result.is_verified:
                    violations = list(analysis_result.violations)
                    reason = f"Structured analysis unverified: {'; '.join(violations)}"
                    return GateDecision(
                        state=GateDecisionState.BLOCKED_ANALYSIS_VERIFICATION,
                        is_allowed=False,
                        reason=reason,
                        consequence_level=consequence_level,
                        violations=violations
                    )

        # 2. If already approved by authorized human reviewer, allow execution to proceed
        if is_hitl_approved:
            cls._log_gate_audit(
                action="EVIDENCE_VALIDATED",
                status="success",
                user_id=user_id,
                username=username,
                role=role,
                resource=doc_name,
                reason="Consequential deliverable verified and authorized by human reviewer."
            )
            return GateDecision(
                state=GateDecisionState.ALLOWED,
                is_allowed=True,
                reason="Consequential deliverable authorized by authenticated human reviewer.",
                consequence_level=consequence_level,
                requires_hitl=True,
                hitl_reason="Approved by human reviewer.",
                missing_evidence=missing_evidence,
                conflicts=conflicts
            )

        # 3. Evidence Conflicting Check
        if evidence_report and evidence_report.state == EvidenceState.EVIDENCE_CONFLICTING:
            reason = f"Evidence contains unresolved contradictions: {'; '.join(conflicts) if conflicts else evidence_report.summary}"
            cls._log_gate_audit(
                action="EPISTEMIC_VIOLATION_BLOCKED",
                status="failure",
                user_id=user_id,
                username=username,
                role=role,
                resource=doc_name,
                reason=reason
            )
            return GateDecision(
                state=GateDecisionState.BLOCKED_CONFLICTING_EVIDENCE,
                is_allowed=False,
                reason=reason,
                consequence_level="CRITICAL",
                requires_hitl=True,
                hitl_reason="Conflicting evidence requires human reconciliation.",
                conflicts=conflicts,
                missing_evidence=missing_evidence
            )

        # 4. Evidence Missing / Unavailable Check
        if evidence_report and evidence_report.state in (EvidenceState.EVIDENCE_UNAVAILABLE, EvidenceState.EXTRACTION_FAILED):
            if is_conseq:
                reason = f"Required technical evidence is unavailable for consequential action: {evidence_report.summary}"
                cls._log_gate_audit(
                    action="EVIDENCE_GAP_DETECTED",
                    status="failure",
                    user_id=user_id,
                    username=username,
                    role=role,
                    resource=doc_name,
                    reason=reason
                )
                return GateDecision(
                    state=GateDecisionState.BLOCKED_INSUFFICIENT_EVIDENCE,
                    is_allowed=False,
                    reason=reason,
                    consequence_level="CAUTION",
                    missing_evidence=missing_evidence
                )
            else:
                logger.info(f"Gate permitting non-consequential report with unavailable evidence: {evidence_report.summary}")

        # 5. Claim-Specific Sufficiency Check on Partial Evidence
        if evidence_report and evidence_report.state == EvidenceState.EVIDENCE_PARTIAL:
            if is_conseq:
                reason = f"Consequential action blocked: evidence is partial and missing operative parameters ({'; '.join(missing_evidence)})."
                cls._log_gate_audit(
                    action="EVIDENCE_GAP_DETECTED",
                    status="failure",
                    user_id=user_id,
                    username=username,
                    role=role,
                    resource=doc_name,
                    reason=reason
                )
                return GateDecision(
                    state=GateDecisionState.BLOCKED_INSUFFICIENT_EVIDENCE,
                    is_allowed=False,
                    reason=reason,
                    consequence_level="CAUTION",
                    missing_evidence=missing_evidence
                )
            else:
                logger.info(f"Gate permitting non-consequential output with partial evidence gaps: {missing_evidence}")

        # 6. Human-in-the-Loop (HITL) Check for Consequential Outputs
        requires_hitl = False
        hitl_reason = ""
        if isinstance(analysis_result, AnalysisResult):
            requires_hitl = analysis_result.requires_hitl
            hitl_reason = analysis_result.hitl_reason
        elif is_conseq or consequence_level in ("CAUTION", "CRITICAL"):
            requires_hitl = True
            hitl_reason = "Consequential engineering/operational assessment requires authorized human sign-off."

        if requires_hitl and not is_hitl_approved:
            reason = f"Action paused for Human-in-the-Loop review: {hitl_reason}"
            cls._log_gate_audit(
                action="WAITING_FOR_HUMAN",
                status="success",
                user_id=user_id,
                username=username,
                role=role,
                resource=doc_name,
                reason=reason
            )
            return GateDecision(
                state=GateDecisionState.PENDING_HUMAN_APPROVAL,
                is_allowed=False,
                reason=reason,
                consequence_level=consequence_level,
                requires_hitl=True,
                hitl_reason=hitl_reason
            )

        # 7. All Gate Criteria Satisfied -> ALLOWED
        cls._log_gate_audit(
            action="EVIDENCE_VALIDATED",
            status="success",
            user_id=user_id,
            username=username,
            role=role,
            resource=doc_name,
            reason="All evidence, verification, and approval checks passed."
        )
        return GateDecision(
            state=GateDecisionState.ALLOWED,
            is_allowed=True,
            reason="Evidence is validated, epistemic analysis verified, and required approvals satisfied.",
            consequence_level=consequence_level,
            requires_hitl=requires_hitl,
            hitl_reason=hitl_reason,
            missing_evidence=missing_evidence,
            conflicts=conflicts
        )

    @classmethod
    def _log_gate_audit(
        cls,
        action: str,
        status: str,
        user_id: Optional[int],
        username: Optional[str],
        role: str,
        resource: str,
        reason: str
    ) -> None:
        """Internal helper to log structured audit events for gate decisions using valid audit actions."""
        try:
            AuditLogger.log_event(
                action=action,
                component="rag.evidence_gate",
                status=status,
                user_id=user_id,
                username=username,
                role=role,
                resource=resource,
                metadata={"reason": reason[:300]}
            )
        except Exception as e:
            logger.warning(f"Could not log gate audit event {action}: {e}")
