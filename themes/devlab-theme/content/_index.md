+++
title = "DevLab Theme"
description = "A Zola theme for project pages, blogs, documentation and books."

[extra.devlab.home]
layout = "wide"

[[extra.devlab.home.blocks]]
type = "hero"
eyebrow = "Zola 0.23.6+"
image = "/images/devlab-docs-preview.jpg"
image_alt = "Documentation with a section sidebar, article column and heading navigation."
actions = [
  { label = "Build your first site", path = "@/docs/getting-started/quick-start.md" },
  { label = "Blog", path = "@/blog/_index.md" },
]

[[extra.devlab.home.blocks]]
type = "features"
items = [
  { title = "Pages and landing sections", description = "Ordinary Markdown pages or an ordered list of hero, feature, content and action blocks.", path = "@/docs/guides/content-layouts.md" },
  { title = "Dated articles", description = "Posts, author profiles, heading navigation, feeds and pagination.", path = "@/docs/reference/configuration/reading.md#optional-blog" },
  { title = "Documentation and books", description = "Named manuals and books with their own sidebar, breadcrumbs and reading sequence.", path = "@/docs/reference/collections.md" },
]

[[extra.devlab.home.blocks]]
type = "learn"
title = "Configure and extend"
description = "Keep your site's content, configuration and overrides in its own files. Choose the layouts and controls each section needs."
items = [
  { title = "Content components", description = "Cards, callouts, tabs, file trees, diagrams and status timelines inside Markdown.", path = "@/docs/reference/components/_index.md" },
  { title = "Template slots", description = "Replace a header item, page heading, sidebar addition, footer or icon in your site's files.", path = "@/docs/reference/extensions.md" },
  { title = "Collections", description = "Give each manual or book its own root, reading settings and navigation entries.", path = "@/docs/guides/navigation.md" },
  { title = "Languages", description = "English, German and Russian interface catalogs, translated content routes and language-specific search.", path = "@/docs/reference/languages.md" },
]

[[extra.devlab.home.blocks]]
type = "workflow"
title = "From the starter to your own site"
items = [
  { title = "Copy the starter", description = "Begin with a homepage and a short manual." },
  { title = "Open it in your browser", description = "Run zola serve and follow the address it prints." },
  { title = "Add your first page", description = "Write an About page in Markdown and give it a place in the menu." },
]

[[extra.devlab.home.blocks]]
type = "cta"
title = "Already using Zola?"
description = "Add DevLab to your site and choose which release it uses."
actions = [
  { label = "Install DevLab", path = "@/docs/getting-started/installation.md" },
  { label = "Browse documentation", path = "@/docs/_index.md", style = "secondary" },
]
+++
