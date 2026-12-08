---
name: email-best-practices
description: Apply email deliverability, domain authentication (SPF, DKIM, DMARC), compliance, bounce handling, webhook verification, and accessibility standards when designing or troubleshooting email workflows.
license: MIT
---

# Email Deliverability and Best Practices

Adapted from [resend/resend-skills](https://github.com/resend/resend-skills) (MIT License, Copyright (c) 2026 Resend).

## Domain and Sender Hygiene

- Separate transactional traffic (password resets, receipts, security alerts) from marketing or broadcast traffic using dedicated sending subdomains so promotional engagement never degrades critical deliverability.
- Verify SPF, DKIM, and DMARC records on every sending domain before moving to production traffic.
- Monitor bounce and complaint rates continuously; suppress hard bounces and spam complaints immediately rather than retrying them.

## Compliance and Reliability

- Include clear one-click unsubscribe headers (`List-Unsubscribe` and `List-Unsubscribe-Post`) on all non-transactional campaigns to satisfy Gmail, Yahoo, CAN-SPAM, GDPR, and CASL requirements.
- Verify webhook signatures for delivery, bounce, and complaint events, and use idempotency keys on send requests to prevent duplicate emails during retries.
- Provide both clean HTML and readable plain-text fallback content, semantic headings, sufficient contrast, and descriptive alt text for images.
