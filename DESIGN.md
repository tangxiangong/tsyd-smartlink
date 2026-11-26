# SmartLink 设计规范

应用遵循 NSH 设计指南，外观贴近各平台原生应用：系统字体、原生控件、克制的颜色。
颜色只来自 `theme.json` 与 `theme-platforms.json` 的语义令牌；界面代码（TSX 与 Rust UI）严禁硬编码十六进制、RGBA 或 HSLA 色值。

## 五大平台原生规范

| 平台 | 视觉语言与材质 | 导航与页签 | 表单、卡片与浮层 |
| --- | --- | --- | --- |
| **macOS** | macOS HIG + **Liquid Glass**（macOS 26+ 浮动侧栏、顶栏控制按钮、状态胶囊、下拉菜单与报警浮层使用标准液态玻璃，无多余描边；macOS < 26 回退 AppKit vibrancy/popover 模糊）；内容工作区保持中性实底 | 融合标题栏、侧栏折叠平滑过渡；从侧栏、应用菜单或 `⌘,` 在主工作区打开设置；原生菜单的系统项使用应用内语言词条，侧栏 `⌘B` / `⌃⌘S`；有设备在线时退出需确认；分段胶囊页签 | `borderCurve: "continuous"` 连续圆角、细腻微边界、紧凑桌面密度（32pt 控件 / 28pt 工具栏图标按钮） |
| **Windows** | Windows 11 **Fluent Design** + **Mica**（主窗、帮助窗底层材质）与 **Acrylic**（下拉菜单、日期选择器、浮层使用窗内背景模糊） | 隐藏系统标题栏，应用工具栏即标题栏（保留系统窗口按钮与贴靠布局），不显示 macOS 式菜单栏，快捷键 `Ctrl+B` / `Ctrl+,` / `F1`，`Alt+F4` 与 `Ctrl+Q` 由系统处理并在有设备在线时确认；侧栏与帮助目录采用左侧 3px 主色圆角指示条 + 浅底选中态；**底部 3px 下划线页签**（透明悬停，无外框槽） | Fluent Surface Layering 卡片分层、4px/8px 圆角、输入框底部微强调线与聚焦主色底边线、工作区组合框 |
| **Linux** | 现代 **GNOME / Adwaita** HIG（独立 `linux` 平台令牌，高对比度中性浅/暗层次） | 一体化 HeaderBar，主菜单贴靠工具栏按钮，分段胶囊页签，语言单选按钮 | 克制留白、8px/12px 一致圆角、清晰实底卡片与下拉浮层 |
| **iOS** | iOS HIG + **Liquid Glass**（iOS 26+ 底部浮动设备栏与报警历史胶囊使用标准液态玻璃，iOS < 26 使用 `UIBlurEffect` chrome/regular 模糊），`continuous` 连续圆角 | 首页系统大标题，设备、设置、帮助、添加设备和配对页由 `NavStack` 管理，支持系统返回和侧滑返回，配网中锁定返回 | **无外框 Inset Grouped 圆角分组列表**，系统 `SegmentedControl`、`UIMenu`、`pageSheet`、`DateTimePicker` 和 `AlertDialog`，≥44pt 触控热区 |
| **Android** | **Material Design 3** Surface Container 色彩层级（明暗模式区分 `workspace` / `card` / `muted` 阶梯），状态栏前景色跟随应用内明暗主题 | 设备、设置、帮助、添加设备与配对页统一由 `NavStack` 管理（原生顶栏与返回手势）；通栏设备头 + **Material 下划线页签**；底部设备栏采用 M3 Tonal 胶囊指示器 | 主色分组标题、Outlined 输入框、药丸按钮（`--radius-button` 20dp）与同心递增圆角（`4 / 8 / 16 / 28dp`）、原生按压涟漪（禁用态不触发）、BottomSheet 抓手、≥48dp 触控热区 |

> **内容区清晰可读红线**：实时监护读数卡、波形趋势图、报警条目、数据表格与长表单始终保持高对比度实底，不在内容数据区滥用玻璃或模糊材质。

## 表面阶梯与尺寸层级

表面海拔由底到顶保持清晰单调（窗口底色 → 工作区 → 内容卡片 → 控件与浮层）：

| 层级 | 语义令牌 | 用途 |
| --- | --- | --- |
| 窗口壳 / 侧栏 | `chrome` / `chrome-fill` / `sidebar` | 窗口框架与导航侧栏 |
| 工作区底面 | `workspace` / `background` | 主内容滚动区域的底面 |
| 数据面板 / 卡片 | `card`、`surface`、`surface-muted` | 设备卡片、监护面板、设置分组；`surface-muted` 用于离线或弱化区 |
| 交互控件底面 | `action-surface` / `-hover` / `-pressed` | 描边按钮、选择器触发器；浅色悬停加深、深色悬停提亮 |
| 浮层 / 提示 | `popover` + `floating_surface` | 菜单、日期选择器、Tooltip、紧凑弹窗（Apple 26+ 为 Liquid Glass） |

- **控件尺寸令牌**（TSX 与 Rust 共同读取 `theme.json` / `theme-platforms.json`）：默认 `--control-h`（macOS / Windows 32pt，Linux 34pt，iOS 44pt，Android 48dp）；紧凑图标按钮 `--control-h-sm`（桌面 28pt，移动 44/48pt）；按钮内图标 16pt。
- **圆角**：按钮 `--radius-button`（Android 为 20dp M3 药丸，其余平台跟随控件圆角），通用控件 `--radius`，输入框 `--radius-field`，卡片 `--radius-card`，对话框 `--radius-dialog`，工作区 `--radius-workspace`。
- **字号与字重**：`--text-caption`（12pt，可读下限，禁止低于 12pt）、`--text-footnote`（13pt）、`--text-control`（macOS 13pt / Windows & Linux 14pt / 移动 15pt）、`--text-body`（桌面 14pt / iOS 17pt / Android 16pt）、`--text-heading`（桌面 20pt / Android 24pt / iOS 30pt）、`--text-display-md`（28pt 次读数）、`--text-display-lg`（36pt 监护主读数）。全屏最多两种字重：`SEMIBOLD` 用于标题、重点与监护读数，`REGULAR` / `MEDIUM` 用于正文与标签；读数统一 `tabular-nums`，不再混用 `BOLD`、`EXTRA_BOLD` 或大写加宽字距。
- **间距**：控件内部 4–8pt，同组 12pt，组间 16pt，区块之间 24pt（`gap-6`）。
- **面板不嵌套**：已在对话框或面板内的分区使用 `Section plain`，不再套边框卡片。
- **响应式适配**：设备版本（5 列 → 窄屏 2 列）、电池健康与容量（并排 → 窄屏上下堆叠）、近七日时长（2 列 → 窄屏单列）及泵参数网格均通过 `on_layout` 宽度响应，避免窄屏/移动端挤压。

## 手机端配网与已保存加密密码 UX

- 移动端无串口；蓝牙连接与两种新设备配网（蓝牙 BLE、热点 SoftAP）在 iOS 与 Android 均可用，词条中“电脑 / computer”统一改写为“手机 / phone”。
- 是否已保存由配网控制器的 `capabilities.currentWifiPasswordSaved` 决定（且 `currentWifiSsid` 与待配网 SSID 一致）。界面不自行记录：成功回执 `wifiPasswordSaved` 置为已保存，`forgetSavedPassword(ssid)` 与已保存密码失效时置为未保存。
- 已保存时：展示“已加密保存”状态行与就绪提示，免输入直接配网（提交 `{ kind: "savedPassword", expectedSsid }`），并提供“更换密码”与“忘记已保存密码”行操作。
- 首次输入或更换密码时：底部提示配网成功后加密保存；已保存过时可随时切回“使用已保存密码”。密码上限 32 字节，与设备固件一致。
- 已保存密码被拒（`wifiAuthenticationFailed` / `wifiCredentialsRejected`）或本机不可读（`hostWifiCredentialsUnavailable`，非 SSID 变化）：回退到空白的手动输入，高亮输入框并分别提示“验证失败”或“已不可用”。

## 强调与状态语义

- 每个页面或弹窗最多一个实心主操作（TSX `variant="primary"`，Rust `ButtonStyle::Accent`）。其他命令用描边按钮（`outline` / `ButtonStyle::Outline`），导航与工具栏用 `quiet`。
- 状态色只表达状态：成功、警告、故障、信息。正常读数保持中性，只有警告或无效读数使用告警表面，并用状态点加文字说明，不只依赖颜色。
- 空状态统一使用 `EmptyState`（图标、标题、说明、可选操作）；一个页面只出现一个空状态。
- 总览页无设备时显示连接方式卡片（整卡可按）与“首次连接”三步说明。

## 控件层

- **TSX**：`src/ui/appearance.ts` 集中管理五平台材质与圆角策略；`src/ui/motion.ts` 集中管理动效时长令牌；`src/ui/controls.tsx` 提供 `Action`、`Badge`、`SignalBars`、`Spinner`、`Section`、`Field`、`Choice`、`DateChoice`、`Toggle`、`CheckOption`、`RadioChoices`、`Segments`、`Modal`、`CompactDialog`、`Notice`、`EmptyState`、`NavigationRow`；`src/ui/mobile-form.tsx` 提供手机端原生分组表单与操作行；`src/ui/gallery.tsx` 提供 TSX 与 Rust 控件并排展示页（桌面 `⌘⇧G` / `Ctrl+Shift+G` 或调试入口打开）。页面不绕过 `src/ui/` 直接拼装底层控件。
- **Rust**：`crates/smartlink-native/src/ui/` 提供统一的 `Tone`、`ButtonStyle`、`button()`、`badge()`、`panel()`、`floating_surface()`、`tooltip_box()`、`notice()`、`readout()`、`signal_meter()` 与排版/动效令牌；`shell`、`device`、`logs`、`monitor`、`alarms` 均从 `crate::ui` 组合，不再各自复制样式函数。

## 动效清单

动效时长统一分为三档：`motion-fast`（100ms，悬停/按压）、`motion-base`（150ms，控件状态/浮层/折叠）、`motion-slow`（200ms，侧栏与页面切换）；按压缩放 `--press-scale`（0.97）与 `--icon-press-scale`（0.95）。实时监护数值禁止做滚动计数动画。

| 变化 | 工具 | 参数 |
| --- | --- | --- |
| 按钮、页签悬停与按下 | `transition-colors` + `transition-transform`，悬停切换状态底色，按下加深底色并缩放到 `0.97`（图标按钮 `0.95`） | `motion-fast` (100ms ease-out) |
| 列表行、设备卡、表格行悬停与按下 | `transition-colors`，按下铺底色（不缩放） | `motion-fast` (100ms ease-out) |
| 开关拨动、折叠面板箭头旋转 | `transition-transform` | `motion-base` (150ms ease-out) |
| 进行中（扫描、连接、刷新、忘记设备、下载更新） | `Spinner` 用 Canvas 绘制连续底环和高对比弧段 | 原生线性旋转，启用减少动态效果时显示静止圆环 |
| 对话框与紧凑确认框出现/关闭 | `Dialog animation="fade"` | 平台默认 |
| 桌面端进入设置 | 主工作区切换，焦点移至设置标题 | 即时 |
| 侧栏收起与展开 | `LayoutAnimation` | `motion-base` (150ms easeInEaseOut) |
| 移动端设备页、设置、帮助、添加设备与配对页进出 | `NavStack` | 平台默认（iOS 侧滑返回 / Android 预测返回） |
| 报警提醒卡片出现与堆叠 | 淡入上移进入（`Animation::timing`），故障底色保留柔和脉冲 | `motion-base` (150ms ease-out)，减少动态效果时即时显示 |
| iOS 下拉选择展开与收起 | 系统 `UIMenu` | 系统动效与辅助功能设置 |
| Android、桌面下拉与桌面日期浮层展开和收起 | 锚定字段的 `Popover` | `motion-base` (150ms 渐显与渐隐) |
| 手机端底部面板出现、下滑关闭，包括从「不限」选择日期 | iOS 系统 `pageSheet`（`BottomSheet`），Android `Sheet` | 平台默认 |
| 进度未知（配网、连接、下载准备） | `ProgressBar` 满宽 `animate-pulse` | 系统默认，减少动态效果时为静止半透明满条 |
| 退出前在线设备确认 | `CompactDialog` `animation="fade"` | 平台默认 |
| 页签选中指示器切换 | `Tabs` 指示器滑动 | 平台默认 |
| 电池充电扫光与呼吸脉冲 | `Animation::timing` / `sequence` | 1350ms 周期 |

所有动效在“减少动态效果”开启时自动关闭或降级为即时切换（`motion-reduce:` 与 `reduceMotion()` / `reduce_motion()`）。
