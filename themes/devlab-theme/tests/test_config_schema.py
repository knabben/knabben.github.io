"""Validate editor schema contracts with Python 3.11+.

Install tests/requirements.txt in a virtual environment, then run this file.
These dependencies are not required by the Zola consumer build.
"""
import json
from pathlib import Path
import re
import tomllib
import unittest

from jsonschema import Draft4Validator


REPO = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((REPO / 'schema/devlab.schema.json').read_text())


class ConfigSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        Draft4Validator.check_schema(SCHEMA)
        cls.validator = Draft4Validator(SCHEMA)

    def assert_valid(self, document):
        errors = list(self.validator.iter_errors(document))
        self.assertEqual(errors, [], '\n'.join(
            f'{".".join(map(str, error.absolute_path))}: {error.message}' for error in errors))

    def test_repository_configs_match_the_schema(self):
        for source in ['zola.toml', 'theme.toml', 'starter/zola.toml', 'tests/browser/fixture/zola.toml']:
            with self.subTest(source=source):
                self.assert_valid(tomllib.loads((REPO / source).read_text()))

    def test_documented_configuration_examples_match_the_schema(self):
        sources = [
            'content/docs/reference/configuration/core.md',
            'content/docs/reference/configuration/appearance.md',
            'content/docs/reference/configuration/reading.md',
            'content/docs/reference/collections.md',
            'content/docs/reference/reader.md',
            'content/docs/guides/navigation.md',
        ]
        for source in sources:
            for index, example in enumerate(re.findall(r'```toml\n(.*?)\n```', (REPO / source).read_text(), re.S)):
                if example.startswith('+++'):
                    continue  # Page front matter is outside the site schema.
                with self.subTest(source=source, example=index):
                    self.assert_valid(tomllib.loads(example))

    def test_zola_settings_and_site_extensions_remain_allowed(self):
        self.assert_valid(tomllib.loads('''
base_url = "https://example.test/"
future_zola_setting = { enabled = true }
[extra.custom]
published = 2026-10-28
[extra.devlab.custom_extension]
options = [1, 2, 3]
[extra.devlab.blog]
show_toc = true
[extra.devlab.appearance]
default_mode = "dark"
'''))
        self.assert_valid({})
        self.assert_valid({'extra': {}})
        self.assert_valid({'extra': {'devlab': {}}})

    def test_optional_controls_and_collection_overrides(self):
        self.assert_valid(tomllib.loads('''
[extra.devlab.appearance]
default_mode = "system"
show_toggle = false
[extra.devlab.brand]
logo_text = "DevLab"
logo_text_translations = { ru = "ДевЛаб" }
footer_text = "DevLab"
footer_text_translations = { ru = "ДевЛаб" }
[extra.devlab.announcement]
show = true
key = "v1.2"
label = "New"
label_translations = { ru = "Новое" }
message = "Release"
message_translations = { ru = "Релиз" }
path = "/news/"
path_translations = { ru = "/ru/news/" }
[extra.devlab.footer]
show = true
note = "Docs"
note_translations = { ru = "Документация" }
links_label = "Links"
links_label_translations = { ru = "Ссылки" }
links = [{ key = "git", name = "Git", path = "https://codeberg.org/RiPetitor/devlab-theme", icon = "codeberg", translations = { ru = "Код" } }]
[extra.devlab.i18n]
show_switcher = true
rtl_languages = ["ar"]
missing_nav_behavior = "hide"
translate_url = "https://translate.codeberg.org/translate/site/{slug}/{lang}/"
[extra.devlab.i18n.language_names]
en = "English"
ru = "Русский"
[extra.devlab.docs]
show_toc = false
show_breadcrumbs = false
show_pagination = false
[extra.devlab.docs.page_actions]
show_last_updated = false
show_copy_link = true
edit_url = ""
report_url = ""
translate_url = "https://translate.codeberg.org/translate/site/{slug}/{lang}/"
date_format = ""
[extra.devlab.collections.book]
section = "book/_index.md"
title = "Book"
title_translations = { ru = "Книга" }
show_toc = true
navigation = []
reading_order = ["book/_index.md", "book/first.md"]
[extra.devlab.collections.book.page_actions]
show_copy_link = false
[extra.devlab.collections.manual]
section = "manual/_index.md"
navigation = [
    { label = "Configuration", translations = { de = "Konfiguration", ru = "Настройка" } },
    { section = "manual/configuration/_index.md" },
]
reading_order = []
[extra.devlab.navigation]
links = [
    { key = "home", name = "Home", path = "/", translations = { ru = "Главная" } },
    { name = "Mail", path = "mailto:team@example.test" },
    { collection = "manual", translations = { ru = "Руководство" } },
    { name = "Handbook", collection = "book" },
]
'''))
        self.assert_valid({'extra': {'devlab': {'navigation': {'links': []}, 'collections': {}}}})

    def test_invalid_types_and_ambiguous_destinations_are_rejected(self):
        cases = {
            'appearance boolean': {'appearance': {'show_toggle': 'true'}},
            'appearance mode': {'appearance': {'default_mode': 'sepia'}},
            'docs boolean': {'docs': {'show_toc': 1}},
            'action boolean': {'docs': {'page_actions': {'show_copy_link': 'false'}}},
            'action URL': {'docs': {'page_actions': {'report_url': 7}}},
            'action translate URL': {'docs': {'page_actions': {'translate_url': 7}}},
            'i18n missing nav behavior': {'i18n': {'missing_nav_behavior': 'crash'}},
            'footer unknown field': {'footer': {'unknown_key': True}},
            'action date format': {'docs': {'page_actions': {'date_format': False}}},
            'links array': {'navigation': {'links': {'name': 'Home', 'path': '/'}}},
            'missing link name': {'navigation': {'links': [{'path': '/'}]}},
            'missing link path': {'navigation': {'links': [{'name': 'Home'}]}},
            'empty link name': {'navigation': {'links': [{'name': '', 'path': '/'}]}},
            'blank collection link': {'navigation': {'links': [{'collection': '  '}]}},
            'mixed link destination': {'navigation': {'links': [{'name': 'Docs', 'path': '/', 'collection': 'manual'}]}},
            'missing root': {'collections': {'manual': {'show_toc': True}}},
            'root type': {'collections': {'manual': {'section': False}}},
            'root blank': {'collections': {'manual': {'section': '\t'}}},
            'manifest array': {'collections': {'manual': {'section': 'manual/_index.md', 'navigation': {}}}},
            'mixed manifest record': {'collections': {'manual': {'section': 'manual/_index.md', 'navigation': [
                {'section': 'manual/configuration/_index.md', 'label': 'Configuration'}]}}},
            'blank manifest label': {'collections': {'manual': {'section': 'manual/_index.md', 'navigation': [{'label': ' '}]}}},
            'translation type': {'collections': {'manual': {'section': 'manual/_index.md', 'navigation': [
                {'label': 'Configuration', 'translations': {'de': False}}]}}},
            'reading order type': {'collections': {'book': {'section': 'book/_index.md', 'reading_order': [1]}}},
            'reading order duplicate': {'collections': {'book': {'section': 'book/_index.md', 'reading_order': [
                'book/first.md', 'book/first.md']}}},
        }
        for name, devlab in cases.items():
            with self.subTest(name=name):
                self.assertFalse(self.validator.is_valid({'extra': {'devlab': devlab}}))
        for document in [{'extra': False}, {'extra': {'devlab': []}}]:
            with self.subTest(document=document):
                self.assertFalse(self.validator.is_valid(document))

    def test_typos_in_known_blocks_are_rejected(self):
        cases = [
            {'appearance': {'defaultmode': 'light'}},
            {'docs': {'show_breadcumbs': True}},
            {'docs': {'page_actions': {'edit_Url': '/edit/'}}},
            {'docs': {'section': 'docs/_index.md'}},
            {'navigation': {'link': []}},
            {'navigation': {'links': [{'name': 'Home', 'path': '/', 'kind': 'home'}]}},
            {'collections': {'manual': {'section': 'manual/_index.md', 'show_pagintion': False}}},
            {'collections': {'manual': {'section': 'manual/_index.md', 'page_actions': {'copy_link': True}}}},
        ]
        for devlab in cases:
            with self.subTest(devlab=devlab):
                self.assertFalse(self.validator.is_valid({'extra': {'devlab': devlab}}))

    def test_content_references_are_left_to_the_zola_build(self):
        # JSON Schema cannot inspect the site's content tree or match a link's
        # collection name against another map's keys. The build owns those checks.
        self.assert_valid({'extra': {'devlab': {
            'navigation': {'links': [{'collection': 'not-created-yet'}]},
            'collections': {'manual': {'section': 'not-created-yet/_index.md'}},
        }}})


if __name__ == '__main__':
    unittest.main()
