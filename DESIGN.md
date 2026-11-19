# SmartLink 桌面端设计规范

桌面端遵循 NSH 设计指南，外观贴近 macOS 与 Windows 原生应用：系统字体、原生窗口材质、克制的颜色。
颜色只来自 `theme.json` 与 `theme-platforms.json` 的语义令牌；界面代码不写十六进制颜色。

## 目标平台

macOS、Windows（主要）、Linux。桌面一族：指针与键盘优先，控件紧凑。

## 尺寸与层级

- 控件高度：默认 32pt（`h-8`），工具栏与卡片内图标按钮 28pt（`h-7`）。按钮内图标 16pt。
- 圆角：控件 `--radius`，输入框 `--radius-field`，卡片 `--radius-card`，对话框 `--radius-dialog`。
- 字号：页面标题 20pt；区块标题 15–16pt 半粗；正文 14pt；说明与标签 12pt。
  标签用 `MEDIUM`，读数用 `SEMIBOLD`，不使用 `BLACK`/`EXTRA_BOLD` 和字间距放大。
- 间距：控件内部 4–8pt，同组 12pt，组间 16pt，区块之间 24pt（`gap-6`）。
- 面板只套一层：已经在对话框或面板内的分区用 `Section plain`，不再画边框卡片。

## 强调

- 每个页面最多一个实心主操作（TSX `variant="primary"`，Rust `ButtonStyle::Accent`）。
  其他命令用描边按钮（`outline` / `ButtonStyle::Outline`），导航与工具栏用 `quiet`。
- 状态色只表达状态：成功、警告、故障。正常读数保持中性，只有警告或无效读数使用告警表面，
  并用状态点加文字说明，不只依赖颜色。
- 空状态统一使用 `EmptyState`（图标、标题、说明、可选操作）；一个页面只出现一个空状态。
- 总览页没有任何设备时，不只放一个按钮：显示三种连接方式卡片（整卡可按，直接打开对应方式）
  和“首次连接”三步说明，让第一次使用的人知道下一步做什么。

## 控件层

- TSX：`src/ui/controls.tsx` 提供 `Action`（含 `busy` 加载态）、`Spinner`、`Section`、`Field`、`Choice`、
  `Toggle`、`CheckOption`、`Segments`、`Modal`、`Notice`、`EmptyState`、`NavigationRow` 等。页面不直接使用 `nsh/base` 控件。
- Rust：`crates/smartlink-native/src/shell/mod.rs` 的 `action(ButtonStyle)` 与各模块的 `panel()`、`section()`、`badge` 系列。

## 动效清单

| 变化 | 工具 | 参数 |
| --- | --- | --- |
| 按钮、行、页签悬停与按下 | `transition-colors`，按下 `opacity-75` | 150ms |
| 开关拨动 | `transition-transform` | 150ms |
| 设置中“系统通知”展开箭头旋转 | `transition-transform` | 150ms |
| 进行中（扫描、连接、刷新、忘记设备） | `Spinner`（`animate-spin`） | 系统默认 |
| 对话框出现与关闭 | `Dialog animation="fade"` | 平台默认 |
| 侧栏收起与展开 | `LayoutAnimation` | 150ms easeInEaseOut |
| 段落控件选中指示 | `Tabs` 指示器滑动 | 平台默认 |

所有动效在“减少动态效果”开启时关闭（`motion-reduce:` 与 `reduceMotion()`）。
