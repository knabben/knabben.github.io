+++
title = "DevLab Theme v1.3.1"
description = "A roomier wide reading mode and more legible Mermaid diagrams."
date = 2026-11-27

[taxonomies]
tags = ["release", "reader", "documentation"]
authors = ["ripetitor"]

[extra]
release = "v1.3.1"
+++

DevLab v1.3.1 makes more space for articles and improves Mermaid rendering in
documentation and books. It supports Zola 0.23.6 or newer.

- Wide reading mode moves the right-hand table of contents into a disclosure
  above the article. The new width icon has a consistent accessible name, and
  the button indicates when wide mode is active.
- Mermaid diagrams preserve relationships after blank lines in their source.
  Labels stay readable as the viewport narrows, and diagrams that overflow can
  be scrolled horizontally with a keyboard.

Pin your site to `v1.3.1` and rebuild. [Installation and upgrade instructions](@/docs/getting-started/installation.md)

[Download DevLab v1.3.1](@/downloads/_index.md)
