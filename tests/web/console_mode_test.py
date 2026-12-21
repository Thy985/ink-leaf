"""双形态阶段 1 切片 1：任务控制台只读视图（C1–C8）。

只伪造 ``window.desktop.ai`` 这一个 IPC 边界（``inktest.install_fake_ai``）；形态壳、列表、
详情、实时轨迹、成果定位全部走 ``web/`` 的真实路径。任务事件只经 fake 的 ``emit`` 注入，
历史刷新只经 ``emitChanged`` 注入。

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
RESULTS = ROOT / "test-results" / "web" / "console-mode-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 控制台\n\n实验数据表明效果很好。\n\n因此可以推广。\n"

RUNNING = {
    "id": "t_con000001", "title": "整理实验记录", "goal": "把实验记录整理成综述",
    "status": "running", "createdAt": "2026-12-06T02:00:00.000Z", "finishedAt": None,
    "scope": {"document": True, "folders": True}, "documentPath": "C:\\docs\\a.md", "folderPath": "C:\\docs",
    "steps": [], "summary": "", "proposalCount": 0,
}
# proposalCount > 0 但没有 documentPath：桶里不可能有提案，必须如实说「已清除」。
CLEARED = {
    "id": "t_con000002", "title": "检查论证", "goal": "检查论证漏洞",
    "status": "done", "createdAt": "2026-12-05T02:00:00.000Z", "finishedAt": "2026-12-05T02:01:00.000Z",
    "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
    "steps": [{"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "outcome": "ok", "durationMs": 12, "resultCount": 3}],
    "summary": "共 2 处建议", "proposalCount": 2,
}
# 成果在别的文档、且没有 folderPath：不给一键打开（folderOpen 要求文件在已导入文件夹内）。
OTHER_DOC_NO_FOLDER = {
    "id": "t_con000003", "title": "跨文件夹链接检查", "goal": "检查死链",
    "status": "error", "createdAt": "2026-12-04T02:00:00.000Z", "finishedAt": "2026-12-04T02:01:00.000Z",
    "scope": {"document": False, "folders": True}, "documentPath": "C:\\docs\\b.md", "folderPath": None,
    "steps": [], "summary": "服务超时", "proposalCount": 1,
}
# 成果在别的文档、且有 folderPath：给「打开文档」。
OTHER_DOC_IN_FOLDER = {
    "id": "t_con000004", "title": "整理附录引用", "goal": "整理附录里的引用问题",
    "status": "done", "createdAt": "2026-12-03T02:00:00.000Z", "finishedAt": "2026-12-03T02:01:00.000Z",
    "scope": {"document": False, "folders": True}, "documentPath": "C:\\docs\\c.md", "folderPath": "C:\\docs",
    "steps": [], "summary": "共 1 处建议", "proposalCount": 1,
}
NO_PROPOSAL = {
    "id": "t_con000005", "title": "只读问答", "goal": "这篇文档讲了什么",
    "status": "done", "createdAt": "2026-12-02T02:00:00.000Z", "finishedAt": "2026-12-02T02:01:00.000Z",
    "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
    "steps": [], "summary": "讲的是实验", "proposalCount": 0,
}
# 排序专项：三条规则各自要有能证伪的数据，否则「运行中置顶」与「未归档置底」在
# 「docs 组恰好既运行中又最新」的数据上看不出差别（变异测试 M6/M7 曾同时漏过）。
# 这里故意让运行中的组最旧、未归档组最新——只有两条规则都生效才排成 a / b / 未归档。
SORT_TASKS = [
    {"id": "t_srt000001", "title": "A 组运行中", "goal": "A", "status": "running",
     "createdAt": "2026-12-01T00:00:00.000Z", "finishedAt": None,
     "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": "C:\\a",
     "steps": [], "summary": "", "proposalCount": 0},
    {"id": "t_srt000002", "title": "B 组已完成", "goal": "B", "status": "done",
     "createdAt": "2026-12-05T00:00:00.000Z", "finishedAt": "2026-12-05T00:01:00.000Z",
     "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": "C:\\b",
     "steps": [], "summary": "", "proposalCount": 0},
    {"id": "t_srt000003", "title": "未归档最新", "goal": "C", "status": "done",
     "createdAt": "2026-12-06T00:00:00.000Z", "finishedAt": "2026-12-06T00:01:00.000Z",
     "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
     "steps": [], "summary": "", "proposalCount": 0},
]
TASKS = [RUNNING, CLEARED, OTHER_DOC_NO_FOLDER, OTHER_DOC_IN_FOLDER, NO_PROPOSAL]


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


def seed(page, tasks):
    page.evaluate("(t) => { window.__fakeAI.tasks = t; if (window.__fakeAI.emitChanged) window.__fakeAI.emitChanged({ taskId: t[0]?.id || 't_none' }); }", tasks)
    page.wait_for_timeout(250)


def switch_mode(page, value):
    page.locator(f'#mode-switch [data-mode-value="{value}"]').click()
    page.wait_for_timeout(200)


def select_task(page, task_id):
    page.locator(f'#console-rail [data-console-task="{task_id}"] .console-task-button').click()
    page.wait_for_timeout(150)


def drawer_drag(page, dx):
    """在侧页 gutter 上横向拖 dx 像素（负数为向左、变宽）。"""
    gbox = page.locator("#doc-drawer-gutter").bounding_box()
    gx = gbox["x"] + gbox["width"] / 2
    gy = gbox["y"] + 80
    page.mouse.move(gx, gy)
    page.mouse.down()
    page.mouse.move(gx + dx, gy, steps=6)
    page.mouse.up()
    page.wait_for_timeout(150)


def open_task_tab(page):
    if page.evaluate("() => document.getElementById('ai-panel').hidden"):
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
    set_ai_mode(page, "task", wait=150)


def console_state(page):
    return page.evaluate("""() => {
      const shell = document.getElementById('console-shell');
      const paper = document.querySelector('.paper-scroll');
      const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
      return {
        mode: document.body.dataset.mode || '',
        shellVisible: shown(shell),
        paperVisible: shown(paper),
        railText: document.getElementById('console-rail')?.textContent || '',
        detailText: document.getElementById('console-detail')?.textContent || '',
        titles: Array.from(document.querySelectorAll('#console-rail .console-task-title')).map((n) => n.textContent),
        metas: Array.from(document.querySelectorAll('#console-rail .console-task-meta')).map((n) => n.textContent),
        selected: Array.from(document.querySelectorAll('#console-rail .console-task.is-selected')).map((n) => n.dataset.consoleTask),
        locate: Array.from(document.querySelectorAll('#console-detail [data-console-locate]')).map((n) => n.dataset.consoleLocate),
        open: Array.from(document.querySelectorAll('#console-detail [data-console-open]')).map((n) => n.dataset.consoleOpen),
        status: document.querySelector('#console-detail .console-status')?.dataset.status || '',
        stored: sessionStorage.getItem('inkstone.viewMode'),
        groups: Array.from(document.querySelectorAll('#console-rail .console-group')).map((g) => ({
          key: g.dataset.groupKey,
          name: g.querySelector('.console-group-name')?.textContent || '',
          count: g.querySelector('.console-group-count')?.textContent || '',
          expanded: g.querySelector('.console-group-toggle')?.getAttribute('aria-expanded') === 'true',
          items: Array.from(g.querySelectorAll('[data-console-task]')).map((n) => n.dataset.consoleTask),
        })),
        collapsedRaw: sessionStorage.getItem('inkstone.consoleCollapsedGroups'),
        drawer: (() => {
          const box = document.getElementById('doc-drawer');
          const paper = document.querySelector('.paper-scroll');
          const head = document.getElementById('doc-drawer-head');
          const gutter = document.getElementById('doc-drawer-gutter');
          const title = document.getElementById('doc-drawer-title');
          const width = (el) => el ? Math.round(el.getBoundingClientRect().width) : 0;
          return {
            boxDisplay: box ? getComputedStyle(box).display : '',
            width: width(box),
            paperWidth: width(paper),
            collapsed: !!box?.hasAttribute('data-collapsed'),
            headVisible: !!head && getComputedStyle(head).display !== 'none',
            title: title?.textContent || '',
            gutterVisible: !!gutter && getComputedStyle(gutter).display !== 'none',
            varWidth: box ? getComputedStyle(box).getPropertyValue('--doc-drawer-w').trim() : '',
            stored: sessionStorage.getItem('inkstone.docDrawer'),
            dock: document.body.dataset.dock || '',
          };
        })(),
      };
    }""")


def geometry(page):
    return page.evaluate("""() => {
      const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)]; };
      return {
        paper: rect(document.querySelector('.paper-scroll')),
        panel: rect(document.getElementById('ai-panel')),
        source: getComputedStyle(document.getElementById('source-toggle')).display,
        find: getComputedStyle(document.getElementById('find-toggle')).display,
        focus: getComputedStyle(document.getElementById('focus-toggle')).display,
        formatPointer: getComputedStyle(document.querySelector('.format-tools')).pointerEvents,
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
            seed(page, TASKS)

            # C1 形态壳：缺省不写属性；切换写/删 data-mode 并记忆；刷新后保持
            s = console_state(page)
            assert s["mode"] == "" and not s["shellVisible"], s
            switch_mode(page, "console")
            s = console_state(page)
            assert s["mode"] == "console" and s["shellVisible"] and s["stored"] == "console", s
            switch_mode(page, "ide")
            s = console_state(page)
            assert s["mode"] == "" and not s["shellVisible"] and s["stored"] == "ide", s
            switch_mode(page, "console")
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            s = console_state(page)
            assert s["mode"] == "console" and s["shellVisible"], s
            cases.append("C1 形态壳：缺省无 data-mode，切换写/删属性并记入 sessionStorage，刷新后保持")

            # C2 控制台布局与列表：任务壳占满主区，文档区退为侧页；列表字段齐全（分组顺序见 C9）
            s = console_state(page)
            assert s["shellVisible"] and s["paperVisible"], s
            # WP5.4 返工：控制台右栏改为文件列表 + 文档面板的水平分栏（grid），不再是 IDE 的上下叠 flex 侧页。
            assert s["drawer"]["boxDisplay"] == "grid" and s["drawer"]["width"] > 0, s["drawer"]
            assert s["titles"] == ["整理实验记录", "整理附录引用", "检查论证", "跨文件夹链接检查", "只读问答"], s["titles"]
            assert "进行中" in s["metas"][0], s["metas"][0]
            assert "已完成" in s["metas"][1] and "1 条建议" in s["metas"][1], s["metas"][1]
            assert "已完成" in s["metas"][2] and "1 步" in s["metas"][2] and "2 条建议" in s["metas"][2], s["metas"][2]
            assert "失败" in s["metas"][3], s["metas"][3]
            cases.append("C2 控制台布局：壳占满主区、文档区成为侧页；列表含状态 / 步数 / 建议数")

            # C9 按 folderPath 分组：运行中的组置顶、未归档固定最后、折叠状态跨切换与刷新保持
            s = console_state(page)
            assert [g["name"] for g in s["groups"]] == ["docs", "未归档"], s["groups"]
            assert s["groups"][0]["count"] == "2 · 运行中 1", s["groups"][0]
            assert s["groups"][1]["count"] == "3", s["groups"][1]
            assert s["groups"][0]["items"] == ["t_con000001", "t_con000004"], s["groups"][0]
            assert s["groups"][1]["items"] == ["t_con000002", "t_con000003", "t_con000005"], s["groups"][1]
            # WP5.4 返工：组头拆成折叠钮（.console-group-toggle）与选择钮（.console-group-select），折叠点折叠钮。
            page.locator("#console-rail .console-group").nth(0).locator(".console-group-toggle").click()
            page.wait_for_timeout(150)
            s = console_state(page)
            assert s["groups"][0]["expanded"] is False and s["groups"][0]["items"] == [], s["groups"][0]
            assert "docs" in (s["collapsedRaw"] or ""), s["collapsedRaw"]
            # 切走再切回：同一会话内保持折叠
            switch_mode(page, "ide")
            switch_mode(page, "console")
            s = console_state(page)
            assert s["groups"][0]["expanded"] is False, s["groups"][0]
            # 刷新：sessionStorage 是会话级，同一 tab 的 reload 保留
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            s = console_state(page)
            assert s["mode"] == "console" and s["groups"][0]["expanded"] is False, s
            page.locator("#console-rail .console-group").nth(0).locator(".console-group-toggle").click()
            page.wait_for_timeout(150)
            s = console_state(page)
            assert s["groups"][0]["expanded"] is True and len(s["groups"][0]["items"]) == 2, s["groups"][0]
            # 排序专项：运行中的组最旧仍置顶，未归档组最新仍垫底
            seed(page, SORT_TASKS)
            s = console_state(page)
            assert [g["name"] for g in s["groups"]] == ["a", "b", "未归档"], s["groups"]
            assert [g["items"][0] for g in s["groups"]] == ["t_srt000001", "t_srt000002", "t_srt000003"], s["groups"]
            seed(page, TASKS)
            cases.append("C9 按 folderPath 分组：运行中组置顶、未归档置底、折叠状态跨切换与刷新保持")

            # C10 侧页结构与宽度范围：console 下是定宽列、IDE 下 display:contents 不改变布局
            s = console_state(page)
            d = s["drawer"]
            # WP5.4 返工：控制台右栏宽度独立于 IDE 侧页（默认 clamp(440, 38vw, 760) 并在中栏留足空间，
            # 1440 宽下为 547）；IDE 的 --doc-drawer-w 仍按既有范围独立计算（1440 宽下 403）。
            assert 440 <= d["width"] <= 760 and d["width"] == 547, d
            assert d["varWidth"] == "403px", d
            assert d["headVisible"] and d["gutterVisible"] and not d["collapsed"], d
            assert d["title"].endswith(".md") or d["title"] == "当前文档", d
            assert d["paperWidth"] > 0 and d["paperWidth"] < d["width"], d
            switch_mode(page, "ide")
            d = console_state(page)["drawer"]
            assert d["boxDisplay"] == "contents", d
            assert not d["headVisible"] and not d["gutterVisible"], d
            switch_mode(page, "console")
            cases.append("C10 侧页结构：console 下为定宽列（宽度落在 240–560 与视口 28%–55% 的交集），IDE 下 display:contents 不改变布局")

            # C11 拖拽调宽（WP5.4 返工）：落在控制台独立范围内、写进 localStorage 的 inkstone.consoleWorkspace，
            # 不写 IDE 的 sessionStorage inkstone.docDrawer；reload 后保持。
            page.evaluate("() => localStorage.removeItem('inkstone.consoleWorkspace')")
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            before = console_state(page)["drawer"]["width"]
            assert before == 547, before
            gbox = page.locator("#doc-drawer-gutter").bounding_box()
            gx = gbox["x"] + gbox["width"] / 2
            gy = gbox["y"] + 80
            page.mouse.move(gx, gy)
            page.mouse.down()
            page.mouse.move(gx - 70, gy, steps=6)
            resizing = page.evaluate("() => document.body.classList.contains('doc-drawer-resizing')")
            page.mouse.up()
            page.wait_for_timeout(150)
            after = console_state(page)
            assert resizing is True, "拖拽期间应有 doc-drawer-resizing"
            assert after["drawer"]["width"] == before + 70, (before, after["drawer"])
            stored_console = json.loads(page.evaluate("() => localStorage.getItem('inkstone.consoleWorkspace')") or "{}")
            assert stored_console.get("width") == after["drawer"]["width"], stored_console
            assert after["drawer"]["stored"] is None, "控制台拖拽不应写入 IDE 的 inkstone.docDrawer"
            # 两端都要有能证伪的数据：只拖一小段证明不了 clamp 存在（变异 M10 曾整条漏过）。
            drawer_drag(page, -500)
            assert console_state(page)["drawer"]["width"] == 760, console_state(page)["drawer"]
            drawer_drag(page, 400)
            assert console_state(page)["drawer"]["width"] == 360, console_state(page)["drawer"]
            kept = console_state(page)["drawer"]["width"]
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            assert console_state(page)["drawer"]["width"] == kept, console_state(page)["drawer"]
            cases.append("C11 拖拽调宽：指针左移变宽、拖拽中有 resizing 标记、两端都被 clamp 到 360–760、宽度写进控制台独立记忆且 reload 后保持")

            # C12 收起态（WP5.4 返工）：控制台 gutter 双击改为「复位默认宽」；收起走文档头折叠钮，
            # 收起态记在 localStorage inkstone.consoleWorkspace，reload 后仍收起，展开回到原宽；抽屉态自动收起且禁拖。
            page.locator("#doc-drawer-gutter").dblclick()
            page.wait_for_timeout(150)
            d = console_state(page)["drawer"]
            assert not d["collapsed"] and d["width"] == 547, d
            page.locator("#doc-drawer-collapse").click()
            page.wait_for_timeout(150)
            d = console_state(page)["drawer"]
            assert d["collapsed"] and d["width"] <= 30, d
            assert not d["paperWidth"], d
            assert d["title"], d

            # R3 收起态命中契约：折叠钮 32×32 的网格逐点 elementFromPoint，最上层必须是钮自身
            # 或其子节点，不得被 doc-drawer-gutter 夺走；gutter 在收起态按下也不得启动拖拽。
            hit = page.evaluate("""() => {
              const btn = document.getElementById('doc-drawer-collapse');
              const gutter = document.getElementById('doc-drawer-gutter');
              const b = btn.getBoundingClientRect();
              const g = gutter.getBoundingClientRect();
              const hits = [];
              for (let i = 0; i < 4; i++) {
                for (let j = 0; j < 4; j++) {
                  const x = b.left + (b.width * (i + 0.5)) / 4;
                  const y = b.top + (b.height * (j + 0.5)) / 4;
                  const node = document.elementFromPoint(x, y);
                  hits.push({ x: Math.round(x), y: Math.round(y),
                    id: node?.id || node?.className || node?.tagName,
                    inside: !!(node && (node === btn || btn.contains(node))) });
                }
              }
              return { btn: { left: Math.round(b.left), top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) },
                gutter: { left: Math.round(g.left), top: Math.round(g.top), w: Math.round(g.width), h: Math.round(g.height) }, hits };
            }""")
            assert hit["btn"]["w"] >= 32 and hit["btn"]["h"] >= 32, hit
            bad = [h for h in hit["hits"] if not h["inside"] or h["id"] == "doc-drawer-gutter"]
            assert not bad, f"折叠钮命中被 gutter 或其他层夺走: {bad} / {hit}"
            # JS 守卫兜底：收起态即便向 gutter 派发 pointerdown（焦点/合成事件路径），也不得进入拖拽。
            dispatched = page.evaluate("""() => {
              const gutter = document.getElementById('doc-drawer-gutter');
              gutter.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 }));
              return document.body.classList.contains('doc-drawer-resizing');
            }""")
            assert dispatched is False, "收起态 gutter 按下不应进入拖拽状态"
            cases.append("R3 收起态：折叠钮 16 个采样点全部命中自身，gutter 不抢命中、不启动拖拽")
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            d = console_state(page)["drawer"]
            assert d["collapsed"] and d["width"] <= 30, d
            page.locator("#doc-drawer-collapse").click()
            page.wait_for_timeout(150)
            d = console_state(page)["drawer"]
            assert not d["collapsed"] and d["width"] == 547, (kept, d)
            # 抽屉态：系统替你收起，且 gutter 不参与拖拽；记忆里的「展开」不被改写
            page.set_viewport_size({"width": 880, "height": 900})
            page.wait_for_timeout(250)
            d = console_state(page)["drawer"]
            assert d["dock"] == "drawer", d
            assert d["width"] <= 30 and not d["gutterVisible"], d
            assert not d["collapsed"], "抽屉态不该改写用户的收起记忆"
            page.set_viewport_size(WIDE)
            page.wait_for_timeout(250)
            d = console_state(page)["drawer"]
            assert d["width"] == 547, (kept, d)
            page.evaluate("() => localStorage.removeItem('inkstone.consoleWorkspace')")
            page.reload()
            app_ready(page)
            ink_load(page, DOC)
            seed(page, TASKS)
            cases.append("C12 收起态：gutter 双击复位默认宽、折叠钮收起为 28px 窄条并记入控制台独立记忆、展开回到默认宽；抽屉态自动收起且不改写记忆")


            # C3 详情：目标、范围、步骤轨迹、结论
            select_task(page, "t_con000002")
            s = console_state(page)
            assert s["selected"] == ["t_con000002"], s["selected"]
            assert "检查论证漏洞" in s["detailText"] and "当前文档" in s["detailText"], s["detailText"]
            assert "检索当前文档" in s["detailText"] and "共 2 处建议" in s["detailText"], s["detailText"]
            select_task(page, "t_con000005")
            s = console_state(page)
            assert "没有记录的步骤" in s["detailText"] and "讲的是实验" in s["detailText"], s["detailText"]
            cases.append("C3 详情：目标 / 范围 / 步骤轨迹 / 结论齐全，无步骤时如实提示")

            # C4 运行中任务实时轨迹：事件只经 fake 的 emit 注入
            select_task(page, "t_con000001")
            page.evaluate("() => window.__fakeAI.emit({ taskId: 't_con000001', type: 'step-start', stepIndex: 0 })")
            page.wait_for_timeout(120)
            s = console_state(page)
            assert "第 1 步" in s["detailText"] and "进行中" in s["detailText"], s["detailText"]
            page.evaluate("() => window.__fakeAI.emit({ taskId: 't_con000001', type: 'step-end', stepIndex: 0, toolName: 'search_document', label: '检索当前文档', target: '当前文档', outcome: 'ok', durationMs: 12, resultCount: 3 })")
            page.wait_for_timeout(120)
            s = console_state(page)
            assert "检索当前文档" in s["detailText"] and "3 条" in s["detailText"], s["detailText"]
            # 终态：落盘 steps 才是准的，实时增量清掉后由 ai:task:changed 刷新
            finished = {**RUNNING, "status": "done", "finishedAt": "2026-12-06T02:02:00.000Z", "summary": "整理完成",
                        "steps": [{"stepIndex": 0, "toolName": "search_document", "label": "检索当前文档", "outcome": "ok", "durationMs": 12, "resultCount": 3}]}
            page.evaluate("(t) => { window.__fakeAI.tasks = [t, ...window.__fakeAI.tasks.slice(1)]; }", finished)
            page.evaluate("() => window.__fakeAI.emit({ taskId: 't_con000001', type: 'done', text: '', trace: [], truncated: false, items: [] })")
            page.evaluate("() => window.__fakeAI.emitChanged({ taskId: 't_con000001' })")
            assert wait_until(lambda: console_state(page)["status"] == "done"), console_state(page)
            s = console_state(page)
            assert "整理完成" in s["detailText"] and "检索当前文档" in s["detailText"], s["detailText"]
            cases.append("C4 运行中实时轨迹：step-start / step-end 即时上屏，终态以落盘 steps 为准")

            # C6 成果三分支如实（先测不可定位的两种，再测可定位）
            select_task(page, "t_con000002")
            s = console_state(page)
            assert "已随文档关闭清除" in s["detailText"] and not s["locate"], s
            select_task(page, "t_con000003")
            s = console_state(page)
            assert "成果在 b.md" in s["detailText"] and not s["open"] and not s["locate"], s
            select_task(page, "t_con000004")
            s = console_state(page)
            assert "成果在 c.md" in s["detailText"] and s["open"] == ["t_con000004"], s
            select_task(page, "t_con000005")
            s = console_state(page)
            assert "没有提出可定位到文档的修改建议" in s["detailText"] and not s["locate"], s
            cases.append("C6 成果如实：已清除 / 成果在别的文档 / 无 folderPath 不给打开 / 无建议，四种都不假装可定位")

            # C8 几何恢复：控制台让位后再切回，文档区与面板矩形回到原值
            switch_mode(page, "ide")
            before = geometry(page)
            switch_mode(page, "console")
            during = geometry(page)
            assert during["source"] == "none" and during["find"] == "none" and during["focus"] == "none", during
            assert during["formatPointer"] == "none", during
            switch_mode(page, "ide")
            after = geometry(page)
            assert after["paper"] == before["paper"], (before, after)
            assert after["panel"] == before["panel"], (before, after)
            assert after["source"] != "none" and after["formatPointer"] != "none", after
            cases.append("C8 形态往返：控制台下文档态控件隐藏、格式工具不响应；切回后文档区与面板几何复原")

            # C5 成果可定位：走真实提案路径（任务 done 的 items → 提案仓库 → 控制台条目 → 定位）
            # D2 拍板（2026-12-19）：默认直改会把任务建议直接写入并记入变更集；本用例锁定的是
            # 「成果留在提案仓库里供控制台定位」的既有契约，因此显式开启可选的「先确认再应用」。
            open_task_tab(page)
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="confirmed"]').click()
            page.wait_for_timeout(120)
            page.locator("#ai-task-goal").fill("把实验记录整理成综述")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(250)
            task_with_proposal = {
                "id": "t_fake01", "title": "把实验记录整理成综述", "goal": "把实验记录整理成综述",
                "status": "done", "createdAt": "2026-12-06T03:00:00.000Z", "finishedAt": "2026-12-06T03:01:00.000Z",
                "scope": {"document": True, "folders": False}, "documentPath": None, "folderPath": None,
                "steps": [], "summary": "共 1 处建议", "proposalCount": 1,
            }
            page.evaluate("(t) => { window.__fakeAI.tasks = [t]; }", task_with_proposal)
            page.evaluate("""() => window.__fakeAI.emit({
              taskId: 't_fake01', type: 'done', text: '', trace: [], truncated: false,
              items: [{ original: '实验数据表明效果很好。', suggested: '三次重复实验中，处理组均值提升 12%。', reason: '具体化' }],
            })""")
            assert wait_until(lambda: page.evaluate("() => document.querySelectorAll('.ai-proposal-card[data-proposal]').length") == 1)
            page.evaluate("() => window.__fakeAI.emitChanged({ taskId: 't_fake01' })")
            page.wait_for_timeout(250)
            switch_mode(page, "console")
            select_task(page, "t_fake01")
            s = console_state(page)
            assert len(s["locate"]) == 1, s
            assert "实验数据表明效果很好。" in s["detailText"] and "三次重复实验中，处理组均值提升 12%。" in s["detailText"], s["detailText"]
            proposal_id = s["locate"][0]
            page.locator(f'#console-detail [data-console-locate="{proposal_id}"]').click()
            page.wait_for_timeout(350)
            s = console_state(page)
            # 侧页能看到正文时**不切形态**：切走会让刚看到的侧页消失，等于惩罚用户点了它。
            assert s["mode"] == "console" and s["drawer"]["width"] > 30, s
            hit = page.evaluate("""(id) => {
              const m = document.querySelector(`#proposal-layer .proposal-marker[data-id="${id}"]`);
              if (!m) return { has: false };
              const r = m.getBoundingClientRect();
              const p = document.getElementById('paper-scroll').getBoundingClientRect();
              return { has: true, hit: m.classList.contains('proposal-hit'), inView: r.top >= p.top - 2 && r.top <= p.bottom };
            }""", proposal_id)
            # 文档短，滚不滚都在视野里——此处只验证「不切形态」与「命中高亮」，滚动本身靠变异测试证伪。
            assert hit["has"] and hit["hit"] and hit["inView"], hit
            cases.append("C5 成果就地定位：侧页可见时点条目留在控制台、正文标记滚动进视野并高亮")

            # C13 侧页收起后点成果（WP5.4 返工：gutter 双击已改为复位宽度，收起改走文档头折叠钮）
            page.locator("#doc-drawer-collapse").click()
            page.wait_for_timeout(150)
            page.locator(f'#console-detail [data-console-locate="{proposal_id}"]').click()
            page.wait_for_timeout(250)
            s = console_state(page)
            assert s["mode"] == "", s
            located = page.evaluate("""(id) => {
              const panel = document.getElementById('ai-panel');
              const card = panel?.querySelector(`.ai-proposal-card[data-proposal][data-id="${id}"]`);
              return { panelHidden: !!panel?.hidden, hasCard: !!card, tab: panel?.querySelector('.ai-tab.active')?.dataset.tab || '' };
            }""", proposal_id)
            assert not located["panelHidden"] and located["hasCard"] and located["tab"] == "review", located
            cases.append("C13 收起态点成果：切回 IDE 并定位到提案卡（侧页看不见正文时才走这条）")

            assert not errors, errors
            context.close()

            # C7 非桌面端：没有 desktop.ai，控制台是空态壳，不报错
            plain = browser.new_context(viewport=WIDE)
            page = plain.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(URL)
            app_ready(page)
            ink_load(page, DOC)
            assert page.evaluate("() => document.getElementById('mode-switch').hidden") is True
            page.evaluate("() => { document.body.dataset.mode = 'console'; document.dispatchEvent(new CustomEvent('inkleaf:view-mode', { detail: { value: 'console' } })); }")
            page.wait_for_timeout(200)
            s = console_state(page)
            assert s["shellVisible"] and "仅在桌面版可用" in s["railText"], s
            assert not errors, errors
            cases.append("C7 非桌面端：形态入口隐藏，控制台是空态壳，无 pageerror")
            plain.close()
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
