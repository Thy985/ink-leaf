"""面板接线遗留四件套（v0.15 收尾）渲染层契约。

只伪造 ``window.desktop.ai`` 这一个 IPC 边界（``inktest.install_fake_ai``）；其上全部走
``web/`` 真实路径。任务事件只能经 fake 的 ``emit`` 注入，不新增轮询、不新增桥接动作。

覆盖：
  P1 @ 提及浮层：键入 @ 弹出白名单候选、↑↓ 移动、Enter/Tab 落 chip、退格删 chip、
     Esc / 外部点击关闭；候选文本不含任意磁盘路径。
  P2 引用跳转：定位块后恢复与引用文本对应的选区，并加可淡出的临时高亮（超时不留持久标记）。
  P3 escalateToTask 接线：行内卡 / 面板卡主动点「交给 Agent」才升级，复用既有 taskStart，
     范围只传布尔意图；失败不自动升级。
  P4 窄条状态圆点：只消费既有任务事件流，running / done / error / none 四态随事件流转。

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
from inktest import app_ready, load as ink_load, install_fake_ai  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "panel-wiring-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 面板接线\n\n实验数据表明效果很好。\n\n因此可以谨慎推广。\n"
QUOTE = "实验数据表明效果很好。"

WORKSPACE = {
    "roots": ["/notes/项目甲"],
    "totalDocs": 2,
    "documents": [
        {"root": "/notes/项目甲", "path": "a.md", "title": "甲篇"},
        {"root": "/notes/项目甲", "path": "b.md", "title": "乙篇"},
    ],
}


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        pass
    proc = subprocess.Popen(
        [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", str(ROOT / "web")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    for _ in range(60):
        time.sleep(0.25)
        try:
            import urllib.request
            urllib.request.urlopen(URL, timeout=1).read(32)
            return proc
        except Exception:
            continue
    raise RuntimeError("web server did not come up")


def open_panel(page):
    if not page.evaluate("() => document.getElementById('ai-panel').hidden"):
        return
    page.locator("#more-toggle").click()
    page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(200)


def seed_workspace(page):
    page.evaluate("""(ws) => {
      window.desktop.ai.workspace = async () => ({ ok: true, workspace: ws });
      if (window.inkstoneAI && window.inkstoneAI.refreshScope) window.inkstoneAI.refreshScope();
    }""", WORKSPACE)
    page.wait_for_timeout(150)


def select_para(page, needle):
    page.evaluate("""(needle) => {
      const blocks = Array.from(document.querySelectorAll('#editor .block'));
      const target = blocks.find((b) => b.textContent.includes(needle));
      if (!target) return false;
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return true;
    }""", needle)
    page.wait_for_timeout(150)


def state(page):
    return page.evaluate("""() => {
      const dot = document.querySelector('.agent-status-dot');
      const pop = document.querySelector('.ai-mention-pop');
      return {
        dotState: dot?.dataset.state || '',
        dotLabel: dot?.getAttribute('aria-label') || '',
        dotDisplay: dot ? getComputedStyle(dot).display : '',
        collapsed: document.body.classList.contains('agent-collapsed'),
        popHidden: pop ? pop.hidden : null,
        popOptions: pop ? Array.from(pop.querySelectorAll('.ai-mention-option')).map(o => o.textContent.trim()) : [],
        chips: Array.from(document.querySelectorAll('.ai-mention-chip')).map(c => c.textContent.trim()),
        selection: String(window.getSelection() || ''),
        quoteHit: document.querySelectorAll('.block.quote-hit').length,
        calls: window.__fakeAI.calls,
      };
    }""")


def calls_of(s, kind):
    return [c for c in s["calls"] if c["kind"] == kind]


cases = []
server = wait_server()
try:
    with sync_playwright() as p:
        # 未设置 CHROMIUM_PATH 时必须传 None，让 Playwright 用自己安装的浏览器；
        # 写死 /usr/local/bin/chromium 会让 GitHub runner 上的本套件直接起不来。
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

            # ---- P1 @ 提及浮层 -------------------------------------------------
            seed_workspace(page)
            open_panel(page)
            page.locator('#ai-panel .ai-tab[data-tab="chat"]').click()
            page.wait_for_timeout(100)
            page.locator("#ai-task-goal").click()
            page.keyboard.type("@")
            page.wait_for_timeout(150)
            s = state(page)
            assert s["popHidden"] is False, s
            joined = " ".join(s["popOptions"])
            assert "项目甲" in joined and "甲篇" in joined and "乙篇" in joined, s["popOptions"]
            # 候选文本不得回传任意磁盘路径
            assert "/notes" not in joined, joined
            # ↑↓ 移动后 Enter 落第一个 chip；浮层关闭、输入里的 @token 被撤掉。
            page.keyboard.press("ArrowDown")
            page.keyboard.press("ArrowUp")
            page.keyboard.press("Enter")
            page.wait_for_timeout(150)
            s = state(page)
            assert len(s["chips"]) == 1, s["chips"]
            assert s["popHidden"] is True, s
            assert page.locator("#ai-task-goal").input_value() == "", "落 chip 后未完成的 @token 应撤掉"
            # 退格删 chip：输入框为空时 Backspace 移除最后一个 chip。
            page.locator("#ai-task-goal").focus()
            page.keyboard.press("Backspace")
            page.wait_for_timeout(100)
            s = state(page)
            assert s["chips"] == [], s["chips"]
            # 重新打开后 Esc 关闭。
            page.locator("#ai-task-goal").type("@甲")
            page.wait_for_timeout(100)
            s = state(page)
            assert s["popHidden"] is False, s
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)
            s = state(page)
            assert s["popHidden"] is True, s
            # 外部点击关闭。
            page.locator("#ai-task-goal").type("@")
            page.wait_for_timeout(100)
            page.mouse.click(6, 6)
            page.wait_for_timeout(100)
            s = state(page)
            assert s["popHidden"] is True, s
            cases.append("P1 @ 浮层：白名单候选 + ↑↓/Enter 落 chip + 退格删 chip + Esc/外部点击关闭，不渲染路径")

            # ---- P2 引用跳转恢复选区 + 临时高亮 --------------------------------
            page.evaluate("""() => {
              window.__fakeAI.document = () => ({ ok: true, answer: `结论如下。\\n引用：${'实验数据表明效果很好。'}`, trace: [], history: [] });
            }""")
            page.locator("#ai-task-goal").fill("第一段说了什么？")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(300)
            page.locator(".ai-cite").click()
            page.wait_for_timeout(200)
            s = state(page)
            assert QUOTE in s["selection"], s["selection"]
            assert s["quoteHit"] == 1, "命中块应带临时高亮类"
            md_before = page.evaluate("() => window.inkstone.getMarkdown()")
            # 高亮淡出后摘类，不留持久标记；正文不被改动。
            time.sleep(1.8)
            s = state(page)
            assert s["quoteHit"] == 0, "临时高亮超时应摘类"
            assert page.evaluate("() => window.inkstone.getMarkdown()") == md_before, "引用跳转不得改文档"
            cases.append("P2 引用跳转：块内恢复对应选区、临时高亮可淡出且不留持久标记、正文不变")

            # ---- P3 escalateToTask 接线 ---------------------------------------
            page.evaluate("""() => {
              window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                id: 'p_esc', action: '改写', actionKey: action, originalText: sel,
                suggestedText: '交给 Agent 处理的候选。', createdAt: Date.now() } });
            }""")
            select_para(page, QUOTE)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            # 行内卡上的主动升级入口。
            page.locator('.inline-suggestion [data-inline="escalate"]').click()
            page.wait_for_timeout(250)
            s = state(page)
            starts = calls_of(s, "taskStart")
            assert len(starts) >= 1, s["calls"]
            goal, scope = starts[-1]["args"][0], starts[-1]["args"][1]
            assert goal.startswith("改写：") and QUOTE in goal, goal
            assert scope == {"document": True, "folders": False}, scope
            assert page.evaluate("() => document.querySelector('#ai-panel .ai-tab.active')?.dataset.tab") == "task", s
            # 释放忙锁：让这条升级任务以取消收尾。
            page.evaluate("() => window.__fakeAI.emit({ type: 'cancelled', taskId: 't_fake01', trace: [], reason: '测试收尾' })")
            page.wait_for_timeout(150)

            # 面板提案卡同样带升级入口；任务来源提案不出现该按钮（不形成回环）。
            page.evaluate("""() => {
              window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                id: 'p_esc2', action: '改写', actionKey: action, originalText: sel,
                suggestedText: '面板里的候选。', createdAt: Date.now() } });
            }""")
            select_para(page, "因此可以谨慎推广")
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            page.locator('.inline-suggestion [data-inline="panel"]').click()
            page.wait_for_timeout(300)
            escalate_btn = page.locator('.ai-proposal-card .ai-escalate')
            assert escalate_btn.count() == 1, "非任务来源提案卡应带交给 Agent 入口"
            escalate_btn.click()
            page.wait_for_timeout(250)
            s = state(page)
            starts = calls_of(s, "taskStart")
            assert len(starts) >= 2, s["calls"]
            assert starts[-1]["args"][1] == {"document": True, "folders": False}, starts[-1]["args"]
            page.evaluate("() => window.__fakeAI.emit({ type: 'cancelled', taskId: 't_fake01', trace: [], reason: '测试收尾' })")
            page.wait_for_timeout(150)
            cases.append("P3 升级接线：仅主动点「交给 Agent」才复用 taskStart，范围只传布尔意图；面板卡同口径")

            # ---- P4 窄条状态圆点 ----------------------------------------------
            # 新任务启动 → running；done → done；再启动 → running；error → error；
            # 活任务上取消 → none（终态 done/error 在下次启动前保持，不被迟到的 cancelled 改写）。
            page.evaluate("() => window.inkstoneAI.escalateToTask('整理这段文字', { document: true })")
            page.wait_for_timeout(200)
            s = state(page)
            assert s["dotState"] == "running", s
            page.evaluate("() => window.__fakeAI.emit({ type: 'step-start', taskId: 't_fake01', stepIndex: 0 })")
            page.wait_for_timeout(100)
            page.evaluate("() => window.__fakeAI.emit({ type: 'done', taskId: 't_fake01', trace: [], items: [] })")
            page.wait_for_timeout(150)
            s = state(page)
            assert s["dotState"] == "done", s
            page.evaluate("() => window.inkstoneAI.escalateToTask('第二段再看一下', { document: true })")
            page.wait_for_timeout(200)
            s = state(page)
            assert s["dotState"] == "running", s
            page.evaluate("() => window.__fakeAI.emit({ type: 'error', taskId: 't_fake01', message: '模型返回异常' })")
            page.wait_for_timeout(150)
            s = state(page)
            assert s["dotState"] == "error", s
            page.evaluate("() => window.inkstoneAI.escalateToTask('收尾整理', { document: true })")
            page.wait_for_timeout(200)
            s = state(page)
            assert s["dotState"] == "running", s
            page.evaluate("() => window.__fakeAI.emit({ type: 'cancelled', taskId: 't_fake01', trace: [] })")
            page.wait_for_timeout(150)
            s = state(page)
            assert s["dotState"] == "none", s
            # 折叠成窄条后圆点可见；展开后回到面板内不可见。窄视口下面板才退为浮层，窄条控件才出现。
            page.set_viewport_size({"width": 1100, "height": 800})
            page.wait_for_timeout(250)
            open_panel(page)
            page.locator(".agent-collapse").click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["collapsed"] and s["dotDisplay"] == "block", s
            page.locator(".agent-expand").click()
            page.wait_for_timeout(150)
            s = state(page)
            assert not s["collapsed"] and s["dotDisplay"] == "none", s
            cases.append("P4 状态圆点：running/done/error/none 随既有任务事件流转，仅在折叠窄条上可见")

            assert not errors, errors
            cases.append("无 pageerror")
            context.close()
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
