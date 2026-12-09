---
name: i18n-catalog-parity
description: Audit and repair multi-language i18n catalogs (JSON, YAML, i18next namespaces, Apple .xcstrings) for exact key-set parity, placeholder safety, duplicate keys, formatting compliance, and untranslated UI literals. Use when adding, renaming, migrating, or reviewing localized strings.
---

# i18n Catalog Parity

Verify that every locale file stays structurally identical to the source language and safe at runtime.

## Automated Parity Checks

Run a fast read-only Python or Node check across locale directories before trusting manual inspection:

```python
import json, pathlib, re

PLACEHOLDER_RE = re.compile(r"\{\{[^{}]+\}\}|\{[A-Za-z0-9_.]+\}|%[sdif]|%\([A-Za-z0-9_]+\)[sd]")

def flatten(obj, prefix=""):
    out = {}
    for k, v in obj.items():
        path = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            out.update(flatten(v, path))
        else:
            out[path] = v
    return out

def compare_pair(src_path, dst_path):
    src = flatten(json.loads(pathlib.Path(src_path).read_text(encoding="utf-8")))
    dst = flatten(json.loads(pathlib.Path(dst_path).read_text(encoding="utf-8")))
    missing = sorted(set(src) - set(dst))
    extra = sorted(set(dst) - set(src))
    bad_vars = []
    for key in sorted(set(src) & set(dst)):
        s_vars = sorted(PLACEHOLDER_RE.findall(str(src[key])))
        d_vars = sorted(PLACEHOLDER_RE.findall(str(dst[key])))
        if s_vars != d_vars:
            bad_vars.append((key, s_vars, d_vars))
    return {"missing": missing, "extra": extra, "placeholder_mismatches": bad_vars}
```

## Review Checklist

1. **Exact Key Parity**: Source and target namespaces must share identical leaf key sets—no missing keys falling back silently, no orphaned keys left behind after refactors.
2. **Placeholder Safety**: Variable names and counts must match identically across locales (accounting for language-specific ICU plural branches when used).
3. **No Accidental Untranslated Copies**: Flag target values identical to multi-word English sentences (excluding intentionally shared brand names, acronyms, or unit symbols).
4. **Formatting & Type Safety**: Format modified JSON/YAML with the project's formatter (`oxfmt`, `prettier`, etc.) and run typechecking when TypeScript derives typed translation keys from the English catalog.
