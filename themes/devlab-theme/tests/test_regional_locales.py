"""Build regional-language consumers and query their real generated indexes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from urllib.parse import urlsplit

from test_theme import Document


REPO = Path(__file__).resolve().parents[1]
ZOLA = os.environ.get('ZOLA_BINARY', 'zola')
NODE = os.environ.get('NODE_BINARY', 'node')
GUIDES = {
    'en': ('Installation', 'installation'),
    'en-US': ('Installation', 'installation'),
    'en-AU': ('Installation', 'installation'),
    'ru-RU': ('Установка', 'установки'),
    'de-DE': ('Übung', 'Übungen'),
}
PLACEHOLDERS = {'en-US': 'Search...', 'ru-RU': 'Поиск...', 'de-DE': 'Suchen...'}
WARNINGS = {'en-US': 'Warning', 'ru-RU': 'Внимание', 'de-DE': 'Warnung'}


def markdown(title, body='', front=''):
    return f'+++\ntitle="{title}"\n{front}\n+++\n{body}\n'


class RegionalLocaleTests(unittest.TestCase):
    def build(self, primary='en', languages=(), config='', files=None, local_theme=False):
        temporary = tempfile.TemporaryDirectory(prefix='devlab-locales-')
        self.addCleanup(temporary.cleanup)
        site = Path(temporary.name)
        (site / 'themes').mkdir()
        (site / 'themes/devlab-theme').symlink_to(REPO, target_is_directory=True)
        base = ('base_url="https://example.test/prefix/"\ntitle="Regional site"\n'
                'description="Regional consumer"\ntheme="devlab-theme"\n'
                'compile_sass=true\nbuild_search_index=true\n'
                f'default_language="{primary}"\n'
                '[search]\nindex_format="elasticlunr_javascript"\n'
                'include_title=true\ninclude_description=true\ninclude_content=true\n')
        for language in languages:
            base += (f'[languages."{language}"]\ntitle="Regional site"\n'
                     'description="Regional consumer"\nbuild_search_index=true\n')
        (site / 'zola.toml').write_text(base + config)
        if local_theme:
            (site / 'theme.toml').write_text((REPO / 'theme.toml').read_text())
        content = {}
        for language in [primary, *languages]:
            suffix = '' if language == primary else '.' + language
            title = GUIDES[language][0]
            body = ('{% <devlab.callout type="warning"> %}Content.{% </devlab.callout> %}\n'
                    '{% <devlab.callout type="info"> %}Content.{% </devlab.callout> %}')
            content[f'content/_index{suffix}.md'] = markdown('Home', body)
            content[f'content/guide{suffix}.md'] = markdown(title, body)
        content.update(files or {})
        for filename, text in content.items():
            target = site / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
        result = subprocess.run([ZOLA, 'build'], cwd=site, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return site / 'public'

    def document(self, output, primary, language, route='guide'):
        prefix = '' if language == primary else language
        return Document((output / prefix / route / 'index.html').read_text())

    def sources(self, document):
        script = next(attrs for attrs in document.attributes('script')
                      if 'data-search-sources' in attrs)
        return json.loads(script['data-search-sources'])

    def assert_pipeline(self, output, language, document, query=None, title=None):
        self.assertIsNotNone(shutil.which(NODE), 'Node.js is required to verify search pipelines')
        title, default_query = GUIDES[language] if title is None else (title, query)
        result = subprocess.run([NODE, str(REPO / 'tests/search_pipeline.cjs'), str(output),
                                 language, query or default_query, title,
                                 json.dumps(self.sources(document))], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, (result.stdout + result.stderr)[-3000:])

    def assert_regional_defaults(self, output, primary, language):
        document = self.document(output, primary, language)
        self.assertEqual(document.attributes('html')[0]['lang'], language)
        self.assertEqual(document.attributes('input', 'site-search-input')[0]['placeholder'],
                         PLACEHOLDERS[language])
        self.assertIn(WARNINGS[language], ''.join(document.text))
        paths = [urlsplit(source).path for source in self.sources(document)]
        self.assertIn(f'/prefix/search_index.{language}.js', paths)
        base = language.split('-')[0]
        if base in {'ru', 'de'}:
            self.assertIn(f'/prefix/vendor/lunr-languages/lunr.{base}.min.js', paths)
        self.assert_pipeline(output, language, document)

    def test_regional_primary_languages_keep_their_full_index_names_and_working_pipelines(self):
        for language in ['en-US', 'ru-RU', 'de-DE']:
            with self.subTest(language=language):
                output = self.build(primary=language)
                self.assert_regional_defaults(output, language, language)

    def test_secondary_regional_languages_keep_routes_and_matching_search_pipelines(self):
        for primary, languages in [('en', ['ru-RU', 'de-DE']), ('ru-RU', ['de-DE'])]:
            with self.subTest(primary=primary):
                output = self.build(primary=primary, languages=languages)
                for language in languages:
                    self.assert_regional_defaults(output, primary, language)

    def test_base_language_script_override_applies_to_a_regional_locale(self):
        config = '''[extra.devlab.search.language_scripts]
ru=["custom-support.js", "base-ru.js"]
'''
        output = self.build(primary='ru-RU', config=config, files={
            'static/custom-support.js': (REPO / 'static/vendor/lunr-languages/lunr.stemmer.support.min.js').read_text(),
            'static/base-ru.js': (REPO / 'static/vendor/lunr-languages/lunr.ru.min.js').read_text(),
        })
        document = self.document(output, 'ru-RU', 'ru-RU')
        paths = [urlsplit(source).path for source in self.sources(document)]
        self.assertEqual(paths[2:4], ['/prefix/custom-support.js', '/prefix/base-ru.js'])
        self.assertFalse(any('/vendor/' in path for path in paths))
        self.assert_pipeline(output, 'ru-RU', document)

    def test_exact_locale_scripts_take_precedence_over_the_base_language(self):
        config = '''[extra.devlab.search.language_scripts]
ru=["missing-base-module.js"]
ru-RU=["custom-support.js", "regional-ru.js"]
'''
        output = self.build(primary='ru-RU', config=config, files={
            'static/custom-support.js': (REPO / 'static/vendor/lunr-languages/lunr.stemmer.support.min.js').read_text(),
            'static/regional-ru.js': (REPO / 'static/vendor/lunr-languages/lunr.ru.min.js').read_text(),
        })
        document = self.document(output, 'ru-RU', 'ru-RU')
        paths = [urlsplit(source).path for source in self.sources(document)]
        self.assertNotIn('/prefix/missing-base-module.js', paths)
        self.assertEqual(paths[2:4], ['/prefix/custom-support.js', '/prefix/regional-ru.js'])
        self.assert_pipeline(output, 'ru-RU', document)

    def test_an_exact_empty_script_list_can_use_an_independent_custom_index(self):
        english = self.build()
        index = (english / 'search_index.en.js').read_text()
        output = self.build(primary='ru-RU', config='''[extra.devlab.search]
index="custom-index.js"
[extra.devlab.search.language_scripts]
ru=["missing-base-module.js"]
ru-RU=[]
''', files={'static/custom-index.js': index})
        document = self.document(output, 'ru-RU', 'ru-RU')
        paths = [urlsplit(source).path for source in self.sources(document)]
        self.assertEqual(paths, ['/prefix/elasticlunr.min.js', '/prefix/custom-index.js', '/prefix/js/search.js'])
        self.assert_pipeline(output, 'ru-RU', document, query='installation', title='Installation')

    def test_locale_catalog_overrides_follow_base_defaults_and_remain_escaped(self):
        config = '''[extra.devlab.i18n.translations.en]
search="Shared English"
callout_info="Shared info"
[extra.devlab.i18n.translations.ru]
search='Base & "<em>search</em>"'
callout_info='Base & <em>info</em>'
callout_warning="Базовое предупреждение"
[extra.devlab.i18n.translations.ru.downloads]
channels="Базовые каналы"
version="Базовая версия"
[extra.devlab.i18n.translations.ru-RU]
search='Regional & "<em>search</em>"'
callout_info='Regional & <em>info</em>'
[extra.devlab.i18n.translations.ru-RU.downloads]
channels='Региональные & <em>каналы</em>'
'''
        template = ('{% extends "base.html" %}{% block content %}'
                    '<p>{{ downloads_ui.channels }}</p><p>{{ downloads_ui.version }}</p>'
                    '{{ section.content | safe }}{% endblock content %}')
        body = ('{% <devlab.callout type="info"> %}Body.{% </devlab.callout> %}'
                '{% <devlab.callout type="warning"> %}Body.{% </devlab.callout> %}'
                '{% <devlab.callout type="error"> %}Body.{% </devlab.callout> %}')
        for local_theme in [False, True]:
            with self.subTest(local_theme=local_theme):
                output = self.build(primary='ru-RU', config=config, local_theme=local_theme, files={
                    'content/_index.md': markdown('Home', body, 'template="locale-labels.html"'),
                    'templates/locale-labels.html': template,
                })
                document = self.document(output, 'ru-RU', 'ru-RU', route='')
                text = ''.join(document.text)
                for label in ['Regional & "<em>search</em>"', 'Regional & <em>info</em>',
                              'Базовое предупреждение', 'Ошибка', 'Региональные & <em>каналы</em>',
                              'Базовая версия']:
                    self.assertIn(label, text)
                self.assertFalse(document.attributes('em'), 'A translation became HTML markup')


if __name__ == '__main__':
    unittest.main()
