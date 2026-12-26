+++
title = "Your first page"
description = "Write a guide and preview your changes."
weight = 1
+++

## Edit this page

Open `content/manual/first-page.md` in a text editor. Change `title` between
the `+++` lines to rename the page. Write the page text below those lines.
Start a line with `## ` to add a heading to **On this page**.

## Add a page

Copy this file to `content/manual/second-page.md`. Give the copy a new `title`
and set `weight = 2` to put it after this page in the sidebar. The copy will
open at `/manual/second-page/`.

## Preview your changes

Run this command in the folder that contains `zola.toml`:

```sh
zola serve
```

Open the address printed in the terminal. Leave the command running while you
edit and press Ctrl+C when you're done.

Before publishing, set `base_url` in `zola.toml` to your site's public address
and run `zola build`. Publish the contents of `public/` on your web host.
