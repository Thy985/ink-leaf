"""View & form contract — issue #65 batch 4 (P1 narrow window & state), item 25 option ③,
item 26 leftover form gaps.

Pins the 760×520 narrow-window contract from the UI review §4.5:
  * no horizontal scroll; sidebar is a collapsible overlay drawer, tabs never wrap or clip;
  * the toolbar is at most two rows and its buttons share one baseline, none clipped;
  * an open drawer panel has an explicit 「返回文档」 entry, and the active mode label
    matches the real dock (drawer must not read 「并排」);
  * 1024 sidebar tabs stay on one line.

Also pins: the left placement label reads 「靠左」 (two-modes spec §10.6); the floating
panel can collapse to a 44px rail and back, and resets when the dock leaves floating;
console mode at 760 keeps rail/detail inside the viewport, empty state renders, and focus
returns to the editor on going back to IDE.

Geometry comes from ``getBoundingClientRect`` / ``getComputedStyle`` throughout — class
names alone cannot prove a layout.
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
RESULTS = ROOT / "test-results" / "web" / "view-form-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

PROBE = r"""() => {
  const body = document.body;
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right),
             width: Math.round(r.width), height: Math.round(r.height) }; };
  const sidebar = document.querySelector('.sidebar');
  const tabs = [...document.querySelectorAll('.panel-tab')].map((t) => ({
    label: t.textContent.trim(), rect: rect(t), scrollW: t.scrollWidth, clientW: t.clientWidth,
  }));
  const outline = [...document.querySelectorAll('#outline button')].map((b) => ({
    h: Math.round(b.getBoundingClientRect().height), scrollW: b.scrollWidth, clientW: b.clientWidth,
  }));
  const tool = document.querySelector('.toolbar');
  const btns = [...tool.querySelectorAll('button')].filter((b) => b.getClientRects().length);
  const tops = new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top)));
  const clipped = btns.filter((b) => { const x = b.getBoundingClientRect();
    return x.left < -1 || x.right > innerWidth + 1; })
    .map((b) => b.id || b.dataset.command || b.textContent.trim().slice(0, 6));
  const panel = document.getElementById('ai-panel');
  const rail = document.getElementById('console-rail');
  const detail = document.getElementById('console-detail');
  const pressed = [...document.querySelectorAll('.agent-switch [data-agent-value]')]
    .map((b) => [b.dataset.agentValue, b.textContent.trim(), b.getAttribute('aria-pressed')]);
  return {
    vw: innerWidth, agent: body.dataset.agent, dock: body.dataset.dock, mode: body.dataset.mode || 'ide',
    sidebar: rect(sidebar),
    sidebarScroll: sidebar ? [sidebar.scrollWidth, sidebar.clientWidth] : null,
    sidebarClass: body.classList.contains('outline-drawer'),
    tabs, outline,
    toolbar: { rect: rect(tool), rows: tops.size, clipped, count: btns.length },
    panelHidden: panel ? panel.hidden : null, panel: rect(panel),
    returnDoc: !!document.querySelector('.agent-return-doc') && !document.querySelector('.agent-return-doc').hidden,
    collapseHidden: document.querySelector('.agent-collapse') ? document.querySelector('.agent-collapse').hidden : null,
    expandHidden: document.querySelector('.agent-expand') ? document.querySelector('.agent-expand').hidden : null,
    rail: rect(rail), detail: rect(detail),
    // D3（WP5.3）：左栏新增「新建会话 / 导入文件夹」入口，空态/列表文本变长，截取上限从 50 放宽到 400。
    railText: rail ? rail.textContent.trim().slice(0, 400) : '',
    focus: document.activeElement ? (document.activeElement.id || document.activeElement.className || null) : null,
    switchInToolbar: document.querySelectorAll('.toolbar .agent-switch').length,
    pressed, docScrollW: document.documentElement.scrollWidth,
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
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )


def boot(page, fake=False, width=760, height=520):
    if fake:
        install_fake_ai(page)
    page.set_viewport_size({"width": width, "height": height})
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)


def settle(page, width, height=520):
    page.set_viewport_size({"width": width, "height": height})
    page.wait_for_timeout(250)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True, executable_path=os.environ.get("CHROMIUM_PATH"), args=["--no-sandbox"],
    )
    errors = []

    # ---- plain Web shell: narrow drawer, label honesty, 1024 tabs -------------------------
    ctx = browser.new_context(viewport={"width": 760, "height": 520})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    boot(page, fake=False)

    # N1 — 760 closed: no horizontal scroll; sidebar parked off-canvas; tabs and outline
    # on one line; toolbar ≤2 rows, one baseline, nothing clipped.
    s = page.evaluate(PROBE)
    assert s["docScrollW"] <= s["vw"], s["docScrollW"]
    assert s["sidebar"] and s["sidebar"]["right"] <= 0, s["sidebar"]
    for tab in s["tabs"]:
        # 集成调和：K1 把 .panel-tab 抬到 min-height:32px（点按目标 ≥32×32），
        # 这里原阈值 24 是按旧 padding:2px 4px 推的「不折行」代理值。意图是单行，
        # 改锁 32；不折行由 scrollW<=clientW 继续把关。
        assert tab["rect"]["height"] <= 32, tab
        assert tab["scrollW"] <= tab["clientW"] + 1, tab
    # 单行高 = 上下 padding 9px + 行高 18px = 36；折行是 54。阈值取 36。
    for item in s["outline"]:
        assert item["h"] <= 36, item
    assert s["toolbar"]["rows"] <= 2, s["toolbar"]
    assert not s["toolbar"]["clipped"], s["toolbar"]["clipped"]
    assert s["switchInToolbar"] == 0, "toolbar must not carry a second agent switch"
    cases.append("N1 760 收起态：无横向滚动，侧栏在屏外，tab/大纲单行，工具栏 ≤2 行不裁切，工具栏无重复三态控件")

    # N2 — open the sidebar drawer: it overlays inside the viewport, tabs fully inside.
    page.locator("#sidebar-toggle").click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert s["sidebarClass"], s
    assert s["sidebar"]["left"] >= 0 and s["sidebar"]["right"] <= s["vw"], s["sidebar"]
    for tab in s["tabs"]:
        assert tab["rect"]["right"] <= s["sidebar"]["right"] + 1, tab
        assert tab["scrollW"] <= tab["clientW"] + 1, tab
    scrim = page.locator("#outline-scrim")
    assert scrim.is_visible(), "drawer scrim must show"
    cases.append("N2 760 抽屉展开：侧栏浮层在视口内，三个 tab 不裁切，scrim 可见")

    # N3 — Esc closes the outline drawer.
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    s = page.evaluate(PROBE)
    assert not s["sidebarClass"], s
    cases.append("N3 Esc 关闭窄桌面大纲抽屉")

    # N4 — open the AI panel at 760: dock is drawer; pressed label must read 「抽屉」,
    # never 「并排」; an explicit 返回文档 entry shows and returns to document.
    page.locator("#more-toggle").click()
    page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(300)
    s = page.evaluate(PROBE)
    assert s["dock"] == "drawer", s
    assert s["panel"] and round(s["panel"]["width"]) == s["vw"], s["panel"]
    active = [p for p in s["pressed"] if p[2] == "true"][0]
    assert active[1] == "抽屉", active
    assert s["returnDoc"], s
    page.locator(".agent-return-doc").click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert s["agent"] == "hidden" and s["panelHidden"], s
    cases.append("N4 760 抽屉态：面板全屏，活动控件标「抽屉」，「返回文档」关闭面板回到文档")

    # N5 — 1024: sidebar tabs stay on one line, no horizontal scroll inside the sidebar.
    settle(page, 1024, 768)
    s = page.evaluate(PROBE)
    assert s["sidebarScroll"][0] <= s["sidebarScroll"][1] + 1, s["sidebarScroll"]
    for tab in s["tabs"]:
        # 同 N1：K1 的 32px 点按目标优先，单行由高度 ≤32 保证（折行会远高于 32）。
        assert tab["rect"]["height"] <= 32, tab
    cases.append("N5 1024：侧栏无横向滚动，tab 单行不折成「文档大/纲」")

    # N6 — label honesty: floating right reads 并排; left placement reads 靠左 in any dock.
    page.locator("#more-toggle").click()
    page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(300)
    s = page.evaluate(PROBE)
    right = [p for p in s["pressed"] if p[0] == "right"][0]
    left = [p for p in s["pressed"] if p[0] == "left"][0]
    assert left[1] == "靠左", left
    assert right[1] == ("抽屉" if s["dock"] == "drawer" else "并排"), (s["dock"], right)
    page.locator('#ai-layout-btn').click()
    page.locator('#ai-layout-menu [data-agent-value="left"]').click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    left = [p for p in s["pressed"] if p[0] == "left"][0]
    assert left[2] == "true" and left[1] == "靠左", left
    cases.append("N6 形态名与 dock 一致：悬浮右侧标「并排」，靠左位恒标「靠左」")
    ctx.close()

    # ---- fake AI: collapsed rail (item 25 option ③) and console narrow layout ------------
    ctx = browser.new_context(viewport={"width": 1100, "height": 800})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    boot(page, fake=True, width=1100, height=800)

    # R1 — floating panel: collapse button visible; collapsing yields a 44px rail with
    # tabs/body/switch hidden; expand restores the 340px panel.
    page.locator("#more-toggle").click()
    page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(300)
    s = page.evaluate(PROBE)
    assert s["dock"] == "floating", s
    assert s["collapseHidden"] is False, s
    page.locator(".agent-collapse").click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert round(s["panel"]["width"]) == 44, s["panel"]
    assert s["expandHidden"] is False, s
    collapsed_parts = page.evaluate(
        """() => ({ body: getComputedStyle(document.querySelector('.ai-panel-body')).display,
           sw: getComputedStyle(document.querySelector('.agent-switch')).display,
           modesVisible: !!document.querySelector('.ai-composer-modes')?.getClientRects().length,
           composerVisible: !!document.querySelector('.ai-composer')?.getClientRects().length })"""
    )
    assert collapsed_parts == {"body": "none", "sw": "none", "modesVisible": False, "composerVisible": False}, collapsed_parts
    page.locator(".agent-expand").click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert round(s["panel"]["width"]) == 340, s["panel"]
    cases.append("R1 悬浮态窄条：收成 44px，标签/正文/三态控件隐藏；展开恢复 340px")

    # R2 — shrink to drawer: the collapsed state resets (rail must not survive into dock
    # that is not floating), panel goes full width, return-doc appears.
    page.locator(".agent-collapse").click()
    page.wait_for_timeout(150)
    settle(page, 760, 520)
    s = page.evaluate(PROBE)
    assert s["dock"] == "drawer", s
    assert not page.evaluate("() => document.body.classList.contains('agent-collapsed')"), s
    assert round(s["panel"]["width"]) == 760, s["panel"]
    assert s["returnDoc"] and s["collapseHidden"] is True and s["expandHidden"] is True, s
    cases.append("R2 退到抽屉档：窄条自动复位，面板全屏且收起/展开按钮隐藏")
    ctx.close()

    # C1 — console at 760: rail and detail stay inside the viewport; empty state text shows;
    # focus lands on the rail. Going back to IDE returns focus to the editor.
    ctx = browser.new_context(viewport={"width": 760, "height": 520})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    boot(page, fake=True)
    page.locator('.mode-switch [data-mode-value="console"]').click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert s["mode"] == "console", s
    assert s["docScrollW"] <= s["vw"], s["docScrollW"]
    assert s["rail"]["left"] >= 0 and s["detail"]["right"] <= s["vw"], (s["rail"], s["detail"])
    # D3 拍板（2026-12-19）：控制台左栏语义升为「会话」，空态改为引导在中栏就地新建会话。
    assert "还没有会话" in s["railText"] and "新建会话" in s["railText"], s["railText"]
    assert s["focus"] == "console-rail", s["focus"]
    cases.append("C1 760 控制台空态：侧栏/详情不溢出，空态文案在位，焦点落侧栏")

    # C2 — seed one history task: rail renders it, detail stays inside the viewport.
    page.evaluate("""() => { window.__fakeAI.tasks = [{
      id: 't1', title: '清理逻辑漏洞', goal: '找出首段的逻辑问题', status: 'done',
      documentPath: 'a.md', folderPath: '/docs', createdAt: new Date().toISOString(),
      steps: [{stepIndex: 0, toolName: 'read', label: '读文档', outcome: 'ok'}],
      summary: '完成', proposalCount: 1 }]; }""")
    page.evaluate("() => window.__fakeAI.emitChanged?.()")
    page.wait_for_timeout(300)
    s = page.evaluate(PROBE)
    assert "清理逻辑漏洞" in s["railText"], s["railText"]
    assert s["detail"]["right"] <= s["vw"], s["detail"]
    cases.append("C2 760 控制台有任务：列表出项，详情栏不溢出")

    # C3 — back to IDE: focus restores to the editor.
    page.locator('.mode-switch [data-mode-value="ide"]').click()
    page.wait_for_timeout(200)
    s = page.evaluate(PROBE)
    assert s["mode"] == "ide", s
    assert s["focus"] == "editor", s["focus"]
    cases.append("C3 回 IDE：焦点还给编辑器")
    ctx.close()

    assert not errors, errors

RESULTS.write_text(
    json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n",
    encoding="utf-8",
)
try:
    browser.close()
except Exception:
    pass
if server:
    server.terminate()
    server.wait(timeout=5)

print("ALL PASS", len(cases), flush=True)
