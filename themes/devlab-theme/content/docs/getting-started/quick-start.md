+++
title = "Build your first site"
description = "Open the starter in your browser, edit the homepage and add a page to the menu."
weight = 1
updated = 2026-11-29
+++

The starter gives you a homepage and a manual. To follow this guide, you'll
need Zola, a text editor and a browser.

## Install Zola

Follow the [Zola installation guide](https://www.getzola.org/documentation/getting-started/installation/)
for your operating system. Open Terminal on macOS or Linux, or PowerShell on
Windows, and run this command.

```sh
zola --version
```

The version must be **0.23.6 or newer**. If the terminal cannot find `zola`,
check the installation guide for adding its folder to your PATH, the list of
folders where your terminal looks for commands. Then open a new terminal.

## Copy the starter

1. [Download DevLab v1.4 (ZIP)](https://codeberg.org/RiPetitor/devlab-theme/archive/v1.4.zip)
   and extract it. Open the extracted folder that contains `theme.toml`.
2. Create a folder called `my-site` next to the extracted folder. Open the
   extracted folder's `starter` directory and copy its `zola.toml` file and
   `content` folder into `my-site`. If you use Git, also copy `.gitignore`
   to keep the generated `public/` folder out of Git. The file may be hidden.
3. Create a `themes` folder in `my-site`. Move the extracted theme folder
   into `themes` and name it `devlab-theme`.

Check these paths before you continue. `theme.toml` sits directly inside
`themes/devlab-theme`.

```text
my-site/
├── zola.toml
├── content/
│   ├── _index.md
│   └── manual/
│       ├── _index.md
│       └── first-page.md
└── themes/
    └── devlab-theme/
        ├── theme.toml
        └── …
```

## Open your site

Open a terminal in `my-site`, the folder with your `zola.toml`. If the
terminal is open in its parent folder, run `cd my-site` first.

```sh
zola serve
```

Open the address Zola prints, usually `http://127.0.0.1:1111`. The header
should read **My site** and the menu should include **Home** and **Manual**.
On a narrow screen, open **Menu** to see the links. Leave the terminal running
while you edit. Press <kbd>Ctrl</kbd>+<kbd>C</kbd> there to stop the preview.

If Zola reports that the port is in use, try `zola serve --port 1112`. For
other errors, see [Troubleshooting](@/docs/reference/troubleshooting.md).

## Make it yours

Open `my-site` in your editor. In `zola.toml`, change `title = "My site"`
to the name you want in the header. In `content/_index.md`, replace the
introductory text below the second `+++` with a sentence about your project.
The lines between the `+++` markers are page settings. The text below them is
the page itself, written in Markdown.

Save the files and return to your browser. If a setting you changed in
`zola.toml` still looks the same, stop and restart `zola serve`.

To edit the sample guide, open `content/manual/first-page.md`. The file
`content/manual/_index.md` holds the manual's introduction and tells Zola to
use the documentation layout for its pages.

## Add an About page

Create `content/about.md` and paste the following.

```md
+++
title = "About"
+++

I'm building a small site for my project.
```

Save the file and open `/about/` on the same local address. To put it in the
menu, find `[extra.devlab.navigation]` in `zola.toml` and replace the existing
`links` list with this one.

```toml
links = [
  { name = "Home", path = "/" },
  { collection = "manual" },
  { name = "About", path = "@/about.md" },
]
```

`@/about.md` tells Zola to link to a file inside `content/`. Restart the
preview if the menu has yet to update, then click **About**.

## Build the site

Stop the preview. When you know your site's public address, set `base_url`
at the top of `zola.toml` to that address. Run these commands from `my-site`.

```sh
zola check --skip-external-links
zola build
```

Zola writes the finished site to `public/`. If you leave the starter's
`https://example.com` address in place, the build still runs, but the result
uses that example address for its links. For hosting instructions, see
[Deploy a site](@/docs/guides/deployment.md).

[Give the homepage a landing layout](@/docs/reference/landing.md#try-it-on-the-starter) ·
[Change the logo and colors](@/docs/customization/branding.md) ·
[Add a blog](@/docs/guides/blog.md) ·
[Add another manual or a book](@/docs/reference/collections.md)
