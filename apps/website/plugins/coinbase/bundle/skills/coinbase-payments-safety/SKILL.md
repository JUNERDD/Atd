---
name: coinbase-payments-safety
description: Enforce spend limits, destination verification, and error-recovery discipline when reviewing or executing USDC payments and x402 protocol settlement flows with Coinbase.
license: MIT
---

# Coinbase Payments Safety

Adapted from [coinbase/agents](https://github.com/coinbase/agents) (MIT License, Copyright (c) 2026 Coinbase, Inc.).

## Pre-Execution Checklist

1. Verify the merchant or counterparty endpoint and check whether the quoted price, currency (such as USDC), and network match the user's request.
2. Check remaining account balance and any active per-transaction or daily spend caps before initiating payment.
3. Require fresh confirmation if quoted amounts, recipients, or network fees change between inspection and execution.

## Handling Failures Safely

- On rate limits or temporary provider errors, wait briefly and inspect status before taking further action.
- If a write fails or returns an ambiguous response, report the exact status and stop rather than switching accounts or issuing duplicate transfers.
