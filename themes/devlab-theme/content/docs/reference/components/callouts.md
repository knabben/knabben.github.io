+++
title = "Callouts"
description = "Notes, warnings and tips in Markdown."
weight = 9
updated = 2026-10-29
+++

Callouts support `info`, `warning`, `error`, and `tip` variants.

{% <devlab.callout type="info"> %}
**Note:** Build a DevLab site with Zola 0.23.6 or newer.
{% </devlab.callout> %}

{% <devlab.callout type="warning"> %}
Restart `zola serve` after changing settings that affect the whole site.
{% </devlab.callout> %}

{% <devlab.callout type="error"> %}
Do not publish a site that has not passed `zola check`.
{% </devlab.callout> %}

{% <devlab.callout type="tip" title="Fast feedback"> %}
Use `zola serve` while writing and keep the production build in CI.
{% </devlab.callout> %}

{% raw %}
```jinja
{% <devlab.callout type="tip" title="Fast feedback"> %}
Use `zola serve` while writing.
{% </devlab.callout> %}
```
{% endraw %}

| Parameter | Required | Default | Description |
| --- | --- | --- | --- |
| `type` | No | `info` | Visual variant and fallback title. |
| `title` | No | Empty | Custom title; replaces the type label. |
| `content_lang` | No | Page language | Language used for the default type label. |

An unknown `type` falls back to `info`. `title` is rendered exactly as authored: the theme does not change word casing, so localized titles keep their capitalization.

Without a title, the callout uses the localized `callout_info`, `callout_warning`,
`callout_error` or `callout_tip` [catalog label](@/docs/reference/languages.md#component-defaults).
An empty title also selects that default.
