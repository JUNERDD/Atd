Run a strict pre-completion verification pass following the `verification-before-completion` skill.

Scope to verify: $ARGUMENTS

1. Identify every build, lint, typecheck, and test command that proves the claimed change works.
2. Execute each command fresh now and inspect the full output and exit code.
3. Report only directly observed results—never extrapolate from earlier runs or partial checks.
