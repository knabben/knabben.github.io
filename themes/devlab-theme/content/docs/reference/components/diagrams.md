+++
title = "Diagrams"
description = "Mermaid diagrams and loading behavior."
weight = 4
updated = 2026-11-11
+++

Diagrams turn a compact Mermaid-compatible source into a responsive SVG. The renderer is bundled with the theme, loaded only on pages that use `devlab.diagram`, and follows DevLab's live color tokens without a remote font or CDN request.

{% <devlab.diagram id="site-build-architecture" label="Site build" description="Markdown, site configuration and the installed theme produce static files for hosting."> %}
flowchart TD
  content["Markdown content"]
  config["Site configuration"]
  theme["Installed DevLab theme"]
  build["Zola build"]
  files["HTML, CSS and JavaScript"]
  host["Static hosting"]

  content --> build
  config --> build
  theme --> build
  build --> files
  files --> host
{% </devlab.diagram> %}

{% raw %}
```jinja
{% <devlab.diagram id="site-build-architecture" label="Site build" description="How a project becomes a static site."> %}
flowchart TD
  content["Markdown content"]
  config["Site configuration"]
  theme["Installed DevLab theme"]
  build["Zola build"]
  files["HTML, CSS and JavaScript"]
  host["Static hosting"]

  content --> build
  config --> build
  theme --> build
  build --> files
  files --> host
{% </devlab.diagram> %}
```
{% endraw %}

| Parameter | Required | Default | Description |
| --- | --- | --- | --- |
| `id` | Yes | - | Unique, HTML-safe identifier used by the accessible caption. |
| `label` | Yes | - | Visible diagram title and accessible name. |
| `description` | No | Empty | Visible explanation associated with the generated graphic. |
| `error_message` | No | Localized `diagram_error` | Message above the source when the diagram is unavailable. The English default is `Diagram could not be rendered.` Set an empty string to show only the source. |
| `content_lang` | No | Page language | Language used for the default error message. |

The current renderer supports flowcharts, state, sequence, class, ER and XY diagrams. Treat diagram source like the rest of the site's authored content: it is rendered from files in the repository, not from visitor input. Keep the description meaningful because it remains available when the visual cannot be rendered.

Diagrams preserve label size on narrow screens and support horizontal scrolling
with a keyboard when they overflow. The caption, description and source
text stay available when JavaScript is disabled, the loader fails to start or
the renderer fails. The source is keyboard-scrollable when it overflows.
Once the scroll enhancement runs, content that fits no longer adds a keyboard
stop. [Scrollable content](@/docs/reference/components/scrollable-content.md)

The self-contained renderer is about 1.56 MB minified (469 KB gzip). Neither the component loader nor the renderer is requested on pages without a diagram. Its entrypoint, build settings and licenses are documented in the repository's `THIRD_PARTY_NOTICES.md`.
