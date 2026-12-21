"""WP4.1 验收：AI 面板按维护者 2026-12-20 批评修订后的行为契约。

覆盖：
- P1 历史任务：头部图标 + 角标 + 面板内抽屉（默认隐藏 / Esc / 点击外部 / 焦点管理 / 搜索 / 项操作为图标）。
- P2 @ 引用驱动范围：默认只发当前文档且无常驻范围文字；@ 已导入文件夹 chip → payload folders。
- P3 长文档极简单行提示（11px 不换行，完整文本走 data-tip）。
- P4 权限模式进头部菜单：两项说明、aria-checked、localStorage 存取、Esc/外点关闭。
- P5 意图胶囊：6 模式菜单切换后胶囊文案 / placeholder / 发送按钮文案随配置变化。
- P6 面板可自由伸缩：gutter 拖拽改 --agent-w、停靠重算、localStorage 恢复与 clamp、双击复位、
  键盘方向键/Home、拖拽中 body class、drawer 档全宽且不显示 gutter、折叠窄条保留。
- P7 AI 回复最小安全 Markdown：粗体 / 行内代码 / 围栏代码 / 列表 / 标题 / 链接只显示文字 /
  HTML 不执行 / 「引用：」仍可点击。

只伪造 window.desktop（inktest.install_fake_ai）这一处 IPC 边界；其余走真实渲染路径。
CHROMIUM_PATH 可指定浏览器；INKSTONE_WEB_URL 可指定地址。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load, install_fake_ai, set_ai_mode

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "review-1219-ai-precision-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
VIEW = {"width": 1440, "height": 900}

DOC = "# AI 面板精度\n\n第一段正文。实验数据表明效果很好。\n\n第二段保持不动。\n"
WS = {
    "roots": ["D:\\notes"],
    "totalDocs": 2,
    "documents": [
        {"root": "D:\\notes", "path": "a.md", "title": "甲"},
        {"root": "D:\\notes", "path": "b.md", "title": "乙"},
    ],
}
TASKS = [
    {
        "id": "t_pre000001", "title": "检查第三章论证", "goal": "检查第三章的论证是否有漏洞",
        "status": "done", "createdAt": "2026-12-05T02:00:00.000Z", "finishedAt": "2026-12-05T02:01:00.000Z",
        "scope": {"document": True, "folders": False}, "documentPath": "C:\\docs\\a.md", "folderPath": "C:\\docs",
        "steps": [{"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "outcome": "ok", "durationMs": 12, "resultCount": 3}],
        "summary": "共 2 处建议", "proposalCount": 2,
    },
    {
        "id": "t_pre000002", "title": "整理附录引用", "goal": "整理附录里的引用问题",
        "status": "cancelled", "createdAt": "2026-12-04T01:00:00.000Z", "finishedAt": "2026-12-04T01:00:30.000Z",
        "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
        "steps": [], "summary": "", "proposalCount": 0,
    },
]


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        return subprocess.Popen(
            [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", str(ROOT / "web")],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )


def boot(page):
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)


def open_panel(page):
    if not page.evaluate("() => document.getElementById('ai-panel').hidden"):
        return
    page.locator("#more-toggle").click()
    page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(200)


def fresh_page(browser, errors, tag, init_js=None):
    context = browser.new_context(viewport=VIEW)
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(f"{tag}: {error}"))
    page.on("dialog", lambda dialog: dialog.accept())
    install_fake_ai(page)
    if init_js:
        page.add_init_script(init_js)
    boot(page)
    ink_load(page, DOC, name="精度.md")
    page.wait_for_timeout(220)
    open_panel(page)
    page.wait_for_timeout(180)
    return context, page


def seed_tasks(page, tasks):
    page.evaluate(
        "(t) => { window.__fakeAI.tasks = t; if (window.__fakeAI.emitChanged) window.__fakeAI.emitChanged({ taskId: t[0]?.id || 't_none' }); }",
        tasks,
    )
    page.wait_for_timeout(220)


def history_state(page):
    return page.evaluate(
        """() => {
          const wrap = document.getElementById('ai-task-history-wrap');
          const items = [...document.querySelectorAll('#ai-task-history .ai-task-history-item')];
          return {
            hidden: !!wrap?.hidden,
            expanded: document.getElementById('ai-history-btn')?.getAttribute('aria-expanded') || '',
            badge: document.getElementById('ai-history-count')?.textContent || '',
            badgeHidden: !!document.getElementById('ai-history-count')?.hidden,
            count: items.length,
            titles: items.map((li) => li.querySelector('.ai-task-history-title')?.textContent || ''),
            active: document.activeElement?.id || '',
            empty: document.getElementById('ai-task-history')?.textContent || '',
          };
        }"""
    )


cases = []
server = wait_server()
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True,
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--no-sandbox"],
        )
        errors = []
        try:
            # ================= P1 历史任务抽屉 =================
            ctx, page = fresh_page(browser, errors, "P1")
            inv = page.evaluate(
                """() => ({
                  hidden: document.getElementById('ai-task-history-wrap').hidden,
                  inStream: !!document.querySelector('#ai-stream #ai-task-history-wrap'),
                  drawerInsidePanel: document.getElementById('ai-panel').contains(document.getElementById('ai-task-history-wrap')),
                  expanded: document.getElementById('ai-history-btn').getAttribute('aria-expanded'),
                  badgeHidden: document.getElementById('ai-history-count').hidden,
                  historyBtnIcon: document.getElementById('ai-history-btn').dataset.icon || '',
                })"""
            )
            assert inv["hidden"] is True and inv["inStream"] is False and inv["drawerInsidePanel"] is True, inv
            assert inv["expanded"] == "false" and inv["badgeHidden"] is True and inv["historyBtnIcon"] == "history", inv
            seed_tasks(page, TASKS)
            s = history_state(page)
            assert s["hidden"] and s["badge"] == "2" and not s["badgeHidden"], s
            page.locator("#ai-history-btn").click()
            page.wait_for_timeout(150)
            s = history_state(page)
            assert s["hidden"] is False and s["expanded"] == "true" and s["active"] == "ai-task-search", s
            assert s["count"] == 2 and s["titles"] == ["检查第三章论证", "整理附录引用"], s
            # 抽屉是面板内覆盖层，且列表不再占用对话流底部。
            geom = page.evaluate(
                """() => {
                  const a = document.getElementById('ai-panel').getBoundingClientRect();
                  const b = document.getElementById('ai-task-history-wrap').getBoundingClientRect();
                  return { sameTop: Math.abs(a.top - b.top) <= 1, sameLeft: Math.abs(a.left - b.left) <= 1,
                    sameWidth: Math.abs(a.width - b.width) <= 1, streamScroll: document.getElementById('ai-stream').scrollHeight };
                }"""
            )
            assert geom["sameTop"] and geom["sameLeft"] and geom["sameWidth"], geom
            # 搜索复用 #ai-task-search。
            page.locator("#ai-task-search").fill("附录")
            page.wait_for_timeout(120)
            s = history_state(page)
            assert s["count"] == 1 and s["titles"] == ["整理附录引用"], s
            page.locator("#ai-task-search").fill("不存在的词")
            page.wait_for_timeout(120)
            s = history_state(page)
            assert s["count"] == 0 and "没有匹配的历史任务" in s["empty"], s
            page.locator("#ai-task-search").fill("")
            page.wait_for_timeout(120)
            assert history_state(page)["count"] == 2
            # 操作按钮：详情/重命名改为图标 + data-tip/aria-label；删除是破坏性操作保留文字 + 二次确认。
            ops = page.evaluate(
                """() => [...document.querySelectorAll('#ai-task-history .ai-task-history-item:first-child .ai-task-history-actions button')]
                  .map((b) => ({ action: b.dataset.taskAction, icon: b.dataset.icon || '', svg: !!b.querySelector('svg.btn-icon'),
                    tip: b.dataset.tip || '', aria: b.getAttribute('aria-label') || '', title: b.hasAttribute('title'),
                    text: b.textContent.trim() }))"""
            )
            assert len(ops) == 3, ops
            assert ops[0]["action"] == "toggle" and ops[0]["icon"] == "chevron-down" and ops[0]["svg"] and ops[0]["tip"] == "详情", ops
            assert ops[1]["action"] == "rename" and ops[1]["icon"] == "pencil" and ops[1]["svg"] and ops[1]["tip"] == "重命名", ops
            assert all(o["tip"] == o["aria"] and not o["title"] for o in ops), ops
            assert ops[2]["action"] == "delete" and ops[2]["text"] == "删除" and ops[2]["icon"] == "", ops
            page.locator('#ai-task-history .ai-task-history-item:first-child [data-task-action="toggle"]').click()
            page.wait_for_timeout(120)
            toggled = page.evaluate(
                """() => {
                  const b = document.querySelector('#ai-task-history .ai-task-history-item:first-child [data-task-action="toggle"]');
                  const d = document.querySelector('#ai-task-history .ai-task-history-item:first-child .ai-task-history-detail');
                  return { icon: b.dataset.icon, tip: b.dataset.tip, aria: b.getAttribute('aria-label'),
                    expanded: b.getAttribute('aria-expanded'), detailHidden: d.hidden, text: d.textContent };
                }"""
            )
            assert toggled["icon"] == "chevron-up" and toggled["tip"] == "收起" and toggled["aria"] == "收起", toggled
            assert toggled["expanded"] == "true" and toggled["detailHidden"] is False and "检索当前文档" in toggled["text"], toggled
            page.locator('#ai-task-history .ai-task-history-item:last-child [data-task-action="delete"]').click()
            page.wait_for_timeout(100)
            first_del = page.evaluate(
                """() => ({ label: document.querySelector('#ai-task-history .ai-task-history-item:last-child [data-task-action="delete"]').textContent.trim(),
                  calls: window.__fakeAI.calls.filter((c) => c.kind === 'taskDelete').length,
                  count: document.querySelectorAll('#ai-task-history .ai-task-history-item').length })"""
            )
            assert first_del["label"] == "确认删除" and first_del["calls"] == 0 and first_del["count"] == 2, first_del
            page.locator('#ai-task-history .ai-task-history-item:last-child [data-task-action="delete"]').click()
            page.wait_for_timeout(250)
            after = page.evaluate(
                """() => ({ count: document.querySelectorAll('#ai-task-history .ai-task-history-item').length,
                  calls: window.__fakeAI.calls.filter((c) => c.kind === 'taskDelete').map((c) => c.args),
                  badge: document.getElementById('ai-history-count').textContent })"""
            )
            assert after["count"] == 1 and after["calls"] == [["t_pre000002"]] and after["badge"] == "1", after
            page.keyboard.press("Escape")
            page.wait_for_timeout(120)
            s = history_state(page)
            assert s["hidden"] is True and s["expanded"] == "false" and s["active"] == "ai-history-btn", s
            page.locator("#ai-history-btn").click()
            page.wait_for_timeout(120)
            page.locator("#editor").click(position={"x": 200, "y": 200})
            page.wait_for_timeout(120)
            s = history_state(page)
            assert s["hidden"] is True and s["expanded"] == "false", s
            ctx.close()
            cases.append("P1 历史任务：头部图标+角标，面板内抽屉默认隐藏；搜索/详情/图标操作/删除二次确认；Esc 与点击外部关闭并还焦点")
            print("PASS", cases[-1], flush=True)

            # ================= P2 @ 引用驱动范围 =================
            ctx, page = fresh_page(browser, errors, "P2")
            page.evaluate(
                """(ws) => { window.desktop.ai.workspace = async () => ({ ok: true, workspace: ws }); window.inkstoneAI.refreshScope(); }""",
                WS,
            )
            page.wait_for_timeout(200)
            before = page.evaluate(
                """() => ({ notice: document.getElementById('ai-context-notice').textContent,
                  hidden: document.getElementById('ai-context-notice').hidden,
                  scopeEls: document.querySelectorAll('#ai-chat-scope, .ai-chat-scope, #ai-task-scope-doc, #ai-task-scope-folders').length })"""
            )
            assert before["notice"] == "" and before["hidden"] is True and before["scopeEls"] == 0, before
            page.locator("#ai-task-goal").click()
            page.keyboard.type("@notes")
            page.wait_for_timeout(160)
            pop = page.evaluate("() => [...document.querySelectorAll('.ai-mention-option')].map((o) => o.textContent.trim())")
            assert any("notes" in t for t in pop), pop
            page.locator(".ai-mention-option").filter(has_text="notes").first.click()
            page.wait_for_timeout(150)
            chip = page.evaluate(
                """() => {
                  const c = document.querySelector('.ai-mention-chip');
                  return c ? { text: c.textContent.trim(), kind: c.dataset.kind, cls: c.className,
                    tip: c.dataset.tip || '', notice: document.getElementById('ai-context-notice').textContent,
                    noticeHidden: document.getElementById('ai-context-notice').hidden } : null;
                }"""
            )
            assert chip and chip["kind"] == "folder" and chip["cls"].find("ai-mention-chip-folder") >= 0, chip
            assert "notes" in chip["text"] and "文件夹" in chip["tip"], chip
            assert chip["notice"] == "" and chip["noticeHidden"] is True, chip
            page.evaluate(
                """() => {
                  window.desktop.ai.multidoc = async (...a) => {
                    window.__fakeAI.calls.push({ kind: 'multidoc', args: a });
                    return { ok: true, answer: '综合结论。', references: [{ folder: 'D:\\\\notes', path: 'a.md', title: '甲' }],
                      report: { docCount: 1, truncated: false }, trace: [] };
                  };
                  window.__fakeAI.document = () => ({ ok: true, answer: '只看当前文档。', trace: [], history: [] });
                }"""
            )
            page.locator("#ai-task-goal").fill("总结一下")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(350)
            sent = page.evaluate(
                """() => ({
                  calls: window.__fakeAI.calls.filter((c) => c.kind === 'multidoc').map((c) => c.args),
                  chips: document.querySelectorAll('.ai-mention-chip').length,
                  noticeHidden: document.getElementById('ai-context-notice').hidden,
                })"""
            )
            assert len(sent["calls"]) == 1, sent
            q, scope, doc = sent["calls"][0]
            assert q.startswith("总结一下") and q.count("@notes") == 1 and "文件夹" not in q, q
            assert scope == {"document": True, "folders": ["D:\\notes"]}, scope
            assert isinstance(doc, dict) and DOC.strip().split("\n")[2] in doc["text"], doc
            assert sent["chips"] == 0 and sent["noticeHidden"] is True, sent
            # 没有 @ 时回到默认：只发当前文档，不走 multidoc，无任何常驻范围文字。
            page.locator("#ai-task-goal").fill("只问当前")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(300)
            default_send = page.evaluate(
                """() => ({
                  docs: window.__fakeAI.calls.filter((c) => c.kind === 'document').map((c) => c.args),
                  mds: window.__fakeAI.calls.filter((c) => c.kind === 'multidoc').length,
                  noticeHidden: document.getElementById('ai-context-notice').hidden,
                  text: document.getElementById('ai-context-notice').textContent,
                })"""
            )
            assert len(default_send["docs"]) == 1 and default_send["mds"] == 1, default_send
            assert default_send["docs"][0][0] == "只问当前" and DOC.strip().split("\n")[2] in default_send["docs"][0][1]["text"], default_send
            assert default_send["noticeHidden"] is True and default_send["text"] == "", default_send
            ctx.close()
            cases.append("P2 @ 引用驱动范围：默认只发当前文档且无常驻范围文字；@ 文件夹 chip 即范围展示，payload folders=[root]；无重复 @")
            print("PASS", cases[-1], flush=True)

            # ================= P3 长文档极简单行提示 =================
            ctx, page = fresh_page(
                browser, errors, "P3",
                init_js="window.desktop.ai.limits = async () => ({ ok: true, limits: { document: 30, folder: 20000 } });",
            )
            notice = page.evaluate(
                """() => {
                  const n = document.getElementById('ai-context-notice');
                  const cs = getComputedStyle(n);
                  return { text: n.textContent, hidden: n.hidden, whiteSpace: cs.whiteSpace, overflow: cs.textOverflow,
                    fontSize: cs.fontSize, height: Math.round(n.getBoundingClientRect().height), tip: n.dataset.tip || '' };
                }"""
            )
            assert notice["hidden"] is False and "较长" in notice["text"] and "按需检索" in notice["text"], notice
            assert notice["whiteSpace"] == "nowrap" and notice["overflow"] == "ellipsis", notice
            assert notice["fontSize"] == "11px" and notice["height"] <= 20 and "\n" not in notice["text"], notice
            assert notice["tip"] == notice["text"], notice
            set_ai_mode(page, "task", wait=120)
            task_notice = page.evaluate(
                """() => { const n = document.getElementById('ai-context-notice'); const cs = getComputedStyle(n);
                  return { text: n.textContent, hidden: n.hidden, whiteSpace: cs.whiteSpace,
                    height: Math.round(n.getBoundingClientRect().height) }; }"""
            )
            assert task_notice["hidden"] is False and "任务只读所选范围" in task_notice["text"] and "仅发送开头 30 字" in task_notice["text"], task_notice
            assert task_notice["whiteSpace"] == "nowrap" and task_notice["height"] <= 20, task_notice
            set_ai_mode(page, "review", wait=120)
            review_notice = page.locator("#ai-context-notice").inner_text()
            assert "审阅固定读当前文档" in review_notice and "仅发送开头 30 字" in review_notice, review_notice
            # 换成短文档后默认问答不再显示任何范围提示。
            ink_load(page, "# 短\n\n短文本。\n", name="短.md")
            page.wait_for_timeout(220)
            set_ai_mode(page, "chat", wait=120)
            short = page.evaluate("() => ({ hidden: document.getElementById('ai-context-notice').hidden, text: document.getElementById('ai-context-notice').textContent })")
            assert short["hidden"] is True and short["text"] == "", short
            ctx.close()
            cases.append("P3 长文档单行提示：11px / nowrap / ellipsis / 高度单行，完整文本在 data-tip；任务与审阅如实说明截断；短文档默认无提示")
            print("PASS", cases[-1], flush=True)

            # ================= P4 权限模式头部菜单 =================
            ctx, page = fresh_page(browser, errors, "P4")
            apply0 = page.evaluate(
                """() => {
                  const b = document.getElementById('ai-apply-mode-btn');
                  return { short: document.getElementById('ai-apply-mode-short').textContent, icon: b.dataset.icon,
                    tip: b.dataset.tip, aria: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'),
                    menuHidden: document.getElementById('ai-apply-mode-menu').hidden,
                    stored: localStorage.getItem('inkstone.applyMode'),
                    oldEls: document.querySelectorAll('#ai-apply-mode-toggle, #ai-apply-mode-label, .ai-apply-mode').length };
                }"""
            )
            # WP5.2（D2 拍板）：默认权限从逐条确认改为直改（direct），图标闪电 + 短词「直改」；
            # 另一项是「先确认再应用」（confirmed），旧钩子 data-apply-legacy 保留。
            assert apply0["short"] == "直改" and apply0["icon"] == "zap", apply0
            assert apply0["tip"] == apply0["aria"] == "修改权限：直改" and apply0["menuHidden"] and apply0["expanded"] == "false", apply0
            assert apply0["stored"] is None and apply0["oldEls"] == 0, apply0
            page.locator("#ai-apply-mode-btn").click()
            page.wait_for_timeout(100)
            menu = page.evaluate(
                """() => ({
                  hidden: document.getElementById('ai-apply-mode-menu').hidden,
                  expanded: document.getElementById('ai-apply-mode-btn').getAttribute('aria-expanded'),
                  items: [...document.querySelectorAll('#ai-apply-mode-menu [data-apply-mode]')].map((b) => ({
                    mode: b.dataset.applyMode, role: b.getAttribute('role'), checked: b.getAttribute('aria-checked'),
                    title: b.querySelector('.ai-menu-title')?.textContent || '', desc: b.querySelector('.ai-menu-desc')?.textContent || '' })),
                })"""
            )
            assert menu["hidden"] is False and menu["expanded"] == "true", menu
            assert [i["mode"] for i in menu["items"]] == ["direct", "confirmed"], menu
            assert all(i["role"] == "menuitemradio" and i["title"] and i["desc"] for i in menu["items"]), menu
            assert menu["items"][0]["checked"] == "true" and menu["items"][1]["checked"] == "false", menu
            assert menu["items"][0]["title"] == "直改" and menu["items"][1]["title"] == "先确认再应用", menu
            assert "变更集" in menu["items"][0]["desc"] and "逐条采纳" in menu["items"][1]["desc"], menu
            page.keyboard.press("Escape")
            page.wait_for_timeout(100)
            esc = page.evaluate(
                """() => ({ hidden: document.getElementById('ai-apply-mode-menu').hidden,
                  expanded: document.getElementById('ai-apply-mode-btn').getAttribute('aria-expanded'),
                  active: document.activeElement?.id || '' })"""
            )
            assert esc == {"hidden": True, "expanded": "false", "active": "ai-apply-mode-btn"}, esc
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="confirmed"]').click()
            page.wait_for_timeout(150)
            confirmed = page.evaluate(
                """() => {
                  const b = document.getElementById('ai-apply-mode-btn');
                  return { short: document.getElementById('ai-apply-mode-short').textContent, icon: b.dataset.icon,
                    tip: b.dataset.tip, checked: [...document.querySelectorAll('#ai-apply-mode-menu [data-apply-mode]')].map((i) => [i.dataset.applyMode, i.getAttribute('aria-checked')]),
                    stored: localStorage.getItem('inkstone.applyMode'),
                    menuHidden: document.getElementById('ai-apply-mode-menu').hidden, active: document.activeElement?.id || '' };
                }"""
            )
            assert confirmed["short"] == "先确认" and confirmed["icon"] == "shield" and confirmed["tip"] == "修改权限：先确认", confirmed
            assert confirmed["checked"] == [["direct", "false"], ["confirmed", "true"]] and confirmed["stored"] == "confirmed", confirmed
            assert confirmed["menuHidden"] is True and confirmed["active"] == "ai-apply-mode-btn", confirmed
            page.locator("#ai-apply-mode-btn").click()
            page.locator("#editor").click(position={"x": 200, "y": 200})
            page.wait_for_timeout(100)
            assert page.locator("#ai-apply-mode-menu").evaluate("el => el.hidden") is True
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="direct"]').click()
            page.wait_for_timeout(150)
            direct = page.evaluate(
                """() => ({ short: document.getElementById('ai-apply-mode-short').textContent,
                  stored: localStorage.getItem('inkstone.applyMode'),
                  checked: document.querySelector('#ai-apply-mode-menu [data-apply-mode="direct"]').getAttribute('aria-checked'),
                  legacyChecked: document.querySelector('#ai-apply-mode-menu [data-apply-mode="direct"]').dataset.applyLegacy })"""
            )
            assert direct["short"] == "直改" and direct["stored"] is None and direct["checked"] == "true" and direct["legacyChecked"] == "auto", direct
            ctx.close()
            cases.append("P4 权限模式进头部（D2）：默认直改（闪电+直改），两项菜单带说明与 aria-checked；切换写 localStorage，Esc/外点关闭并还焦点")
            print("PASS", cases[-1], flush=True)

            # ================= P5 意图胶囊 6 模式 =================
            ctx, page = fresh_page(browser, errors, "P5")
            MODES = [
                ("chat", "问答", "发送", "发送问题", "就当前文档提问"),
                ("review", "修改", "审阅", "发送修改要求", "描述你希望如何修改文档"),
                ("generate", "生成", "生成", "生成草稿", "想写什么"),
                ("organize", "整理", "整理", "开始整理", "选择整理方式后发送"),
                ("task", "任务", "开始", "开始任务", "描述要让 Agent 做的事"),
                ("analysis", "分析", "分析", "分析文档", "点击上方"),
            ]
            cap0 = page.evaluate(
                """() => ({
                  label: document.getElementById('ai-mode-label').textContent,
                  tip: document.getElementById('ai-mode-btn').dataset.tip,
                  menuHidden: document.getElementById('ai-mode-menu').hidden,
                  tabPages: document.querySelectorAll('.ai-tab-page, .ai-panel-tabs').length,
                  menuItems: document.querySelectorAll('#ai-mode-menu .ai-tab').length,
                })"""
            )
            assert cap0 == {"label": "问答", "tip": "当前意图：问答", "menuHidden": True, "tabPages": 0, "menuItems": 6}, cap0
            page.locator("#ai-mode-btn").click()
            page.wait_for_timeout(100)
            opened = page.evaluate(
                """() => [...document.querySelectorAll('#ai-mode-menu .ai-tab')].map((b) => ({
                  tab: b.dataset.tab, visible: !!b.getClientRects().length, title: b.querySelector('.ai-menu-title')?.textContent || '',
                  desc: b.querySelector('.ai-menu-desc')?.textContent || '', tip: b.dataset.tip || '' }))"""
            )
            assert len(opened) == 6 and all(o["visible"] and o["title"] and o["desc"] and o["desc"] == o["tip"] for o in opened), opened
            page.keyboard.press("Escape")
            page.wait_for_timeout(80)
            assert page.locator("#ai-mode-menu").evaluate("el => el.hidden") is True
            for tab, label, send_label, send_tip, placeholder_bit in MODES:
                set_ai_mode(page, tab, wait=120)
                m = page.evaluate(
                    """() => ({
                      label: document.getElementById('ai-mode-label').textContent,
                      tip: document.getElementById('ai-mode-btn').dataset.tip,
                      menuHidden: document.getElementById('ai-mode-menu').hidden,
                      active: document.querySelector('#ai-mode-menu .ai-tab.active')?.dataset.tab || '',
                      checked: [...document.querySelectorAll('#ai-mode-menu .ai-tab[aria-checked="true"]')].map((b) => b.dataset.tab),
                      placeholder: document.getElementById('ai-task-goal').placeholder,
                      send: document.getElementById('ai-task-start').textContent.trim(),
                      sendTip: document.getElementById('ai-task-start').dataset.tip,
                      activeFocus: document.activeElement?.id || '',
                    })"""
                )
                assert m["label"] == label and m["tip"] == f"当前意图：{label}" and m["menuHidden"] is True, (tab, m)
                assert m["active"] == tab and m["checked"] == [tab], (tab, m)
                assert placeholder_bit in m["placeholder"], (tab, m["placeholder"])
                assert send_label in m["send"] and m["sendTip"] == send_tip, (tab, m)
            ctx.close()
            cases.append("P5 意图胶囊：6 模式收进输入区左上菜单（带说明/aria-checked），切换后胶囊/placeholder/发送按钮文案同步变化")
            print("PASS", cases[-1], flush=True)

            # ================= P6 面板自由伸缩 =================
            ctx, page = fresh_page(browser, errors, "P6")
            g0 = page.evaluate(
                """() => {
                  const g = document.getElementById('ai-panel-gutter'); const cs = getComputedStyle(g);
                  const r = g.getBoundingClientRect();
                  return { display: cs.display, role: g.getAttribute('role'), orient: g.getAttribute('aria-orientation'),
                    tabIndex: g.tabIndex, min: g.getAttribute('aria-valuemin'), max: g.getAttribute('aria-valuemax'),
                    now: g.getAttribute('aria-valuenow'), width: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(),
                    x: r.left + r.width / 2, y: r.top + 300 };
                }"""
            )
            assert g0["display"] == "block" and g0["role"] == "separator" and g0["orient"] == "vertical" and g0["tabIndex"] == 0, g0
            assert g0["min"] == "280" and g0["max"] == "560" and g0["now"] == "340", g0
            assert g0["width"] == "340px", g0
            # 拖拽：右停靠时向左拖 80px → 420px，拖拽中加 body class；松手写 localStorage。
            page.mouse.move(g0["x"], g0["y"])
            page.mouse.down()
            page.mouse.move(g0["x"] - 80, g0["y"], steps=5)
            during = page.evaluate(
                """() => ({ cls: document.body.classList.contains('agent-panel-resizing'),
                  width: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(),
                  pad: getComputedStyle(document.body).paddingRight })"""
            )
            assert during["cls"] is True and during["width"] == "420px" and during["pad"] == "420px", during
            page.mouse.up()
            page.wait_for_timeout(150)
            dragged = page.evaluate(
                """() => ({ cls: document.body.classList.contains('agent-panel-resizing'),
                  width: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(),
                  pad: getComputedStyle(document.body).paddingRight, stored: localStorage.getItem('inkstone.agentPanelWidth'),
                  dock: document.body.dataset.dock, now: document.getElementById('ai-panel-gutter').getAttribute('aria-valuenow'),
                  panelW: Math.round(document.getElementById('ai-panel').getBoundingClientRect().width) })"""
            )
            assert dragged["cls"] is False and dragged["width"] == "420px" and dragged["pad"] == "420px", dragged
            assert dragged["stored"] == "420" and dragged["dock"] == "docked" and dragged["now"] == "420" and dragged["panelW"] == 420, dragged
            # 刷新恢复（启动时读取并 clamp）。
            page.reload()
            app_ready(page)
            page.wait_for_timeout(120)
            open_panel(page)
            page.wait_for_timeout(120)
            restored = page.evaluate(
                """() => ({ width: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(),
                  pad: getComputedStyle(document.body).paddingRight, stored: localStorage.getItem('inkstone.agentPanelWidth'),
                  panelW: Math.round(document.getElementById('ai-panel').getBoundingClientRect().width) })"""
            )
            assert restored["width"] == "420px" and restored["pad"] == "420px" and restored["panelW"] == 420 and restored["stored"] == "420", restored
            # 双击 gutter 复位 340px。
            page.locator("#ai-panel-gutter").dblclick()
            page.wait_for_timeout(150)
            reset = page.evaluate(
                """() => ({ width: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(),
                  stored: localStorage.getItem('inkstone.agentPanelWidth'), pad: getComputedStyle(document.body).paddingRight })"""
            )
            assert reset == {"width": "340px", "stored": "340", "pad": "340px"}, reset
            # 键盘：ArrowLeft 加宽 +20，ArrowRight 缩回，Home 复位。
            page.locator("#ai-panel-gutter").focus()
            page.keyboard.press("ArrowLeft")
            page.wait_for_timeout(100)
            assert page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim()") == "360px"
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(100)
            assert page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim()") == "340px"
            page.keyboard.press("ArrowLeft")
            page.keyboard.press("Home")
            page.wait_for_timeout(100)
            assert page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim()") == "340px"
            # 夹紧：大幅向右拖 → 280px；大幅向左拖 → 560px。
            box = page.locator("#ai-panel-gutter").bounding_box()
            cx, cy = box["x"] + box["width"] / 2, 300
            page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx + 700, cy, steps=8); page.mouse.up()
            page.wait_for_timeout(150)
            shrunk = page.evaluate("() => ({ w: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(), stored: localStorage.getItem('inkstone.agentPanelWidth') })")
            assert shrunk == {"w": "280px", "stored": "280"}, shrunk
            box = page.locator("#ai-panel-gutter").bounding_box()
            cx = box["x"] + box["width"] / 2
            page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx - 700, cy, steps=8); page.mouse.up()
            page.wait_for_timeout(150)
            grown = page.evaluate("() => ({ w: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(), stored: localStorage.getItem('inkstone.agentPanelWidth'), dock: document.body.dataset.dock, pad: getComputedStyle(document.body).paddingRight })")
            assert grown["w"] == "560px" and grown["stored"] == "560" and grown["dock"] == "docked" and grown["pad"] == "560px", grown
            # 启动恢复 clamp：写超界值后刷新。
            page.evaluate("() => localStorage.setItem('inkstone.agentPanelWidth', '9999')")
            page.reload(); app_ready(page); page.wait_for_timeout(120); open_panel(page); page.wait_for_timeout(120)
            clamped = page.evaluate("() => ({ w: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim(), now: document.getElementById('ai-panel-gutter').getAttribute('aria-valuenow') })")
            assert clamped == {"w": "560px", "now": "560"}, clamped
            # drawer 档（<900px）：面板全宽，不显示 gutter；回到宽屏恢复 gutter。
            page.set_viewport_size({"width": 800, "height": 900})
            page.wait_for_timeout(350)
            drawer = page.evaluate(
                """() => ({ dock: document.body.dataset.dock,
                  gutter: getComputedStyle(document.getElementById('ai-panel-gutter')).display,
                  panelW: Math.round(document.getElementById('ai-panel').getBoundingClientRect().width),
                  vw: window.innerWidth })"""
            )
            assert drawer["dock"] == "drawer" and drawer["gutter"] == "none" and abs(drawer["panelW"] - drawer["vw"]) <= 1, drawer
            page.set_viewport_size(VIEW)
            page.wait_for_timeout(350)
            wide = page.evaluate(
                """() => ({ dock: document.body.dataset.dock, gutter: getComputedStyle(document.getElementById('ai-panel-gutter')).display,
                  w: getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim() })"""
            )
            assert wide["dock"] == "docked" and wide["gutter"] == "block", wide
            # 折叠窄条 44px 逻辑保留（仅在 floating 档可用；折叠后 gutter 隐藏）。
            page.set_viewport_size({"width": 1100, "height": 900})
            page.wait_for_timeout(350)
            assert page.evaluate("() => document.body.dataset.dock") == "floating"
            page.locator(".agent-collapse").click()
            page.wait_for_timeout(180)
            folded = page.evaluate(
                """() => ({ w: Math.round(document.getElementById('ai-panel').getBoundingClientRect().width),
                  gutter: getComputedStyle(document.getElementById('ai-panel-gutter')).display })"""
            )
            assert folded["w"] == 44 and folded["gutter"] == "none", folded
            page.locator(".agent-expand").click()
            page.wait_for_timeout(150)
            ctx.close()
            cases.append("P6 面板伸缩：gutter 拖拽改 --agent-w/让位/停靠，localStorage 恢复与 [280,560] 夹紧，双击/键盘复位，drawer 档隐藏且全宽，44px 窄条保留")
            print("PASS", cases[-1], flush=True)

            # ================= P7 AI 回复最小安全 Markdown =================
            ctx, page = fresh_page(browser, errors, "P7")
            ANSWER = (
                "**可以再看的地方** 和 `inline_code`\n"
                "### 小标题\n"
                "- 无序一\n"
                "- 无序二\n"
                "1. 有序一\n"
                "2. 有序二\n"
                "```js\nconst a = 1 < 2;\n```\n"
                "[链接文字](https://example.invalid/x)\n"
                "<script>window.__mdXss = 1</script>\n"
                "引用：实验数据表明效果很好。"
            )
            page.evaluate(
                "(ans) => { window.__fakeAI.document = () => ({ ok: true, answer: ans, trace: [], history: [] }); }",
                ANSWER,
            )
            page.locator("#ai-task-goal").fill("渲染测试")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(400)
            md = page.evaluate(
                """() => {
                  const root = document.querySelector('#ai-messages .ai-md');
                  if (!root) return null;
                  const cite = root.querySelector('.ai-cite');
                  return {
                    hasMd: true,
                    rawStars: root.textContent.includes('**'),
                    strong: root.querySelector('strong')?.textContent || '',
                    inlineCode: root.querySelector('.ai-md-inline-code')?.textContent || '',
                    inlineCodeBg: root.querySelector('.ai-md-inline-code') ? getComputedStyle(root.querySelector('.ai-md-inline-code')).backgroundColor : '',
                    headings: [...root.querySelectorAll('.ai-md-heading')].map((h) => h.textContent),
                    ul: [...root.querySelectorAll('ul.ai-md-list > li')].map((li) => li.textContent),
                    ol: [...root.querySelectorAll('ol.ai-md-list > li')].map((li) => li.textContent),
                    pre: root.querySelector('pre.ai-md-code')?.textContent || '',
                    preCode: root.querySelector('pre.ai-md-code > code')?.textContent || '',
                    anchors: root.querySelectorAll('a').length,
                    imgs: root.querySelectorAll('img').length,
                    scripts: root.querySelectorAll('script').length,
                    linksText: root.textContent.includes('链接文字'),
                    urlHidden: !root.textContent.includes('example.invalid'),
                    scriptLiteral: root.textContent.includes('<script>'),
                    xss: window.__mdXss || 0,
                    citeQuote: cite?.dataset.quote || '',
                    citeTag: cite?.tagName || '',
                  };
                }"""
            )
            assert md and md["hasMd"] and not md["rawStars"], md
            assert md["strong"] == "可以再看的地方" and md["inlineCode"] == "inline_code", md
            assert md["headings"] == ["小标题"], md
            assert md["ul"] == ["无序一", "无序二"] and md["ol"] == ["有序一", "有序二"], md
            assert md["pre"].startswith("const a = 1") and md["preCode"].startswith("const a = 1"), md
            assert md["anchors"] == 0 and md["imgs"] == 0 and md["scripts"] == 0, md
            assert md["linksText"] is True and md["urlHidden"] is True, md
            assert md["xss"] == 0, md
            assert md["citeTag"] == "BUTTON" and md["citeQuote"] == "实验数据表明效果很好。", md
            page.locator("#ai-messages .ai-md .ai-cite").click()
            page.wait_for_timeout(200)
            selected = page.evaluate(
                """() => ({ sel: String(window.getSelection() || ''),
                  toast: document.getElementById('toast').classList.contains('show') ? document.getElementById('toast').textContent : '' })"""
            )
            assert "实验数据表明效果很好。" in selected["sel"] and selected["toast"] != "未在当前文档中找到该引用", selected
            ctx.close()
            cases.append("P7 AI 回复安全 Markdown：粗体/行内代码/围栏代码/列表/标题，链接只显示文字且无外链/图片/脚本执行，「引用：」仍可点击")
            print("PASS", cases[-1], flush=True)

            assert not errors, errors
        finally:
            RESULTS.write_text(
                json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            browser.close()
            if server:
                server.terminate()
                server.wait(timeout=5)

    print("ALL PASS", len(cases), flush=True)
except Exception:
    print("FAIL after", len(cases), "cases", flush=True)
    raise