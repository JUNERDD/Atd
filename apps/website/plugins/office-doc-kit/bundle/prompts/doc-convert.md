Convert or assemble the requested document cleanly using open-source local tooling: $ARGUMENTS

Follow these steps:

1. **Preflight**: Inspect source file path(s), file size, and available local tools (`python3`, `pandoc`, `pdftotext`, and relevant Python libraries such as `pypdf`, `pdfplumber`, `python-docx`, `openpyxl`, `python-pptx`). If a required library is missing, ask before installing or propose a pure-stdlib/pandoc alternative.
2. **Preserve fidelity**: Keep headings, tables, lists, formulas, metadata, and UTF-8 / CJK characters intact. Never overwrite the original source file—write to a clearly named output path unless the user explicitly asked for in-place replacement.
3. **Verify output**: Inspect the generated file programmatically (page count, paragraph/table counts, formula check, or extracted text preview) and report exact output path, size, and any fidelity caveats.
