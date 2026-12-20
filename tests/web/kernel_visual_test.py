"""编辑器内核 · 视觉基建 / 结构 / 文案首屏 契约（issue #65 批次 2、3、5）。

测量全部走 ``getComputedStyle``（字号、颜色、矩形），不读 CSS 源码、不目测：

- 信息性文字对比度 ≥ 4.5:1（WCAG AA 正文）；纯装饰性文字 ≥ 3:1。
- 桌面细指针下，壳层可点目标 ≥ 32×32px（移动端 ≥44px 由 mobile_test.py 单独锁）。
- H1–H6 六级标题字号两两可辨、逐级递减。
- 快捷键键帽按平台渲染；Web/Android 不展示只剩 toast 的文件夹/工作区入口。
- 首屏不再是「已支持」发版表；保留既有桌面 e2e 启动期锁定的一张表与两条公式。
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
RESULTS = ROOT / "test-results" / "web" / "kernel-visual-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

# 信息性文字：承担阅读/状态信息，按 AA 正文 4.5:1。
INFORMATIONAL = [
    "footer",
    "#outline button",
    ".help small",
    ".workspace-summary",
    ".case-label",
    ".find-row small",
    ".ai-unavailable-text",
]
# 纯装饰：品牌字标，不承载功能信息，按装饰 3:1。
# （2026-12-19 D5：.brand small / .sidebar-heading span / .panel-tab span / .paper-label / .page-end i
#  已随装饰文案一起删除，不再取样。）
DECORATIVE = [
    ".brand-mark",
]

CONTRAST = r"""(sels) => {
  function parseColor(c) {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x));
    return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
  }
  function lum(rgb) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(rgb.r) + 0.7152 * f(rgb.g) + 0.0722 * f(rgb.b);
  }
  function bgOf(el) {
    let node = el;
    while (node) {
      const c = parseColor(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0.5) return c;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
  function ratio(fg, bg) {
    const l1 = lum(fg), l2 = lum(bg);
    const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  }
  const collect = (sels) => {
    const out = [];
    for (const sel of sels) {
      document.querySelectorAll(sel).forEach((el) => {
        const cs = getComputedStyle(el);
        const fg = parseColor(cs.color);
        if (!fg) return;
        const r = ratio(fg, bgOf(el));
        out.push({ sel, text: el.textContent.trim().slice(0, 20), size: cs.fontSize, ratio: r });
      });
    }
    return out;
  };
  return {
    informational: collect(sels || []),
  };
}"""

# 壳层可点目标：topbar / 工具栏 / 侧栏 / 查找条 / 帮助 / 更多菜单 / AI 壳。
# 编辑器内联控件（任务框、提案卡、选区工具条）不在本套件范围。
# 命中测试不只量 getBoundingClientRect：取中心点做 elementFromPoint，确认最上层节点就是
# 该控件本身或其子节点——尺寸达标但被别的层（拖拽条、浮层）夺走命中的情况同样算违约。
TARGETS = r"""() => {
  const scope = document.querySelectorAll('.topbar, .toolbar, .sidebar, .find-panel, .help, #more-menu, #ai-panel');
  const out = [];
  const seen = new Set();
  scope.forEach((root) => {
    root.querySelectorAll('button, [role="tab"], a, summary').forEach((el) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.hidden || el.disabled) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      // 停在屏外的抽屉/侧栏不参与当前视口命中契约。
      if (r.left > innerWidth + 1 || r.right < -1) return;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      const hitSelf = !!hit && (hit === el || el.contains(hit));
      out.push({
        tag: el.tagName,
        id: el.id || el.className || '',
        text: el.textContent.trim().slice(0, 12),
        w: Math.round(r.width),
        h: Math.round(r.height),
        hit: hitSelf,
        hitBy: hit ? (hit.id || hit.className || hit.tagName) : null,
      });
    });
  });
  return out;
}"""

HEADINGS = """() => [...document.querySelectorAll('#editor .heading')]
  .map((h) => ({ level: h.dataset.level, size: parseFloat(getComputedStyle(h).fontSize) }))"""

SHELL = """() => ({
  md: window.inkstone.getMarkdown(),
  folderHidden: document.getElementById('panel-folders').hidden,
  workspaceHidden: document.getElementById('panel-workspace').hidden,
  decorations: document.querySelectorAll('.sidebar-note, .paper-label, .page-end, .edition, .local-label').length,
  unavailable: document.querySelector('.ai-unavailable-text')?.textContent || null,
  kbd: [...document.querySelectorAll('kbd')].map((k) => k.textContent.trim()),
  titles: [...document.querySelectorAll('[title]')].map((e) => e.title).filter(Boolean),
  tips: [...document.querySelectorAll('[data-tip]')].map((e) => e.dataset.tip).filter(Boolean),
  tables: document.querySelectorAll('#editor .block-preview table').length,
  katex: document.querySelectorAll('#editor .katex').length,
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


def tap_target_sweep(browser, width, height=900):
    """在给定视口跑点按目标契约：可见壳层控件 ≥32×32，且中心点命中自身。"""
    context = browser.new_context(viewport={"width": width, "height": height})
    try:
        page = context.new_page()
        boot(page)
        targets = page.evaluate(TARGETS)
        assert targets, f"{width}px 未采集到壳层可点目标"
        small = [t for t in targets if t["w"] < 32 or t["h"] < 32]
        missed = [t for t in targets if not t["hit"]]
        assert not small, f"{width}px 壳层可点目标小于 32×32: {small}"
        assert not missed, f"{width}px 中心点被其他层夺走命中: {missed}"
        return len(targets)
    finally:
        context.close()


def main():
    server = wait_server()
    cases = []
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True,
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--no-sandbox"],
        )
        page = browser.new_page(viewport={"width": 1440, "height": 1040})
        page.on("pageerror", lambda error: errors.append(str(error)))
        try:
            boot(page)

            # --- 对比度：信息性文字 ≥ 4.5:1 ---
            info = page.evaluate(CONTRAST, INFORMATIONAL)["informational"]
            bad_info = [t for t in info if t["ratio"] < 4.5]
            assert info, "未采集到信息性文字样本"
            assert not bad_info, f"信息性文字对比度不足 4.5:1: {bad_info}"
            cases.append(f"信息性文字对比度全部 ≥4.5:1（{len(info)} 处，最低 {min(t['ratio'] for t in info)}）")
            print("PASS", cases[-1], flush=True)

            # --- 对比度：纯装饰文字 ≥ 3:1 ---
            deco = page.evaluate(CONTRAST, DECORATIVE)["informational"]
            bad_deco = [t for t in deco if t["ratio"] < 3.0]
            assert deco, "未采集到装饰文字样本"
            assert not bad_deco, f"纯装饰文字对比度不足 3:1: {bad_deco}"
            cases.append(f"纯装饰文字对比度全部 ≥3:1（{len(deco)} 处，最低 {min(t['ratio'] for t in deco)}）")
            print("PASS", cases[-1], flush=True)

            # --- 点按目标 ≥ 32×32 + 中心点命中自身（不只量 rect）---
            targets = page.evaluate(TARGETS)
            small = [t for t in targets if t["w"] < 32 or t["h"] < 32]
            missed = [t for t in targets if not t["hit"]]
            assert targets, "未采集到壳层可点目标"
            assert not small, f"壳层可点目标小于 32×32: {small}"
            assert not missed, f"中心点被其他层夺走命中: {missed}"
            cases.append(f"1440 壳层 {len(targets)} 个可点目标全部 ≥32×32px 且中心点命中自身")
            print("PASS", cases[-1], flush=True)

            # --- 窄视口同契约：760 / 899 / 1024（复核 R2：窄档不再只在 1440 锁证）---
            for narrow in (760, 899, 1024):
                count = tap_target_sweep(browser, narrow)
                cases.append(f"{narrow} 窄视口 {count} 个可见可点目标全部 ≥32×32px 且中心点命中自身")
                print("PASS", cases[-1], flush=True)

            # --- 平台快捷键 / 空态 / 侧栏 / 首屏（读启动期默认文档）---
            shell = page.evaluate(SHELL)

            # --- 标题阶梯：六级可辨、逐级递减 ---
            ink_load(page, "# H1\n\n## H2\n\n### H3\n\n#### H4\n\n##### H5\n\n###### H6\n")
            page.locator("#status").click()
            page.wait_for_timeout(120)
            headings = page.evaluate(HEADINGS)
            sizes = [h["size"] for h in headings]
            expected = [34, 26, 20, 17, 15.5, 14]
            assert len(headings) == 6, headings
            assert sizes == expected, f"标题阶梯字号偏离锁定值 {expected}: {sizes}"
            assert len(set(sizes)) == 6, f"六级字号未两两可辨: {sizes}"
            assert sizes == sorted(sizes, reverse=True), f"字号未逐级递减: {sizes}"
            cases.append(f"H1–H6 字号锁定为 {expected}，两两可辨且递减")
            print("PASS", cases[-1], flush=True)
            # Web（Linux  Chromium）：键帽应为 Ctrl，不得残留原始 ⌘；提示（data-tip / title）不得留 Ctrl/⌘。
            assert not any("⌘" in k for k in shell["kbd"]), f"键帽仍显示 ⌘: {shell['kbd']}"
            modifiers = [k for k in shell["kbd"] if k.split()[0] in ("Ctrl", "⌘")]
            assert all(k.startswith("Ctrl") for k in modifiers), f"键帽未按平台渲染: {shell['kbd']}"
            assert shell["tips"], "壳层未采集到 data-tip 提示"
            assert not any("Ctrl/⌘" in t for t in shell["titles"] + shell["tips"]), f"提示残留双修饰键: {shell['titles'] + shell['tips']}"
            cases.append("Web 端快捷键键帽与提示按平台渲染为 Ctrl")
            print("PASS", cases[-1], flush=True)

            # 文件夹 / 工作区页签在 Web 端隐藏，不再只弹 toast。
            assert shell["folderHidden"] is True, "Web 端文件夹页签应隐藏"
            assert shell["workspaceHidden"] is True, "Web 端工作区页签应隐藏"
            cases.append("Web 端隐藏无桥接能力的文件夹/工作区入口")
            print("PASS", cases[-1], flush=True)

            # 2026-12-19 D5：三处装饰文案（sidebar-note / paper-label / page-end）与旧版本块已删除。
            assert shell["decorations"] == 0, "装饰文案 / 旧版本块仍留在 DOM"
            assert shell["unavailable"] and "仅在 Windows 桌面版可用" in shell["unavailable"]
            cases.append("装饰文案已删除；AI 空态文案直说平台限制")
            print("PASS", cases[-1], flush=True)

            # 首屏：不再是「已支持」发版表；既有启动期锁定保留一张表、两条公式。
            assert "已支持" not in shell["md"], f"首屏仍含发版清单: {shell['md']}"
            assert shell["tables"] == 1, f"启动期样本表数量异常: {shell['tables']}"
            assert shell["katex"] == 2, f"启动期样本公式数量异常: {shell['katex']}"
            cases.append("首屏为一句话 + 安静样本，能力清单不在默认文档内")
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


if __name__ == "__main__":
    main()
