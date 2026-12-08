"""双形态阶段 L2：选区行内建议卡（I1–I7）。

只伪造 ``window.desktop.ai`` 这一个 IPC 边界（``inktest.install_fake_ai``）；浮条、卡片、
定位、采纳写入、提案仓库全部走 ``web/`` 的真实路径。

CHROMIUM_PATH 可指定浏览器；INKSTONE_WEB_URL 可指定地址。
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, install_fake_ai  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "inline-suggestion-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 行内建议\n\n实验数据表明效果很好。\n\n因此可以推广。\n\n" + "这一段故意写得很长，用来把选区撑满整行，" * 6 + "\n"
WIDE_PARA = "这一段故意写得很长"
TAIL = "这一段故意写得非常长，用来把选区顶到视口底部并且撑满整行宽度，" * 3
LONG_DOC = "# 长文\n\n" + "".join(f"第 {i} 段：用来撑出滚动空间的普通段落文字。\n\n" for i in range(1, 26)) + TAIL + "\n"


def reply(pid, action, action_key, original, suggested):
    return {"ok": True, "proposal": {
        "id": pid, "action": action, "actionKey": action_key,
        "originalText": original, "suggestedText": suggested,
        "createdAt": "2026-12-06T06:00:00.000Z",
    }}


def select_para(page, needle):
    """在编辑器里选中含 needle 的那一段，并触发 selectionchange。"""
    return page.evaluate("""(needle) => {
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


def card_state(page):
    return page.evaluate("""() => {
      const card = document.querySelector('.inline-suggestion');
      const shown = !!card && !card.hidden;
      const panel = document.getElementById('ai-panel');
      const rect = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      return {
        shown,
        place: shown ? card.dataset.place || '' : '',
        readonly: shown ? card.classList.contains('is-readonly') : false,
        action: shown ? card.querySelector('.is-action')?.textContent || '' : '',
        original: shown ? card.querySelector('.is-original')?.textContent || '' : '',
        suggested: shown ? card.querySelector('.is-suggested')?.textContent || '' : '',
        count: shown ? card.querySelector('.is-count')?.textContent || '' : '',
        hasSwitch: !!(shown && card.querySelector('.is-switch')),
        prevDisabled: shown ? !!card.querySelector('.is-prev')?.disabled : null,
        nextDisabled: shown ? !!card.querySelector('.is-next')?.disabled : null,
        buttons: shown ? Array.from(card.querySelectorAll('[data-inline]')).map((b) => b.textContent.trim()) : [],
        rect: shown ? rect(card) : null,
        scroller: rect(document.getElementById('paper-scroll')),
        panelAgent: document.body.dataset.agent || '',
        panelCards: document.querySelectorAll('#ai-review-messages .ai-proposal-card[data-proposal]').length,
        editorText: document.getElementById('editor').textContent || '',
        markers: document.querySelectorAll('#proposal-layer .proposal-marker').length,
      };
    }""")


def click_card(page, action):
    page.locator(f'.inline-suggestion [data-inline="{action}"]').click()
    page.wait_for_timeout(250)


def wait_until(predicate, timeout=4.0, interval=0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


cases = []
server = None
try:
    import urllib.request
    urllib.request.urlopen(URL, timeout=1).read(32)
except Exception:
    import subprocess
    server = subprocess.Popen([sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", str(ROOT / "web")],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(60):
        time.sleep(0.25)
        try:
            import urllib.request
            urllib.request.urlopen(URL, timeout=1).read(32)
            break
        except Exception:
            continue
    else:
        raise RuntimeError("web server did not come up")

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

            # I1 改写不再开面板，结果留在原地
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p1", "改写", "rewrite", "实验数据表明效果很好。", "三次重复实验中，处理组均值提升 12%。"))
            assert select_para(page, "实验数据表明效果很好"), "找不到目标段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            s = card_state(page)
            assert s["shown"], s
            assert s["panelAgent"] in ("", "hidden"), s["panelAgent"]
            assert s["action"] == "改写" and "实验数据表明" in s["original"], s
            assert "12%" in s["suggested"], s
            # 一次生成动作并发取回 3 个候选，切换器可用；候选阶段不进仓库。
            assert s["hasSwitch"] and s["count"] == "3/3", s
            assert s["markers"] == 0, "候选阶段不进仓库，正文不该有标记"
            assert {"采纳", "忽略", "换一版", "在面板中查看"} <= set(s["buttons"]), s["buttons"]
            cases.append("I1 改写留在原地：面板不开、行内卡出现（原文 / 建议 / 四个动作），候选阶段不写入提案仓库")

            # I2 换一版追加候选，可回看，不丢上一版（批量基线 3 条，追加后仍按上限 3 条截断）
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p2", "改写", "rewrite", "实验数据表明效果很好。", "在三次重复实验中，处理组的均值提高了 12%。"))
            click_card(page, "regenerate")
            s = card_state(page)
            assert s["count"] == "3/3" and s["hasSwitch"], s
            assert "提高了" in s["suggested"], s
            assert s["prevDisabled"] is False and s["nextDisabled"] is True, s
            page.locator('.inline-suggestion .is-prev').click()
            page.wait_for_timeout(200)
            s = card_state(page)
            assert s["count"] == "2/3" and "处理组均值提升" in s["suggested"], s
            assert s["prevDisabled"] is False and s["nextDisabled"] is False, s
            # 继续换一版：旧的被挤掉，上限仍是 3
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p3", "改写", "rewrite", "实验数据表明效果很好。", "第三条候选。"))
            click_card(page, "regenerate")
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p4", "改写", "rewrite", "实验数据表明效果很好。", "第四条候选。"))
            click_card(page, "regenerate")
            s = card_state(page)
            assert s["count"] == "3/3", s
            cases.append("I2 候选回看：换一版追加为新候选、‹ n/3 › 可回看上一版、最多留三条")

            # I4 忽略：关卡片、正文不变、仓库无残留
            before = card_state(page)["editorText"]
            click_card(page, "ignore")
            s = card_state(page)
            assert not s["shown"], s
            assert s["editorText"] == before, "忽略不应改动正文"
            assert s["panelCards"] == 0 and s["markers"] == 0, s
            cases.append("I4 忽略：卡片关闭、正文不变、提案仓库无残留")

            # I3 采纳：写入正文、卡片关闭、面板无残留卡、可撤销
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p5", "改写", "rewrite", "实验数据表明效果很好。", "处理组均值提升 12%（n=3）。"))
            assert select_para(page, "实验数据表明效果很好"), "找不到目标段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            click_card(page, "accept")
            s = card_state(page)
            assert not s["shown"], s
            assert "处理组均值提升 12%" in s["editorText"], s["editorText"]
            assert s["panelCards"] == 0, s["panelCards"]
            page.keyboard.press("Control+z")
            page.wait_for_timeout(250)
            assert "实验数据表明效果很好" in card_state(page)["editorText"], "采纳应进撤销栈"
            cases.append("I3 采纳：一次写入正文、卡片关闭、面板无残留卡、Ctrl+Z 可回退")

            # I5 在面板中查看：升级入口把这条留在面板里
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p6", "改写", "rewrite", "因此可以推广。", "在样本范围内可以谨慎推广。"))
            assert select_para(page, "因此可以推广"), "找不到目标段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            click_card(page, "panel")
            page.wait_for_timeout(300)
            s = card_state(page)
            assert not s["shown"], s
            assert s["panelAgent"] in ("right", "left"), s["panelAgent"]
            assert s["panelCards"] == 1 and s["markers"] == 1, s
            tab = page.evaluate("() => document.querySelector('#ai-panel .ai-tab.active')?.dataset.tab || ''")
            assert tab == "review", tab
            cases.append("I5 在面板中查看：升级入口打开面板并切到修改审阅，这条才进仓库")

            # I7 只读动作：就地气泡、不落库、无候选切换
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p7", "解释", "explain", "因此可以推广。", "这句话在说结论的适用范围有限。"))
            assert select_para(page, "因此可以推广"), "找不到目标段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="explain"]').click()
            page.wait_for_timeout(350)
            s = card_state(page)
            assert s["shown"] and s["readonly"], s
            assert s["action"] == "解释" and "适用范围有限" in s["suggested"], s
            assert not s["hasSwitch"], s
            assert {"重新生成", "关闭"} <= set(s["buttons"]), s["buttons"]
            assert s["panelAgent"] in ("right", "left") and s["panelCards"] == 1, "面板应停在 I5 的状态，不为只读出卡"
            cases.append("I7 只读动作：就地气泡、无候选切换、不进提案仓库、不改变面板")

            # I6 位置避让：右侧放不下落下方；下方放不下落上方；始终不出容器；Esc 只关卡片
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            assert not card_state(page)["shown"], "Esc 应关闭卡片"
            assert card_state(page)["panelAgent"] in ("right", "left"), "Esc 只该关卡片，不该关面板"

            page.set_viewport_size({"width": 1100, "height": 900})
            page.wait_for_timeout(300)
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p8", "改写", "rewrite", WIDE_PARA, "撑满整行的段落改过了。"))
            assert select_para(page, WIDE_PARA), "找不到长段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            s = card_state(page)
            assert s["place"] == "below", s
            assert s["rect"]["right"] <= s["scroller"]["right"] + 1, s
            cases.append("I6a 位置避让：右侧页边距放不下时落到选区下方，且不出正文容器")

            # 下方也放不下 → 上方。短视口 + 滚到末尾，把选区顶到容器底边。
            page.set_viewport_size({"width": 1440, "height": 420})
            page.wait_for_timeout(250)
            ink_load(page, LONG_DOC)
            page.wait_for_timeout(200)
            page.evaluate("() => { const el = document.getElementById('paper-scroll'); el.scrollTop = el.scrollHeight; }")
            page.wait_for_timeout(250)
            page.evaluate("(p) => { window.__fakeAI.selection = p; }", reply("p9", "改写", "rewrite", TAIL, "改过的最后一段。"))
            assert select_para(page, TAIL), "找不到末尾段落"
            page.wait_for_timeout(150)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(350)
            s = card_state(page)
            assert s["place"] == "above", s
            assert s["rect"]["top"] >= s["scroller"]["top"] - 1, s
            # 缩放窗口后重新落位（不残留旧坐标）
            page.set_viewport_size({"width": 1280, "height": 760})
            page.wait_for_timeout(350)
            s2 = card_state(page)
            assert s2["shown"], "resize 不该吞掉卡片"
            assert s2["rect"]["top"] >= s2["scroller"]["top"] - 1, s2
            # 点外部关闭
            page.mouse.click(6, 6)
            page.wait_for_timeout(200)
            assert not card_state(page)["shown"], "点外部应关闭卡片"
            cases.append("I6b 位置避让：下方也放不下时落到选区上方、resize 重新落位、点外部关闭")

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
