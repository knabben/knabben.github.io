"""Build the copied starter with Zola alone; run with python3 tests/test_starter.py."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from html.parser import HTMLParser
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[1]
ZOLA = os.environ.get("ZOLA_BINARY", "zola")


class Document(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.elements = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        self.elements.append((tag, dict(attrs)))

    def attributes(self, tag, class_name=None):
        return [attrs for name, attrs in self.elements
                if name == tag and (class_name is None
                                    or class_name in attrs.get("class", "").split())]


class StarterTests(unittest.TestCase):
    def test_copied_starter_inherits_docs_and_builds_after_first_edits(self):
        zola_binary = shutil.which(ZOLA)
        self.assertIsNotNone(zola_binary, "Zola is required to build the starter")
        for base_url, prefix in [(None, "/"), ("https://example.test/prefix/", "/prefix/")]:
            with self.subTest(base_url=base_url):
                with tempfile.TemporaryDirectory(prefix="devlab-starter-test-") as directory:
                    site = Path(directory) / "my site"
                    shutil.copytree(REPO / "starter", site)
                    theme = site / "themes/devlab-theme"
                    theme.mkdir(parents=True)
                    shutil.copy2(REPO / "theme.toml", theme)
                    for name in ("sass", "static", "templates"):
                        shutil.copytree(REPO / name, theme / name)

                    if base_url:
                        config = site / "zola.toml"
                        config_text = config.read_text().replace('"https://example.com"', f'"{base_url}"')
                        config.write_text(config_text.replace('title = "My site"', 'title = "Field notes"'))
                        home = site / "content/_index.md"
                        home.write_text(home.read_text() + "\nWe record what we learn in the field.\n")
                        first = site / "content/manual/first-page.md"
                        second_page = first.read_text().replace('title = "Your first page"',
                                                                'title = "Field checklist"')
                        first.with_name("second-page.md").write_text(second_page.replace('weight = 1', 'weight = 2'))

                    # A build cannot accidentally acquire a Node.js/Python
                    # requirement from tools available on the maintainer's PATH.
                    tool_directory = Path(directory) / "bin"
                    tool_directory.mkdir()
                    (tool_directory / "zola").symlink_to(Path(zola_binary).resolve())
                    build_environment = dict(os.environ, PATH=str(tool_directory))

                    # The same files copied by the documented recipe must pass
                    # both checks without a Node.js or Python build pipeline.
                    commands = [["zola", "check", "--skip-external-links"], ["zola", "build"]]
                    for command in commands:
                        result = subprocess.run(command, cwd=site, env=build_environment,
                                                capture_output=True, text=True)
                        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

                    output = site / "public"
                    home_html = (output / "index.html").read_text()
                    home = Document(home_html)
                    manual = Document((output / "manual/index.html").read_text())
                    page = Document((output / "manual/first-page/index.html").read_text())

                    home_links = [urlsplit(attrs["href"]).path for attrs in home.attributes("a")
                                  if "href" in attrs]
                    self.assertIn(prefix + "manual/", home_links)
                    self.assertFalse(home.attributes("aside", "docs-sidebar"))
                    for document in [manual, page]:
                        self.assertIn("site-main-docs", document.attributes("main")[0]["class"].split())
                        self.assertEqual(document.attributes("aside", "docs-sidebar")[0]["aria-label"],
                                         "Manual")
                        links = document.attributes("a", "docs-nav-link")
                        self.assertTrue(any(urlsplit(link["href"]).path == prefix + "manual/first-page/"
                                            for link in links))

                    # The page has no explicit template or reading options:
                    # doc-page.html and the theme's reading defaults apply.
                    self.assertTrue(page.attributes("article", "docs-content"))
                    self.assertTrue(page.attributes("nav", "breadcrumbs"))
                    self.assertTrue(page.attributes("aside", "docs-toc"))
                    active = [attrs for attrs in page.attributes("a", "docs-nav-link")
                              if attrs.get("aria-current") == "page"]
                    self.assertTrue(any(urlsplit(attrs["href"]).path == prefix + "manual/first-page/"
                                        for attrs in active))

                    for document in [home, manual, page]:
                        stylesheets = document.attributes("link")
                        self.assertTrue(any(urlsplit(attrs.get("href", "")).path == prefix + "main.css"
                                            for attrs in stylesheets))
                        initializer = next(attrs for attrs in document.attributes("script")
                                           if urlsplit(attrs.get("src", "")).path == prefix + "js/theme-init.js")
                        self.assertEqual(initializer["data-default-mode"], "system")
                        self.assertFalse(any("data-search" in attrs for _, attrs in document.elements))
                    self.assertTrue((output / "main.css").is_file())
                    self.assertTrue((output / "404.html").is_file())
                    self.assertFalse((output / "blog").exists())
                    self.assertFalse((output / "downloads").exists())

                    vendor = output / "vendor"
                    notices = vendor / "devlab-notices"
                    notice = (notices / "NOTICE.txt").read_text()
                    for filename in ("beautiful-mermaid.txt", "elkjs.txt", "entities.txt",
                                     "elasticlunr.txt", "lunr-languages.txt", "tabler-icons.txt",
                                     "simple-icons.txt", "simple-icons-disclaimer.txt"):
                        self.assertIn(filename, notice)
                        self.assertEqual((notices / filename).read_bytes(),
                                         (REPO / "static/vendor/devlab-notices" / filename).read_bytes())
                    for script in ("beautiful-mermaid/beautiful-mermaid.min.js",
                                   "lunr-languages/lunr.de.min.js", "lunr-languages/lunr.ru.min.js",
                                   "lunr-languages/lunr.stemmer.support.min.js"):
                        with (vendor / script).open("rb") as asset:
                            self.assertIn(b"../devlab-notices/NOTICE.txt", asset.read(512))

                    if base_url:
                        self.assertIn("Field notes", home_html)
                        self.assertIn("We record what we learn in the field.", home_html)
                        second = Document((output / "manual/second-page/index.html").read_text())
                        self.assertTrue(second.attributes("article", "docs-content"))
                        sidebar_paths = [urlsplit(link["href"]).path for link in
                                         second.attributes("a", "docs-nav-link")]
                        self.assertLess(sidebar_paths.index(prefix + "manual/first-page/"),
                                        sidebar_paths.index(prefix + "manual/second-page/"))


if __name__ == "__main__":
    unittest.main()
