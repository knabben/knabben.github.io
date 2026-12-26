+++
title = "DevLab Theme v1.4"
description = "An open edition stage for Downloads, persistent table of contents in wide reading mode, and cleaner documentation cards."
date = 2026-11-29

[taxonomies]
tags = ["release", "downloads", "reader", "documentation"]
authors = ["ripetitor"]

[extra]
release = "v1.4"
+++

DevLab v1.4 redesigns the `downloads.html` layout around an unboxed edition
showcase stage, keeps desktop heading navigation visible in wide reading mode,
and trims unnecessary badges and decorative icons across cards and section
overviews. The minimum Zola version remains `0.23.6`.

## Open edition stage for Downloads

The Downloads page now uses a single `downloads.html` template driven by
`[[edition]]` tables in `data/downloads.toml`:

- **Centered edition switcher:** When multiple `[[edition]]` blocks exist, a
  centered tab bar switches between editions at the top of the page. Deep
  links accept `#<id>`, `?edition=<id>`, `?de=<id>`, and `?arch=<id>`.
  The linked edition is ready before the deferred controls load.
- **Preview and desktop environment dock:** Each edition pairs a `16:10`
  preview on the left (supporting `image` and optional `image_dark`) with its
  heading, Markdown description, variant notes, and download control centered
  vertically on the right. Declaring two or more `[[edition.de]]` spins places
  a pill dock centered beneath the preview image on desktop and puts the download
  control ahead of the preview on mobile. Previews load when their variant is shown.
- **In-menu architecture tabs:** When an edition or desktop spin defines two
  or more `[[edition.arch]]` or `[[edition.de.arch]]` targets, a compact tab
  strip inside the open `Download` menu switches architectures and updates the
  active description note without crowding the main stage. Single-DE and
  single-architecture configurations omit unnecessary one-tab switchers.
- **No-JavaScript and print fallback:** Edition and desktop links remain usable
  without JavaScript, and the native download menu lists every architecture.
  The print stylesheet includes all variants and download links.

Legacy multi-template downloads have been consolidated into this single model:
`downloads-hub.html`, `downloads-product.html`, `[[product]]`, and
`[verification]` are removed. Put checksum or signature links directly inside
`[[edition.links]]` (or an architecture's `links` array), and omit `title`,
`eyebrow`, `description`, and `intro` at the root of `data/downloads.toml` to
open straight into the stage while retaining a visually hidden `<h1>`. See the
[Downloads guide](@/docs/guides/downloads.md) and
[Downloads data reference](@/docs/reference/downloads.md) for the complete
schema.

## Persistent table of contents in wide reading mode

Wide reading mode (`reader_width = "wide"` and the heading width toggle button)
in Documentation and Reader pages now keeps the sticky right-hand "On this
page" sidebar visible on desktop viewports (`1181px` and wider) alongside the
expanded reading column (`82rem` in Docs, `72rem` in Reader). The navigation
side rails narrow slightly on intermediate desktop widths so the wider article
body fits comfortably without dropping desktop outline navigation.

## Cleaner cards and documentation defaults

Card grids and section overviews in the theme demonstration now favor plain
titles, short descriptions, and automatic link arrows instead of stacked
eyebrows, kickers, status tags, and decorative section icons. The underlying
`icon`, `tag`, `tag_tone`, and front-matter `[extra] icon` options on
[Cards](@/docs/reference/components/cards.md) remain supported when a grid
explicitly needs them.

## Upgrade an existing site

Follow the [installation guide](@/docs/getting-started/installation.md) to pin
the theme to `v1.4` and rebuild. Sites upgrading `downloads-hub.html`,
`downloads-product.html`, or earlier `data/downloads.toml` files should switch
to `template = "downloads.html"` and rewrite their download entries using
`[[edition]]` tables; DevLab's build-time validator fails early with explicit
messages if legacy `[[product]]` or `[verification]` blocks remain.

[Download DevLab v1.4](@/downloads/_index.md)
