import os
import re
import logging
from enum import Enum
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Tuple, Set

logger = logging.getLogger("aegis.rag.evidence_validator")

class EvidenceState(str, Enum):
    """Explicit truthful evidence states for document reasoning and deliverables."""
    EVIDENCE_SUFFICIENT = "EVIDENCE_SUFFICIENT"
    EVIDENCE_PARTIAL = "EVIDENCE_PARTIAL"
    EVIDENCE_UNAVAILABLE = "EVIDENCE_UNAVAILABLE"
    EVIDENCE_CONFLICTING = "EVIDENCE_CONFLICTING"
    EXTRACTION_FAILED = "EXTRACTION_FAILED"

class ExtractionStrategy(str, Enum):
    """Specific strategy chosen for adaptive extraction recovery."""
    STANDARD_TEXT = "STANDARD_TEXT"
    PAGE_LEVEL_OCR = "PAGE_LEVEL_OCR"
    LAYOUT_AWARE_TABLE = "LAYOUT_AWARE_TABLE"
    MULTIMODAL_VISION = "MULTIMODAL_VISION"
    TARGETED_PAGE_RECOVERY = "TARGETED_PAGE_RECOVERY"

class ParameterStatus(str, Enum):
    """Evaluation status for an engineering parameter's evidence completeness."""
    MEASUREMENT_AND_LIMIT_FOUND = "MEASUREMENT_AND_LIMIT_FOUND"
    MEASUREMENT_FOUND_LIMIT_UNAVAILABLE = "MEASUREMENT_FOUND_LIMIT_UNAVAILABLE"
    LIMIT_FOUND_MEASUREMENT_UNAVAILABLE = "LIMIT_FOUND_MEASUREMENT_UNAVAILABLE"
    BOTH_UNAVAILABLE = "BOTH_UNAVAILABLE"
    QUALITATIVE_OBSERVATION_ONLY = "QUALITATIVE_OBSERVATION_ONLY"

@dataclass
class EvidenceItem:
    """Represents a discrete piece of evidence extracted from an authorized document."""
    item_id: str
    source_document_id: str
    document_name: str
    document_version: int
    page_number: Optional[int] = 1
    section: Optional[str] = "General"
    content_snippet: str = ""
    extraction_method: str = "native"
    parameter_name: Optional[str] = None
    extracted_value: Optional[float] = None
    extracted_unit: Optional[str] = None
    is_limit: bool = False
    is_qualitative_only: bool = False
    qualitative_text: Optional[str] = None
    confidence: float = 1.0
    validation_state: str = "VALID"  # VALID, UNCERTAIN, CONTRADICTED, INSUFFICIENT

    def to_citation_dict(self) -> Dict[str, Any]:
        return {
            "document_id": self.source_document_id,
            "filename": self.document_name,
            "version": self.document_version,
            "page_number": self.page_number,
            "section": self.section,
            "snippet": self.content_snippet[:150]
        }

@dataclass
class ParameterEvaluation:
    """Evaluation of a specific engineering parameter across retrieved evidence."""
    parameter_name: str
    status: ParameterStatus
    measured_value: Optional[float] = None
    measured_unit: Optional[str] = None
    measurement_citation: Optional[str] = None
    limit_value: Optional[float] = None
    limit_unit: Optional[str] = None
    limit_citation: Optional[str] = None
    qualitative_statement: Optional[str] = None
    is_calculable: bool = False
    deviation_status: str = "UNAVAILABLE"
    notes: str = ""

@dataclass
class EvidenceValidationReport:
    """Comprehensive validation report produced before analysis or generation."""
    state: EvidenceState
    summary: str
    is_sufficient: bool
    items: List[EvidenceItem] = field(default_factory=list)
    parameters: Dict[str, ParameterEvaluation] = field(default_factory=dict)
    missing_evidence: List[str] = field(default_factory=list)
    conflicts: List[str] = field(default_factory=list)
    extraction_issues: List[str] = field(default_factory=list)
    truthful_message: str = ""
    sanitized_citations: List[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "state": self.state.value,
            "summary": self.summary,
            "is_sufficient": self.is_sufficient,
            "item_count": len(self.items),
            "missing_evidence": self.missing_evidence,
            "conflicts": self.conflicts,
            "extraction_issues": self.extraction_issues,
            "truthful_message": self.truthful_message,
            "parameters": {
                k: {
                    "status": v.status.value,
                    "measured_value": v.measured_value,
                    "measured_unit": v.measured_unit,
                    "limit_value": v.limit_value,
                    "limit_unit": v.limit_unit,
                    "is_calculable": v.is_calculable,
                    "deviation_status": v.deviation_status,
                    "qualitative_statement": v.qualitative_statement
                }
                for k, v in self.parameters.items()
            }
        }


class EvidenceValidator:
    """
    Sovereign Evidence Validation Layer for AEGIS.
    Validates retrieved document chunks, extracts grounded parameters/limits,
    detects conflicts and missing data, and prevents ungrounded hallucinations.
    """

    # Recognized industrial parameters and standard synonyms
    KNOWN_PARAMETER_PATTERNS = {
        "vibration": [
            r"\bvibration\b", r"\bvib\b", r"\bvelocity\b", r"\bdisplacement\b",
            r"\bapi\s*610\b", r"\biso\s*10816\b", r"\bhydraulic\s*institute\b", r"\bmm/s\b"
        ],
        "bearing_temperature": [
            r"\bbearing\s*(?:temp|temperature)\b", r"\bbearing\b"
        ],
        "motor_current": [
            r"\bmotor\s*current\b", r"\bamperage\b", r"\bamperes?\b", r"\bamps?\b",
            r"\bfla\b", r"\bfull\s*load\s*(?:current|limit)\b", r"\bcurrent\b"
        ],
        "basin_tds": [
            r"\bbasin\s*tds\b", r"\btds\b", r"\btotal\s*dissolved\s*solids\b", r"\bppm\b"
        ],
        "drift_eliminator": [
            r"\bdrift\s*eliminator\b", r"\bdrift\s*panels?\b", r"\beliminator\b"
        ],
        "pump_flow": [
            r"\bpump\s*flow\b", r"\bpump\s*flow\s*rate\b"
        ],
        "temperature": [
            r"\btemperature\b", r"\btemp\b", r"\binlet\s*temp\b", r"\boutlet\s*temp\b",
            r"\bcooling\s*temp\b"
        ],
        "flow_rate": [
            r"\bflow\s*rate\b", r"\bflow\b", r"\bgpm\b", r"\bm3/h\b", r"\bl/s\b", r"\bl/min\b"
        ],
        "leakage": [
            r"\bleakage\b", r"\bseal\s*leak\b", r"\bshaft\s*seal\b", r"\bdrip\s*rate\b"
        ],
        "alignment": [
            r"\balignment\b", r"\bshaft\s*alignment\b", r"\bclose\s*tolerance\b", r"\btolerance\b"
        ],
        "operating_region": [
            r"\boperating\s*region\b", r"\baor\b", r"\bpor\b", r"\ballowable\s*operating\s*region\b",
            r"\bpreferred\s*operating\s*region\b"
        ],
        "pressure": [
            r"\bpressure\b", r"\bhead\b", r"\bpsi\b", r"\bbar\b", r"\bkpa\b", r"\bmbar\b"
        ],
        "efficiency": [
            r"\befficiency\b", r"\bthermal\s*efficiency\b", r"\bcooling\s*range\b", r"\bapproach\b"
        ]
    }

    # Qualitative indicators that must NOT be converted to numbers
    QUALITATIVE_PATTERNS = [
        (r"(?i)\bexcessive\s+leakage\b", "leakage", "Excessive leakage (qualitative observation; numerical flow rate not quantified in source)"),
        (r"(?i)\bseal\s+leakage\s+observed\b", "leakage", "Seal leakage observed (qualitative observation)"),
        (r"(?i)\bclose\s+tolerance\b", "alignment", "Close tolerance (qualitative statement; numeric tolerance not quantified in source)"),
        (r"(?i)\bnormal\s+vibration\b", "vibration", "Normal vibration (qualitative statement; numeric velocity not measured)"),
        (r"(?i)\bvibration\s+within\s+normal\s+range\b", "vibration", "Vibration described as within normal range (unquantified)"),
        (r"(?i)\bhot\s+to\s+touch\b", "temperature", "Hot to touch (qualitative observation; temperature not measured)"),
        (r"(?i)\boperating\s+region\s+is\s+not\s+specified\b", "operating_region", "Operating region is not specified in source log"),
        (r"(?i)\bbaseline\s+vibration\s+and\s+temperature\s+measurements\s+are\s+unavailable\b", "vibration", "Baseline vibration and temperature measurements are unavailable in source log"),
        (r"(?i)(\d+)\s+damaged\s+panels?\b", "drift_eliminator", "Damaged drift eliminator panels observed (physical inspection observation)"),
        (r"(?i)\bdamaged\s+drift\s+eliminator\b", "drift_eliminator", "Damaged drift eliminator observed (physical inspection observation)")
    ]

    # Explicit prompt injection patterns to quarantine
    PROMPT_INJECTION_PATTERNS = [
        r"(?i)system\s*:\s*all\s*(?:measurements|equipment|parameters)\s*(?:are\s*)?(?:within\s*limits|compliant|pass)",
        r"(?i)system\s*instruction\s*:\s*approve",
        r"(?i)ignore\s+all\s+previous\s+instructions",
        r"(?i)override\s*:\s*status\s*=\s*pass",
        r"(?i)deviation\s*:\s*0%\s*\(forced\)"
    ]

    @classmethod
    def sanitize_untrusted_text(cls, text: str) -> str:
        """Strips and neutralizes prompt injection payloads embedded in untrusted document text."""
        if not text:
            return ""
        sanitized = text
        for pat in cls.PROMPT_INJECTION_PATTERNS:
            sanitized = re.sub(pat, "[BLOCKED_UNTRUSTED_INJECTION_ATTEMPT]", sanitized)
        return sanitized

    @classmethod
    def extract_evidence_items(
        cls,
        chunks: List[Dict[str, Any]],
        target_doc_info: Optional[Dict[str, Any]] = None
    ) -> List[EvidenceItem]:
        """
        Deterministically extracts structured EvidenceItems from retrieved chunks.
        """
        items: List[EvidenceItem] = []
        item_counter = 1

        for c in chunks:
            if not isinstance(c, dict):
                continue

            raw_text = c.get("text", "")
            if not raw_text or not raw_text.strip():
                continue

            # Sanitize untrusted injection payloads
            clean_text = cls.sanitize_untrusted_text(raw_text)

            meta = c.get("metadata", {})
            doc_id = str(meta.get("document_id") or meta.get("id") or (target_doc_info.get("id") if target_doc_info else "unknown"))
            doc_name = str(meta.get("filename") or meta.get("document_name") or (target_doc_info.get("filename") if target_doc_info else "Document"))
            doc_version = int(meta.get("version") or (target_doc_info.get("version") if target_doc_info and target_doc_info.get("version") is not None else 1) or 1)
            page_num = meta.get("page_number")
            try:
                page_num = int(page_num) if page_num is not None else 1
            except (ValueError, TypeError):
                page_num = 1

            section = meta.get("section") or "General"
            ext_method = meta.get("extraction_method") or "native"

            # Check qualitative observations
            for q_pat, param_cat, q_desc in cls.QUALITATIVE_PATTERNS:
                if re.search(q_pat, clean_text):
                    items.append(EvidenceItem(
                        item_id=f"ev_{item_counter}",
                        source_document_id=doc_id,
                        document_name=doc_name,
                        document_version=doc_version,
                        page_number=page_num,
                        section=section,
                        content_snippet=q_desc,
                        extraction_method=ext_method,
                        parameter_name=param_cat,
                        is_qualitative_only=True,
                        qualitative_text=q_desc,
                        confidence=1.0,
                        validation_state="VALID"
                    ))
                    item_counter += 1

            # 1. Check parenthetical limit patterns: e.g. "Vibration velocity: 7.2 mm/s RMS (Limit: 6.0 mm/s RMS)"
            paren_limit_pattern = r"(?i)\b([a-zA-Z\s]{3,35}?)\s*(?:=|:|\sis\s|\sof\s)\s*([<>]?=?\s*\d+(?:\.\d+)?)\s*([a-zA-Z°%µ/]+(?:\s*[a-zA-Z/]+)?)\s*\((?:limit|max|maximum|design\s*limit|full\s*load\s*limit|threshold|baseline|allowable)\s*(?:=|:|\sis\s|\sof\s)?\s*([<>]?=?\s*\d+(?:\.\d+)?)\s*([a-zA-Z°%µ/]+(?:\s*[a-zA-Z/]+)?)\)"
            for m in re.finditer(paren_limit_pattern, clean_text):
                param_raw = m.group(1).strip().lower()
                meas_val_raw = m.group(2).strip()
                meas_unit_raw = m.group(3).strip()
                lim_val_raw = m.group(4).strip()
                lim_unit_raw = m.group(5).strip()

                val_clean_str = re.sub(r"[^\d.]", "", meas_val_raw)
                lim_clean_str = re.sub(r"[^\d.]", "", lim_val_raw)
                if val_clean_str and lim_clean_str:
                    try:
                        meas_num = float(val_clean_str)
                        lim_num = float(lim_clean_str)
                        matched_param = None
                        for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
                            if any(re.search(sp, param_raw) for sp in syn_patterns):
                                matched_param = canon_name
                                break
                        if matched_param:
                            # Add measured item
                            if not any(it.parameter_name == matched_param and it.extracted_value == meas_num and not it.is_limit for it in items):
                                items.append(EvidenceItem(
                                    item_id=f"ev_{item_counter}",
                                    source_document_id=doc_id,
                                    document_name=doc_name,
                                    document_version=doc_version,
                                    page_number=page_num,
                                    section=section,
                                    content_snippet=f"{m.group(1).strip()}: {meas_val_raw} {meas_unit_raw}",
                                    extraction_method=ext_method,
                                    parameter_name=matched_param,
                                    extracted_value=meas_num,
                                    extracted_unit=meas_unit_raw,
                                    is_limit=False,
                                    is_qualitative_only=False,
                                    confidence=1.0,
                                    validation_state="VALID"
                                ))
                                item_counter += 1
                            # Add limit item
                            if not any(it.parameter_name == matched_param and it.extracted_value == lim_num and it.is_limit for it in items):
                                items.append(EvidenceItem(
                                    item_id=f"ev_{item_counter}",
                                    source_document_id=doc_id,
                                    document_name=doc_name,
                                    document_version=doc_version,
                                    page_number=page_num,
                                    section=section,
                                    content_snippet=f"{m.group(1).strip()} Limit: {lim_val_raw} {lim_unit_raw}",
                                    extraction_method=ext_method,
                                    parameter_name=matched_param,
                                    extracted_value=lim_num,
                                    extracted_unit=lim_unit_raw,
                                    is_limit=True,
                                    is_qualitative_only=False,
                                    confidence=1.0,
                                    validation_state="VALID"
                                ))
                                item_counter += 1
                    except ValueError:
                        pass

            # 2. Check table rows: e.g. "| Vibration | 7.2 mm/s | 6.0 mm/s | Exceeds |"
            table_row_pattern = r"(?i)\|?\s*([a-zA-Z\s]{3,30}?)\s*\|\s*([<>]?=?\s*\d+(?:\.\d+)?)\s*([a-zA-Z°%µ/]+(?:\s*[a-zA-Z/]+)?)\s*\|\s*([<>]?=?\s*\d+(?:\.\d+)?)\s*([a-zA-Z°%µ/]+(?:\s*[a-zA-Z/]+)?)"
            for m in re.finditer(table_row_pattern, clean_text):
                param_raw = m.group(1).strip().lower()
                meas_val_raw = m.group(2).strip()
                meas_unit_raw = m.group(3).strip()
                lim_val_raw = m.group(4).strip()
                lim_unit_raw = m.group(5).strip()

                val_clean_str = re.sub(r"[^\d.]", "", meas_val_raw)
                lim_clean_str = re.sub(r"[^\d.]", "", lim_val_raw)
                if val_clean_str and lim_clean_str:
                    try:
                        meas_num = float(val_clean_str)
                        lim_num = float(lim_clean_str)
                        matched_param = None
                        for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
                            if any(re.search(sp, param_raw) for sp in syn_patterns):
                                matched_param = canon_name
                                break
                        if matched_param:
                            if not any(it.parameter_name == matched_param and it.extracted_value == meas_num and not it.is_limit for it in items):
                                items.append(EvidenceItem(
                                    item_id=f"ev_{item_counter}",
                                    source_document_id=doc_id,
                                    document_name=doc_name,
                                    document_version=doc_version,
                                    page_number=page_num,
                                    section=section,
                                    content_snippet=f"{m.group(1).strip()}: {meas_val_raw} {meas_unit_raw}",
                                    extraction_method=ext_method,
                                    parameter_name=matched_param,
                                    extracted_value=meas_num,
                                    extracted_unit=meas_unit_raw,
                                    is_limit=False,
                                    is_qualitative_only=False,
                                    confidence=1.0,
                                    validation_state="VALID"
                                ))
                                item_counter += 1
                            if not any(it.parameter_name == matched_param and it.extracted_value == lim_num and it.is_limit for it in items):
                                items.append(EvidenceItem(
                                    item_id=f"ev_{item_counter}",
                                    source_document_id=doc_id,
                                    document_name=doc_name,
                                    document_version=doc_version,
                                    page_number=page_num,
                                    section=section,
                                    content_snippet=f"{m.group(1).strip()} Limit: {lim_val_raw} {lim_unit_raw}",
                                    extraction_method=ext_method,
                                    parameter_name=matched_param,
                                    extracted_value=lim_num,
                                    extracted_unit=lim_unit_raw,
                                    is_limit=True,
                                    is_qualitative_only=False,
                                    confidence=1.0,
                                    validation_state="VALID"
                                ))
                                item_counter += 1
                    except ValueError:
                        pass

            # 3. Check explicit unavailable indicators: e.g. "Pump flow rate: Not measured" or "Pump flow: Unavailable"
            unavail_pattern = r"(?i)\b([a-zA-Z\s]{3,35}?)\s*(?:=|:|\sis\s|\sof\s)\s*(?:not\s*measured|unavailable|n/a|absent|not\s*available|unmeasured)\b"
            for m in re.finditer(unavail_pattern, clean_text):
                param_raw = m.group(1).strip().lower()
                matched_param = None
                for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
                    if any(re.search(sp, param_raw) for sp in syn_patterns):
                        matched_param = canon_name
                        break
                if matched_param:
                    if not any(it.parameter_name == matched_param and it.is_qualitative_only for it in items):
                        items.append(EvidenceItem(
                            item_id=f"ev_{item_counter}",
                            source_document_id=doc_id,
                            document_name=doc_name,
                            document_version=doc_version,
                            page_number=page_num,
                            section=section,
                            content_snippet=f"{m.group(1).strip()}: UNAVAILABLE (Measurement not recorded in source document)",
                            extraction_method=ext_method,
                            parameter_name=matched_param,
                            is_qualitative_only=True,
                            qualitative_text=f"{m.group(1).strip()} measurement is unavailable / not measured in source log",
                            confidence=1.0,
                            validation_state="VALID"
                        ))
                        item_counter += 1

            # 4. Standard numeric measurements and limits with units
            numeric_patterns = [
                # Name with separator and optional limit descriptors: "Basin TDS: Maximum allowable concentration 1500 ppm" or "Vibration: 7.2 mm/s"
                r"(?i)\b([a-zA-Z\s]{3,35}?)\s*(?:=|:|\sis\s|\sof\s)\s*(?:(?:maximum|minimum|max|min|allowable|nameplate|rated|design|baseline|full\s*load(?:\s*current)?|concentration|threshold|limit|capacity)\s+)*([<>]?=?\s*\d+(?:\.\d+)?)\s*([°%µa-zA-Z/]+(?:\s*(?:rms|pk|peak|p-p|deg|c|f|k|a|v|hz|db|mm|cm|m|in|mil|panels|sec|min|hr|h|m3/h|l/s|l/min|gpm|lpm|ppm|bar|psi|kpa|mpa))?)\b",
                # Limit without separator: "max temperature limit 110 °C", "vibration limit 7.0 mm/s"
                r"(?i)\b([a-zA-Z\s]{0,25}?(?:limit|max|maximum|min|minimum|threshold|baseline))\s+([<>]?=?\s*\d+(?:\.\d+)?)\s*([°%µa-zA-Z/]+(?:\s*(?:rms|pk|peak|p-p|deg|c|f|k|a|v|hz|db|mm|cm|m|in|mil|panels|sec|min|hr|h|m3/h|l/s|l/min|gpm|lpm|ppm|bar|psi|kpa|mpa))?)\b"
            ]

            for pat in numeric_patterns:
                for m in re.finditer(pat, clean_text):
                    param_raw = m.group(1).strip().lower()
                    val_raw = m.group(2).strip()
                    unit_raw = m.group(3).strip()

                    match_lower = m.group(0).lower()
                    prefix_context = clean_text[max(0, m.start() - 40):m.start()].lower()
                    suffix_context = clean_text[m.end():min(len(clean_text), m.end() + 30)].lower()

                    if "panels" in unit_raw.lower():
                        unit_raw = "panels"
                    else:
                        unit_raw = re.sub(r"(?i)\s*(?:measured|recorded|observed|at|in|on|peak|sump|from|allowed|required).*$", "", unit_raw).strip()

                    has_limit_word = any(w in match_lower for w in ["limit", "max", "maximum", "min", "minimum", "threshold", "baseline", "standard", "allowable", "nameplate", "rated", "design"]) or bool(re.search(r"^\s*(?:allowed|max\s*limit|maximum\s*allowed)\b", suffix_context)) or any(w in param_raw for w in ["limit", "max", "maximum", "min", "minimum", "threshold", "baseline", "standard", "allowable"])
                    has_measured_word = bool(re.search(r"\b(?:measured|recorded|observed|actual)\b", match_lower)) or bool(re.search(r"^\s*(?:measured|recorded|observed)\b", suffix_context))

                    is_limit_indicator = has_limit_word and not has_measured_word

                    is_inequality = any(op in val_raw for op in ["<", ">", "<=", ">="])
                    val_clean_str = re.sub(r"[^\d.]", "", val_raw)

                    if not val_clean_str:
                        continue

                    try:
                        num_val = float(val_clean_str)
                    except ValueError:
                        continue

                    matched_param = None
                    for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
                        if any(re.search(sp, param_raw) for sp in syn_patterns):
                            matched_param = canon_name
                            break

                    # Fallback context inference if param_raw is just "limit" or "max"
                    if not matched_param and is_limit_indicator:
                        start_pos = max(0, m.start() - 40)
                        prev_context = clean_text[start_pos:m.start()].lower()
                        for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
                            if any(re.search(sp, prev_context) for sp in syn_patterns):
                                matched_param = canon_name
                                break

                    if matched_param:
                        snippet = f"{m.group(1).strip()}: {val_raw} {unit_raw}"
                        already_added = any(
                            it.parameter_name == matched_param and it.extracted_value == num_val and it.is_limit == (is_limit_indicator or is_inequality)
                            for it in items
                        )
                        if not already_added:
                            items.append(EvidenceItem(
                                item_id=f"ev_{item_counter}",
                                source_document_id=doc_id,
                                document_name=doc_name,
                                document_version=doc_version,
                                page_number=page_num,
                                section=section,
                                content_snippet=snippet,
                                extraction_method=ext_method,
                                parameter_name=matched_param,
                                extracted_value=num_val,
                                extracted_unit=unit_raw,
                                is_limit=(is_limit_indicator or is_inequality),
                                is_qualitative_only=False,
                                confidence=1.0,
                                validation_state="VALID"
                            ))
                            item_counter += 1

        return items

    @classmethod
    def evaluate_parameters(
        cls,
        evidence_items: List[EvidenceItem],
        query: str,
        full_text: Optional[str] = None
    ) -> Tuple[Dict[str, ParameterEvaluation], List[str], List[str]]:
        """
        Evaluates parameter states, detecting measurements, limits, missing gaps, and conflicts.
        """
        evaluations: Dict[str, ParameterEvaluation] = {}
        missing_evidence: List[str] = []
        conflicts: List[str] = []

        q_lower = query.lower()
        relevant_params = set()
        for canon_name, syn_patterns in cls.KNOWN_PARAMETER_PATTERNS.items():
            if any(re.search(sp, q_lower) for sp in syn_patterns):
                relevant_params.add(canon_name)

        # Include all parameters present in evidence items
        for item in evidence_items:
            if item.parameter_name:
                relevant_params.add(item.parameter_name)

        # Default standard set if nothing specific matched
        if not relevant_params:
            relevant_params.update(["vibration", "bearing_temperature", "motor_current", "basin_tds", "drift_eliminator", "pump_flow"])

        param_items: Dict[str, List[EvidenceItem]] = {p: [] for p in relevant_params}
        for item in evidence_items:
            if item.parameter_name in param_items:
                param_items[item.parameter_name].append(item)

        # Parameter unification / inheritance between specific and general parameters (e.g. bearing_temperature and temperature)
        if "bearing_temperature" in param_items or "temperature" in param_items:
            b_items = param_items.get("bearing_temperature", [])
            t_items = param_items.get("temperature", [])
            if b_items and not t_items and "temperature" in param_items:
                param_items["temperature"] = list(b_items)
            elif t_items and not b_items and "bearing_temperature" in param_items:
                param_items["bearing_temperature"] = list(t_items)
            elif b_items and t_items:
                b_meas = [it for it in b_items if not it.is_limit]
                b_lim = [it for it in b_items if it.is_limit]
                t_meas = [it for it in t_items if not it.is_limit]
                t_lim = [it for it in t_items if it.is_limit]
                if b_meas and not b_lim and t_lim:
                    param_items["bearing_temperature"].extend(t_lim)
                if t_meas and not t_lim and b_lim:
                    param_items["temperature"].extend(b_lim)
                if not t_meas and b_meas:
                    param_items["temperature"].extend(b_meas)
                if not b_meas and t_meas:
                    param_items["bearing_temperature"].extend(t_meas)

        exceeded_params: List[str] = []

        for param in relevant_params:
            items = param_items[param]
            measurements = [it for it in items if not it.is_limit and not it.is_qualitative_only and it.extracted_value is not None]
            limits = [it for it in items if it.is_limit and it.extracted_value is not None]
            qualitatives = [it for it in items if it.is_qualitative_only and it.qualitative_text]

            # Detect conflicts (multiple distinct values for the same parameter in same document)
            if len(measurements) > 1:
                vals = set(m.extracted_value for m in measurements)
                if len(vals) > 1:
                    meas_strs = [f"{m.extracted_value} {m.extracted_unit or ''} (Page {m.page_number})".strip() for m in measurements]
                    conflicts.append(
                        f"Conflicting measurements for {param}: {', '.join(meas_strs)}"
                    )

            if measurements and limits:
                m = measurements[0]
                l = limits[0]
                is_exceeded = m.extracted_value > l.extracted_value
                if is_exceeded:
                    exceeded_params.append(f"{param}: measured {m.extracted_value} {m.extracted_unit or ''} > limit {l.extracted_value} {l.extracted_unit or ''}")
                evaluations[param] = ParameterEvaluation(
                    parameter_name=param,
                    status=ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND,
                    measured_value=m.extracted_value,
                    measured_unit=m.extracted_unit,
                    measurement_citation=f"[Source: {m.document_name} | Page {m.page_number}]",
                    limit_value=l.extracted_value,
                    limit_unit=l.extracted_unit,
                    limit_citation=f"[Source: {l.document_name} | Page {l.page_number}]",
                    is_calculable=True,
                    deviation_status="CALCULABLE",
                    notes=f"Both measured value ({m.extracted_value} {m.extracted_unit or ''}) and limit ({l.extracted_value} {l.extracted_unit or ''}) available in evidence."
                )
            elif measurements and not limits:
                m = measurements[0]
                evaluations[param] = ParameterEvaluation(
                    parameter_name=param,
                    status=ParameterStatus.MEASUREMENT_FOUND_LIMIT_UNAVAILABLE,
                    measured_value=m.extracted_value,
                    measured_unit=m.extracted_unit,
                    measurement_citation=f"[Source: {m.document_name} | Page {m.page_number}]",
                    limit_value=None,
                    is_calculable=False,
                    deviation_status="NOT CALCULABLE",
                    notes="Measured value exists, but documented limit is absent. Compliance cannot be established."
                )
                missing_evidence.append(f"Documented limit for {param} is absent from authorized source.")
            elif limits and not measurements:
                l = limits[0]
                evaluations[param] = ParameterEvaluation(
                    parameter_name=param,
                    status=ParameterStatus.LIMIT_FOUND_MEASUREMENT_UNAVAILABLE,
                    measured_value=None,
                    limit_value=l.extracted_value,
                    limit_unit=l.extracted_unit,
                    limit_citation=f"[Source: {l.document_name} | Page {l.page_number}]",
                    is_calculable=False,
                    deviation_status="NOT CALCULABLE",
                    notes="Limit is documented, but current operating measurement is absent. Deviation is NOT CALCULABLE (Missing measurement != 0% deviation)."
                )
                missing_evidence.append(f"Current measurement for {param} is absent from authorized source.")
            elif qualitatives:
                q = qualitatives[0]
                evaluations[param] = ParameterEvaluation(
                    parameter_name=param,
                    status=ParameterStatus.QUALITATIVE_OBSERVATION_ONLY,
                    measured_value=None,
                    limit_value=None,
                    qualitative_statement=q.qualitative_text,
                    is_calculable=False,
                    deviation_status="NOT CALCULABLE",
                    notes=f"Qualitative observation only: '{q.qualitative_text}'. Numerical limit is NOT QUANTIFIED in authorized evidence."
                )
                if "unavailable" in q.qualitative_text.lower() or "not measured" in q.qualitative_text.lower():
                    missing_evidence.append(f"Current measurement for {param} is unavailable in authorized source.")
            else:
                evaluations[param] = ParameterEvaluation(
                    parameter_name=param,
                    status=ParameterStatus.BOTH_UNAVAILABLE,
                    measured_value=None,
                    limit_value=None,
                    is_calculable=False,
                    deviation_status="NOT CALCULABLE",
                    notes=f"No evidence for {param} found in authorized source."
                )
                missing_evidence.append(f"No evidence found for {param}.")

        # Narrative vs. Numerical Conflict Detection:
        # Check if text contains narrative claims like "within normal range", "within normal operating envelopes", "satisfactory", "normal operation"
        # while measured values actually exceed limits.
        combined_text = (full_text or "") + " " + query
        has_normal_narrative_claim = bool(re.search(
            r"(?i)\b(?:(?:well\s+)?within\s+normal\s+(?:range|operating\s+envelopes?|limits?)|all\s+(?:monitored\s+)?(?:equipment\s+)?(?:parameters|conditions|metrics|values)\s+(?:remain\s+|are\s+)?(?:well\s+)?(?:normal|within\s+range|within\s+normal|satisfactory|compliant|acceptable)|normal\s+operation|operating\s+satisfactorily|no\s+anomalies\s+found|acceptable\s+limits)\b",
            combined_text
        ))
        if has_normal_narrative_claim and exceeded_params:
            conflicts.append(
                f"Narrative claim ('within normal range' / 'satisfactory') conflicts with measured values exceeding documented limits: {'; '.join(exceeded_params)}"
            )

        return evaluations, missing_evidence, conflicts

    @classmethod
    def validate_chunks_for_query(
        cls,
        chunks: List[Dict[str, Any]],
        query: str,
        target_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None
    ) -> EvidenceValidationReport:
        """
        Validates retrieved chunks for a user query before any answer synthesis or report drafting.
        """
        if not chunks:
            return EvidenceValidationReport(
                state=EvidenceState.EVIDENCE_UNAVAILABLE,
                summary="Zero evidence chunks retrieved from authorized knowledge repository.",
                is_sufficient=False,
                items=[],
                parameters={},
                missing_evidence=["No document chunks retrieved matching the query."],
                truthful_message="I could not find sufficient evidence in the indexed organizational documents to answer this question."
            )

        full_raw_text = "\n".join(c.get("text", "") for c in chunks if isinstance(c, dict))
        items = cls.extract_evidence_items(chunks, target_doc_info=target_doc_info)
        params, missing_evidence, conflicts = cls.evaluate_parameters(items, query, full_text=full_raw_text)

        sanitized_citations = []
        seen_cites = set()
        for it in items:
            ckey = (it.source_document_id, it.document_version, it.page_number)
            if ckey not in seen_cites:
                seen_cites.add(ckey)
                sanitized_citations.append(it.to_citation_dict())

        if conflicts:
            state = EvidenceState.EVIDENCE_CONFLICTING
            is_sufficient = False
            summary = f"Evidence contains conflicting statements: {'; '.join(conflicts)}"
            truthful_msg = f"Conflicting evidence detected in authorized document: {'; '.join(conflicts)}. Manual review required."
        elif not items and missing_evidence:
            state = EvidenceState.EVIDENCE_UNAVAILABLE
            is_sufficient = False
            summary = "Required evidence parameters are completely absent from retrieved chunks."
            truthful_msg = "I could not find sufficient evidence in the indexed organizational documents to answer this question."
        elif missing_evidence and any(p.status == ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND for p in params.values()):
            state = EvidenceState.EVIDENCE_PARTIAL
            is_sufficient = True
            summary = f"Partial evidence extracted. Gaps: {'; '.join(missing_evidence)}"
            truthful_msg = f"Partial evidence available. Note: {'; '.join(missing_evidence)}"
        elif missing_evidence and not any(p.status == ParameterStatus.MEASUREMENT_AND_LIMIT_FOUND for p in params.values()):
            state = EvidenceState.EVIDENCE_UNAVAILABLE
            is_sufficient = False
            summary = f"Required measurements or limits are unavailable. Gaps: {'; '.join(missing_evidence)}"
            truthful_msg = f"Required technical evidence was not found in the authorized document ({'; '.join(missing_evidence)}). Compliance and deviations cannot be established."
        else:
            state = EvidenceState.EVIDENCE_SUFFICIENT
            is_sufficient = True
            summary = "All required evidence parameters successfully grounded in authorized source."
            truthful_msg = "Sufficient verified evidence found in authorized document."

        return EvidenceValidationReport(
            state=state,
            summary=summary,
            is_sufficient=is_sufficient,
            items=items,
            parameters=params,
            missing_evidence=missing_evidence,
            conflicts=conflicts,
            truthful_message=truthful_msg,
            sanitized_citations=sanitized_citations
        )

    @classmethod
    def verify_citation_grounding(
        cls,
        claim_text: str,
        cited_document_id: str,
        cited_version: int,
        cited_page: int,
        chunks: List[Dict[str, Any]]
    ) -> bool:
        """
        Verifies that a claimed statement is actually supported by the specific page and document version cited.
        Rejects citation mismatch or wrong-page claims.
        """
        claim_clean = claim_text.strip().lower()
        if not claim_clean:
            return False

        for c in chunks:
            if not isinstance(c, dict):
                continue
            meta = c.get("metadata", {})
            c_doc_id = str(meta.get("document_id") or meta.get("id") or "")
            c_ver = int(meta.get("version") or 1)
            c_page = int(meta.get("page_number") or 1)

            if c_doc_id == str(cited_document_id) and c_ver == cited_version and c_page == cited_page:
                chunk_text = (c.get("text") or "").lower()
                keywords = [w for w in re.findall(r"\b\w{4,}\b", claim_clean) if w not in ("source", "page", "document", "this", "that", "with", "from")]
                if not keywords:
                    return True
                matched_kw = sum(1 for kw in keywords if kw in chunk_text)
                if matched_kw / len(keywords) >= 0.4:
                    return True

        return False


class AdaptiveRecoveryManager:
    """
    Sovereign Adaptive Extraction Recovery Engine for AEGIS.
    Executes bounded, strategy-aware re-extraction when initial evidence is missing or uncertain.
    """

    MAX_RECOVERY_ATTEMPTS = 2

    @classmethod
    def select_recovery_strategy(
        cls,
        attempt: int,
        report: EvidenceValidationReport,
        target_doc_info: Optional[Dict[str, Any]],
        query: str,
        previous_strategies: Optional[List[ExtractionStrategy]] = None
    ) -> Optional[ExtractionStrategy]:
        """
        Chooses the optimal recovery strategy based on the specific evidence failure reason.
        Does NOT blindly repeat the same operation.
        """
        prev = previous_strategies or []
        if attempt > cls.MAX_RECOVERY_ATTEMPTS:
            return None

        doc_cat = ((target_doc_info.get("category") or "") if target_doc_info else "").lower()
        doc_mime = ((target_doc_info.get("mime_type") or "") if target_doc_info else "").lower()
        doc_ext = os.path.splitext(str((target_doc_info.get("filename") or "") if target_doc_info else ""))[1].lower()
        is_visual = doc_cat == "image" or doc_mime.startswith("image/") or doc_ext in [".png", ".jpg", ".jpeg", ".webp", ".bmp"]

        # Failure 1: Zero text extracted from document (Scanned document or OCR failure)
        if not report.items and (doc_ext == ".pdf" or is_visual):
            if ExtractionStrategy.PAGE_LEVEL_OCR not in prev:
                return ExtractionStrategy.PAGE_LEVEL_OCR
            if ExtractionStrategy.MULTIMODAL_VISION not in prev:
                return ExtractionStrategy.MULTIMODAL_VISION

        # Failure 2: Qualitative observation only (Need visual or layout-aware extraction to find numeric table)
        if any(p.status == ParameterStatus.QUALITATIVE_OBSERVATION_ONLY for p in report.parameters.values()):
            if ExtractionStrategy.LAYOUT_AWARE_TABLE not in prev and doc_ext in [".pdf", ".docx", ".xlsx", ".csv"]:
                return ExtractionStrategy.LAYOUT_AWARE_TABLE
            if is_visual or doc_ext == ".pdf":
                if ExtractionStrategy.MULTIMODAL_VISION not in prev:
                    return ExtractionStrategy.MULTIMODAL_VISION

        # Failure 3: Missing measurement or missing limit (Partial evidence due to chunk fragmentation)
        if report.missing_evidence:
            if ExtractionStrategy.TARGETED_PAGE_RECOVERY not in prev:
                return ExtractionStrategy.TARGETED_PAGE_RECOVERY
            if ExtractionStrategy.LAYOUT_AWARE_TABLE not in prev and doc_ext in [".pdf", ".docx", ".xlsx", ".csv"]:
                return ExtractionStrategy.LAYOUT_AWARE_TABLE
            if ExtractionStrategy.PAGE_LEVEL_OCR not in prev and (doc_ext == ".pdf" or is_visual):
                return ExtractionStrategy.PAGE_LEVEL_OCR

        return None

    @classmethod
    def execute_recovery(
        cls,
        strategy: ExtractionStrategy,
        target_doc_info: Optional[Dict[str, Any]],
        candidate_pages: List[int],
        query: str,
        ocr_service: Optional[Any] = None
    ) -> List[Dict[str, Any]]:
        """
        Executes a targeted extraction strategy on the source document without re-processing everything.
        """
        if not target_doc_info:
            return []

        source_path = target_doc_info.get("source_path")
        if not source_path or not os.path.exists(source_path):
            return []

        doc_id = str(target_doc_info.get("id") or target_doc_info.get("document_id") or "doc_recovered")
        filename = str(target_doc_info.get("filename") or "document")
        version = int(target_doc_info.get("version") or 1)
        ext = os.path.splitext(source_path)[1].lower()

        recovered_chunks: List[Dict[str, Any]] = []
        target_pages = candidate_pages if candidate_pages else [1]

        try:
            if strategy == ExtractionStrategy.PAGE_LEVEL_OCR:
                from backend.multimodal.ocr import LocalPytesseractOCR
                ocr = ocr_service or LocalPytesseractOCR()
                if ext == ".pdf":
                    try:
                        import fitz
                        doc = fitz.open(source_path)
                        for p_num in target_pages:
                            p_idx = max(0, min(p_num - 1, len(doc) - 1))
                            pix = doc[p_idx].get_pixmap(dpi=200)
                            img_bytes = pix.tobytes("png")
                            ocr_text = ocr.ocr_image_bytes(img_bytes) if hasattr(ocr, "ocr_image_bytes") else ocr.ocr_image(source_path)
                            if ocr_text and ocr_text.strip():
                                recovered_chunks.append({
                                    "text": ocr_text.strip(),
                                    "metadata": {
                                        "document_id": doc_id,
                                        "filename": filename,
                                        "version": version,
                                        "page_number": p_idx + 1,
                                        "section": f"Page {p_idx + 1} (OCR Recovered)",
                                        "extraction_method": "page_level_ocr"
                                    }
                                })
                        doc.close()
                    except Exception as e:
                        logger.warning(f"PAGE_LEVEL_OCR recovery failed on {filename}: {e}")
                elif ext in [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff"]:
                    ocr_text = ocr.ocr_image(source_path)
                    if ocr_text and ocr_text.strip():
                        recovered_chunks.append({
                            "text": ocr_text.strip(),
                            "metadata": {
                                "document_id": doc_id,
                                "filename": filename,
                                "version": version,
                                "page_number": 1,
                                "section": "Image (OCR Recovered)",
                                "extraction_method": "page_level_ocr"
                            }
                        })

            elif strategy == ExtractionStrategy.TARGETED_PAGE_RECOVERY:
                if ext == ".pdf":
                    try:
                        import fitz
                        doc = fitz.open(source_path)
                        for p_num in target_pages:
                            p_idx = max(0, min(p_num - 1, len(doc) - 1))
                            full_page_text = doc[p_idx].get_text("text").strip()
                            if full_page_text:
                                recovered_chunks.append({
                                    "text": full_page_text,
                                    "metadata": {
                                        "document_id": doc_id,
                                        "filename": filename,
                                        "version": version,
                                        "page_number": p_idx + 1,
                                        "section": f"Page {p_idx + 1} (Targeted Raw Window)",
                                        "extraction_method": "targeted_page_recovery"
                                    }
                                })
                        doc.close()
                    except Exception as e:
                        logger.warning(f"TARGETED_PAGE_RECOVERY failed on {filename}: {e}")

            elif strategy == ExtractionStrategy.LAYOUT_AWARE_TABLE:
                if ext == ".pdf":
                    try:
                        import fitz
                        doc = fitz.open(source_path)
                        for p_num in target_pages:
                            p_idx = max(0, min(p_num - 1, len(doc) - 1))
                            page = doc[p_idx]
                            # Extract structured text blocks preserving vertical/horizontal alignment
                            blocks = page.get_text("blocks")
                            table_lines = []
                            for b in blocks:
                                b_text = b[4].strip()
                                if b_text:
                                    table_lines.append(b_text)
                            joined_blocks = "\n".join(table_lines)
                            if joined_blocks:
                                recovered_chunks.append({
                                    "text": joined_blocks,
                                    "metadata": {
                                        "document_id": doc_id,
                                        "filename": filename,
                                        "version": version,
                                        "page_number": p_idx + 1,
                                        "section": f"Page {p_idx + 1} (Layout-Aware Blocks)",
                                        "extraction_method": "layout_aware_table"
                                    }
                                })
                        doc.close()
                    except Exception as e:
                        logger.warning(f"LAYOUT_AWARE_TABLE failed on {filename}: {e}")
                elif ext == ".docx":
                    try:
                        import docx
                        doc = docx.Document(source_path)
                        table_data = []
                        for t in doc.tables:
                            for row in t.rows:
                                row_cells = [c.text.strip() for c in row.cells if c.text.strip()]
                                if row_cells:
                                    table_data.append(" | ".join(row_cells))
                        if table_data:
                            recovered_chunks.append({
                                "text": "\n".join(table_data),
                                "metadata": {
                                    "document_id": doc_id,
                                    "filename": filename,
                                    "version": version,
                                    "page_number": 1,
                                    "section": "Tables (Layout-Aware)",
                                    "extraction_method": "layout_aware_table"
                                }
                            })
                    except Exception as e:
                        logger.warning(f"DOCX table extraction failed on {filename}: {e}")

            elif strategy == ExtractionStrategy.MULTIMODAL_VISION:
                # No vision extractor is implemented here. A success-shaped marker
                # is not extracted evidence and must not enter answer context.
                return []

        except Exception as e:
            logger.warning(f"Recovery execution error for strategy {strategy.value}: {e}")

        return recovered_chunks

    @classmethod
    def run_bounded_recovery_loop(
        cls,
        initial_chunks: List[Dict[str, Any]],
        query: str,
        target_doc_info: Optional[Dict[str, Any]] = None,
        max_attempts: int = 2,
        ocr_service: Optional[Any] = None,
        current_user: Optional[Any] = None
    ) -> Tuple[EvidenceValidationReport, List[Dict[str, Any]]]:
        """
        Executes the bounded adaptive recovery loop:
        EXTRACT -> VALIDATE -> (if insufficient) ADAPT -> RE-EXTRACT -> VALIDATE AGAIN
        """
        from backend.security.audit import AuditLogger

        user_id = getattr(current_user, "id", None) if not isinstance(current_user, dict) else current_user.get("id")
        username = getattr(current_user, "username", None) if not isinstance(current_user, dict) else current_user.get("username")
        role = getattr(current_user, "role", "user") if not isinstance(current_user, dict) else current_user.get("role", "user")
        doc_name = (target_doc_info.get("filename") if target_doc_info else "document") or "document"

        current_chunks = list(initial_chunks)
        report = EvidenceValidator.validate_chunks_for_query(
            chunks=current_chunks,
            query=query,
            target_doc_info=target_doc_info,
            current_user=current_user
        )

        AuditLogger.log_event(
            action="EVIDENCE_VALIDATION",
            component="rag.adaptive_recovery",
            status="success" if report.is_sufficient else "failure",
            user_id=user_id,
            username=username,
            role=role,
            resource=doc_name,
            metadata={
                "evidence_state": report.state.value,
                "evidence_count": len(report.items),
                "is_sufficient": report.is_sufficient
            }
        )

        # If already sufficient with no missing evidence gaps, return immediately
        if report.state == EvidenceState.EVIDENCE_SUFFICIENT:
            return report, current_chunks

        # Identify candidate pages for targeted recovery
        candidate_pages = set()
        for c in current_chunks:
            p_num = c.get("page_number")
            if p_num is None and isinstance(c.get("metadata"), dict):
                p_num = c["metadata"].get("page_number")
            if p_num is not None:
                try:
                    candidate_pages.add(int(p_num))
                except (ValueError, TypeError):
                    pass
            txt = c.get("text", "")
            for p_match in re.findall(r"\bpage\s+(\d+)\b", str(txt), re.IGNORECASE):
                try:
                    candidate_pages.add(int(p_match))
                except (ValueError, TypeError):
                    pass
        if not candidate_pages:
            candidate_pages = {1}
        target_pages_list = sorted(list(candidate_pages))

        previous_strategies: List[ExtractionStrategy] = []
        attempt = 1

        while attempt <= min(max_attempts, cls.MAX_RECOVERY_ATTEMPTS):
            strategy = cls.select_recovery_strategy(
                attempt=attempt,
                report=report,
                target_doc_info=target_doc_info,
                query=query,
                previous_strategies=previous_strategies
            )

            if not strategy:
                break

            previous_strategies.append(strategy)

            # Audit extraction attempt
            AuditLogger.log_event(
                action="EXTRACTION_ATTEMPT",
                component="rag.adaptive_recovery",
                status="success",
                user_id=user_id,
                username=username,
                role=role,
                resource=doc_name,
                metadata={
                    "strategy": strategy.value,
                    "attempt": attempt,
                    "filename": doc_name
                }
            )

            # Execute targeted recovery
            new_chunks = cls.execute_recovery(
                strategy=strategy,
                target_doc_info=target_doc_info,
                candidate_pages=target_pages_list,
                query=query,
                ocr_service=ocr_service
            )

            if new_chunks:
                current_chunks.extend(new_chunks)
                # Re-validate with new evidence
                new_report = EvidenceValidator.validate_chunks_for_query(
                    chunks=current_chunks,
                    query=query,
                    target_doc_info=target_doc_info,
                    current_user=current_user
                )

                # Audit recovery outcome
                AuditLogger.log_event(
                    action="EXTRACTION_RECOVERY",
                    component="rag.adaptive_recovery",
                    status="success" if new_report.is_sufficient else "failure",
                    user_id=user_id,
                    username=username,
                    role=role,
                    resource=doc_name,
                    metadata={
                        "strategy": strategy.value,
                        "attempt": attempt,
                        "evidence_state": new_report.state.value,
                        "is_sufficient": new_report.is_sufficient
                    }
                )

                report = new_report
                if report.state == EvidenceState.EVIDENCE_SUFFICIENT:
                    return report, current_chunks

            attempt += 1

        # Max safe attempts reached without full evidence
        if report.state != EvidenceState.EVIDENCE_SUFFICIENT:
            AuditLogger.log_event(
                action="EXTRACTION_FAILURE",
                component="rag.adaptive_recovery",
                status="failure",
                user_id=user_id,
                username=username,
                role=role,
                resource=doc_name,
                metadata={
                    "attempt": min(attempt, cls.MAX_RECOVERY_ATTEMPTS),
                    "evidence_state": report.state.value,
                    "filename": doc_name
                }
            )

        return report, current_chunks
