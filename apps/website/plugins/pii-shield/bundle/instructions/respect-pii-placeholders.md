Respect placeholders inserted by PII Shield (`[redacted: email]`, `[redacted: phone]`, `[redacted: card]`, `[redacted: ssn]`, `[redacted: iban]`).

- Treat each placeholder as masked personal data, never as a literal value to write into code, configs, SQL updates, or external requests.
- Do not ask the user to bypass PII Shield or paste unredacted personal identifiers unless strictly required to complete a local edit they control.
- When analyzing tables, logs, or transcripts, refer to records by non-personal IDs (row index, invoice ID, ticket ID) rather than attempting to reconstruct masked fields.
