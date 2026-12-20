"""17C 任务运行时（渲染层契约，V9）。

AI 只在桌面端；这里用 inktest.install_fake_ai 伪造 ``window.desktop`` 这一个 IPC 边界
（含 ``ai.taskStart / taskCancel / onTaskEvent``），其上全部走真实路径。
事件只能由测试经 ``window.__fakeAI.emit(payload)`` 注入——面板不能自己造事件。

CHROMIUM_PATH 可指定浏览器；INKSTONE_WEB_URL 可指定地址。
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
RESULTS = ROOT / "test-results" / "web" / "task-runtime-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 任务运行时\n\n第一段旧文本在这里，等着被任务改写。\n\n第二段保持原样，用来对照偏移。\n"
A_OLD, A_NEW = "第一段旧文本在这里，等着被任务改写。", "第一段新文本：任务建议的改写。"
STEP = {"taskId": "t_fake01", "type": "step-end", "stepIndex": 0, "toolName": "search_document",
        "label": "检索当前文档", "outcome": "ok", "durationMs": 12, "resultCount": 3}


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


def run_state(page):
    return page.evaluate("""() => {
  const runs = Array.from(document.querySelectorAll('#ai-task-messages .ai-task-run'));
  const run = runs.at(-1);
  return {
    hasRun: !!run, state: run?.dataset.state || null,
    status: run?.querySelector('#ai-task-status')?.textContent || null,
    steps: run?.querySelector('#ai-task-steps')?.textContent || null,
    trace: Array.from(run?.querySelectorAll('#ai-task-trace > li') || []).map((li) => ({ cls: li.className, text: li.textContent })),
    text: run?.querySelector('#ai-task-text')?.textContent || null,
    button: document.getElementById('ai-task-start')?.textContent || '',
    // D4：发送/中断是同一个主按钮；运行中它保持可点用于中断，其它 AI 入口一并禁用。
    sendDisabled: document.getElementById('ai-task-start')?.disabled,
    otherDisabled: document.getElementById('ai-analyze-btn')?.disabled,
    goalDisabled: document.getElementById('ai-task-goal').disabled,
    calls: window.__fakeAI.calls.filter((c) => c.kind.startsWith('task')).map((c) => ({ kind: c.kind, args: c.args })),
    cards: Array.from(document.querySelectorAll('#ai-panel .ai-proposal-card[data-proposal]')).map((c) => c.querySelector('.ai-proposal-action')?.textContent || c.dataset.id),
    blocks: Array.from(document.querySelectorAll('#editor .block[data-proposal]')).map((b) => b.textContent.slice(0, 10)),
    toast: document.getElementById('toast').classList.contains('show') ? document.getElementById('toast').textContent : null,
  };
}""")


def emit(page, payload):
    page.evaluate("(p) => window.__fakeAI.emit(p)", payload)


def start_task(page, goal="找出逻辑漏洞并给出修改建议"):
    page.locator("#ai-task-goal").fill(goal)
    page.locator("#ai-task-start").click()


def wait_text(page, selector, pattern, timeout=4.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        text = page.evaluate("(s) => document.querySelector(s)?.textContent || ''", selector)
        if pattern in text:
            return text
        page.wait_for_timeout(50)
    raise AssertionError(f"{selector} did not contain {pattern!r}: {page.evaluate('(s) => document.querySelector(s)?.textContent', selector)}")


def open_task_tab(page):
    # 工具栏只留「⋯ → AI 面板」；三态控件在面板头。面板已经开着时不再点，否则会把它关掉。
    if page.evaluate("() => document.getElementById('ai-panel').hidden"):
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
    set_ai_mode(page, "task", wait=150)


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
            # D2 拍板（2026-12-19）：默认直改会把任务建议直接写入并记入变更集；本用例锁定的是
            # 「任务 done.items → 提案仓库 → 面板/正文两处同源、不自动写文档」的既有运行时契约，
            # 因此显式开启可选的「先确认再应用」。默认直改的任务落盘由 wp5 系列用例覆盖。
            page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('inkstone.applyMode', 'confirmed'); }")
            page.reload()
            app_ready(page)
            ink_load(page, DOC, name="任务运行时.md")
            page.wait_for_timeout(300)
            open_task_tab(page)
            assert page.locator("#ai-task-start").text_content() == "开始"

            # V9-1 首字等待计数：start 返回 taskId 后开始计秒；首个事件到达即停。
            start_task(page)
            page.wait_for_timeout(250)
            s = run_state(page)
            assert s["hasRun"] and s["state"] == "running" and s["status"].startswith("已等待"), s
            assert s["button"] == "中断" and s["otherDisabled"] and s["goalDisabled"] and not s["sendDisabled"], "进行中：开始变中断，主按钮可点用于中断，其它 AI 入口禁用"
            assert s["calls"][-1]["kind"] == "taskStart" and s["calls"][-1]["args"][0].startswith("找出逻辑漏洞"), s["calls"]
            assert s["calls"][-1]["args"][1] == {"document": True, "folders": False}, "默认范围：仅当前文档"
            # WP5.5：IDE 面板发起仍只传三个参数，不夹带控制台的归属文件夹参数。
            assert len(s["calls"][-1]["args"]) == 3, s["calls"][-1]["args"]
            wait_text(page, "#ai-task-status", "已等待 1 秒", timeout=2.5)
            cases.append("V9-1 任务进行中显示「已等待 n 秒」并逐秒递增；开始变中断、其它 AI 入口禁用")

            # V9-2 逐步到达：step-start 停止等待计数并开一步占位；step-end 填上动作/目标/单步耗时/结果条数。
            emit(page, {"taskId": "t_fake01", "type": "step-start", "stepIndex": 0})
            page.wait_for_timeout(120)
            s = run_state(page)
            assert s["status"] == "进行中" and s["steps"] == "第 1 步", s
            assert s["trace"] == [{"cls": "ai-trace-step ai-trace-step-running", "text": "…"}], s["trace"]
            page.wait_for_timeout(1100)
            assert run_state(page)["status"] == "进行中", "等待计数在首个事件后停止"
            emit(page, STEP)
            page.wait_for_timeout(120)
            s = run_state(page)
            assert s["trace"][0]["cls"] == "ai-trace-step ai-trace-step-ok", s
            assert "检索当前文档" in s["trace"][0]["text"] and "12 ms" in s["trace"][0]["text"] and "3 条结果" in s["trace"][0]["text"], s["trace"]
            no_count = {k: v for k, v in STEP.items() if k != "resultCount"}
            emit(page, {**no_count, "stepIndex": 1, "toolName": "search_folder", "label": "检索文件夹", "target": "notes", "durationMs": 1500, "outcome": "rejected", "reason": "只能检索已在墨页中导入的文件夹"})
            page.wait_for_timeout(120)
            s = run_state(page)
            assert len(s["trace"]) == 2 and "notes" in s["trace"][1]["text"] and "rejected" in s["trace"][1]["cls"] and "只能检索已在墨页中导入的文件夹" in s["trace"][1]["text"], s["trace"]
            assert "1.5 s" in s["trace"][1]["text"] and "条结果" not in s["trace"][1]["text"].split("1.5 s")[1].split("只能")[0], "没有 resultCount 就不显示结果条数"
            cases.append("V9-2 轨迹逐步到达：step-start 停止计数、step-end 带动作/目标/单步耗时/结果条数/拒绝原因")

            # V9-3 done：能定位的条目进提案仓库（两处同源），定位不到的如实忽略；notice 显示。
            emit(page, {"taskId": "t_fake01", "type": "done", "text": "[]", "trace": [STEP], "truncated": False, "notice": "当前文档较长，任务只读到了前 100 个字符。",
                        "items": [{"original": A_OLD, "suggested": A_NEW, "reason": "更简洁", "position": "第 1 段"},
                                  {"original": "这段原文在文档里根本不存在。", "suggested": "编的", "reason": "模型没读到文档"}]})
            page.wait_for_timeout(250)
            s = run_state(page)
            assert s["state"] == "done" and s["status"].startswith("完成 · 1 步 · 用时") and s["button"] == "开始" and not s["sendDisabled"], s
            assert "已加入 1 条修改建议" in s["text"] and "1 条无法在当前文档中定位" in s["text"] and "前 100 个字符" in s["text"], s["text"]
            assert s["cards"] == ["任务建议 1"] and s["blocks"] == [A_OLD[:10]], (s["cards"], s["blocks"])
            assert page.evaluate("() => window.inkstone.getMarkdown()") == DOC, "任务不写文档"
            cases.append("V9-3 done：建议进提案仓库并在面板与正文两处出现；定位不到的条目如实忽略；任务不写文档")

            # V9-4 done 无结构化条目：按回答展示并提示另存为；不进仓库。
            page.evaluate("() => { window.__fakeAI.taskStart = async () => ({ ok: true, taskId: 't_fake02' }); }")
            start_task(page, "写一段总结")
            page.wait_for_timeout(150)
            emit(page, {"taskId": "t_fake02", "type": "done", "text": "这是整段总结。", "trace": [], "truncated": False, "items": None})
            page.wait_for_timeout(200)
            s = run_state(page)
            baseline_cards = run_state(page)["cards"]
            assert s["state"] == "done" and "另存为" in s["text"] and len(s["cards"]) == len(baseline_cards) == 1, s
            assert "这是整段总结。" in page.locator("#ai-task-messages").inner_text(), "整段文本作为回答展示"
            cases.append("V9-4 无结构化条目：整段文本按回答展示并提示另存为，不进提案仓库")

            # V9-5 中断：点「中断」→ 立即标记并调 taskCancel；之后到达的 cancelled 事件被丢弃；保留已完成步骤。
            page.evaluate("() => { window.__fakeAI.taskStart = async () => ({ ok: true, taskId: 't_fake03' }); }")
            start_task(page, "整理一下")
            page.wait_for_timeout(150)
            emit(page, {"taskId": "t_fake03", "type": "step-start", "stepIndex": 0})
            emit(page, {**STEP, "taskId": "t_fake03"})
            emit(page, {"taskId": "t_fake03", "type": "step-start", "stepIndex": 1})
            page.wait_for_timeout(120)
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(150)
            s = run_state(page)
            assert s["state"] == "cancelled" and s["status"] == "已中断 · 保留 2 步" and s["button"] == "开始", s
            assert len(s["trace"]) == 2, "保留已完成步骤与进行中的占位"
            assert s["calls"][-1] == {"kind": "taskCancel", "args": ["t_fake03"]}, s["calls"]
            before = run_state(page)["status"]
            emit(page, {"taskId": "t_fake03", "type": "cancelled", "text": "半截文本", "steps": 1})
            page.wait_for_timeout(100)
            assert run_state(page)["status"] == before and "半截文本" not in (run_state(page)["text"] or ""), "取消后到达的事件被丢弃"
            # 迟到的 done（原文在当前文档里、能定位）同样必须丢弃：它最容易把半截成果塞进提案仓库。
            cards_before = run_state(page)["cards"]
            emit(page, {"taskId": "t_fake03", "type": "done", "text": "[]", "trace": [], "truncated": False,
                        "items": [{"original": "第二段保持原样，用来对照偏移。", "suggested": "迟到的建议"}]})
            page.wait_for_timeout(150)
            s = run_state(page)
            assert s["status"] == before and s["state"] == "cancelled" and s["cards"] == cards_before, s
            assert page.evaluate("() => window.inkstone.getMarkdown()") == DOC, "迟到 done 不改文档"
            cases.append("V9-5 中断：立即标「已中断」、通知主进程 cancel、保留已完成步骤；迟到的 cancelled / done 都被丢弃，仓库与文档不变")

            # V9-6 切文档即取消运行中的任务。
            page.evaluate("() => { window.__fakeAI.taskStart = async () => ({ ok: true, taskId: 't_fake04' }); }")
            start_task(page, "再跑一个")
            page.wait_for_timeout(150)
            assert run_state(page)["state"] == "running"
            ink_load(page, "# 另一篇\n\n内容不同。\n", name="另一篇.md")
            page.wait_for_timeout(250)
            s = run_state(page)
            assert not s["hasRun"] and s["button"] == "开始" and {"kind": "taskCancel", "args": ["t_fake04"]} in s["calls"], s
            assert s["cards"] == [] and s["blocks"] == [], "旧文档的任务提案随桶清空"
            cases.append("V9-6 切文档即取消运行中任务，面板复位，旧文档的提案清空")

            # V9-7 启动被拒：主进程的消息原样呈现，不进入运行态。
            page.evaluate("() => { window.__fakeAI.taskStart = async () => ({ ok: false, message: '已有一个任务正在进行，请先等待完成或中断' }); }")
            start_task(page, "会被拒的任务")
            page.wait_for_timeout(150)
            s = run_state(page)
            assert not s["hasRun"] and s["button"] == "开始" and s["toast"] == "已有一个任务正在进行，请先等待完成或中断", s
            cases.append("V9-7 启动被拒时原样呈现主进程消息，不进入运行态")

            # V9-8 范围：默认只读当前文档；@ 已导入文件夹 chip 驱动 folders 布尔开关（仍恒带当前文档，不传路径）。
            page.evaluate("""() => {
              window.desktop.ai.workspace = async () => ({ ok: true, workspace: {
                roots: ['D:\\notes'], totalDocs: 1,
                documents: [{ root: 'D:\\notes', path: 'a.md', title: '甲' }],
              } });
              window.inkstoneAI.refreshScope();
            }""")
            page.wait_for_timeout(200)
            page.locator("#ai-task-goal").click()
            page.keyboard.type("@")
            page.wait_for_timeout(150)
            page.locator(".ai-mention-option").filter(has_text="文件夹").first.click()
            page.wait_for_timeout(150)
            page.evaluate("() => { window.__fakeAI.taskStart = async (...a) => { window.__fakeAI.calls.push({ kind: 'taskStart', args: a }); return { ok: false, message: 'stop' }; }; }")
            start_task(page, "看看文件夹")
            page.wait_for_timeout(120)
            args = run_state(page)["calls"][-1]["args"]
            assert args[1] == {"document": True, "folders": True} and isinstance(args[2], dict) and args[2].get("text"), args
            # 删掉文件夹 chip 后回到默认范围。
            page.locator("#ai-task-goal").fill("")
            page.locator("#ai-task-goal").focus()
            page.keyboard.press("Backspace")
            page.wait_for_timeout(120)
            assert page.locator(".ai-mention-chip").count() == 0, "退格应移除文件夹 chip"
            start_task(page, "只看当前文档")
            page.wait_for_timeout(120)
            args = run_state(page)["calls"][-1]["args"]
            assert args[1] == {"document": True, "folders": False} and isinstance(args[2], dict) and args[2].get("text"), args
            cases.append("V9-8 范围：默认只读当前文档；@ 文件夹 chip 驱动 folders 布尔开关且恒带当前文档")

            # V9-9 启动 IPC 在途时切文档：启动作废、新任务被立刻取消、不在新文档面板里出现运行块。
            page.evaluate("() => { window.__fakeAI.taskStart = (...a) => { window.__fakeAI.calls.push({ kind: 'taskStart', args: a }); return new Promise((r) => { window.__resolveStart = r; }); }; }")
            start_task(page, "在途启动的任务")
            page.wait_for_timeout(150)
            ink_load(page, "# 第三篇\n\n又是别的内容。\n", name="第三篇.md")
            page.wait_for_timeout(200)
            page.evaluate("() => window.__resolveStart({ ok: true, taskId: 't_fake09' })")
            page.wait_for_timeout(200)
            s = run_state(page)
            assert not s["hasRun"] and s["button"] == "开始" and {"kind": "taskCancel", "args": ["t_fake09"]} in s["calls"], s
            emit(page, {"taskId": "t_fake09", "type": "done", "text": "[]", "trace": [], "truncated": False, "items": []})
            page.wait_for_timeout(100)
            assert not run_state(page)["hasRun"], "作废任务的后续事件不进新文档面板"
            cases.append("V9-9 启动在途时切文档：启动作废并取消该任务，不在新文档面板出现")

            # V9-10 另一个 AI 往返在途时，任务入口不并发启动（与问答 / 审阅入口同一互斥）。
            page.evaluate("() => { window.__fakeAI.taskStart = async (...a) => { window.__fakeAI.calls.push({ kind: 'taskStart', args: a }); return { ok: true, taskId: 't_fake10' }; }; }")
            page.evaluate("() => { window.__fakeAI.document = () => new Promise((r) => { window.__resolveDoc = r; }); }")
            set_ai_mode(page, "chat", wait=150)
            page.locator("#ai-task-goal").fill("这篇讲了什么？")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(150)
            open_task_tab(page)
            n_before = len(run_state(page)["calls"])
            start_task(page, "并发启动的任务")
            page.wait_for_timeout(150)
            s = run_state(page)
            assert not s["hasRun"] and len(s["calls"]) == n_before, s
            page.evaluate("() => window.__resolveDoc({ ok: false, message: 'fake: done' })")
            page.wait_for_timeout(150)
            assert not page.locator("#ai-task-start").is_disabled()
            cases.append("V9-10 其它 AI 往返在途时任务入口不并发启动")

            # V9-11 任务来源的提案卡没有「重新生成」（重跑语义不成立）；完成文案指到「修改审阅」tab。
            page.evaluate("() => { window.__fakeAI.document = async () => ({ ok: false, message: 'fake: unsupported' }); }")
            page.evaluate("() => { window.__fakeAI.taskStart = async () => ({ ok: true, taskId: 't_fake11' }); }")
            start_task(page, "再来一个")
            page.wait_for_timeout(150)
            emit(page, {"taskId": "t_fake11", "type": "done", "text": "[]", "trace": [], "truncated": False,
                        "items": [{"original": "又是别的内容。", "suggested": "改过的内容。"}, {"original": "只有原文的评论", "reason": "没建议"}]})
            page.wait_for_timeout(200)
            s = run_state(page)
            assert "「待审阅修改」区" in s["text"] and "已加入 1 条修改建议" in s["text"] and "1 条无法在当前文档中定位或没有给出建议" in s["text"], s["text"]
            regen = page.evaluate("() => Array.from(document.querySelectorAll('#ai-panel .ai-proposal-card[data-proposal]')).map((c) => !!c.querySelector('.ai-regenerate'))")
            assert regen and regen[-1] is False, "任务卡不提供重新生成"
            cases.append("V9-11 完成文案指向「待审阅修改」区；任务卡无「重新生成」；只有原文没有建议的条目不进仓库")

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
