# Security

## Report a vulnerability

Do not open a public issue for a security problem. Use one of these ways:

- GitHub: the "Report a vulnerability" button on the Security tab of this
  repository (private vulnerability reporting).
- Email: security@zettelblock.app.

Include the Zettelblock version, your operating system, the steps to reproduce
the problem, and its effect. I aim to reply within 7 days.

## What happens next

1. I confirm the problem and assess it.
2. I fix a confirmed problem in a new release, and credit you in the release
   notes if you want.
3. When a vulnerability is actively exploited, or a severe incident affects the
   security of Zettelblock, I report it through the ENISA Single Reporting
   Platform, as Article 14 of the EU Cyber Resilience Act requires.

Please give me 90 days to release a fix before you publish details.

## Supported versions

Only the latest release gets security fixes.

## Scope

Zettelblock goes online only to check for and download updates, as set in its
settings, and to load web images that a document links to. AI agents control it
only through a local connection on the same computer (the zblock program).
Problems in the web view of the operating system go to its maker: Microsoft for
Edge WebView2 (<https://msrc.microsoft.com>), Apple for WKWebView, and the
WebKitGTK project for WebKitGTK.
