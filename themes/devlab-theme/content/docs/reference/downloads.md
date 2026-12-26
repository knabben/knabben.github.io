+++
title = "Downloads data"
description = "Unified schema, labels, under-preview desktop pills, in-menu architecture groups, and build-time validation for downloads.html."
weight = 6
updated = 2026-11-29
+++

The `downloads.html` template reads release data from the TOML file named by `extra.data` in the section (or page) front matter. It does not read global `config.extra.downloads`. Start with the [Downloads guide](@/docs/guides/downloads.md) for copy-ready examples.

| Template | Content | Required front matter |
| --- | --- | --- |
| `downloads.html` | Section (`_index.md`) or regular page | `title`, `extra.data` |

## Root fields

Keep root scalar keys above any `[labels]` or `[[edition]]` tables in TOML.

| Field | Default | Meaning |
| --- | --- | --- |
| `title` | Omitted | Optional visible `<h1>` header above the editions. When omitted (along with `eyebrow`, `description`, and `intro`), the page renders an accessible visually hidden `<h1>` from front matter and begins directly with the switcher or first edition. |
| `eyebrow` | Omitted | Short uppercase label above the optional header. |
| `description` | Omitted | Lead paragraph in the optional header. |
| `intro` | Omitted | Markdown block below the optional header lead. |
| `edition` | Required (at least one) | Ordered array of `[[edition]]` showcase sections. |
| `labels` | Active language catalog | Per-file overrides for interface strings. |

## Editions (`[[edition]]`)

Each `[[edition]]` renders a two-column stage. With multiple editions, links above the stage point to each edition's fragment. The default or linked edition is visible on arrival, and the links work with JavaScript disabled.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Unique non-empty slug without whitespace; used as `#<id>` anchor and `?edition=<id>` deep-link target. |
| `title` | Yes | Large edition heading (`<h2>`) and `{title}` placeholder value for the button label. |
| `tab_label` | No | Short pill label in the top edition switcher (defaults to `title`). |
| `description` | No | Markdown copy rendered top-right beside the preview. Supports multiple paragraphs, emphasis, inline code, and links. |
| `status` | No | `ready` (default), `development`, or `planned`. Controls the disabled fallback label (`Unavailable`, `In development`, or `Planned`) when an edition or variant has zero published URLs. |
| `button_label` | No | Custom dropdown button text, overriding `labels.download_edition`. |
| `unavailable_label` | No | Custom disabled-button label when no links have a URL. |
| `de_label` | No | Overrides `labels.desktop` as the accessible `aria-label` on the under-preview `[[edition.de]]` pill bar. |
| `arch_label` | No | Overrides `labels.arch` as the accessible `aria-label` on the in-menu architecture pill bar. |
| `image`, `image_dark` | No | Optional preview image path (`16:10` cover crop) shown in the left column. Adding `image_dark` swaps the asset in dark mode. Omitting `image` uses a compact centered layout unless `[[edition.de]]` entries supply images. |
| `image_alt` | No | Alt text for the preview image (defaults to `""`). |
| `links` | Conditional | Direct list of `[[edition.links]]` entries for the dropdown menu. Cannot be combined with `[[edition.arch]]` or `[[edition.de]]` on the same edition. |
| `arch` | Conditional | List of `[[edition.arch]]` architecture variants rendered as interactive tabs inside the download dropdown menu. Cannot be combined with direct `links` or `[[edition.de]]`. |
| `de` | Conditional | List of `[[edition.de]]` desktop or spin variants rendered as a pill dock beneath the preview image, pairing each variant with its own links or nested `[[edition.de.arch]]` menu tabs. Cannot be combined with top-level `links` or `arch`. |

## Download links (`links`)

Each link item inside an edition, DE, or architecture dropdown accepts these fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `label` | Yes | Primary visible row text (for example `Direct ISO`, `SourceForge`, `Magnet`, `Torrent`, `Checksum`, `Signature`). |
| `url` | No | Target URL resolved through `devlab.route_url` (`https://`, `http://`, `magnet:`, local paths under `base_url`, or `@/` content routes). If omitted, or when `demo = true`, the item renders as disabled with a status note. Supplying an empty string fails the build. |
| `meta`, `variant` | No | Optional monospace chip aligned to the right side of the menu item (for example `2.4 GB`, `tar.gz`, `SHA256`). Falls back to `variant` when `meta` is omitted. |
| `status` | No | `ready` (default), `development`, or `planned`; controls the disabled state label when `url` is omitted. |
| `demo` | No | Set `true` to keep a link disabled as an example (`labels.demo`). Defaults to `false`. |
| `version` | No | Optional release tag metadata used by release-automation scripts. |

When an active edition, DE, or architecture has one or more enabled links, its button opens the dropdown menu. When zero links are enabled, a disabled button displays the availability status without exposing an empty menu.

## Desktop variants (`[[edition.de]]`)

When two or more `[[edition.de]]` entries are present, DevLab renders desktop environment links beneath the preview on large screens and above the download button on small screens. A single `[[edition.de]]` entry uses its media, description note, and download control without showing a one-tab switcher. Previews load lazily. Local JPEG, PNG, and WebP images wider than 480 pixels also get smaller variants for narrow displays.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Unique non-empty identifier without whitespace within the edition; also accepted by `?de=<id>` URL parameters. |
| `label` | Yes | Pill tab label rendered directly beneath the preview image (for example `KDE Plasma`, `GNOME`, `LXQt`, `Server`). |
| `description` | No | Short plain-text note shown beneath the edition description in the right column when this desktop variant is active. |
| `image`, `image_dark`, `image_alt` | No | Optional per-variant `16:10` preview override displayed in the left column above the DE pill dock (falls back to edition `image` when omitted). |
| `status` | No | Fallback disabled-button status when `links` are empty or unpublished (`ready`, `development`, or `planned`). |
| `links` | Conditional | Direct download links for this desktop variant. Cannot be combined with nested `[[edition.de.arch]]`. |
| `arch` | Conditional | Nested architecture list shown inside the download dropdown menu, using the same schema as `[[edition.arch]]`. |

Switching desktop variants preserves the previously selected architecture ID (`?arch=` or clicked tab) whenever the new desktop variant also provides that architecture.

## Architecture variants (`[[edition.arch]]` and `[[edition.de.arch]]`)

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Unique non-empty identifier without whitespace within its parent edition or DE; also accepted by `?arch=<id>` URL parameters. |
| `label` | Yes | Compact architecture tab label inside the open dropdown menu (for example `x86_64`, `znver1`, `aarch64`). |
| `description` | No | Short plain-text note shown below the edition description in the right column for the active architecture (with deduplicated notes visible when JavaScript is disabled). |
| `status` | No | Fallback disabled-button status when that architecture has no links (`ready`, `development`, or `planned`). |
| `links` | No | Array of link tables with the same fields as `[[edition.links]]`. |

With JavaScript enabled and two or more architectures declared, a tab strip switches between architectures inside the menu. When only one architecture exists, when JavaScript is disabled, or when printing, every architecture group renders beneath its monospace heading so all links stay directly accessible.

## Deep links and query parameters

- `#<edition.id>` scrolls directly to that edition section and activates its tab.
- `?edition=<id>` preselects that edition section on load.
- `?de=<de.id>` preselects the matching desktop variant across editions that declare that DE ID.
- `?arch=<arch.id>` preselects the matching architecture tab inside editions or desktop variants that declare that architecture ID.

## Labels (`[labels]`)

Data-file `[labels]` override keys from `data/i18n/<lang>.toml` (`[downloads]`) and `theme.toml` defaults (`extra.devlab.i18n.translations.<lang>.downloads`).

| Key | English default |
| --- | --- |
| `download_edition` | `Download {title}` |
| `download`, `downloads` | `Download`; `Downloads` |
| `unavailable`, `planned`, `ready`, `development`, `demo` | `Not published`; `Planned`; `Available`; `In development`; `Example` |
| `desktop`, `arch`, `channels` | `Desktop environment`; `Architecture`; `Release channels` |

Preserve `{title}` in `download_edition` when you want the edition title inserted automatically, or override per edition using `edition.button_label`.

## Validation

At build time, DevLab stops the Zola build with an explicit error when:

- `extra.data` is missing or empty.
- Legacy `mode`, `[[product]]`, or `[verification]` blocks remain in the data file instead of `[[edition]]` and link items.
- No `[[edition]]` entries are present, an edition is missing `id` or `title`, `id` contains whitespace, or duplicate edition IDs exist.
- An edition mixes top-level `links`, `[[edition.arch]]`, or `[[edition.de]]`, or uses an invalid `status`.
- Any `[[edition.de]]` entry misses `id` or `label`, contains whitespace in `id`, duplicates a sibling `id`, mixes direct `links` with `arch`, or uses an invalid `status`.
- Any `arch` entry misses `id` or `label`, contains whitespace in `id`, duplicates a sibling `id` in the same edition or DE, or uses an invalid `status`.
- Any link misses a non-empty `label`, has an empty `url = ""` string, or uses an invalid `status`.
