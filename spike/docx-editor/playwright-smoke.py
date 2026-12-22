#!/usr/bin/env python3
"""Browser smoke test for the DOCX editor spike. Requires Playwright + Chromium."""
import functools
import http.server
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import zipfile

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, 'dist')
CHROMIUM = os.environ.get('CHROMIUM_PATH', '/usr/local/bin/chromium')


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    handler = functools.partial(QuietHandler, directory=DIST)
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{port}/'

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM, headless=True, args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1280, 'height': 900})
        external = []
        page.on('request', lambda req: external.append(req.url)
                if req.url.startswith(('http://', 'https://')) and not req.url.startswith(base) else None)
        page.goto(base, wait_until='networkidle', timeout=60000)
        page.wait_for_function(
            "() => window.__docxSpike && window.__docxSpike.status() !== 'loading'",
            timeout=60000)
        assert page.evaluate('window.__docxSpike.status()') == 'ready', page.evaluate('window.__docxSpike.error()')
        assert '这是第一段中文正文' in page.locator('body').inner_text()

        paragraph = page.get_by_text('这是第一段中文正文', exact=False).first
        paragraph.click()
        page.keyboard.press('End')
        page.keyboard.type('【已编辑】')
        page.wait_for_timeout(300)
        assert '【已编辑】' in page.locator('body').inner_text()

        page.keyboard.press('Control+z')
        page.wait_for_timeout(300)
        assert '【已编辑】' not in page.locator('body').inner_text()
        page.keyboard.press('Control+Shift+z')
        page.wait_for_timeout(300)
        assert '【已编辑】' in page.locator('body').inner_text()

        saved = page.evaluate('window.__docxSpike.save()')
        assert saved, 'save() returned no bytes'
        with tempfile.NamedTemporaryFile(suffix='.docx', delete=False) as tmp:
            tmp.write(bytes(saved))
            saved_path = tmp.name
        with zipfile.ZipFile(saved_path) as zf:
            xml = zf.read('word/document.xml').decode('utf-8')
        assert '【已编辑】' in xml

        page.evaluate('(bytes) => window.__docxSpike.load(bytes)', saved)
        page.wait_for_timeout(800)
        assert '【已编辑】' in page.locator('body').inner_text()
        assert not external, f'external requests: {external}'
        print(json.dumps({
            'status': 'ok',
            'savedBytes': len(saved),
            'externalRequests': external,
            'undoRedo': True,
            'reload': True,
        }, ensure_ascii=False))
        browser.close()
    server.shutdown()


if __name__ == '__main__':
    main()
