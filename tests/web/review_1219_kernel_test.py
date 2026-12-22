"""12-19 重新决策（条目 27）· WP1 回归：D6（条目 4/5/6）+ D1（零语法噪声、激活零位移）。

这里锁的是**几何与可见性**，不是「看起来对」：
- 条目 4：点击空行，整页不位移（active 不再改参与布局的高度）。
- 条目 5：列表 / 有序列表 / 任务项 active 保留符号、复选框与缩进。
- 条目 6：标题末尾回车、下一块已是空行时不吞键（h1–h6 与 setext）。
- D1：行内标记恒隐（任何状态）；代码/公式直接就地编辑，HTML 走显式源码子模式，
  水平线保持原子渲染；点击/进入不推动下方内容；引用块 active 不改 padding-left。

运行：先起本地静态服务（或设 INKSTONE_WEB_URL），再 `python tests/web/review_1219_kernel_test.py`。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "review-1219-kernel-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

DOC = (
    "# 一级标题\n\n"
    "## 二级标题\n\n"
    "正文里有**加粗**、*斜体*和~~删除线~~，还有行内代码`code`。\n\n"
    "- 无序列表一\n"
    "- 无序列表二\n\n"
    "1. 有序列表一\n"
    "2. 有序列表二\n\n"
    "> 这是一段引用文字。\n\n"
    "---\n\n"
    "| 列一 | 列二 |\n"
    "| --- | --- |\n"
    "| 甲 | 乙 |\n\n"
    "```js\nconst a = 1;\n```\n\n"
    "空行下方的段落。\n"
)

PROBE = """() => [...document.querySelectorAll('#editor .block')].map((b) => {
  const r = b.getBoundingClientRect();
  const src = b.querySelector(':scope > .block-source');
  const prev = b.querySelector(':scope > .block-preview');
  const before = getComputedStyle(b, '::before');
  const box = b.querySelector('.task-box');
  return {
    cls: b.className,
    top: Math.round(r.top * 10) / 10,
    height: Math.round(r.height * 10) / 10,
    paddingLeft: getComputedStyle(b).paddingLeft,
    beforeDisplay: before.display,
    beforeContent: before.content,
    sourceDisplay: src ? getComputedStyle(src).display : null,
    previewDisplay: prev ? getComputedStyle(prev).display : null,
    previewVisibility: prev ? getComputedStyle(prev).visibility : null,
    taskBoxDisplay: box ? getComputedStyle(box).display : null,
    marks: [...b.querySelectorAll('.syntax-mark')].map((m) => [m.dataset.mark || '', getComputedStyle(m).display]),
  };
})"""


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        return subprocess.Popen(
            [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def boot(page):
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => localStorage.clear()")
    page.reload()
    app_ready(page)


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def blur(page):
    """点一下编辑器之外：清掉 active，回到「没有任何块被点亮」的状态。"""
    page.mouse.click(20, 20)
    page.wait_for_timeout(150)


def probe(page):
    return page.evaluate(PROBE)


def click_block(page, block_class, index=0, dy=None):
    """真实鼠标点击第 index 个指定类型块（落在块体上半部）。"""
    box = page.evaluate(
        """({ block_class, index, dy }) => {
          const el = [...document.querySelectorAll('#editor .block')].filter((b) => b.classList.contains(block_class))[index];
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + Math.min(30, r.width / 2), y: r.top + (dy === null ? Math.min(r.height / 2, 14) : dy) };
        }""",
        {"block_class": block_class, "index": index, "dy": dy},
    )
    assert box, f"找不到 .{block_class}[{index}]"
    page.mouse.click(box["x"], box["y"])
    page.wait_for_timeout(200)


def click_end_of_text(page, selector):
    """点击块内最后一个可见文本节点的末尾（真实鼠标）。"""
    pos = page.evaluate(
        """(selector) => {
          const host = document.querySelector(selector);
          if (!host) return null;
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let last = null, node;
          while ((node = walker.nextNode())) {
            if (node.parentElement?.closest('.syntax-mark')) continue;
            last = node;
          }
          if (!last) return null;
          const r = document.createRange();
          r.setStart(last, last.data.length);
          r.setEnd(last, last.data.length);
          const rect = r.getBoundingClientRect();
          return { x: rect.right - 0.5, y: rect.top + rect.height / 2 };
        }""",
        selector,
    )
    assert pos, f"找不到 {selector} 的文本末尾"
    page.mouse.click(pos["x"], pos["y"])
    page.wait_for_timeout(150)


def geometry(rows):
    return [(row["top"], row["height"]) for row in rows]


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport={"width": 1440, "height": 1040})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    try:
        boot(page)
        ink_load(page, DOC, name="review-1219-kernel.md")

        # --- 条目 4：点击空行，整页不位移 -------------------------------------
        blur(page)
        before = probe(page)
        blank = page.evaluate(
            """() => { const b = document.querySelector('#editor .block.blank');
              const r = b.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; }"""
        )
        page.mouse.click(blank["x"], blank["y"])
        page.wait_for_timeout(200)
        after = probe(page)
        assert geometry(before) == geometry(after), f"点击空行后几何变了：{geometry(before)} → {geometry(after)}"
        assert any("blank active" in row["cls"] for row in after), "空行点击后应当成为活动块"
        cases.append("条目 4：点击空行后全部块 top / height 不变（含下方 22 块）")

        # --- 条目 5：列表 / 有序列表 / 任务项 active 保留符号与缩进 ------------
        blur(page)
        idle = probe(page)
        click_block(page, "list", 0)
        active_ul = probe(page)
        ul_idle = [row for row in idle if "list" in row["cls"].split()]
        ul_active = [row for row in active_ul if "list active" in row["cls"]]
        assert ul_active, "点击后应当有活动列表项"
        idle_first, active_first = ul_idle[0], ul_active[0]
        assert active_first["beforeDisplay"] == idle_first["beforeDisplay"] != "none", (
            f"无序列表活动态丢了符号：{idle_first['beforeDisplay']} → {active_first['beforeDisplay']}")
        assert active_first["beforeContent"] == idle_first["beforeContent"], "无序列表符号内容变了"
        assert active_first["paddingLeft"] == idle_first["paddingLeft"], (
            f"无序列表活动态缩进变了：{idle_first['paddingLeft']} → {active_first['paddingLeft']}")
        assert geometry(idle) == geometry(active_ul), "点击无序列表后几何变了"
        blur(page)
        click_block(page, "list", 2)  # 有序列表一
        active_ol = probe(page)
        ol_active = [row for row in active_ol if "list active" in row["cls"]]
        ol_idle = [row for row in idle if "list" in row["cls"].split()][2]  # 有序列表一（未点击时）
        assert ol_active and ol_active[0]["beforeDisplay"] == "block", f"有序列表活动态丢了序号：{ol_active}"
        assert ol_active[0]["beforeContent"] == ol_idle["beforeContent"], (
            f"有序列表活动态序号内容变了：{ol_idle['beforeContent']} → {ol_active[0]['beforeContent']}")
        assert geometry(idle) == geometry(active_ol), "点击有序列表后几何变了"
        cases.append("条目 5：列表 / 有序列表 active 保留符号与缩进，几何不变")

        # 任务项：复选框在活动态不消失
        task_page = context.new_page()
        task_page.on("dialog", lambda dialog: dialog.accept())
        task_page.on("pageerror", lambda error: errors.append(str(error)))
        boot(task_page)
        ink_load(task_page, "- [ ] 待办事项一\n- [x] 已完成事项\n", name="review-1219-task.md")
        blur(task_page)
        task_idle = probe(task_page)
        click_block(task_page, "list", 0)
        task_active = probe(task_page)
        assert [row["taskBoxDisplay"] for row in task_idle] == [row["taskBoxDisplay"] for row in task_active], (
            f"任务项复选框在活动态消失：{task_idle} → {task_active}")
        assert all(row["taskBoxDisplay"] == "block" for row in task_active if row["taskBoxDisplay"] is not None), (
            f"任务项复选框不可见：{task_active}")
        assert geometry(task_idle) == geometry(task_active), "点击任务项后几何变了"
        cases.append("条目 5：任务项 active 保留复选框与缩进，几何不变")
        task_page.close()

        # --- 条目 6：标题末尾回车不吞键 ----------------------------------------
        for level in range(1, 7):
            marker = "#" * level + " "
            page6 = context.new_page()
            page6.on("dialog", lambda dialog: dialog.accept())
            page6.on("pageerror", lambda error: errors.append(str(error)))
            boot(page6)
            ink_load(page6, f"{marker}标题文字\n\n正文段落。\n", name=f"review-1219-h{level}.md")
            click_end_of_text(page6, "#editor .heading .block-content")
            page6.keyboard.press("Enter")
            page6.wait_for_timeout(200)
            # 回车不吞键：多出一行空行（不新增第二个空行），光标就落在这一行上。
            assert md(page6) == f"{marker}标题文字\n\n\n正文段落。\n", f"h{level} 回车后文本不对：{md(page6)!r}"
            page6.keyboard.type("新")
            page6.wait_for_timeout(250)
            assert md(page6) == f"{marker}标题文字\n新\n\n正文段落。\n", f"h{level} 回车后光标没落到新段落：{md(page6)!r}"
            page6.close()
        cases.append("条目 6：h1–h6 标题末尾回车（后接空行）不吞键，输入落成独立新段落")

        # 标题后没有空行（文档末尾）仍然补一个空段落——既有契约不能被改坏
        page6 = context.new_page()
        page6.on("dialog", lambda dialog: dialog.accept())
        page6.on("pageerror", lambda error: errors.append(str(error)))
        boot(page6)
        ink_load(page6, "## 标题", name="review-1219-h-tail.md")
        click_end_of_text(page6, "#editor .heading .block-content")
        page6.keyboard.press("Enter")
        page6.wait_for_timeout(200)
        assert md(page6) == "## 标题\n\n", f"标题后无空行时回车应补空段落：{md(page6)!r}"
        page6.close()

        # setext 标题同一口径
        page6 = context.new_page()
        page6.on("dialog", lambda dialog: dialog.accept())
        page6.on("pageerror", lambda error: errors.append(str(error)))
        boot(page6)
        ink_load(page6, "标题文字\n===\n\n正文段落。\n", name="review-1219-setext.md")
        click_end_of_text(page6, "#editor .heading .block-content")
        page6.keyboard.press("Enter")
        page6.wait_for_timeout(200)
        assert md(page6) == "标题文字\n===\n\n\n正文段落。\n", f"setext 回车后文本不对：{md(page6)!r}"
        page6.keyboard.type("新")
        page6.wait_for_timeout(250)
        assert md(page6) == "标题文字\n===\n新\n\n正文段落。\n", f"setext 回车后光标没落到新段落：{md(page6)!r}"
        page6.close()
        cases.append("条目 6：setext 标题末尾回车同样不吞键；标题后无空行时仍补空段落")

        # --- D1 第 1 条：行内标记恒隐 -----------------------------------------
        blur(page)
        idle = probe(page)
        click_block(page, "paragraph", 0)
        active = probe(page)
        for rows, label in ((idle, "非活动"), (active, "活动")):
            visible = [
                (row["cls"], mark) for row in rows for mark in row["marks"]
                if mark[1] != "none" and mark[0] not in ("fn-def", "link-def")
            ]
            assert not visible, f"{label}块仍有可见的行内标记：{visible}"
        cases.append("D1：行内标记在活动块与非活动块都 display:none（恒隐）")

        # 脚注 / 链接定义前缀是结构性信息，仍然可见
        defs = context.new_page()
        defs.on("dialog", lambda dialog: dialog.accept())
        defs.on("pageerror", lambda error: errors.append(str(error)))
        boot(defs)
        ink_load(defs, "正文[^n] 与 [文][ref]\n\n[^n]: 注释\n\n[ref]: https://example.com\n", name="review-1219-defs.md")
        blur(defs)
        rows = probe(defs)
        structural = [mark for row in rows for mark in row["marks"] if mark[0] in ("fn-def", "link-def")]
        assert structural and all(mark[1] != "none" for mark in structural), f"脚注 / 链接定义前缀被误隐藏：{rows}"
        cases.append("D1：脚注 / 链接定义前缀保持可见（结构性信息）")
        defs.close()

        # --- D1 第 2/3 条：单击不显原文、几何不变；代码直接就地编辑 ----------
        blur(page)
        idle = probe(page)
        for kind, index in (("table", 0), ("hr", 0), ("code", 0), ("quote", 0)):
            blur(page)
            click_block(page, kind, index)
            clicked = probe(page)
            assert all(row["sourceDisplay"] in (None, "none") for row in clicked), (
                f"单击 {kind} 后原文显形：{[row for row in clicked if row['sourceDisplay'] not in (None, 'none')]}")
            assert geometry(idle) == geometry(clicked), f"单击 {kind} 后几何变了"
            cases.append(f"D1：单击 {kind} 保持渲染态、不显原文、几何不变")
        quote_rows = [row for row in probe(page) if "quote" in row["cls"].split()]
        idle_quote = [row for row in idle if "quote" in row["cls"].split()]
        assert quote_rows and quote_rows[0]["paddingLeft"] == idle_quote[0]["paddingLeft"], (
            f"引用块 active 改了 padding-left：{idle_quote[0]['paddingLeft']} → {quote_rows[0]['paddingLeft']}")
        cases.append("D1：引用块 active 不再改 padding-left")

        # 代码块：点击正文直接进入高亮编辑宿主，双击也不切回原文态；输入更新模型与高亮。
        blur(page)
        idle = probe(page)
        code_block = page.evaluate(
            """() => { const el = document.querySelector('#editor .block.code');
              const r = el.getBoundingClientRect(); return { x: r.left + 60, y: r.top + 20 }; }"""
        )
        page.mouse.click(code_block["x"], code_block["y"])
        page.wait_for_timeout(250)
        editing = probe(page)
        assert not [r for r in editing if "source-editing" in r["cls"]], "代码块点击后不应进入原文态"
        code_row = [r for r in editing if "code" in r["cls"].split()]
        assert code_row and code_row[0]["sourceDisplay"] == "none", f"代码源文不应可见：{code_row}"
        assert page.locator("#editor .block.code .code-editor").is_visible()
        assert geometry(idle) == geometry(editing), f"点击代码块后几何变了：{geometry(idle)} → {geometry(editing)}"
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        page.keyboard.type("// 列三", delay=30)
        page.wait_for_timeout(250)
        text = md(page)
        assert "// 列三" in text, f"代码块内输入没有落进正文：{text!r}"
        assert page.locator("#editor .block.code .block-source").is_hidden()
        assert page.locator("#editor .block.code .code-preview .hljs-comment").count() >= 1
        click_block(page, "paragraph", -1) if False else click_block(page, "paragraph", 0)
        page.wait_for_timeout(200)
        assert page.locator("#editor .block.code .block-source").is_hidden()
        cases.append("D1：代码块点击即就地编辑，源文保持隐藏，输入与高亮同步")

        # HTML 块：非编辑态不出现源码；显式「编辑 HTML 源码」打开子模式，点块外退出。
        hp = context.new_page()
        hp.on("dialog", lambda dialog: dialog.accept())
        hp.on("pageerror", lambda error: errors.append(str(error)))
        boot(hp)
        ink_load(hp, "<details><summary>展开</summary><p>正文 <strong>粗</strong></p></details>\n\n尾段。\n", name="review-1219-html.md")
        blur(hp)
        assert hp.locator("#editor .block.html .html-editor").count() == 0
        assert hp.locator("#editor .block.html .block-source").is_hidden()
        click_block(hp, "html", 0)
        assert hp.locator("#editor .block.html .html-editor").count() == 0
        assert hp.locator("#editor .block.html .block-source").is_hidden()
        hp.locator("#editor .block.html .block-edit-source").click()
        hp.wait_for_timeout(150)
        assert hp.locator("#editor .block.html .html-editor").is_visible()
        assert hp.locator("#editor .block.html .block-preview").is_visible()
        assert hp.locator("#editor .block.html .block-source").is_hidden()
        click_block(hp, "paragraph", 0)
        hp.wait_for_timeout(150)
        assert hp.locator("#editor .block.html .html-editor").count() == 0, "点击块外之后仍停在 HTML 源码子模式"
        assert hp.locator("#editor .block.html .block-preview").is_visible()
        hp.close()
        cases.append("D1：HTML 显式源码子模式打开/退出，预览保持可见")

        # 键盘越过块边界进入水平线：只点亮原子块，不打开源码入口。
        blur(page)
        click_end_of_text(page, "#editor .block.quote .block-content")
        page.keyboard.press("ArrowDown")  # 先落到引用后的空行
        page.wait_for_timeout(120)
        page.keyboard.press("ArrowDown")  # 再越过空行进入分隔线富块
        page.wait_for_timeout(250)
        editing = probe(page)
        hr_rows = [r for r in editing if "hr" in r["cls"].split() and "active" in r["cls"].split()]
        assert hr_rows, f"方向键进入分隔线后未点亮：{[r['cls'] for r in editing if 'active' in r['cls']]}"
        assert not [r for r in editing if "source-editing" in r["cls"]], "水平线不应打开原文态"
        assert all(r["sourceDisplay"] in (None, "none") for r in editing)
        assert page.locator("#editor .block.hr .block-edit-source").count() == 0
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        cases.append("D1：方向键进入水平线只点亮原子块，不提供块内源码入口")

        # --- 条目 5 的连带契约：空任务项回车必须退出列表 ------------------------
        for mode in ("typing", "click"):
            tp = context.new_page()
            tp.on("dialog", lambda dialog: dialog.accept())
            tp.on("pageerror", lambda error: errors.append(str(error)))
            boot(tp)
            ink_load(tp, "", name=f"review-1219-task-exit-{mode}.md")
            tp.locator("#editor").click()
            tp.wait_for_timeout(150)
            tp.keyboard.type("- [ ] 一", delay=60)
            tp.wait_for_timeout(200)
            tp.keyboard.press("Enter")
            tp.wait_for_timeout(200)
            if mode == "click":
                spot = tp.evaluate(
                    """() => { const b = [...document.querySelectorAll('#editor .block')].pop();
                      const r = b.getBoundingClientRect(); return { x: r.right - 6, y: r.top + r.height / 2 }; }"""
                )
                tp.mouse.click(spot["x"], spot["y"])
                tp.wait_for_timeout(200)
            tp.keyboard.press("Enter")
            tp.wait_for_timeout(200)
            tp.keyboard.type("普通段落", delay=60)
            tp.wait_for_timeout(250)
            text = md(tp)
            assert text == "- [ ] 一\n\n普通段落", f"[{mode}] 空任务项回车没有退出列表：{text!r}"
            tp.close()
        cases.append("条目 5 连带：空任务项回车退出列表（键入路径与真实点击路径）")

        # --- HTML 预览单击保持选中态与原光标，键入不写进 HTML 预览 ---------------
        f1 = context.new_page()
        f1.on("dialog", lambda dialog: dialog.accept())
        f1.on("pageerror", lambda error: errors.append(str(error)))
        boot(f1)
        ink_load(f1, "段落甲乙丙。\n\n<details><summary>展开</summary><p>正文</p></details>\n\n尾段。\n", name="review-1219-f1.md")
        f1.evaluate(
            """() => { const t = document.querySelector('#editor .block.paragraph .block-content').firstChild;
              const r = document.createRange(); r.setStart(t, 2); r.collapse(true);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r); }"""
        )
        f1.wait_for_timeout(200)
        before_sel = f1.evaluate("() => JSON.stringify(window.inkstoneGetSelection())")
        spot = f1.evaluate(
            """() => { const el = document.querySelector('#editor .block.html .html-preview');
              const r = el.getBoundingClientRect(); return { x: r.left + 30, y: r.top + 10 }; }"""
        )
        f1.mouse.click(spot["x"], spot["y"])
        f1.wait_for_timeout(250)
        after_sel = f1.evaluate("() => JSON.stringify(window.inkstoneGetSelection())")
        assert after_sel == before_sel, f"单击 HTML 预览后光标被挪动：{before_sel} → {after_sel}"
        active_cls = f1.evaluate("() => [...document.querySelectorAll('#editor .block.active')].map((b) => b.className)")
        assert any("html" in cls for cls in active_cls), f"单击 HTML 预览后丢了选中态：{active_cls}"
        assert f1.locator("#editor .block.html .html-editor").count() == 0
        f1.keyboard.type("X", delay=80)
        f1.wait_for_timeout(250)
        text = md(f1)
        assert text.startswith("段落X甲乙丙。"), f"单击 HTML 预览后键入没有落在原光标处：{text!r}"
        assert "<details>" in text and "正文" in text, f"HTML 块被改写：{text!r}"
        f1.close()
        cases.append("F1：单击 HTML 预览保持选中态与原光标，键入落在原段落且不打开源码")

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
