"""条目 22 任务历史（渲染层契约，H1–H7）。

只伪造 ``window.desktop.ai`` 这一个 IPC 边界（inktest.install_fake_ai 里补的
taskList / taskRename / taskDelete / onTaskChanged），列表渲染、展开、重命名、
二次删除全部走 ``web/ai.js`` 的真实路径。

CHROMIUM_PATH 可指定浏览器；INKSTONE_WEB_URL 可指定地址。
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, install_fake_ai, set_ai_mode  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "task-history-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 任务历史\n\n一段正文，用来让任务有内容可读。\n"


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        pass
    import subprocess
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


TASKS = [
    {
        "id": "t_hist000001", "title": "检查第三章论证", "goal": "检查第三章的论证是否有漏洞",
        "status": "done", "createdAt": "2026-12-05T02:00:00.000Z", "finishedAt": "2026-12-05T02:01:00.000Z",
        "scope": {"document": True, "folders": False}, "documentPath": "C:\\docs\\a.md", "folderPath": "C:\\docs",
        "steps": [{"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "outcome": "ok", "durationMs": 12, "resultCount": 3}],
        "summary": "共 2 处建议", "proposalCount": 2,
    },
    {
        "id": "t_hist000002", "title": "整理附录引用", "goal": "整理附录里的引用问题",
        "status": "cancelled", "createdAt": "2026-12-04T01:00:00.000Z", "finishedAt": "2026-12-04T01:00:30.000Z",
        "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
        "steps": [], "summary": "", "proposalCount": 0,
    },
]


def open_task_tab(page):
    if page.evaluate("() => document.getElementById('ai-panel').hidden"):
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
    set_ai_mode(page, "task", wait=150)


def seed(page, tasks):
    page.evaluate("(t) => { window.__fakeAI.tasks = t; if (window.__fakeAI.emitChanged) window.__fakeAI.emitChanged({ taskId: t[0]?.id || 't_none' }); }", tasks)
    page.wait_for_timeout(200)


def history_state(page):
    return page.evaluate("""() => {
  const wrap = document.getElementById('ai-task-history-wrap');
  const items = Array.from(document.querySelectorAll('#ai-task-history .ai-task-history-item'));
  return {
    hidden: !!wrap?.hidden,
    count: items.length,
    titles: items.map((li) => li.querySelector('.ai-task-history-title')?.textContent || ''),
    metas: items.map((li) => li.querySelector('.ai-task-history-meta')?.textContent || ''),
    statuses: items.map((li) => li.dataset.status),
    details: items.map((li) => {
      const d = li.querySelector('.ai-task-history-detail');
      return { hidden: !!d?.hidden, text: d?.textContent || '' };
    }),
    toggleLabels: items.map((li) => {
      const b = li.querySelector('button[data-task-action="toggle"]');
      return b?.textContent || b?.dataset.tip || b?.getAttribute('aria-label') || '';
    }),
    toggleIcons: items.map((li) => li.querySelector('button[data-task-action="toggle"]')?.dataset.icon || ''),
    deleteLabels: items.map((li) => li.querySelector('button[data-task-action="delete"]')?.textContent || ''),
    badge: document.getElementById('ai-history-count')?.textContent || '',
    badgeHidden: !!document.getElementById('ai-history-count')?.hidden,
    expanded: document.getElementById('ai-history-btn')?.getAttribute('aria-expanded') || '',
    calls: window.__fakeAI.calls.filter((c) => c.kind.startsWith('taskRename') || c.kind.startsWith('taskDelete')).map((c) => ({ kind: c.kind, args: c.args })),
  };
}""")


def wait_until(predicate, timeout=4.0, interval=0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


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
            ink_load(page, DOC)
            open_task_tab(page)

            # H1 空历史不占位（抽屉默认隐藏、角标隐藏）；有了记录后头部角标亮起，打开历史抽屉才渲染列表
            s = history_state(page)
            assert s["hidden"] and s["count"] == 0 and s["badgeHidden"], s
            seed(page, TASKS)
            s = history_state(page)
            assert s["hidden"] and s["badge"] == "2" and not s["badgeHidden"], s
            page.locator("#ai-history-btn").click()
            page.wait_for_timeout(150)
            s = history_state(page)
            assert not s["hidden"] and s["expanded"] == "true" and s["count"] == 2, s
            assert s["titles"] == ["检查第三章论证", "整理附录引用"], s["titles"]
            assert "已完成" in s["metas"][0] and "1 步" in s["metas"][0] and "2 条建议" in s["metas"][0] and "docs" in s["metas"][0], s["metas"]
            assert "已中断" in s["metas"][1], s["metas"]
            assert s["statuses"] == ["done", "cancelled"], s["statuses"]
            cases.append("H1 历史列表：状态 / 步数 / 建议数 / 文档名齐全，顺序按时间降序")

            # H2 搜索：标题、目标、摘要、步骤 label 都参与过滤
            page.locator("#ai-task-search").fill("附录")
            page.wait_for_timeout(150)
            s = history_state(page)
            assert s["count"] == 1 and s["titles"] == ["整理附录引用"], s
            page.locator("#ai-task-search").fill("检索当前文档")
            page.wait_for_timeout(150)
            assert history_state(page)["count"] == 1, history_state(page)
            page.locator("#ai-task-search").fill("不存在的词")
            page.wait_for_timeout(150)
            s = history_state(page)
            assert s["count"] == 0 and "没有匹配" in page.evaluate("() => document.getElementById('ai-task-history').textContent"), s
            page.locator("#ai-task-search").fill("")
            page.wait_for_timeout(150)
            assert history_state(page)["count"] == 2
            cases.append("H2 搜索过滤：标题 / 目标 / 步骤 label 命中，空结果给提示")

            # H3 详情：展开后能看到步骤与摘要，按钮变「收起」
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000001"] button[data-task-action="toggle"]').click()
            page.wait_for_timeout(100)
            s = history_state(page)
            assert s["details"][0]["hidden"] is False and "检索当前文档" in s["details"][0]["text"] and "共 2 处建议" in s["details"][0]["text"], s["details"]
            assert s["toggleLabels"][0] == "收起" and s["toggleIcons"][0] == "chevron-up", s
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000001"] button[data-task-action="toggle"]').click()
            page.wait_for_timeout(100)
            assert history_state(page)["details"][0]["hidden"] is True
            cases.append("H3 详情展开 / 收起：步骤与摘要可见")

            # H4 重命名：Enter 提交，列表原地更新
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000002"] button[data-task-action="rename"]').click()
            page.wait_for_timeout(100)
            page.locator(".ai-task-rename").fill("改过的标题")
            page.locator(".ai-task-rename").press("Enter")
            page.wait_for_timeout(250)
            s = history_state(page)
            assert s["titles"] == ["检查第三章论证", "改过的标题"], s["titles"]
            assert {"kind": "taskRename", "args": ["t_hist000002", "改过的标题"]} in s["calls"], s["calls"]
            cases.append("H4 行内重命名：Enter 提交并更新列表")

            # H5 Esc 取消：不调用主进程，标题不变
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000002"] button[data-task-action="rename"]').click()
            page.wait_for_timeout(100)
            page.locator(".ai-task-rename").fill("不该生效")
            page.locator(".ai-task-rename").press("Escape")
            page.wait_for_timeout(250)
            s = history_state(page)
            assert s["titles"][1] == "改过的标题", s["titles"]
            assert not any(c["kind"] == "taskRename" and c["args"][1] == "不该生效" for c in s["calls"]), s["calls"]
            cases.append("H5 重命名 Esc 取消：不发请求、标题不变")

            # H6 删除：第一次点只变成「确认删除」，第二次才真正删除
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000002"] button[data-task-action="delete"]').click()
            page.wait_for_timeout(100)
            s = history_state(page)
            assert s["deleteLabels"][1] == "确认删除" and not any(c["kind"] == "taskDelete" for c in s["calls"]), s
            assert s["count"] == 2, "第一次点击不得删除"
            page.locator('#ai-task-history .ai-task-history-item[data-task-id="t_hist000002"] button[data-task-action="delete"]').click()
            page.wait_for_timeout(250)
            s = history_state(page)
            assert s["count"] == 1 and s["titles"] == ["检查第三章论证"], s
            assert {"kind": "taskDelete", "args": ["t_hist000002"]} in s["calls"], s["calls"]
            cases.append("H6 删除二次确认：第一次标记、第二次删除并更新列表")

            # H7 任务完成后自动出现：done 到达即刷新历史（抽屉收起时看头部角标，再打开抽屉核对列表）
            page.locator("#ai-history-close").click()
            page.wait_for_timeout(100)
            seed(page, [])
            s = history_state(page)
            assert s["hidden"] and s["badgeHidden"], s
            new_task = {
                "id": "t_hist000003", "title": "找出逻辑漏洞", "goal": "找出逻辑漏洞并给出修改建议",
                "status": "done", "createdAt": "2026-12-05T03:00:00.000Z", "finishedAt": "2026-12-05T03:00:20.000Z",
                "scope": {"document": True, "folders": False}, "documentPath": "C:\\docs\\b.md", "folderPath": None,
                "steps": [], "summary": "没有发现问题", "proposalCount": 0,
            }
            page.locator("#ai-task-goal").fill("找出逻辑漏洞并给出修改建议")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(200)
            page.evaluate("(t) => { window.__fakeAI.tasks = [t]; }", new_task)
            page.evaluate("() => window.__fakeAI.emit({ taskId: 't_fake01', type: 'done', text: '[]', trace: [], truncated: false, items: [] })")
            assert wait_until(lambda: history_state(page)["badge"] == "1" and not history_state(page)["badgeHidden"]), history_state(page)
            page.locator("#ai-history-btn").click()
            page.wait_for_timeout(150)
            s = history_state(page)
            assert not s["hidden"] and s["count"] == 1 and s["titles"] == ["找出逻辑漏洞"] and s["statuses"] == ["done"], s
            # 抽屉关闭交互：Esc 关闭并把焦点还回历史按钮；再开点击外部关闭。
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)
            assert page.evaluate("() => document.getElementById('ai-task-history-wrap').hidden && document.activeElement?.id === 'ai-history-btn'")
            page.locator("#ai-history-btn").click()
            page.wait_for_timeout(100)
            page.locator("#editor").click(position={"x": 200, "y": 200})
            page.wait_for_timeout(100)
            assert page.evaluate("() => document.getElementById('ai-task-history-wrap').hidden")
            cases.append("H7 任务 done 后头部角标自动刷新，打开抽屉可见新任务；Esc/点击外部关闭")

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
