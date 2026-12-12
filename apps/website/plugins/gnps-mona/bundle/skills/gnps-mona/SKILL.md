---
name: gnps-mona
description: Preprocess tandem mass spectrometry (MS/MS) spectra (MGF/MSP/mzML) and search public reference spectral libraries on GNPS (UCSD CCMS) and MoNA (MassBank of North America). Use when annotating unknown metabolites or natural products, filtering precursor/fragment peaks, or running cosine spectral matching against open MS/MS libraries. Skip for de novo fragmentation-tree formula prediction requiring SIRIUS.
license: MIT
---

# GNPS & MoNA Public Mass Spectrometry Libraries

Guide reproducible MS/MS spectral preprocessing and open spectral library lookups against **GNPS** (UCSD CCMS) and **MoNA** (MassBank of North America, UC Davis Fiehn Lab).

## Upstream Attribution & Data Terms

- GNPS documentation: https://ccms-ucsd.github.io/GNPSDocumentation/ (GNPS public library metadata under `CC-BY-4.0`)
- MoNA portal & REST API: https://mona.fiehnlab.ucdavis.edu/
- MassBank reference ecosystem: https://github.com/MassBank/MassBank-web
- Skill licensed under MIT.

## Core Workflows & Public APIs

1. **MS/MS Spectrum Hygiene**:
   - Inspect MGF/MSP entries for `PEPMASS` / `PrecursorMZ`, `CHARGE`, ionization mode (`POSITIVE`/`NEGATIVE`), adduct (e.g., `[M+H]+`, `[M-H]-`), and collision energy.
   - Normalize fragment intensities, remove noise peaks below relative threshold (e.g., 1%), and preserve precursor-window tolerance (typically 5–10 ppm for Orbitrap/Q-TOF).
2. **MoNA Public REST Search**:
   - Query by InChIKey, name, precursor m/z, or tags:
     `GET https://mona.fiehnlab.ucdavis.edu/rest/spectra/search?query=compound.metaData=q='name=="InChIKey" and value=="<inchikey>"'&size=10`
   - Search by precursor m/z window:
     `GET https://mona.fiehnlab.ucdavis.edu/rest/spectra/search?query=metaData=q='name=="precursor m/z" and value>=<low> and value<=<high>'&size=20`
3. **GNPS Public Spectral Access & MASST**:
   - Retrieve individual GNPS library spectra by CCMSLIB accession:
     `GET https://gnps.ucsd.edu/ProteoSAFe/SpectrumCommentServlet?SpectrumID=CCMSLIB00000001547`
   - Query public GNPS/MassIVE datasets via MASST or Fast MASST web services when checking biological sample occurrence.
   - Submitting cloud Classical/Feature-Based Molecular Networking jobs on GNPS2 requires an optional user account.

## Reporting Standards

- Report precursor mass error (ppm), matched peak count, cosine or modified-cosine score, adduct assumption, and MSI (Metabolomics Standards Initiative) confidence level (Level 2 for library match; never overstate as Level 1 without authentic standard).
