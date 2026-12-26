"""Check the authored, no-JavaScript scroll-region contract in real builds."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from urllib.parse import urlsplit

from test_theme import Document


REPO = Path(__file__).resolve().parents[1]
ZOLA = os.environ.get('ZOLA_BINARY', 'zola')


class ScrollRegionTests(unittest.TestCase):
    def build(self, body, html_template=False, expected_error=None):
        temporary = tempfile.TemporaryDirectory(prefix='devlab-scroll-')
        self.addCleanup(temporary.cleanup)
        site = Path(temporary.name)
        (site / 'content').mkdir()
        (site / 'themes').mkdir()
        (site / 'themes/devlab-theme').symlink_to(REPO, target_is_directory=True)
        (site / 'zola.toml').write_text('base_url="https://example.test/prefix/"\n'
            'title="Scroll consumer"\ntheme="devlab-theme"\ncompile_sass=true\n')
        front = ''
        if html_template:
            (site / 'templates').mkdir()
            (site / 'templates/scroll-test.html').write_text(
                '{% extends "base.html" %}{% block content %}<article class="content">'
                + body + '</article>{% endblock content %}')
            body = ''
            front = 'template="scroll-test.html"\n'
        (site / 'content/_index.md').write_text('+++\ntitle="Home"\n' + front + '+++\n' + body)
        result = subprocess.run([ZOLA, 'build'], cwd=site, capture_output=True, text=True)
        if expected_error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected_error, result.stdout + result.stderr)
            return None
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return Document((site / 'public/index.html').read_text())

    def test_component_keeps_a_named_focusable_region_and_real_table_in_markdown_and_templates(self):
        body = '''{% <devlab.scroll_region label='Formats & "<em>platforms</em>"'> %}
| Name | Meaning |
| --- | --- |
| Source | Installation files |
{% </devlab.scroll_region> %}'''
        for html_template in [False, True]:
            with self.subTest(html_template=html_template):
                document = self.build(body, html_template=html_template)
                region = document.attributes('div', 'content-scroll-region')[0]
                self.assertEqual(region['role'], 'region')
                self.assertEqual(region['tabindex'], '0')
                self.assertEqual(region['aria-label'], 'Formats & "<em>platforms</em>"')
                self.assertEqual(len(document.attributes('table')), 1)
                self.assertFalse(document.attributes('em'), 'The label became authored HTML')
                self.assertIn('Installation files', ''.join(document.text))

    def test_an_empty_or_whitespace_label_is_rejected(self):
        for label in ['', '  ']:
            with self.subTest(label=label):
                self.build('{% <devlab.scroll_region label="' + label
                           + '"> %}Text.{% </devlab.scroll_region> %}',
                           expected_error='devlab.scroll_region needs a non-empty accessible label.')

    def test_the_enhancement_loads_for_a_real_table_but_not_escaped_table_source(self):
        for body, expected in [('| Name | Value |\n| --- | --- |\n| Source | Archive |', True),
                               ('```html\n<table><tr><td>Literal source</td></tr></table>\n```', False)]:
            with self.subTest(expected=expected):
                document = self.build(body)
                paths = [urlsplit(attrs.get('src', '')).path for attrs in document.attributes('script')]
                self.assertEqual('/prefix/js/content-overflow.js' in paths, expected)


if __name__ == '__main__':
    unittest.main()
