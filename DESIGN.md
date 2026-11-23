# SmartLink 设计规范

应用遵循 NSH 设计指南，外观贴近各平台原生应用：系统字体、原生控件、克制的颜色。
颜色只来自 `theme.json` 与 `theme-platforms.json` 的语义令牌；界面代码不写十六进制颜色。

## 目标平台

macOS、Windows（主要）、Linux、iOS、Android。桌面一族：指针与键盘优先，控件紧凑。
手机一族（iOS、Android）：触控优先，按各自平台的导航、表单和反馈规范呈现，共用连接、监护和日志逻辑。

## 尺寸与层级

- 控件高度：默认 32pt（`h-8`），工具栏与卡片内图标按钮 28pt（`h-7`）。按钮内图标 16pt。
- 圆角：控件 `--radius`，输入框 `--radius-field`，卡片 `--radius-card`，对话框 `--radius-dialog`。
- 字号：页面标题 20pt；区块标题 15–16pt 半粗；正文 14pt；说明与标签 12pt。
  标签用 `MEDIUM`，读数用 `SEMIBOLD`，不使用 `BLACK`/`EXTRA_BOLD` 和字间距放大。
- 间距：控件内部 4–8pt，同组 12pt，组间 16pt，区块之间 24pt（`gap-6`）。
- 面板只套一层：已经在对话框或面板内的分区用 `Section plain`，不再画边框卡片。
- 桌面窗口使用系统窗口材质。macOS 26 起，侧栏、工具栏导航按钮和临时浮层使用标准液态玻璃，旧系统使用 AppKit 模糊材质。
- Windows 主窗和帮助窗口使用 Mica，下拉菜单、日期选择器和紧凑浮层使用窗内背景模糊。监护工作区、表格、报警条目和长表单使用实底。
- macOS 的设置由应用菜单或 `⌘,` 打开独立窗口。Windows 使用工作区内的组合框，Linux 的两项语言选择直接显示为单选按钮。

## 手机端（iOS / Android）

- 触控尺寸：控件高 44pt（iOS）/48dp（Android，`h-11`/`h-12`），正文 15pt，输入 16pt。
- 总览页由标题、添加按钮、三列统计卡、已信任设备卡与当前连接卡组成。已信任设备卡左侧显示状态条。
  底部设备栏在 iOS 为浮动圆角条、在 Android 为通栏顶边条，点击弹出设备列表底部面板。
- 多步流程用导航栈页面：“添加设备”与配对表单压入 `NavStack`，用系统标题栏、返回按钮与侧滑返回，配网进行中禁止返回。
- 其余对话框在手机上是底部面板（`Modal` 自动转为 `Sheet`），带抓手，可下滑关闭，避让安全区；
  确认类操作（忘记设备）用系统确认框 `AlertDialog`。
- 表单用分组列表（`src/ui/mobile-form.tsx`）：iOS 为灰底白色圆角组、行内“标签 + 输入”、缩进分隔线、选中项打勾；
  Android 为描边卡片、标签在上的描边输入框、主色组标题、前置单选圆点；开关用系统 `Switch`，回车跳到下一项。
- 页签：iOS 用系统分段控件（`SegmentedControl`），Android 用 Material 下划线页签；`Segments` 按平台自动选择。
- 语言、主题等短选项在 iOS 使用系统选择菜单，在 Android 使用锚定字段的下拉菜单。长选项列表和日历使用带遮罩的面板。
- 日志页在手机上用记录卡片列表（级别徽标 + 时间 + 事件 + 摘要）和上一页/下一页工具栏，
  替代桌面的 `NativeLogTable` 表格；导出格式选择同样收进底部面板。
- 移动端没有串口。蓝牙连接与两种新设备配网（蓝牙、热点）在 iOS 与 Android 上都可用，入口按后端能力探测结果启用或显示原因。
- 手机与桌面共用配网步骤。当前 Wi-Fi 只读。设备声明支持系统配网时走移动端系统接口；仅确认采用凭据配网的旧设备显示 Wi-Fi 密码回退。
  热点配网由后端发起连接，系统可请求确认。
- 词条里的“电脑 / computer”在手机上统一改写为“手机 / phone”（`setPhoneHost`），核心层报错也随之适配。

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
| macOS 设置窗口打开、聚焦与关闭 | 系统窗口 | 系统默认 |
| 侧栏收起与展开 | `LayoutAnimation` | 150ms easeInEaseOut |
| 手机端总览与设备页切换 | `LayoutAnimation` | 200ms easeInEaseOut opacity |
| 手机端设置、帮助、添加设备与配对页面压入/弹出 | `NavStack` | 平台默认 |
| 手机设备页显示或清除报警条 | 设备头部下方的固定位置 | 即时显示，故障底色保留原有脉冲与减少动态效果设置 |
| iOS 下拉选择展开与收起 | 系统 `UIMenu` | 系统动效与辅助功能设置 |
| Android 下拉选择展开与收起 | 锚定字段的 `Popover` | 150ms 渐显与渐隐，减少动态效果时即时切换 |
| 手机端底部面板出现、下滑关闭 | `Sheet` | 平台默认 |
| 段落控件选中指示 | `Tabs` 指示器滑动 | 平台默认 |

所有动效在“减少动态效果”开启时关闭（`motion-reduce:` 与 `reduceMotion()`）。
