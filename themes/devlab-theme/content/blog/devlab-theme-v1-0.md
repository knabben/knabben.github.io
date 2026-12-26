+++
title = "DevLab Theme v1.0"
description = "The first stable release, with a starter site and improvements to search, reading and customization."
date = 2026-11-11

[taxonomies]
tags = ["release", "documentation"]
authors = ["ripetitor"]

[extra]
release = "v1.0"
+++

DevLab v1.0 is the first stable release. It includes layouts for project
sites, documentation, blogs, books and software downloads. Zola 0.23.6 is
the minimum required version.

## Start a site

The release archive includes a starter with a homepage and a short manual.
The [first site guide](@/docs/getting-started/quick-start.md) shows how to open
it locally, add a page to the menu and build the files for publication. The
[landing page example](@/docs/reference/landing.md#try-it-on-the-starter)
adds a wide heading, feature cards and links to the manual.

## What changed since v0.9.0

- Search shows excerpts around the query, loads more results on request and
  lets readers retry when its scripts or index fail to load. Regional German
  and Russian locales use the matching search language modules.
- Links can open a specific tab in a page. Printing includes closed
  disclosures and all tab panels. Wide tables and diagrams can be scrolled
  with the keyboard, and diagram source remains available when rendering fails.
- Built-in component labels follow the page language. First-party CSS and JS
  URLs change when the files change, and the Mastodon icon is available in
  links and content.
- The optional [editor schema](@/docs/reference/configuration/defaults.md#optional-editor-validation)
  checks appearance, navigation, documentation and collection settings.
- Generated sites include license notices and source links for the bundled
  browser assets.

## Upgrade an existing site

Follow [Install and update](@/docs/getting-started/installation.md) to switch
the theme to `v1.0`. Sites on v0.8 should apply the
[v0.8 migration](@/docs/guides/upgrading-v0-8.md) first.

DevLab's styles now live in the `devlab` cascade layer. Site CSS outside a
layer takes precedence, so check any rules that previously relied on the
theme winning. If your site supplies its own layers, see the
[branding guide](@/docs/customization/branding.md#add-one-site-stylesheet) for ordering.
The default search count now reports how many results are shown and how many
were found. Existing translations that use only `{count}` still work.

The [extension reference](@/docs/reference/extensions.md#compatibility)
defines the interfaces maintained through 1.x.

[Download v1.0](@/downloads/_index.md)
