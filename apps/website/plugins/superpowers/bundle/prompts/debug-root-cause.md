Investigate the bug or failure below using the four-phase `systematic-debugging` workflow—do not jump straight to speculative patches.

Failure / symptoms: $ARGUMENTS

1. Reproduce reliably and capture exact error output and stack traces.
2. Trace data and control flow backward to the originating root cause.
3. Form and test a single falsifiable hypothesis before editing code.
4. Add a regression test and verify the fix with fresh test execution.
