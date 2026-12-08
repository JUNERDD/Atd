---
name: stripe-payments-architecture
description: Design end-to-end payment, subscription, and marketplace workflows on Stripe by aligning business models, checkout flows, webhook state machines, and reconciliation steps before writing integration code.
license: MIT
---

# Stripe Payments Architecture

Adapted from [stripe/ai](https://github.com/stripe/ai) (MIT License, Copyright (c) 2024–2025 Stripe).

## Scoping an Integration

1. Identify the revenue model: one-time purchases, fixed subscriptions, seat or metered billing, or multi-party payouts via Connect.
2. Map each payment lifecycle transition (`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`) to idempotent backend handlers.
3. Pass explicit idempotency keys on mutating payment requests so network retries never create duplicate charges or invoices.

## Operational Verification

- Validate currency minor units (for example, cents for USD vs zero-decimal currencies such as JPY) before constructing totals.
- Confirm tax, coupon, and proration behavior in an isolated sandbox before promoting product and price IDs to production.
- Keep fulfillment decoupled from client redirect pages; always grant access only after verified server-side webhook delivery.
