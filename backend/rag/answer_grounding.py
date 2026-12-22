"""Conservative answer-boundary checks, not a semantic truth verifier.

Vector proximity and citation presence alone do not establish claim support.
These pure checks deliberately prefer abstention when support cannot be shown.
"""
import re

INSUFFICIENT_EVIDENCE = "I could not find sufficient evidence in the indexed organizational documents to answer this question."
ASSET_PATTERN = r"\b[a-z]{1,8}[-_]\d+[a-z]?\b"
STOP_WORDS = set("a an the is are was were be been being what how why when where which who of for to in on at by from with and or as it this that these those our your their its does do did explain describe tell me about according document documents uploaded report manual image evidence source page please show says states has have had measured measurement value recorded indicates observed".split())
CITATION = re.compile(r"\[Source:\s*([^\]|,]+?)\s*(?:\||,)\s*Page\s*:?\s*(\d+)(?:\s*(?:\||,)\s*Chunk\s*:?\s*([^\]]+))?\s*\]", re.I)
ABSTENTIONS = frozenset((INSUFFICIENT_EVIDENCE.lower(),
    "the indexed organizational documents do not contain information to answer this question.",
    "i could not find the target document in the knowledge base to summarize."))


def is_abstention(answer):
    # Exact complete messages only: a refusal preamble cannot whitewash added claims.
    return answer.strip().lower() in ABSTENTIONS


def content_words(text):
    return set(re.findall(r"[a-z][a-z0-9_-]*", text.lower())) - STOP_WORDS


def is_general_question(query):
    """Recognize independent concept questions, never explicit evidence/asset requests."""
    q = query.strip().lower()
    if re.search(ASSET_PATTERN, q) or re.search(r"\b(this|that|these|those|its|their|previous|our|my|current|measured|internal|uploaded|document|manual|report|image|inspection|according|fault|asset|equipment)\b|\.(pdf|docx|xlsx)\b", q):
        return False
    if re.search(r"\b(code|python|script|program|sandbox|calculate|compute)\b", q):
        return False
    return bool(re.match(r"(?:what (?:is|are)\b|explain (?:what|how)\b|how (?:does|do)\b|define\b)", q))


def general_answer_has_unsupported_evidence_claim(answer):
    """An independent concept answer has no basis for identifying a local asset/image."""
    return bool(re.search(ASSET_PATTERN, answer.lower()) or CITATION.search(answer)
                or re.search(r"\b(?:in|from|shows?|depicts?|identified in) (?:this|the|your|an?) (?:image|photo|uploaded document)\b", answer.lower()))


def filter_relevant_chunks(query, chunks):
    """Require query anchors and reject known poor vector matches before synthesis.

This is an intentionally conservative lexical guard alongside semantic retrieval;
synonym-only matches can abstain. Asset identifiers must match exactly.
"""
    assets = set(re.findall(ASSET_PATTERN, query.lower()))
    anchors = content_words(query) - assets - {"inspect", "check", "assess", "analyze", "summarize", "identify", "status"}
    selected = []
    for chunk in chunks:
        text = chunk.get("text", "")
        if not text.strip():
            continue
        similarity = chunk.get("similarity")
        if (similarity is not None and float(similarity) < 0.35) or chunk.get("relevance") == "Low":
            continue
        if not assets.issubset(set(re.findall(ASSET_PATTERN, text.lower()))):
            continue
        if anchors and not anchors.intersection(content_words(text)):
            continue
        selected.append(chunk)
    return selected


def check_answer_support(answer, chunks, checked_calculations=None):
    """Require exact citations and local lexical/numeric/asset support per claim block.

Passing means structural support checks passed; it does not prove entailment.
Unlabelled inference and uncited domain claims are conservatively rejected.
"""
    if is_abstention(answer):
        return []
    issues = []
    if not chunks:
        return ["No retrieved evidence supports the answer."]
    # Each sentence/paragraph/list item needs its own adjacent attribution.
    for block in re.split(r"\n\s*\n|\n(?=\s*[-*]\s)|(?<=[.!?])\s+(?!\[Source:)|(?<=\])\s+(?=[A-Z])", answer.strip(), flags=re.I):
        if not block.strip() or block.strip().startswith("#") and "\n" not in block.strip():
            continue
        citations = list(CITATION.finditer(block))
        claim = CITATION.sub("", block).strip(" \n-*#")
        if not claim or claim.lower().rstrip(":") in ("sources", "retrieved evidence"):
            continue
        if not citations:
            issues.append("A claim has no local source citation.")
            continue
        evidence = []
        for citation in citations:
            filename, page, chunk_id = citation.groups()
            matches = [c for c in chunks if
                       filename.strip() in (c.get("metadata", {}).get("filename"), c.get("metadata", {}).get("document_name"))
                       and str(c.get("metadata", {}).get("page_number")) == page
                       and (not chunk_id or chunk_id.strip() == str(c.get("chunk_id") or c.get("metadata", {}).get("chunk_id")))]
            if not matches:
                issues.append("A citation does not match the retrieved source and page.")
            evidence.extend(c.get("text", "") for c in matches)
        source_text = " ".join(evidence).lower()
        words = content_words(claim)
        comparison_words = set()
        for parameter, calculation in (checked_calculations or {}).items():
            if parameter in claim.lower() and parameter in source_text:
                if calculation.get("classification") == "WITHIN_LIMIT":
                    comparison_words.update(("within", "below", "limits"))
                elif calculation.get("classification") == "EXCEEDS_LIMIT":
                    comparison_words.update(("exceeds", "exceeded", "above", "limits"))
        if words - content_words(source_text) - comparison_words:
            issues.append("A claim has insufficient support in its cited evidence.")
        for pattern in (ASSET_PATTERN, r"(?<![\w])\d+(?:\.\d+)?"):
            if not set(re.findall(pattern, claim.lower())).issubset(set(re.findall(pattern, source_text))):
                issues.append("A claim introduces an unsupported asset or numeric value.")
    if not CITATION.search(answer):
        issues.append("The answer has no exact source citations.")
    return issues
