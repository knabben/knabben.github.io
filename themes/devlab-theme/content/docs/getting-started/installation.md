+++
title = "Install and update"
description = "Add DevLab to an existing Zola site and choose which release it uses."
weight = 2
updated = 2026-11-29
+++

If you're starting a new site, follow [Build your first site](@/docs/getting-started/quick-start.md).
This page is for an existing Zola site or a site you manage with Git.

## Add DevLab to a Zola site

Install Zola **0.23.6 or newer**. Download DevLab v1.4 or pick another version
from the tags. Extract the archive as `themes/devlab-theme` in your site. Check
that `theme.toml` is directly inside that folder.
[DevLab v1.4 (ZIP)](https://codeberg.org/RiPetitor/devlab-theme/archive/v1.4.zip) ·
[Codeberg tags](https://codeberg.org/RiPetitor/devlab-theme/tags)

Add or update these keys near the top of your site's `zola.toml`, above the
first table heading in brackets.

```toml
theme = "devlab-theme"
compile_sass = true
```

Run `zola serve` from the folder containing `zola.toml` and open the address it
prints. If the site has no homepage yet, create `content/_index.md`.

```md
+++
title = "Home"
+++

This is my project site.
```

Keep your own pages, styles and template overrides in the site folder.
You can then replace the theme folder as a unit when you upgrade. See
[Content, layouts and overrides](@/docs/guides/architecture.md#site-files).

## Install as a Git submodule

A submodule records the exact theme revision in your site's repository.
Run these commands from the site root. Replace `v1.4` with the published tag
you want to use.

```sh
git submodule add https://codeberg.org/RiPetitor/devlab-theme.git themes/devlab-theme
git -C themes/devlab-theme checkout --detach refs/tags/v1.4
```

Commit `.gitmodules`, the `themes/devlab-theme` submodule pointer and your
site files together. When you clone the site on another computer, restore the
recorded revision with:

```sh
git submodule update --init --recursive
```

To try changes from the development branch, use the revision selected by
`git submodule add` and commit that pointer after testing.

## Update DevLab

Read the release notes before switching tags. Sites moving from v0.8 need the
[configuration migration](@/docs/guides/upgrading-v0-8.md).

For an archive installation, extract the new version into a fresh
`themes/devlab-theme` directory. Move the old directory out of the way first
so files deleted by the new release are also removed from your installation.

For a submodule, run `git -C themes/devlab-theme status --short` and move any
local changes into site-owned files before updating. Replace `NEW_TAG` in
both commands with the release tag you selected.

```sh
git -C themes/devlab-theme fetch origin tag NEW_TAG
git -C themes/devlab-theme checkout --detach NEW_TAG
```

Run `zola check --skip-external-links` and `zola build`, then preview the pages
that use your overrides. Commit the new theme files or submodule pointer after
the preview passes. To roll back, restore the previous site revision and, if
it uses a submodule, run `git submodule update --init --recursive`.
