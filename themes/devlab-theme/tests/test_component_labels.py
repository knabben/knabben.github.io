"""Check localized component defaults in real consumer builds with Zola alone."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from html.parser import HTMLParser


REPO = Path(__file__).resolve().parents[1]
ZOLA = os.environ.get("ZOLA_BINARY", "zola")
LABELS = {
    'en': ['Info', 'Warning', 'Error', 'Tip', 'Tabs', 'File tree',
           'Done', 'In progress', 'Planned', 'Blocked', 'Diagram could not be rendered.'],
    'ru': ['Информация', 'Внимание', 'Ошибка', 'Совет', 'Вкладки', 'Дерево файлов',
           'Готово', 'В работе', 'Запланировано', 'Заблокировано', 'Не удалось отобразить диаграмму.'],
    'de': ['Information', 'Warnung', 'Fehler', 'Tipp', 'Registerkarten', 'Dateibaum',
           'Abgeschlossen', 'In Bearbeitung', 'Geplant', 'Blockiert', 'Diagramm konnte nicht dargestellt werden.'],
}


class Document(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.elements = []
        self.labels = {}
        self.stack = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        self.elements.append((tag, attributes))
        if tag not in {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}:
            self.stack.append((tag, attributes.get('class', '').split(), []))

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                for _, classes, parts in self.stack[index:]:
                    for name in classes:
                        self.labels.setdefault(name, []).append(''.join(parts))
                del self.stack[index:]
                break

    def handle_data(self, data):
        for _, _, parts in self.stack:
            parts.append(data)

    def attributes(self, attribute):
        return [attrs[attribute] for _, attrs in self.elements if attribute in attrs]


def components(arguments=''):
    callouts = '\n'.join(
        '{% <devlab.callout type="' + tone + '" ' + arguments + '> %}Body.{% </devlab.callout> %}'
        for tone in ['info', 'warning', 'error', 'tip'])
    milestones = '\n'.join(
        '{% <devlab.timeline_item title="Milestone" status="' + status + '" ' + arguments + '> %}Body.{% </devlab.timeline_item> %}'
        for status in ['done', 'active', 'planned', 'blocked'])
    return callouts + '''
{% <devlab.tabs ''' + arguments + '''> %}
{% <devlab.tab name="One"> %}First.{% </devlab.tab> %}
{% <devlab.tab name="Two"> %}Second.{% </devlab.tab> %}
{% </devlab.tabs> %}
{% <devlab.file_tree ''' + arguments + '''> %}{{<devlab.file name="file.txt" />}}{% </devlab.file_tree> %}
{% <devlab.timeline> %}''' + milestones + '''{% </devlab.timeline> %}
{% <devlab.diagram id="translated" label="Authored diagram" ''' + arguments + '''> %}flowchart TD
A --> B
{% </devlab.diagram> %}
'''


class ComponentLabelTests(unittest.TestCase):
    def build(self, config='', body=None, local_theme=False, html_template=False, component_wrapper=False):
        temporary = tempfile.TemporaryDirectory(prefix='devlab-labels-')
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / 'content').mkdir()
        (root / 'themes').mkdir()
        (root / 'themes/devlab-theme').symlink_to(REPO, target_is_directory=True)
        (root / 'zola.toml').write_text('base_url="https://example.test/prefix/"\n'
            'title="Labels"\ntheme="devlab-theme"\ncompile_sass=true\n'
            '[languages.ru]\n[languages.de]\n[languages.fr]\n' + config)
        if local_theme:
            (root / 'theme.toml').write_text((REPO / 'theme.toml').read_text())
        content = body if body is not None else components()
        template = ''
        if component_wrapper:
            (root / 'templates/components').mkdir(parents=True)
            (root / 'templates/components/wrapper.html').write_text(
                '{% component site.wrapper() %}' + content + '{% endcomponent site.wrapper %}')
            content = '{{<site.wrapper />}}'
        if html_template:
            (root / 'templates').mkdir(exist_ok=True)
            (root / 'templates/component-test.html').write_text(
                '{% extends "base.html" %}{% block content %}' + content + '{% endblock content %}')
            content = ''
            template = 'template="component-test.html"\n'
        for language in ['en', 'ru', 'de', 'fr']:
            suffix = '' if language == 'en' else '.' + language
            (root / f'content/_index{suffix}.md').write_text(
                '+++\ntitle="Components"\n' + template + '+++\n' + content)
        result = subprocess.run([ZOLA, 'build'], cwd=root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return {language: Document((root / 'public' / ('' if language == 'en' else language) / 'index.html').read_text())
                for language in ['en', 'ru', 'de', 'fr']}

    def assert_defaults(self, doc, labels):
        self.assertEqual(doc.labels['callout-title'], labels[:4])
        self.assertEqual(doc.attributes('data-tabs-label'), [labels[4]])
        self.assertEqual(doc.labels['file-tree-label'], [labels[5]])
        self.assertEqual(doc.labels['content-badge'], labels[6:10])
        self.assertEqual(doc.labels['diagram-error-message'], [labels[10]])

    def test_defaults_follow_the_page_language_and_unknown_languages_use_english(self):
        for local_theme in [False, True]:
            with self.subTest(local_theme=local_theme):
                documents = self.build(local_theme=local_theme)
                for language, doc in documents.items():
                    with self.subTest(language=language):
                        self.assert_defaults(doc, LABELS.get(language, LABELS['en']))

    def test_site_overrides_are_escaped_and_missing_keys_keep_their_fallback(self):
        warning = 'Свой & <em>текст</em> "R&D"'
        tabs = 'Shared & "<em>tabs</em>"'
        config = '''
[extra.devlab.i18n.translations.en]
tabs_label = 'Shared & "<em>tabs</em>"'
[extra.devlab.i18n.translations.ru]
callout_warning = 'Свой & <em>текст</em> "R&D"'
[extra.devlab.i18n.translations.fr]
timeline_active = "En cours"
'''
        for html_template in [False, True]:
            with self.subTest(html_template=html_template):
                documents = self.build(config=config, html_template=html_template)
                self.assertEqual(documents['ru'].labels['callout-title'], [LABELS['ru'][0], warning, *LABELS['ru'][2:4]])
                self.assertEqual(documents['ru'].attributes('data-tabs-label'), [LABELS['ru'][4]])
                self.assertEqual(documents['en'].attributes('data-tabs-label'), [tabs])
                self.assertEqual(documents['fr'].attributes('data-tabs-label'), [tabs])
                self.assertEqual(documents['fr'].labels['content-badge'], ['Done', 'En cours', 'Planned', 'Blocked'])
                for doc in documents.values():
                    self.assertFalse(any(tag == 'em' for tag, _ in doc.elements), 'A catalog label became markup')

    def test_explicit_arguments_override_catalogs_and_explicit_empty_labels_stay_empty(self):
        body = '''
{% <devlab.callout title='Written & "<em>title</em>"'> %}Body.{% </devlab.callout> %}
{% <devlab.tabs label='Written & "<em>tabs</em>"'> %}{% <devlab.tab name="One"> %}Body.{% </devlab.tab> %}{% </devlab.tabs> %}
{% <devlab.tabs label=""> %}{% <devlab.tab name="One"> %}Body.{% </devlab.tab> %}{% </devlab.tabs> %}
{% <devlab.file_tree label="Written tree"> %}{{<devlab.file name="file.txt" />}}{% </devlab.file_tree> %}
{% <devlab.file_tree label=""> %}{{<devlab.file name="file.txt" />}}{% </devlab.file_tree> %}
{% <devlab.timeline> %}{% <devlab.timeline_item title="Milestone" label="Written status"> %}Body.{% </devlab.timeline_item> %}{% </devlab.timeline> %}
{% <devlab.diagram id="explicit" label="Diagram" error_message="Written error"> %}flowchart TD
A --> B
{% </devlab.diagram> %}
{% <devlab.diagram id="empty" label="Diagram" error_message=""> %}flowchart TD
A --> B
{% </devlab.diagram> %}
'''
        for doc in self.build(body=body).values():
            self.assertEqual(doc.labels['callout-title'], ['Written & "<em>title</em>"'])
            self.assertEqual(doc.attributes('data-tabs-label'), ['Written & "<em>tabs</em>"', ''])
            self.assertEqual(doc.labels['file-tree-label'], ['Written tree', ''])
            self.assertEqual(doc.labels['content-badge'], ['Written status'])
            self.assertEqual(doc.labels['diagram-error-message'], ['Written error'])
            self.assertFalse(any(tag == 'em' for tag, _ in doc.elements))

    def test_an_explicit_content_language_selects_a_different_catalog(self):
        for doc in self.build(body=components('content_lang="de"')).values():
            self.assert_defaults(doc, LABELS['de'])

    def test_empty_callout_and_timeline_labels_keep_legacy_default_selection(self):
        body = '''
{% <devlab.callout type="unknown" title=""> %}Body.{% </devlab.callout> %}
{% <devlab.timeline> %}{% <devlab.timeline_item title="Milestone" status="unknown" label=""> %}Body.{% </devlab.timeline_item> %}{% </devlab.timeline> %}
'''
        for language, doc in self.build(body=body).items():
            labels = LABELS.get(language, LABELS['en'])
            self.assertEqual(doc.labels['callout-title'], [labels[0]])
            self.assertEqual(doc.labels['content-badge'], [labels[8]])

    def test_components_nested_in_a_site_component_keep_the_page_language(self):
        for language, doc in self.build(component_wrapper=True).items():
            self.assert_defaults(doc, LABELS.get(language, LABELS['en']))


if __name__ == '__main__':
    unittest.main()
