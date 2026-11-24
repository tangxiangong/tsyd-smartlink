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
| **Android** | **Material Design 3** Surface Container 色彩层级（明暗模式区分 `workspace` / `card` / `muted` 阶梯） | **Material 下划线页签**，底部设备栏采用 M3 Tonal 胶囊指示器 | 主色分组标题、Outlined 输入框、原生按压涟漪、BottomSheet 抓手、≥48dp 触控热区 |

> **内容区清晰可读红线**：实时监护读数卡、波形趋势图、报警条目、数据表格与长表单始终保持高对比度实底，不在内容数据区滥用玻璃或模糊材质。

## 尺寸与层级

- **桌面端**：控件默认高 32pt（`h-8`），工具栏与卡片内图标按钮 28pt（`h-7`），按钮内图标 16pt。
- **手机端**：iOS ≥44pt（`h-11`），Android ≥48dp（`h-12`），正文 15pt，输入 16pt，全面避让安全区。
- **圆角**：控件 `--radius`，输入框 `--radius-field`，卡片 `--radius-card`，对话框 `--radius-dialog`，工作区 `--radius-workspace`。
- **字号与字重**：页面标题 20pt；区块标题 15–16pt `SEMIBOLD`；正文 14pt；说明与标签 12pt。标签使用 `MEDIUM`，读数与重点使用 `SEMIBOLD` / `BOLD` + `tabular-nums`，严禁使用 `EXTRA_BOLD` / `BLACK` 以及大写加宽字距装饰。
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

- **TSX**：`src/ui/appearance.ts` 集中管理五平台材质与圆角策略；`src/ui/controls.tsx` 提供 `Action`、`Spinner`、`Section`、`Field`、`Choice`、`DateChoice`、`Toggle`、`CheckOption`、`RadioChoices`、`Segments`、`Modal`、`CompactDialog`、`Notice`、`EmptyState`、`NavigationRow`；`src/ui/mobile-form.tsx` 提供手机端原生分组表单与操作行（`FormSection`、`FormInput`、`FormActionRow`、`ValueRow` 等）。页面不绕过 `src/ui/` 直接拼装底层控件。
- **Rust**：`crates/smartlink-native/src/shell/mod.rs` 的 `action(ButtonStyle)` 与各模块的 `panel()`、`section()`、`badge` 系列。

## 动效清单

| 变化 | 工具 | 参数 |
| --- | --- | --- |
| 按钮、行、设备卡、表格行、页签悬停与按下 | `transition-colors` / `.transition_colors()`，按下 `opacity-75` | 150ms |
| 开关拨动 | `transition-transform` | 150ms |
| 折叠面板箭头旋转（通知偏好、移动端日志筛选） | `transition-transform`（`rotate-180`） | 150ms |
| 进行中（扫描、连接、刷新、忘记设备、下载更新） | `Spinner` 用 Canvas 绘制连续底环和高对比弧段 | 原生线性旋转，启用减少动态效果时显示静止圆环 |
| 对话框与紧凑确认框出现/关闭 | `Dialog animation="fade"` | 平台默认 |
| 桌面端进入设置 | 主工作区切换，焦点移至设置标题 | 即时 |
| 侧栏收起与展开 | `LayoutAnimation` | 150ms easeInEaseOut |
| Android 总览与设备页切换 | `LayoutAnimation` | 200ms easeInEaseOut opacity |
| iOS 设备页和手机端设置、帮助、添加设备、配对页进出 | `NavStack` | 平台默认 |
| 手机设备页显示或清除报警条 | 设备头部下方的固定位置 | 即时显示，故障底色保留柔和脉冲 |
| iOS 下拉选择展开与收起 | 系统 `UIMenu` | 系统动效与辅助功能设置 |
| Android、桌面下拉与桌面日期浮层展开和收起 | 锚定字段的 `Popover` | 150ms 渐显与渐隐 |
| 手机端底部面板出现、下滑关闭，包括从「不限」选择日期 | iOS 系统 `pageSheet`（`BottomSheet`），Android `Sheet` | 平台默认 |
| 进度未知（配网、连接、下载准备） | `ProgressBar` 满宽 `animate-pulse` | 系统默认，减少动态效果时为静止半透明满条 |
| 退出前在线设备确认 | `CompactDialog` `animation="fade"` | 平台默认 |
| 页签选中指示器切换 | `Tabs` 指示器滑动 | 平台默认 |
| 电池充电扫光与呼吸脉冲 | `Animation::timing` / `sequence` | 1350ms 周期 |

所有动效在“减少动态效果”开启时自动关闭或降级为即时切换（`motion-reduce:` 与 `reduceMotion()` / `reduce_motion()`）。
