+++
title = "Downloads"
description = "Publish open edition showcase sections with under-preview desktop variant pills and dropdown download menus with in-menu architecture switching."
weight = 8
updated = 2026-11-29
+++

The `downloads.html` template presents each edition on a wide, open two-column stage: a large `16:10` preview (and optional desktop environment pills beneath it) on the left, and the edition title, description, optional variant notes, and a single primary download dropdown button vertically balanced on the right. When multiple editions are declared, a centered switcher bar appears above the stage. Every edition, variant, and download link lives explicitly in a TOML file selected by `extra.data`.

## Create the page

Create `content/downloads/_index.md`:

```toml
+++
title = "Downloads"
description = "Choose an edition for your system."
template = "downloads.html"

[extra]
data = "data/downloads.toml"
+++
```

Then create `data/downloads.toml`:

```toml
[[edition]]
id = "desktop"
title = "Desktop Edition"
status = "planned"
description = """
A ready-to-use desktop distribution with tuned defaults and graphical installer support.
"""

[[edition.links]]
label = "Direct ISO"
meta = "x86_64"
status = "planned"

[[edition.links]]
label = "Torrent"
status = "planned"
```

This is a complete unpublished starting point: no placeholder URL is required. Without URLs, the edition shows a disabled status button (`Planned` or `Not published`) rather than broken links. Once any link in `[[edition.links]]` has a `url`, the primary dropdown button becomes interactive and works both with and without JavaScript.

Add `{ name = "Downloads", path = "/downloads/" }` to `[extra.devlab.navigation].links` in `zola.toml` when you are ready to link the page from the header and mobile menu.

## Publish download links and previews

Add your release URLs, optional metadata chips (`meta`), checksum or signature items directly in the link list, and a `16:10` preview screenshot:

```toml
[[edition]]
id = "desktop"
tab_label = "Desktop"
title = "Desktop Edition"
image = "/images/desktop-preview.webp"
image_alt = "Desktop Edition installer preview"
description = """
Our flagship desktop release for laptops and workstations.

Read the installation guide before writing the image to USB.
"""

[[edition.links]]
label = "Direct ISO"
url = "https://mirror.example.org/desktop-26.11-x86_64.iso"
meta = "2.4 GB"

[[edition.links]]
label = "Torrent"
url = "https://mirror.example.org/desktop-26.11-x86_64.iso.torrent"

[[edition.links]]
label = "Checksum"
url = "https://mirror.example.org/desktop-26.11-x86_64.iso.sha256"
meta = "SHA256"

[[edition.links]]
label = "Signature"
url = "https://mirror.example.org/desktop-26.11-x86_64.iso.sig"
meta = "GPG"
```

Links use DevLab's route resolver: local paths include any configured `base_url` subpath, `@/` links resolve internal Zola pages or sections, and `https://` or `magnet:` URLs stay unchanged. Omit `url` or set `demo = true` on an entry to keep it listed in the dropdown menu in a disabled state.

Provide `image_dark` alongside `image` when a preview should swap artwork automatically between light and dark color schemes. Omit `image` for a compact single-column layout without an empty image frame.

## Group multiple architectures inside the dropdown menu

When an edition provides separate links per CPU architecture or target platform, replace `[[edition.links]]` with `[[edition.arch]]` blocks:

```toml
[[edition]]
id = "server"
title = "Server Edition"
description = "Minimal image for servers and cloud instances."

[[edition.arch]]
id = "x86_64"
label = "x86_64"
description = "Standard 64-bit Intel and AMD processors."
links = [
  { label = "Direct ISO", url = "https://mirror.example.org/server-x86_64.iso", meta = "ISO" },
  { label = "Checksum", url = "https://mirror.example.org/server-x86_64.iso.sha256", meta = "SHA256" },
]

[[edition.arch]]
id = "aarch64"
label = "aarch64"
description = "64-bit ARM servers and single-board computers."
links = [
  { label = "Direct image", url = "https://mirror.example.org/server-aarch64.img.xz", meta = "IMG" },
]
```

With JavaScript enabled, when two or more architectures are declared, a compact architecture pill strip renders inside the open `Download <Edition>` dropdown menu and displays the selected architecture note beneath the main description in the right column. A single architecture entry skips the switcher strip and shows its architecture heading above the link list. Without JavaScript (or when printing), all architecture groups remain accessible inside the menu beneath their architecture headings.

## Offer desktop environment spins and nested architectures

When an edition ships multiple desktop environments (or spins such as `KDE Plasma`, `GNOME`, `LXQt`, and `Server`), add `[[edition.de]]` blocks instead of `[[edition.links]]` or `[[edition.arch]]`. Each `[[edition.de]]` entry renders as a pill in the dock directly beneath the preview image (without extra heading chrome) and can define its own preview `image`, description note, and either direct `links` or nested `[[edition.de.arch]]` variants inside the dropdown menu:

```toml
[[edition]]
id = "workstation"
tab_label = "Workstation"
title = "Workstation Edition"
image = "/images/plasma-preview.webp"
description = "Choose a desktop environment and target CPU architecture."

[[edition.de]]
id = "plasma"
label = "KDE Plasma"
image = "/images/plasma-preview.webp"

[[edition.de.arch]]
id = "x86_64"
label = "x86_64"
description = "Standard 64-bit PC build with KDE Plasma desktop."
links = [
  { label = "Direct ISO", url = "https://mirror.example.org/plasma-x86_64.iso", meta = "ISO" },
]

[[edition.de.arch]]
id = "aarch64"
label = "aarch64"
description = "64-bit ARM build for UEFI boards."
links = [
  { label = "Direct ISO", url = "https://mirror.example.org/plasma-aarch64.iso", meta = "ISO" },
]

[[edition.de]]
id = "server"
label = "Server (CLI)"
image = "/images/server-preview.svg"
description = "Headless server environment without a graphical session."
links = [
  { label = "Minimal ISO", url = "https://mirror.example.org/server.iso", meta = "ISO" },
]
```

Switcher bars only appear when at least two options exist: multiple `[[edition]]` blocks show the top edition switcher, two or more `[[edition.de]]` blocks show the under-preview pill dock, and two or more `arch` blocks show architecture tabs inside the dropdown menu.

## Optional header, Markdown body, and localization

- Omit `title`, `eyebrow`, `description`, and `intro` at the top of `data/downloads.toml` to start directly with the edition switcher and showcase stage while keeping an accessible screen-reader heading from the section front matter.
- Add `title`, `eyebrow`, `description`, or `intro` only when you need a visible page header above the editions.
- Add Markdown below the front matter in `_index.md` for extra notes or USB imaging instructions beneath the editions.
- Override built-in labels (such as `download_edition = "Get {title}"`, `desktop = "Spin"`, or per-edition `de_label` / `arch_label` for assistive labels) under `[labels]` in the TOML file or globally in `data/i18n/<lang>.toml` under `[downloads]`. Link directly to any edition or variant with `#<id>`, `?edition=<id>`, `?de=<de.id>`, or `?arch=<arch.id>`.

See the [Downloads data reference](@/docs/reference/downloads.md) for every field, default, and validation rule.
