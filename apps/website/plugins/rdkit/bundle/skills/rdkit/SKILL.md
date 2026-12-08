---
name: rdkit
description: Perform local cheminformatics analyses using the open-source RDKit Python library, including SMILES/SDF parsing, sanitization, Lipinski and QED descriptors, Morgan fingerprint Tanimoto similarity, SMARTS substructure matching, PAINS filtering, and ETKDG 3D conformer generation. Use when computing molecular properties or manipulating structures locally in Python. Skip when querying external chemical databases.
license: MIT
---

# RDKit Local Cheminformatics

Guide reproducible Python scripts built on the official open-source RDKit library (`https://github.com/rdkit/rdkit`, `BSD-3-Clause`).

## Upstream Attribution & License

- Official repository & docs: https://github.com/rdkit/rdkit · https://www.rdkit.org/docs/
- RDKit source is `BSD-3-Clause`; skill pattern informed by MIT-licensed `K-Dense-AI/scientific-agent-skills`; skill licensed under MIT.

## Recommended Modern RDKit Patterns

1. **Parsing & Validation**:
   - Always check `mol = Chem.MolFromSmiles(smi)` for `None` before computing descriptors or fingerprints.
   - Standardize mixtures/salts with `rdkit.Chem.MolStandardize.rdMolStandardize.LargestFragmentChooser` when computing drug-likeness.
2. **Physicochemical & Drug-Likeness Descriptors**:
   - Use `Descriptors.MolWt`, `Crippen.MolLogP`, `rdMolDescriptors.CalcTPSA`, `Lipinski.NumHDonors`, `Lipinski.NumHAcceptors`, `Lipinski.NumRotatableBonds`, and `QED.qed(mol)`.
3. **Morgan Fingerprints & Similarity**:
   - Prefer the modern generator API (`rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=2048).GetFingerprint(mol)`) over deprecated `GetMorganFingerprintAsBitVect`.
   - Compute pairwise or bulk similarity with `DataStructs.TanimotoSimilarity` or `DataStructs.BulkTanimotoSimilarity`.
4. **SMARTS Substructure & PAINS Filtering**:
   - Compile SMARTS once via `Chem.MolFromSmarts(pattern)` and check `mol.HasSubstructMatch(query)`.
   - Apply PAINS/Brenk filters using `FilterCatalog.FilterCatalog(FilterCatalogParams.FilterCatalogs.PAINS)`.
5. **3D Conformers**:
   - Add hydrogens (`Chem.AddHs(mol)`), embed with `AllChem.EmbedMolecule(mol, AllChem.ETKDGv3())`, and optimize with `AllChem.MMFFOptimizeMolecule(mol)`.

## Environment Note

- Requires a local Python environment with `rdkit` installed (`pip install rdkit` or `conda install -c conda-forge rdkit`). No cloud login is needed.
