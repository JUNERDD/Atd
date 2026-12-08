---
name: ucsc-genome-browser
description: Query the public UCSC Genome Browser Web REST API for reference genome DNA sequences, annotation tracks (genes, repeats, regulatory tracks), and vertebrate conservation scores (phyloP, phastCons) across assemblies. Use when extracting reference DNA slices or genomic track data over intervals. Skip for local UCSC binary tools or variant pathogenicity curation.
license: MIT
---

# UCSC Genome Browser Public Web REST API

Use the official UC Santa Cruz Genomics Institute public Web REST API (`https://api.genome.ucsc.edu/`) to retrieve reference DNA sequences, genomic annotation tracks, and evolutionary conservation scores.

## Upstream Attribution & Licensing Boundary

- Official API docs: https://genome.ucsc.edu/goldenPath/help/api.html
- **Strict Boundary**: This MIT skill calls the free public UCSC Web REST API only and bundles **no** UCSC binaries or local mirror components (which carry separate commercial licensing terms).

## Core Endpoints

1. **Reference DNA Sequence (0-based half-open `[start, end)`)**:
   - `GET https://api.genome.ucsc.edu/getData/sequence?genome=hg38;chrom=chr7;start=140753300;end=140753360`
2. **Track Data Over an Interval**:
   - `GET https://api.genome.ucsc.edu/getData/track?genome=hg38;track=knownGene;chrom=chr17;start=7668400;end=7687550`
   - Conservation wiggle tracks (e.g., `phyloP100way`, `phastCons100way`):
     `GET https://api.genome.ucsc.edu/getData/track?genome=hg38;track=phyloP100way;chrom=chr7;start=140753330;end=140753340`
3. **List Genomes & Tracks**:
   - `GET https://api.genome.ucsc.edu/list/ucscGenomes`
   - `GET https://api.genome.ucsc.edu/list/tracks?genome=hg38`

## Coordinate Discipline

- UCSC API coordinates are **0-based, half-open** (`start` inclusive, `end` exclusive), unlike 1-based VCF/HGVS coordinates—always convert explicitly when bridging from VCF positions and state the assembly (`hg38`, `hg19`, `mm39`).
