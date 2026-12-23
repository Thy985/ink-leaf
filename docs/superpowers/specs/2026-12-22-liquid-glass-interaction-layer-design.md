# 设计：液态玻璃交互层（P0–P3）

- 日期：2026-12-22
- 状态：设计规范，待实现
- 适用版本：墨页 0.15.x（`inkstone-desktop`）
- 范围：仅 `web/` 共享层的液态玻璃皮肤（`html[data-skin="liquid-glass"]`），只做设计规范，不改仓库代码
- 红线：不新增写盘/桥接通道，不改持久化 schema、AI 边界与停靠常量；不新增第二份编辑器或解析器

## 0. 结论先行

当前液态玻璃的问题是**材质是静态的，交互是缺席的**：折射图按尺寸生成得很深，但 `web/*.css` 里 `:active` 为 0 处，液态玻璃段没有 `transition` / `animation` / `hover`，控件悬停直接落到不透明 `--hover-bg`，菜单/面板/对话框用 `hidden` 瞬开瞬关。用户看到的不是「液体」，而是「一张印了玻璃质感的贴纸」。

本规范把交互层定义为三条不可破的规则：

1. **玻璃只对「接触」响应**：指针靠近 → 局部高光；按下 → 体积收缩、边缘增厚；出现 → 从触发点生长；离开 → 有惯性但快速回收。
2. **形体只发生在控件上，结构面不动**：顶栏、工具栏、侧栏、AI 面板、页脚这些结构玻璃面**永不缩放**；缩放只给按钮、菜单项、标签、勾选等控件，避免整块布局晃动与 `backdrop-filter` 重采样。
3. **折射图不参与动画**：`feDisplacementMap` 的位移图只在尺寸稳定后重建；所有动效只改 `transform` / `opacity`。指针高光、菜单生长、面板滑入都不得触发 `feImage` 换图。

判断是否「像液态玻璃」不看静态截图，看四个连续动作：**悬停是否透、按下是否缩、出现是否长、切换是否连**。

### 0.1 现状锚点与目标

| 现状事实 | 代码位置 | 本规范的目标 |
|---|---|---|
| 约 17 个玻璃面，静态材质完整 | `web/liquid-glass.js:13-17`、`web/skins.css:90-193` | 保留材质，补交互层 |
| `:active` 为 0 处，按钮无按压反馈 | `web/styles.css:1` 起全局按钮规则 | P0：80ms 按下、240ms 回弹 |
| 按钮 hover 用不透明 `--hover-bg` | `web/skins.css:34-35` | P0：半透明高光替换，禁止实色块 |
| 液态玻璃段无 transition / animation / hover | `web/skins.css:80-194` | P0–P3 全部新增，且只挂在液态玻璃作用域 |
| 菜单/面板/对话框用 `hidden` 瞬开瞬关 | `web/styles.css:625`、`web/app.js:3349-3361` | P2：生长/滑入/缩放淡入 + 短退场 |
| tab 只换底色，无指示条 | `web/styles.css:717-718` | P2：2px 发光指示条滑动 |
| 皮肤/主题直接改属性，无交叉淡入 | `web/app.js:3214-3253` | P2：180/220ms 交叉淡入 |
| `blur(.7px)`，材质偏「透明塑料」 | `web/skins.css:104,125` | P3：结构面轻磨砂、浮层真模糊，分层设置 |
| 唯一动态是尺寸变化后 120ms 重建位移图 | `web/liquid-glass.js:9,158-181` | P3：拖动期间不重建，停手后一次补齐 |

---

## 1. 分级与术语

| 层级 | 对象 | 交互权限 |
|---|---|---|
| **结构玻璃面** | `.topbar`、`.toolbar`、`.sidebar`、`.ai-panel`、`.console-rail`、`.console-composer`、`footer` | 只有指针高光（P1）；不缩放、不平移、不淡入淡出 |
| **浮层玻璃面** | `.toolbar-menu`、`.ai-menu`、`.find-window`、`.help-window`、`dialog`、`.ai-history-drawer`、`.extras-switch-panel`、`.ai-selection-toolbar`、`.inline-suggestion`、`#toast` | 入场缩放/滑入、退场回收（P2）；整体不响应按压 |
| **玻璃控件** | 工具栏按钮、菜单项、tab、分段控件、文件夹/文档行、对话框按钮、任务勾选框、样式单选 | 悬停、按压、选中态、勾选动效（P0/P2） |

> 控件不单独加 `backdrop-filter` 或 SVG 位移图。控件叠在玻璃面之上，靠半透明高光与形变获得「玻璃上的水滴」感；给几十个按钮逐个加折射滤镜会直接击穿性能预算。

---

## 2. 设计令牌

所有令牌只在 `html[data-skin="liquid-glass"]` 下生效；其他皮肤、网页端、Android 完全不受影响。

### 2.1 时长与缓动

| 令牌 | 值 | 用途 |
|---|---|---|
| `--lg-dur-press` | `80ms` | 按下收缩（快，先给反馈） |
| `--lg-dur-release` | `240ms` | 释放回弹（慢，带轻微过冲） |
| `--lg-dur-hover` | `120ms` | 悬停进入 |
| `--lg-dur-hover-out` | `180ms` | 悬停离开（留一点余温） |
| `--lg-dur-quick` | `120ms` | 退场、勾选填色、主题切换兜底 |
| `--lg-dur-base` | `180ms` | toast 入场、对话框入场、主题交叉淡入 |
| `--lg-dur-slow` | `240ms` | tab 指示条、分段指示块 |
| `--lg-dur-panel` | `260ms` | 面板滑入 |
| `--lg-dur-panel-out` | `180ms` | 面板退场 |
| `--lg-dur-menu` | `170ms` | 菜单生长 |
| `--lg-dur-menu-out` | `110ms` | 菜单回收 |
| `--lg-dur-dialog-out` | `140ms` | 对话框退场 |
| `--lg-ease-press` | `cubic-bezier(.2,.7,.3,1)` | 按下：快出慢收 |
| `--lg-ease-back` | `cubic-bezier(.34,1.42,.64,1)` | 回弹：约 3–4% 过冲，按形变区间折算后视觉过冲 ≤1.2% |
| `--lg-ease-glide` | `cubic-bezier(.22,1,.36,1)` | 滑入/指示条：长尾减速 |
| `--lg-ease-enter` | `cubic-bezier(.18,.9,.22,1.04)` | 浮层生长：1–2% 过冲 |
| `--lg-ease-exit` | `cubic-bezier(.4,0,.92,.4)` | 退场：加速离开，不拖泥带水 |
| `--lg-ease-standard` | `cubic-bezier(.4,0,.2,1)` | 主题/皮肤交叉淡入 |
| `--lg-dur-drift` | `42000ms` | 环境光漂移一个来回 |

**过冲上限**：任何回弹的视觉过冲不超过**当前目标尺度**的 **1.2%**。这里的「目标尺度」是释放时要回到的值：按钮带悬停时目标为 `1.015`，峰值约 `1.018`，上限 `1.015 × 1.012 ≈ 1.027`；无悬停时目标为 `1`，峰值约 `1.002`，上限 `1.012`；勾选框从 `0.86` 回到 `1`，峰值约 `1.008`，上限 `1.012`。不允许出现明显「弹跳两下」的果冻感——液态玻璃是黏的，不是橡皮球。

### 2.2 形变范围

| 控件类型 | 悬停 scale | 按下 scale | 说明 |
|---|---|---|---|
| 文字/图标按钮（≥32px，如 `.toolbar button`、`.dialog-actions button`） | `1.015` | `0.965` | 主力手感 |
| 微型图标按钮（24–32px，如 `.panel-tab`、`.ai-history-action`） | `1.03` | `0.94` | 小目标需要更明显的位移才看得见 |
| 整行菜单项（`.toolbar-menu button`） | 不缩放 | `0.99` | 整行缩放会让文字发虚，只用底色与 1px 下压 |
| 任务勾选框（`.task-box`，15px） | `1.06` | `0.86` | 小方块的「捏一下」 |
| 分段控件/标签指示块 | — | `scaleX(.98)` | 指示块自身压缩，文字不动 |
| 结构玻璃面 | 不缩放 | 不缩放 | 只接受 P1 高光 |
| 浮层玻璃面 | — | 不缩放 | 入场 `scale(.95/.96)`，入场结束即固定 |

### 2.3 材质透明度（浅色 / 深色）

| 状态 | 浅色 | 深色 |
|---|---|---|
| 悬停底色 | 白 `38% → 12%` 渐变 + 强调色 `7%` | 白 `10% → 3%` 渐变 + 强调色 `10%` |
| 按压底色 | 悬停底色 + 强调色 `6%` | 悬停底色 + 强调色 `8%` |
| 持续选中（`aria-pressed=true` / `aria-checked=true`） | 强调色 `12%` + 内描边 `18%` | 强调色 `14%` + 内描边 `22%` |
| 指针高光中心 | 白 `16%`（大面）/ `30%`（控件） | 苔白 `10%`（大面）/ `18%`（控件） |
| 顶部高光 | `rgba(255,255,255,.95)` | `rgba(214,238,206,.34)` |
| 侧边高光 | `rgba(255,255,255,.42)` | `rgba(214,238,206,.12)` |
| 底部高光 | `rgba(255,255,255,.24)` | `rgba(0,0,0,.28)` |
| 按压时顶部高光 | `rgba(255,255,255,1)` | `rgba(214,238,206,.48)` |
| 按压时侧边高光 | `rgba(255,255,255,.52)` | `rgba(214,238,206,.22)` |

> 硬规则：液态玻璃下**禁止出现不透明 hover 背景**。任何 `background: var(--hover-bg)`、`background: var(--wash)`、`background: var(--paper)` 的控件态，都必须在 `html[data-skin="liquid-glass"]` 作用域内换成上述半透明配方。悬停时背后的环境光细纹必须仍然可见。

---

## 3. P0：按压与悬停

### 3.1 悬停：从「实色块」改为「玻璃上的薄光」

现状 `web/skins.css:34-35` 的 `button:hover{background:var(--hover-bg)}` 在浅色下是 `#e9ece4`、深色下是 `#34412d`，都是不透明色。玻璃面被这一小块实色盖住，悬停越明显越像塑料。

**替换规则**（按优先级）：

1. **首选**：在控件背景之上、文字之下放一层覆盖层（伪元素或子层），用 `opacity` 从 0 → 1 过渡到下面的配方。覆盖层 `border-radius: inherit`，不接收指针事件。
2. **覆盖层不可用时**（伪元素已被占用，如 `.task-box::after` 是勾、`#style-toggle::after` 是箭头）：底色瞬时切换，不做补间；形变仍由 `transform` 承担。
3. **禁止**：直接过渡 `background-image`、`box-shadow`、`backdrop-filter`；这些都会触发布局外的重绘或滤镜重采样。

悬停配方（浅色）：

```css
linear-gradient(180deg, rgba(255,255,255,.38), rgba(255,255,255,.12)),
linear-gradient(rgba(82,107,82,.07), rgba(82,107,82,.07))
```

深色：

```css
linear-gradient(180deg, rgba(255,255,255,.10), rgba(255,255,255,.03)),
linear-gradient(rgba(193,216,176,.10), rgba(193,216,176,.10))
```

同时补一条内侧顶光 `inset 0 1px 0 rgba(255,255,255,.72)`（深色 `.22`），让悬停像「光从上方擦过边缘」，而不是整块变亮。

**菜单项/整行控件**：不加 `scale`，底色覆盖层从行内 `8px` 内缩，圆角 `8px`；悬停与选中都用半透明，避免整行变成实心色条。

**选中态替换清单**（全部改为半透明强调色 + 内描边）：

- `.toolbar button[aria-pressed=true]`
- `.toolbar-menu button[aria-pressed=true]`
- `#outline button.active`
- `.folder-chip > button.chip-name.active`
- `.style-list button[aria-checked=true]`
- `.mode-switch button[aria-pressed=true]`、`.agent-switch button[aria-pressed=true]`

**悬停时序**：进入 `120ms`（`--lg-ease-glide`），离开 `180ms`（线性或 `--lg-ease-standard`）。只对 `(hover:hover) and (pointer:fine)` 生效；触屏不出现悬停态。

### 3.2 按压：体积收缩 + 边缘增厚

按下时不做「颜色变深」这一件事，而是三件事同时发生：

1. **体积**：按 2.2 的 scale 收缩，`80ms` 内完成，使用 `--lg-ease-press`。
2. **边缘**：顶部高光升到最大（浅色 `1`，深色 `.48`），侧边高光提高约 25%；底部内侧加一层 `inset 0 -1px 0 rgba(0,0,0,.06)`（浅色）/ `rgba(0,0,0,.20)`（深色），模拟玻璃被压薄后底部收暗。
3. **高光**：指针高光半径缩到原来的 `0.8` 倍、中心亮度提高 15%；这由同一个覆盖层完成，不新增滤镜。

释放时 `240ms` 用 `--lg-ease-back` 回到 `1`，过冲不超过 `1.2%`。长按超过 `400ms` 保持按压缩小态，不呼吸、不脉冲。

**键盘等价**：`Space` 按住时按钮应出现同样的按压缩小；`Enter` 触发的一次性动作至少有一次 `80ms` 的压下-回弹。`focus-visible` 的 2px 焦点环保留，但改为外发光（`0 0 0 2px var(--focus-ring), 0 0 12px rgba(82,107,82,.25)`），不参与动画。

**禁用态**：不缩放、不高光、不响应指针；沿用现有 `opacity:.35`。

### 3.3 P0 验收标准

| 编号 | 操作 | 通过标准 |
|---|---|---|
| P0-1 | 悬停任一工具栏按钮 | 背景仍能透出背后环境光细纹；计算样式里没有不透明 `rgb()` 背景；没有出现方形实色块 |
| P0-2 | 慢动作录制按下/释放 | 按下在 ≤100ms 内到达 `0.965`；释放回到悬停目标（按钮 `1.015`）的峰值不超过 `1.015 × 1.012 ≈ 1.027`；无悬停时回到 `1` 的峰值不超过 `1.012`；无二次弹跳 |
| P0-3 | 键盘 `Space` 按住按钮 | 出现与鼠标按下相同的收缩与边缘变化；焦点环不闪 |
| P0-4 | 悬停 `aria-pressed=true` 的按钮 | 选中态是半透明强调色，不是 `--wash` 实色；与悬停态能区分但不叠加成实心 |
| P0-5 | 触屏模拟（coarse pointer） | 不出现悬停高光；按下仍有 0.965 收缩 |
| P0-6 | 对比度抽查 | 玻璃面上的正文/按钮文字在浅色与深色下均 ≥ 4.5:1；高光不得把文字洗白 |

---

## 4. P1：指针高光与折射跟随

### 4.1 光的形态

指针高光不是一层均匀提亮，而是**两层同源径向光**：

- **主光**：跟随指针，半径 `240px`（结构面）/ `80px`（控件），中心白 `16%`（结构面）/ `30%`（控件），深色苔白 `10%` / `18%`，在 `72%` 处衰减到透明。
- **折射尾迹**：比主光慢约 70–90ms，沿指针运动反方向偏移 `6–14px`，半径为主光的 `1.4` 倍，透明度为主光的 `35–45%`，色相偏环境光里的冷色（浅色 `rgba(188,214,210,.08)`，深色 `rgba(150,210,200,.06)`）。它模拟「光穿过有厚度的玻璃后，在另一侧散开的一点冷光」，是液态感的关键；没有它，高光只是一个手电筒。

两层都写在玻璃面已有的 `background` / `::before` 背景里，**不改位移图**：

```css
background:
  radial-gradient(240px circle at var(--lg-mx,50%) var(--lg-my,50%),
    rgba(255,255,255,.16), rgba(255,255,255,.05) 42%, transparent 72%),
  radial-gradient(340px circle at var(--lg-tx,50%) var(--lg-ty,50%),
    rgba(188,214,210,.08), transparent 72%),
  var(--lg-tint);
```

### 4.2 跟随与节流

- **一个监听器**：`document` 上挂一个 `pointermove`（`passive:true`），用 `closest(GLASS_SELECTOR)` 找到当前玻璃面；只给**最内层的一个**元素写 `--lg-mx/--lg-my/--lg-tx/--lg-ty`，不同时点亮 17 个面。
- **一个 rAF 循环**：指针移动只置脏标记；rAF 中最多每 2 帧写一次（约 30fps）。主光用 `0.24` 的插值系数追指针，尾迹用 `0.12` 追主光，形成约 70ms 的滞后。指针静止 120ms 后停止循环。
- **矩形缓存**：`pointerenter` 时缓存一次 `getBoundingClientRect()`，`scroll`/`resize` 时失效并重取；rAF 内不做布局读取。
- **进入/离开**：进入 `140ms` 淡入（`opacity`），离开 `220ms` 淡出；不做缩放。
- **绝不重建位移图**：`pointermove` 不调用 `buildGlassField`、不改 `feImage.href`、不改 `feDisplacementMap.scale`。验收时 DevTools 里 `feImage` 的 `href` 在一次指针扫过中必须保持不变。

### 4.3 边缘增强（只在大面上）

结构玻璃面的折射带在边缘 `9–40px`（`glassParams`）。指针靠近边缘时，高光可以更亮，以强调「光被圆角弯折」：

```text
edge = 1 - min(到最近边的距离 / 96px, 1)
主光中心透明度 = 基础值 × (0.75 + 0.5 × edge)
```

只在指针距离任一边 ≤96px 时计算，纯 JS 算术，不读布局；计算频率仍受 30fps 上限约束。浮层与控件不做边缘增强，避免菜单文字被高光干扰。

### 4.4 性能与降级

- 高光更新只改 CSS 自定义属性，进而只重绘该面的 `background`；**不触发** `backdrop-filter` 重新采样、不触发 SVG 滤镜重算。
- 宽度 > 900px 或高度 > 600px 的面降到 24fps；同一时刻只允许一个面有高光。
- `prefers-reduced-motion: reduce`：关闭跟随与尾迹（`opacity:0`），保留静态悬停底色。
- 触屏/粗指针：关闭高光，按下时只给按压缩放。

### 4.5 P1 验收标准

| 编号 | 操作 | 通过标准 |
|---|---|---|
| P1-1 | 指针在顶栏/侧栏上匀速扫过 5s | 高光连续跟随，肉眼无跳格；尾迹始终落后主光一小段，不反向 |
| P1-2 | DevTools 观察 SVG | 扫过期间 `feImage[href]` 不变；无新的 PNG data URL；无 Canvas 绘制 |
| P1-3 | Performance 面板 | 指针扫过 5s：Layout 次数接近 0，Scripting < 5%，无 >50ms 长任务，FPS ≥ 55 |
| P1-4 | 指针快速移出玻璃面 | 高光在 220ms 内淡出，不残留；再次进入从 0 淡入 |
| P1-5 | 同时悬停嵌套玻璃（工具栏里的按钮） | 只有最内层控件或最外层结构面之一发光，不同时亮两层 |
| P1-6 | 减少动态效果 | 高光关闭，玻璃材质与悬停底色仍正常 |

---

## 5. P2：状态切换动效

### 5.1 菜单：从触发点生长

菜单当前用 `hidden` 瞬开瞬关（`web/app.js:3349-3361`）。改为：

- **打开**：先移除 `hidden`，在同一帧设置 `transform-origin` 为触发按钮中心（相对菜单左上角，`clamp` 到距边 ≥12px），再从 `scale(.95) translateY(-6px)`、`opacity:0` 生长到 `scale(1) translateY(0)`、`opacity:1`，`170ms`，`--lg-ease-enter`。
- **关闭**：加 `data-lg-closing`，`110ms` 内 `scale(.98) translateY(-3px)`、`opacity:0`，结束再设 `hidden`；关闭期间 `pointer-events:none`，防止连点。焦点可以立即回到触发按钮，不必等动画结束。
- **二级列表**（`#style-list`）：`120ms` 的 `opacity` + `scaleY(.96)`（`transform-origin: top`），容器高度瞬时让位；不为了高度做 layout 动画。它是小菜单，高度跳变可接受，换来的是一条硬性性能规则：不做 `height/max-height` 过渡。
- **菜单项余波（可选，默认开）**：打开时前 5 项以 `14ms` 间隔依次从 `translateY(4px)`、`opacity:.6` 进入；总延迟不超过 `70ms`。减少动态效果时关闭。
- **纯 CSS 兜底**：如果 Electron 的 Chromium 支持 `@starting-style` 与 `transition-behavior: allow-discrete`，打开动画可以完全由 CSS 完成；关闭仍需上面的短助手，因为 `hidden` 会立即 `display:none`。

`transform-origin` 计算（实现口径）：

```text
x = clamp(triggerCenterX - menuRect.left, 12, menuRect.width - 12)
y = clamp(triggerCenterY - menuRect.top,  12, menuRect.height - 12)
--lg-origin: xpx ypx
```

右侧锚定的「⋯」菜单若拿不到触发点，回退 `100% 0`；左侧「格式 ⋯」回退 `0 0`。

### 5.2 面板与抽屉：滑入而不是闪现

| 形态 | 打开 | 关闭 |
|---|---|---|
| AI 面板停靠/浮动（`body[data-dock="docked|floating"]`） | `translateX(18px)`（右侧）/ `-18px`（左侧）+ `opacity .86 → 1`，`260ms`，`--lg-ease-glide` | `160–180ms`，`translateX(12px)` + 淡出 |
| AI 面板抽屉（`data-dock="drawer"`） | `translateX(100%) → 0`，`280ms`，`--lg-ease-glide` | `200ms`，`translateX(40%)` + 淡出 |
| `.ai-history-drawer` | `translateY(12px)` + 淡入，`160ms` | `120ms` 淡出 |
| 移动端 `.sidebar` | 沿用现有 `translateX(-102%) → 0`，时长统一为 `240ms`，遮罩同步 `opacity 0 → 1` | `180ms` |
| 控制台文档抽屉（`.doc-drawer`） | 内容 `translateX(10px)` + 淡入 `180ms`；**列宽瞬时切换** | `140ms` 淡出 |

**面板不做整体缩放**：整体 `scale` 会让内部文字发虚，并让 `backdrop-filter` 在每一帧重新采样整块面板。滑动 `18px` 足够表达「从侧边挤出」，又不会让玻璃面在动画中露出桌面。

**退场口径**：面板的「滑入」是硬要求；「滑出」建议复用菜单/对话框的短退场助手，若首期不引入该助手，允许面板关闭瞬时完成，验收只看入场。不要在首期为了退场把 `hidden` 改成另一套开合状态。

**抽屉的廉价模式**：`data-dock="drawer"` 且视口宽度 < 900px 时，滑动期间给根元素加 `data-lg-motion="cheap"`，临时把 `--lg-filter` 置空、把 `--lg-tint` 的不透明度提高约 15%，动画结束 1 帧后恢复。这样避免整屏 `backdrop-filter` 每帧重采样；恢复时只发生一次材质变化，肉眼几乎不可见。桌面停靠/浮动面板不启用廉价模式。

### 5.3 对话框与遮罩

- **打开**：`dialog[open]` 从 `opacity:0; translateY(10px) scale(.96)` 到 `opacity:1; translateY(0) scale(1)`，`200ms`，`--lg-ease-enter`。
- **遮罩**：`dialog[open]::backdrop` 从 `opacity:0` 到当前色值（浅色 `rgba(36,48,38,.26)`，深色 `rgba(4,8,5,.46)`），`180ms`，`--lg-ease-standard`。保留现有 `backdrop-filter: blur(7px) saturate(1.2)`，它是静态值，不参与动画。
- **关闭**：`140ms` 到 `opacity:0; scale(.98)`；原生 `dialog.close()` 会立即移除，需在关闭前加 `data-lg-closing`，动画结束再 `close(returnValue)`。`Esc` 的 `cancel` 事件同样走这条路径。
- **查找/帮助小窗**：`.find-window` 从 `top` 方向 `translateY(-8px)` + `scale(.97)` 生长，`180ms`；`.help-window` 自身有 `translate(-50%,-50%)` 居中，关键帧必须写成 `translate(-50%,-50%) scale(.96)` 到 `translate(-50%,-50%) scale(1)`，不能把居中位移丢掉。

### 5.4 Toast：轻弹，不蹦跳

现有 toast 只有 `opacity .2s`（`web/styles.css:33`、`web/app.js:174-179`）。改为：

```css
#toast{
  transform: translate(-50%, 10px) scale(.97);
  transition: opacity 160ms var(--lg-ease-exit), transform 160ms var(--lg-ease-exit);
}
#toast.show{
  transform: translate(-50%, 0) scale(1);
  transition: opacity 180ms var(--lg-ease-enter), transform 180ms var(--lg-ease-back);
}
```

- 入场 `180ms`，位移 `10px`，过冲不超过 `1.1%`。
- 退场 `160ms`，向下 `10px` 并淡出；不左右晃。
- 连续 toast 只更新文字，不重放入场动画（现有 2.5s 计时器不变）。

### 5.5 Tab 指示条：连续滑动

`#panel-tabs` 目前只是给选中按钮换底色（`web/styles.css:717-718`）。新增一条 **2px 发光下划线**：

- 位置：`#panel-tabs` 底部 `2px`，距左右端点各内缩 `8px`。
- 形态：`linear-gradient(90deg, transparent, var(--accent) 28%, var(--accent) 72%, transparent)`，圆角 `2px`，静态外发光 `0 0 8px rgba(82,107,82,.35)`。
- 动效：`240ms`，`--lg-ease-glide`，只动 `transform`。
- 实现：FLIP。切换时测量新旧 tab 的 `offsetLeft/offsetWidth`，把指示条宽度设为目标宽度（一次性），再用 `translateX` 从旧位置滑到新位置；宽度变化用 `scaleX(旧宽/新宽)` 在动画中过渡到 `1`，避免圆角在滑动中被拉扁。
- 快速连点三个 tab：指示条从当前位置继续滑，不瞬移、不排队。
- 选中 tab 的文字/图标颜色可以在 `140ms` 内过渡（小面积文字，允许 `color` 过渡）；禁止给 tab 背景做整块滑动实色块。

### 5.6 勾选、单选与分段开关

- **任务勾选框**（`.task-box`）：未选中 → 选中时，底色与边框 `120ms` 过渡到强调色；勾号 `::after` 从 `rotate(-45deg) scale(.3)`、`opacity:0` 到 `rotate(-45deg) scale(1)`、`opacity:1`，`160ms`，`--lg-ease-back`。按下时整体 `scale(.86)`，`80ms`。
- **样式单选**（`.style-list button[aria-checked=true]::before` 圆点）：圆点 `scale(0) → 1`，`140ms`，`--lg-ease-back`；选中行用半透明强调色，不用 `--wash`。
- **分段控件**（`.mode-switch` / `.agent-switch`）：新增一个滑动的指示块，`200ms`，`--lg-ease-glide`；按下时指示块 `scaleX(.98)`，`120ms`；文字不缩放。
- **开关类语义**：本仓库目前没有 `role="switch"` 控件；未来新增开关时复用「指示块滑动 + 轨道半透明填色」的参数，不另造一套时长。

### 5.7 主题与皮肤切换：交叉淡入，不硬切

现状 `setTheme` / `applyStyle` 直接改 `data-theme` / `data-skin`（`web/app.js:3214-3253`），在 17 个 `backdrop-filter` 面同时存在时会出现一帧硬切。

- **首选**：用 Chromium 的 View Transitions。`document.startViewTransition(() => setTheme(...))`，交叉淡入 `180ms`；皮肤切换 `220ms`，`--lg-ease-standard`。
- **规则**：交叉淡入只动 `opacity`；`::view-transition-old(root)` / `::view-transition-new(root)` 的 `animation-duration` 分别设 `180ms` / `220ms`；不自定义位移、不缩放整页。
- **兜底**（不支持 View Transitions）：在根节点盖一层全屏 `lg-theme-veil`，颜色取目标主题 `--bg`，`120ms` 内 `opacity 0 → .32 → 0`，属性在新旧中点切换。它是一次性的遮罩，不是每帧滤镜。
- **减少动态效果**：直接切换，无交叉淡入、无遮罩。

### 5.8 P2 验收标准

| 编号 | 操作 | 通过标准 |
|---|---|---|
| P2-1 | 从「⋯」打开菜单 | 第一帧能看到菜单从按钮方向长出；菜单离触发点最近的角在动画期间位移 ≤2px；无整块瞬现 |
| P2-2 | 关闭菜单 | 在 ≤120ms 内回收并设置 `hidden`；回收期间点击不会误触菜单项 |
| P2-3 | 打开/关闭 AI 面板 | 停靠态滑动约 18px，抽屉态整宽滑入；面板内文字在动画中不发虚；关闭若实现退场则 ≤200ms，首期允许瞬时 |
| P2-4 | 打开对话框并 `Esc` | 对话框 `scale + fade` 进入；遮罩同步淡入；`Esc` 后退场 ≤150ms 再真正关闭 |
| P2-5 | 连续触发 3 次 toast | 每次从下方 10px 轻弹进入；连续触发不叠加多个 toast，不重复入场 |
| P2-6 | 快速点击三个侧栏 tab | 指示条连续滑动，始终只有一条，不瞬移、不残影；位置与当前 tab 对齐误差 ≤1px |
| P2-7 | 勾选任务、切换样式单选、切分段控件 | 勾号/圆点有 140–160ms 生长；分段指示块 200ms 滑动；无实色块闪一下 |
| P2-8 | 切换浅色/深色、切换皮肤 | 无白闪/黑闪；交叉淡入 ≤220ms；减少动态效果下立即完成 |

---

## 6. P3：材质活性

### 6.1 环境光漂移

`.lg-ambient` 现在是固定不动的全屏渐变（`web/skins.css:135`）。让它极慢地漂移，玻璃边缘的细纹会随之轻微流动，材质才「活」：

- 容器改为 `inset:-48px`，避免位移时露出边缘。
- 动画：`translate3d(-8px,-6px,0) scale(1.02)` ↔ `translate3d(8px,6px,0) scale(1.02)`，`42s`，`ease-in-out`，`infinite alternate`。
- 只动 `transform`；不动 `background-position`（那会每帧重绘整屏渐变）。
- 页面隐藏（`document.hidden`）或窗口失焦时 `animation-play-state: paused`；减少动态效果时固定在第一帧。
- 不做指针视差。指针响应已经由 P1 的高光承担，环境光再跟着动会让整页「晕」。

### 6.2 拖动改宽时的折射更新

现状：`ResizeObserver` → `120ms` 防抖 → 重建位移图（`web/liquid-glass.js:158-181,212-213`）。连续拖动时防抖会不断取消，位移图靠 `preserveAspectRatio="none"` 被横向拉伸——这其实是**想要的液态拉伸**，不应在拖动中反复重建。

规则：

1. 指针按在 `.ai-panel-gutter` / `.doc-drawer-gutter` 上时，根元素加 `data-lg-resizing="true"`。
2. 拖动期间 `refresh` 直接返回，不重建；已有位移图随元素拉伸，边缘折射带略变宽，读作「玻璃被拉长」。
3. 指针释放后 `80ms` 重建一次；若尺寸变化 <8px 则跳过。
4. 重新生成时用 `offsetWidth/offsetHeight`（布局尺寸），**不要用 `getBoundingClientRect()`**：入场 `scale(.95)` 或滑动 `translateX` 期间，`getBoundingClientRect()` 会返回变换后的尺寸，生成的位移图会被永久拉伸，造成文字边缘发虚。
5. 面板入场/退场动画期间不重建；等 `transitionend` 后 `32ms` 再补一次。
6. 位移图缓存仍按 2px 取整、上限 40 条（沿用现有实现），避免拖动时缓存爆炸。

### 6.3 边缘色散与厚度

当前只有四条 inset 高光，玻璃看起来像「一片透明塑料」。补两件事：

**厚度**：在原有四条边光之外，加一层短距离内阴影，模拟玻璃边缘的厚壁：

```css
inset 0 3px 8px -6px var(--lg-caustic)
```

浅色 `--lg-caustic: rgba(255,255,255,.18)`，深色 `rgba(214,238,206,.10)`。这是静态阴影，不参与动画。

**色散**：只在**控件的悬停/按压态**加 1px 冷暖边，模拟白光穿过玻璃边缘的分离；结构大面不加，避免文字边缘出现彩色描边。

- 浅色：`inset 1px 1px 0 rgba(255,196,128,.10)`（暖）+ `inset -1px -1px 0 rgba(140,206,255,.09)`（冷）
- 深色：暖 `.08`、冷 `.07`
- 色散是状态材质，**不做过渡动画**；状态切换时直接替换，避免彩色边在动画中流动。

**模糊分层**（回应「透明塑料」）：

| 层级 | 令牌 | 值 |
|---|---|---|
| 结构玻璃面（7 个） | `--lg-blur` | `blur(1.2px) saturate(1.55) brightness(1.04)`；深色 `saturate(1.45) brightness(.98)` |
| 浮层玻璃面（菜单/对话框/toast 等） | `--lg-blur-float` | `blur(7px) saturate(1.6) brightness(1.03)`；深色 `blur(7px) saturate(1.45) brightness(.98)` |

结构面只轻微加模糊，主要靠折射与高光；浮层才用真模糊，把「浮在内容之上」的层次拉开。这样不会把 7 个常驻结构面的 `backdrop-filter` 成本同时抬高。

**折射强度上限**：沿用 `glassParams` 的 `bezel 9–40px`、`strength 12–52`（`web/liquid-glass.js:34-39`）。不为「更玻璃」继续加粗：`bezel` 超过 `40px` 会开始把顶栏/菜单文字的底衬撕开，`strength` 超过 `52` 会让细横线抖动。

### 6.4 P3 验收标准

| 编号 | 操作 | 通过标准 |
|---|---|---|
| P3-1 | 静置观察 20s | 环境光有极慢的位移感，但不抢正文；窗口边缘不露底、不闪边 |
| P3-2 | 拖动 AI 面板宽度 300px | 拖动期间位移图 `href` 不变；松手后 ≤120ms 内更新一次；玻璃边缘的拉伸自然，无逐帧抖动 |
| P3-3 | 打开菜单后立即检查文字 | 菜单文字边缘无永久性发虚（说明未被入场 `scale` 污染位移图） |
| P3-4 | 观察浮层与结构面 | 浮层明显更「厚」、背景更糊；结构面仍能读出背后的环境光细纹 |
| P3-5 | 悬停/按下控件 | 边缘出现极淡的冷暖分离，不形成彩色描边；大面板上没有色散 |
| P3-6 | 页面切到后台再回来 | 环境光动画暂停后继续，无跳帧式突然位移 |

---

## 7. 性能与降级护栏

### 7.1 属性白名单

| 属性 | 规则 |
|---|---|
| `transform` | **允许**，所有位移/缩放/滑动的主通道 |
| `opacity` | **允许**，所有淡入淡出的主通道 |
| `background-color` / `color` | **仅小控件**（<40px 且不带 `backdrop-filter`）允许 ≤150ms 过渡；玻璃面禁止 |
| `background-image` / `box-shadow` | **禁止过渡**；只能做状态替换（瞬时） |
| `filter` / `backdrop-filter` | **绝对禁止动画**；包括 hover、press、入场、主题切换 |
| `width` / `height` / `top` / `left` / `max-height` | **禁止过渡**；尺寸只允许在拖动时直接跟随指针（非动画） |
| `clip-path` | **禁止动画** |

### 7.2 运行时预算

- 同一时刻最多 **1 个** 指针高光面、最多 **2 个** 玻璃面在做 `transform` 动画。
- `will-change: transform` 只在按压/入场期间由类名临时加上，结束后 `300ms` 移除；**不允许**给 17 个面静态写 `will-change`。
- 指针循环只有一个 rAF；静止 120ms 自动停止；`visibilitychange` 与 `window.blur` 时暂停。
- 位移图重建：拖动中 0 次，释放后 1 次；尺寸变化 <8px 不重建；缓存上限 40 条。
- 参考机（项目日常桌面环境）目标：交互期间 FPS ≥ 55，单次长任务 <50ms，Scripting <5%。

### 7.3 减少动态效果（保留材质，关闭动效）

现有全局规则只关了 `transition`，**没有关 `animation`**（`web/styles.css:33`），新增的关键帧动画必须自己处理。降级矩阵：

| 项目 | `prefers-reduced-motion: reduce` 下 |
|---|---|
| 玻璃材质（折射、模糊、边光、环境光） | **保留**，静态呈现 |
| 按压/回弹 | 关闭；状态直接切换 |
| 悬停高光 | 关闭跟随与尾迹；保留静态半透明悬停底色 |
| 菜单/面板/对话框/toast 入场 | 直接到最终态，无动画 |
| tab 指示条 / 分段指示块 | 直接跳到目标位置 |
| 主题/皮肤交叉淡入 | 直接切换 |
| 环境光漂移 | 暂停在第一帧 |
| 指针高光 | 关闭 |

实现建议：新增动画统一包在 `@media (prefers-reduced-motion: no-preference)` 内，或在 `reduce` 下用 `animation:none !important` 与 `transition-duration:1ms !important` 双保险。不要依赖现有那条只关 `transition` 的全局规则。

### 7.4 其他降级

- **粗指针 / 触屏**：无 hover、无指针高光；按压仍给 0.965 收缩与边缘变化。
- **减少透明度**（若 `prefers-reduced-transparency: reduce` 可用）：把玻璃 `--lg-tint` 提高到约 `92%` 不透明、`--lg-blur` 置 `none`，保留 1px 边光与圆角；折射图可保留。
- **滤镜未就绪**：沿用 `var(--lg-filter,)` 空回退，先显示磨砂，不阻塞交互。
- **低帧率保护**：如果连续 1s 内检测到平均帧间隔 >28ms，自动关闭指针尾迹（保留主光）并暂停环境光；恢复后不自动重开，避免抖动。

### 7.5 护栏验收

| 编号 | 检查 | 通过标准 |
|---|---|---|
| G-1 | 源码审计 | 液态玻璃作用域内没有 `transition`/`animation` 命中 `filter`、`backdrop-filter`、`box-shadow`、`background-image`、`width`、`height` |
| G-2 | 5s 指针扫过 Performance | 无 Layout 抖动，Scripting <5%，无 >50ms 长任务 |
| G-3 | 5s 连续交互（点按、开菜单、切 tab） | FPS ≥55；同时动画的玻璃面 ≤2 |
| G-4 | DevTools 渲染面板模拟 `prefers-reduced-motion` | 所有动效关闭，玻璃材质仍可见，无内容消失 |
| G-5 | 触摸模拟 | 无悬停高光；按压反馈仍在 |
| G-6 | 后台/前台切换 | 环境光与指针循环暂停后恢复，无累积漂移 |

---

## 8. 落地映射（不改代码，仅给实现口径）

| 文件 | 需要做的事 |
|---|---|
| `web/skins.css` | 在 `html[data-skin="liquid-glass"]` 段内新增令牌、悬停/选中替换、按压规则、关键帧、`prefers-reduced-motion` 覆盖；把浮层的 `--lg-blur` 换成 `--lg-blur-float` |
| `web/styles.css` | 只加基础几何：`#panel-tabs` 定位上下文、tab 指示条元素样式、`dialog[open]` 动画起点；所有皮肤相关值仍放 `skins.css` |
| `web/liquid-glass.js` | 指针 rAF 循环、最内层玻璃面解析、矩形缓存、`data-lg-resizing` 抑制重建、改用 `offsetWidth/offsetHeight`、拖动结束 80ms 重建 |
| `web/app.js` | 菜单打开时写 `--lg-origin`；菜单/对话框/面板短退场助手（保留 `hidden` 语义）；tab 指示条 FLIP；主题/皮肤 View Transition 包装 |
| `tests/web/*.py` | 建议新增 `liquid_glass_interaction_test.py`：用 Playwright 检查计算样式（无 `filter` 过渡）、指针扫过时 `feImage.href` 不变、reduced-motion 下动画为 none、tab 指示条位置与选中项一致 |

**不要做**：

- 不给按钮加 `backdrop-filter` 或 SVG 位移图。
- 不在 `pointermove` 里重建位移图。
- 不对结构玻璃面做整体 `scale`。
- 不把 `hidden` 改成会影响现有键盘/焦点逻辑的另一套开合状态；短退场必须保留 `hidden` 的最终语义。
- 不给 17 个面写静态 `will-change`。
- 不用不透明色替换悬停/选中态。

---

## 9. 取舍与未决

1. **菜单关闭动画需要一个小助手**：纯 CSS 无法在 `hidden` 立即生效前播放退场。为了不破坏现有焦点与测试语义，选择「短退场 + 结束后 `hidden`」，而不是重构成 `data-open` 双轨状态。
2. **子菜单高度瞬时让位**：为了守住「不做 layout 动画」，`#style-list` 只做透明度与 `scaleY`，容器高度会瞬间变化。若维护者认为跳变明显，可单独批准 `grid-template-rows` 过渡作为例外。
3. **结构面模糊只从 .7px 提到 1.2px**：更大的模糊会同时抬高 7 个常驻结构面的 `backdrop-filter` 成本；真正的「厚度」交给浮层的 7px 模糊与折射边光。
4. **View Transitions 是一次性全页快照**：主题/皮肤切换时可能有一帧较高的合成成本，但只发生在用户主动切换时，不影响日常输入与滚动；不支持时退回遮罩。
5. **未做**：多指触控的高光、环境光跟随指针、玻璃面上的粒子/噪声、Android/Web 端的折射（本皮肤仍只在 Electron 桌面启用）。

---

## 10. 一页速查

| 项目 | 值 |
|---|---|
| 按下 | 按钮 `0.965` / 微型 `0.94` / 菜单行 `0.99` / 勾选 `0.86`，`80ms`，`cubic-bezier(.2,.7,.3,1)` |
| 释放 | `240ms`，`cubic-bezier(.34,1.42,.64,1)`，过冲 ≤1.2% |
| 悬停 | 按钮 `1.015` / 微型 `1.03` / 勾选 `1.06`，进入 `120ms`，离开 `180ms`；底色必须半透明 |
| 指针高光 | 主光 240px/80px，尾迹慢 70–90ms、偏移 6–14px；rAF 30fps；不重建位移图 |
| 菜单 | 入 `170ms`（`scale .95 + -6px`），出 `110ms`；原点=触发点 |
| 面板 | 停靠 `18px / 260ms`，抽屉 `100% / 280ms`；退场 160–200ms |
| 对话框 | 入 `200ms`（`scale .96 + 10px`），遮罩 `180ms`，出 `140ms` |
| Toast | 入 `180ms`（`translateY 10px + scale .97`），出 `160ms` |
| Tab 指示条 | 高 2px，滑动 `240ms`，`cubic-bezier(.22,1,.36,1)` |
| 勾选/单选 | 勾号 `160ms`，圆点 `140ms`，底色 `120ms` |
| 主题/皮肤 | 交叉淡入 `180ms / 220ms`；减少动态效果时立即 |
| 环境光 | `42s` 往复，位移 ±8/±6px，`scale 1.02`，只动 `transform` |
| 模糊 | 结构面 `1.2px`，浮层 `7px` |
| 折射 | `bezel 9–40px`、`strength 12–52`，尺寸稳定后才重建 |
