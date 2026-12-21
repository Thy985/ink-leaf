"""CSP-safe helpers for the Playwright web regression tests.

The production page carries a strict CSP without ``unsafe-eval``
(``script-src 'self'`` in ``web/index.html``).  Playwright's
``wait_for_function`` with a *string* expression compiles that string in the
page's main world, which the CSP blocks.  The helpers below replace every
string-expression wait with either:

* a DOM marker the app sets after its module has finished —
  ``<body class="ink-app-ready">``, added at the very end of ``web/app.js``;
* a Python-side polling loop that reads a DOM attribute via
  ``page.evaluate`` (an arrow-function string evaluated over the CDP protocol,
  which does not trip the page CSP) — the app mirrors the document text onto
  ``body[data-ink-md]`` after every model commit.

``app_ready`` waits for the marker and lets the mobile viewport adapter's
``requestAnimationFrame`` batch settle.  ``markdown_settled`` and
``markdown_contains`` poll the mirror attribute until it matches.  ``load``
feeds the app through the native file input and then waits on the mirror.
"""
import time

# Re-exported so test files can ``from inktest import load`` without remembering
# the native file-input step.
__all__ = ["app_ready", "markdown_settled", "markdown_contains", "load", "install_fake_ai", "set_ai_mode"]

_READY = "body.ink-app-ready"

# AI is desktop-only; the renderer layer is shared.  For the proposal contracts (item 17B)
# this fakes exactly one boundary — the ``window.desktop.ai`` IPC surface — before ``app.js``
# loads, so ``ai.js`` → proposal store → body decorations all run for real.  Responses are
# programmed per test through ``window.__fakeAI`` (``selection`` / ``review`` hold either a
# value or a function).  Nothing here may fake anything above the bridge: if a test needs a
# shortcut inside the renderer, the test is wrong, not the bridge.
_FAKE_AI = r"""
(() => {
  const store = { selection: null, review: null, calls: [] };
  window.__fakeAI = store;
  // WP5.2/D2：在内存里模拟主进程 changesets.json（sessionStorage 仅用于同一标签页 reload 后模拟「刷新仍可查」）。
  const readPersisted = () => { try { return JSON.parse(sessionStorage.getItem('__fakeAI_changesets') || '[]'); } catch { return []; } };
  const changesets = readPersisted();
  const persistChangesets = () => { try { sessionStorage.setItem('__fakeAI_changesets', JSON.stringify(changesets)); } catch {} };
  const answer = (kind, args) => { store.calls.push({ kind, args }); const r = store[kind]; if (r === undefined) return undefined; return typeof r === 'function' ? r(...args) : r; };
  window.desktop = {
    // The mere presence of window.desktop sends app.js down its desktop boot path
    // (onCommand subscription + perform('restore')).  These two stubs are that path's
    // surface, nothing more: restore answers {ok:false} so no native document is
    // installed and the test keeps loading documents through the file input.
    onCommand: () => () => {},
    // performReply 可被测试覆写为值或 (action, snapshot, params) => 值；默认应答不变。
    perform: async (action, snapshot, params) => {
      let reply;
      if (typeof store.performReply === 'function') reply = store.performReply(action, snapshot, params);
      else if (store.performReply !== undefined) reply = store.performReply;
      else reply = { ok: false, action };
      store.calls.push({ kind: 'perform', action, snapshot, params, reply });
      return reply;
    },
    // Remaining surface app.js calls once desktop exists: state sync on every persist,
    // and the independent image / export / search channels, all answering "unsupported".
    syncState: () => {},
    readImage: async () => ({ ok: false, message: 'fake: unsupported' }),
    writeImage: async () => ({ ok: false, message: 'fake: unsupported' }),
    exportHtml: async () => ({ ok: false, message: 'fake: unsupported' }),
    exportPdf: async () => ({ ok: false, message: 'fake: unsupported' }),
    search: async () => ({ ok: false, message: 'fake: unsupported' }),
    ai: {
      actions: async () => [{ key: 'rewrite', label: '改写' }, { key: 'condense', label: '精简' }, { key: 'expand', label: '扩写' }, { key: 'explain', label: '解释' }, { key: 'logic', label: '检查逻辑' }],
      providerStatus: async () => ({ configured: true, name: 'fake', baseUrl: 'https://fake.invalid/v1', model: 'fake-model' }),
      limits: async () => ({ ok: false }),
      selection: async (...args) => answer('selection', args),
      review: async (...args) => answer('review', args),
      document: async (...args) => answer('document', args),
      // 功能 8 / 9：生成草稿与整理结构化。与既有通道同一伪造口径，测试经 __fakeAI 编程返回值。
      generate: async (...args) => answer('generate', args),
      organize: async (...args) => answer('organize', args),
      analyze: async (...args) => { const r = answer('analyze', args); return r === undefined ? { ok: false, message: 'fake: unsupported' } : r; },
      summarize: async (...args) => { const r = answer('summarize', args); return r === undefined ? { ok: false, message: 'fake: unsupported' } : r; },
      saveProvider: async () => ({ ok: true, status: { configured: true, name: 'fake', baseUrl: 'https://fake.invalid/v1', model: 'fake-model' } }),
      clearProvider: async () => ({ ok: true, status: { configured: false } }),
      // 17C task runtime: exactly the preload surface. Events enter the renderer only through
      // store.emit(payload) — the one place a test plays the main process.
      taskStart: async (...args) => answer('taskStart', args) || { ok: true, taskId: 't_fake01' },
      taskCancel: async (...args) => answer('taskCancel', args) || { ok: true },
      onTaskEvent: (callback) => { store.emit = (payload) => callback(payload); return () => {}; },
      // 22 task history: the fake owns an in-memory list, so the panel exercises the real
      // render path (list → detail → rename → delete) and tests assert what crossed the bridge.
      // Tests seed it through window.__fakeAI.tasks and then push a change notification.
      taskList: async () => ({ ok: true, tasks: store.tasks || [] }),
      taskRename: async (id, title) => {
        const canned = answer('taskRename', [id, title]);
        if (canned) return canned;
        store.tasks = (store.tasks || []).map((task) => task.id === id ? { ...task, title } : task);
        return { ok: true, tasks: store.tasks };
      },
      taskDelete: async (id) => {
        const canned = answer('taskDelete', [id]);
        if (canned) return canned;
        store.tasks = (store.tasks || []).filter((task) => task.id !== id);
        return { ok: true, tasks: store.tasks };
      },
      onTaskChanged: (callback) => { store.emitChanged = (payload) => callback(payload); return () => {}; },
      // D2 变更集：只伪造主进程持久化边界，读写逻辑仍走渲染层真实代码。
      changesetList: async (docKey) => {
        store.calls.push({ kind: 'changesetList', args: [docKey] });
        return { ok: true, changesets: changesets.filter((c) => docKey === undefined || c.doc.docKey === docKey) };
      },
      changesetAdd: async (record) => {
        const canned = await answer('changesetAdd', [record]);
        if (canned && canned.ok === false) return canned;
        changesets.push(JSON.parse(JSON.stringify(record)));
        store.changesets = changesets;
        persistChangesets();
        return { ok: true, changeset: JSON.parse(JSON.stringify(record)) };
      },
      changesetUpdate: async (id, patch) => {
        const item = changesets.find((c) => c.id === id);
        if (!item) return { ok: false, message: '变更集不存在或已被淘汰' };
        Object.assign(item, patch);
        store.changesets = changesets;
        persistChangesets();
        return { ok: true, changeset: JSON.parse(JSON.stringify(item)) };
      },
    },
  };
})();
"""


def install_fake_ai(page):
    """Install the fake ``desktop.ai`` bridge.  Must run before the page's scripts: call it
    on a fresh context page before ``goto``."""
    page.add_init_script(_FAKE_AI)


def set_ai_mode(page, tab, wait=120):
    """打开意图胶囊菜单并选中模式（WP4.1：6 个模式收进 #ai-mode-menu 下拉）。"""
    menu_item = page.locator(f'#ai-mode-menu .ai-tab[data-tab="{tab}"]')
    if not menu_item.is_visible():
        page.locator("#ai-mode-btn").click()
    menu_item.click()
    page.wait_for_timeout(wait)


def app_ready(page, timeout=30000):
    """Block until the web app module has finished and the editor is live.

    The marker class is added at the end of ``web/app.js`` — the same point
    where ``window.inkstone`` is installed — so waiting on the DOM is
    equivalent to the old ``wait_for_function('Boolean(window.inkstone)')``
    without any string evaluation in the page.
    """
    page.wait_for_selector(_READY, state="attached", timeout=timeout)
    # One extra animation frame after the marker flips: the mobile adapter
    # batches its viewport work through requestAnimationFrame.
    page.wait_for_function(
        "() => new Promise((r) => requestAnimationFrame(() => r(true)))",
        timeout=5000,
    )


def _ink_md(page):
    """Read the document text the app mirrored onto ``body[data-ink-md]``.

    The mirror substitutes ``\\n`` with U+0001 so the attribute stays a single
    line; compare against that form, not the raw document text.
    """
    value = page.evaluate("() => document.body.dataset.inkMd || ''")
    return value.replace("\u0001", "\n")


def markdown_settled(page, expected, timeout=30000, interval=0.05):
    """Poll until the app's document text equals ``expected`` exactly.

    Replacement for ``wait_for_function("(v) => window.inkstone.getMarkdown()
    === v", arg=expected)``: the DOM mirror updates on every model commit, so
    reading it through CDP is safe under the strict CSP.
    """
    marker = expected.replace("\n", "\u0001").replace("\r\n", "\u0001")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        raw = page.evaluate("() => document.body.dataset.inkMd || ''")
        if raw == marker:
            return True
        time.sleep(interval)
    raise TimeoutError(f"markdown did not settle to {expected!r} within {timeout}s")


def markdown_contains(page, needle, timeout=30000, interval=0.05):
    """Poll until the app's document text contains ``needle``.

    Replacement for ``wait_for_function("window.inkstone.getMarkdown()
    .includes(...)")``: the substring check runs against the DOM mirror, not
    in the page.
    """
    # The mirror stores \n as \u0001, so convert the needle to match
    marker_needle = needle.replace("\n", "\u0001")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        raw = page.evaluate("() => document.body.dataset.inkMd || ''")
        if marker_needle in raw:
            return True
        time.sleep(interval)
    raise TimeoutError(f"markdown did not contain {needle!r} within {timeout}s")


def load(page, raw, name="测试.md", mime="text/markdown"):
    """Import ``raw`` through the native file input and wait until the open has run.

    ``markdown_settled`` alone is not enough: when the document already holds the
    same text, the mirror matches *before* the asynchronous open handler has run,
    so the helper can return while the app is still reading the file.  The late
    ``已打开`` toast then overwrites whatever toast the caller just asserted on —
    flaky on a loaded CI runner.  Clear the toast first and wait for the open to
    report itself, so callers always return after the open has been applied.
    """
    target = raw.replace("\r\n", "\n").replace("\r", "\n")
    marker = target.replace("\n", "\u0001")
    page.evaluate("() => { document.getElementById('toast').textContent = ''; }")
    page.locator("#file-input").set_input_files(
        {"name": name, "mimeType": mime, "buffer": raw.encode("utf-8")}
    )
    state = {}
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = page.evaluate(
            "() => ({ md: document.body.dataset.inkMd || '',"
            " toast: document.getElementById('toast').textContent })"
        )
        if state["md"] == marker and state["toast"].startswith("已打开"):
            return True
        time.sleep(0.05)
    raise TimeoutError(f"打开文件后文档未就绪：md={state.get('md')!r} toast={state.get('toast')!r}")
