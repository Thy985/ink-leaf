"""12-19 人工审查 —— bug 复现脚本（Playwright / Chromium）。

运行前先启动本地静态服务：
    python -m http.server 4173 --bind 127.0.0.1 --directory web
然后：
    python problem/repro/repro_1219.py

脚本只读页面、不改源码；截图输出到同目录 screenshots/。
"""
import json
import math
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "tests" / "web"))
from inktest import app_ready, load as ink_load  # noqa: E402

URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
SHOTS = HERE / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)

DOC = (
    "# 一级标题\n\n"
    "## 二级标题\n\n"
    "### 三级标题\n\n"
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
    "空行上方的段落。\n\n"
    "空行下方的段落。\n"
)


def ensure_server():
    try:
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        return subprocess.Popen(
            [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )


def boot(page):
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => localStorage.clear()")
    page.reload()
    app_ready(page)


def fresh(context):
    """每个场景用全新页面，避免上一个场景的草稿 / 活动块状态经 reload 回流。"""
    page = context.new_page()
    page.on("dialog", lambda d: d.accept())
    page.goto(URL)
    app_ready(page)
    return page


def load_doc(page, raw):
    ink_load(page, raw, name="review-1219.md")


def click_block(page, block_type, index=0):
    """点击第 index 个指定类型块内可见文字（真实鼠标点击）。"""
    box = page.evaluate(
        """({ block_type, index }) => {
          const blocks = [...document.querySelectorAll('#editor .block')]
            .filter((b) => b.classList.contains(block_type));
          const el = blocks[index];
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.min(r.left + 30, r.left + r.width / 2), y: r.top + Math.min(r.height / 2, 14) };
        }""",
        {"block_type": block_type, "index": index},
    )
    if not box:
        return False
    page.mouse.click(box["x"], box["y"])
    page.wait_for_timeout(200)
    return True


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def probe_blocks(page):
    return page.evaluate(
        """() => [...document.querySelectorAll('#editor .block')].map((b) => {
          const cs = getComputedStyle(b);
          const mark = b.querySelector(':scope > .block-mark');
          const src = b.querySelector(':scope > .block-source');
          const prev = getComputedStyle(b, '::before');
          const preview = b.querySelector(':scope > .block-preview');
          return {
            cls: b.className,
            type: [...b.classList].find((c) => !['block','active','rich-block','task','done','mark-revealed'].includes(c)),
            text: (b.innerText || '').slice(0, 36).replace(/\\n/g, '\\\\n'),
            height: Math.round(b.getBoundingClientRect().height * 10) / 10,
            top: Math.round(b.getBoundingClientRect().top * 10) / 10,
            beforeDisplay: prev.display, beforeContent: prev.content,
            markDisplay: mark ? getComputedStyle(mark).display : null,
            markText: mark ? mark.textContent : null,
            sourceDisplay: src ? getComputedStyle(src).display : null,
            previewDisplay: preview ? getComputedStyle(preview).display : null,
            syntaxMarksVisible: [...b.querySelectorAll('.syntax-mark')].filter((s) => getComputedStyle(s).display !== 'none').map((s) => s.textContent),
            paddingLeft: cs.paddingLeft,
          };
        })"""
    )


results = {}

server = ensure_server()
with sync_playwright() as playwright:
    exe = os.environ.get("CHROMIUM_PATH") or r"C:\Users\lenovo\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe"
    browser = playwright.chromium.launch(headless=True, executable_path=exe, args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 1440, "height": 1040}, device_scale_factor=1)
    page = context.new_page()
    page.on("dialog", lambda d: d.accept())
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => localStorage.clear()")
    page.reload()
    app_ready(page)
    load_doc(page, DOC)
    page.screenshot(path=str(SHOTS / "00-loaded.png"), full_page=False)

    # ---- bug 3：点击后行内标记 / 富块源码显形 ----
    before = probe_blocks(page)
    click_block(page, "paragraph", 0)  # 含 **加粗** 的段落
    page.screenshot(path=str(SHOTS / "03-click-paragraph.png"))
    after_p = probe_blocks(page)
    click_block(page, "quote", 0)
    page.screenshot(path=str(SHOTS / "03-click-quote.png"))
    after_quote = probe_blocks(page)
    click_block(page, "hr", 0)
    page.screenshot(path=str(SHOTS / "03-click-hr.png"))
    after_hr = probe_blocks(page)
    click_block(page, "table", 0)
    page.screenshot(path=str(SHOTS / "03-click-table.png"))
    after_table = probe_blocks(page)
    click_block(page, "list", 0)
    page.screenshot(path=str(SHOTS / "03-click-list.png"))
    after_list = probe_blocks(page)
    results["bug3"] = {"before": before, "after_paragraph": after_p, "after_quote": after_quote,
                       "after_hr": after_hr, "after_table": after_table, "after_list": after_list}

    # ---- bug 4：点击空行整体下移 ----
    page.mouse.click(20, 20)  # 失焦，清掉 active
    page.wait_for_timeout(150)
    geom_before = probe_blocks(page)
    blank = page.evaluate(
        """() => { const b = document.querySelector('#editor .block.blank');
            const r = b.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; }"""
    )
    page.mouse.click(blank["x"], blank["y"])
    page.wait_for_timeout(200)
    geom_after = probe_blocks(page)
    page.screenshot(path=str(SHOTS / "04-click-blank.png"))
    results["bug4"] = {"before": geom_before, "after": geom_after, "clicked": blank}

    # ---- bug 5：点击列表行，项目符号消失 ----
    page.mouse.click(20, 20)
    page.wait_for_timeout(150)
    r_before = probe_blocks(page)
    click_block(page, "list", 0)
    r_after = probe_blocks(page)
    page.screenshot(path=str(SHOTS / "05-click-list-ul.png"))
    page.mouse.click(20, 20)
    page.wait_for_timeout(150)
    click_block(page, "list", 2)  # 有序列表一
    page.screenshot(path=str(SHOTS / "05-click-list-ol.png"))
    r_after_ol = probe_blocks(page)
    results["bug5"] = {"before": r_before, "after_ul": r_after, "after_ol": r_after_ol}

    # 同类扩展：任务项的复选框在活动态也消失（CSS .task.active .task-box{display:none}）
    page = fresh(context)
    load_doc(page, "- [ ] 待办事项一\n- [x] 已完成事项\n")
    page.mouse.click(20, 20)  # 先失焦，避免打开文档时光标默认落在第一块
    page.wait_for_timeout(150)
    t_before = page.evaluate(
        """() => [...document.querySelectorAll('#editor .task')].map((b) => {
          const box = b.querySelector('.task-box');
          return { cls: b.className, boxDisplay: box ? getComputedStyle(box).display : null,
                   paddingLeft: getComputedStyle(b).paddingLeft }; })"""
    )
    click_block(page, "list", 0)
    t_after = page.evaluate(
        """() => [...document.querySelectorAll('#editor .task')].map((b) => {
          const box = b.querySelector('.task-box');
          return { cls: b.className, boxDisplay: box ? getComputedStyle(box).display : null,
                   paddingLeft: getComputedStyle(b).paddingLeft }; })"""
    )
    page.screenshot(path=str(SHOTS / "05-click-task-active.png"))
    results["bug5_task"] = {"before": t_before, "after": t_after}

    # ---- bug 6：标题回车 ----
    heading_cases = []
    for q in ["# 一级标题", "## 二级标题", "### 三级标题"]:
        page = fresh(context)
        load_doc(page, q + "\n\n正文段落。\n")
        # 点到标题文字末尾
        pos = page.evaluate(
            """() => { const h = document.querySelector('#editor .heading .block-content') || document.querySelector('#editor .heading');
                const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
                let last = null, n; while ((n = walker.nextNode())) last = n;
                if (!last) return null;
                const r = document.createRange(); r.setStart(last, last.data.length); r.setEnd(last, last.data.length);
                const rect = r.getBoundingClientRect();
                return { x: rect.right - 0.5, y: rect.top + rect.height / 2 }; }"""
        )
        page.mouse.click(pos["x"], pos["y"])
        page.wait_for_timeout(150)
        md_before = md(page)
        page.keyboard.press("Enter")
        page.wait_for_timeout(200)
        md_after_end = md(page)
        # 中间位置回车
        page = fresh(context)
        load_doc(page, q + "\n\n正文段落。\n")
        page.evaluate(
            """() => { const h = document.querySelector('#editor .heading');
                const walker = document.createTreeWalker(h, NodeFilter.TEXT_NODE_FILTER || NodeFilter.SHOW_TEXT);
                let last = null, n; while ((n = walker.nextNode())) last = n;
                const r = document.createRange(); r.setStart(last, Math.floor(last.data.length / 2)); r.setEnd(last, Math.floor(last.data.length / 2));
                const rect = r.getBoundingClientRect(); window.__clickAt = { x: rect.left + 1, y: rect.top + rect.height / 2 }; }"""
        )
        mid = page.evaluate("() => window.__clickAt")
        page.mouse.click(mid["x"], mid["y"])
        page.wait_for_timeout(150)
        page.keyboard.press("Enter")
        page.wait_for_timeout(200)
        md_after_mid = md(page)
        heading_cases.append({"heading": q, "before": md_before, "after_enter_at_end": md_after_end,
                              "after_enter_mid": md_after_mid})
    results["bug6"] = heading_cases

    # ---- 条目 8：查找入口 ----
    page = fresh(context)
    load_doc(page, DOC)
    page.click("#find-toggle")
    page.wait_for_timeout(150)
    page.screenshot(path=str(SHOTS / "08-find-panel.png"))
    results["item8"] = page.evaluate(
        """() => { const p = document.getElementById('find-panel');
            return { hidden: p.hidden, panelText: p.innerText, focused: document.activeElement.id,
                     rect: p.getBoundingClientRect().toJSON() }; }"""
    )

    browser.close()
    if server:
        server.terminate()

(HERE / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
print("done ->", HERE / "results.json")