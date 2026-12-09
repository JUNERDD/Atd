---
name: pdf-toolkit
description: Extract text, structured tables, metadata, and page ranges from PDFs, and merge, split, rotate, or generate PDFs using open-source local tools (pdftotext, pypdf, pdfplumber, qpdf, pandoc). Use when inspecting, transforming, or creating PDF files.
---

# PDF Toolkit (Open-Source Workflow)

Handle PDF inspection, extraction, page manipulation, and generation reliably using standard open-source macOS/Python tools.

## Tool Selection & Preflight

Check what is installed before running a multi-step pipeline:

```bash
command -v pdftotext pdfinfo qpdf pandoc
python3 -c "
for mod in ('pypdf', 'pdfplumber', 'reportlab', 'weasyprint'):
    try:
        __import__(mod); print(mod, 'ok')
    except ImportError:
        print(mod, 'missing')
"
```

Choose the lightest accurate tool for the job:

- **Quick text & layout extraction**: `pdftotext -layout input.pdf -` (Poppler) or `pypdf.PdfReader`.
- **Table extraction**: `pdfplumber` (`page.extract_tables()`) — inspect bounding lines and tune `table_settings` when columns merge.
- **Metadata & page counts**: `pdfinfo input.pdf` or `len(reader.pages)` in `pypdf`.
- **Lossless merge / split / rotate / reorder**: `pypdf.PdfWriter` or `qpdf` (never rasterize vector pages just to reorder them).
- **Scanned / image-only PDFs**: Check extracted character count per page first. If text is near-empty, tell the user the PDF appears scanned and offer OCR (`tesseract` / `ocrmypdf`) rather than hallucinating content.

## Safe Python Patterns

### Extract Text by Page Range (`pypdf`)

```python
from pypdf import PdfReader

reader = PdfReader("report.pdf")
print("Pages:", len(reader.pages))
for idx in range(0, min(5, len(reader.pages))):
    text = reader.pages[idx].extract_text() or ""
    print(f"--- Page {idx + 1} ---\n{text.strip()}")
```

### Merge or Slice Losslessly (`pypdf`)

```python
from pypdf import PdfReader, PdfWriter

writer = PdfWriter()
reader = PdfReader("source.pdf")
for page_num in [0, 1, 4]:  # 0-based indices
    writer.add_page(reader.pages[page_num])
with open("excerpt.pdf", "wb") as fh:
    writer.write(fh)
```

### Extract Tables to CSV (`pdfplumber`)

```python
import csv, pdfplumber

with pdfplumber.open("statement.pdf") as pdf, open("tables.csv", "w", newline="") as out:
    w = csv.writer(out)
    for pno, page in enumerate(pdf.pages, start=1):
        for table in page.extract_tables() or []:
            for row in table:
                w.writerow([pno, *((cell or "").replace("\n", " ").strip() for cell in row)])
```

## Verification Checklist

- Never overwrite the original PDF unless explicitly requested.
- Verify output page count, non-zero file size, and sample extracted text from the first and last pages.
- For generated PDFs (`pandoc` / `reportlab` / `weasyprint`), verify CJK/Unicode font availability so glyphs do not render as blank boxes.
