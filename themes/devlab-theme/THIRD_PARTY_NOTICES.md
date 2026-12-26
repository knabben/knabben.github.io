# Third-party notices

[Browser asset notices](static/vendor/devlab-notices/NOTICE.txt) and their license
texts are copied to `vendor/devlab-notices/` in each built site. The notices
link to the upstream source revisions and identify the assets they cover.

## SVG icons

DevLab vendors its icons in `templates/components/icons/`; they are rendered
inline and require no CDN or JavaScript package at build or runtime.

| Library | Version | License | Source |
| --- | --- | --- | --- |
| Tabler Icons | 3.48.0 | MIT | [repository](https://github.com/tabler/tabler-icons/tree/v3.48.0), [SVG mapping](third_party/tabler-icons/SOURCES.md) |
| Simple Icons | 16.34.0 | CC0-1.0 (library) | [repository](https://github.com/simple-icons/simple-icons/tree/16.34.0), [SVG sources](third_party/simple-icons/SOURCES.md) |

Tabler supplies the interface icons, default terminal header mark and favicon.
Simple Icons supplies the GitHub, GitLab, Codeberg, Mastodon, Matrix, Zulip,
Telegram and Discord logos. Their path geometry is preserved. SVG wrappers add
theme classes, explicit sizes and accessibility attributes. Brand icons inherit
`currentColor`.

The [Tabler license](static/vendor/devlab-notices/tabler-icons.txt),
[Simple Icons license](static/vendor/devlab-notices/simple-icons.txt) and
[Simple Icons disclaimer](static/vendor/devlab-notices/simple-icons-disclaimer.txt)
are shipped with the site. Individual brand sources, licenses where provided,
and guidelines are recorded in [metadata.json](third_party/simple-icons/metadata.json).

## Diagrams

DevLab vendors a browser bundle at `static/vendor/beautiful-mermaid/beautiful-mermaid.min.js`. It is loaded only by pages that render a `devlab.diagram` component.

The bundle was produced with esbuild 0.25.9 from these unmodified packages.
Its entrypoint exports only `renderMermaidSVG`, the function used by the theme.
Unused upstream exports are removed during bundling.

| Package | Version | License | Source |
| --- | --- | --- | --- |
| beautiful-mermaid | 1.1.3 | [MIT](static/vendor/devlab-notices/beautiful-mermaid.txt) | [source](https://github.com/lukilabs/beautiful-mermaid/tree/65f4e0ab8c289e9691a9e5bc4f9eac7108cf449b), [npm package](https://www.npmjs.com/package/beautiful-mermaid/v/1.1.3) |
| elkjs | 0.11.1 | [EPL-2.0](static/vendor/devlab-notices/elkjs.txt) | [source](https://github.com/kieler/elkjs/tree/572e73323791d05f09b0815ff639af2b67f202ab), [npm package](https://www.npmjs.com/package/elkjs/v/0.11.1) |
| entities | 7.0.1 | [BSD-2-Clause](static/vendor/devlab-notices/entities.txt) | [source](https://github.com/fb55/entities/tree/994259f32eba1c822c16da075656f745c493c560), [npm package](https://www.npmjs.com/package/entities/v/7.0.1) |

The vendored bundle is not required to develop or build a DevLab site. Node.js and npm were used to create this checked-in browser asset. Theme consumers build with Zola alone.

The entrypoint is `export { renderMermaidSVG } from 'beautiful-mermaid';`.
The bundle uses esbuild's browser platform, ES2020 target, ESM format,
minification and tree shaking. The bundle banner points to the published
notices, including the Eclipse Layout Kernel source linked by the elkjs release.

SHA-256 of the bundle:
`6920cc76345d9b01dfc01f637ee61c022c1d71bcc21b53ccbf93b8fb61e07915`.

## Search

Zola provides [ElasticLunr](https://github.com/weixsong/elasticlunr.js/tree/83b3d3538d0a9295e59806c48786d10a049bddf5)
for JavaScript search. Its [MIT license](static/vendor/devlab-notices/elasticlunr.txt)
is shipped with the theme's notices.

German and Russian search use Lunr Languages 1.22.0 under
[MPL-1.1](static/vendor/devlab-notices/lunr-languages.txt). The browser modules
in `static/vendor/lunr-languages/` start with a banner linking to their exact
source revision. The original source files and hashes are in
[the source notice](third_party/lunr-languages/README.md).
