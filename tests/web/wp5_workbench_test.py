"""WP5.3（D3）控制台三栏 Agent 工作台回归。

覆盖：
- K1 三栏结构：左会话（rail）/ 中对话与 composer / 右工作区文档 + 同一编辑器实例；
- K2 左栏「新建会话」在中栏就地进入输入态（不跳回 IDE）、「导入文件夹」复用 folderAdd；
- K3 右栏文档树来自 folderScan，打开走 folderOpen（相对路径 + 已导入文件夹白名单），
  切文档不重建 #editor DOM；渲染层拒绝白名单外文件夹与穿越路径；
- K4 中栏发起任务走既有 ai:task:start，实时轨迹、终态翻面、默认直改写入并记入变更集
  （source=task / mode=direct / taskId / instruction），报告/状态与 composer 只读；
- K5 中栏变更集卡片可直接回退（仅渲染层经编辑器流水线，一个 undo 步，不写盘）；
- K6 历史会话只读：目标 / 轨迹 / 结论 / 建议数可见，composer 禁用；新建会话后恢复；
- K7 运行中可中断（既有 taskCancel），终态后回只读；
- K8 窄视口（760px）仍为 rail + 中栏可用，右栏按既有抽屉先例收起且文档树隐藏。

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
ROOT = "D:\\notes"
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
  const ROOT = %s;
  const SCAN = %s;
  const OPEN_TEXT = %s;
  window.__fakeAI.performReply = (action, snapshot, params) => {
    if (action === 'restore') return { session: { folders: [], activeFolder: null } };
    if (action === 'folderAdd') return { folders: [{ path: ROOT }], activeFolder: ROOT, ...SCAN };
    if (action === 'folderScan') return SCAN;
    if (action === 'folderOpen') {
      return { ok: true, filename: params.path.split('/').pop(), filepath: ROOT + '\\' + params.path.replace(/\//g, '\\'), text: OPEN_TEXT };
    }
    if (action === 'folderRemove') return { folders: [], activeFolder: null };
    return { ok: false, action };
  };
})();
""" % (json.dumps(ROOT), json.dumps(SCAN, ensure_ascii=False), json.dumps(OPEN_TEXT, ensure_ascii=False))


def console_snapshot(page):
    return page.evaluate(
        """() => {
          const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }; };
          return {
            mode: document.body.dataset.mode || '',
            rail: rect('#console-rail'), main: rect('#console-main'), detail: rect('#console-detail'),
            composer: rect('#console-composer'), drawer: rect('#doc-drawer'), docs: rect('#console-docs'),
            docsText: document.getElementById('console-docs')?.innerText || '',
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
            docsVisible: !!document.querySelector('#console-docs')?.getClientRects().length,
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
        assert s["main"] and s["main"]["w"] > 420 and s["detail"] and s["detail"]["h"] > 150 and s["composer"] and s["composer"]["h"] > 30, s
        assert s["drawer"] and s["drawer"]["w"] >= 240 and s["composer"]["x"] + s["composer"]["w"] <= 1440, s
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
        cases.append("K1 控制台三栏：rail / 中栏（详情+极简 composer）/ 右栏文档侧页；意图胶囊+单输入+发送图标，默认零常驻提示")

        # K2 — 右栏空态 + 左栏「导入文件夹」复用 folderAdd，右栏文档树来自 folderScan。
        assert "还没有导入文件夹" in s["docsText"], s["docsText"]
        assert page.locator('#console-rail [data-console-import-folder]').count() == 1
        page.locator('#console-docs [data-console-import-folder]').click()
        assert wait_until(lambda: "首页.md" in console_snapshot(page)["docsText"], timeout=4), console_snapshot(page)["docsText"]
        page.wait_for_timeout(150)
        docs_state = page.evaluate(
            """() => ({
              folder: document.querySelector('#console-docs .console-docs-folder')?.innerText || '',
              dirs: [...document.querySelectorAll('#console-docs .console-doc-dir-btn')].map((b) => b.textContent.replace(/[›⌄]/g, '').trim()),
              docs: [...document.querySelectorAll('#console-docs .console-doc-item')].map((b) => b.textContent.trim()),
              notes: [...document.querySelectorAll('#console-docs .console-docs-note')].map((n) => n.textContent.trim()),
              calls: window.__fakeAI.calls.filter((c) => c.kind === 'perform' && ['folderAdd', 'folderScan'].includes(c.action)).map((c) => c.action),
            })"""
        )
        assert "notes" in docs_state["folder"], docs_state
        assert docs_state["dirs"] == ["子目录", "空目录"], docs_state
        assert docs_state["docs"] == ["内页.md", "首页.md"], docs_state
        assert any("未纳入" in n and "1 项" in n for n in docs_state["notes"]), docs_state
        assert "folderAdd" in docs_state["calls"] and "folderScan" in docs_state["calls"], docs_state
        cases.append("K2 左栏「导入文件夹」复用 folderAdd；右栏文档树来自 folderScan（可折叠目录/空目录不占行/未纳入说明）")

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
        assert "旧会话" in s["railText"] and "新建会话" in s["railText"] and "导入文件夹" in s["railText"], s["railText"]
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

        # K8 — 窄视口（760px）：控制台仍是 rail + 中栏可用，右栏按既有抽屉先例收窄且不显示文档树。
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
        assert s["docsVisible"] is False, s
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
        cases.append("K8 窄视口 760px：三栏按既有抽屉先例降级（右栏窄条、文档树隐藏），中栏 composer 不遮挡不溢出")
        nctx.close()

        assert not errors, errors
        print("ALL PASS", len(cases), flush=True)
    finally:
        browser.close()