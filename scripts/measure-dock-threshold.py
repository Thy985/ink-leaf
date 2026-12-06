"""条目 20：固定态（docked）宽度门槛测量。

为什么需要它：17A 把 docked 门槛写成「视口 ≥ 1180px」，该数值来自原型观感，没在真实
`web/` 布局上量过。而停靠后文档栏宽度同时取决于三件事——视口、面板固定 340px、侧栏
242/206/175px 三档——所以「视口宽度」这一个数不足以判断可读性。本脚本把每个宽度下的
文档栏实际宽度、行宽字符数、工具栏是否裁切/溢出、面板是否遮挡正文都量出来。

只读测量：不改产品代码，不写 `web/`、`desktop/`。产物只有本目录下的
`measurement.json` 与截图（`--out` 可改，默认写入 docs/measurements/）。

用法（需先 `npm run start:web`，或让本脚本自己起一个静态服务）：

    python scripts/measure-dock-threshold.py
    python scripts/measure-dock-threshold.py --out test-results/dock-threshold

设计取舍：
- 两种形态在同一宽度下都要量。`body[data-dock]` 由 `syncAgentDock()` 按视口宽度写入，
  跨阈值时 matchMedia 回调会重写它；所以先 resize 并等属性稳定，再直接覆盖
  `dataset.dock` 强制形态——覆盖后不再触发 resize，属性不会被改回。
- 行宽字符数用真实排版量（Range.getClientRects 的行盒数），不只用「宽度 ÷ 字宽」估算；
  两者都记，估算用于交叉验证。
- 工具栏裁切按几何判（按钮矩形越出工具栏、按钮互相重叠、scrollWidth 溢出），
  不读 class 名——PR #61 的教训是只读类名会放过坏布局。
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests" / "web"))
from inktest import app_ready, load as ink_load  # noqa: E402

URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")

# 条目 20 点名的四档 + 中间档：找门槛不能只看四档，否则不知道拐点在哪。
# 899 是抽屉档的下边界，用来记录「门槛以下退回抽屉」那一侧的实测值。
WIDTHS = [899, 900, 960, 1000, 1024, 1080, 1100, 1150, 1180, 1200, 1250, 1280, 1440]
SHOT_WIDTHS = [1024, 1180, 1280, 1440]
HEIGHT = 900

# 真实内容：长标题、表格、代码块、中文正文、英文段落——条目 20 验收点名的四类。
FIXTURE = """# 停靠门槛测量：一份刻意写长的标题，用来观察窄栏下标题折行、工具栏挤压与正文行宽是否仍然可读

## 一、中文正文段落（用于量行宽字符数）

写作软件的可读性很少由单个数值决定。行宽太窄，眼睛每读几个字就要回扫一次，长段落会碎成很多行；行宽太宽，视线从行尾回到下一行行首容易串行。中文正文没有词间空格，行宽通常按「每行字数」来衡量，常见舒适区间在三十到四十五字之间；西文则按每行字符数或单词数衡量，舒适区间大致是六十到七十五个字符。这两种口径不能互相换算，因为中文字宽接近字号的平方，而西文字宽取决于字体与字母分布。

当 Agent 面板与文档并排时，文档栏要同时让出面板宽度与侧栏宽度。面板宽度是固定的，侧栏宽度却随视口分三档变化，于是同一个视口宽度在不同侧栏状态下会得到不同的正文行宽。这正是「视口 ≥ 1180px 就停靠」这条规则值得重新测量的原因：它把三个变量压成了一个。

## 二、表格（用于量窄栏下是否被裁切或出现横向滚动）

| 宽度档位 | 视口宽度 | 侧栏状态 | 面板形态 | 文档栏宽度 | 每行中文字数 | 工具栏分档 | 是否裁切 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1024 | 1024px | 展开 | 停靠 | 待测 | 待测 | 待测 | 待测 |
| 1180 | 1180px | 展开 | 停靠 | 待测 | 待测 | 待测 | 待测 |
| 1280 | 1280px | 展开 | 停靠 | 待测 | 待测 | 待测 | 待测 |
| 1440 | 1440px | 展开 | 停靠 | 待测 | 待测 | 待测 | 待测 |

## 三、代码块（长行用于量窄栏下是否溢出）

```js
const dock = getAgentDock();
const breakpoints = { docked: 1180, drawer: 900 };
const explanation = 'this line is deliberately long so that a narrow document column has to wrap or scroll it';
```

## 四、英文段落（用于量西文行宽）

Readability in a docked layout depends on how much of the viewport the editor actually keeps. A fixed agent panel plus a sidebar that changes width at three breakpoints means the same window width can produce very different line lengths, so a single viewport threshold is a poor proxy for whether the docked form is comfortable.

## 五、其它块（确认窄栏下不出错）

> 引用块：窄栏下引用块的左边界与内边距不应把正文挤到不可读。

- 列表项一：短句
- 列表项二：稍长一点的句子，用来观察列表标记与正文之间的间距
- [ ] 任务项：未完成
- [x] 任务项：已完成

行内标记：**加粗**、`代码`、[链接](https://example.com)、~~删除线~~。
"""

MEASURE = r"""() => {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const body = document.body;
  const panel = document.getElementById('ai-panel');
  const main = document.querySelector('.main');
  const sidebar = document.querySelector('.sidebar');
  const scroll = document.getElementById('paper-scroll') || document.querySelector('.paper-scroll');
  const editor = document.getElementById('editor');
  const toolbar = document.querySelector('.toolbar');
  const tools = toolbar.querySelector('.format-tools');
  const toggle = document.getElementById('format-toggle');
  const menu = document.getElementById('format-menu');
  const style = getComputedStyle(body);

  // —— 文档栏 ——
  const editorRect = rect(editor);
  const scrollRect = rect(scroll);
  const mainRect = rect(main);

  // —— 行宽字符数：真实排版量 + 字宽估算 ——
  const lineCount = (block) => {
    const range = document.createRange();
    range.selectNodeContents(block);
    const tops = new Set();
    for (const r of range.getClientRects()) {
      if (r.width > 0 && r.height > 0) tops.add(Math.round(r.top));
    }
    return tops.size;
  };
  const cjkRatio = (text) => {
    const chars = [...text];
    if (!chars.length) return 0;
    const cjk = chars.filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length;
    return cjk / chars.length;
  };
  let cjk = null;
  let latin = null;
  // 只取普通段落：rich-block（表格 / 代码块）与标题的排版规则不同，混进来会让行宽失去意义
  // （第一版把代码块当成英文段落，行宽恒为 98，与宽度无关）。
  for (const block of editor.querySelectorAll('.block')) {
    const cls = block.className || '';
    if (!/(^|\s)paragraph(\s|$)/.test(cls) || /rich-block/.test(cls)) continue;
    const text = (block.textContent || '').trim();
    if (text.length < 120) continue;
    const ratio = cjkRatio(text);
    const lines = lineCount(block);
    if (!lines) continue;
    const sample = {
      chars: [...text].length,
      lines,
      charsPerLine: [...text].length / lines,
      ratio,
      cls,
      head: text.slice(0, 16),
    };
    if (!cjk && ratio > 0.8) cjk = sample;
    if (!latin && ratio < 0.1) latin = sample;
  }
  // 字宽估算：与 #editor 同字体，量 10 个汉字的宽度。
  const probe = document.createElement('span');
  probe.textContent = '汉字汉字汉字汉字汉字';
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:0';
  const editorStyle = getComputedStyle(editor);
  probe.style.font = editorStyle.font;
  probe.style.fontFamily = editorStyle.fontFamily;
  probe.style.fontSize = editorStyle.fontSize;
  editor.parentElement.append(probe);
  const cjkCharWidth = probe.getBoundingClientRect().width / 10;
  probe.remove();
  const estimate = editorRect && cjkCharWidth ? Math.floor(editorRect.width / cjkCharWidth) : null;

  // —— 工具栏：分档 + 几何裁切 ——
  const barButtons = [...tools.querySelectorAll('button')]
    .filter((b) => !b.closest('#format-menu') && visible(b));
  const endButtons = [...toolbar.querySelectorAll('.toolbar-end button')].filter(visible);
  // 去重：两个选择器若重叠，同一个按钮会与自己配对，被误报成「重叠」。
  const allBar = [...new Set([...barButtons, ...endButtons])];
  const toolbarRect = rect(toolbar);
  const clipped = allBar.filter((b) => {
    const r = b.getBoundingClientRect();
    return r.left < toolbarRect.left - 0.5 || r.right > toolbarRect.right + 0.5;
  }).map((b) => b.dataset.command || b.id || b.title || b.textContent.trim());
  const rows = new Set(allBar.map((b) => Math.round(b.getBoundingClientRect().top)));
  const overlapPairs = [];
  for (let i = 0; i < allBar.length; i += 1) {
    for (let j = i + 1; j < allBar.length; j += 1) {
      const a = allBar[i].getBoundingClientRect();
      const b = allBar[j].getBoundingClientRect();
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 1 && h > 1) {
        overlapPairs.push({
          a: allBar[i].id || allBar[i].dataset.command || allBar[i].textContent.trim(),
          b: allBar[j].id || allBar[j].dataset.command || allBar[j].textContent.trim(),
          w: Math.round(w),
          h: Math.round(h),
          aRect: rect(allBar[i]),
          bRect: rect(allBar[j]),
        });
      }
    }
  }
  const menuItems = menu ? [...menu.querySelectorAll('button')].length : 0;

  // —— 面板遮挡 ——
  const panelRect = visible(panel) ? rect(panel) : null;
  let coveredEditor = 0;
  let coveredToolbar = 0;
  if (panelRect) {
    const e = editorRect;
    coveredEditor = Math.max(0, Math.min(e.right, panelRect.right) - Math.max(e.left, panelRect.left));
    const t = toolbarRect;
    coveredToolbar = Math.max(0, Math.min(t.right, panelRect.right) - Math.max(t.left, panelRect.left));
  }

  // —— 正文块是否溢出文档栏（表格 / 代码块在窄栏的信号）——
  const overflowing = [...editor.querySelectorAll('.block')]
    .map((block) => ({ block, over: block.scrollWidth - editor.clientWidth }))
    .filter((item) => item.over > 1)
    .map((item) => ({
      over: Math.round(item.over),
      kind: item.block.className,
      text: (item.block.textContent || '').trim().slice(0, 24),
    }));

  return {
    viewport: window.innerWidth,
    dock: body.dataset.dock,
    agent: body.dataset.agent,
    padRight: style.paddingRight,
    padLeft: style.paddingLeft,
    sidebarVisible: visible(sidebar),
    sidebarWidth: visible(sidebar) ? Math.round(rect(sidebar).width) : 0,
    noSidebar: body.classList.contains('no-sidebar'),
    main: mainRect && { width: Math.round(mainRect.width), left: Math.round(mainRect.left), right: Math.round(mainRect.right) },
    paperScroll: scrollRect && { width: Math.round(scrollRect.width), clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth },
    editor: editorRect && { width: Math.round(editorRect.width), left: Math.round(editorRect.left), right: Math.round(editorRect.right) },
    cjkCharWidth: cjkCharWidth ? Math.round(cjkCharWidth * 100) / 100 : null,
    cjkCharsPerLineEstimate: estimate,
    cjkParagraph: cjk,
    latinParagraph: latin,
    toolbar: {
      width: Math.round(toolbarRect.width),
      height: Math.round(toolbarRect.height),
      compact: toolbar.classList.contains('toolbar-compact'),
      formatToggleVisible: visible(toggle),
      barFormatButtons: barButtons.length,
      barEndButtons: endButtons.length,
      menuItems,
      rows: rows.size,
      clipped,
      overlaps: overlapPairs.length,
      overlapPairs,
      horizontalOverflow: tools.scrollWidth - tools.clientWidth,
      formatMenuOpen: menu ? !menu.hidden : false,
      moreMenuOpen: !!document.getElementById('more-menu') && !document.getElementById('more-menu').hidden,
      toolbarEndButtons: endButtons.map((b) => b.id || b.textContent.trim()),
    },
    panel: panelRect && { width: Math.round(panelRect.width), left: Math.round(panelRect.left), right: Math.round(panelRect.right) },
    panelCoversEditor: Math.round(coveredEditor),
    panelCoversToolbar: Math.round(coveredToolbar),
    blocksOverflowing: overflowing,
  };
}"""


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


def settle(page, ms=260):
    """等布局与工具栏分档稳定：两帧 + 一次固定等待，再确认分档两次读数一致。"""
    page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))")
    page.wait_for_timeout(ms)
    for _ in range(20):
        first = page.evaluate("() => { const t = document.querySelector('.toolbar'); return [t.clientWidth, t.scrollHeight, document.getElementById('format-toggle').hidden]; }")
        page.wait_for_timeout(80)
        second = page.evaluate("() => { const t = document.querySelector('.toolbar'); return [t.clientWidth, t.scrollHeight, document.getElementById('format-toggle').hidden]; }")
        if first == second:
            return
    raise AssertionError("工具栏分档未稳定")


DOCK_API = """async () => {
  // 与 app.js 同一份模块实例（同一 URL 命中同一 module map），用它自己的实现来恢复 / 校验形态，
  // 不在脚本里复制一份阈值。
  const m = await import('/agent-panel-state.js');
  m.syncAgentDock();
  return [document.body.dataset.dock, m.getAgentDock(), m.DOCK_BREAKPOINTS];
}"""


def resize(page, width):
    """改视口并让形态回到「按实现」。

    第一版只在跨阈值时靠 matchMedia 回调把 data-dock 改回，结果同一档位内连续 resize 时
    上一次的强制覆盖会残留（1200/1250/1280/1440 的「按实现」全被读成 floating）。
    这里每次都调模块自己的 syncAgentDock()，并断言属性与 getAgentDock() 一致。
    """
    page.set_viewport_size({"width": width, "height": HEIGHT})
    for _ in range(100):
        attr, natural, breakpoints = page.evaluate(DOCK_API)
        if attr == natural:
            return natural, breakpoints
        page.wait_for_timeout(50)
    raise AssertionError(f"宽度 {width}：data-dock={attr} 与 getAgentDock()={natural} 不一致")


def restore_dock(page):
    attr, natural, _ = page.evaluate(DOCK_API)
    assert attr == natural, (attr, natural)
    return natural


def force_dock(page, form):
    """覆盖 data-dock 以便在同一宽度比较两种形态；覆盖后不再 resize，属性不会被改回。"""
    page.evaluate("(form) => { document.body.dataset.dock = form; }", form)
    page.wait_for_timeout(60)


def open_panel(page):
    if not page.locator('#ai-panel .agent-switch [data-agent-value="right"]:visible').count():
        if not page.locator("#ai-panel .agent-switch").is_visible():
            page.locator("#more-toggle").click()
            page.locator("#ai-panel-toggle").click()
            page.wait_for_timeout(150)
    page.locator('#ai-panel .agent-switch [data-agent-value="right"]:visible').click()
    page.wait_for_timeout(120)


def close_panel(page):
    if page.locator('#ai-panel .agent-switch [data-agent-value="hidden"]:visible').count():
        page.locator('#ai-panel .agent-switch [data-agent-value="hidden"]:visible').click()
        page.wait_for_timeout(120)


def set_sidebar(page, want_open):
    now_open = not page.evaluate("() => document.body.classList.contains('no-sidebar')")
    if now_open != want_open:
        page.locator("#sidebar-toggle").click()
        page.wait_for_timeout(150)


def close_menus(page):
    """测量前把「⋯」与「格式 ⋯」菜单关掉。

    第一版的重叠计数在所有宽度恒为 4，而单独诊断（面板收起、菜单全关）时为 0——
    菜单残留会让菜单项与工具栏按钮的矩形相交。样本里现在记录菜单开关状态，便于复核。
    """
    for _ in range(3):
        state = page.evaluate(
            "() => ({ more: document.getElementById('more-menu').hidden, fmt: document.getElementById('format-menu').hidden })"
        )
        if state["more"] and state["fmt"]:
            return
        if not state["more"]:
            page.locator("#more-toggle").click()
        elif page.locator("#format-toggle").is_visible():
            page.locator("#format-toggle").click()
        page.wait_for_timeout(80)
    raise AssertionError("菜单未能关闭")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "docs" / "measurements" / "2026-12-05-dock-threshold"))
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    samples = []
    shots = []
    server = wait_server()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True,
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--no-sandbox"],
        )
        context = browser.new_context(viewport={"width": 1440, "height": HEIGHT})
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        try:
            page.goto(URL)
            app_ready(page)
            page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
            page.reload()
            app_ready(page)
            ink_load(page, FIXTURE, name="停靠门槛测量.md")

            breakpoints = None
            for width in WIDTHS:
                natural, breakpoints = resize(page, width)

                # 基线：面板收起、侧栏展开——文档栏在没有任何让位时的宽度。
                close_panel(page)
                set_sidebar(page, True)
                close_menus(page)
                settle(page)
                base = page.evaluate(MEASURE)
                base["label"] = "基线（面板收起·侧栏展开）"
                base["forcedDock"] = None
                base["naturalDock"] = natural
                samples.append(base)

                open_panel(page)
                for sidebar_open in (True, False):
                    set_sidebar(page, sidebar_open)
                    for form in (None, "docked", "floating"):
                        if form is None:
                            restore_dock(page)
                        else:
                            force_dock(page, form)
                        close_menus(page)
                        settle(page)
                        data = page.evaluate(MEASURE)
                        data["label"] = (
                            f"面板并排·侧栏{'展开' if sidebar_open else '收起'}·"
                            + ("按实现" if form is None else f"强制 {form}")
                        )
                        data["forcedDock"] = form
                        data["naturalDock"] = natural
                        samples.append(data)
                        if sidebar_open and width in SHOT_WIDTHS and form in (None, "docked", "floating"):
                            # 强制形态与「按实现」同形态时是同一张图，不重复入库（复审 N8）。
                            if form is not None and form == natural:
                                continue
                            name = f"{width}-{'natural-' + natural if form is None else form}.png"
                            page.screenshot(path=str(out / name))
                            shots.append(name)
                restore_dock(page)
            assert not errors, errors
        finally:
            (out / "measurement.json").write_text(
                json.dumps({"url": URL, "widths": WIDTHS, "height": HEIGHT, "breakpoints": breakpoints, "samples": samples, "screenshots": shots, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            browser.close()
            if server:
                server.terminate()
                server.wait(timeout=5)
    print(f"样本 {len(samples)} 条，截图 {len(shots)} 张 -> {out}")


if __name__ == "__main__":
    main()
