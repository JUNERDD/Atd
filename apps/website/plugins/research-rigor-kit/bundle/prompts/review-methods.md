Conduct a structured methodology and validity review of the target manuscript, benchmark, or experimental protocol: $ARGUMENTS

1. Delegate to the `methodology-reviewer` subagent when available (or apply the full methodology review rubric directly).
2. Evaluate:
   - **Study design & baselines**: control groups, blinding/randomization, strong vs strawman baselines, and ablation coverage
   - **Data & leakage**: sampling bias, train/validation/test contamination, survivorship bias, missingness handling
   - **Statistics & reporting**: sample size / power, confidence intervals and variance across seeds, multiple-comparison corrections, effect size vs p-value conflation
   - **External validity**: mismatch between experimental proxy and claimed real-world generalization
3. Group findings by severity (**Critical Threat**, **Moderate Weakness**, **Minor Clarification**) with concrete, testable remediation steps.
