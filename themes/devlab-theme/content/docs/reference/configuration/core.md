+++
title = "Site settings and navigation"
description = "Zola configuration, header links and translated routes."
weight = 1
updated = 2026-10-06
+++

## Site settings

These fields belong in the site's `zola.toml`. Zola does not inherit them from
the theme's configuration. The starter ships with a working `zola.toml`.
See [Build your first site](@/docs/getting-started/quick-start.md) to copy it.

| Field | Purpose |
| --- | --- |
| `base_url` | Deployment address, including any path prefix; used for canonical and asset URLs. |
| `theme` | Set to `"devlab-theme"`. |
| `compile_sass` | Set to `true` to build the theme stylesheets. |
| `title` | Site name and default header/footer text. |
| `description` | Metadata fallback for content without its own description. |
| `default_language` | Language code for primary content; `"en"` in the minimal setup. |

Search settings are in [Search](@/docs/reference/configuration/search.md).
Feeds and code highlighting are in [Publishing](@/docs/guides/publishing.md).

## Theme settings

Optional theme settings live under `extra.devlab` and inherit defaults from
`theme.toml`. The navigation array replaces the default Home link.

After creating `content/docs/_index.md`, register its collection and add it to
navigation:

```toml
[extra.devlab.collections.manual]
section = "docs/_index.md"

[extra.devlab.navigation]
links = [
  { name = "Home", path = "/" },
  { collection = "manual" },
]
```

An ordinary link requires string `name` and `path`. A collection link requires
its registered ID. An optional `name` overrides the translated root title.
Unknown collection IDs and missing primary roots stop the build.

An empty `links` array removes global navigation. On Docs and Reader pages with
chapters, the mobile menu still opens the active collection's tree. Other pages
then have no menu button.

## Reading roots

`collections.<name>.section` is a source path relative to `content/`, not a
public URL. Zola supplies the root's permalink. Collection membership follows
source ancestry, even when a page has a custom URL.

Collections provide sidebar navigation and reading defaults. A page's selected
template determines its layout. See [Collections](@/docs/reference/collections.md)
for option inheritance and [Docs navigation](@/docs/guides/navigation.md) for
curated section order.

## Multilingual routes

Local navigation, landing actions, announcements and footer links include the
site's deployment prefix and active content language. Absolute HTTP(S) URLs,
protocol-relative URLs, `mailto:`, `tel:`, fragments and query-only references
are preserved. Download artifact URLs do not receive a language prefix.

Missing translated collection roots remove their navigation links. Ordinary
`@/section/_index.md` links hide on languages without a translation unless
`extra.devlab.i18n.missing_nav_behavior = "fallback"` is set, which links to
the default language instead. Navigation links, collection titles, brand text,
footer labels and announcements accept `translations` (or `*_translations`) maps
in `zola.toml` as well as overrides in `data/i18n/<lang>.toml`.

Components such as `devlab.card` and `devlab.people` inherit the active page
language automatically through Tera 2 `@lang`. You can still pass `content_lang`
explicitly to override the target language:

{% raw %}
```jinja
{% <devlab.card title="Documentation" href="@/docs/_index.md"> %}
Open the documentation.
{% </devlab.card> %}
```
{% endraw %}

Language codes, direction and interface labels are described in
[Languages](@/docs/reference/languages.md). Header and footer settings are in
[Appearance](@/docs/reference/configuration/appearance.md).
