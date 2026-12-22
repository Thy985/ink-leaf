"""WP3 验收（2026-12-19 重新决策 D5 + D7 · 壳层部分）：
- D5：三处装饰文案已删除；沉浸写作单一入口的壳层状态；查找/说明为独立小窗；文件夹面板可折叠树
  （折叠记忆、搜索自动展开、键盘可达、aria-expanded）。
- D7：工具栏/顶栏/侧栏按钮默认图标（内联 SVG，无外部依赖）；悬停与键盘 :focus-visible 提示同源
  （data-tip + aria-label，不用原生 title）；触控/窄屏保留文字；点击热区不缩水。
文件夹树测试沿用 inktest.install_fake_ai 伪造的唯一 IPC 边界（window.desktop.perform），其余走真实路径。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, install_fake_ai

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "review-1219-chrome-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

FOLDER_ROOT = r"C:\demo"
SCAN = {
    "tree": {
        "name": "demo",
        "path": "",
        "dirs": [
            {
                "name": "子目录",
                "path": "子目录",
                "dirs": [],
                "docs": [{"name": "内页.md", "path": "子目录/内页.md"}],
            },
            {"name": "空目录", "path": "空目录", "dirs": [], "docs": []},
        ],
        "docs": [{"name": "首页.md", "path": "首页.md"}],
    },
    "excluded": [],
    "truncated": False,
}

# 在 fake bridge 之后追加：按 action 应答文件夹通道。桌面主进程的真实逻辑不在这里模拟，
# 只提供 folderScan 的文档树数据（与 desktop/folders.cjs 的返回结构一致）。
FAKE_FOLDER = r"""
(() => {
  const ROOT = %s;
  const SCAN = %s;
  window.__fakeAI.performReply = (action) => {
    if (action === 'restore') return { session: { folders: [{ path: ROOT }], activeFolder: ROOT } };
    if (action === 'folderScan') return SCAN;
    if (action === 'folderAdd') return { folders: [{ path: ROOT }], activeFolder: ROOT, ...SCAN };
    if (action === 'folderRemove') return { folders: [], activeFolder: null };
    return { ok: false, action };
  };
})();
""" % (json.dumps(FOLDER_ROOT), json.dumps(SCAN, ensure_ascii=False))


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
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    errors = []
    try:
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        boot(page)

        # C1 — D5 三处装饰文案与旧页眉/页脚/版本块已从 DOM 删除。
        gone = page.evaluate(
            """() => ({
              sidebarNote: document.querySelectorAll('.sidebar-note, .local-label').length,
              paperLabel: document.querySelectorAll('.paper-label').length,
              pageEnd: document.querySelectorAll('.page-end').length,
              edition: document.querySelectorAll('.edition').length,
            })"""
        )
        assert gone == {"sidebarNote": 0, "paperLabel": 0, "pageEnd": 0, "edition": 0}, gone
        cases.append("C1 sidebar-note / paper-label / page-end / edition 装饰文案已删除")
        print("PASS", cases[-1], flush=True)

        # C2 — D7 图标按钮：壳层操作按钮都有内联 SVG 图标、aria-label 与 data-tip 同源，不依赖原生 title。
        audit = page.evaluate(
            """() => {
              const scope = [...document.querySelectorAll('.topbar button, .toolbar button, .panel-tab, .workspace-bar button, .folder-bar button, #exit-focus, #outline-peek')]
                .filter((b) => b.getClientRects().length && !b.closest('#format-menu, #more-menu'));
              const missingIcon = [], missingTip = [], mismatch = [], titles = [], noSvg = [];
              for (const b of scope) {
                if (b.hasAttribute('title')) titles.push(b.id || b.dataset.command || b.className);
                if (!b.dataset.icon) continue;
                const svg = b.querySelector(':scope > svg.btn-icon');
                if (!svg || !svg.querySelector('path, rect, circle, line, polyline, polygon')) noSvg.push(b.id || b.dataset.command);
                if (!b.hasAttribute('aria-label') || !b.getAttribute('aria-label').trim()) missingIcon.push(b.id || b.dataset.command);
                if (!b.dataset.tip) missingTip.push(b.id || b.dataset.command);
                else if (!b.dataset.tip.startsWith(b.getAttribute('aria-label') || '')) mismatch.push([b.id || b.dataset.command, b.getAttribute('aria-label'), b.dataset.tip]);
              }
              return { count: scope.length, titles, noSvg, missingIcon, missingTip, mismatch };
            }"""
        )
        assert audit["count"] >= 15, audit
        assert audit["titles"] == [], audit
        assert audit["noSvg"] == [], audit
        assert audit["missingIcon"] == [] and audit["missingTip"] == [], audit
        assert audit["mismatch"] == [], audit
        cases.append("C2 壳层图标按钮均为内联 SVG，aria-label 与 data-tip 同源，无原生 title")
        print("PASS", cases[-1], flush=True)

        # C3 — 文字保留例外（D7.3）：菜单项、对话框/表单按钮、破坏性操作用文字而非图标。
        text_exceptions = page.evaluate(
            """() => {
              // 网页端没有仅桌面端显示的「液态玻璃」项，只数可见菜单项。
              const more = [...document.querySelectorAll('#more-menu [role=menuitem]:not([hidden])')].map((b) => b.textContent.trim());
              const dialogButtons = [...document.querySelectorAll('dialog button')].map((b) => b.textContent.trim());
              return {
                more,
                moreIcons: document.querySelectorAll('#more-menu .btn-icon').length,
                findButtons: ['replace-one', 'replace-all', 'find-close', 'help-close'].map((id) => document.getElementById(id).textContent.trim()),
                findIcons: ['replace-one', 'replace-all', 'find-close', 'help-close'].map((id) => document.querySelectorAll('#' + id + ' .btn-icon').length),
                dialogButtons,
              };
            }"""
        )
        assert len(text_exceptions["more"]) == 6 and all(text_exceptions["more"]), text_exceptions
        assert text_exceptions["moreIcons"] == 0, text_exceptions
        assert all(text_exceptions["findButtons"]) and text_exceptions["findIcons"] == [0, 0, 0, 0], text_exceptions
        assert all(text_exceptions["dialogButtons"]), text_exceptions
        cases.append("C3 菜单项、对话框/表单按钮与破坏性替换按钮保留文字")
        print("PASS", cases[-1], flush=True)

        # C4 — 点击热区不缩水：桌面细指针下工具栏/顶栏图标按钮 ≥ 32×32。
        small = page.evaluate(
            """() => [...document.querySelectorAll('.toolbar button, .file-actions button, .brand')]
              .filter((b) => b.getClientRects().length)
              .map((b) => { const r = b.getBoundingClientRect(); return { id: b.id || b.dataset.command || b.className, w: Math.round(r.width), h: Math.round(r.height) }; })
              .filter((x) => x.w < 32 || x.h < 32)"""
        )
        assert small == [], small
        cases.append("C4 桌面工具栏/顶栏图标按钮命中面积 ≥ 32×32")
        print("PASS", cases[-1], flush=True)

        # C5 — 悬停提示：显示按钮含义，移开后消失；不用原生 title。
        page.hover('[data-command="bold"]')
        page.wait_for_timeout(180)
        tip = page.evaluate(
            """() => { const t = document.getElementById('tooltip'); const r = t.getBoundingClientRect();
              const b = document.querySelector('[data-command="bold"]');
              return { hidden: t.hidden, text: t.textContent, role: t.getAttribute('role'), tip: b.dataset.tip,
                       inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 }; }"""
        )
        assert tip["hidden"] is False and tip["role"] == "tooltip", tip
        assert tip["text"] == tip["tip"] and "**文字**" in tip["text"], tip
        assert tip["inView"], tip
        page.mouse.move(2, 2)
        page.wait_for_timeout(120)
        assert page.evaluate("() => document.getElementById('tooltip').hidden") is True
        cases.append("C5 悬停图标按钮显示同源含义提示（含语法），移开消失且不裁切")
        print("PASS", cases[-1], flush=True)

        # C6 — 键盘聚焦（:focus-visible）同样出现提示。
        page.evaluate("() => document.getElementById('editor').blur()")
        seen = []
        for _ in range(70):
            page.keyboard.press("Tab")
            info = page.evaluate(
                """() => {
                  const a = document.activeElement, t = document.getElementById('tooltip');
                  return { key: a && (a.id || a.dataset?.command || a.getAttribute?.('data-tip') || a.tagName),
                           tip: a && a.dataset ? a.dataset.tip || null : null,
                           visible: a ? a.matches(':focus-visible') : false,
                           shown: !t.hidden, text: t.textContent };
                }"""
            )
            if info["tip"] and info["visible"]:
                seen.append(info)
                assert info["shown"] and info["text"] == info["tip"], info
                if len(seen) >= 4:
                    break
        assert len(seen) >= 4, seen
        cases.append(f"C6 键盘 :focus-visible 聚焦 {len(seen)} 个图标按钮均显示同源提示")
        print("PASS", cases[-1], flush=True)
        page.keyboard.press("Escape")
        context.close()

        # C7 — D5 可折叠文件夹树：默认展开、aria-expanded、键盘焦点保持、折叠记忆（localStorage）、
        # 空目录不占行、搜索自动展开命中路径、重扫后仍记住折叠、刷新页面后恢复。
        fctx = browser.new_context(viewport={"width": 1440, "height": 900})
        fpage = fctx.new_page()
        install_fake_ai(fpage)
        fpage.add_init_script(FAKE_FOLDER)
        fpage.on("pageerror", lambda error: errors.append("folder: " + str(error)))
        fpage.goto(URL)
        app_ready(fpage)
        # 侧栏切到「文件夹」面板（桌面 fake 下页签可见）。
        fpage.locator("#panel-folders").click()
        fpage.wait_for_selector("#folder-tree .folder-dir-toggle", timeout=10000)
        fpage.wait_for_timeout(200)
        state = fpage.evaluate(
            """() => {
              const toggles = [...document.querySelectorAll('#folder-tree .folder-dir-toggle')];
              const dirs = [...document.querySelectorAll('#folder-tree .folder-dir')].map((d) => d.dataset.path);
              const visibleDocs = [...document.querySelectorAll('#folder-tree .folder-doc')].filter((d) => d.getClientRects().length).map((d) => d.querySelector('.doc-name').textContent);
              return { toggles: toggles.length, dirs, expanded: toggles.map((t) => t.getAttribute('aria-expanded')),
                       labels: toggles.map((t) => t.getAttribute('aria-label')), visibleDocs };
            }"""
        )
        assert state["toggles"] == 1 and state["dirs"] == ["子目录"], state  # 空目录不占行
        assert state["expanded"] == ["true"], state
        assert state["visibleDocs"] == ["首页.md", "内页.md"], state
        assert state["labels"][0].startswith("折叠目录"), state

        toggle = fpage.locator("#folder-tree .folder-dir-toggle")
        toggle.focus()
        fpage.keyboard.press("Enter")
        fpage.wait_for_timeout(120)
        state = fpage.evaluate(
            """() => {
              const t = document.querySelector('#folder-tree .folder-dir-toggle');
              const group = t.closest('.folder-dir-group');
              const children = group.querySelector('.folder-children');
              return { expanded: t.getAttribute('aria-expanded'), label: t.getAttribute('aria-label'),
                       childrenHidden: children.hidden, childrenDisplay: getComputedStyle(children).display,
                       visibleDocs: [...document.querySelectorAll('#folder-tree .folder-doc')].filter((d) => d.getClientRects().length).map((d) => d.querySelector('.doc-name').textContent),
                       focusOnToggle: document.activeElement === t,
                       stored: localStorage.getItem('inkstone.folderCollapsed') };
            }"""
        )
        assert state["expanded"] == "false" and state["childrenHidden"] is True and state["childrenDisplay"] == "none", state
        assert state["label"].startswith("展开目录"), state
        assert state["visibleDocs"] == ["首页.md"], state
        assert state["focusOnToggle"] is True, "折叠重绘后焦点必须回到同一目录的折叠按钮"
        stored = json.loads(state["stored"] or "{}")
        assert stored.get(FOLDER_ROOT) == ["子目录"], stored

        # 搜索过滤：命中路径自动展开（即使已折叠）；清空过滤后回到记忆的折叠状态。
        fpage.fill("#folder-filter", "内页")
        fpage.wait_for_timeout(120)
        searched = fpage.evaluate(
            """() => ({
              expanded: document.querySelector('#folder-tree .folder-dir-toggle').getAttribute('aria-expanded'),
              docs: [...document.querySelectorAll('#folder-tree .folder-doc')].filter((d) => d.getClientRects().length).map((d) => d.querySelector('.doc-name').textContent),
            })"""
        )
        assert searched["expanded"] == "true" and searched["docs"] == ["内页.md"], searched
        fpage.fill("#folder-filter", "不存在")
        fpage.wait_for_timeout(120)
        none = fpage.evaluate("""() => ({ dirs: document.querySelectorAll('#folder-tree .folder-dir').length, hint: document.querySelector('#folder-tree .folder-hint')?.textContent })""")
        assert none["dirs"] == 0 and "没有匹配" in (none["hint"] or ""), none
        fpage.fill("#folder-filter", "")
        fpage.wait_for_timeout(120)
        assert fpage.locator("#folder-tree .folder-dir-toggle").get_attribute("aria-expanded") == "false"
        assert fpage.locator("#folder-tree .folder-children").is_hidden()

        # 重扫后仍记住折叠；刷新页面（恢复会话文件夹 + rescan）后折叠状态保持。
        fpage.locator("#folder-refresh").click()
        fpage.wait_for_timeout(250)
        assert fpage.locator("#folder-tree .folder-dir-toggle").get_attribute("aria-expanded") == "false"
        fpage.reload()
        app_ready(fpage)
        fpage.locator("#panel-folders").click()
        fpage.wait_for_selector("#folder-tree .folder-dir-toggle", timeout=10000)
        fpage.wait_for_timeout(250)
        after = fpage.evaluate(
            """() => ({
              expanded: document.querySelector('#folder-tree .folder-dir-toggle').getAttribute('aria-expanded'),
              visibleDocs: [...document.querySelectorAll('#folder-tree .folder-doc')].filter((d) => d.getClientRects().length).map((d) => d.querySelector('.doc-name').textContent),
            })"""
        )
        assert after["expanded"] == "false" and after["visibleDocs"] == ["首页.md"], after
        # 点「展开」可恢复：再点一次回到展开并持久化。
        fpage.locator("#folder-tree .folder-dir-toggle").click()
        fpage.wait_for_timeout(120)
        assert fpage.locator("#folder-tree .folder-dir-toggle").get_attribute("aria-expanded") == "true"
        assert json.loads(fpage.evaluate("() => localStorage.getItem('inkstone.folderCollapsed')") or "{}").get(FOLDER_ROOT) == []
        fctx.close()
        cases.append("C7 文件夹树：默认展开、aria-expanded、键盘焦点保持、空目录不占行、搜索自动展开、重扫/刷新记住折叠")
        print("PASS", cases[-1], flush=True)

        # C8 — 触屏 / 窄屏（(hover:none) 或移动端布局）保留文字标签，不做纯图标。
        mctx = browser.new_context(viewport={"width": 393, "height": 844}, is_mobile=True, has_touch=True)
        mpage = mctx.new_page()
        mpage.on("pageerror", lambda error: errors.append("mobile: " + str(error)))
        mpage.goto(URL)
        app_ready(mpage)
        mpage.wait_for_timeout(300)
        labels = mpage.evaluate(
            """() => {
              const btns = [...document.querySelectorAll('.toolbar button, .topbar button')].filter((b) => b.getClientRects().length);
              const textless = btns.filter((b) => {
                const label = b.querySelector('.btn-label');
                return !b.textContent.trim() || (label && getComputedStyle(label).display === 'none');
              }).map((b) => ({ id: b.id || b.dataset.command || b.className, text: b.textContent.trim() }));
              const iconDisplay = getComputedStyle(document.querySelector('.toolbar .btn-icon')).display;
              return { total: btns.length, textless, iconDisplay };
            }"""
        )
        assert labels["total"] >= 8, labels
        assert labels["textless"] == [], labels
        assert labels["iconDisplay"] == "none", labels
        mctx.close()
        cases.append("C8 触屏/窄屏按钮保留可见文字标签（图标隐藏，不做纯图标）")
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