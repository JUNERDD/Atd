---
name: pptx-toolkit
description: Inspect, edit, and generate PowerPoint (.pptx) slide decks programmatically using python-pptx with disciplined visual hierarchy, grid spacing, charts/tables, and text-overflow checks. Use when summarizing decks, updating slides, or building presentations.
---

# PPTX Toolkit (Open-Source Workflow)

Extract content from existing slide decks and generate clean, presentation-ready `.pptx` files with `python-pptx`.

## Preflight & Inspection

```python
from pptx import Presentation

prs = Presentation("deck.pptx")
print(f"Slides: {len(prs.slides)} | Size: {prs.slide_width.inches:.2f}x{prs.slide_height.inches:.2f} in")
for idx, slide in enumerate(prs.slides, start=1):
    texts = [sh.text.strip().replace("\n", " / ") for sh in slide.shapes if sh.has_text_frame and sh.text.strip()]
    notes = slide.notes_slide.notes_text_frame.text.strip() if slide.has_notes_slide else ""
    print(f"Slide {idx}: {' | '.join(texts[:4])}")
    if notes:
        print(f"  Notes: {notes[:120]}")
```

## Slide Design & Authoring Discipline

1. **Use widescreen 16:9 canvas** (`Inches(13.333)` × `Inches(7.5)`) unless adapting an existing 4:3 corporate template.
2. **One primary idea per slide**: Keep body copy scannable (max 3–5 concise bullets or a structured 2-column layout). Place detailed commentary in `slide.notes_slide.notes_text_frame`.
3. **Typography scale & contrast**:
   - Slide title: 26–32 pt bold; section kicker: 11–13 pt uppercase muted; body text: 15–18 pt; footnotes/sources: 10–12 pt.
   - Maintain >= 4.5:1 text contrast on every slide background and card fill.
4. **Prevent overlaps & clipping**:
   - Reserve consistent outer margins (`0.65"` left/right, `0.55"` top/bottom) and explicit gutters (`0.3"`–`0.4"` between columns).
   - Enable `text_frame.word_wrap = True` on every text box.
   - Estimate line count against box height and font size; shorten copy or split across slides before text overflows its frame.
5. **Tables & native charts**: Prefer native `slide.shapes.add_table(...)` and `slide.shapes.add_chart(...)` over pasted low-resolution screenshots so decks remain editable in PowerPoint and Keynote.

## Verification Checklist

- Reload the output `.pptx` with `Presentation(out_path)` and verify slide count, non-empty titles, and zero out-of-bounds shapes (`left + width <= slide_width`, `top + height <= slide_height`).
- If LibreOffice (`soffice`) and `pdftoppm` are available, render slide thumbnails to visually confirm spacing and wrapping before final delivery.
