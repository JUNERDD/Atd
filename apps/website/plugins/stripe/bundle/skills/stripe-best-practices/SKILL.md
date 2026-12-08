---
name: stripe-best-practices
description: Apply official Stripe architecture, environment isolation, payment API selection, Connect, billing, tax, and security practices when planning, implementing, migrating, or reviewing Stripe integrations.
license: MIT
---

# Stripe Integration Best Practices

Adapted from [stripe/ai](https://github.com/stripe/ai) (MIT License, Copyright (c) 2024–2025 Stripe).

## Environment and Key Hygiene

- Use isolated Stripe sandboxes rather than the legacy shared test mode for new development and CI environments so settings and test data remain decoupled from live mode.
- Prefer restricted API keys (`rk_`) scoped to the minimum required resources over full secret keys (`sk_`), and never embed secret keys in client-side code or version control.
- Verify webhook signatures using the raw request payload and endpoint signing secret before processing asynchronous payment events.

## Choosing the Right Payment Surface

- **One-time and recurring checkout**: Prefer Checkout Sessions or the Payment Element backed by PaymentIntents and SetupIntents rather than deprecated Charges or Sources APIs.
- **Subscriptions and usage billing**: Model offerings with Products and Prices, attach Billing Alerts or Meters for usage-based pricing, and reconcile subscription state via webhooks rather than synchronous redirects alone.
- **Multi-party marketplaces**: Use Stripe Connect with Accounts v2 and explicit controller properties so fee collection, loss liability, and dashboard access match the platform business model.
- **Tax compliance**: Enable Stripe Tax (`automatic_tax`) with accurate product tax codes when collecting sales tax, VAT, or GST across jurisdictions.

## Safe Live-Account Operations

- Inspect customers, invoices, prices, and payment links with read calls first before creating or modifying billing objects.
- Treat refunds, subscription cancellations, and price changes as high-impact writes: summarize the target ID, currency, amount, and customer before requesting confirmation.
