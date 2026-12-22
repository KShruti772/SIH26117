import os
import re
import shutil
import uuid
import hashlib
import sqlite3
import logging
import json
import asyncio
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional

from backend.app.config.settings import settings
from backend.security.database import get_db_path
from backend.security.audit import AuditLogger
from backend.security.access_control import can_access_generated_document, _extract_user_attrs

logger = logging.getLogger("aegis.services.document_generator")

def compute_request_fingerprint(
    task_type: str,
    topic_or_instructions: str,
    format_type: str,
    source_doc_id: Optional[str] = None,
    source_content_hash: Optional[str] = None,
    config: Optional[Dict[str, Any]] = None
) -> str:
    """
    Computes a deterministic, non-leaking SHA-256 fingerprint representing analytical request identity.
    Normalizes whitespace, casing, and punctuation to match semantically equivalent user requests
    without fragile raw string comparisons, while distinguishing materially different tasks.
    """
    norm_task = (task_type or "DOCUMENT_ANALYSIS").strip().upper()
    norm_fmt = (format_type or "pdf").strip().lower()
    norm_src = (source_content_hash or source_doc_id or "").strip().lower()

    # Normalize analytical intent
    text = (topic_or_instructions or "").strip().lower()
    # Remove leading conversational phrasing
    text = re.sub(r'^(please\s+|can\s+you\s+|give\s+me\s+(the\s+|an\s+|a\s+)?|prepare\s+(an\s+|a\s+|the\s+)?|generate\s+(an\s+|a\s+|the\s+)?|create\s+(an\s+|a\s+|the\s+)?)', '', text)
    # Remove non-alphanumeric characters except spaces
    clean_words = re.findall(r'[a-z0-9]+', text)
    # Filter out common insignificant filler tokens
    filler_tokens = {"the", "a", "an", "for", "and", "of", "to", "in", "on", "at", "is", "this", "that", "it", "with", "from", "report", "document"}
    meaningful_words = [w for w in clean_words if w not in filler_tokens]
    canonical_intent = " ".join(meaningful_words) if meaningful_words else " ".join(clean_words)

    config_str = json.dumps(config or {}, sort_keys=True)
    fingerprint_raw = f"{norm_src}|{norm_task}|{canonical_intent}|{norm_fmt}|{config_str}"
    return hashlib.sha256(fingerprint_raw.encode("utf-8")).hexdigest()

class DocumentGeneratorService:
    """
    Sovereign on-premise document generation service.
    Produces physical PDF and DOCX reports from verified organizational document intelligence.
    """

    def __init__(self, output_dir: Optional[str] = None):
        self.output_dir = output_dir or os.path.abspath("data/generated")
        os.makedirs(self.output_dir, exist_ok=True)
        self._generation_locks: Dict[str, asyncio.Lock] = {}

    def get_generation_lock(self, fingerprint: str) -> asyncio.Lock:
        """Returns or initializes an asyncio.Lock for the specified request fingerprint."""
        if fingerprint not in self._generation_locks:
            self._generation_locks[fingerprint] = asyncio.Lock()
        return self._generation_locks[fingerprint]

    def find_reusable_artifact(
        self,
        request_fingerprint: str,
        format_type: str,
        source_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None,
        require_latest: bool = True,
        db: Optional[sqlite3.Connection] = None
    ) -> Optional[Dict[str, Any]]:
        """
        Locates an existing, valid, and authorized generated deliverable artifact matching request fingerprint.
        Enforces:
        1. Physical file existence and non-zero size on disk.
        2. Source document content hash and version matching (preventing stale artifact reuse).
        3. HITL approval validation (excluding rejected or expired approvals).
        4. Requesting user authorization (RBAC, department boundary, owner isolation).
        5. Logs ARTIFACT_REUSED audit event on successful reuse.
        """
        clean_format = (format_type or "pdf").lower().strip()
        db_path = get_db_path()
        should_close = False
        conn = db
        if conn is None:
            conn = sqlite3.connect(db_path)
            conn.row_factory = sqlite3.Row
            should_close = True

        try:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT * FROM generated_documents 
                WHERE request_fingerprint = ? AND format = ? AND status = 'completed'
                ORDER BY created_at DESC
                """,
                (request_fingerprint, clean_format)
            )
            rows = cursor.fetchall()
            if not rows:
                return None

            user_attrs = _extract_user_attrs(current_user) if current_user else {"id": -1, "username": "", "role": "user"}

            for row in rows:
                candidate = dict(row)
                out_path = candidate.get("file_path")

                # 1. Physical file verification
                if not out_path or not os.path.exists(out_path) or os.path.getsize(out_path) == 0:
                    continue

                # 2. Source version / stale artifact check
                if source_doc_info:
                    target_hash = source_doc_info.get("content_hash") or source_doc_info.get("id")
                    target_ver = int(source_doc_info.get("version", 1))
                    target_is_latest = bool(source_doc_info.get("is_latest", 1))
                    cand_src_hash = candidate.get("source_content_hash")
                    cand_src_ver = candidate.get("source_version")

                    if cand_src_hash and target_hash and cand_src_hash != target_hash:
                        continue

                    if cand_src_ver is not None:
                        cand_ver_int = int(cand_src_ver)
                        if require_latest and target_is_latest and cand_ver_int != target_ver:
                            # Stale artifact generated from historical version — do not reuse for current version
                            continue
                        if cand_ver_int != target_ver:
                            continue

                # 3. HITL Approval Status check
                appr_status = (candidate.get("approval_status") or "").upper().strip()
                if appr_status in ("REJECTED", "EXPIRED", "FAILED"):
                    continue

                # 4. Requesting user authorization check
                if current_user is not None and not can_access_generated_document(current_user, candidate, "READ", db=conn):
                    # User unauthorized — do not leak presence of artifact
                    continue

                # 5. Candidate is valid, fresh, and authorized -> Reuse it
                now_str = datetime.now(timezone.utc).isoformat()
                try:
                    cursor.execute(
                        "UPDATE generated_documents SET reused_count = COALESCE(reused_count, 0) + 1, updated_at = ? WHERE id = ?",
                        (now_str, candidate["id"])
                    )
                    conn.commit()
                except Exception as e:
                    logger.warning(f"Failed to increment reused_count for {candidate['id']}: {e}")

                # Log ARTIFACT_REUSED audit event
                AuditLogger.log_event(
                    action="ARTIFACT_REUSED",
                    component="services.document_generator",
                    status="success",
                    user_id=user_attrs.get("id"),
                    username=user_attrs.get("username"),
                    role=user_attrs.get("role"),
                    resource=candidate.get("filename", candidate["id"]),
                    metadata={
                        "artifact_id": candidate["id"],
                        "reused_artifact_id": candidate["id"],
                        "document_id": candidate["id"],
                        "source_document_id": candidate.get("source_content_hash") or (source_doc_info.get("id") if source_doc_info else ""),
                        "source_version": candidate.get("source_version", 1),
                        "logical_document_id": candidate.get("source_logical_document_id") or (source_doc_info.get("logical_document_id") if source_doc_info else ""),
                        "format": candidate.get("format", clean_format),
                        "request_type": "DOCUMENT_GENERATION",
                        "request_fingerprint": request_fingerprint,
                        "requester_id": user_attrs.get("id"),
                        "reused_from_owner_id": candidate.get("owner_id"),
                        "reused": True,
                        "status": "success"
                    }
                )

                candidate["reused"] = True
                candidate["reused_artifact_id"] = candidate["id"]
                return candidate

            return None
        finally:
            if should_close and conn:
                conn.close()

    def find_or_request_reusable_artifact(
        self,
        request_fingerprint: str,
        format_type: str = "pdf",
        source_doc_info: Optional[Dict[str, Any]] = None,
        current_user: Optional[Any] = None,
        require_latest: bool = True,
        db: Optional[sqlite3.Connection] = None
    ) -> Optional[Dict[str, Any]]:
        """
        Locates reusable matching generated deliverable for current user.
        If a valid deliverable exists but current_user is unauthorized:
        - Prevents regeneration / LLM execution.
        - Automatically creates/retrieves an ACCESS_REQUEST.
        - Returns a safe generic access-request response without leaking confidential metadata.
        """
        from backend.services.approval_service import ApprovalService
        user_attrs = _extract_user_attrs(current_user) if current_user else {}
        user_id = user_attrs.get("id")

        clean_format = format_type.lower().strip()
        should_close = False
        conn = db
        if conn is None:
            conn = sqlite3.connect(get_db_path())
            conn.row_factory = sqlite3.Row
            should_close = True

        try:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT * FROM generated_documents WHERE request_fingerprint = ? AND format = ? ORDER BY created_at DESC",
                (request_fingerprint, clean_format)
            )
            rows = cursor.fetchall()
            if not rows:
                return None

            for r in rows:
                candidate = dict(r)
                fpath = candidate.get("file_path")
                if not fpath or not os.path.exists(fpath) or os.path.getsize(fpath) == 0:
                    continue

                if source_doc_info:
                    target_ver = int(source_doc_info.get("version", 1))
                    target_is_latest = bool(source_doc_info.get("is_latest", 1))
                    cand_src_ver = candidate.get("source_version")
                    if cand_src_ver is not None:
                        cand_ver_int = int(cand_src_ver)
                        if require_latest and target_is_latest and cand_ver_int != target_ver:
                            continue
                        if cand_ver_int != target_ver:
                            continue

                appr_status = (candidate.get("approval_status") or "").upper().strip()
                if appr_status in ("REJECTED", "EXPIRED", "FAILED"):
                    continue

                # Check authorization
                if current_user is not None and not can_access_generated_document(current_user, candidate, "READ", db=conn):
                    # User unauthorized -> Create or retrieve access request without leaking confidential metadata
                    appr_service = ApprovalService()
                    access_req = appr_service.create_access_request(
                        requester=current_user,
                        resource_type="GENERATED_DOCUMENT",
                        resource_id=candidate["id"],
                        permission_requested="READ",
                        department_id=candidate.get("owner_department_id"),
                        reason="Access requested for generated deliverable",
                        db=conn
                    )
                    return {
                        "status": "ACCESS_REQUESTED",
                        "access_required": True,
                        "access_request_id": access_req.get("id"),
                        "message": "You do not currently have permission to access this deliverable. An access request has been submitted for authorization review.",
                        "resource_type": "GENERATED_DOCUMENT",
                        "reused": False
                    }

                # Candidate is authorized -> Reuse it
                now_str = datetime.now(timezone.utc).isoformat()
                try:
                    cursor.execute(
                        "UPDATE generated_documents SET reused_count = COALESCE(reused_count, 0) + 1, updated_at = ? WHERE id = ?",
                        (now_str, candidate["id"])
                    )
                    conn.commit()
                except Exception as e:
                    logger.warning(f"Failed to increment reused_count for {candidate['id']}: {e}")

                AuditLogger.log_event(
                    action="ARTIFACT_REUSED",
                    component="services.document_generator",
                    status="success",
                    user_id=user_attrs.get("id"),
                    username=user_attrs.get("username"),
                    role=user_attrs.get("role"),
                    resource=candidate.get("filename", candidate["id"]),
                    metadata={
                        "artifact_id": candidate["id"],
                        "reused_artifact_id": candidate["id"],
                        "document_id": candidate["id"],
                        "source_document_id": candidate.get("source_content_hash") or (source_doc_info.get("id") if source_doc_info else ""),
                        "source_version": candidate.get("source_version", 1),
                        "logical_document_id": candidate.get("source_logical_document_id") or (source_doc_info.get("logical_document_id") if source_doc_info else ""),
                        "format": candidate.get("format", clean_format),
                        "request_type": "DOCUMENT_GENERATION",
                        "request_fingerprint": request_fingerprint,
                        "requester_id": user_attrs.get("id"),
                        "reused_from_owner_id": candidate.get("owner_id"),
                        "reused": True,
                        "status": "success"
                    }
                )

                candidate["reused"] = True
                candidate["reused_artifact_id"] = candidate["id"]
                return candidate

            return None
        finally:
            if should_close and conn:
                conn.close()

    def _get_output_path(self, doc_id: str, extension: str) -> str:
        clean_ext = extension.lstrip(".")
        return os.path.join(self.output_dir, f"{doc_id}.{clean_ext}")

    def generate_pdf_report(
        self,
        title: str,
        sections: Dict[str, str],
        sources: List[Dict[str, Any]],
        output_file_path: str,
        metadata: Optional[Dict[str, Any]] = None
    ) -> int:
        """
        Builds a physical PDF report using ReportLab.
        Returns the file size in bytes.
        """
        from reportlab.lib.pagesizes import letter
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib import colors
        from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, HRFlowable

        doc = SimpleDocTemplate(
            output_file_path,
            pagesize=letter,
            leftMargin=54,
            rightMargin=54,
            topMargin=54,
            bottomMargin=54
        )
        styles = getSampleStyleSheet()

        title_style = ParagraphStyle(
            "DocTitle",
            parent=styles["Heading1"],
            fontSize=22,
            leading=26,
            textColor=colors.HexColor("#0f172a"),
            spaceAfter=8
        )
        meta_style = ParagraphStyle(
            "DocMeta",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            textColor=colors.HexColor("#64748b")
        )
        h2_style = ParagraphStyle(
            "DocH2",
            parent=styles["Heading2"],
            fontSize=13,
            leading=16,
            textColor=colors.HexColor("#1e3a8a"),
            spaceBefore=14,
            spaceAfter=6
        )
        body_style = ParagraphStyle(
            "DocBody",
            parent=styles["Normal"],
            fontSize=10,
            leading=14,
            textColor=colors.HexColor("#334155"),
            spaceAfter=8
        )
        bullet_style = ParagraphStyle(
            "DocBullet",
            parent=styles["Normal"],
            fontSize=9.5,
            leading=13.5,
            textColor=colors.HexColor("#334155"),
            leftIndent=12,
            spaceAfter=4
        )

        story = []

        # Title
        story.append(Paragraph(title, title_style))

        # Metadata banner
        now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        meta_parts = [
            "<b>AEGIS Sovereign Intelligence Report</b>",
            f"Generated: {now_str}",
            "Classification: <b>CONFIDENTIAL INTERNAL</b>"
        ]
        if metadata:
            if metadata.get("task_type"):
                meta_parts.append(f"Task: <b>{metadata['task_type']}</b>")
            if metadata.get("model"):
                meta_parts.append(f"Model: <b>{metadata['model']}</b>")
            if metadata.get("source_filename"):
                meta_parts.append(f"Source: <b>{metadata['source_filename']}</b>")

        meta_text = " | ".join(meta_parts)
        story.append(Paragraph(meta_text, meta_style))
        story.append(Spacer(1, 8))
        story.append(HRFlowable(width="100%", thickness=1.5, color=colors.HexColor("#3b82f6"), spaceAfter=14))

        # Content Sections
        for sec_title, sec_content in sections.items():
            if not sec_content or not sec_content.strip():
                continue
            story.append(Paragraph(sec_title.upper(), h2_style))
            # Split paragraphs / tables
            paragraphs = sec_content.strip().split("\n\n")
            for p_text in paragraphs:
                p_trimmed = p_text.strip()
                if p_trimmed.startswith("|") and "\n|" in p_trimmed:
                    # Markdown table in section
                    t_lines = [l.strip() for l in p_trimmed.split("\n") if l.strip().startswith("|")]
                    if len(t_lines) >= 2:
                        raw_headers = [c.strip() for c in t_lines[0].strip("|").split("|")]
                        t_data = [raw_headers]
                        for r_line in t_lines[1:]:
                            if re.match(r"^\|?\s*[-:]+[-| :]*\|?$", r_line):
                                continue
                            cells = [c.strip() for c in r_line.strip("|").split("|")]
                            t_data.append(cells[:len(raw_headers)])
                        if len(t_data) > 1:
                            col_w = 500 / len(raw_headers)
                            sec_t = Table(t_data, colWidths=[col_w] * len(raw_headers))
                            sec_t.setStyle(TableStyle([
                                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f5f9")),
                                ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                                ("FONTSIZE", (0, 0), (-1, 0), 8.5),
                                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                                ("TOPPADDING", (0, 0), (-1, -1), 4),
                                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                                ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
                                ("FONTSIZE", (0, 1), (-1, -1), 8),
                            ]))
                            story.append(sec_t)
                            story.append(Spacer(1, 4))
                            continue
                lines = p_text.split("\n")
                for line in lines:
                    line_clean = line.strip()
                    if line_clean.startswith("- ") or line_clean.startswith("* "):
                        story.append(Paragraph(f"• {line_clean[2:]}", bullet_style))
                    elif line_clean:
                        story.append(Paragraph(line_clean, body_style))
            story.append(Spacer(1, 6))

        # Sources & Citations
        if sources:
            story.append(Spacer(1, 10))
            story.append(HRFlowable(width="100%", thickness=0.5, color=colors.HexColor("#cbd5e1"), spaceAfter=10))
            story.append(Paragraph("AUTHORITATIVE SOURCES & CITATIONS", h2_style))

            table_data = [["Document Name", "Referenced Pages", "Relevance Status"]]
            for src in sources:
                fname = src.get("filename", "Document")
                pages = src.get("pages", [])
                p_str = ", ".join(str(p) for p in pages) if pages else str(src.get("page_number", 1))
                rel = src.get("relevance", "High")
                table_data.append([fname, f"Page(s) {p_str}", rel])

            t = Table(table_data, colWidths=[240, 140, 120])
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f5f9")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, 0), 9),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
                ("FONTSIZE", (0, 1), (-1, -1), 8.5),
            ]))
            story.append(t)

        # Verification Hash Footer
        doc_hash = hashlib.sha256(f"{title}{now_str}".encode("utf-8")).hexdigest()
        story.append(Spacer(1, 16))
        story.append(Paragraph(f"Verification Integrity Hash: <font face='Courier'>{doc_hash[:32]}...</font>", meta_style))

        doc.build(story)
        return os.path.getsize(output_file_path)

    def generate_docx_report(
        self,
        title: str,
        sections: Dict[str, str],
        sources: List[Dict[str, Any]],
        output_file_path: str,
        metadata: Optional[Dict[str, Any]] = None
    ) -> int:
        """
        Builds a physical DOCX report using python-docx.
        Returns the file size in bytes.
        """
        import docx
        from docx.shared import Pt, RGBColor, Inches

        doc = docx.Document()

        # Title
        t_p = doc.add_paragraph()
        run = t_p.add_run(title)
        run.font.size = Pt(20)
        run.font.bold = True
        run.font.color.rgb = RGBColor(15, 23, 42)

        # Meta
        now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        meta_parts = [
            "AEGIS Sovereign Intelligence Report",
            f"Generated: {now_str}",
            "Classification: CONFIDENTIAL"
        ]
        if metadata:
            if metadata.get("task_type"):
                meta_parts.append(f"Task: {metadata['task_type']}")
            if metadata.get("model"):
                meta_parts.append(f"Model: {metadata['model']}")
            if metadata.get("source_filename"):
                meta_parts.append(f"Source: {metadata['source_filename']}")

        m_p = doc.add_paragraph()
        m_run = m_p.add_run(" | ".join(meta_parts))
        m_run.font.size = Pt(8.5)
        m_run.font.italic = True
        m_run.font.color.rgb = RGBColor(100, 116, 139)

        # Sections
        for sec_title, sec_content in sections.items():
            if not sec_content or not sec_content.strip():
                continue
            h_p = doc.add_heading(sec_title.upper(), level=2)
            paragraphs = sec_content.strip().split("\n\n")
            for p_text in paragraphs:
                p_trimmed = p_text.strip()
                if p_trimmed.startswith("|") and "\n|" in p_trimmed:
                    t_lines = [l.strip() for l in p_trimmed.split("\n") if l.strip().startswith("|")]
                    if len(t_lines) >= 2:
                        raw_headers = [c.strip() for c in t_lines[0].strip("|").split("|")]
                        t_data = []
                        for r_line in t_lines[1:]:
                            if re.match(r"^\|?\s*[-:]+[-| :]*\|?$", r_line):
                                continue
                            cells = [c.strip() for c in r_line.strip("|").split("|")]
                            t_data.append(cells[:len(raw_headers)])
                        if t_data:
                            docx_t = doc.add_table(rows=1 + len(t_data), cols=len(raw_headers))
                            for c_idx, h_name in enumerate(raw_headers):
                                docx_t.rows[0].cells[c_idx].text = h_name
                            for r_idx, r_vals in enumerate(t_data, start=1):
                                for c_idx, val in enumerate(r_vals):
                                    docx_t.rows[r_idx].cells[c_idx].text = val
                            continue
                for line in p_text.strip().split("\n"):
                    line_clean = line.strip()
                    if line_clean.startswith("- ") or line_clean.startswith("* "):
                        doc.add_paragraph(line_clean[2:], style="List Bullet")
                    elif line_clean:
                        doc.add_paragraph(line_clean)

        # Sources table
        if sources:
            doc.add_heading("AUTHORITATIVE SOURCES & CITATIONS", level=2)
            table = doc.add_table(rows=1, cols=3)
            hdr_cells = table.rows[0].cells
            hdr_cells[0].text = "Document Name"
            hdr_cells[1].text = "Referenced Pages"
            hdr_cells[2].text = "Relevance Status"

            for src in sources:
                row_cells = table.add_row().cells
                row_cells[0].text = src.get("filename", "Document")
                pages = src.get("pages", [])
                row_cells[1].text = ", ".join(str(p) for p in pages) if pages else str(src.get("page_number", 1))
                row_cells[2].text = src.get("relevance", "High")

        doc.save(output_file_path)
        return os.path.getsize(output_file_path)

    def generate_xlsx_report(
        self,
        title: str,
        sections: Dict[str, str],
        sources: List[Dict[str, Any]],
        output_file_path: str,
        metadata: Optional[Dict[str, Any]] = None
    ) -> int:
        """
        Builds a structured XLSX spreadsheet report using openpyxl.
        Returns the file size in bytes.
        """
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

        wb = Workbook()
        ws = wb.active
        ws.title = "Intelligence Report"

        # Fonts & Fills
        title_font = Font(name="Arial", size=14, bold=True, color="0F172A")
        section_font = Font(name="Arial", size=11, bold=True, color="1E3A8A")
        meta_font = Font(name="Arial", size=9, italic=True, color="64748B")
        body_font = Font(name="Arial", size=10, color="334155")
        hdr_font = Font(name="Arial", size=9, bold=True, color="0F172A")
        hdr_fill = PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid")
        thin_border = Border(
            left=Side(style="thin", color="CBD5E1"),
            right=Side(style="thin", color="CBD5E1"),
            top=Side(style="thin", color="CBD5E1"),
            bottom=Side(style="thin", color="CBD5E1")
        )

        curr_row = 1

        # Title
        ws.cell(row=curr_row, column=1, value=title).font = title_font
        curr_row += 1

        # Meta
        now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        meta_parts = [
            "AEGIS Sovereign Intelligence Report",
            f"Generated: {now_str}",
            "Classification: CONFIDENTIAL"
        ]
        if metadata:
            if metadata.get("task_type"):
                meta_parts.append(f"Task: {metadata['task_type']}")
            if metadata.get("model"):
                meta_parts.append(f"Model: {metadata['model']}")
            if metadata.get("source_filename"):
                meta_parts.append(f"Source: {metadata['source_filename']}")

        ws.cell(row=curr_row, column=1, value=" | ".join(meta_parts)).font = meta_font
        curr_row += 2

        # Sections
        for sec_title, sec_content in sections.items():
            if not sec_content or not sec_content.strip():
                continue
            ws.cell(row=curr_row, column=1, value=sec_title.upper()).font = section_font
            curr_row += 1

            for line in sec_content.strip().split("\n"):
                line_clean = line.strip()
                if line_clean.startswith("- ") or line_clean.startswith("* "):
                    cell = ws.cell(row=curr_row, column=1, value=f"• {line_clean[2:]}")
                    cell.font = body_font
                    curr_row += 1
                elif line_clean:
                    cell = ws.cell(row=curr_row, column=1, value=line_clean)
                    cell.font = body_font
                    curr_row += 1
            curr_row += 1

        # Sources
        if sources:
            ws.cell(row=curr_row, column=1, value="AUTHORITATIVE SOURCES & CITATIONS").font = section_font
            curr_row += 1

            headers = ["Document Name", "Referenced Pages", "Relevance Status"]
            for col_idx, h in enumerate(headers, start=1):
                c = ws.cell(row=curr_row, column=col_idx, value=h)
                c.font = hdr_font
                c.fill = hdr_fill
                c.border = thin_border
            curr_row += 1

            for src in sources:
                pages = src.get("pages", [])
                p_str = ", ".join(str(p) for p in pages) if pages else str(src.get("page_number", 1))
                row_vals = [
                    src.get("filename", "Document"),
                    f"Page(s) {p_str}",
                    src.get("relevance", "High")
                ]
                for col_idx, v in enumerate(row_vals, start=1):
                    c = ws.cell(row=curr_row, column=col_idx, value=v)
                    c.font = body_font
                    c.border = thin_border
                curr_row += 1

        # Column widths
        ws.column_dimensions["A"].width = 50
        ws.column_dimensions["B"].width = 25
        ws.column_dimensions["C"].width = 20

        wb.save(output_file_path)
        return os.path.getsize(output_file_path)

    def create_report(
        self,
        title: str,
        sections: Dict[str, str],
        sources: List[Dict[str, Any]],
        format_type: str = "pdf",
        owner_id: int = -1,
        owner_username: str = "",
        owner_department_id: Optional[int] = None,
        owner_department_name: Optional[str] = None,
        visibility: str = "PRIVATE",
        source_document_ids: Optional[List[str]] = None,
        conversation_id: Optional[str] = None,
        source_logical_document_id: Optional[str] = None,
        source_version: int = 1,
        source_content_hash: Optional[str] = None,
        request_fingerprint: Optional[str] = None,
        approval_id: Optional[str] = None,
        approval_status: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        artifact_verifier: Optional[Any] = None,
        analysis_result: Optional[Any] = None,
        source_chunks: Optional[List[Any]] = None,
        current_user: Optional[Any] = None
    ) -> Dict[str, Any]:
        """
        Full document generation pipeline:
        1. Validates inputs and prepares physical file destination.
        2. Generates actual PDF, DOCX, or XLSX file to a temporary location.
        3. Verifies file integrity, size, and semantic validity before promotion.
        4. Atomically moves file to final storage path upon verification pass.
        5. Records metadata into SQLite `generated_documents` table with department and visibility.
        6. Logs audit events (STARTED, COMPLETED, FAILED).
        """
        doc_id = f"rep_{uuid.uuid4().hex[:12]}"
        clean_format = format_type.lower().strip()
        if clean_format in ("xlsx", "excel", "spreadsheet", "sheet"):
            clean_format = "xlsx"
        elif clean_format in ("docx", "word", "doc"):
            clean_format = "docx"
        else:
            clean_format = "pdf"

        extension = clean_format
        if clean_format == "pdf":
            mime_type = "application/pdf"
        elif clean_format == "xlsx":
            mime_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        else:
            mime_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        
        # Clean sanitized filename without double extensions
        clean_base = re.sub(r'[^a-zA-Z0-9_\-]', '_', title.lower().replace(' ', '_'))
        clean_base = re.sub(r'_\.pdf|_\.docx|_\.xlsx|\.pdf|\.docx|\.xlsx', '', clean_base)[:35].strip('_')
        if not clean_base:
            clean_base = "report"
        clean_filename = f"{clean_base}_{doc_id[4:10]}.{extension}"
        out_path = self._get_output_path(doc_id, extension)
        temp_out_path = f"{out_path}.tmp"

        AuditLogger.log_event(
            action="DOCUMENT_GENERATION_STARTED",
            component="services.document_generator",
            status="success",
            user_id=owner_id,
            username=owner_username,
            resource=clean_filename,
            metadata={
                "document_id": doc_id,
                "artifact_id": doc_id,
                "conversation_id": conversation_id or "",
                "output_format": clean_format,
                "format": clean_format,
                "title": title,
                "source_count": len(sources) if sources else 0,
                "status": "started"
            }
        )

        try:
            # 1. Generate to temporary file
            if clean_format == "pdf":
                file_size = self.generate_pdf_report(title, sections, sources, temp_out_path, metadata=metadata)
            elif clean_format == "xlsx":
                file_size = self.generate_xlsx_report(title, sections, sources, temp_out_path, metadata=metadata)
            else:
                file_size = self.generate_docx_report(title, sections, sources, temp_out_path, metadata=metadata)

            # 2. Verify temporary file was written and is non-empty
            if not os.path.exists(temp_out_path) or os.path.getsize(temp_out_path) == 0:
                raise RuntimeError("Document generation produced an empty or missing output file.")

            file_size = os.path.getsize(temp_out_path)

            # 2.5 Semantic / Physical Artifact Verification before promotion
            if artifact_verifier:
                try:
                    import inspect
                    sig = inspect.signature(artifact_verifier)
                    kwargs: Dict[str, Any] = {"artifact_path": temp_out_path, "format_type": clean_format}
                    if "analysis_result" in sig.parameters:
                        kwargs["analysis_result"] = analysis_result
                    if "source_chunks" in sig.parameters:
                        kwargs["source_chunks"] = source_chunks
                    if "current_user" in sig.parameters:
                        kwargs["current_user"] = current_user
                    
                    is_art_valid, art_violations = artifact_verifier(**kwargs)
                    if not is_art_valid:
                        raise RuntimeError(f"Artifact semantic verification failed: {'; '.join(art_violations)}")
                except Exception as ve:
                    if os.path.exists(temp_out_path):
                        try:
                            os.remove(temp_out_path)
                        except Exception:
                            pass
                    raise

            # 3. Atomically move to final destination upon passing verification
            if os.path.exists(out_path):
                os.remove(out_path)
            shutil.move(temp_out_path, out_path)

            # Compute request fingerprint if not explicitly passed
            eff_fingerprint = request_fingerprint
            if not eff_fingerprint:
                task_t = (metadata.get("task_type") if metadata else None) or "DOCUMENT_ANALYSIS"
                eff_fingerprint = compute_request_fingerprint(
                    task_type=task_t,
                    topic_or_instructions=title,
                    format_type=clean_format,
                    source_doc_id=source_document_ids[0] if source_document_ids else None,
                    source_content_hash=source_content_hash
                )

            # 4. Persist to SQLite
            now_str = datetime.now(timezone.utc).isoformat()
            src_ids_str = ",".join(source_document_ids) if source_document_ids else ""

            try:
                db_path = get_db_path()
                conn = sqlite3.connect(db_path, timeout=15.0)
                try:
                    cursor = conn.cursor()
                    cursor.execute("""
                        INSERT INTO generated_documents (
                            id, owner_id, owner_username, owner_department_id, owner_department_name,
                            visibility, filename, title, format,
                            file_size, mime_type, source_document_ids, conversation_id,
                            status, file_path, source_logical_document_id, source_version,
                            source_content_hash, request_fingerprint, approval_id, approval_status,
                            reused_count, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, (
                        doc_id, owner_id, owner_username, owner_department_id, owner_department_name,
                        visibility or "PRIVATE", clean_filename, title, clean_format,
                        file_size, mime_type, src_ids_str, conversation_id or "",
                        "completed", out_path, source_logical_document_id, int(source_version or 1),
                        source_content_hash, eff_fingerprint, approval_id, approval_status,
                        0, now_str, now_str
                    ))
                    conn.commit()
                finally:
                    conn.close()
            except sqlite3.OperationalError as oe:
                logger.warning(f"Could not persist generated document to SQLite: {oe}")

            # 5. Log audit completion
            AuditLogger.log_event(
                action="DOCUMENT_GENERATED",
                component="services.document_generator",
                status="success",
                user_id=owner_id,
                username=owner_username,
                resource=clean_filename,
                metadata={
                    "document_id": doc_id,
                    "artifact_id": doc_id,
                    "conversation_id": conversation_id or "",
                    "output_format": clean_format,
                    "format": clean_format,
                    "title": title,
                    "file_size": file_size,
                    "mime_type": mime_type,
                    "source_count": len(sources) if sources else 0,
                    "status": "success",
                    "result": "success"
                }
            )

            return {
                "id": doc_id,
                "filename": clean_filename,
                "title": title,
                "format": clean_format,
                "file_size": file_size,
                "mime_type": mime_type,
                "owner_id": owner_id,
                "owner_username": owner_username,
                "owner_department_id": owner_department_id,
                "owner_department_name": owner_department_name,
                "visibility": visibility or "PRIVATE",
                "source_document_ids": source_document_ids or [],
                "conversation_id": conversation_id,
                "source_logical_document_id": source_logical_document_id,
                "source_version": int(source_version or 1),
                "source_content_hash": source_content_hash,
                "request_fingerprint": eff_fingerprint,
                "approval_id": approval_id,
                "approval_status": approval_status,
                "reused": False,
                "status": "completed",
                "file_path": out_path,
                "created_at": now_str
            }

        except Exception as e:
            # Cleanup temporary artifacts on failure
            if os.path.exists(temp_out_path):
                try:
                    os.remove(temp_out_path)
                except Exception:
                    pass
            if os.path.exists(out_path):
                try:
                    os.remove(out_path)
                except Exception:
                    pass

            AuditLogger.log_event(
                action="DOCUMENT_GENERATION_FAILED",
                component="services.document_generator",
                status="failure",
                user_id=owner_id,
                username=owner_username,
                resource=clean_filename,
                metadata={
                    "document_id": doc_id,
                    "artifact_id": doc_id,
                    "conversation_id": conversation_id or "",
                    "output_format": clean_format,
                    "format": clean_format,
                    "title": title,
                    "status": "failure",
                    "result": "failed",
                    "error_category": type(e).__name__
                }
            )
            raise

    def list_generated_documents(
        self,
        current_user: Optional[Any] = None,
        owner_id: Optional[int] = None,
        is_admin: bool = False
    ) -> List[Dict[str, Any]]:
        """Lists generated documents scoped to owner or accessible via access control."""
        from backend.security.access_control import can_access_generated_document
        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM generated_documents ORDER BY created_at DESC")
            rows = cursor.fetchall()
            docs = [dict(r) for r in rows]
            if current_user is not None:
                return [d for d in docs if can_access_generated_document(current_user, d, "READ")]
            if is_admin:
                return docs
            elif owner_id is not None:
                return [d for d in docs if d.get("owner_id") == owner_id]
            else:
                return []
        finally:
            conn.close()

    def get_generated_document(self, doc_id: str) -> Optional[Dict[str, Any]]:
        """Retrieves single generated document record by ID."""
        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM generated_documents WHERE id = ?", (doc_id,))
            row = cursor.fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def delete_generated_document(self, doc_id: str) -> bool:
        """Deletes generated document from SQLite and physical disk."""
        doc = self.get_generated_document(doc_id)
        if not doc:
            return False

        file_path = doc.get("file_path")
        if file_path and os.path.exists(file_path):
            try:
                os.remove(file_path)
            except Exception as e:
                logger.warning(f"Failed deleting physical generated file '{file_path}': {e}")

        db_path = get_db_path()
        conn = sqlite3.connect(db_path)
        try:
            cursor = conn.cursor()
            cursor.execute("DELETE FROM generated_documents WHERE id = ?", (doc_id,))
            conn.commit()
            return True
        finally:
            conn.close()
