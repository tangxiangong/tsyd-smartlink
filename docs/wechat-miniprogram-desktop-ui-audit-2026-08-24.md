# SmartLink 微信小程序与桌面端 UI 全量对照审查

- 日期：2026-08-24
- 审查方式：先严格只读形成基线；随后按本报告实施修复，结果见 §14
- 桌面基线：`desktop/src/` 当前实际 JSX 渲染路径
- 小程序对象：`wechat-miniprogram/miniprogram/`
- 真机证据：用户提供的 5 张 359×782 截图
- 结论枚举：`一致`、`缺失`、`额外`、`错误`、`平台差异`
- 规则：所有不一致同一级别，不划分优先级；截图现象直接并入对应组件行，不单独分章

## 1. 审查边界与重要纠正

1. 桌面全局壳层基线是 `StatusBar`，不能只拿 `OverviewPage` 与小程序顶栏对比。
2. CPR 日志实际入口是 `CprView -> LogsPage`；`RecordsPage` 当前未被运行时引用，不能作为小程序日志页基线。
3. 数据类型或导出文件包含某字段，不等于桌面 UI 显示该字段。日志 `integrity` 存在于模型和导出，但桌面列表不显示。
4. `bun run check`、单元测试和 `build:weapp` 只能证明类型、纯逻辑和产物生成，不能证明字段一致、布局一致或真机视觉一致。
5. 截图中的微信“已连接/展开”灰色浮层和 iOS 音量 HUD 是外部系统层，不是项目组件；它们造成遮挡，但不能归因于业务 CSS。
6. 小程序配置使用 Skyline：`wechat-miniprogram/miniprogram/app.config.ts:14`。截图证明若干 Grid 规则在该真机渲染中没有按源码意图生效；仅检查生成 WXSS 中存在规则不能算真机验收。
7. 微信小程序版本由微信客户端统一更新，且主题只跟随微信/系统；桌面端的手动主题菜单和应用内更新器不属于小程序需求，不能列为小程序缺失功能。

## 2. 组件覆盖清单

### 2.1 桌面实际组件

| 桌面组件 | 当前实际用途 | 对应审查位置 |
|---|---|---|
| `StatusBar` | 全局品牌、在线数、告警数、主题、语言、更新、关于 | §3 |
| `AppIcon` / `IconLabel` | 全局图标与图标文字组合 | §3 |
| `DeviceTypeIcon` / `SignalIndicator` / `BatteryIndicator` | 设备类型、信号、电量语义 | §3、§4、§6 |
| `OverviewPage` | 统计、可信设备、当前连接 | §4 |
| `ConnectionPage` | 添加设备、LAN、蓝牙、Wi-Fi、配对与恢复 | §5 |
| `DeviceTabRail` / `DeviceWorkspace` | 多设备切换、设备模块容器和空/错态 | §6 |
| `RealtimePage` / `MetricCard` | 运行状态、故障、告警、关键指标 | §6 |
| `AuxiliarySensorPanel` | EtCO₂、呼吸率、SpO₂、脉率 | §6 |
| `TrendPanel` / `MetricChart` | 四组监护曲线 | §6 |
| `DeviceVersionInfo` / `DevicePage` | 版本与电池详情 | §7 |
| `LogsPage` / `LogStorageBar` / `DateField` | 日志、占用、筛选、分页、导出 | §8 |
| `RecordsPage` | 当前未引用 | §8 |

### 2.2 小程序实际组件与页面

| 小程序组件/页面 | 对应桌面基线 | 审查位置 |
|---|---|---|
| `AppChrome` / `AppIcon` | `StatusBar`、`AppIcon`、`IconLabel` | §3 |
| `OverviewPage` | `OverviewPage` + `ConnectionPage` | §4、§5 |
| `DevicePage` | `DeviceWorkspace` + CPR `CprView` + `RealtimePage` + desktop `DevicePage` | §6、§7 |
| `MetricChart` | `MetricChart` | §6 |
| `LogsPage` | CPR 日志 tab 中的 `LogsPage` | §8 |
| `LogStorageBar` / `LogExportOverlay` | `LogStorageBar` / 桌面导出浮层 | §8 |
| `SettingsPage` / Overview About modal | `StatusBar` About dialog | §3 |

## 3. 全局壳层与共享组件

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| 品牌入口 | 所有页面持续显示 logo + 产品名；按钮可回总览；logo 有 alt | 仅主页显示 logo + 产品名；子页改成返回键和页标题。截图 1–2 有品牌，截图 3–5 品牌消失；品牌字号约 11.5px、logo 约 35px，明显偏小 | 错误 | `desktop/.../StatusBar.tsx:104-108`；`wechat-miniprogram/.../app-chrome.tsx:41-53`；`app-chrome.css:20-45` |
| 全局在线设备数 | 每页顶栏持续显示在线设备数 | App 壳不显示；只在主页统计卡显示。截图顶部“已连接/展开”是微信调试层，不能当成业务在线数 | 缺失 | `StatusBar.tsx:87,110-112`；`overview.tsx:107-109,595-605` |
| 全局活动告警数 | 有活动告警时每页顶栏显示数量 | 壳层没有；仅主页统计和监护页局部显示。截图 3 已是设备故障，顶栏仍无 App 告警标记 | 缺失 | `StatusBar.tsx:88,110-113` |
| 主题菜单 | 浅色、深色、跟随系统三态，可手动选择 | 只跟随微信/系统，不提供手动主题入口 | 平台差异 | `StatusBar.tsx:114-121`；mini `app-chrome.tsx` |
| 语言菜单 | 简体中文 / English，文案统一 i18n | 没有语言入口，页面文案硬编码中文 | 缺失 | `StatusBar.tsx:123-129`；mini 各页面 `Text` 字面量 |
| 更新组件 | 检查、失败重试、新版本、说明、下载进度、连接门禁、安装、已是最新 | 小程序版本由微信客户端自动更新，不提供应用内检查更新 | 平台差异 | desktop `StatusBar.tsx:90-100,131-240`；微信小程序运行模型 |
| About | 全局唯一入口；logo、产品名、版本、电话、官网、邮箱 | 只在主页有入口；另注册一份独立 Settings/About 页面，但没有任何路由跳转到它。截图 1–2 有 info，截图 3–5 无入口 | 错误 | `StatusBar.tsx:242-265`；`overview.tsx:827-850`；`settings.tsx:13-42`；`app.config.ts:2-7` |
| About 重复实现 | 一份 dialog | Overview modal 与 SettingsPage 两套常量、JSX、CSS | 额外 | `overview.tsx:61-65,827-850`；`settings.tsx:7-56` |
| About 联系动作 | 桌面显示可选择文字 | 电话直接拨号，官网/邮箱复制并 toast | 额外 | `StatusBar.tsx:249-262`；`overview.tsx:843-847` |
| 返回和页标题 | 桌面使用持续壳层与设备轨道 | 子页显示返回与“设备监护/日志/关于”；标题没有独立几何居中。截图 3–5 返回和标题组明显右偏 | 错误 | `app-chrome.tsx:27-35,47-57`；`app-chrome.css:47-80` |
| 返回触控 | 桌面是鼠标/键盘控件 | 小程序只有 72rpx，约 36px，低于 44px | 错误 | `app-chrome.css:54-70` |
| `DeviceTabRail` | 主页按钮、每台设备编号、类型图标、在线/故障点、选中态；可直接切会话 | 完全没有持久设备切换器。截图 3–5 无其他会话入口 | 缺失 | `DeviceTabRail.tsx:16-63` |
| `DeviceWorkspace` 无设备态 | 图标、“未选择设备”、进入设备按钮 | 小程序有同类空态 | 一致 | `DeviceWorkspace.tsx:22-35`；`device.tsx:39-51` |
| `DeviceWorkspace` 未知模块态 | 显示 Profile 和“不支持该设备类型” | 任意 session 都进入 CPR 页面 | 缺失 | `DeviceWorkspace.tsx:38-50`；`device.tsx:14-37` |
| `DeviceWorkspace` 断开错误 | 工作区顶部局部 error alert | 设备页无断开动作，也无局部断开错误区 | 缺失 | `DeviceWorkspace.tsx:53-68` |
| `AppIcon` | 完整图标词表，颜色继承主题；父控件统一语义 | 只有 13 个名称；缺断开、设备、主题、语言、更新、箭头等；多处使用字符或页面内手拼 | 缺失 | desktop `AppIcon.tsx`；mini `app-icon.tsx:5-18` |
| `IconLabel` | 图标+文字间距、尺寸、nowrap 统一 | 无对应组件，各页分别拼装 | 缺失 | desktop `IconLabel.tsx:10-28` |
| `DeviceTypeIcon` | CPR/未知类型集中映射并全局复用 | 可信卡部分动态；扫描项和当前连接写死 CPR 图标 | 错误 | `DeviceTypeIcon.tsx:9-19`；`overview.tsx:647-653,787-800,1272` |
| `SignalIndicator` | 0–3 柱；未知/弱/中/强；灰/红/黄/绿；有 aria-label/title | 没有组件，显示裸 RSSI、`--` 或 `信号 N dBm`。截图 1 显示 `-59`，截图 2 数字信号逐字换行 | 缺失 | `SignalIndicator.tsx:23-67`；`signal.ts:5-9`；`overview.tsx:668-670,1005,1030` |
| 全局浅/深色 token | 桌面完整 token、渐变背景、主题一致 | 色值不同且 dark 只覆盖部分 token；Canvas 仍硬编码白底 | 错误 | desktop `app.css:12-78,122-170`；mini `app.css:1-29`、`app-chrome.css:87-113` |
| 全局字体 | 桌面 Avenir Next / DIN Alternate / PingFang，正文多为 14px | 小程序系统字体，大量 18–24rpx，即约 9–12px。五张截图的元数据、单位、版本、时间均偏小 | 错误 | desktop `app.css:93-95`；mini `app.css:28` 及各页 CSS |
| 全局触控 | 小程序应完成移动平台适配 | 通用按钮 72rpx≈36px；关闭、分页、刷新、tab 等大量只有 20–40px | 错误 | `app.css:69-108`；各页按钮 CSS |
| Reduced Motion | 桌面全局降动 | 小程序只有局部电池动画处理 | 缺失 | desktop `app.css:178-187`；mini `device.css:172-177` |
| 可访问主内容 | skip link、`main`、aria-live、语义按钮/dialog | 无主内容 landmark/skip link；多个可点击 View、模拟 modal、联系行无按钮语义 | 缺失 | desktop `App.tsx:1138-1145,1200-1204`；mini `app-chrome.tsx:38-60` |
| Skyline/Grid | 桌面浏览器 Grid/Flex 稳定 | mini 配置 Skyline，但设备 tab/指标 Grid 在真机截图 3–4 中退化；`gap` 丢失、固定 min-height 留下巨大空白 | 错误 | `app.config.ts:14-24`；`device.css:77-101,400-418` |

## 4. 总览、可信设备与当前连接

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| 页面标题与添加 | “设备”+添加 | 内容相同；另加 About info；按钮约 38px且被真机调试浮层遮挡 | 错误 | desktop `OverviewPage.tsx:177-184`；mini `overview.tsx:580-592` |
| 三项统计内容 | 已连接设备/运行中/活动报警 | 字段和顺序一致 | 一致 | desktop `OverviewPage.tsx:186-197`；mini `overview.tsx:595-606` |
| 三项统计呈现 | 数字约24px、标签12–14px | 数字约19px、标签约10px | 错误 | `overview.css:110-158` |
| 统计与当前连接状态关系 | 统计数 connected；当前连接依赖上游维护有效 sessions | session error 后 mini 把会话设 failed 但继续保留；统计变0，当前连接仍展示旧故障状态 | 错误 | `app-store.ts:167-180`；`overview.tsx:107-109,769-824` |
| 图2跨组件状态 | 桌面同一设备不应在一个稳定快照中同时是可连接与当前有效连接 | 图2同时出现：已连接设备0、活动报警0、可信卡“可连接”、当前连接“故障/断开/打开” | 错误 | 同上 |
| Wi-Fi presence 错误 | 独立 warning | 写入全局 connectionError，与连接/会话错误共用红条 | 错误 | desktop `OverviewPage.tsx:199-208`；mini `overview.tsx:520-523,608-612` |
| 原始协议错误 | 桌面传入本地化连接反馈 | `invalid-payload` 从协议/transport 原样进入 store 和页面。截图2直接显示开发错误码 | 错误 | `cpr-protocol.ts:141,725`；`ble-transport.ts:618`；`wifi-transport.ts:343`；`app-store.ts:173` |
| 可信区标题/刷新 | 标题、刷新、加载 spinner | 标题一致；加载改“正在刷新”；按钮仅约31px | 错误 | desktop `OverviewPage.tsx:211-228`；mini `overview.tsx:614-627` |
| 可信空态内容 | 图标+暂无已信任设备 | 内容一致 | 一致 | desktop `OverviewPage.tsx:231-239`；mini `overview.tsx:635-643` |
| 可信空态密度 | 信任 section 内完整空态 | 独立固定高空卡，图标/文字很小。截图1大片无意义空白 | 错误 | `overview.css:243-300` |
| 可信 BLE 主字段 | 别名/显示名、广播名、presence | 对应字段一致；别名恰好等于广播名时两行重复不算字段错 | 一致 | desktop `OverviewPage.tsx:281-305`；mini `overview.tsx:646-663` |
| 最后连接与信号 | 始终显示最后连接时间；扫描到时另加信号柱 | 在线时用 `信号 -59 dBm` 替代最后连接。截图2时间完全消失 | 错误 | desktop `OverviewPage.tsx:307-317`；mini `overview.tsx:664-671` |
| 可信卡 footer | 时间/信号和紧凑动作稳定排列 | 单行 flex + `word-break:break-all`；截图2信号逐字竖排、卡片异常增高 | 错误 | `overview.css:388-423` |
| 忘记动作 | 确认标题、后果、取消、断开并忘记、处理中、错误 | 垃圾桶直接执行删除；没有确认/进度/错误 modal。截图2删除区与主动作同级且只有小图标 | 缺失 | desktop `OverviewPage.tsx:633-699`；mini `overview.tsx:488,673-681` |
| 快速连接 | 连接/连接中/未在线/蓝牙不可用 | 只有连接/未在线；busy只禁用 | 缺失 | desktop `OverviewPage.tsx:360-372`；mini `overview.tsx:687-693` |
| 可信 Wi-Fi 主字段 | 别名、产品编号回退、状态、最后连接 | 主要字段一致 | 一致 | desktop `OverviewPage.tsx:380-470`；mini `overview.tsx:700-762` |
| Wi-Fi 最后连接 | 持久化 `lastConnectedAt` | 在线时用 `reachableAt` 探测时间冒充最后连接 | 错误 | desktop `OverviewPage.tsx:443`；mini `overview.tsx:731` |
| 当前连接空态 | 整卡可点击添加设备 | 普通 View，不可点击 | 缺失 | desktop `OverviewPage.tsx:507-519`；mini `overview.tsx:769-778` |
| 当前连接标题/副标题 | 主标题设备类型名；副标题产品编号或类型名 | 主标题 alias；副标题写死“心肺复苏机”。截图2为 `TS-3003E / 心肺复苏机` | 错误 | desktop `OverviewPage.tsx:526-546`；mini `overview.tsx:793-800` |
| 当前连接图标 | 按设备类型 | 写死 CPR | 错误 | desktop `OverviewPage.tsx:536-539`；mini `overview.tsx:790-792` |
| 当前连接状态 | 真实 run state | 状态文字映射一致；但 failed 链路继续显示旧 run state | 错误 | `overview.tsx:794-798`；`app-store.ts:167-180` |
| 当前连接动作 | 断开、可信设备忘记、打开；断开有 spinner | 只有断开/打开；无忘记、无断开中状态 | 缺失 | desktop `OverviewPage.tsx:548-580`；mini `overview.tsx:803-817` |
| 当前连接 footer | transport + 紧凑图标动作 | transport 被两枚宽按钮挤压；截图2“蓝牙”拆成竖排 | 错误 | `overview.css:388-445` |

## 5. 添加设备与配对流程

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| 容器 | 居中 modal，可滚动 | 移动 bottom sheet，属于合理平台适配；但 BLE 高度固定26vh，单条结果后留下大片空白，复杂流程又容易多层滚动 | 错误 | `overview.css:666-767` |
| 关闭 | 标准按钮，busy 时禁用 | 关闭图标仅40rpx≈20px | 错误 | `overview.css:704-728` |
| 蓝牙/Wi-Fi tabs | 两项，有不可用能力提示和禁用原因 | 两项内容一致；只有 busy 禁用，无蓝牙不可用原因；高度约36px | 缺失 | desktop `ConnectionPage.tsx:587-617`；mini `overview.tsx:862-875` |
| Sheet 错误 | 连接流程局部、本地化 | 直接渲染全局 connectionError，后台 session 错误也会污染弹层 | 错误 | desktop `ConnectionPage.tsx:620-633`；mini `overview.tsx:883-885` |
| 同网设备标题 | 同一网络中的设备 | 相同 | 一致 | desktop `ConnectionPage.tsx:690`；mini `overview.tsx:915` |
| 同网设备说明 | 明确首次连接需 PIN 和本地别名 | 只写“查找已经接入当前网络的设备” | 缺失 | desktop i18n `connection.lanDescription`；mini `overview.tsx:916` |
| LAN 扫描动作 | 扫描/扫描中 | 查找/取消 | 错误 | desktop `ConnectionPage.tsx:700-714`；mini `overview.tsx:918-925` |
| LAN 空结果 | 专用可恢复说明 | 无结果不渲染专用空态，错误走全局引导 | 缺失 | desktop `ConnectionPage.tsx:716-720`；mini `overview.tsx:927-944` |
| 配网方式 | 热点/BLE + 不可用原因 | 热点/BLE，无能力原因 | 缺失 | desktop `ConnectionPage.tsx:762`；mini `overview.tsx:947-965` |
| 当前网络 | 当前电脑网络、识别中、SSID/未连接 | 当前网络、SSID/未连接；缺识别中 | 缺失 | desktop `ConnectionPage.tsx:818-833`；mini `overview.tsx:970-979` |
| 选择设备/扫描 | 标题、扫描/扫描中 | 标题与扫描；按钮约32px | 错误 | desktop `ConnectionPage.tsx:837-855`；mini `overview.tsx:984-991` |
| 扫描结果字段 | 动态图标、别名/显示名、广播名、信任、信号柱、忘记 | 图标写死、信号裸数字、已信任仅 badge、无忘记。截图1显示“心肺复苏机/TS-3003E/-59” | 错误 | desktop `ConnectionPage.tsx:870-920`；mini `overview.tsx:994-1008,1252-1289` |
| 扫描行交互 | button，有按下/焦点语义 | 可点击 View，无 role/反馈/箭头 | 错误 | `overview.tsx:1272` |
| SoftAP 扫描 | 同一设备列表、动态图标、图形信号 | 原始 `signalStrength` 数字，图标写死 | 错误 | `overview.tsx:1022-1031` |
| LAN 配对标题 | 信任局域网设备 | 连接局域网设备 | 错误 | desktop i18n `connection.trustLanTitle`；mini `overview.tsx:1105` |
| LAN 别名 | 设备别名 | 设备名称，提示“给设备起一个本机名称” | 错误 | desktop `ConnectionPage.tsx:997-1011`；mini `overview.tsx:1115-1123` |
| LAN 确认 | 配对并连接 | 连接 | 错误 | desktop `ConnectionPage.tsx:1045-1069`；mini `overview.tsx:1142-1157` |
| 蓝牙配对 | 标题、设备名、设备别名、设备 PIN、进度/错误、取消、配对并连接 | 标题、设备名、六位配对码、错误、取消、提交；缺别名和局部进度 | 缺失 | desktop `ConnectionPage.tsx:927-1069`；mini `overview.tsx:1163-1181,1211-1221` |
| PIN 文案 | 统一“设备 PIN” | 同一凭据在不同分支写“设备 PIN/六位配对码/配对码” | 错误 | 同上 |
| BLE Wi-Fi 配对 | 别名+PIN，当前网络由外部卡表达 | PIN+目标SSID+密码，缺别名 | 错误 | desktop `ConnectionPage.tsx:997-1035`；mini `overview.tsx:1185-1221` |
| SoftAP 表单 | 别名+PIN，使用当前系统网络 | PIN+目标SSID+密码+开放网络+加入热点并连接，缺别名 | 错误 | desktop `ConnectionPage.tsx:947-1068`；mini `overview.tsx:1035-1095` |
| 手机 Wi-Fi 凭据 | 桌面不显示 | 小程序因平台能力额外要求SSID/密码/开放网络 | 额外 | `overview.tsx:1059-1086` |
| 进度文案 | 蓝牙、Wi-Fi、SoftAP、恢复网络各自产品阶段 | 默认文案混用；SoftAP阶段更细但与桌面不同 | 错误 | desktop `ConnectionPage.tsx:333-352`；mini `overview.tsx:1297-1304` |
| 取消条件 | Wi-Fi busy 才出现取消 | 只判断 `wifiMethod === softap`，蓝牙 busy 也可能显示取消 | 错误 | `overview.tsx:901-907` |
| 网络恢复 | 已接入Wi-Fi/自动恢复/失败说明 | “设备已完成配网”，要求用户切回网络后点“已切回，继续” | 错误 | desktop `ConnectionPage.tsx:636-652`；mini `overview.tsx:888-899` |

## 6. 设备工作区、监护、告警、指标、传感器与曲线

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| CPR 头部 | 白色边框卡；别名、电池、监护/设备/日志三 tabs、断开/断开中 | 别名、电池、独立日志跳转、监护/设备两 tabs；无断开。截图3–4头部漂在背景上并被调试浮层遮住 | 错误 | desktop `cpr.tsx:586-653`；mini `device.tsx:127-148` |
| 日志导航模型 | 同设备工作区第三 tab，保留设备身份/电量/断开/当前tab | 独立日志路由，设备上下文从页头消失；返回通常回主页 | 错误 | desktop `cpr.tsx:627-639,675-706`；mini `device.tsx:138-141`、`logs.tsx:357` |
| tabs 布局 | 三项横排 | 两项源码意图横排，Skyline真机变上下两行；截图3、4选中块缩在中间 | 错误 | `device.css:77-101` |
| 顶部 BatteryIndicator | clamp/round；低红、中黄、高绿；充电/完成及aria状态 | 普通状态恒绿；无完整aria；胶囊32px。截图80%暂时掩盖低电量错误 | 错误 | desktop `BatteryIndicator.tsx:11-73`；mini `device.tsx:318-340` |
| 运行状态四态 | 待机/运行/暂停/故障、摘要、CPR开启、非idle运行时间 | 主要内容一致 | 一致 | desktop `RealtimePage.tsx:172-197`；mini `device.tsx:150-165` |
| 无 status 摘要 | 设备待机 | 等待设备状态 | 错误 | desktop `cpr.tsx:564-576`；mini `device.tsx:454-462` |
| 当前故障 | badge、映射标题、详情写“设备日志” | 标题一致；详情写“日志页” | 错误 | desktop `RealtimePage.tsx:199-207`；mini `device.tsx:167-175` |
| 故障信息重复 | 状态摘要和当前故障面板均出现标题 | 小程序复制同结构。截图3连续两次“按压硬件故障” | 一致 | 两端对应结构 |
| 新告警浮层 | 最多3条、3秒消退、可单条关闭 | 无 | 缺失 | desktop `RealtimePage.tsx:109-169` |
| 告警入口/历史 | WARN/ERROR分项计数、浮层、单条清除、全部清除 | 条件出现的内联“共N条/查看全部”，无分项/清除 | 缺失 | desktop `RealtimePage.tsx:209-250`；mini `device.tsx:177-203` |
| 关键指标标题 | 关键监护指标 | 相同 | 一致 | desktop `RealtimePage.tsx:253-257`；mini `device.tsx:205-206` |
| MetricCard 排列 | 2/3/4列响应式；模式跨两列 | 源码两列，真机全部单列。截图3首屏只见2.5张卡 | 错误 | desktop `RealtimePage.tsx:258-273`；mini `device.css:400-424` |
| MetricCard 内部 | 紧凑标题/目标/实际；数值单位nowrap | Grid失效后固定95px最小高仍存在，产生巨大空白；单位很小、基线失调 | 错误 | desktop `MetricCard.tsx:19-47`；mini `device.css:406-486` |
| 模式/深度/频率/潮气量字段 | 字段、单位、空值相同 | 内容对应一致 | 一致 | desktop `cpr.tsx:578-581`；mini `device.tsx:75-100,207-230` |
| 目标值门禁 | 只在running/paused显示 | 只判断 target 非null；idle/fault可能显示缓存旧目标 | 错误 | desktop `cpr.tsx:340-342,557-581`；mini `device.tsx:216-227` |
| 非有限值 invalid | `--`且invalid tone | mini显示`--`，但CSS只以`value===null`加invalid；NaN无invalid | 错误 | `device.tsx:214,486-491` |
| 辅助区标题 | 辅助监护传感器 | 辅助传感器 | 错误 | desktop `AuxiliarySensorPanel.tsx:33-40`；mini `device.tsx:233` |
| CO₂ 卡 | EtCO₂+呼吸率；任一有效即实时接收 | 只有EtCO₂；状态只看EtCO₂并写“接收中” | 缺失 | desktop `AuxiliarySensorPanel.tsx:42-75`；mini `device.tsx:234-250` |
| Wi-Fi血氧卡 | 仅Wi-Fi + 实时接收/等待数据；SpO₂+脉率 | 只有“仅Wi-Fi”；SpO₂+脉率 | 缺失 | desktop `AuxiliarySensorPanel.tsx:77-112`；mini `device.tsx:252-274` |
| TrendPanel系列 | 深度/频率/潮气量/EtCO₂，整体空态 | 字段和整体空态一致 | 一致 | desktop `TrendPanel.tsx:57-94`；mini `device.tsx:277-289` |
| 单系列空态 | 某系列全null显示暂无有效读数 | 只判断points整体；画空Canvas | 缺失 | desktop `MetricChart.tsx:227-239`；mini `metric-chart.tsx:28-35` |
| 曲线tone | 四条实际线按accent/info/ok/warn；目标灰虚线 | 所有实际线硬编码青色；目标黄虚线 | 错误 | desktop `MetricChart.tsx:46-49,151-169`；mini `metric-chart.tsx:96-114` |
| Y轴 | 局部min/max+20% padding，不强制0 | 强制包含0，窄幅趋势被压扁 | 错误 | desktop `MetricChart.tsx:59-73`；mini `metric-chart.tsx:72-77` |
| X轴 | 按宽度显示多个时间刻度 | 只显示最后一个时间 | 缺失 | desktop `MetricChart.tsx:110-149`；mini `metric-chart.tsx:116-121` |
| 曲线形态 | spline+数据点；目标虚线 | 无点直线；目标颜色不同 | 错误 | desktop `MetricChart.tsx:151-169`；mini `metric-chart.tsx:96-150` |
| 暗色曲线 | CSS token随主题 | Canvas白底/灰字/青线/黄线硬编码 | 错误 | desktop `MetricChart.tsx:40-49`；mini `metric-chart.tsx:79-120` |
| 曲线可访问性 | chart aria-label，空态role=status | Canvas无等价可访问摘要 | 缺失 | desktop `MetricChart.tsx:221-239`；mini `metric-chart.tsx:28-35` |

## 7. 设备版本与电池详情

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| Device tab请求生命周期 | 进入设备tab请求，离开使旧请求失效并清空 | 相同 | 一致 | desktop `cpr.tsx:357-393`；mini `device.tsx:102-125` |
| 版本外层 | 版本+电池同一白卡 | 相同，截图4可见 | 一致 | desktop `DevicePage.tsx:36-43`；mini `device.tsx:294-304` |
| 版本标题 | 连接设备版本+设备名 | 相同 | 一致 | `DeviceVersionInfo.tsx:27-40`；mini `device.tsx:351-357` |
| 版本布局 | 基础2列、sm 5列，标签在值上 | 5条横行，标签左值右；截图4占据约205px、字号极小 | 错误 | `DeviceVersionInfo.tsx:41-61`；`device.css:654-693` |
| 固件/协议/连接/型号/编号 | 五字段顺序与值格式 | 一致；截图4为V1.0.0/V1.0/蓝牙/TS-3003E/未编号 | 一致 | desktop `DeviceVersionInfo.tsx:10-25`；mini `device.tsx:342-368` |
| 长值详情 | truncate+title可查看完整 | truncate，无等价详情动作 | 缺失 | desktop `DeviceVersionInfo.tsx:53-58`；mini `device.css:684-693` |
| 电池标题/刷新 | generic device图标、刷新/刷新中spinner | CPR图标；刷新时仍是refresh图标+读取中；按钮约31px | 错误 | desktop `DevicePage.tsx:43-59`；mini `device.tsx:388-399` |
| 电池错误 | 适配后直接显示，role=alert | 已适配后又前置“电池详情读取失败：”，可能重复；无aria-live | 错误 | desktop `DevicePage.tsx:61-65`；mini `device.tsx:110-113,401` |
| 全无有效数据 | 字段`--`+统一说明“设备暂未提供有效电量计数据” | 只有各字段`--`/等待设备数据 | 缺失 | desktop `DevicePage.tsx:33-34,116-120` |
| 健康度数值 | 环形值/-- | 一致，截图4为98% | 一致 | 两端 DevicePage |
| 健康度位置 | 标题在卡片左上，圆心只有值 | “健康度”塞在圆心值下；截图4顶部无字段标题锚点 | 错误 | desktop `DevicePage.tsx:68-86`；mini `device.tsx:403-412` |
| 健康状态颜色 | 好绿/关注黄/维护红/未知灰，环和文案同步 | 环及caption始终主色青绿 | 错误 | desktop `DevicePage.tsx:17-22,71-86`；mini `device.css:781-819` |
| 循环/当前/满充 | 字段和值 | 一致，截图4为2次/2350/2945mAh | 一致 | 两端 DevicePage |
| 满充空值 | `--`，不带单位 | `-- mAh` | 错误 | desktop `DevicePage.tsx:108-111`；mini `device.tsx:424-426` |
| 电量80% vs健康98% | 明确SoC与SoH标签 | 数据技术上不矛盾，但两者都用绿色百分比，小字标签不足；截图4容易误认98%也是电量 | 错误 | mini `device.tsx:318-339,403-412` |
| iPhone 81% vs设备80% | 桌面无系统手机电量 | 截图3–4同屏两个电池百分比，应用未明确写“设备电量” | 错误 | iOS状态栏+mini Battery |
| 电池响应式 | 默认单列，lg双列 | 源码固定双列；当前真机因Grid失败偶然得到单列 | 错误 | desktop `DevicePage.tsx:67-114`；mini `device.css:761-779` |

## 8. 日志、存储、筛选、列表、分页与导出

| 组件/区域 | 桌面端实际表现 | 小程序实际表现（含截图） | 结论 | 源码证据 |
|---|---|---|---|---|
| 日志上下文 | CPR第三tab，设备身份、电量、断开仍在上方 | 独立页面，只剩日志标题；截图5无法确认是哪台设备 | 错误 | desktop `cpr.tsx:675-706`；mini `logs.tsx:357` |
| 页面标题 | CPR 头部有“日志”tab，`LogsPage`又按默认`showHeading=true`显示正文“日志” | AppChrome显示“日志”，正文再次显示“日志”；截图5同屏两个日志标题 | 一致 | desktop `cpr.tsx:627-639,675-706`、`LogsPage.tsx:683-691`；mini `app-chrome.tsx:48-53`、`logs.tsx:360-363` |
| 导出入口位置 | 记录统计条右侧 | 顶部标题行；按钮约36px且被调试浮层压住 | 错误 | desktop `LogsPage.tsx:836-857`；mini `logs.tsx:360-367` |
| LogStorageBar挂载 | 无条件挂载，所有状态保留说明和重试 | 只有storageSession存在才挂载 | 缺失 | desktop `LogsPage.tsx:693-698`；mini `logs.tsx:370-377` |
| 存储标题/已用/总量 | 字段完整 | 内容一致；截图5三项挤一行、字号小 | 错误 | 两端 LogStorageBar |
| 刷新 | button+disabled | 可点击Text，padding极小，无按钮语义/44px触控 | 错误 | desktop `LogStorageBar.tsx:91-100`；mini `log-storage-bar.tsx:56-64` |
| 总容量条 | 已用/剩余，剩余文字在条内，75%线有说明 | 已用/剩余，剩余文字移到第二条之后，75%线无说明 | 缺失 | desktop `LogStorageBar.tsx:106-128`；mini `log-storage-bar.tsx:89-118` |
| 已用构成标题 | 明确“已用空间构成” | 没有 | 缺失 | desktop `LogStorageBar.tsx:130-166`；mini `log-storage-bar.tsx:101-116` |
| 双条关系 | 总占用条与已用构成条有明确标题隔离 | 两条紧邻且无解释；截图5中1.5%总占用与100%构成条看似互相矛盾 | 错误 | 同上 |
| 图例 | 实际模块色点+名称 | 内容一致并增加点选；但点8px、字12px、无标题、触控不足44px。截图5两行拥挤 | 错误 | `log-storage-bar.css:124-148` |
| 筛选容器 | 标题、激活数、清除、关键词、日期、等级、模块、事件始终显示 | 默认只显示搜索和“筛选”；其余全部折叠。截图5正是此状态 | 缺失 | desktop `LogsPage.tsx:700-834`；mini `logs.tsx:85,379-448` |
| 关键词 | 有“关键词”标签+图标+输入 | 只有图标+placeholder“搜索日志” | 缺失 | desktop `LogsPage.tsx:724-741`；mini `logs.tsx:379-391` |
| 日期Picker | 自定义月历，空值锚定当前月 | 原生Picker是合理平台适配，但空值内部固定`2026-01-01` | 错误 | desktop `DateField.tsx:15-96`；mini `logs.tsx:555-574` |
| 等级/模块/事件 | 内容和联动逻辑 | 展开后基本一致 | 一致 | desktop `LogsPage.tsx:767-832`；mini `logs.tsx:414-446` |
| 记录统计 | 与导出同信息条，显示范围/总数 | 单独10px浅色脚注；截图5“第1页，本页10条机器记录”层级很弱 | 错误 | desktop `LogsPage.tsx:836-857`；mini `logs.tsx:450-456` |
| 桌面表格/移动卡 | 桌面宽屏表格，窄屏卡片 | 小程序移动卡，平台适配合理 | 一致 | desktop `LogsPage.tsx:887-930` |
| LogCard实际字段 | 等级、`time`、事件、模块、summary | 等级、`date+time`、事件、模块、summary、`integrity` | 错误 | desktop `LogsPage.tsx:898-928`；mini `logs.tsx:599-613` |
| 完整日期 | 桌面列表不显示 | 小程序额外显示；截图5右上完整日期时间 | 额外 | 同上 |
| “已校验” | 桌面列表不显示，虽模型/导出有integrity | 小程序每卡右下显示“已校验” | 额外 | 同上 |
| 事件/模块/摘要呈现 | 字段一致，事件可自然占行 | 事件强制单行省略；模块/时间/摘要约9.5–10.5px；截图5密度与层级差 | 错误 | `logs.css:278-318` |
| 同秒顺序 | 桌面同样只显示秒级time，不显示recordIndex | mini显示日期+秒，但不显示recordIndex；截图5两条14:09:19看似状态倒退 | 一致 | 两端列表 JSX |
| 本地分页 | 页状态、页码、前后，翻页回列表起点 | 结构相近，但不回列表起点；按钮约28px，10张长卡后才出现 | 缺失 | desktop `LogsPage.tsx:932-985`；mini `logs.tsx:474-509` |
| 远端分页 | 页状态、统计中、前后 | 内容相近；按钮触控不足 | 错误 | desktop `LogsPage.tsx:989-1000`；mini `logs.tsx:512-535` |
| 空态 | 搜索图标+没有匹配 | 相同语义 | 一致 | 两端 LogsPage |
| 读取/统计态 | 文字+progress/spinner | 只有文字卡 | 缺失 | desktop `LogsPage.tsx:864-878`；mini `logs.tsx:459-463` |
| 加载与空态互斥 | 桌面当前也存在同屏风险 | mini loading块后独立判断visible为空，也可能同时显示“没有匹配” | 一致 | 两端都有待修状态机问题 |
| 错误态 | error alert+用户错误适配 | surface文本卡，视觉错误语义较弱 | 错误 | desktop `LogsPage.tsx:859-863`；mini `logs.tsx:458` |
| 格式选择 | CSV/TXT/XLSX modal+说明 | 原生ActionSheet三格式，合理平台适配 | 一致 | desktop `LogsPage.tsx:1096-1118`；mini `logs.tsx:542-552` |
| 导出浮层 | 最小化、文件名、百分比、进度、状态、ETA、暂停/继续/取消 | 同等能力，另有完成分享 | 一致 | desktop `LogsPage.tsx:1003-1091`；mini `log-export-overlay.tsx:14-174` |
| 导出浮层触控 | 桌面鼠标控件 | mini最小化约26px、动作约29px | 错误 | `log-export-overlay.css:92-103,155-167` |
| 完成分享 | 桌面保留本地文件 | mini分享文件 | 额外 | `log-export-overlay.tsx:73-84,147-155` |
| `RecordsPage` | 文件存在但运行时未引用 | 不应作为mini日志基线 | 一致 | 全仓仅自身定义，实际入口是 `cpr.tsx` |

## 9. 跨组件状态一致性

| 涉及组件 | 桌面状态关系 | 小程序/截图表现 | 结论 | 源码证据 |
|---|---|---|---|---|
| 扫描/可信/连接 | 扫到设备不等于可信或已连接 | 图1：已连接0、可信空，但能扫到TS-3003E；技术上正确 | 一致 | overview状态分组 |
| 统计/可信/当前连接 | failed session不应同时被当作有效当前连接 | 图2：0连接、0报警、可信“可连接”、当前连接“故障/断开/打开”同时出现 | 错误 | `app-store.ts:167-180`；`overview.tsx:107-129,769-824` |
| 连接错误/陈旧数据 | 链路失败后不能无范围说明地继续展示旧status/sample/targets | 图2 raw错误后，图3–4仍打开旧session并显示故障、80%电量和电池详情 | 错误 | `DevicePage.tsx:14-33`；store错误处理 |
| 故障/报警统计 | status fault应计入有效会话报警 | 图2活动报警0，图3明确设备故障 | 错误 | `getAlarmCount`+online过滤 |
| 电量80%/容量2350÷2945 | SoC与容量比应近似 | 约79.8%，一致 | 一致 | DevicePage计算 |
| 电量80%/健康98% | SoC和SoH是不同指标 | 数据不矛盾，但同为绿色百分比且标签太小，截图4容易混淆 | 错误 | Battery+BatteryDetails |
| iPhone81%/设备80% | 桌面无此平台重叠 | 截图3–4两个电池百分比位置接近，应用没明确“设备电量” | 错误 | 系统状态栏+Battery |
| 历史“已校验”/当前invalid-payload | 历史存储完整性与当前响应解析是不同域 | 技术可并存，但mini额外显示“已校验”且无范围说明，用户会误解 | 错误 | logs+overview |
| 总占用/模块构成 | 总比例与已用内部构成需有明确标签 | 图5一条约1.5%、一条100%，无构成标题 | 错误 | LogStorageBar |

## 10. 可见文案逐项核对

| 所属组件/文案 | 桌面端实际文案 | 小程序实际文案 | 结论 | 源码证据 |
|---|---|---|---|---|
| 刷新可信设备加载态 | 按钮仍写“刷新”，以spinner表达加载 | “正在刷新” | 额外 | desktop `OverviewPage.tsx:216-228`；mini `overview.tsx:619-625` |
| 蓝牙不可用 | “蓝牙适配器不可用” | 无常驻能力提示；操作失败后才显示“蓝牙当前不可用，请开启手机蓝牙后重试” | 缺失 | desktop `ConnectionPage.tsx:592-607`；mini `user-facing-error.ts:51-53` |
| 同网设备说明 | “首次由此 App 连接时需输入设备 PIN 和本地别名” | “查找已经接入当前网络的设备” | 缺失 | desktop i18n `connection.lanDescription`；mini `overview.tsx:916` |
| LAN扫描 | “扫描/扫描中” | “查找/取消” | 错误 | desktop `ConnectionPage.tsx:700-714`；mini `overview.tsx:918-925` |
| 当前网络 | “当前电脑网络/正在识别…/未连接 Wi-Fi” | “当前网络/未连接 Wi-Fi”，无识别中 | 缺失 | desktop `ConnectionPage.tsx:818-833`；mini `overview.tsx:970-979` |
| LAN配对标题 | “信任局域网设备” | “连接局域网设备” | 错误 | desktop i18n；mini `overview.tsx:1105` |
| LAN别名 | “设备别名” | “设备名称” | 错误 | desktop `ConnectionPage.tsx:997-1011`；mini `overview.tsx:1115-1123` |
| LAN确认 | “配对并连接” | “连接” | 错误 | desktop `ConnectionPage.tsx:1045-1069`；mini `overview.tsx:1142-1157` |
| 蓝牙PIN | “设备 PIN” | “六位配对码/设备配对码” | 错误 | desktop i18n；mini `overview.tsx:1170-1181` |
| Wi-Fi BLE确认 | “配对并连接” | “配对并连接 Wi-Fi” | 额外 | desktop i18n；mini `overview.tsx:1220` |
| SoftAP阶段 | 加入热点、配对、等待恢复等桌面阶段文案 | 安全会话、发送配置、切回目标Wi-Fi等更细阶段 | 额外 | desktop `ConnectionPage.tsx:333-352`；mini `overview.tsx:1297-1303` |
| 网络恢复标题 | “设备已成功接入 Wi-Fi/正在自动恢复电脑网络” | “设备已完成配网” | 错误 | desktop `ConnectionPage.tsx:636-652`；mini `overview.tsx:888-899` |
| 无设备status | “设备待机。” | “等待设备状态。” | 错误 | desktop `cpr.tsx:564-576`；mini `device.tsx:454-463` |
| 故障详情 | “详细原因可在设备日志中查看。” | “详细原因可在日志页中查看。” | 错误 | desktop `RealtimePage.tsx:199-207`；mini `device.tsx:173` |
| 告警入口 | “警告 N/故障 N/清除全部/清除” | “共N条/查看全部/收起” | 缺失 | desktop `RealtimePage.tsx:216-249`；mini `device.tsx:181-200` |
| 辅助区标题 | “辅助监护传感器” | “辅助传感器” | 错误 | desktop `AuxiliarySensorPanel.tsx:34-40`；mini `device.tsx:233` |
| CO₂接收状态 | “实时接收/等待数据” | “接收中/等待数据” | 错误 | desktop `AuxiliarySensorPanel.tsx:48-52`；mini `device.tsx:240-242` |
| 呼吸率 | “呼吸率/次/分” | 无 | 缺失 | desktop `AuxiliarySensorPanel.tsx:62-71` |
| 单曲线空态 | “暂无有效读数” | 无文案，只画空Canvas | 缺失 | desktop `MetricChart.tsx:227-239` |
| 电池空说明 | “设备暂未提供有效电量计数据。” | 无 | 缺失 | desktop `DevicePage.tsx:116-120` |
| 电池失败 | “读取电池详情失败/超时，请重试。” | 可能组合为“电池详情读取失败：读取电池信息失败，请重试” | 错误 | mini `user-facing-error.ts:68`、`device.tsx:401` |
| 日志存储失败 | “读取日志存储信息失败/超时，请重试。” | 可能组合为“读取失败：读取日志占用失败，请重试” | 错误 | desktop `LogStorageBar.tsx:64-77`；mini `user-facing-error.ts:69`、`log-storage-bar.tsx:43-46` |
| 存储构成标题 | “占用构成/已用空间构成” | 无 | 缺失 | desktop `LogStorageBar.tsx:130-166` |
| 水位说明 | “超过水位后设备删除最旧日志” | 无 | 缺失 | desktop `LogStorageBar.tsx:121-127` |
| 日志筛选标题 | “日志筛选” | “筛选/筛选条件” | 错误 | desktop `LogsPage.tsx:700-706`；mini `logs.tsx:392-403` |
| 清除筛选 | “清除筛选” | “清除” | 错误 | desktop `LogsPage.tsx:713-720`；mini `logs.tsx:405-408` |
| 历史页统计 | “第N页 · 当前M条” | “第N页，本页M条机器记录” | 错误 | desktop `LogsPage.tsx:836-847`；mini `logs.tsx:450-455` |
| 历史读取 | “正在查询第N页” | “正在读取第N页设备历史…” | 错误 | desktop `LogsPage.tsx:859-877`；mini `logs.tsx:458-462` |
| 历史失败 | “读取设备日志失败/超时，请重试。” | “读取设备历史日志失败/超时，请重试” | 错误 | desktop i18n；mini `user-facing-error.ts:70` |
| 格式选择标题/说明 | “选择导出格式”+三格式说明 | 原生ActionSheet，无标题/总说明 | 缺失 | desktop `LogsPage.tsx:1096-1118`；mini `logs.tsx:542-546` |
| TXT格式名 | “制表符分隔文本” | “TXT（纯文本）” | 错误 | 同上 |
| 导出连接中断 | “重连后可从当前进度继续” | “重连后自动继续” | 错误 | desktop i18n；mini `log-export-overlay.tsx:182` |
| About版本 | `v{version}`，失败`v—` | “版本 {version}”，未发布为“开发版” | 错误 | desktop `StatusBar.tsx:248`；mini `overview.tsx:839-840` |
| 通用错误标点 | 产品错误通常带中文句号 | mini错误门面普遍无句号 | 错误 | desktop i18n error区；mini `user-facing-error.ts:30-74` |
| PIN错误 | “设备 PIN 错误，请重新输入。” | “设备 PIN 不正确，请重新输入” | 错误 | 同上 |
| PIN重新验证 | “设备需要重新验证 PIN，请重新输入后连接。” | “需要重新输入设备 PIN 完成配对” | 错误 | 同上 |
| 蓝牙扫描失败 | “无法扫描蓝牙设备，请检查电脑蓝牙后重试。” | “扫描蓝牙设备失败，请重试” | 错误 | 同上 |
| 局域网扫描失败 | “无法扫描局域网设备，请检查电脑网络后重试。” | “查找局域网设备失败，请重试” | 错误 | 同上 |
| Wi-Fi服务未就绪 | 有专用提示 | 无专用分支，退化成不可连接/连接失败 | 缺失 | desktop user-facing error；mini `user-facing-error.ts` |
| 设备被占用 | 有“断开其他客户端后重试” | 无busy/in-use专用分支 | 缺失 | 同上 |
| 导出权限/磁盘满/超时 | 三种专用提示 | 统一“导出日志失败，请重试” | 缺失 | desktop i18n；mini `user-facing-error.ts:71` |
| 断开失败 | “无法断开设备，请重试。” | 无deviceDisconnect错误上下文 | 缺失 | desktop i18n；mini `user-facing-error.ts` |

## 11. 现有测试与验证为什么漏检

| 合同 | 现有覆盖 | 结论 | 证据 |
|---|---|---|---|
| “桌面是唯一UI基线” | `desktop-ui-parity.test.ts`只检查主页分区、LAN顺序和Wi-Fi拼写 | 错误 | `wechat-miniprogram/tests/desktop-ui-parity.test.ts:12-43` |
| 组件实际字段 | 没有读取desktop组件并对比mini实际 JSX | 缺失 | 日志date/integrity因此漏检 |
| 默认可见内容 | 没有render测试filtersOpen、LogStorageBar条件挂载和完整筛选区可见性 | 缺失 | 截图5直接反证 |
| 状态组合 | 没有failed session+旧status、loading+empty、presence/current关系测试 | 缺失 | 截图2直接反证 |
| 组件动作 | 没有忘记确认、连接中、断开中、分页回顶、刷新、picker、分享交互测试 | 缺失 | 源码审查 |
| 移动触控 | 没有44px/rpx合同检查 | 缺失 | 多数按钮20–40px |
| 视觉布局 | 没有组件render、snapshot、截图diff、computed style或真机自动化 | 缺失 | Grid、字号、空白、换行全部漏检 |
| 暗色/屏宽/长文案 | 无主题、机型、动态字体、长事件/错误/图例测试 | 缺失 | tests无对应覆盖 |
| `bun run check` | 只验证TypeScript | 不能作为UI证据 | `package.json` |
| `bun test` | 协议、纯函数、导出文件覆盖较好 | 不能作为组件一致性证据 | tests目录 |
| `build:weapp` | 证明Taro生成产物 | 不能证明Skyline真机布局和交互 | dist产物 |
| 5张真机截图 | 证明不白屏、部分ready态和真实数据可见 | 无同状态桌面截图；未覆盖折叠、空载错、分页、导出、暗色、多设备、所有动作 | 本报告附件清单 |

## 12. 当前已确认一致的主要内容

以下内容已按桌面实际 JSX 复核为一致，避免把“全部重做”误解为所有逻辑都错误：

- 总览标题、添加入口、三项统计名称。
- 可信设备主字段和 presence 三态名称。
- BLE/Wi-Fi 一级 tabs、LAN标题、热点/BLE配网方式名称。
- 当前运行四态、CPR开启badge、运行时间格式。
- 按压模式/深度/频率/潮气量的字段名和单位。
- EtCO₂、SpO₂、脉率字段本身。
- 四个曲线系列名称和单位、整体无曲线空态。
- 固件、协议、连接方式、型号、设备编号五字段顺序和值格式。
- 电池健康值、循环次数、当前容量、满充容量及容量比例算法。
- 日志等级、事件、模块、摘要字段；等级/模块/事件筛选的选项和核心联动。
- 本地/远端分页纯逻辑、日志导出三格式、断点恢复文件层能力。
- 导出浮层的最小化、进度、ETA、暂停、继续、取消和完成分享。

## 13. 结论

当前小程序已经同步了相当一部分协议、数据和纯逻辑，但没有完成桌面实际 UI 的组件级同步。问题不是单一 CSS 或单一 RSSI 数字，而是：

1. 全局壳层、设备切换、三tab结构和连接/告警上下文缺失。
2. 可信设备、当前连接、配对、错误通道和失败session生命周期发生语义漂移。
3. 辅助传感器、告警交互、曲线细节、电池状态色和多个空/载/错分支缺失。
4. 日志页增加桌面没有的日期和“已校验”，同时隐藏桌面默认可见筛选。
5. Skyline真机布局、字号和触控尺寸没有经过有效视觉验收。
6. 现有“parity”测试只检查源码片段，不能证明组件、状态和真机布局一致。

以上为修复前审查结论；后续源码修复和验证结果记录在 §14，尚未提交或推送。

## 14. 并行修复结果（2026-08-24）

本轮按组件边界并行修改，没有调整桌面端源码，也没有提交 `dist/`。所有不一致继续按同一级别处理，没有引入 P0/P1/P2 分类。

### 14.1 已完成的组件修复

- 全局壳层：所有页面持续显示品牌，但按真机复核要求删除独立的“在线/告警”第二栏；主题仅跟随微信/系统，不提供检查更新；子页返回键以内容左边距为固定锚点、标题独立居中；新增底部多设备切换轨道、未知设备类型回退、完整 AppIcon 词表和共享 IconLabel。About 保持为总览页右侧 info 按钮打开弹窗，不改成全局路由。
- 总览与配对：可信设备、当前连接、扫描结果统一动态设备图标和三柱 SignalIndicator，不再显示裸 RSSI/dBm；保留最后连接时间；补连接中/断开中、忘记确认和错误；LAN、BLE、SoftAP 的别名、PIN、动作、说明和局部进度按桌面语义统一。
- 跨组件状态：可恢复坏帧不再把会话标成 failed；致命链路错误移除陈旧活动会话；所有 transport/protocol 原始错误先经过产品文案适配，`invalid-payload` 不再直接进入界面。
- 设备工作区：补监护/设备/日志三项导航、断开动作、未知 Profile 回退、新告警浮层、警告/故障计数、单条/全部清除；指标目标只在运行/暂停显示，空值保持 `--`。
- 传感器与曲线：补真实呼吸率、Wi-Fi 血氧接收状态、单系列空态、四种曲线色、局部 Y 轴、首中末时间刻度、数据点和暗色 Canvas；不再强制从 0 起或全部使用青色。
- 版本与电池：五项版本字段布局稳定；电池补加载/空/错态、设备电量标签、SoH 状态色、空容量单位规则和 44px 触控。
- 日志：筛选默认完整显示；存储总占用、剩余、75% 水位和已用空间构成分层说明；列表只显示桌面实际字段，删除额外日期和“已校验”；翻页回列表起点；保留导出恢复、暂停、继续、取消和完成分享。
- 真机布局约束：页面和组件 CSS 已移除 Grid 依赖，改用 Flex；可见正文/元数据至少 24rpx；按钮和可点击图例至少 88rpx；移除 `break-all/anywhere`，长事件完整换行。

### 14.2 审查后新增发现并修复

桌面端自 `c635a36` 起使用 14 字节 `STREAM_SAMPLE` 并携带 `respirationRateBpm`，小程序仍按旧 12 字节布局解码。该漂移会造成新固件实时采样被当作 `invalid-payload`，也是原始错误和呼吸率恒为 `--` 的共同根因之一。本轮已同步 14 字节偏移、valid bit、状态保留、设备 UI 和黄金向量测试。

### 14.3 二次代码复审与修复

- About 弹窗按桌面端实际 `StatusBar` 弹窗重排：移除额外“关于”标题栏，Logo、产品名、`v版本号`纵向居中，联系方式使用圆角浅色信息框且值左对齐；关闭键使用弹窗相对定位下的右上角绝对锚点和 88rpx 触控区，避免微信原生 Button 默认边距导致真机居中错位。小程序包版本、构建常量与桌面 `package.json`/Tauri 版本统一为 `0.2.1`，并增加一致性测试防止后续漂移。
- 蓝牙设备列表及 Wi-Fi 的 BLE 配网列表扫描按钮补齐桌面端状态：发现期间按钮禁用，文案由“扫描”切换为“扫描中”，完成或失败后恢复。

- 修复日志日期 Picker 仍使用固定 `2026-01-01` 的问题，空筛选现在锚定手机当天日期。
- 日志页恢复设备别名、编号、连接方式和设备电量上下文；未选择设备时不再混合多台设备日志。
- 修复日志存储错误被二次拼成“读取失败：读取失败…”；错误文案只显示一次。
- 修复健康度和当前容量空值仍显示为 `--%`、`-- mAh`；未知值不再携带单位。
- 实际监护曲线补 Catmull-Rom 到 Bézier 平滑路径，目标线继续保持虚线直线。
- 删除错误移植到小程序的手动主题与检查更新入口；微信小程序继续由微信客户端管理主题和版本。
- 导出浮层、告警历史和告警摘要上移避开底部设备轨道；告警 Toast 按新全局顶栏和会话通知动态避让。
- 可恢复坏帧和设备主动断开使用 4 秒全局产品通知；多设备场景下单台断开不会吞掉提示。
- 修复断开失败仍在 `finally` 强制删除会话的问题；失败时保留会话和重试入口。
- 日志页返回动作优先回当前设备，深色导出浮层改为继承全局主题变量。
- 2026-08-25 真机截图再次证明蓝牙添加弹层使用 `ScrollView` 时先出现高度塌陷，改成固定高度后又产生大块空白；最终改为蓝牙使用普通 `View` 按内容自适应，仅 Wi-Fi 长流程使用 `ScrollView`。扫描空态严格与桌面实际 JSX 一致，只显示设备类型图标，不增加说明文字。
- 顶栏取消横向滚动；删除错误移植的主题/更新按钮，也不在 AppChrome 新增 About。About 严格恢复总览页原 info 按钮和弹窗。
- 当前连接空态与桌面一致，整张图标卡可点击；删除额外露出的“添加设备”胶囊按钮。
- `shared/assets` 继续作为桌面与小程序共同的唯一资产源；主题/更新原始图标及所有既有/生成变体完整保留，平台 UI 差异不得驱动共享资产删除。

### 14.4 自动验证

- `bun run check`：通过。
- `bun test`：157 项通过，0 项失败。
- `bun run build:weapp`：通过；173 个模块完成生产构建。
- 生成产物检查：`dist/common.js`、`dist/app.js` 和页面产物没有 `TextEncoder` / `TextDecoder`。
- 新增组件级 parity 合同：全局壳层、信号/配对、设备/告警/传感器、日志字段、无 Grid、字号和触控下限。
- `git diff --check`：通过。

### 14.5 验证边界

以上证明源码、类型、逻辑合同和 Taro 产物生成通过；不能替代微信真机的 Skyline 最终视觉和 BLE/Wi-Fi 交互验收。需要用与原截图相同设备重新覆盖总览空态/失败态、蓝牙扫描、设备故障、设备电池和日志五组场景，确认微信调试浮层存在时仍无遮挡、竖排、Grid 退化或小触控目标。
