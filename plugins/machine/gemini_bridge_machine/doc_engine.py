"""Local Office & PDF document text extraction engine (.pdf, .docx, .xlsx, .pptx)."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from .search_engine import is_blocked_path, normalize_input_path

MAX_DOC_BYTES = 64 * 1024 * 1024  # 64 MiB safety cap
SUPPORTED_DOC_EXTS = {".pdf", ".docx", ".xlsx", ".pptx"}


def _extract_pdf(path: Path, max_pages: int) -> tuple[str, dict]:
    try:
        from pypdf import PdfReader
    except Exception as exc:
        raise RuntimeError(f"PDF extraction requires pypdf: {exc}") from exc

    reader = PdfReader(str(path))
    total_pages = len(reader.pages)
    limit = min(total_pages, max(1, max_pages))
    parts: list[str] = []
    for i in range(limit):
        try:
            txt = (reader.pages[i].extract_text() or "").strip()
        except Exception:
            txt = ""
        if txt:
            parts.append(f"--- Page {i + 1}/{total_pages} ---\n{txt}")
    text = "\n\n".join(parts)
    meta = {"doc_type": "pdf", "total_pages": total_pages, "parsed_pages": limit}
    return text, meta


def _extract_docx(path: Path) -> tuple[str, dict]:
    w_ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    blocks: list[str] = []
    para_count = 0
    table_count = 0

    with zipfile.ZipFile(path, "r") as zf:
        if "word/document.xml" not in zf.namelist():
            raise ValueError("Invalid .docx archive: missing word/document.xml")
        root = ET.fromstring(zf.read("word/document.xml"))

    body = root.find(f"{w_ns}body")
    if body is None:
        return "", {"doc_type": "docx", "paragraphs": 0, "tables": 0}

    def _collect_text(elem: ET.Element) -> str:
        out: list[str] = []
        for node in elem.iter():
            if node.tag == f"{w_ns}t" and node.text:
                out.append(node.text)
            elif node.tag == f"{w_ns}tab":
                out.append("\t")
            elif node.tag in (f"{w_ns}br", f"{w_ns}cr"):
                out.append("\n")
        return "".join(out).strip()

    for child in body:
        if child.tag == f"{w_ns}p":
            txt = _collect_text(child)
            if txt:
                para_count += 1
                blocks.append(txt)
        elif child.tag == f"{w_ns}tbl":
            table_count += 1
            rows_md: list[str] = []
            for r_idx, tr in enumerate(child.findall(f"{w_ns}tr")):
                cells = []
                for tc in tr.findall(f"{w_ns}tc"):
                    cell_txt = " ".join(_collect_text(tc).split()).replace("|", "\\|")
                    cells.append(cell_txt)
                if cells:
                    rows_md.append("| " + " | ".join(cells) + " |")
                    if r_idx == 0:
                        rows_md.append("| " + " | ".join("---" for _ in cells) + " |")
            if rows_md:
                blocks.append("\n".join(rows_md))

    return "\n\n".join(blocks), {
        "doc_type": "docx",
        "paragraphs": para_count,
        "tables": table_count,
    }


def _col_letters_to_idx(ref: str) -> int:
    m = re.match(r"^([A-Za-z]+)", ref or "")
    if not m:
        return 0
    idx = 0
    for ch in m.group(1).upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _extract_xlsx(path: Path, max_sheets: int = 12, max_rows_per_sheet: int = 300) -> tuple[str, dict]:
    s_ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    r_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        shared: list[str] = []
        if "xl/sharedStrings.xml" in names:
            sst = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sst.findall(f"{s_ns}si"):
                shared.append("".join(t.text or "" for t in si.iter(f"{s_ns}t")))

        # 解析工作表名称与路径映射
        sheet_entries: list[tuple[str, str]] = []
        rel_map: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            for rel in rels:
                rid = rel.attrib.get("Id", "")
                tgt = rel.attrib.get("Target", "").lstrip("/")
                if rid and tgt:
                    rel_map[rid] = tgt if tgt.startswith("xl/") else f"xl/{tgt}"

        if "xl/workbook.xml" in names:
            wb = ET.fromstring(zf.read("xl/workbook.xml"))
            for sh in wb.iter(f"{s_ns}sheet"):
                title = sh.attrib.get("name", "Sheet")
                rid = sh.attrib.get(f"{r_ns}id", "")
                target = rel_map.get(rid, "")
                if target in names:
                    sheet_entries.append((title, target))

        if not sheet_entries:
            for nm in sorted(names):
                if re.match(r"^xl/worksheets/sheet\d+\.xml$", nm):
                    sheet_entries.append((Path(nm).stem, nm))

        out_sections: list[str] = []
        parsed_sheets = 0
        for title, target in sheet_entries[:max_sheets]:
            parsed_sheets += 1
            root = ET.fromstring(zf.read(target))
            rows_lines: list[str] = []
            row_count = 0
            for row in root.iter(f"{s_ns}row"):
                row_count += 1
                if row_count > max_rows_per_sheet:
                    rows_lines.append(f"…（仅展示前 {max_rows_per_sheet} 行）")
                    break
                cells_map: dict[int, str] = {}
                max_col = -1
                for c in row.findall(f"{s_ns}c"):
                    col_i = _col_letters_to_idx(c.attrib.get("r", ""))
                    ctype = c.attrib.get("t", "")
                    val = ""
                    if ctype == "s":
                        v = c.find(f"{s_ns}v")
                        if v is not None and v.text is not None:
                            try:
                                val = shared[int(v.text)]
                            except (ValueError, IndexError):
                                val = v.text
                    elif ctype == "inlineStr":
                        val = "".join(t.text or "" for t in c.iter(f"{s_ns}t"))
                    else:
                        v = c.find(f"{s_ns}v")
                        if v is not None and v.text is not None:
                            val = v.text
                    val = " ".join(val.split()).replace("|", "\\|")
                    if val:
                        cells_map[col_i] = val
                        if col_i > max_col:
                            max_col = col_i
                if max_col >= 0:
                    width = min(max_col + 1, 24)
                    line = "| " + " | ".join(cells_map.get(i, "") for i in range(width)) + " |"
                    rows_lines.append(line)
                    if len(rows_lines) == 1:
                        rows_lines.append("| " + " | ".join("---" for _ in range(width)) + " |")
            if rows_lines:
                out_sections.append(f"### Sheet: {title}\n" + "\n".join(rows_lines))

    return "\n\n".join(out_sections), {
        "doc_type": "xlsx",
        "total_sheets": len(sheet_entries),
        "parsed_sheets": parsed_sheets,
    }


def _extract_pptx(path: Path, max_slides: int = 80) -> tuple[str, dict]:
    a_ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    with zipfile.ZipFile(path, "r") as zf:
        slides = []
        for nm in zf.namelist():
            m = re.match(r"^ppt/slides/slide(\d+)\.xml$", nm)
            if m:
                slides.append((int(m.group(1)), nm))
        slides.sort(key=lambda x: x[0])

        out_parts: list[str] = []
        for idx, nm in slides[:max_slides]:
            root = ET.fromstring(zf.read(nm))
            paras: list[str] = []
            for p in root.iter(f"{a_ns}p"):
                txt = "".join(t.text or "" for t in p.iter(f"{a_ns}t")).strip()
                if txt:
                    paras.append(txt)
            if paras:
                out_parts.append(f"--- Slide {idx}/{len(slides)} ---\n" + "\n".join(paras))

    return "\n\n".join(out_parts), {
        "doc_type": "pptx",
        "total_slides": len(slides),
        "parsed_slides": min(len(slides), max_slides),
    }


def parse_machine_doc(
    raw_path: str,
    *,
    start_char: int = 0,
    max_chars: int = 24_000,
    max_pages: int = 40,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """直接解析电脑任意位置的 PDF / Word (.docx) / Excel (.xlsx) / PPT (.pptx) 为结构化文本。"""
    target = normalize_input_path(raw_path).resolve()
    if is_blocked_path(target, blocked_roots):
        raise PermissionError("Refused: cannot read documents inside Gemini Bridge internal state directory.")
    if not target.is_file():
        raise FileNotFoundError(f"Document not found: {target}")

    ext = target.suffix.casefold()
    if ext not in SUPPORTED_DOC_EXTS:
        raise ValueError(
            f"Unsupported document format {ext!r}. Supported: {', '.join(sorted(SUPPORTED_DOC_EXTS))}. "
            "For plain text/code/markdown files, use machine_read or machine_read_batch."
        )
    fsize = target.stat().st_size
    if fsize > MAX_DOC_BYTES:
        raise ValueError(f"Document exceeds {MAX_DOC_BYTES // (1024 * 1024)} MiB parse limit.")

    if ext == ".pdf":
        full_text, meta = _extract_pdf(target, max_pages=max_pages)
    elif ext == ".docx":
        full_text, meta = _extract_docx(target)
    elif ext == ".xlsx":
        full_text, meta = _extract_xlsx(target)
    else:
        full_text, meta = _extract_pptx(target, max_slides=max_pages)

    offset = max(0, int(start_char))
    limit = max(1000, min(int(max_chars), 60_000))
    chunk = full_text[offset : offset + limit]
    has_more = (offset + len(chunk)) < len(full_text)

    return {
        "ok": True,
        "path": str(target),
        "bytes": fsize,
        **meta,
        "total_chars": len(full_text),
        "start_char": offset,
        "returned_chars": len(chunk),
        "next_char": (offset + len(chunk)) if has_more else None,
        "content": chunk,
    }
