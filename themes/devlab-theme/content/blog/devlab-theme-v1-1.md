+++
title = "DevLab Theme v1.1"
description = "A redesigned blog, a compact language menu, and clearer navigation across the theme."
date = 2026-11-15

[taxonomies]
tags = ["release", "blog", "i18n"]
authors = ["ripetitor"]

[extra]
release = "v1.1"
+++

DevLab v1.1 redesigns the blog archive and article layout. It also updates the
language switcher and makes navigation cards easier to use. The minimum Zola
version remains 0.23.6.

## Blog

- The latest article spans the first page of the blog grid. Other articles use
  equal-width cards, and the archive uses arrow buttons with accessible labels.
- Article topics expand below the post. Sections with feeds enabled show a
  compact RSS link on the right below the breadcrumbs.
- The desktop table of contents stays beside the article footer as you scroll.
  On narrow screens it opens inline above the article.
- The article cards and the links to newer and older posts highlight their full
  area on hover.

## Language menu and documentation

- Translations are available in a compact dropdown sized to its labels. The
  links work without JavaScript.
- Documentation cards and previous and next links highlight their full area.
  The active page is easier to spot in the sidebar and mobile menu.

## Upgrade an existing site

Follow the [installation guide](@/docs/getting-started/installation.md) to pin
the theme to `v1.1` and rebuild. Existing blog sections keep using their source
files and routes. If your site overrides blog templates or styles, review how
those overrides fit the new archive and article layouts.

[Download DevLab v1.1](@/downloads/_index.md)
