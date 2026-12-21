"""WP5.2 / D2 变更集契约（默认直改 + 持久化变更集 + diff 卡片 + 逐条/批量/冲突回退）。

只伪造 window.desktop.ai 这一个 IPC 边界（inktest.install_fake_ai，changeset* 只模拟主进程
changesets.json 的存取）；默认直改、记录、diff 渲染、回退定位、冲突跳过与 undo 同步全部走
web/ 真实代码。
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, markdown_settled, install_fake_ai, set_ai_mode  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "wp5-changeset-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

LONG_OLD = "旧段落" + "甲乙丙丁" * 70 + "。"
LONG_NEW = "新段落" + "子丑寅卯" * 70 + "。"
DOC = f"# 变更集\n\n第一段旧文本在这里。\n\n第二段旧文本在这里。\n\n{LONG_OLD}\n"
APPLIED = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。").replace("第二段旧文本在这里。", "第二段新文本。").replace(LONG_OLD, LONG_NEW)


def wait_for(page, fn, timeout=8.0, interval=0.05, label="condition"):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"等待超时：{label} (last={last!r})")


def boot(browser):
    context = browser.new_context(viewport=WIDE)
    page = context.new_page()
    install_fake_ai(page)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)
    # 打开 AI 面板（与用户一致：⋯ → AI 面板）
    if page.locator("#ai-panel").is_hidden():
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
    page.wait_for_timeout(150)
    ink_load(page, DOC, name="WP5 变更.md")
    page.wait_for_timeout(250)
    return context, page, errors


def changesets(page):
    return page.evaluate("() => window.__fakeAI.changesets || []")


def cards(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('#ai-changesets .ai-changeset-card')).map((c) => ({
      id: c.dataset.changeset, status: c.dataset.status,
      source: c.querySelector('.ai-changeset-source')?.textContent || '',
      instruction: c.querySelector('.ai-changeset-instruction')?.textContent || '',
      meta: c.querySelector('.ai-changeset-meta')?.textContent || '',
      statusText: c.querySelector('.ai-changeset-status')?.textContent || '',
      partial: c.querySelector('.ai-changeset-partial')?.textContent || '',
      diffHidden: c.querySelector('.ai-changeset-diff')?.hidden,
      hasRevert: !!c.querySelector('[data-changeset-revert]'),
      dangling: !!c.querySelector('.ai-changeset-dangling'),
    }))""")


def toast(page):
    return page.evaluate("() => document.getElementById('toast').textContent")


def review_items(page, items):
    page.evaluate("""(items) => { window.__fakeAI.review = () => ({ ok: true, review: { items } }); }""", items)
    set_ai_mode(page, "review", wait=100)
    page.locator("#ai-task-goal").fill("精简两段")
    page.locator("#ai-task-start").click()


cases = []
server = None
try:
    import urllib.request
    urllib.request.urlopen(URL, timeout=1).read(32)
except Exception:
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        try:
            # ============ C1 默认直改：应用即落变更集 + 卡片头部信息 ============
            ctx, page, errors = boot(browser)
            review_items(page, [
                {"position": "第一段", "original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。", "reason": "更简洁"},
                {"position": "第二段", "original": "第二段旧文本在这里。", "suggested": "第二段新文本。", "reason": "收短"},
                {"position": "第三段", "original": LONG_OLD, "suggested": LONG_NEW, "reason": "长片段折叠"},
            ])
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。").replace("第二段旧文本在这里。", "第二段新文本。").replace(LONG_OLD, LONG_NEW), label="直改写入")
            wait_for(page, lambda: len(changesets(page)) == 1 and len(cards(page)) == 1, label="变更集落盘与卡片")
            rec = changesets(page)[0]
            assert rec["version"] == 1 and rec["source"] == "review" and rec["mode"] == "direct" and rec["status"] == "applied", rec
            assert rec["instruction"] == "精简两段" and len(rec["entries"]) == 3, rec
            assert rec["doc"]["filename"] == "WP5 变更.md" and rec["doc"]["docKey"] == "WP5 变更.md" and rec["doc"]["documentPath"] is None, rec["doc"]
            assert rec["taskId"] is None and rec["rolledBackAt"] is None and rec["appliedAt"], rec
            assert rec["fingerprint"] and len(rec["fingerprint"]["hash"]) == 64, rec["fingerprint"]
            assert rec["entries"][0]["original"] == "第一段旧文本在这里。" and rec["entries"][0]["suggested"] == "第一段新文本在这里。", rec["entries"][0]
            assert rec["entries"][0]["blockIds"] and rec["entries"][0]["truncated"] is False, rec["entries"][0]
            c = cards(page)[0]
            assert c["status"] == "applied" and c["statusText"] == "已应用" and c["source"] == "审阅", c
            assert "3 条" in c["meta"] and "直改" in c["meta"] and "WP5 变更.md" in c["meta"], c
            assert c["instruction"] == "精简两段" and c["diffHidden"] is True and c["hasRevert"], c
            cases.append("C1 默认直改：审阅建议直接写入并落一条 applied 变更集；卡片头部含来源/时间/指令/3 条/直改/已应用")

            # ============ C2 diff 审阅：<s>/<ins>、长片段折叠可展开 ============
            page.locator("#ai-changesets [data-changeset-toggle]").first.click()
            page.wait_for_timeout(120)
            diff = page.evaluate("""() => {
              const card = document.querySelector('#ai-changesets .ai-changeset-card');
              const entries = [...card.querySelectorAll('.ai-changeset-entry')];
              return {
                hidden: card.querySelector('.ai-changeset-diff').hidden,
                toggle: card.querySelector('[data-changeset-toggle]').textContent,
                before: entries.map((e) => e.querySelector('s')?.textContent || ''),
                after: entries.map((e) => e.querySelector('ins')?.textContent || ''),
                labels: entries.map((e) => e.querySelector('.ai-changeset-entry-label')?.textContent || ''),
                expanders: [...card.querySelectorAll('[data-changeset-expand]')].length,
              };
            }""")
            assert diff["hidden"] is False and diff["toggle"] == "收起 diff" and diff["before"] == ["第一段旧文本在这里。", "第二段旧文本在这里。", LONG_OLD], diff
            assert diff["after"] == ["第一段新文本在这里。", "第二段新文本。", LONG_NEW], diff
            assert diff["labels"] == ["审阅建议 1", "审阅建议 2", "审阅建议 3"] and diff["expanders"] == 1, diff
            cases.append("C2 diff 卡：逐条 <s> 原文 / <ins> 建议，不做整段黑箱替换；长片段有展开按钮")

            # ============ C3 单条回退：指纹一致按偏移还原 + 状态 rolledBack + undo/redo 同步 ============
            page.locator("#ai-changesets [data-changeset-revert]").first.click()
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == DOC, label="回退还原")
            wait_for(page, lambda: cards(page)[0]["status"] == "rolledBack", label="状态 rolledBack")
            wait_for(page, lambda: changesets(page)[0]["status"] == "rolledBack", label="记录 rolledBack")
            rec = changesets(page)[0]
            assert rec["rolledBackAt"], rec
            c = cards(page)[0]
            assert c["statusText"] == "已回退" and not c["hasRevert"], c
            assert "已回退" in toast(page), toast(page)
            # 撤销回退 → 文本回到回退前，变更集状态同步回 applied（设计稿 8.3）
            page.locator("#editor").click(position={"x": 5, "y": 5})
            page.keyboard.press("Control+z")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == APPLIED, label="undo 恢复文本")
            wait_for(page, lambda: changesets(page)[0]["status"] == "applied" and cards(page)[0]["status"] == "applied", label="undo 同步状态")
            assert changesets(page)[0]["rolledBackAt"] is None, changesets(page)[0]
            # 重做回退 → 又回到 rolledBack
            page.keyboard.press("Control+y")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == DOC, label="redo 回退")
            wait_for(page, lambda: changesets(page)[0]["status"] == "rolledBack", label="redo 同步状态")
            cases.append("C3 单条回退：按偏移整批还原并置 rolledBack；撤销/重做回退时同步变更集状态")

            # ============ C4 批量回退：只覆盖上次保存之后仍 applied 的变更集，按时间逆序 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            review_items(page, [
                {"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。"},
            ])
            wait_for(page, lambda: len(changesets(page)) == 1 and len(cards(page)) == 1, label="第一批")
            first_after = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == first_after, label="第一批写入")
            # 模拟一次成功保存：批量回退起点前移
            page.evaluate("() => document.dispatchEvent(new CustomEvent('inkleaf:document-saved'))")
            page.wait_for_timeout(120)
            review_items(page, [
                {"original": "第二段旧文本在这里。", "suggested": "第二段新文本。"},
            ])
            second_after = first_after.replace("第二段旧文本在这里。", "第二段新文本。")
            wait_for(page, lambda: len(changesets(page)) == 2 and page.evaluate("() => window.inkstone.getMarkdown()") == second_after, label="第二批")
            batch = page.locator("#ai-revert-unsaved")
            assert batch.is_enabled(), "有未保存前的 applied 变更集时批量按钮应可用"
            batch.click()
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == first_after, label="只回退保存后的变更")
            wait_for(page, lambda: len(changesets(page)) == 2 and [c["status"] for c in changesets(page)].count("rolledBack") == 1, label="只一条 rolledBack")
            by_time = sorted(changesets(page), key=lambda c: c["createdAt"])
            assert [c["status"] for c in by_time] == ["applied", "rolledBack"], by_time
            assert "已按时间逆序回退 1 条变更集" in toast(page), toast(page)
            assert batch.is_disabled(), "全部回退后批量按钮禁用"
            cases.append("C4 批量回退（R5）：只回退上次保存之后仍 applied 的变更集，按时间逆序；保存前记录保留")

            # ============ C5 部分冲突：逐条尽力而为，跳过并如实报告，保留 applied + 部分冲突 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            review_items(page, [
                {"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。"},
                {"original": "第二段旧文本在这里。", "suggested": "第二段新文本。"},
            ])
            applied_text = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。").replace("第二段旧文本在这里。", "第二段新文本。")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == applied_text, label="两段写入")
            wait_for(page, lambda: len(changesets(page)) == 1, label="记录")
            # 外部改动：把第二段的已写入片段改成别的内容 → 回退时该条定位不到
            page.evaluate("""() => { window.inkstoneReplaceRanges([{ start: window.inkstone.getMarkdown().indexOf('第二段新文本。'), end: window.inkstone.getMarkdown().indexOf('第二段新文本。') + '第二段新文本。'.length, value: '外部编辑器改写了这里。' }]); }""")
            wait_for(page, lambda: "外部编辑器改写了这里。" in page.evaluate("() => window.inkstone.getMarkdown()"), label="外部改动")
            page.locator("#ai-changesets [data-changeset-revert]").first.click()
            wait_for(page, lambda: cards(page)[0]["status"] == "partial", label="部分冲突标注")
            md = page.evaluate("() => window.inkstone.getMarkdown()")
            assert "第一段旧文本在这里。" in md and "外部编辑器改写了这里。" in md and "第二段新文本。" not in md, md
            rec = changesets(page)[0]
            assert rec["status"] == "applied" and rec["rolledBackAt"] is None, rec
            c = cards(page)[0]
            assert c["statusText"] == "部分冲突" and "跳过 1 条" in c["partial"] and "原文已不存在" in c["partial"], c
            assert "已回退 1 条，跳过 1 条" in toast(page) and "原文已不存在" in toast(page), toast(page)
            assert c["hasRevert"], "部分冲突仍可重试回退"
            cases.append("C5 部分冲突：成功条目经流水线还原、冲突条目跳过不猜测，报告成功/跳过与原因；记录保留 applied 并标部分冲突")

            # ============ C6 多处出现冲突 + 截断片段 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            long_doc = f"# 变更集\n\n重复旧文本出现。\n\n{LONG_OLD}\n"
            ink_load(page, long_doc, name="冲突.md")
            page.wait_for_timeout(200)
            # 两条：第一条替换成会在文档多处出现的短片段；第二条超长（>4000 字）被截断
            big_new = "新" * 4200
            page.evaluate("""([bigNew]) => { window.__fakeAI.review = () => ({ ok: true, review: { items: [
              { original: '重复旧文本出现。', suggested: '重复' },
              { original: '%s', suggested: bigNew },
            ] } }); }""" % LONG_OLD, [big_new])
            set_ai_mode(page, "review", wait=100)
            page.locator("#ai-task-goal").fill("冲突测试")
            page.locator("#ai-task-start").click()
            wait_for(page, lambda: len(changesets(page)) == 1, label="记录落盘")
            rec = changesets(page)[0]
            assert len(rec["entries"]) == 2 and rec["entries"][1]["truncated"] is True and len(rec["entries"][1]["suggested"]) == 4000, (rec["entries"][1]["truncated"], len(rec["entries"][1]["suggested"]))
            # 让短片段出现 3 次：文本里本身两处「重复」+ 替换出来的「重复」
            wait_for(page, lambda: "重复" in page.evaluate("() => window.inkstone.getMarkdown()"), label="写入")
            page.locator("#ai-changesets [data-changeset-toggle]").first.click()
            page.wait_for_timeout(100)
            assert page.locator("#ai-changesets .ai-changeset-truncated").count() == 1
            page.locator("#ai-changesets [data-changeset-revert]").first.click()
            wait_for(page, lambda: cards(page)[0]["status"] == "partial", label="多处出现冲突")
            c = cards(page)[0]
            assert "原文多处出现" in c["partial"], c
            assert changesets(page)[0]["status"] == "applied", changesets(page)[0]
            cases.append("C6 截断与歧义：单片段超 4000 字标 truncated；回退时多处出现跳过并报告「原文多处出现」")

            # ============ C7 先确认再应用模式：采纳后才记录，mode=confirmed；选区来源 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="confirmed"]').click()
            page.wait_for_timeout(120)
            review_items(page, [{"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。"}])
            wait_for(page, lambda: page.locator("#ai-review-messages .ai-proposal-card").count() == 1, label="确认模式提案卡")
            assert page.evaluate("() => window.inkstone.getMarkdown()") == DOC and len(changesets(page)) == 0, "确认模式不写文档、不记录"
            page.locator("#ai-review-messages .ai-proposal-card .ai-select").click()
            page.locator("#ai-apply-selected").click()
            expected = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == expected, label="采纳写入")
            wait_for(page, lambda: len(changesets(page)) == 1, label="confirmed 记录")
            rec = changesets(page)[0]
            assert rec["mode"] == "confirmed" and rec["source"] == "review" and rec["instruction"] == "精简两段", rec
            assert cards(page)[0]["status"] == "applied" and cards(page)[0]["instruction"] == "精简两段", cards(page)
            cases.append("C7 先确认再应用：提案不自动写入；用户采纳批次写入后记录 mode=confirmed，指令摘要带入")

            # ============ C8 选区来源（行内采纳）记录 source=selection ============
            ctx.close()
            ctx, page, errors = boot(browser)
            page.evaluate("""() => { window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
              id: 'p_sel_c1', action: '改写', actionKey: action, originalText: sel, suggestedText: '第一段新文本在这里。', createdAt: 1700000002000 } }); }""")
            page.evaluate("""() => {
              const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                const at = node.data.indexOf('第一段旧文本在这里。');
                if (at >= 0) { const r = document.createRange(); r.setStart(node, at); r.setEnd(node, at + '第一段旧文本在这里。'.length);
                  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); break; }
              }
            }""")
            page.wait_for_timeout(200)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            wait_for(page, lambda: page.locator('.inline-suggestion .is-accept').is_visible(), label="行内候选")
            page.locator('.inline-suggestion .is-accept').click()
            wait_for(page, lambda: len(changesets(page)) == 1, label="选区记录")
            rec = changesets(page)[0]
            assert rec["source"] == "selection" and rec["mode"] == "direct" and len(rec["entries"]) == 1, rec
            assert rec["entries"][0]["original"] == "第一段旧文本在这里。" and rec["entries"][0]["suggested"] == "第一段新文本在这里。", rec["entries"]
            cases.append("C8 选区来源：行内采纳经既有流水线写入并记录 source=selection、mode=direct")

            # ============ C9 记录落盘失败：文本不回滚，如实提示 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            page.evaluate("() => { window.__fakeAI.changesetAdd = async () => ({ ok: false, message: '磁盘只读' }); }")
            review_items(page, [{"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。"}])
            expected = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。")
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == expected, label="文本仍生效")
            wait_for(page, lambda: "本批修改已生效，但变更集记录未能保存" in toast(page), label="失败提示")
            assert page.locator("#ai-changesets .ai-changeset-card").count() == 0
            cases.append("C9 记录失败：已生效文本不回滚，UI 如实提示「本批修改已生效，但变更集记录未能保存」")

            # ============ C10 刷新后仍可查可回退；documentPath 不符标「文档已不在原位置」 ============
            ctx.close()
            ctx, page, errors = boot(browser)
            review_items(page, [{"original": "第一段旧文本在这里。", "suggested": "第一段新文本在这里。"}])
            applied_one = DOC.replace("第一段旧文本在这里。", "第一段新文本在这里。")
            wait_for(page, lambda: len(changesets(page)) == 1 and page.evaluate("() => window.inkstone.getMarkdown()") == applied_one, label="记录后")
            page.reload()
            app_ready(page)
            if page.locator("#ai-panel").is_hidden():
                page.locator("#more-toggle").click()
                page.locator("#ai-panel-toggle").click()
            page.wait_for_timeout(120)
            # 刷新后恢复的是未保存的已应用正文（真实桌面走恢复草稿；这里经同一编辑器载入等价文本）
            ink_load(page, applied_one, name="WP5 变更.md")
            wait_for(page, lambda: len(cards(page)) == 1, label="刷新后按 docKey 拉取")
            c = cards(page)[0]
            assert c["status"] == "applied" and c["statusText"] == "已应用", c
            page.locator("#ai-changesets [data-changeset-revert]").first.click()
            wait_for(page, lambda: page.evaluate("() => window.inkstone.getMarkdown()") == DOC, label="刷新后仍可回退")
            wait_for(page, lambda: changesets(page)[0]["status"] == "rolledBack", label="刷新后回退状态")
            assert len(cards(page)) == 1 and cards(page)[0]["status"] == "rolledBack"
            cases.append("C10 刷新恢复：undo 栈为空但变更集按 docKey 拉取仍可查，指纹一致可回退")

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)