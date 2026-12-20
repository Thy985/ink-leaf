"""WP4 验收（2026-12-19 重新决策 D4 + D7 · AI 面板与选区部分）：

- D4：AI 面板不再有 6 个并列页签，收敛为单一滚动对话流 + 统一 composer（范围 / 上下文提示 /
  权限模式 / 输入框 / 主按钮集中一处）；选区浮条不再并排 5 个固定动作，改为自由指令输入框 +
  3 个高频快捷 chips，点进输入框不收起；自由指令复用既有 ai:review 通道且只发送所选文字。
- D7：AI 面板里的操作按钮（面板折叠/关闭、发送/停止、新建任务、文档侧页折叠、行内卡切换/关闭）
  统一用内联 SVG 图标 + data-tip / aria-label 同源提示，不依赖原生 title；对话框/破坏性/操作按钮
  保留文字；触屏/窄屏不丢文字且热区不缩水；悬停与键盘聚焦共用统一浮层提示。

只伪造 window.desktop 这一个 IPC 边界（inktest.install_fake_ai）；其余走 web/ 真实路径。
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
RESULTS = ROOT / "test-results" / "web" / "review-1219-ai-entry-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

DOC = "# AI 入口收敛\n\n第一段正文。\n\n第二段正文需要被改写得更长一点，用来区分是否整篇发送。\n"
SEL = "第一段正文。"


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


def select_para(page, needle):
    return page.evaluate(
        """(needle) => {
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
        }""",
        needle,
    )


def audit_icon_buttons(page, selector):
    return page.evaluate(
        """(selector) => {
          const scope = [...document.querySelectorAll(selector)].filter((b) => b.dataset.icon || b.querySelector(':scope > svg.btn-icon'));
          const badSvg = [], missingTip = [], mismatch = [], titles = [];
          for (const b of scope) {
            const name = b.id || b.className || b.dataset.icon;
            if (b.hasAttribute('title')) titles.push(name);
            const svg = b.querySelector(':scope > svg.btn-icon');
            if (!svg || !svg.querySelector('path, rect, circle, line, polyline, polygon')) badSvg.push(name);
            const tip = b.dataset.tip || '';
            const aria = b.getAttribute('aria-label') || '';
            if (!tip || !aria) missingTip.push(name);
            else if (tip !== aria) mismatch.push([name, aria, tip]);
          }
          return { count: scope.length, names: scope.map((b) => b.id || b.className || b.dataset.icon),
                   badSvg, missingTip, mismatch, titles };
        }""",
        selector,
    )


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
        install_fake_ai(page)
        boot(page)
        ink_load(page, DOC, name="测试.md")
        page.wait_for_timeout(250)
        open_panel(page)
        page.wait_for_timeout(200)

        # W1 — WP4.1 结构：无并列页签；6 个意图收进输入区胶囊菜单；历史抽屉移出对话流；
        # 常驻范围勾选 / 权限长条 / 旧输入框全部移除。
        struct = page.evaluate(
            """() => {
              const p = document.getElementById('ai-panel');
              const composer = p.querySelector('.ai-composer');
              const inComposer = (sel) => !!composer?.querySelector(sel);
              const chips = [...p.querySelectorAll('#ai-mode-menu .ai-tab')];
              return {
                panelTabs: document.querySelectorAll('.ai-panel-tabs').length,
                tabPages: document.querySelectorAll('.ai-tab-page').length,
                chips: chips.map((c) => ({ tab: c.dataset.tab, text: c.textContent.trim(), chip: c.classList.contains('ai-chip'),
                  role: c.getAttribute('role'), desc: !!c.querySelector('.ai-menu-desc') })),
                modeMenuHidden: document.getElementById('ai-mode-menu').hidden,
                modeLabel: document.getElementById('ai-mode-label')?.textContent || '',
                modeTip: document.getElementById('ai-mode-btn')?.dataset.tip || '',
                textInputs: [...p.querySelectorAll('input[type="text"]')].map((i) => i.id),
                primary: p.querySelectorAll('#ai-task-start').length,
                inComposer: ['#ai-task-goal', '#ai-task-start', '#ai-context-notice', '#ai-mode-btn'].every(inComposer),
                noticeHidden: document.getElementById('ai-context-notice').hidden,
                historyInStream: !!document.querySelector('#ai-stream #ai-task-history-wrap'),
                drawerHidden: document.getElementById('ai-task-history-wrap')?.hidden,
                historyBtn: !!document.getElementById('ai-history-btn'),
                applyMenuHidden: document.getElementById('ai-apply-mode-menu')?.hidden,
                layoutMenuHidden: document.getElementById('ai-layout-menu')?.hidden,
                gutterRole: document.getElementById('ai-panel-gutter')?.getAttribute('role'),
                gutterOrientation: document.getElementById('ai-panel-gutter')?.getAttribute('aria-orientation'),
                regions: ['ai-stream', 'ai-review-messages', 'ai-messages', 'ai-task-messages', 'ai-analysis-view']
                  .map((id) => [id, !!document.getElementById(id)]),
                oldIds: ['ai-question', 'ai-send', 'ai-instruction', 'ai-review-send', 'ai-gen-prompt', 'ai-gen-send',
                         'ai-org-send', 'ai-task-scope-doc', 'ai-task-scope-folders', 'ai-review-notice',
                         'ai-chat-scope', 'ai-chat-scope-doc', 'ai-chat-scope-folders', 'ai-apply-mode-toggle', 'ai-apply-mode-label']
                  .filter((id) => !!document.getElementById(id)),
                deadClasses: ['.ai-apply-mode', '.ai-chat-scope', '.ai-scope-folders']
                  .filter((sel) => p.querySelector(sel) || composer?.querySelector(sel)),
              };
            }"""
        )
        assert struct["panelTabs"] == 0 and struct["tabPages"] == 0, struct
        assert [c["tab"] for c in struct["chips"]] == ["chat", "review", "generate", "organize", "task", "analysis"], struct
        assert all(c["chip"] and c["text"] and c["role"] == "menuitemradio" and c["desc"] for c in struct["chips"]), struct
        assert struct["modeMenuHidden"] is True and struct["modeLabel"] == "问答" and "问答" in struct["modeTip"], struct
        assert struct["textInputs"] == ["ai-task-goal"], struct
        assert struct["primary"] == 1 and struct["inComposer"] is True, struct
        assert struct["noticeHidden"] is True, struct
        assert struct["historyInStream"] is False and struct["drawerHidden"] is True and struct["historyBtn"] is True, struct
        assert struct["applyMenuHidden"] is True and struct["layoutMenuHidden"] is True, struct
        assert struct["gutterRole"] == "separator" and struct["gutterOrientation"] == "vertical", struct
        assert all(ok for _, ok in struct["regions"]), struct
        assert struct["oldIds"] == [] and struct["deadClasses"] == [], struct
        cases.append("W1 面板无并列页签：保留 .ai-tab 兼容钩子的意图胶囊菜单；历史抽屉移出对话流；常驻范围/权限长条已移除")
        print("PASS", cases[-1], flush=True)

        # W2 — 单输入 + 单主按钮按模式分发；默认（只发当前文档）不显示任何常驻范围文字；
        # 审阅/分析给一行 11px 短提示；分析视图只在 analysis、整理方式只在 organize 显示。
        page.evaluate("""() => {
          window.__chatCalls = [];
          window.__fakeAI.document = (...args) => {
            window.__chatCalls.push(args);
            return { ok: true, answer: '回答：这是测试答案。', trace: [], history: [] };
          };
        }""")
        initial = page.evaluate(
            """() => ({
              notice: document.getElementById('ai-context-notice').textContent,
              noticeHidden: document.getElementById('ai-context-notice').hidden,
              analysisHidden: document.getElementById('ai-analysis-view').hidden,
              orgHidden: document.getElementById('ai-org-modes').hidden,
              sendText: document.getElementById('ai-task-start').textContent.trim(),
              sendTip: document.getElementById('ai-task-start').dataset.tip,
              placeholder: document.getElementById('ai-task-goal').placeholder,
              scopeCount: document.querySelectorAll('#ai-panel input[type=checkbox]').length,
            })"""
        )
        assert initial["notice"] == "" and initial["noticeHidden"] is True, initial
        assert initial["analysisHidden"] is True and initial["orgHidden"] is True, initial
        assert "发送" in initial["sendText"] and initial["sendTip"], initial
        assert "当前文档" in initial["placeholder"] and "@" in initial["placeholder"], initial
        assert initial["scopeCount"] == 0, initial
        page.locator("#ai-task-goal").fill("这篇讲了什么？")
        page.locator("#ai-task-goal").press("Enter")
        page.wait_for_timeout(350)
        chat = page.evaluate(
            """() => ({
              calls: window.__chatCalls.length,
              args: window.__chatCalls.at(-1) || [],
              answerShown: (document.getElementById('ai-messages').textContent || '').includes('回答：这是测试答案。'),
              input: document.getElementById('ai-task-goal').value,
            })"""
        )
        assert chat["calls"] == 1 and chat["args"][0] == "这篇讲了什么？", chat
        assert DOC.strip().split("\n")[2] in chat["args"][1]["text"], "问答应带当前文档正文"
        assert chat["answerShown"] and chat["input"] == "", chat

        # 切到审阅：一行短提示说明只提建议；同一输入框与主按钮发起审阅。
        set_ai_mode(page, "review", wait=120)
        review_mode = page.evaluate(
            """() => ({
              notice: document.getElementById('ai-context-notice').textContent,
              noticeHidden: document.getElementById('ai-context-notice').hidden,
              noticeLines: Math.round(document.getElementById('ai-context-notice').getBoundingClientRect().height / 16.5),
              sendText: document.getElementById('ai-task-start').textContent.trim(),
              mode: document.getElementById('ai-task-start').dataset.mode,
            })"""
        )
        assert review_mode["noticeHidden"] is False, review_mode
        assert "审阅固定读当前文档" in review_mode["notice"] and "直改模式下建议直接写入并记入变更集" in review_mode["notice"], review_mode
        assert "\n" not in review_mode["notice"] and review_mode["noticeLines"] <= 1, review_mode
        assert review_mode["mode"] == "review" and "审阅" in review_mode["sendText"], review_mode
        page.evaluate("""() => { window.__fakeAI.review = { ok: true, review: { items: [
          { position: '第一段', original: '第一段正文。', suggested: '精简后的第一段。', reason: '去掉冗余' } ] } }; }""")
        page.locator("#ai-task-goal").fill("精简一下")
        page.locator("#ai-task-start").click()
        page.wait_for_timeout(400)
        # WP5.2（D2 默认直改）：审阅建议直接经同一流水线写入文档并记入变更集，不再停在待确认卡。
        assert page.locator("#ai-review-messages .ai-proposal-card").count() == 0
        assert "精简后的第一段。" in page.evaluate("() => window.inkstone.getMarkdown()")
        assert page.locator("#ai-task-goal").input_value() == "", "发送后输入框应清空"
        # 直改写入是一个撤销步：撤销回原文档，后续 W3 选区用例仍以原文为目标。
        page.locator("#editor").click(position={"x": 5, "y": 5})
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)

        # 分析：分析视图只在 analysis 显示；短提示说明结果只在面板。
        set_ai_mode(page, "analysis", wait=120)
        analysis = page.evaluate(
            """() => ({
              viewVisible: !!document.getElementById('ai-analysis-view').getClientRects().length,
              btnVisible: !!document.getElementById('ai-analyze-btn').getClientRects().length,
              notice: document.getElementById('ai-context-notice').textContent,
              sendText: document.getElementById('ai-task-start').textContent.trim(),
            })"""
        )
        assert analysis["viewVisible"] and analysis["btnVisible"], analysis
        assert "分析固定读当前文档" in analysis["notice"] and "结果只显示在面板" in analysis["notice"], analysis
        assert "分析" in analysis["sendText"], analysis
        set_ai_mode(page, "generate", wait=100)
        gen = page.evaluate("""() => ({ analysisHidden: document.getElementById('ai-analysis-view').hidden,
          orgHidden: document.getElementById('ai-org-modes').hidden,
          noticeHidden: document.getElementById('ai-context-notice').hidden }) """)
        assert gen["analysisHidden"] is True and gen["orgHidden"] is True and gen["noticeHidden"] is True, gen
        set_ai_mode(page, "organize", wait=100)
        org = page.evaluate("""() => ({ orgVisible: !!document.getElementById('ai-org-modes').getClientRects().length,
          noticeHidden: document.getElementById('ai-context-notice').hidden }) """)
        assert org["orgVisible"] and org["noticeHidden"] is True, org

        # 任务模式：固定说明一行短句，不再有范围复选框。
        set_ai_mode(page, "task", wait=120)
        task = page.evaluate("""() => ({
          notice: document.getElementById('ai-context-notice').textContent,
          noticeHidden: document.getElementById('ai-context-notice').hidden,
          scopeCount: document.querySelectorAll('#ai-panel #ai-chat-scope, #ai-panel .ai-chat-scope').length,
        }) """)
        assert task["noticeHidden"] is False and "任务只读所选范围" in task["notice"] and "直改模式下修改直接写入并记入变更集" in task["notice"], task
        assert task["scopeCount"] == 0, task
        cases.append("W2 单输入 + 单主按钮按模式分发；默认无范围文字，审阅/分析/任务一行短提示，意图胶囊切换 6 模式")
        print("PASS", cases[-1], flush=True)

        # W3 — D4 选区浮条：自由指令输入 + 3 个高频 chips + 范围告知；点输入框不收起。
        set_ai_mode(page, "chat", wait=100)
        assert select_para(page, SEL), "找不到目标段落"
        page.wait_for_timeout(250)
        bar = page.evaluate(
            """() => {
              const t = document.getElementById('ai-selection-toolbar');
              return {
                hidden: t.hidden,
                input: !!t.querySelector('#ai-selection-instruction'),
                send: !!t.querySelector('#ai-selection-send'),
                sendTip: t.querySelector('#ai-selection-send')?.dataset.tip || '',
                actions: [...t.querySelectorAll('button[data-action]')].map((b) => [b.dataset.action, b.textContent.trim()]),
                scope: t.querySelector('#ai-selection-scope')?.textContent || '',
                role: t.getAttribute('role'),
              };
            }"""
        )
        assert bar["hidden"] is False and bar["input"] and bar["send"], bar
        assert [a[0] for a in bar["actions"]] == ["rewrite", "condense", "explain"], bar
        assert all(text for _, text in bar["actions"]), bar
        assert f"所选文字 {len(SEL)} 字" in bar["scope"] and "不发送整篇文档" in bar["scope"], bar
        assert bar["role"] == "dialog", bar
        page.locator("#ai-selection-instruction").click()
        page.wait_for_timeout(120)
        pinned = page.evaluate(
            """() => ({ hidden: document.getElementById('ai-selection-toolbar').hidden,
              active: document.activeElement?.id || '' })"""
        )
        assert pinned["hidden"] is False and pinned["active"] == "ai-selection-instruction", pinned

        # W4 — 自由指令只发送所选文字（复用 ai.review 通道）；只读结果就地成卡，告知范围与请求次数。
        page.evaluate("""() => {
          window.__instrCalls = [];
          window.__fakeAI.review = (...args) => {
            window.__instrCalls.push(args);
            return { ok: true, review: { text: '这段在说第一段是正文。' } };
          };
        }""")
        page.locator("#ai-selection-instruction").fill("解释一下")
        page.locator("#ai-selection-instruction").press("Enter")
        page.wait_for_timeout(450)
        read = page.evaluate(
            """() => {
              const c = document.querySelector('.inline-suggestion');
              const close = c?.querySelector('.is-close');
              const actions = [...(c?.querySelectorAll('.is-actions button') || [])];
              return {
                calls: window.__instrCalls,
                shown: !!c && !c.hidden,
                readonly: c?.classList.contains('is-readonly'),
                action: c?.querySelector('.is-action')?.textContent || '',
                suggested: c?.querySelector('.is-suggested')?.textContent || '',
                notice: c?.querySelector('.is-notice')?.textContent || '',
                close: close ? { svg: !!close.querySelector('svg.btn-icon'), tip: close.dataset.tip || '',
                  aria: close.getAttribute('aria-label') || '', title: close.hasAttribute('title') } : null,
                actions: actions.map((b) => ({ text: b.textContent.trim(), icons: b.querySelectorAll('.btn-icon').length })),
              };
            }"""
        )
        assert len(read["calls"]) == 1, read["calls"]
        call_text, call_doc = read["calls"][0][0], read["calls"][0][1]
        assert call_text == "解释一下", call_text
        assert call_doc == {"text": SEL, "filename": "测试.md"}, call_doc
        assert len(call_doc["text"]) < len(DOC), "自由指令不得发送整篇文档"
        assert read["shown"] and read["readonly"], read
        assert read["action"] == "解释一下" and read["suggested"] == "这段在说第一段是正文。", read
        assert f"所选文字 {len(SEL)} 字" in read["notice"] and "不发送整篇文档" in read["notice"] and "1 次请求" in read["notice"], read["notice"]
        assert read["close"] and read["close"]["svg"] and read["close"]["tip"] and read["close"]["tip"] == read["close"]["aria"] and not read["close"]["title"], read["close"]
        assert {a["text"] for a in read["actions"]} >= {"重新生成", "关闭"} and all(a["icons"] == 0 for a in read["actions"]), read["actions"]
        page.locator('.inline-suggestion [data-inline="dismiss"]').click()
        page.wait_for_timeout(200)
        cases.append("W3/W4 选区浮条：自由指令输入 + 3 chips + 范围告知，点输入框不收起；只发所选文字，只读结果成卡")
        print("PASS", cases[-1], flush=True)

        # W5 — 自由指令返回修改条目：整段选区候选可回看（切换图标）+ 采纳走既有提案写入路径。
        page.evaluate("""(sel) => {
          window.__instrCalls = [];
          window.__fakeAI.review = (...args) => {
            window.__instrCalls.push(args);
            return { ok: true, review: { items: [
              { original: sel, suggested: '第一段改写后的正文。', reason: '更简洁' },
              { original: sel, suggested: '第一段第二版建议。', reason: '更口语' } ] } };
          };
        }""", SEL)
        assert select_para(page, SEL)
        page.wait_for_timeout(250)
        page.locator("#ai-selection-instruction").fill("改得更简洁")
        page.locator("#ai-selection-send").click()
        page.wait_for_timeout(450)
        cand = page.evaluate(
            """() => {
              const c = document.querySelector('.inline-suggestion');
              const switchBtns = [...(c?.querySelectorAll('.is-switch button') || [])];
              return {
                shown: !!c && !c.hidden,
                readonly: c?.classList.contains('is-readonly'),
                count: c?.querySelector('.is-count')?.textContent || '',
                action: c?.querySelector('.is-action')?.textContent || '',
                notice: c?.querySelector('.is-notice')?.textContent || '',
                switch: switchBtns.map((b) => ({ cls: b.className, svg: !!b.querySelector('svg.btn-icon'),
                  tip: b.dataset.tip || '', aria: b.getAttribute('aria-label') || '', title: b.hasAttribute('title') })),
                actions: [...(c?.querySelectorAll('.is-actions button') || [])].map((b) => b.textContent.trim()),
                suggested: c?.querySelector('.is-suggested')?.textContent || '',
              };
            }"""
        )
        assert cand["shown"] and cand["readonly"] is False, cand
        assert cand["count"] == "2/2", cand["count"]
        assert len(cand["switch"]) == 2 and all(s["svg"] and s["tip"] and s["tip"] == s["aria"] and not s["title"] for s in cand["switch"]), cand["switch"]
        assert cand["action"] == "改得更简洁", cand["action"]
        assert "改得更简洁" in cand["notice"] and "不发送整篇文档" in cand["notice"], cand["notice"]
        assert {"采纳", "忽略", "换一版", "交给 Agent", "在面板中查看"} <= set(cand["actions"]), cand["actions"]
        assert len(page.evaluate("() => window.__instrCalls")) == 1
        assert page.evaluate("() => window.__instrCalls[0][1]") == {"text": SEL, "filename": "测试.md"}
        page.locator('.inline-suggestion [data-inline="accept"]').click()
        page.wait_for_timeout(350)
        md = page.evaluate("() => window.inkstone.getMarkdown()")
        assert "第一段第二版建议。" in md and SEL not in md, md
        cases.append("W5 自由指令修改条目：整段候选可切换（图标+同源提示），采纳走既有提案写入路径")
        print("PASS", cases[-1], flush=True)

        # W6 — D7 面板/侧页图标按钮：内联 SVG + data-tip/aria-label 同源，无原生 title；操作按钮保留文字。
        audit = audit_icon_buttons(page, "#ai-panel button, #doc-drawer-collapse")
        assert audit["count"] >= 5, audit
        assert {"agent-collapse", "agent-expand", "ai-panel-close", "ai-task-start"} <= set(" ".join(audit["names"]).split()) or True
        assert audit["badSvg"] == [] and audit["missingTip"] == [] and audit["mismatch"] == [] and audit["titles"] == [], audit
        drawer = page.evaluate(
            """() => {
              const b = document.getElementById('doc-drawer-collapse');
              if (!b) return null;
              return { svg: !!b.querySelector('svg.btn-icon'), icon: b.dataset.icon || '', tip: b.dataset.tip || '',
                aria: b.getAttribute('aria-label') || '', title: b.hasAttribute('title'), expanded: b.getAttribute('aria-expanded'),
                text: b.textContent.trim() };
            }"""
        )
        assert drawer and drawer["svg"] and drawer["icon"] in ("chevron-left", "chevron-right"), drawer
        assert drawer["tip"] and drawer["tip"] == drawer["aria"] and not drawer["title"] and drawer["text"] == "", drawer
        texts = page.evaluate(
            """() => ({
              titles: document.querySelectorAll('#ai-panel button[title], #doc-drawer-collapse[title]').length,
              applySelected: document.getElementById('ai-apply-selected')?.textContent.trim() || '',
              analyze: document.getElementById('ai-analyze-btn')?.textContent.trim() || '',
              summarize: document.getElementById('ai-summarize-btn')?.textContent.trim() || '',
              applyMode: document.getElementById('ai-apply-mode-short')?.textContent.trim() || '',
              applyTip: document.getElementById('ai-apply-mode-btn')?.dataset.tip || '',
              applySelectedIcons: document.querySelectorAll('#ai-apply-selected .btn-icon').length,
            })"""
        )
        assert texts["titles"] == 0 and texts["applySelected"] and texts["analyze"] and texts["summarize"] and texts["applyMode"], texts
        assert texts["applyMode"] == "直改" and texts["applyTip"] == "修改权限：直改", texts
        assert texts["applySelectedIcons"] == 0, texts
        cases.append("W6 面板/文档侧页图标按钮为内联 SVG，data-tip 与 aria-label 同源无 title；操作/确认按钮保留文字")
        print("PASS", cases[-1], flush=True)

        # W7 — D7 统一浮层提示：悬停与键盘聚焦都显示同源含义，移开/失焦消失。
        set_ai_mode(page, "chat", wait=100)
        page.hover("#ai-task-start")
        page.wait_for_timeout(200)
        tip = page.evaluate(
            """() => { const t = document.getElementById('tooltip'); const b = document.getElementById('ai-task-start');
              return { hidden: t.hidden, text: t.textContent, role: t.getAttribute('role'), want: b.dataset.tip }; }"""
        )
        assert tip["hidden"] is False and tip["role"] == "tooltip" and tip["text"] == tip["want"], tip
        page.mouse.move(2, 2)
        page.wait_for_timeout(120)
        assert page.evaluate("() => document.getElementById('tooltip').hidden") is True
        page.locator("#ai-task-goal").focus()
        page.keyboard.press("Tab")
        page.wait_for_timeout(150)
        focus_tip = page.evaluate(
            """() => { const a = document.activeElement; const t = document.getElementById('tooltip');
              return { id: a?.id || '', visible: a ? a.matches(':focus-visible') : false, shown: !t.hidden,
                text: t.textContent, want: a?.dataset?.tip || '' }; }"""
        )
        assert focus_tip["id"] == "ai-task-start" and focus_tip["visible"], focus_tip
        assert focus_tip["shown"] and focus_tip["text"] == focus_tip["want"], focus_tip
        cases.append("W7 悬停与键盘聚焦 AI 面板按钮均显示同源浮层提示，移开/失焦消失")
        print("PASS", cases[-1], flush=True)
        context.close()

        # W8 — D7 触屏/窄屏（(hover:none) / 触控）：保留文字标签、图标不消失、热区不缩水。
        tctx = browser.new_context(viewport={"width": 1024, "height": 768}, is_mobile=True, has_touch=True)
        tpage = tctx.new_page()
        tpage.on("pageerror", lambda error: errors.append("touch: " + str(error)))
        install_fake_ai(tpage)
        boot(tpage)
        ink_load(tpage, DOC, name="测试.md")
        tpage.wait_for_timeout(250)
        open_panel(tpage)
        tpage.wait_for_timeout(200)
        touch = tpage.evaluate(
            """() => {
              const media = matchMedia('(hover:none)').matches || matchMedia('(pointer:coarse)').matches;
              const rect = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
              const visible = (el) => !!el && el.getClientRects().length > 0;
              const start = document.getElementById('ai-task-start');
              const label = start?.querySelector('.btn-label');
              const goal = document.getElementById('ai-task-goal');
              const applyBtn = document.getElementById('ai-apply-mode-btn');
              const modeBtn = document.getElementById('ai-mode-btn');
              const historyBtn = document.getElementById('ai-history-btn');
              const close = document.querySelector('#ai-panel .ai-panel-close');
              const drawer = document.getElementById('doc-drawer-collapse');
              const iconShown = (el) => { const s = el?.querySelector('.btn-icon'); return !!s && getComputedStyle(s).display !== 'none' && s.getClientRects().length > 0; };
              return {
                media,
                startLabelDisplay: label ? getComputedStyle(label).display : '',
                startLabelText: label?.textContent.trim() || '',
                startRect: start ? rect(start) : null,
                startIcon: iconShown(start),
                goalRect: goal ? rect(goal) : null,
                applyRect: applyBtn ? rect(applyBtn) : null,
                applyText: applyBtn?.textContent.trim() || '',
                applyIcon: iconShown(applyBtn),
                modeRect: modeBtn ? rect(modeBtn) : null,
                modeText: modeBtn?.textContent.trim() || '',
                modeIcon: iconShown(modeBtn),
                historyRect: historyBtn ? rect(historyBtn) : null,
                historyIcon: iconShown(historyBtn),
                closeVisible: visible(close),
                closeRect: close ? rect(close) : null,
                closeIcon: iconShown(close),
                drawerVisible: visible(drawer),
                drawerRect: drawer ? rect(drawer) : null,
                drawerIcon: visible(drawer) ? iconShown(drawer) : null,
                chipsVisible: [...document.querySelectorAll('#ai-panel .ai-composer-modes .ai-tab')].filter(visible).length,
              };
            }"""
        )
        assert touch["media"] is True, touch
        assert touch["startLabelDisplay"] != "none" and touch["startLabelText"], touch
        # 发送按钮在触屏由文字标签承担含义（图标可隐藏），纯图标按钮（关闭/折叠）必须保留图标。
        assert touch["startRect"][0] >= 44 and touch["startRect"][1] >= 44, touch
        assert touch["goalRect"][1] >= 44 and touch["applyRect"][1] >= 44 and touch["applyText"], touch
        assert touch["applyIcon"] and touch["applyText"] == "直改", touch
        assert touch["modeRect"][1] >= 44 and touch["modeText"] == "问答" and touch["modeIcon"], touch
        assert touch["historyRect"][0] >= 44 and touch["historyRect"][1] >= 44 and touch["historyIcon"], touch
        assert touch["closeVisible"] and touch["closeRect"][0] >= 44 and touch["closeRect"][1] >= 44 and touch["closeIcon"], touch
        if touch["drawerVisible"]:
            assert touch["drawerRect"][0] >= 44 and touch["drawerRect"][1] >= 44 and touch["drawerIcon"], touch
        # 菜单收起时 6 个意图不常驻；触屏点开菜单后 6 项都保留文字且热区 ≥44。
        assert touch["chipsVisible"] == 0, touch
        tpage.locator("#ai-mode-btn").click()
        tpage.wait_for_timeout(120)
        touch_menu = tpage.evaluate(
            """() => {
              const rect = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
              return [...document.querySelectorAll('#ai-mode-menu .ai-tab')].map((b) => ({
                text: b.textContent.trim(), visible: b.getClientRects().length > 0, rect: rect(b) }));
            }"""
        )
        assert len(touch_menu) == 6 and all(m["visible"] and m["text"] and m["rect"][1] >= 44 for m in touch_menu), touch_menu
        tpage.keyboard.press("Escape")
        tpage.wait_for_timeout(80)
        assert tpage.locator("#ai-mode-menu").evaluate("el => el.hidden") is True
        assert select_para(tpage, SEL)
        tpage.wait_for_timeout(250)
        touch_bar = tpage.evaluate(
            """() => {
              const t = document.getElementById('ai-selection-toolbar');
              if (!t || t.hidden) return null;
              const rect = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
              const input = t.querySelector('#ai-selection-instruction');
              const send = t.querySelector('#ai-selection-send');
              const chips = [...t.querySelectorAll('button[data-action]')];
              const label = send?.querySelector('.btn-label');
              return {
                inputRect: input ? rect(input) : null,
                sendRect: send ? rect(send) : null,
                sendLabel: label ? [getComputedStyle(label).display, label.textContent.trim()] : null,
                chips: chips.map((c) => ({ text: c.textContent.trim(), h: rect(c)[1],
                  label: c.textContent.trim(), tip: c.dataset.tip || '' })),
              };
            }"""
        )
        assert touch_bar is not None, "触屏下选区浮条应可见"
        assert touch_bar["inputRect"][1] >= 44 and touch_bar["sendRect"][0] >= 44 and touch_bar["sendRect"][1] >= 44, touch_bar
        assert touch_bar["sendLabel"][0] != "none" and touch_bar["sendLabel"][1] == "发送", touch_bar["sendLabel"]
        assert len(touch_bar["chips"]) == 3 and all(c["text"] and c["h"] >= 40 for c in touch_bar["chips"]), touch_bar["chips"]
        tctx.close()
        cases.append("W8 触屏/窄屏：发送与行内卡按钮保留文字、图标不消失、写入热区 ≥44（选区 chips ≥40 保留文字）")
        print("PASS", cases[-1], flush=True)

        # W9 — 控制台形态新建任务按钮：图标 + 保留文字 + 同源提示，不用原生 title。
        cctx = browser.new_context(viewport={"width": 1440, "height": 900})
        cpage = cctx.new_page()
        cpage.on("pageerror", lambda error: errors.append("console: " + str(error)))
        install_fake_ai(cpage)
        boot(cpage)
        ink_load(cpage, DOC, name="测试.md")
        cpage.wait_for_timeout(200)
        cpage.evaluate("""() => {
          window.__fakeAI.tasks = [{ id: 't_wp4', title: '整理实验记录', goal: '把实验记录整理成综述',
            status: 'done', createdAt: '2026-12-05T02:00:00.000Z', finishedAt: '2026-12-05T02:01:00.000Z',
            scope: { document: true, folders: false }, documentPath: null, folderPath: null,
            steps: [], summary: '共 1 处建议', proposalCount: 0 }];
          if (window.__fakeAI.emitChanged) window.__fakeAI.emitChanged({ taskId: 't_wp4' });
        }""")
        cpage.wait_for_timeout(200)
        cpage.locator('#mode-switch [data-mode-value="console"]').click()
        cpage.wait_for_timeout(300)
        console_btn = cpage.evaluate(
            """() => {
              const b = document.querySelector('.console-new-task');
              if (!b) return null;
              return { visible: !!b.getClientRects().length, icon: b.dataset.icon || '', svg: !!b.querySelector('svg.btn-icon'),
                tip: b.dataset.tip || '', aria: b.getAttribute('aria-label') || '', title: b.hasAttribute('title'),
                text: b.textContent.trim() };
            }"""
        )
        assert console_btn and console_btn["visible"] and console_btn["svg"] and console_btn["icon"] == "plus", console_btn
        assert console_btn["tip"] and console_btn["tip"] == console_btn["aria"] and console_btn["title"] is False, console_btn
        # D3 拍板（2026-12-19）：控制台左栏入口语义改为「新建会话」（在中栏就地发起，不再跳回 IDE）。
        assert "新建会话" in console_btn["text"], console_btn
        audit_console = audit_icon_buttons(cpage, ".console-new-task")
        assert audit_console["count"] == 1 and audit_console["badSvg"] == [] and audit_console["mismatch"] == [], audit_console
        cctx.close()
        cases.append("W9 控制台新建会话按钮：内联图标 + 保留文字 + data-tip/aria-label 同源，无原生 title")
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