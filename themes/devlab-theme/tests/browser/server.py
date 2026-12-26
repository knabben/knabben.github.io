"""Build a disposable theme consumer and serve it with a strict script CSP.

Run directly with Python 3.11+ and Zola 0.23.6+, or let Playwright start it.
No files are generated in the theme checkout or the fixture directory.
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
POLICY = ("default-src 'self'; script-src 'self'; style-src 'self'; "
          "img-src 'self' data:; object-src 'none'; base-uri 'self'")


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # This page exercises Zola's real inline syntax colors. Other routes
        # keep the stricter style policy used by the existing CSP scenarios.
        policy = POLICY
        if self.path.split('?', 1)[0].startswith('/smoke/contrast/'):
            policy = policy.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        self.send_header('Content-Security-Policy', policy)
        super().end_headers()

    def log_message(self, format, *args):
        # Playwright reports failed requests with the scenario that caused them.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=4174)
    args = parser.parse_args()
    base_url = f'http://127.0.0.1:{args.port}/smoke/'

    with tempfile.TemporaryDirectory(prefix='devlab-browser-') as temporary:
        root = Path(temporary)
        site = root / 'site'
        shutil.copytree(HERE / 'fixture', site)
        (site / 'themes').mkdir()
        (site / 'themes/devlab-theme').symlink_to(REPO, target_is_directory=True)
        subprocess.run([os.environ.get('ZOLA_BINARY', 'zola'), 'build',
                        '--base-url', base_url], cwd=site, check=True)
        web = root / 'web'
        web.mkdir()
        (web / 'smoke').symlink_to(site / 'public', target_is_directory=True)
        handler = partial(Handler, directory=str(web))
        with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
            print(f'Browser fixture ready at {base_url}', flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == '__main__':
    main()
