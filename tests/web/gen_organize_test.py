"""功能 8 / 9 契约：AI 生成新文档、AI 整理与结构化。

红线口径（AGENTS.md 最高原则 2、3）：
- 生成 / 整理结果先进待审阅草稿卡或既有提案仓库，正文不被自动写盘；
- 「在新页打开 / 保存为新文档」只走既有 perform 保存入口，不新增写通道；
- 新草稿是独立文件，不覆盖原文档。

这里只伪造 ``window.desktop.ai`` 与 ``desktop.perform`` 这两个 IPC 边界
（见 ``inktest.install_fake_ai``），ai.js → drafts.js → 提案仓库 / 编辑器流水线全部走真实路径。
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, install_fake_ai, set_ai_mode, _ink_md  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "gen-organize-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 原始文档\n\n第一段旧文本在这里。\n\n第二段保持不动。\n"
GEN_BODY = "# 读书笔记\n## 第一章\n草稿正文，待审阅。"
GEN_TITLE = "读书笔记"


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


def open_panel(page, tab):
    if page.evaluate("() => document.getElementById('ai-panel').hidden"):
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
    set_ai_mode(page, tab, wait=150)


def state(page):
    return page.evaluate("""() => ({
      genDraftHidden: document.getElementById('ai-gen-draft').hidden,
      genDraftBody: document.querySelector('#ai-gen-draft .ai-draft-body')?.textContent || '',
      genDraftTitle: document.querySelector('#ai-gen-draft .ai-draft-title')?.textContent || '',
      orgDraftHidden: document.getElementById('ai-org-draft').hidden,
      orgDraftBody: document.querySelector('#ai-org-draft .ai-draft-body')?.textContent || '',
      cards: Array.from(document.querySelectorAll('.ai-proposal-card[data-proposal]')).map((c) => c.dataset.id),
      perform: window.__fakeAI.calls.filter((c) => c.kind === 'perform'),
      genCalls: window.__fakeAI.calls.filter((c) => c.kind === 'generate'),
      orgCalls: window.__fakeAI.calls.filter((c) => c.kind === 'organize'),
    })""")


def boot(browser):
    context = browser.new_context(viewport=WIDE)
    page = context.new_page()
    install_fake_ai(page)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    app_ready(page)
    # D2 拍板（2026-12-19）：默认直改会把整理建议直接写入并记入变更集；本用例锁定的是
    # 「整理建议进提案仓库、由用户逐条审阅」的既有契约，因此显式开启可选的「先确认再应用」。
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('inkstone.applyMode', 'confirmed'); }")
    page.reload()
    app_ready(page)
    ink_load(page, DOC, name="原始文档.md")
    page.wait_for_timeout(200)
    return context, page, errors


cases = []
server = wait_server()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        try:
            # G1 生成草稿先进审阅卡：正文不被写，范围随调用一并发出。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.generate = { ok: true, draft: { title: '读书笔记', body: '# 读书笔记\n## 第一章\n草稿正文，待审阅。' }, references: [] }; }""")
            open_panel(page, "generate")
            page.locator("#ai-task-goal").fill("写一份读书笔记")
            page.locator("#ai-task-start").click()
            for _ in range(100):
                s = state(page)
                if not s["genDraftHidden"]:
                    break
                page.wait_for_timeout(50)
            s = state(page)
            assert not s["genDraftHidden"], s
            assert s["genDraftTitle"] == GEN_TITLE, s
            assert "草稿正文，待审阅。" in s["genDraftBody"], s
            # 红线：草稿只是待审阅状态，原文档正文一字未改；启动 restore 是既有引导路径。
            assert _ink_md(page) == DOC, s
            assert [c["action"] for c in s["perform"] if c["action"] != "restore"] == [], s
            assert s["genCalls"][-1]["args"][0] == "写一份读书笔记", s
            assert s["genCalls"][-1]["args"][1] == {"document": True, "folders": []}, s["genCalls"]
            assert s["genCalls"][-1]["args"][2]["text"] == DOC, s
            cases.append("G1 生成草稿先入审阅卡；正文与磁盘均不被写；范围随调用如实发出")

            # G2 丢弃：卡片消失，正文仍不变。
            page.locator("#ai-gen-draft .ai-draft-actions button:nth-child(3)").click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["genDraftHidden"] and _ink_md(page) == DOC, s
            cases.append("G2 丢弃草稿：审阅卡关闭，原文档正文保留")
            context.close()

            # G3 「在新页打开」：走既有 new 入口，草稿进入干净缓冲区；不产生保存写盘。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.generate = { ok: true, draft: { title: '读书笔记', body: '# 读书笔记\n## 第一章\n草稿正文，待审阅。' }, references: [] }; }""")
            open_panel(page, "generate")
            page.locator("#ai-task-goal").fill("写读书笔记")
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if state(page)["genDraftBody"]:
                    break
                page.wait_for_timeout(50)
            page.locator("#ai-gen-draft .ai-draft-actions button:nth-child(1)").click()
            page.wait_for_timeout(300)
            s = state(page)
            newCalls = [c for c in s["perform"] if c["action"] == "new"]
            assert newCalls, s
            assert GEN_BODY in _ink_md(page), s
            # 新页未保存：没有任何 save / saveAs 写盘动作。
            assert not any(c["action"] in ("save", "saveAs") for c in s["perform"]), s
            cases.append("G3 在新页打开：经既有 new 入口载入草稿，未触发保存写盘")
            context.close()

            # G4 「保存为新文档」：new → save 走既有保存入口，快照文本是草稿；不回写原文档。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.generate = { ok: true, draft: { title: '读书笔记', body: '# 读书笔记\n## 第一章\n草稿正文，待审阅。' }, references: [] }; }""")
            open_panel(page, "generate")
            page.locator("#ai-task-goal").fill("写读书笔记")
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if state(page)["genDraftBody"]:
                    break
                page.wait_for_timeout(50)
            page.locator("#ai-gen-draft .ai-draft-actions button:nth-child(2)").click()
            page.wait_for_timeout(300)
            s = state(page)
            actions = [c["action"] for c in s["perform"] if c["action"] != "restore"]
            assert actions[:2] == ["new", "save"], s
            saveCall = next(c for c in s["perform"] if c["action"] == "save")
            assert saveCall["snapshot"]["text"] == GEN_BODY, s
            assert saveCall["snapshot"]["filename"] == "读书笔记.md", s
            cases.append("G4 保存为新文档：经既有 save 入口写草稿快照，文件名独立，不覆盖原文")
            context.close()

            # G5 「保存为新文档」在未保存检查对话框点取消：整条链路中止，不发生任何写盘，
            # 原文档正文保持不动（红线：取消信号必须回传，不得接着把原缓冲区写回原路径）。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.generate = { ok: true, draft: { title: '读书笔记', body: '# 读书笔记\n## 第一章\n草稿正文，待审阅。' }, references: [] }; }""")
            open_panel(page, "generate")
            page.locator("#ai-task-goal").fill("写读书笔记")
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if state(page)["genDraftBody"]:
                    break
                page.wait_for_timeout(50)
            # 让 new 返回 canceled：模拟未保存检查对话框点「取消」。
            page.evaluate(r"""() => { window.__fakeAI.performReply = (action) => action === 'new' ? { canceled: true, action: 'new' } : { ok: false, action }; }""")
            page.locator("#ai-gen-draft .ai-draft-actions button:nth-child(2)").click()
            page.wait_for_timeout(300)
            s = state(page)
            actions = [c["action"] for c in s["perform"] if c["action"] != "restore"]
            assert actions == ["new"], s
            assert s["perform"][-1]["reply"].get("canceled") is True, s
            assert not any(c["action"] in ("save", "saveAs") for c in s["perform"]), s
            assert _ink_md(page) == DOC, s
            cases.append("G5 保存为新文档遇取消：中止链路，无 save/saveAs 写盘，原文档正文保留")
            context.close()

            # G6 runDesktop 第三态：desktopBusy / 输入法组词 / perform 抛错时返回 undefined，
            # 而不是 {canceled:true}。守卫必须同样中止——否则草稿会顶掉原缓冲区并清空
            # undo/redo，但提示仍说「你的内容仍保留在编辑器中」。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.generate = { ok: true, draft: { title: '读书笔记', body: '# 读书笔记\n## 第一章\n草稿正文，待审阅。' }, references: [] }; }""")
            open_panel(page, "generate")
            page.locator("#ai-task-goal").fill("写读书笔记")
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if state(page)["genDraftBody"]:
                    break
                page.wait_for_timeout(50)
            # new 返回 undefined：模拟忙 / 组词 / 异常这三条不返回对象的路径。
            page.evaluate(r"""() => { window.__fakeAI.performReply = (action) => action === 'new' ? undefined : { ok: false, action }; }""")
            page.locator("#ai-gen-draft .ai-draft-actions button:nth-child(2)").click()
            page.wait_for_timeout(300)
            s = state(page)
            actions = [c["action"] for c in s["perform"] if c["action"] != "restore"]
            assert actions == ["new"], s
            assert s["perform"][-1].get("reply") is None, s
            assert not any(c["action"] in ("save", "saveAs") for c in s["perform"]), s
            assert _ink_md(page) == DOC, s
            cases.append("G6 保存为新文档遇 runDesktop 第三态（undefined）：同样中止，不替换正文、不写盘")
            context.close()

            # O1 章节补全：整理结果进既有提案仓库，正文不变，由用户逐条确认。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.organize = { ok: true, items: [
                { original: '第一段旧文本在这里。', suggested: '## 一、缘起\n第一段旧文本在这里。', reason: '补上缺失的二级章节' },
            ] }; }""")
            open_panel(page, "organize")
            page.locator('input[name="ai-org-mode"][value="outline"]').check()
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if state(page)["cards"]:
                    break
                page.wait_for_timeout(50)
            s = state(page)
            assert len(s["cards"]) == 1, s
            assert _ink_md(page) == DOC, s
            assert s["orgCalls"][-1]["args"][0] == "outline", s
            cases.append("O1 章节补全：修改提案进仓库逐条待确认，原文档不被直接覆盖")
            context.close()

            # O2 知识卡片：整理结果作为待审阅草稿，正文不变。
            context, page, errors = boot(browser)
            page.evaluate(r"""() => { window.__fakeAI.organize = { ok: true, draft: { title: '知识卡片', body: '# 知识卡片\n- 要点一\n- 要点二' } }; }""")
            open_panel(page, "organize")
            page.locator('input[name="ai-org-mode"][value="card"]').check()
            page.locator("#ai-task-start").click()
            for _ in range(100):
                if not state(page)["orgDraftHidden"]:
                    break
                page.wait_for_timeout(50)
            s = state(page)
            assert not s["orgDraftHidden"], s
            assert "要点一" in s["orgDraftBody"], s
            assert _ink_md(page) == DOC, s
            cases.append("O2 知识卡片：草稿待审阅，原文档正文保留")
            context.close()

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
