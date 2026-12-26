"""Verify DevLab v1.2 multilingual chrome, external i18n data, and exact translation status."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_theme import Document, markdown


REPO = Path(__file__).resolve().parents[1]
ZOLA = os.environ.get("ZOLA_BINARY", "zola")


class I18nV12Tests(unittest.TestCase):
    def build(self, config="", files=None):
        temporary = tempfile.TemporaryDirectory(prefix="devlab-v12-i18n-")
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / "themes").mkdir()
        (root / "themes/devlab-theme").symlink_to(REPO, target_is_directory=True)
        (root / "zola.toml").write_text(
            'base_url="https://example.test/prefix/"\ntitle="Fixture"\n'
            'theme="devlab-theme"\ncompile_sass=true\n' + config)
        content = {"content/_index.md": markdown("Home")}
        content.update(files or {})
        for path, text in content.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
        result = subprocess.run([ZOLA, "build"], cwd=root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return root / "public"

    def test_external_data_i18n_and_localized_site_chrome(self):
        config = '''
default_language = "en"
taxonomies = [{ name = "tags" }, { name = "authors" }]
[languages.ru]
title = "Проект"
taxonomies = [{ name = "tags" }, { name = "authors" }]
[languages."ru-RU"]
title = "Проект РФ"
[languages.fr]
title = "Projet"

[extra.devlab.brand]
logo_text = "DevLab"
logo_text_translations = { fr = "DevLab FR" }
footer_text = "Example Org"
footer_text_translations = { fr = "Organisation Exemple" }

[extra.devlab.announcement]
show = true
key = "v1.2"
label = "New"
label_translations = { fr = "Nouveau" }
message = "English notice"
message_translations = { fr = "Annonce FR" }
path = "@/docs/_index.md"

[extra.devlab.footer]
show = true
note = "English footer note"
note_translations = { fr = "Note de pied FR" }
show_link_names = true
links = [
  { key = "news", name = "News", path = "@/news/_index.md", translations = { fr = "Actualités" } },
]

[extra.devlab.collections.docs]
section = "docs/_index.md"
title = "Docs"
title_translations = { fr = "Documentation FR" }

[extra.devlab.navigation]
links = [
  { key = "home", name = "Home", path = "/", translations = { fr = "Accueil" } },
  { key = "news", name = "News", path = "@/news/_index.md", translations = { fr = "Actualités" } },
  { collection = "docs" },
]
'''
        files = {
            "content/_index.ru.md": markdown("Главная"),
            "content/_index.ru-RU.md": markdown("Главная РФ"),
            "content/_index.fr.md": markdown("Accueil"),
            "content/docs/_index.md": markdown("Docs", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/_index.ru.md": markdown("Документация", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/_index.ru-RU.md": markdown("Документация РФ", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/_index.fr.md": markdown("Docs FR", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/guide.md": markdown("Guide", body='{% <devlab.callout> %}Text.{% </devlab.callout> %}'),
            "content/docs/guide.ru.md": markdown("Гайд", body='{% <devlab.callout> %}Текст.{% </devlab.callout> %}'),
            "content/docs/guide.ru-RU.md": markdown("Гайд РФ", body='{% <devlab.callout> %}Текст.{% </devlab.callout> %}'),
            # Deliberately omit news/_index.fr.md to ensure missing @/ nav link hides cleanly without crashing!
            "content/news/_index.md": markdown("News", 'template="blog.html"\npage_template="blog-page.html"'),
            "content/news/_index.ru.md": markdown("Новости", 'template="blog.html"\npage_template="blog-page.html"'),
            "content/news/post.md": markdown("Post", 'date=2026-10-01\n[taxonomies]\ntags=["release"]'),
            "content/news/post.ru.md": markdown("Пост", 'date=2026-10-01\n[taxonomies]\ntags=["release"]'),
            "data/i18n/en.toml": '''
announcement = "Site Notice"
''',
            "data/i18n/ru.toml": '''
callout_info = "Справка из data/i18n"
[brand]
logo_text = "ДевЛаб"
footer_text = "Ассоциация Пример"
[navigation]
home = "Главная"
news = "Новости"
[footer]
note = "Русское примечание подвала"
[footer.links]
news = "Новости"
[announcement]
label = "Релиз"
message = "Русское объявление"
[collections.docs]
title = "Руководства"
[taxonomies]
tags = "Метки"
''',
            "data/i18n/ru-RU.toml": '''
[brand]
logo_text = "ДевЛаб РФ"
''',
        }

        output = self.build(config, files)

        # French uses *_translations maps from zola.toml, and missing @/news/_index.md hides cleanly.
        fr_home = Document((output / "fr/index.html").read_text())
        fr_text = "".join(fr_home.text)
        self.assertIn("DevLab FR", fr_text)
        self.assertIn("Annonce FR", fr_text)
        self.assertIn("Note de pied FR", fr_text)
        self.assertIn("Organisation Exemple", fr_text)
        fr_nav = [a.get("href", "") for a in fr_home.attributes("a", "site-nav-link")]
        self.assertEqual(fr_nav, [
            "https://example.test/prefix/fr",
            "https://example.test/prefix/fr/docs/",
        ])
        self.assertIn("Accueil", fr_text)
        # Footer @/news link falls back cleanly to EN URL when FR is absent
        fr_footer_hrefs = [a["href"] for a in fr_home.attributes("a", "site-footer-link")]
        self.assertEqual(fr_footer_hrefs, ["https://example.test/prefix/news/"])
        # Announcement link falls back cleanly to EN URL when news isn't targeted, or FR docs when present
        fr_ann = fr_home.attributes("a", "site-announcement-content")
        self.assertEqual(fr_ann[0]["href"], "https://example.test/prefix/fr/docs/")

        fr_docs = Document((output / "fr/docs/index.html").read_text())
        self.assertIn("Documentation FR", "".join(fr_docs.text))

        # English home keeps string ui.announcement from data/i18n/en.toml without chrome collision.
        en_home = Document((output / "index.html").read_text())
        self.assertEqual(en_home.attributes("aside", "site-announcement")[0]["aria-label"], "Site Notice")

        # Russian merges data/i18n/ru.toml over theme defaults across chrome, callouts, and taxonomies,
        # while keeping string ui.announcement intact when [announcement] chrome table is present.
        ru_home = Document((output / "ru/index.html").read_text())
        self.assertEqual(ru_home.attributes("aside", "site-announcement")[0]["aria-label"], "Объявление")
        ru_text = "".join(ru_home.text)
        self.assertIn("ДевЛаб", ru_text)
        self.assertIn("Русское объявление", ru_text)
        self.assertIn("Русское примечание подвала", ru_text)
        self.assertIn("Ассоциация Пример", ru_text)
        self.assertIn("Главная", ru_text)
        self.assertIn("Новости", ru_text)

        ru_guide = Document((output / "ru/docs/guide/index.html").read_text())
        ru_guide_text = "".join(ru_guide.text)
        self.assertIn("Справка из data/i18n", ru_guide_text)
        self.assertIn("Руководства", ru_guide_text)

        # Regional ru-RU inherits data/i18n/ru.toml and overrides logo_text from data/i18n/ru-RU.toml
        ru_ru_guide = Document((output / "ru-RU/docs/guide/index.html").read_text())
        ru_ru_text = "".join(ru_ru_guide.text)
        self.assertIn("ДевЛаб РФ", ru_ru_text)
        self.assertIn("Справка из data/i18n", ru_ru_text)
        self.assertIn("Руководства", ru_ru_text)

        # Taxonomy list heading is localized via data/i18n/ru.toml [taxonomies]
        ru_tags = Document((output / "ru/tags/index.html").read_text())
        self.assertIn("Метки", "".join(ru_tags.text))

    def test_missing_nav_behavior_fallback_and_implicit_component_lang(self):
        config = '''
default_language = "en"
[languages.ru]
[extra.devlab.i18n]
missing_nav_behavior = "fallback"
[extra.devlab.navigation]
links = [
  { name = "Home", path = "/" },
  { name = "English Only", path = "@/untranslated.md" },
]
'''
        files = {
            "content/_index.ru.md": markdown("Главная"),
            "content/untranslated.md": markdown("English Only"),
            "content/docs/_index.md": markdown("Docs"),
            "content/docs/_index.ru.md": markdown("Документация"),
            "content/docs/cardpage.md": markdown("Card target"),
            "content/docs/cardpage.ru.md": markdown("Цель карточки"),
            "content/cards.md": markdown("Cards"),
            "content/cards.ru.md": markdown(
                "Карточки",
                body='{% <devlab.card title="К докам" href="@/docs/cardpage.md"> %}Текст.{% </devlab.card> %}',
            ),
        }
        output = self.build(config, files)
        ru_cards = Document((output / "ru/cards/index.html").read_text())
        nav_hrefs = [a["href"] for a in ru_cards.attributes("a", "site-nav-link")]
        self.assertEqual(nav_hrefs, [
            "https://example.test/prefix/ru",
            "https://example.test/prefix/untranslated/",
        ])
        card_links = [a["href"] for a in ru_cards.attributes("a", "card-link")]
        self.assertEqual(card_links, ["https://example.test/prefix/ru/docs/cardpage/"])
        # Landing actions/cards (template time) fall back to default_language when @/ target is untranslated,
        # and explicit content_lang="en" in Markdown overrides implicit @lang.
        files["content/_index.ru.md"] = markdown(
            "Главная",
            '''[extra.devlab.home]
layout = "wide"
[[extra.devlab.home.blocks]]
type = "cta"
id = "cta"
title = "CTA"
actions = [{ label = "Оригинал", path = "@/untranslated.md" }]
''',
        )
        files["content/cards-override.md"] = markdown("Cards override")
        files["content/cards-override.ru.md"] = markdown(
            "Явный язык",
            body='{% <devlab.card title="Оригинал" href="@/untranslated.md" content_lang="en"> %}Текст.{% </devlab.card> %}',
        )
        output2 = self.build(config, files)
        home_ru = Document((output2 / "ru/index.html").read_text())
        self.assertIn("https://example.test/prefix/untranslated/", [a["href"] for a in home_ru.attributes("a")])
        fb = Document((output2 / "ru/cards-override/index.html").read_text())
        self.assertEqual(
            [a["href"] for a in fb.attributes("a", "card-link")],
            ["https://example.test/prefix/untranslated/"],
        )

    def test_exact_translation_status_notice_and_page_actions(self):
        config = '''
default_language = "en"
[languages.ru]
[extra.devlab.i18n]
translate_url = "https://translate.example.org/translate/site/{slug}/{lang}/"
[extra.devlab.i18n.language_names]
en = "English"
ru = "Русский"
[extra.devlab.collections.docs]
section = "docs/_index.md"
[extra.devlab.collections.docs.page_actions]
edit_url = "https://codeberg.org/org/repo/_edit/main/content/"
show_last_updated = true
'''
        files = {
            "content/_index.ru.md": markdown("Главная"),
            "content/docs/_index.md": markdown("Docs", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/_index.ru.md": markdown("Документация", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/outdated.md": markdown("Outdated source", "updated=2026-11-17"),
            "content/docs/outdated.ru.md": markdown("Устаревшая страница", "updated=2026-10-01"),
            "content/docs/current.md": markdown("Current source", "updated=2026-11-17"),
            "content/docs/current.ru.md": markdown("Актуальная страница", "updated=2026-11-17"),
            "content/docs/noentry.md": markdown("No entry source", "updated=2026-11-17"),
            "content/docs/noentry.ru.md": markdown("Без записи в статусе", "updated=2026-10-01"),
            "content/blog/_index.md": markdown("Blog", 'template="blog.html"\npage_template="blog-page.html"'),
            "content/blog/_index.ru.md": markdown("Блог", 'template="blog.html"\npage_template="blog-page.html"'),
            "content/blog/post.md": markdown("Post", "date=2026-10-01"),
            "content/blog/post.ru.md": markdown("Пост", "date=2026-10-01\n[extra.devlab.translation]\nstatus=\"outdated\"\nfuzzy_count=1\nuntranslated_count=0"),
            "data/i18n/status.toml": '''
[pages."docs/outdated.md".ru]
status = "outdated"
source_commit = "a1b2c3d"
translated_commit = "0f9e8d7"
fuzzy_count = 2
untranslated_count = 1

[pages."docs/current.md".ru]
status = "current"
source_commit = "a1b2c3d"
translated_commit = "a1b2c3d"
fuzzy_count = 0
untranslated_count = 0
''',
        }

        output = self.build(config, files)

        # 1. Outdated doc page shows notice with exact stats, commits, EN link, Weblate link, and footer translate_page action
        outdated_ru = Document((output / "ru/docs/outdated/index.html").read_text())
        self.assertEqual(len(outdated_ru.attributes("aside", "translation-notice")), 1)
        outdated_text = "".join(outdated_ru.text)
        self.assertIn("Перевод отстаёт от оригинала", outdated_text)
        self.assertIn("Обновлено фрагментов: 2, не переведено: 1.", outdated_text)
        self.assertIn("Переведён коммит 0f9e8d7, оригинал на коммите a1b2c3d.", outdated_text)
        notice_links = {a["href"] for a in outdated_ru.attributes("a", "translation-notice-link")}
        self.assertEqual(notice_links, {
            "https://example.test/prefix/docs/outdated/",
            "https://translate.example.org/translate/site/docs/outdated/ru/",
        })
        translate_action = outdated_ru.attributes("a", "docs-page-translate-inline")
        self.assertEqual(len(translate_action), 1)
        self.assertEqual(translate_action[0]["href"], "https://translate.example.org/translate/site/docs/outdated/ru/")

        # 2. Current doc page MUST NOT show any notice even if clicked directly
        current_ru = Document((output / "ru/docs/current/index.html").read_text())
        self.assertEqual(current_ru.attributes("aside", "translation-notice"), [])

        # 3. Exact-level policy: no status.toml entry => NO banner even when updated dates differ
        noentry_ru = Document((output / "ru/docs/noentry/index.html").read_text())
        self.assertEqual(noentry_ru.attributes("aside", "translation-notice"), [])

        # 4. Default language page never shows outdated notice and omits {lang}-templated translate link
        outdated_en = Document((output / "docs/outdated/index.html").read_text())
        self.assertEqual(outdated_en.attributes("aside", "translation-notice"), [])
        self.assertEqual(outdated_en.attributes("a", "docs-page-translate-inline"), [])

        # 5. Blog post can also carry frontmatter [extra.devlab.translation] status
        blog_ru = Document((output / "ru/blog/post/index.html").read_text())
        self.assertEqual(len(blog_ru.attributes("aside", "translation-notice")), 1)

    def test_partial_docs_hides_untranslated_subsections_safely(self):
        config = '''
default_language = "en"
[languages.ru]
[extra.devlab.collections.docs]
section = "docs/_index.md"
'''
        files = {
            "content/_index.ru.md": markdown("Главная"),
            "content/docs/_index.md": markdown("Docs", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/_index.ru.md": markdown("Документация", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/sub1/_index.md": markdown("Sub 1", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/sub1/_index.ru.md": markdown("Раздел 1", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/sub1/p1.md": markdown("Page 1"),
            "content/docs/sub1/p1.ru.md": markdown("Страница 1"),
            "content/docs/sub2/_index.md": markdown("Untranslated Sub", 'template="docs.html"\npage_template="doc-page.html"'),
            "content/docs/sub2/p2.md": markdown("Untranslated Page"),
        }
        output = self.build(config, files)
        ru_docs = Document((output / "ru/docs/index.html").read_text())
        self.assertNotIn("Untranslated", "".join(ru_docs.text))
        self.assertIn("Раздел 1", "".join(ru_docs.text))


if __name__ == "__main__":
    unittest.main()
