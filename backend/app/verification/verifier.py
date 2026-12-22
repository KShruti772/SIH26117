import os
import re
import logging
import time
from typing import List, Dict, Any, Optional, Callable
from backend.rag.answer_grounding import is_abstention, check_answer_support

logger = logging.getLogger("aegis.verifier")
logger.setLevel(logging.INFO)

class VerificationError(Exception):
    """Base exception for verifier operations."""
    pass

class VerificationEvidence:
    """Represents a grounded evidence segment extracted from RAG retrieval metadata."""
    
    def __init__(self, source: str, page_number: int, chunk_id: str, text: str):
        self.source = source
        self.page_number = page_number
        self.chunk_id = chunk_id
        self.text = text

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source": self.source,
            "page_number": self.page_number,
            "chunk_id": self.chunk_id,
            "text": self.text
        }

class VerificationResult:
    """Represents the outcome of a grounding check run."""
    
    def __init__(
        self,
        passed: bool,
        score: float,
        reasons: List[str],
        evidence: List[VerificationEvidence],
        missing_evidence: List[str],
        citation_count: int
    ):
        self.passed = passed
        self.score = score
        self.reasons = reasons
        self.evidence = evidence
        self.missing_evidence = missing_evidence
        self.citation_count = citation_count

    def to_dict(self) -> Dict[str, Any]:
        return {
            "passed": self.passed,
            "score": self.score,
            "reasons": self.reasons,
            "evidence": [e.to_dict() for e in self.evidence],
            "missing_evidence": self.missing_evidence,
            "citation_count": self.citation_count
        }

class GroundingVerifier:
    """
    Evaluates whether generated agent output is deterministically supported by retrieved RAG evidence.
    """
    
    def __init__(self, safe_directories: Optional[List[str]] = None, min_pass_score: float = 0.6):
        self.safe_directories = [os.path.abspath(d) for d in (safe_directories or [os.getcwd()])]
        self.min_pass_score = min_pass_score

    def _validate_safe_path(self, path: str) -> bool:
        """Enforces that evidence source files live strictly inside safe workspace folders."""
        abs_path = os.path.abspath(path)
        return any(abs_path.startswith(d) for d in self.safe_directories)

    def parse_citations(self, text: str) -> List[Dict[str, Any]]:
        """
        Parses structured citations from the generated answer.
        Supports:
        - [Source: filename.pdf | Page 4]
        - [Source: filename.pdf | Page 4 | Chunk: chunk_id]
        - [source: filename.pdf, page: 4]
        - [Source: filename.pdf]
        - - filename.pdf — Page 4
        - Sources:\n- filename.pdf (Page 4)
        """
        citations = []
        
        # 1. Bracket format: [Source: file.pdf | Page 4] or [file.pdf | Page 4]
        pattern_bracket = r"\[(?:source|Source)?:\s*([^,\|\]]+?)(?:\s*(?:,\s*page:?|\s*\|\s*page:?|\s*page:?)\s*(\d+))?(?:\s*(?:,\s*chunk:?|\s*\|\s*chunk:?)\s*([^\]]+))?\]"
        matches = re.findall(pattern_bracket, text, re.IGNORECASE)
        for m in matches:
            src = m[0].strip()
            if src:
                citations.append({
                    "source": src,
                    "page": int(m[1]) if m[1] else 1,
                    "chunk_id": m[2].strip() if len(m) > 2 and m[2] else ""
                })

        # 2. Bullet format: - filename.pdf — Page 4 or * filename.png
        pattern_bullet = r"[-*]\s*([a-zA-Z0-9_\-\.]+\.(?:pdf|docx|xlsx|csv|pptx|png|jpg|jpeg|webp|bmp|tiff|gif|txt|md|py|sql))\s*(?:—|-|\||,)?\s*(?:Page|page|Slide|slide|Sheet|sheet)?\s*(\d+)?"
        bullet_matches = re.findall(pattern_bullet, text, re.IGNORECASE)
        for bm in bullet_matches:
            src = bm[0].strip()
            page = int(bm[1]) if bm[1] else 1
            if not any(c["source"] == src and c["page"] == page for c in citations):
                citations.append({
                    "source": src,
                    "page": page,
                    "chunk_id": ""
                })

        return citations

    def verify(self, output: str, rag_results: List[Dict[str, Any]]) -> VerificationResult:
        """Evaluates alignment between output text citations and RAG retrieved document chunks."""
        start_time = time.perf_counter()
        reasons = []
        evidence_list = []
        missing_evidence = []
        
        # 1. Parse citations from output
        citations = self.parse_citations(output)
        citation_count = len(citations)
        
        # 2. Extract and validate RAG grounding evidence metadata
        for chunk in rag_results:
            meta = chunk.get("metadata", {})
            source_path = meta.get("source_path")
            
            # Enforce path security
            if source_path and not self._validate_safe_path(source_path):
                reasons.append(f"Security violation: evidence path lies outside safe boundaries: '{source_path}'")
                logger.error("Verifier: Security violation. Path escape detected.")
                
                from backend.security.audit import AuditLogger
                AuditLogger.log_event(
                    action="VERIFICATION",
                    component="app.verification.verifier",
                    status="failure",
                    metadata={"error_category": "security_violation"}
                )
                
                return VerificationResult(
                    passed=False,
                    score=0.0,
                    reasons=reasons,
                    evidence=[],
                    missing_evidence=[],
                    citation_count=citation_count
                )
                
            evidence_list.append(VerificationEvidence(
                source=meta.get("filename", ""),
                page_number=meta.get("page_number", 0),
                chunk_id=meta.get("chunk_id", ""),
                text=chunk.get("text", "")
            ))
            
        # Scoring metrics
        avail_score = 0.0
        presence_score = 0.0
        valid_score = 0.0
        overlap_score = 0.0
        
        # Check A: Evidence exists (Max 0.2 points)
        if len(rag_results) > 0:
            avail_score = 0.2
        else:
            reasons.append("Grounding error: No grounding evidence chunks retrieved from vector store.")
            
        # Check B: Citation presence in text (Max 0.2 points)
        if citation_count > 0:
            presence_score = 0.2
        else:
            reasons.append("Grounding warning: Generated output does not contain any bracket source citations.")
            
        # Check C: Citation validity (Max 0.3 points)
        if citation_count > 0 and len(rag_results) > 0:
            invalid_citations = []
            for cit in citations:
                matched = False
                for chunk in rag_results:
                    meta = chunk.get("metadata", {})
                    # Direct check: verify citation coordinates map back to a RAG result
                    source_match = meta.get("filename") == cit["source"] or meta.get("document_name") == cit["source"] or cit["source"] in meta.get("filename", "")
                    page_match = meta.get("page_number") == cit["page"] or not cit["page"]
                    chunk_match = not cit["chunk_id"] or meta.get("chunk_id") == cit["chunk_id"] or chunk.get("chunk_id") == cit["chunk_id"]
                    if source_match and page_match and chunk_match:
                        matched = True
                        break
                if not matched:
                    if cit.get("chunk_id"):
                        invalid_citations.append(f"[{cit['source']}:{cit['page']}:{cit['chunk_id']}]")
                    else:
                        invalid_citations.append(f"[{cit['source']}:{cit['page']}]")
                    
            if invalid_citations:
                reasons.append(f"Grounding error: Citations reference ungrounded source coordinates: {', '.join(invalid_citations)}")
                missing_evidence.extend(invalid_citations)
                valid_score = 0.0
            else:
                valid_score = 0.3
        elif citation_count == 0 and len(rag_results) > 0:
            reasons.append("Grounding error: Vector evidence was retrieved but not cited in output.")
            
        # Check D: Textual overlap / grounding ratio (Max 0.3 points)
        if len(rag_results) > 0 and output.strip():
            out_words = set(re.findall(r"\w+", output.lower()))
            evidence_text = " ".join(chunk.get("text", "") for chunk in rag_results).lower()
            ev_words = set(re.findall(r"\w+", evidence_text))
            
            if out_words:
                overlap_ratio = len(out_words.intersection(ev_words)) / len(out_words)
                overlap_score = min(0.3, overlap_ratio * 0.4)
                
                if overlap_ratio < 0.15:
                    reasons.append(f"Grounding error: Output text has low word overlap with evidence ({overlap_ratio:.2f} ratio).")
            else:
                overlap_score = 0.0
                
        # Total composite score
        score = round(avail_score + presence_score + valid_score + overlap_score, 2)
        from backend.rag.evidence_validator import EvidenceValidator
        from backend.rag.analysis_verifier import AnalysisVerifier
        evidence_report = EvidenceValidator.validate_chunks_for_query(rag_results, output)
        analysis_check = AnalysisVerifier.verify_analysis(output, evidence_report, allow_auto_correction=False)
        support_issues = check_answer_support(output, rag_results, analysis_check.deterministic_calculations if analysis_check.is_valid else None)
        if not analysis_check.is_valid:
            support_issues.append(analysis_check.rejection_reason)
        reasons.extend(support_issues)
        passed = (score >= self.min_pass_score) and not support_issues and not missing_evidence and (not any("Security violation" in r for r in reasons))
        
        duration_ms = int((time.perf_counter() - start_time) * 1000)
        
        if passed:
            reasons.append(f"Source-support checks passed (Score: {score:.2f}); semantic correctness is not proven.")
        else:
            reasons.append(f"Verification notice: Grounding score (Score: {score:.2f}, Min: {self.min_pass_score:.2f}).")
            
        logger.info(
            f"Verifier Result: Passed={passed} "
            f"Score={score} "
            f"Citations={citation_count} "
            f"Duration={duration_ms}ms"
        )
        
        from backend.security.audit import AuditLogger
        AuditLogger.log_event(
            action="VERIFICATION",
            component="app.verification.verifier",
            status="success" if passed else "failure",
            duration_ms=duration_ms,
            metadata={
                "score": score,
                "citation_count": citation_count,
                "duration_ms": duration_ms,
                "reasons": "; ".join(reasons) if not passed else None
            }
        )
        
        return VerificationResult(
            passed=passed,
            score=score,
            reasons=reasons,
            evidence=evidence_list,
            missing_evidence=missing_evidence,
            citation_count=citation_count
        )

def make_grounding_verify_callback(verifier: GroundingVerifier) -> Callable[[Any, Any], bool]:
    """Factory creating an AgentController-compatible verify_callback hook."""
    
    def callback(plan: Any, step: Any) -> bool:
        # Grounding check applies to document answer synthesis actions
        action = step.input.get("action") if step.input else ""
        if step.capability == "text_generation" and action in ("generate_answer", "synthesize_document_summary"):
            rag_results = []
            if hasattr(plan, "steps") and hasattr(plan, "current_step_index"):
                for prev_step in reversed(plan.steps[:plan.current_step_index]):
                    if prev_step.input and prev_step.input.get("action") in ("rag_search", "document_wide_analysis") and isinstance(prev_step.output, list):
                        rag_results = prev_step.output
                        break
            elif hasattr(plan, "steps"):
                for prev_step in reversed(plan.steps):
                    if prev_step != step and prev_step.input and prev_step.input.get("action") in ("rag_search", "document_wide_analysis") and isinstance(prev_step.output, list):
                        rag_results = prev_step.output
                        break
            
            # These actions are evidence-specific, never general-knowledge synthesis.
            if not rag_results:
                abstained = is_abstention(str(step.output))
                step.verification_result = "PASS (Abstention; no factual conclusion)" if abstained else "FAIL (Missing evidence)"
                return abstained
                
            output_text = str(step.output)
            if is_abstention(output_text) or (
                getattr(step, "observation", None) or {}
            ).get("status") == "conflicting_evidence":
                step.verification_result = "PASS (Abstention; no factual conclusion)"
                return True

            res = verifier.verify(output_text, rag_results)
            step.verification_result = f"PASS (Score: {res.score})" if res.passed else f"FAIL (Score: {res.score})"
            return res.passed
        return True
        
    return callback
