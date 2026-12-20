"""任务层工作包（功能 7/8/9、条目 26 第 2/3/4 项）渲染层契约。

只伪造 ``window.desktop`` 这一个 IPC 边界（``inktest.install_fake_ai``）；其上全部走真实路径。
任务事件只能经 fake 的 ``emit`` 注入；历史由 fake 的 ``tasks`` 数组与 ``emitChanged`` 驱动。
本套件覆盖：
  - 升级入口 ``window.inkstoneAI.escalateToTask`` 复用既有 taskStart 通道；
  - 控制台可中断运行中任务（复用既有 taskCancel）、可从控制台新建任务；
  - 问答侧多文档范围选择：勾选文件夹后走 ``ai.multidoc``，引用带可打开来源。

CHROMIUM_PATH 可指定浏览器；INKSTONE_WEB_URL 可指定地址。
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, install_fake_ai, set_ai_mode  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "task-layer-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 任务层\n\n第一段旧文本在这里。\n\n第二段保持原样。\n"
RUNNING = {
    "id": "t_layer0001", "title": "整理实验记录", "goal": "把实验记录整理成综述",
    "status": "running", "createdAt": "2026-12-08T02:00:00.000Z", "finishedAt": None,
    "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
    "steps": [], "summary": "", "proposalCount": 0,
}


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        pass
    proc = subprocess.Popen([sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", str(ROOT / "web")],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(60):
        time.sleep(0.25)
        try:
            import urllib.request
            urllib.request.urlopen(URL, timeout=1).read(32)
            return proc
        except Exception:
            continue
    raise RuntimeError("web server did not come up")


def open_task_tab(page):
    if page.evaluate("() => document.getElementById('ai-panel').hidden"):
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
    set_ai_mode(page, "task", wait=150)


def seed(page, tasks):
    page.evaluate("(t) => { window.__fakeAI.tasks = t; if (window.__fakeAI.emitChanged) window.__fakeAI.emitChanged({ taskId: t[0]?.id || 't_none' }); }", tasks)
    page.wait_for_timeout(250)


cases = []
server = wait_server()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        try:
            context = browser.new_context(viewport=WIDE)
            page = context.new_page()
            install_fake_ai(page)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(URL)
            app_ready(page)
            page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            page.wait_for_timeout(200)

            # L1 升级入口：escalateToTask 复用既有 taskStart，切到任务 tab，不新增写通道。
            page.evaluate("""() => {
              window.__fakeAI.taskStart = async (...a) => { window.__fakeAI.calls.push({ kind: 'taskStart', args: a }); return { ok: true, taskId: 't_esc0001' }; };
            }""")
            page.evaluate("() => window.inkstoneAI.escalateToTask('把这段扩写成小节', { document: true })")
            page.wait_for_timeout(200)
            state = page.evaluate("""() => ({
              active: document.querySelector('#ai-panel .ai-tab.active')?.dataset.tab || '',
              calls: window.__fakeAI.calls.filter((c) => c.kind === 'taskStart'),
            })""")
            assert state["calls"][-1]["args"][0].startswith("把这段扩写成小节"), state
            assert state["calls"][-1]["args"][1] == {"document": True, "folders": False}, state["calls"]
            # WP5.5：IDE 侧发起仍只传原有三个参数（不传归属文件夹，主进程照旧按当前文档推导）。
            assert len(state["calls"][-1]["args"]) == 3, state["calls"][-1]["args"]
            assert state["active"] == "task", state
            # 让这条升级任务以终态收尾，释放同一时间只允许一个往返的 busy 锁，避免阻塞后面的问答。
            page.evaluate("() => window.__fakeAI.emit({ type: 'cancelled', taskId: 't_esc0001', trace: [], reason: '测试收尾' })")
            page.wait_for_timeout(150)
            cases.append("L1 升级入口 escalateToTask：复用既有 taskStart，范围只传布尔开关，切到任务 tab")

            # L2 控制台中断：运行中任务详情出现「中断任务」，点击复用既有 taskCancel。
            seed(page, [RUNNING])
            page.locator('#mode-switch [data-mode-value="console"]').click()
            page.wait_for_timeout(200)
            page.locator('#console-rail [data-console-task="t_layer0001"] .console-task-button').click()
            page.wait_for_timeout(150)
            cancel_btn = page.locator('[data-console-cancel="t_layer0001"]')
            assert cancel_btn.count() == 1, "运行中任务详情应给出中断按钮"
            cancel_btn.click()
            page.wait_for_timeout(200)
            state = page.evaluate("""() => ({
              cancel: window.__fakeAI.calls.filter((c) => c.kind === 'taskCancel').map((c) => c.args),
            })""")
            assert state["cancel"][-1] == ["t_layer0001"], state
            cases.append("L2 控制台中断：运行中任务可中断，复用既有 taskCancel 通道")

            # L3 控制台新建会话（D3 拍板 2026-12-19）：不再跳回 IDE，直接留在控制台中栏进入输入态并聚焦会话输入。
            page.locator('[data-console-new-task]').click()
            page.wait_for_timeout(200)
            state = page.evaluate("""() => ({
              mode: document.body.dataset.mode || '',
              focused: document.activeElement?.id || '',
              title: document.querySelector('#console-detail .console-detail-title')?.textContent || '',
              goalDisabled: document.getElementById('console-task-goal')?.disabled,
            })""")
            assert state["mode"] == "console" and state["focused"] == "console-task-goal", state
            assert state["title"] == "新建会话" and state["goalDisabled"] is False, state
            assert page.locator("#console-task-goal").count() == 1, "中栏会话输入应存在"
            cases.append("L3 控制台新建会话：留在控制台中栏就地进入输入态并聚焦，不再跳回 IDE")

            # L4 多文档问答：勾选文件夹后发送走 ai.multidoc；引用带来源打开入口。
            page.evaluate("""() => {
              window.desktop.ai.workspace = async () => ({ ok: true, workspace: {
                roots: ['D:\\\\notes'], totalDocs: 2,
                documents: [{ root: 'D:\\\\notes', path: 'a.md', title: '甲' }, { root: 'D:\\\\notes', path: 'b.md', title: '乙' }],
              } });
              window.desktop.ai.multidoc = async (...a) => {
                window.__fakeAI.calls.push({ kind: 'multidoc', args: a });
                return { ok: true, answer: '综合两篇的结论。', references: [{ folder: 'D:\\\\notes', path: 'a.md', title: '甲' }], report: { docCount: 2, truncated: false }, trace: [] };
              };
            }""")
            # 拉取 workspace 白名单；范围改由输入框 @ 引用已导入文件夹驱动（WP4.1）。
            open_task_tab(page)
            page.evaluate("() => window.inkstoneAI.refreshScope()")
            page.wait_for_timeout(150)
            set_ai_mode(page, "chat", wait=150)
            page.locator("#ai-task-goal").click()
            page.keyboard.type("@")
            page.wait_for_timeout(150)
            page.locator(".ai-mention-option").filter(has_text="文件夹").first.click()
            page.wait_for_timeout(150)
            assert page.locator(".ai-mention-chip").count() == 1, "选择 @ 文件夹后应出现范围 chip"
            page.locator("#ai-task-goal").fill("两篇都讲了什么？")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(250)
            state = page.evaluate("""() => ({
              calls: window.__fakeAI.calls.filter((c) => c.kind === 'multidoc'),
              refs: Array.from(document.querySelectorAll('#ai-messages .ai-message-references li')).map((li) => li.textContent),
            })""")
            assert state["calls"][-1]["args"][0].startswith("两篇都讲了什么？") and "@" in state["calls"][-1]["args"][0], state["calls"]
            assert state["calls"][-1]["args"][1] == {"document": True, "folders": ["D:\\notes"]}, state["calls"]
            assert any("甲" in ref for ref in state["refs"]), state["refs"]
            cases.append("L4 多文档问答：@ 文件夹 chip 驱动范围走 ai.multidoc，范围只传意图；引用渲染来源打开入口")

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
