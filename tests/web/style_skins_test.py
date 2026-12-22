"""可选样式与默认外观回归保护（2026-12-22 UI styles review M2/M3/m5/m6/m7）.

- 默认皮肤在浅/深色下逐项对照改动前的字面颜色（默认外观不变）。
- 每个皮肤切到浅/深色后：强调色、纸面、主题色元信息、持久化与材质各自生效。
- 旧版 inkstone.liquidGlass 迁移一次即落盘 inkstone.style，网页端不会每次加载重放。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "style-skins-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)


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


def token(page, name):
    return page.evaluate(
        "(name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim().toLowerCase()",
        name,
    )


def css(page, selector, prop, pseudo=None):
    return page.evaluate(
        """([selector, prop, pseudo]) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          return getComputedStyle(el, pseudo || null).getPropertyValue(prop).trim().toLowerCase();
        }""",
        [selector, prop, pseudo],
    )


def theme_meta(page):
    return page.evaluate("() => document.querySelector('meta[name=theme-color]')?.content || ''")


def pick_style(page, style):
    page.locator("#more-toggle").click()
    page.wait_for_timeout(100)
    page.locator("#style-toggle").click()
    page.wait_for_timeout(80)
    page.locator(f'#style-list [data-style="{style}"]').click()
    page.wait_for_timeout(150)


def set_dark(page, dark):
    current = page.evaluate("() => document.documentElement.dataset.theme")
    if (current == "dark") != dark:
        page.locator("#more-toggle").click()
        page.wait_for_timeout(80)
        page.locator("#theme-toggle").click()
        page.wait_for_timeout(150)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        # S1 — 默认皮肤浅色快照：token 与关键控件计算样式对齐改动前的字面值。
        assert page.locator("html").get_attribute("data-skin") is None
        assert page.evaluate("() => document.documentElement.dataset.theme") == "light"
        light_tokens = {
            "--bg": "#f6f5f1", "--paper": "#fffefa", "--ink": "#30332f", "--muted": "#63695b",
            "--line": "#e5e6de", "--accent": "#526b52", "--wash": "#edf1e9",
            "--hover-bg": "#e9ece4", "--focus-ring": "#8aa17b",
            "--brand-bg": "#526b52", "--brand-ink": "#fff", "--brand-line": "#526b52",
            "--primary-bg": "#526b52", "--primary-ink": "#fff", "--primary-hover": "#415940",
            "--outline-ink": "#67705f", "--outline-active-bg": "#e9eee4", "--outline-active-ink": "#526b52",
            "--toolbar-ink": "#67705f", "--help-ink": "#5f6a52", "--sel": "#dce7d5", "--link-line": "#aab89e",
            "--quote-bg": "#f5f6ef", "--quote-line": "#acb59b", "--quote-ink": "#748069",
            "--code-bg": "#f1f3ec", "--code-line": "#e3e8da", "--code-ink": "#506246",
            "--inline-bg": "#edf0e7", "--inline-ink": "#63734f",
            "--strong-ink": "#394d34", "--source-ink": "#4a5940",
            "--dot-bg": "#829873", "--toast-bg": "#3f503a", "--toast-ink": "#fff",
        }
        for name, expected in light_tokens.items():
            actual = token(page, name)
            assert actual == expected, f"light {name}: {actual} != {expected}"
        light_style = {
            "html background-color": css(page, "html", "background-color"),
            ".topbar background-color": css(page, ".topbar", "background-color"),
            ".main background-color": css(page, ".main", "background-color"),
            ".brand-mark background-color": css(page, ".brand-mark", "background-color"),
            ".brand-mark border-color": css(page, ".brand-mark", "border-color"),
            ".brand-mark color": css(page, ".brand-mark", "color"),
            ".file-actions .primary background-color": css(page, ".file-actions .primary", "background-color"),
            ".file-actions .primary color": css(page, ".file-actions .primary", "color"),
            ".toolbar button color": css(page, ".toolbar button", "color"),
            ".status-dot background-color": css(page, ".status-dot", "background-color"),
            "#toast background-color": css(page, "#toast", "background-color"),
            "#toast color": css(page, "#toast", "color"),
        }
        light_expected = {
            "html background-color": "rgb(246, 245, 241)",
            ".topbar background-color": "rgb(255, 254, 250)",
            ".main background-color": "rgb(255, 254, 250)",
            ".brand-mark background-color": "rgb(82, 107, 82)",
            ".brand-mark border-color": "rgb(82, 107, 82)",
            ".brand-mark color": "rgb(255, 255, 255)",
            ".file-actions .primary background-color": "rgb(82, 107, 82)",
            ".file-actions .primary color": "rgb(255, 255, 255)",
            ".toolbar button color": "rgb(103, 112, 95)",
            ".status-dot background-color": "rgb(130, 152, 115)",
            "#toast background-color": "rgb(63, 80, 58)",
            "#toast color": "rgb(255, 255, 255)",
        }
        assert light_style == light_expected, light_style
        assert theme_meta(page) == "#f6f5f1", theme_meta(page)
        cases.append("S1 默认皮肤浅色逐项等同改动前（token + 关键控件计算样式）")

        # S1b — 默认皮肤浅色 × 控制台形态：壳层与列表/详情沿用同一套纸色与线色。
        page.evaluate("() => { document.body.dataset.mode = 'console'; }")
        page.wait_for_timeout(80)
        assert css(page, ".main", "background-color") == "rgb(255, 254, 250)"
        assert css(page, ".console-shell", "display") == "flex"
        assert css(page, ".console-rail", "border-right-color") == "rgb(229, 230, 222)"
        assert css(page, ".console-detail", "color") == "rgb(48, 51, 47)"
        page.evaluate("() => { delete document.body.dataset.mode; }")
        cases.append("S1b 默认皮肤浅色 × 控制台形态背景/线色/正文色不变")

        # S2 — 默认皮肤深色快照。
        set_dark(page, True)
        dark_tokens = {
            "--bg": "#20251f", "--paper": "#252b24", "--ink": "#d7ddcf", "--muted": "#a4b299",
            "--line": "#3a4336", "--accent": "#afc69f", "--wash": "#333f2c",
            "--hover-bg": "#34412d", "--brand-bg": "#526b45", "--brand-ink": "#f0f5e9", "--brand-line": "#789969",
            "--primary-bg": "#59764a", "--primary-ink": "#f5f7f1", "--primary-hover": "#415940",
            "--outline-ink": "#a4b299", "--outline-active-bg": "#34412e", "--outline-active-ink": "#c1d8b0",
            "--toolbar-ink": "#67705f", "--help-ink": "#b3c2a4", "--sel": "#4e6341", "--link-line": "#aab89e",
            "--quote-bg": "#2d3529", "--quote-line": "#748969", "--quote-ink": "#b4c2a7",
            "--code-bg": "#1f251e", "--code-line": "#3b4933", "--code-ink": "#becfb1",
            "--inline-bg": "#35412c", "--inline-ink": "#c8d9ba",
            "--strong-ink": "#d0e4c0", "--source-ink": "#c4d5b6",
            "--dot-bg": "#9cba82", "--toast-bg": "#d2e2c2", "--toast-ink": "#25301e",
        }
        for name, expected in dark_tokens.items():
            actual = token(page, name)
            assert actual == expected, f"dark {name}: {actual} != {expected}"
        dark_style = {
            "html background-color": css(page, "html", "background-color"),
            ".topbar background-color": css(page, ".topbar", "background-color"),
            ".main background-color": css(page, ".main", "background-color"),
            ".brand-mark background-color": css(page, ".brand-mark", "background-color"),
            ".brand-mark border-color": css(page, ".brand-mark", "border-color"),
            ".brand-mark color": css(page, ".brand-mark", "color"),
            ".file-actions .primary background-color": css(page, ".file-actions .primary", "background-color"),
            ".file-actions .primary color": css(page, ".file-actions .primary", "color"),
            ".toolbar button color": css(page, ".toolbar button", "color"),
            ".status-dot background-color": css(page, ".status-dot", "background-color"),
            "#toast background-color": css(page, "#toast", "background-color"),
            "#toast color": css(page, "#toast", "color"),
        }
        dark_expected = {
            "html background-color": "rgb(32, 37, 31)",
            ".topbar background-color": "rgb(37, 43, 36)",
            ".main background-color": "rgb(37, 43, 36)",
            ".brand-mark background-color": "rgb(82, 107, 69)",
            ".brand-mark border-color": "rgb(120, 153, 105)",
            ".brand-mark color": "rgb(240, 245, 233)",
            ".file-actions .primary background-color": "rgb(89, 118, 74)",
            ".file-actions .primary color": "rgb(245, 247, 241)",
            ".toolbar button color": "rgb(103, 112, 95)",
            ".status-dot background-color": "rgb(156, 186, 130)",
            "#toast background-color": "rgb(210, 226, 194)",
            "#toast color": "rgb(37, 48, 30)",
        }
        assert dark_style == dark_expected, dark_style
        assert theme_meta(page) == "#20251f", theme_meta(page)
        cases.append("S2 默认皮肤深色逐项等同改动前（token + 关键控件计算样式）")

        # S2b — 默认皮肤深色 × 控制台形态。
        page.evaluate("() => { document.body.dataset.mode = 'console'; }")
        page.wait_for_timeout(80)
        assert css(page, ".main", "background-color") == "rgb(37, 43, 36)"
        assert css(page, ".console-shell", "display") == "flex"
        assert css(page, ".console-rail", "border-right-color") == "rgb(58, 67, 54)"
        assert css(page, ".console-detail", "color") == "rgb(215, 221, 207)"
        page.evaluate("() => { delete document.body.dataset.mode; }")
        cases.append("S2b 默认皮肤深色 × 控制台形态背景/线色/正文色不变")

        # S3 — 各皮肤浅/深色：纸色、强调色、主题色元信息、持久化与材质。
        skins = {
            "frost": {
                "light": {"--bg": "#f6f5f1", "--paper": "#fffefa", "--accent": "#526b52"},
                "dark": {"--bg": "#20251f", "--paper": "#252b24", "--accent": "#afc69f"},
                "light_bg": "#f6f5f1", "dark_bg": "#20251f",
            },
            "xuan": {
                "light": {"--bg": "#efe8d8", "--paper": "#fbf6e9", "--accent": "#9a4f32"},
                "dark": {"--bg": "#1f1b15", "--paper": "#282219", "--accent": "#dba06a"},
                "light_bg": "#efe8d8", "dark_bg": "#1f1b15",
            },
            "dusk": {
                "light": {"--bg": "#eef1f6", "--paper": "#fbfcff", "--accent": "#3e5f8c"},
                "dark": {"--bg": "#141a25", "--paper": "#1b2231", "--accent": "#93b6e8"},
                "light_bg": "#eef1f6", "dark_bg": "#141a25",
            },
            "forest": {
                "light": {"--bg": "#ebf0e9", "--paper": "#fafcf7", "--accent": "#245c3b"},
                "dark": {"--bg": "#0f1812", "--paper": "#16221a", "--accent": "#86c89a"},
                "light_bg": "#ebf0e9", "dark_bg": "#0f1812",
            },
            "mono": {
                "light": {"--bg": "#fff", "--paper": "#fff", "--accent": "#0d0d0d"},
                "dark": {"--bg": "#0a0a0a", "--paper": "#111", "--accent": "#f5f5f5"},
                "light_bg": "#fff", "dark_bg": "#0a0a0a",
            },
        }
        for skin, spec in skins.items():
            for mode in ("light", "dark"):
                set_dark(page, mode == "dark")
                pick_style(page, skin)
                assert page.locator("html").get_attribute("data-skin") == skin, (skin, mode)
                assert page.evaluate("() => localStorage.getItem('inkstone.style')") == skin
                for name, expected in spec[mode].items():
                    actual = token(page, name)
                    assert actual == expected, f"{skin} {mode} {name}: {actual} != {expected}"
                assert theme_meta(page) == spec[f"{mode}_bg"], (skin, mode, theme_meta(page))
                if skin == "frost":
                    ambient = css(page, "body", "content", "::before")
                    blur = css(page, ".topbar", "backdrop-filter", "::before")
                    assert ambient not in ("", "none"), ambient
                    assert "blur(" in blur, blur
                if skin == "xuan":
                    bg_image = css(page, ".main", "background-image")
                    assert "repeating-linear-gradient" in bg_image, bg_image
                if skin == "mono":
                    assert css(page, ".brand-mark", "border-radius") == "0px"
                cases.append(f"S3 {skin} {mode}：纸色/强调色/theme-color/持久化生效")

        # S4 — 旧偏好迁移：结果一次性落盘，网页端不会每次加载都重放。
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('inkstone.liquidGlass', 'off'); }")
        page.reload()
        app_ready(page)
        assert page.locator("html").get_attribute("data-skin") is None
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "default"
        assert page.locator("#style-toggle").text_content() == "样式：默认"
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('inkstone.liquidGlass', 'on'); }")
        page.reload()
        app_ready(page)
        assert page.locator("html").get_attribute("data-skin") is None, "网页端不启用液态玻璃"
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "default"
        # 再刷新不会因为旧键仍在而反复迁移。
        page.evaluate("() => { localStorage.setItem('inkstone.liquidGlass', 'on'); }")
        page.reload()
        app_ready(page)
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "default"
        cases.append("S4 旧 inkstone.liquidGlass 迁移一次即落盘，网页端降级为默认且不重放")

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