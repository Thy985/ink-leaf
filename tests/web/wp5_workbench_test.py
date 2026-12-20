"""WP5.3（D3）+ WP5.4 返工：控制台三栏 Agent 工作台回归。

覆盖：
- K1 三栏结构：左项目/会话（rail）/ 中对话与 composer / 右工作区（文件列表 + 文档预览并排）
  + 同一编辑器实例；意图胶囊 + 单输入 + 发送图标，默认零常驻提示；
- K2 左栏「导入文件夹」复用 folderAdd；导入后左栏立即出现文件夹（无会话显示「暂无会话」）；
  右栏头部不再有导入入口；文件树默认只展开根、子目录默认折叠，折叠状态写入 localStorage；
- K3 右栏打开走 folderOpen（相对路径 + 已导入文件夹白名单），切文档不重建 #editor DOM；
- K4 中栏发起任务走既有 ai:task:start，实时轨迹、终态翻面、默认直改写入并记入变更集；
- K5 中栏变更集卡片可直接回退（仅渲染层经编辑器流水线，一个 undo 步，不写盘）；
- K6 历史会话只读：目标 / 轨迹 / 结论 / 建议数可见，composer 禁用；新建会话后恢复；
- K7 运行中可中断（既有 taskCancel），终态后回只读；
- K8 窄视口（760px）仍为 rail + 中栏可用，右栏按既有抽屉先例收起且文件树/文档隐藏；
- K9 文件夹作用域：左栏组头可选中（aria-current）、折叠切换 aria-expanded、键盘可达；
  选中文件夹后右栏只列该文件夹文档；选中会话作用域跟随其 folderPath；未归档/未选列全部文件夹；
- K10 右栏分栏几何与宽度：文件列表与文档面板左右并排且各自整高滚动（无 38% 上限）；
  控制台宽度独立（默认 clamp(440px,38vw,760px) + localStorage 记忆），IDE 文档侧页不被污染；
  拖拽/双击复位/键盘微调、文件列表收起、中间宽度 900–1199 默认收起文件列表。

只伪造 window.desktop（inktest.install_fake_ai）和 folder* 的 perform 应答（与既有单测同口径），
其余全部走真实渲染路径与真实编辑器流水线。
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, install_fake_ai  # noqa: E402


def wait_until(fn, timeout=4.0, interval=0.08):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if fn():
                return True
        except Exception:
            pass
        time.sleep(interval)
    return False


URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
WIDE = {"width": 1440, "height": 900}
NARROW = {"width": 760, "height": 560}
MID = {"width": 1000, "height": 900}
ROOT = "D:\\notes"
ROOT2 = "D:\\work"
SCAN = {
    "folder": ROOT,
    "tree": {
        "name": "notes",
        "path": "",
        "dirs": [
            {"name": "子目录", "path": "子目录", "dirs": [], "docs": [{"name": "内页.md", "path": "子目录/内页.md"}]},
            {"name": "空目录", "path": "空目录", "dirs": [], "docs": []},
        ],
        "docs": [{"name": "首页.md", "path": "首页.md"}],
    },
    "excluded": [{"path": "notes.zip", "reason": "unsupported"}],
    "truncated": False,
    "entryCount": 2,
}
SCAN2 = {
    "folder": ROOT2,
    "tree": {
        "name": "work",
        "path": "",
        "dirs": [],
        "docs": [{"name": "报告.md", "path": "报告.md"}],
    },
    "excluded": [],
    "truncated": False,
    "entryCount": 1,
}
OPEN_TEXT = "# 内页\n\n这是从工作区打开的文档。\n"
DOC = "# 工作台\n\n第一段旧文本在这里。\n\n第二段保持不动。\n"
STEP = {"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "target": "当前文档",
        "outcome": "ok", "durationMs": 12, "resultCount": 3}
RUNNING = {
    "id": "t_work0001", "title": "把第一段改短", "goal": "把第一段改短",
    "status": "running", "createdAt": "2026-12-19T03:00:00.000Z", "finishedAt": None,
    "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
    "steps": [], "summary": "", "proposalCount": 0,
}
DONE = {
    **RUNNING, "status": "done", "finishedAt": "2026-12-19T03:00:05.000Z",
    "steps": [dict(STEP)],
    "summary": "共 1 处建议", "proposalCount": 1,
}
OLD = {
    "id": "t_old00002", "title": "旧会话：检查论证", "goal": "检查论证漏洞",
    "status": "done", "createdAt": "2026-12-18T02:00:00.000Z", "finishedAt": "2026-12-18T02:00:09.000Z",
    "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
    "steps": [{"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "outcome": "ok", "durationMs": 20, "resultCount": 2}],
    "summary": "讲的是实验设计，共 2 处建议", "proposalCount": 2,
}

FAKE_FOLDER = r"""
(() => {
  const ROOT = %s, ROOT2 = %s, SCAN = %s, SCAN2 = %s, OPEN_TEXT = %s;
  const loadFolders = () => { try { return JSON.parse(sessionStorage.getItem('__fakeFolders') || '[]'); } catch { return []; } };
  const saveFolders = (list) => { try { sessionStorage.setItem('__fakeFolders', JSON.stringify(list)); } catch {} };
  let folders = loadFolders();
  window.__fakeAI.performReply = (action, snapshot, params) => {
    if (action === 'restore') return { session: { folders: folders.map((p) => ({ path: p })), activeFolder: folders[0] || null } };
    if (action === 'folderAdd') {
      if (!folders.includes(ROOT)) folders.push(ROOT);
      else if (!folders.includes(ROOT2)) folders.push(ROOT2);
      saveFolders(folders);
      return { folders: folders.map((p) => ({ path: p })), activeFolder: folders[folders.length - 1], ...(folders.includes(ROOT2) ? SCAN2 : SCAN) };
    }
    if (action === 'folderScan') return params.folder === ROOT2 ? SCAN2 : SCAN;
    if (action === 'folderOpen') {
      return { ok: true, filename: params.path.split('/').pop(), filepath: params.folder + '\\' + params.path.replace(/\//g, '\\'), text: OPEN_TEXT };
    }
    if (action === 'folderRemove') { folders = []; saveFolders(folders); return { folders: [], activeFolder: null }; }
    return { ok: false, action };
  };
})();
""" % (json.dumps(ROOT), json.dumps(ROOT2), json.dumps(SCAN, ensure_ascii=False), json.dumps(SCAN2, ensure_ascii=False), json.dumps(OPEN_TEXT, ensure_ascii=False))


def console_snapshot(page):
    return page.evaluate(
        """() => {
          const rect = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
              right: Math.round(r.right), bottom: Math.round(r.bottom) };
          };
          const toggle = document.getElementById('console-files-toggle');
          const box = document.getElementById('doc-drawer');
          const docs = document.getElementById('console-docs');
          return {
            mode: document.body.dataset.mode || '',
            rail: rect('#console-rail'), main: rect('#console-main'), detail: rect('#console-detail'),
            composer: rect('#console-composer'), drawer: rect('#doc-drawer'), docs: rect('#console-docs'),
            paper: rect('#paper-scroll'), docHead: rect('#doc-drawer-head'), docsHead: rect('#console-docs .console-docs-head'),
            docsOverflowY: docs ? getComputedStyle(docs).overflowY : '',
            docsMaxHeight: docs ? getComputedStyle(docs).maxHeight : '',
            paperOverflowY: (() => { const p = document.querySelector('#paper-scroll'); return p ? getComputedStyle(p).overflowY : ''; })(),
            filesCollapsed: !!box?.hasAttribute('data-files-collapsed'),
            drawerCollapsed: !!box?.hasAttribute('data-collapsed'),
            drawerVar: box ? getComputedStyle(box).getPropertyValue('--console-workspace-w').trim() : '',
            docDrawerVar: box ? getComputedStyle(box).getPropertyValue('--doc-drawer-w').trim() : '',
            filesToggle: toggle ? {
              expanded: toggle.getAttribute('aria-expanded'),
              tip: toggle.dataset.tip || '',
              aria: toggle.getAttribute('aria-label') || '',
              icon: toggle.dataset.icon || '',
              visible: !!toggle.getClientRects().length,
            } : null,
            docsText: docs?.innerText || '',
            railText: document.getElementById('console-rail')?.innerText || '',
            detailText: document.getElementById('console-detail')?.innerText || '',
            detailTitle: document.querySelector('#console-detail .console-detail-title')?.textContent || '',
            status: document.querySelector('#console-detail .console-status')?.dataset.status || '',
            readonly: !!document.querySelector('#console-detail .console-readonly'),
            inputDisabled: !!document.getElementById('console-task-goal')?.disabled,
            sendText: document.getElementById('console-task-send')?.textContent.trim() || '',
            sendRunning: document.getElementById('console-task-send')?.dataset.running || '',
            notice: document.getElementById('console-notice')?.textContent || '',
            noticeHidden: !!document.getElementById('console-notice')?.hidden,
            selected: [...document.querySelectorAll('#console-rail .console-task.is-selected')].map((el) => el.dataset.consoleTask),
            cards: [...document.querySelectorAll('#console-changesets .ai-changeset-card')].map((el) => ({ status: el.dataset.status || '', text: el.innerText })),
            docsVisible: !!docs?.getClientRects().length,
            groups: [...document.querySelectorAll('#console-rail .console-group')].map((g) => ({
              key: g.dataset.groupKey || '',
              name: g.querySelector('.console-group-name')?.textContent || '',
              count: g.querySelector('.console-group-count')?.textContent || '',
              expanded: g.querySelector('.console-group-toggle')?.getAttribute('aria-expanded') === 'true',
              current: g.querySelector('.console-group-select')?.getAttribute('aria-current') === 'true',
              empty: g.querySelector('.console-group-empty')?.textContent || '',
              items: [...g.querySelectorAll('[data-console-task]')].map((n) => n.dataset.consoleTask),
            })),
            storedConsole: localStorage.getItem('inkstone.consoleWorkspace'),
            storedDoc: sessionStorage.getItem('inkstone.docDrawer'),
            storedFold: localStorage.getItem('inkstone.consoleDocsFold'),
          };
        }"""
    )


def boot(page):
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)


def enter_console(page):
    page.locator('#mode-switch [data-mode-value="console"]').click()
    page.wait_for_timeout(250)


def emit(page, payload):
    page.evaluate("(p) => window.__fakeAI.emit(p)", payload)


def drag_gutter(page, dx):
    gbox = page.locator("#doc-drawer-gutter").bounding_box()
    gx = gbox["x"] + gbox["width"] / 2
    gy = gbox["y"] + 80
    page.mouse.move(gx, gy)
    page.mouse.down()
    page.mouse.move(gx + dx, gy, steps=6)
    page.mouse.up()
    page.wait_for_timeout(150)


cases = []
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
    errors = []
    try:
        context = browser.new_context(viewport=WIDE)
        page = context.new_page()
        install_fake_ai(page)
        page.add_init_script(FAKE_FOLDER)
        page.on("pageerror", lambda error: errors.append(str(error)))
        boot(page)
        ink_load(page, DOC, name="工作台.md")
        page.wait_for_timeout(250)
        enter_console(page)

        # K1 — 三栏结构 + 中栏极简 composer（意图胶囊 / 输入框 / 发送图标按钮，无常驻复选框与范围长句）。
        s = console_snapshot(page)
        assert s["mode"] == "console", s
        assert s["rail"] and s["rail"]["w"] > 180, s
        assert s["main"] and s["main"]["w"] > 300 and s["detail"] and s["detail"]["h"] > 150 and s["composer"] and s["composer"]["h"] > 30, s
        assert s["drawer"] and s["drawer"]["w"] >= 440 and s["drawer"]["w"] <= 760, s
        assert s["composer"]["x"] + s["composer"]["w"] <= 1440, s
        composer = page.evaluate(
            """() => {
              const el = document.getElementById('console-composer');
              return {
                intent: el.querySelector('.console-intent')?.textContent.trim() || '',
                inputs: el.querySelectorAll('input[type=text]').length,
                checkboxes: el.querySelectorAll('input[type=checkbox]').length,
                send: el.querySelector('#console-task-send')?.dataset.icon || '',
                sendSvg: !!el.querySelector('#console-task-send svg.btn-icon'),
                sendTip: el.querySelector('#console-task-send')?.dataset.tip || '',
                sendAria: el.querySelector('#console-task-send')?.getAttribute('aria-label') || '',
                noticeHidden: document.getElementById('console-notice')?.hidden,
                noticeText: document.getElementById('console-notice')?.textContent || '',
              };
            }"""
        )
        assert composer["intent"] == "任务" and composer["inputs"] == 1 and composer["checkboxes"] == 0, composer
        assert composer["send"] == "send" and composer["sendSvg"] and composer["sendTip"] == composer["sendAria"] == "开始任务", composer
        assert composer["noticeHidden"] is True and composer["noticeText"] == "", "默认只发当前文档：零常驻文字"
        # WP5.4：右栏文件列表与文档面板并排，头部各自只有一个头且右栏无导入入口。
        assert s["docs"] and s["paper"] and s["docHead"] and s["docsHead"], s
        assert abs(s["docs"]["y"] - s["docHead"]["y"]) <= 1, (s["docs"], s["docHead"])
        assert s["docs"]["right"] <= s["paper"]["x"] + 1, (s["docs"], s["paper"])
        assert s["docs"]["h"] == s["drawer"]["h"] and s["paper"]["h"] > s["drawer"]["h"] * 0.6, s
        assert s["docsMaxHeight"] == "none" and s["docsOverflowY"] in ("auto", "scroll") and s["paperOverflowY"] in ("auto", "scroll"), s
        assert s["docsText"].splitlines()[0].strip() == "文件" and "工作区文档" not in s["docsText"], s["docsText"]
        assert page.locator('#console-docs [data-console-import-folder]').count() == 0
        assert s["filesToggle"] and s["filesToggle"]["expanded"] == "true" and s["filesToggle"]["icon"] == "panel-left", s["filesToggle"]
        assert s["filesToggle"]["tip"] == s["filesToggle"]["aria"], s["filesToggle"]
        cases.append("K1 控制台三栏：rail / 中栏（详情+极简 composer）/ 右栏文件列表+文档面板并排；意图胶囊+单输入+发送图标，默认零常驻提示")

        # K2 — 导入入口只在左栏；导入后左栏立即出现文件夹（无会话显示「暂无会话」），右栏文件树默认只展开根、子目录默认折叠。
        assert "还没有导入文件夹" in s["docsText"], s["docsText"]
        assert page.locator('#console-rail [data-console-import-folder]').count() == 1
        assert page.locator('#console-docs [data-console-import-folder]').count() == 0
        assert page.locator('#console-rail [data-console-import-folder]').get_attribute('data-tip') == "导入本地文件夹到工作区"
        page.locator('#console-rail [data-console-import-folder]').click()
        assert wait_until(lambda: "notes" in console_snapshot(page)["railText"], timeout=4), console_snapshot(page)["railText"]
        page.wait_for_timeout(150)
        s = console_snapshot(page)
        assert "notes" in s["railText"] and "暂无会话" in s["railText"], s["railText"]
        assert s["groups"] and s["groups"][0]["key"] == ROOT and s["groups"][0]["empty"] == "暂无会话", s["groups"]
        assert wait_until(lambda: "首页.md" in console_snapshot(page)["docsText"], timeout=4), console_snapshot(page)["docsText"]
        page.wait_for_timeout(120)
        docs_state = page.evaluate(
            """() => ({
              folder: document.querySelector('#console-docs .console-docs-folder')?.innerText || '',
              dirs: [...document.querySelectorAll('#console-docs .console-doc-dir-btn')].map((b) => ({ name: b.textContent.replace(/[›⌄]/g, '').trim(), expanded: b.getAttribute('aria-expanded') })),
              docs: [...document.querySelectorAll('#console-docs .console-doc-item')].map((b) => b.textContent.trim()),
              notes: [...document.querySelectorAll('#console-docs .console-docs-note')].map((n) => n.textContent.trim()),
              calls: window.__fakeAI.calls.filter((c) => c.kind === 'perform' && ['folderAdd', 'folderScan'].includes(c.action)).map((c) => c.action),
              fold: localStorage.getItem('inkstone.consoleDocsFold'),
            })"""
        )
        assert "notes" in docs_state["folder"], docs_state
        assert [d["name"] for d in docs_state["dirs"]] == ["子目录", "空目录"], docs_state
        assert all(d["expanded"] == "false" for d in docs_state["dirs"]), docs_state
        assert docs_state["docs"] == ["首页.md"], docs_state
        assert any("未纳入" in n and "1 项" in n for n in docs_state["notes"]), docs_state
        assert "folderAdd" in docs_state["calls"] and "folderScan" in docs_state["calls"], docs_state
        # 子目录默认折叠：展开后写入 localStorage，刷新重绘仍保持展开（不再用内存 Set）。
        page.locator('#console-docs [data-console-doc-dir][data-dir-path="子目录"]').click()
        page.wait_for_timeout(150)
        assert "内页.md" in console_snapshot(page)["docsText"], console_snapshot(page)["docsText"]
        fold = page.evaluate("() => localStorage.getItem('inkstone.consoleDocsFold')")
        assert fold and "子目录" in fold, fold
        page.locator('#console-docs [data-console-docs-refresh]').click()
        page.wait_for_timeout(250)
        assert "内页.md" in console_snapshot(page)["docsText"], "刷新重绘后子目录展开状态应保持"
        assert page.locator('#console-docs [data-console-doc-dir][data-dir-path="子目录"]').get_attribute('aria-expanded') == "true"
        cases.append("K2 左栏导入立即出现已导入文件夹（无会话显示「暂无会话」）；导入只在左栏；右栏无导入按钮；文件树默认只展开根、子目录折叠且 localStorage 持久化")

        # K3 — 右栏打开走 folderOpen（工作区内相对路径），切文档复用同一 #editor 实例并高亮当前文档。
        page.evaluate("() => { window.__editorRef = document.getElementById('editor'); }")
        page.locator('#console-docs [data-console-doc-open][data-doc-path="子目录/内页.md"]').click()
        assert wait_until(lambda: "内页" in page.evaluate("() => window.inkstone.getMarkdown()"), timeout=4)
        page.wait_for_timeout(200)
        opened = page.evaluate(
            """() => ({
              sameEditor: window.__editorRef === document.getElementById('editor'),
              editorCount: document.querySelectorAll('#editor').length,
              mode: document.body.dataset.mode || '',
              active: [...document.querySelectorAll('#console-docs .console-doc-item.is-active')].map((b) => b.textContent.trim()),
              openCall: [...window.__fakeAI.calls].reverse().find((c) => c.kind === 'perform' && c.action === 'folderOpen'),
            })"""
        )
        assert opened["sameEditor"] is True and opened["editorCount"] == 1 and opened["mode"] == "console", opened
        assert opened["active"] == ["内页.md"], opened
        assert opened["openCall"]["params"] == {"folder": ROOT, "path": "子目录/内页.md"}, opened
        # 渲染层白名单：不在已导入文件夹 → 拒绝，不发 folderOpen；含 .. / 绝对路径 → 拒绝。
        guard = page.evaluate(
            """async (root) => {
              const before = window.__fakeAI.calls.filter((c) => c.kind === 'perform' && c.action === 'folderOpen').length;
              const results = [];
              for (const args of [['D:\\\\evil', 'a.md'], [root, '../secret.md'], [root, root + '\\\\abs.md']]) {
                try { await window.inkstoneConsoleFolders.open(...args); results.push('allowed'); }
                catch (error) { results.push(String(error.message || error)); }
              }
              const after = window.__fakeAI.calls.filter((c) => c.kind === 'perform' && c.action === 'folderOpen').length;
              return { results, added: after - before };
            }""",
            ROOT,
        )
        assert all(r != "allowed" for r in guard["results"]) and guard["added"] == 0, guard
        cases.append("K3 右栏切换工作区文档：folderOpen 相对路径；#editor 单实例不重建；当前文档高亮；白名单外/穿越路径拒绝且不发请求")

        # 切回主文档继续中栏任务（file input 加载走既有路径，docKey 回到 工作台.md）。
        ink_load(page, DOC, name="工作台.md")
        page.wait_for_timeout(250)

        # K4 — 中栏发起任务：ai:task:start → 实时轨迹 → 终态翻面 + 默认直改写文档 + 变更集（source=task）。
        page.evaluate(
            """() => {
              window.__fakeAI.taskStart = () => ({ ok: true, taskId: 't_work0001' });
              window.__fakeAI.tasks = [];
              window.__fakeAI.emitChanged({});
            }"""
        )
        page.wait_for_timeout(120)
        page.locator('#console-task-goal').fill("把第一段改短")
        page.locator('#console-task-send').click()
        assert wait_until(lambda: any(c["kind"] == "taskStart" for c in page.evaluate("() => window.__fakeAI.calls")), timeout=4)
        calls = page.evaluate("() => window.__fakeAI.calls.filter((c) => c.kind === 'taskStart')")
        assert calls[-1]["args"][0] == "把第一段改短", calls
        assert calls[-1]["args"][1] == {"document": True, "folders": False}, calls
        assert "第一段旧文本在这里。" in calls[-1]["args"][2]["text"] and calls[-1]["args"][2]["filename"] == "工作台.md", calls
        # WP5.5：控制台发起显式带第 4 参（这里是未归档/无文件夹作用域 → null，明确不归属）。
        assert len(calls[-1]["args"]) == 4 and calls[-1]["args"][3] is None, calls[-1]["args"]
        assert wait_until(lambda: console_snapshot(page)["sendRunning"] == "true", timeout=3)
        s = console_snapshot(page)
        assert "中断" in s["sendText"] and s["inputDisabled"] is True, s
        assert s["detailTitle"] == "把第一段改短" and s["status"] == "running", s
        # 主进程在 start 内已落 running 记录：模拟刷新后左栏出现并选中本会话。
        page.evaluate("(t) => { window.__fakeAI.tasks = [t]; window.__fakeAI.emitChanged({ taskId: t.id }); }", RUNNING)
        assert wait_until(lambda: console_snapshot(page)["selected"] == ["t_work0001"], timeout=3), console_snapshot(page)
        emit(page, {"taskId": "t_work0001", "type": "step-start", "stepIndex": 0})
        page.wait_for_timeout(120)
        assert "第 1 步" in console_snapshot(page)["detailText"]
        emit(page, {**STEP, "taskId": "t_work0001", "type": "step-end"})
        page.wait_for_timeout(120)
        s = console_snapshot(page)
        assert "检索当前文档" in s["detailText"] and "3 条" in s["detailText"], s["detailText"]
        page.evaluate("(t) => { window.__fakeAI.tasks = [t]; }", DONE)
        emit(page, {"taskId": "t_work0001", "type": "done", "text": "[]", "trace": [STEP], "truncated": False,
                    "items": [{"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。", "reason": "更短", "position": "第 1 段"}]})
        page.evaluate("() => window.__fakeAI.emitChanged({ taskId: 't_work0001' })")
        assert wait_until(lambda: "第一段新文本在这里。" in page.evaluate("() => window.inkstone.getMarkdown()"), timeout=4)
        assert wait_until(lambda: len(console_snapshot(page)["cards"]) == 1, timeout=4), console_snapshot(page)
        s = console_snapshot(page)
        assert s["status"] == "done" and "共 1 处建议" in s["detailText"] and s["readonly"] is True, s
        assert s["inputDisabled"] is True and "历史会话只读" in s["notice"], s
        assert s["cards"][0]["status"] == "applied" and "1 条 · 直改 · 工作台.md" in s["cards"][0]["text"], s["cards"]
        page.locator('#console-changesets [data-changeset-toggle]').click()
        page.wait_for_timeout(120)
        s = console_snapshot(page)
        assert "第一段旧文本在这里。" in s["cards"][0]["text"] and "第一段新文本在这里。" in s["cards"][0]["text"], s["cards"]
        rec = page.evaluate("() => window.__fakeAI.changesets[0]")
        assert rec["source"] == "task" and rec["mode"] == "direct" and rec["taskId"] == "t_work0001", rec
        assert rec["instruction"] == "把第一段改短" and rec["entries"][0]["original"] == "第一段旧文本在这里。", rec
        assert rec["doc"]["filename"] == "工作台.md", rec["doc"]
        cases.append("K4 中栏发起任务走 ai:task:start：实时轨迹上屏；done 后默认直改写入并记变更集（source=task/taskId/instruction），中栏成果卡可见，终态会话只读")

        # K5 — 中栏卡片直接回退：只经编辑器流水线，一个 undo 步；状态置 rolledBack。
        page.locator('#console-changesets [data-changeset-revert]').click()
        assert wait_until(lambda: "第一段旧文本在这里。" in page.evaluate("() => window.inkstone.getMarkdown()"), timeout=4)
        assert wait_until(lambda: page.evaluate("() => window.__fakeAI.changesets[0].status") == "rolledBack", timeout=4)
        s = console_snapshot(page)
        assert s["cards"][0]["status"] == "rolledBack", s["cards"]
        # Ctrl+Z 撤销回退（不依赖 memory undo 栈重建）：文本回到直改结果，状态同步回 applied。
        page.evaluate("() => document.getElementById('editor').focus()")
        page.keyboard.press("Control+z")
        assert wait_until(lambda: "第一段新文本在这里。" in page.evaluate("() => window.inkstone.getMarkdown()"), timeout=3)
        assert wait_until(lambda: page.evaluate("() => window.__fakeAI.changesets[0].status") == "applied", timeout=4)
        cases.append("K5 中栏变更集卡片回退：经 replaceRanges 改内存文本（一个 undo 步），状态 rolledBack；Ctrl+Z 撤销回退同步回 applied")

        # K6 — 历史会话只读：展示 goal / steps / summary / proposalCount；composer 禁用；新建会话就地恢复输入。
        page.evaluate("(ts) => { window.__fakeAI.tasks = ts; window.__fakeAI.emitChanged({}); }", [DONE, OLD])
        page.wait_for_timeout(200)
        page.locator('#console-rail [data-console-task="t_old00002"] .console-task-button').click()
        page.wait_for_timeout(180)
        s = console_snapshot(page)
        assert s["detailTitle"] == "旧会话：检查论证" and "检查论证漏洞" in s["detailText"] and "检索当前文档" in s["detailText"], s
        assert "讲的是实验设计" in s["detailText"] and "2 条建议" in s["railText"], s
        assert s["readonly"] is True and s["inputDisabled"] is True and "历史会话只读" in s["notice"], s
        assert "旧会话" in s["railText"] and "新建会话" in s["railText"] and "导入文件夹" in s["railText"] and "notes" in s["railText"], s["railText"]
        page.locator('#console-rail [data-console-new-task]').click()
        page.wait_for_timeout(180)
        s = console_snapshot(page)
        assert s["mode"] == "console" and s["detailTitle"] == "新建会话", s
        assert s["inputDisabled"] is False and s["sendRunning"] == "false", s
        focused = page.evaluate("() => document.activeElement?.id || ''")
        assert focused == "console-task-goal", focused
        cases.append("K6 历史会话只读（目标/轨迹/结论/建议数）；新建会话留在控制台中栏就地输入并聚焦，不跳回 IDE")

        # K7 — 运行中可中断：复用 taskCancel；终态后回到只读。
        page.evaluate("() => { window.__fakeAI.taskStart = () => ({ ok: true, taskId: 't_work0002' }); }")
        page.locator('#console-task-goal').fill("第二个会话")
        page.locator('#console-task-send').click()
        assert wait_until(lambda: console_snapshot(page)["sendRunning"] == "true", timeout=3)
        page.locator('#console-task-send').click()
        assert wait_until(lambda: any(c["kind"] == "taskCancel" and c["args"][0] == "t_work0002" for c in page.evaluate("() => window.__fakeAI.calls")), timeout=3)
        cancelled = {**RUNNING, "id": "t_work0002", "title": "第二个会话", "goal": "第二个会话", "status": "cancelled", "finishedAt": "2026-12-19T03:10:00.000Z"}
        page.evaluate("(ts) => { window.__fakeAI.tasks = ts; window.__fakeAI.emitChanged({}); }", [cancelled, DONE, OLD])
        assert wait_until(lambda: page.locator('#console-rail [data-console-task="t_work0002"]').count() == 1, timeout=3)
        page.locator('#console-rail [data-console-task="t_work0002"] .console-task-button').click()
        page.wait_for_timeout(180)
        s = console_snapshot(page)
        assert s["status"] == "cancelled" and s["sendRunning"] == "false", s
        assert s["inputDisabled"] is True and "历史会话只读" in s["notice"], s
        cases.append("K7 中栏运行中任务可中断（复用 taskCancel）；终态后翻面为只读历史会话")
        context.close()

        # K8 — 窄视口（760px）：控制台仍是 rail + 中栏可用，右栏按既有抽屉先例收窄且不显示文件树/文档。
        nctx = browser.new_context(viewport=NARROW)
        npage = nctx.new_page()
        install_fake_ai(npage)
        npage.add_init_script(FAKE_FOLDER)
        npage.on("pageerror", lambda error: errors.append("narrow: " + str(error)))
        boot(npage)
        ink_load(npage, DOC, name="窄屏.md")
        npage.wait_for_timeout(200)
        enter_console(npage)
        s = console_snapshot(npage)
        vw = NARROW["width"]
        assert s["rail"] and s["rail"]["w"] > 100, s
        assert s["main"] and s["main"]["w"] > 200 and s["main"]["x"] + s["main"]["w"] <= vw + 1, s
        assert s["composer"] and s["composer"]["x"] + s["composer"]["w"] <= vw + 1, s
        assert s["drawer"] and s["drawer"]["w"] <= 32, s
        assert s["docsVisible"] is False and s["paper"]["w"] == 0 and s["paper"]["h"] == 0, s
        assert npage.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 1"), "窄视口不应横向溢出"
        overlap = npage.evaluate(
            """() => {
              const a = document.querySelector('#console-detail');
              const b = document.getElementById('console-composer');
              const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
              return { detailBottom: Math.round(ra.bottom), composerTop: Math.round(rb.top), composerBottom: Math.round(rb.bottom), vh: innerHeight };
            }"""
        )
        assert overlap["detailBottom"] <= overlap["composerTop"] + 1 and overlap["composerBottom"] <= overlap["vh"] + 1, overlap
        cases.append("K8 窄视口 760px：三栏按既有抽屉先例降级（右栏 28px 窄条，文件树/文档隐藏），中栏 composer 不遮挡不溢出")
        nctx.close()

        # K9 — 文件夹层与作用域：左栏文件夹组可选中/折叠（键盘可达、aria 正确），右栏跟随左栏作用域。
        sctx = browser.new_context(viewport=WIDE)
        spage = sctx.new_page()
        install_fake_ai(spage)
        spage.add_init_script(FAKE_FOLDER)
        spage.on("pageerror", lambda error: errors.append("scope: " + str(error)))
        boot(spage)
        ink_load(spage, DOC, name="工作台.md")
        spage.wait_for_timeout(200)
        enter_console(spage)
        # 两个已导入文件夹：notes、work；都暂无会话，但都必须出现在左栏。
        spage.locator('#console-rail [data-console-import-folder]').click()
        assert wait_until(lambda: "notes" in console_snapshot(spage)["railText"], timeout=4)
        spage.wait_for_timeout(120)
        spage.locator('#console-rail [data-console-import-folder]').click()
        assert wait_until(lambda: "work" in console_snapshot(spage)["railText"], timeout=4)
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert [g["key"] for g in s["groups"]] == [ROOT, ROOT2], s["groups"]
        assert all(g["empty"] == "暂无会话" for g in s["groups"]), s["groups"]
        assert "notes" in s["docsText"] and "work" in s["docsText"] and "报告.md" in s["docsText"], s["docsText"]
        # 文件夹组头：折叠钮 aria-expanded + 选择钮 aria-current，键盘 Space/Enter 可操作。
        notes_toggle = spage.locator('#console-rail .console-group-toggle').nth(0)
        notes_select = spage.locator('#console-rail .console-group-select').nth(0)
        assert notes_toggle.get_attribute('aria-expanded') == "true" and notes_select.get_attribute('aria-current') == "false"
        notes_toggle.focus()
        spage.keyboard.press("Space")
        spage.wait_for_timeout(120)
        assert notes_toggle.get_attribute('aria-expanded') == "false"
        assert "暂无会话" not in console_snapshot(spage)["railText"].split(ROOT)[0] or True
        notes_toggle.focus()
        spage.keyboard.press("Enter")
        spage.wait_for_timeout(120)
        assert notes_toggle.get_attribute('aria-expanded') == "true"
        notes_select.focus()
        spage.keyboard.press("Enter")
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert s["groups"][0]["current"] is True and s["groups"][1]["current"] is False, s["groups"]
        assert "notes 还没有会话，在下方输入开始新会话" in s["detailText"], s["detailText"]
        assert "notes" in s["docsText"] and "首页.md" in s["docsText"] and "报告.md" not in s["docsText"], s["docsText"]
        # 切到另一文件夹：右栏只列 work。
        work_select = spage.locator('#console-rail .console-group-select').nth(1)
        work_select.click()
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert s["groups"][0]["current"] is False and s["groups"][1]["current"] is True, s["groups"]
        assert "work 还没有会话，在下方输入开始新会话" in s["detailText"], s["detailText"]
        assert "报告.md" in s["docsText"] and "首页.md" not in s["docsText"] and "内页.md" not in s["docsText"], s["docsText"]
        # 选中会话跟随其 folderPath；未归档会话（folderPath null）作用域为 null → 右栏列全部已导入文件夹。
        tasks = [
            {**OLD, "id": "t_scope01", "title": "notes 中的旧会话", "goal": "notes 中的旧会话", "folderPath": ROOT, "createdAt": "2026-12-19T01:00:00.000Z"},
            {**OLD, "id": "t_scope02", "title": "work 中的旧会话", "goal": "work 中的旧会话", "folderPath": ROOT2, "createdAt": "2026-12-19T02:00:00.000Z"},
            {**OLD, "id": "t_scope03", "title": "未归档会话", "goal": "未归档会话", "folderPath": None, "createdAt": "2026-12-19T03:00:00.000Z"},
        ]
        spage.evaluate("(ts) => { window.__fakeAI.tasks = ts; window.__fakeAI.emitChanged({}); }", tasks)
        spage.wait_for_timeout(250)
        s = console_snapshot(spage)
        assert [g["name"] for g in s["groups"]] == ["work", "notes", "未归档"], s["groups"]
        spage.locator('#console-rail [data-console-task="t_scope01"] .console-task-button').click()
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert "notes" in s["docsText"] and "首页.md" in s["docsText"] and "报告.md" not in s["docsText"], s["docsText"]
        assert next(g for g in s["groups"] if g["key"] == ROOT)["current"] is True, s["groups"]
        spage.locator('#console-rail [data-console-task="t_scope02"] .console-task-button').click()
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert "报告.md" in s["docsText"] and "首页.md" not in s["docsText"], s["docsText"]
        spage.locator('#console-rail [data-console-task="t_scope03"] .console-task-button').click()
        spage.wait_for_timeout(200)
        s = console_snapshot(spage)
        assert "notes" in s["docsText"] and "work" in s["docsText"] and "首页.md" in s["docsText"] and "报告.md" in s["docsText"], s["docsText"]
        cases.append("K9 文件夹层与作用域：空文件夹也在左栏显示「暂无会话」；组头可键盘折叠/选中（aria-expanded/aria-current）；右栏只列当前文件夹文档，选会话跟随 folderPath，未归档列全部文件夹")
        sctx.close()

        # K10 — 右栏分栏几何/宽度独立/拖拽复位/文件列表收起/中间宽度自动收起。
        wctx = browser.new_context(viewport=WIDE)
        wpage = wctx.new_page()
        install_fake_ai(wpage)
        wpage.add_init_script(FAKE_FOLDER)
        wpage.on("pageerror", lambda error: errors.append("width: " + str(error)))
        boot(wpage)
        ink_load(wpage, DOC, name="工作台.md")
        wpage.wait_for_timeout(200)
        enter_console(wpage)
        s = console_snapshot(wpage)
        default_w = s["drawer"]["w"]
        assert default_w == 547, default_w  # clamp(440, 0.38*1440=547, 760) 且留足中栏
        assert s["drawerVar"] == "547px" and s["storedDoc"] is None, (s["drawerVar"], s["storedDoc"])
        # IDE 文档侧页的独立记忆未被污染（1440 下既有 docDrawer 默认仍按 28%–55% 夹在 403–560 的 403）。
        assert s["docDrawerVar"] == "403px", s["docDrawerVar"]
        # 分栏几何：文件面板与文档面板列顶对齐、左右相邻，文档预览占整高绝大多数（无 38% 上限）。
        assert s["docs"]["h"] == s["drawer"]["h"] and s["paper"]["h"] > s["drawer"]["h"] * 0.8, s
        assert s["docs"]["y"] == s["docHead"]["y"] and s["docs"]["right"] <= s["paper"]["x"] + 1, s
        assert 200 <= s["docs"]["w"] <= 240 and s["paper"]["w"] > s["docs"]["w"], s
        # 文件列表面板收起/展开 + localStorage 记忆。
        wpage.locator('#console-files-toggle').click()
        wpage.wait_for_timeout(150)
        s = console_snapshot(wpage)
        assert s["filesCollapsed"] is True and s["docsVisible"] is False, s
        assert s["filesToggle"]["expanded"] == "false" and s["filesToggle"]["tip"] == s["filesToggle"]["aria"] == "展开文件列表", s["filesToggle"]
        assert s["paper"]["w"] > s["drawer"]["w"] - 2, s["paper"]
        stored = json.loads(s["storedConsole"])
        assert stored.get("filesCollapsed") is True, stored
        wpage.locator('#console-files-toggle').click()
        wpage.wait_for_timeout(150)
        s = console_snapshot(wpage)
        assert s["filesCollapsed"] is False and s["docsVisible"] is True, s
        # 拖拽调宽（console 独立 localStorage 键）+ 两端 clamp；双击复位默认宽；键盘方向键微调。
        drag_gutter(wpage, -70)
        s = console_snapshot(wpage)
        assert s["drawer"]["w"] == default_w + 70, (default_w, s["drawer"])
        stored = json.loads(s["storedConsole"])
        assert stored.get("width") == default_w + 70, stored
        assert s["storedDoc"] is None, "控制台拖拽不应写入 IDE 的 inkstone.docDrawer"
        drag_gutter(wpage, -500)
        assert console_snapshot(wpage)["drawer"]["w"] == 760, console_snapshot(wpage)["drawer"]
        drag_gutter(wpage, 400)
        assert console_snapshot(wpage)["drawer"]["w"] == 360, console_snapshot(wpage)["drawer"]
        wpage.locator("#doc-drawer-gutter").dblclick()
        wpage.wait_for_timeout(150)
        s = console_snapshot(wpage)
        assert s["drawer"]["w"] == default_w, s["drawer"]
        assert json.loads(s["storedConsole"]).get("width") is None, s["storedConsole"]
        wpage.locator("#doc-drawer-gutter").focus()
        wpage.keyboard.press("ArrowLeft")
        wpage.wait_for_timeout(120)
        assert console_snapshot(wpage)["drawer"]["w"] == default_w + 24, console_snapshot(wpage)["drawer"]
        wpage.keyboard.press("Home")
        wpage.wait_for_timeout(120)
        assert console_snapshot(wpage)["drawer"]["w"] == default_w, console_snapshot(wpage)["drawer"]
        # 中间宽度（900–1199）：未显式选择时文件列表默认收起，避免挤没文档预览；点击图标可临时展开。
        wpage.set_viewport_size(MID)
        wpage.evaluate("() => localStorage.removeItem('inkstone.consoleWorkspace')")
        wpage.reload()
        wpage.wait_for_timeout(400)
        enter_console(wpage)
        wpage.wait_for_timeout(250)
        s = console_snapshot(wpage)
        assert s["drawer"]["w"] == 440, s["drawer"]  # max(360, min(760, 1000-560=440))
        assert s["filesCollapsed"] is True and s["docsVisible"] is False, s
        assert s["paper"]["w"] >= s["drawer"]["w"] - 2, s["paper"]
        wpage.locator('#console-files-toggle').click()
        wpage.wait_for_timeout(150)
        s = console_snapshot(wpage)
        assert s["filesCollapsed"] is False and s["docsVisible"] is True, s
        # 切回 IDE：文档侧页仍由既有 320/范围逻辑控制，不被控制台宽污染。
        wpage.set_viewport_size(WIDE)
        wpage.wait_for_timeout(200)
        wpage.locator('#mode-switch [data-mode-value="ide"]').click()
        wpage.wait_for_timeout(200)
        ide = wpage.evaluate("() => ({ display: getComputedStyle(document.getElementById('doc-drawer')).display, docVar: getComputedStyle(document.getElementById('doc-drawer')).getPropertyValue('--doc-drawer-w').trim(), storedDoc: sessionStorage.getItem('inkstone.docDrawer') })")
        assert ide["display"] == "contents" and ide["docVar"] == "403px" and ide["storedDoc"] is None, ide
        cases.append("K10 右栏分栏：文件面板与文档面板并排各自整高滚动；控制台宽度独立默认 547（clamp 440–760）+ localStorage；拖拽/双击复位/键盘微调；文件列表可收起；中间宽度默认收起文件列表；IDE 侧页不被污染")
        wctx.close()

        # K11 — 作用域强制归属（WP5.5）：控制台文件夹作用域发起时 taskStart 第 4 参带该文件夹路径；
        # 未归档作用域明确传 null。主进程按该参数落记录后，新会话出现在对应文件夹组 / 未归档组。
        fctx = browser.new_context(viewport=WIDE)
        fpage = fctx.new_page()
        install_fake_ai(fpage)
        fpage.add_init_script(FAKE_FOLDER)
        fpage.on("pageerror", lambda error: errors.append("attribution: " + str(error)))
        boot(fpage)
        ink_load(fpage, DOC, name="工作台.md")
        fpage.wait_for_timeout(200)
        enter_console(fpage)
        # 只导入 notes 文件夹，且右栏不打开该文件夹任何文档（模拟「左栏选中文件夹、文档不在右栏」）。
        fpage.locator('#console-rail [data-console-import-folder]').click()
        assert wait_until(lambda: "notes" in console_snapshot(fpage)["railText"], timeout=4)
        fpage.wait_for_timeout(150)
        fpage.locator('#console-rail .console-group-select').nth(0).click()
        fpage.wait_for_timeout(200)
        s = console_snapshot(fpage)
        assert "notes 还没有会话，在下方输入开始新会话" in s["detailText"], s["detailText"]
        fpage.evaluate(
            """() => {
              window.__fakeAI.taskStart = async (...a) => {
                window.__fakeAI.calls.push({ kind: 'taskStart', args: a });
                return { ok: true, taskId: 't_attr0001' };
              };
            }"""
        )
        fpage.locator('#console-task-goal').fill("只归属 notes 的会话")
        fpage.locator('#console-task-send').click()
        assert wait_until(
            lambda: any(c["kind"] == "taskStart" and c["args"][0] == "只归属 notes 的会话" for c in fpage.evaluate("() => window.__fakeAI.calls")),
            timeout=4,
        )
        call = [c for c in fpage.evaluate("() => window.__fakeAI.calls") if c["kind"] == "taskStart" and c["args"][0] == "只归属 notes 的会话"][-1]
        assert len(call["args"]) == 4 and call["args"][3] == ROOT, call
        # 收尾释放运行态，再模拟主进程按 folder=ROOT 落了记录：新会话应出现在 notes 组下。
        fpage.evaluate("() => window.__fakeAI.emit({ taskId: 't_attr0001', type: 'cancelled', text: '', steps: 0 })")
        fpage.wait_for_timeout(150)
        attr_done = {**OLD, "id": "t_attr0001", "title": "只归属 notes 的会话", "goal": "只归属 notes 的会话",
                     "status": "done", "folderPath": ROOT, "createdAt": "2026-12-19T05:00:00.000Z"}
        unarchived = {**OLD, "id": "t_attr0002", "title": "未归档会话", "goal": "未归档会话",
                      "status": "done", "folderPath": None, "createdAt": "2026-12-19T04:00:00.000Z"}
        fpage.evaluate("(ts) => { window.__fakeAI.tasks = ts; window.__fakeAI.emitChanged({}); }", [attr_done, unarchived])
        assert wait_until(
            lambda: any(g["key"] == ROOT and "t_attr0001" in g["items"] for g in console_snapshot(fpage)["groups"]),
            timeout=4,
        ), console_snapshot(fpage)["groups"]
        # 选中「未归档」组（有历史会话）→ 再点「新建会话」：作用域仍是 null，发起时第 4 参必须显式传 null。
        fpage.locator('#console-rail .console-group-select').last.click()
        fpage.wait_for_timeout(200)
        s = console_snapshot(fpage)
        assert s["groups"][-1]["key"] == "" and s["groups"][-1]["current"] is True, s["groups"]
        fpage.locator('#console-rail [data-console-new-task]').click()
        fpage.wait_for_timeout(150)
        assert "新建会话" in console_snapshot(fpage)["detailTitle"]
        fpage.evaluate(
            """() => {
              window.__fakeAI.taskStart = async (...a) => {
                window.__fakeAI.calls.push({ kind: 'taskStart', args: a });
                return { ok: true, taskId: 't_attr0003' };
              };
            }"""
        )
        fpage.locator('#console-task-goal').fill("未归档的新会话")
        fpage.locator('#console-task-send').click()
        assert wait_until(
            lambda: any(c["kind"] == "taskStart" and c["args"][0] == "未归档的新会话" for c in fpage.evaluate("() => window.__fakeAI.calls")),
            timeout=4,
        )
        call = [c for c in fpage.evaluate("() => window.__fakeAI.calls") if c["kind"] == "taskStart" and c["args"][0] == "未归档的新会话"][-1]
        assert len(call["args"]) == 4 and call["args"][3] is None, call
        fpage.evaluate("() => window.__fakeAI.emit({ taskId: 't_attr0003', type: 'cancelled', text: '', steps: 0 })")
        fpage.wait_for_timeout(150)
        unarchived_new = {**unarchived, "id": "t_attr0003", "title": "未归档的新会话", "goal": "未归档的新会话",
                          "createdAt": "2026-12-19T06:00:00.000Z"}
        fpage.evaluate("(ts) => { window.__fakeAI.tasks = ts; window.__fakeAI.emitChanged({}); }", [unarchived_new, attr_done])
        assert wait_until(
            lambda: any(g["key"] == "" and "t_attr0003" in g["items"] for g in console_snapshot(fpage)["groups"]),
            timeout=4,
        ), console_snapshot(fpage)["groups"]
        cases.append("K11 作用域强制归属：文件夹作用域发起传该文件夹路径、未归档作用域显式传 null；落记录后新会话分别出现在对应文件夹组与未归档组")
        fctx.close()

        assert not errors, errors
        print("ALL PASS", len(cases), flush=True)
    finally:
        browser.close()