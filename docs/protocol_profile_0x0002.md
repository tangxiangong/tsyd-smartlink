# SmartLink Profile `0x0002` 接入说明

新产品使用 `profile_id = 0x0002`。通用信封层（`AA 56` + 版本 + profile + opcode +
seq + payload + CRC16-Modbus）与 TSYD CPR 完全一致，客户端的通用解析器不用改。

客户端侧已经实现 profile codec、动态 profile 传输分派与下述输液泵遥测分页。

## 一、需要新增：profile `0x0002` codec

基础 opcode 的编号与 CPR profile **完全一致**，可以直接复用现有的分派结构。

### 与 CPR 相同的部分

| opcode | 名称 | 方向 | payload |
| ---: | --- | --- | --- |
| `0x01` | `HELLO` | 客户端→设备 | 无 |
| `0x02` | `HELLO_ACK` | 设备→客户端 | `fw_major, fw_minor, fw_patch, model_len, serial_suffix_len, model[], serial_suffix[]` |
| `0x03` | `GET_STATUS` | 客户端→设备 | 无 |
| `0x04` | `STATUS` | 设备→客户端 | 11 字节，Profile 2 字段语义见下文 |
| `0x05` | `START_STREAM` | 客户端→设备 | 无 |
| `0x06` | `ACK` | 双向 | 无 |
| `0x07` | `NACK` | 设备→客户端 | 无 |
| `0x08` | `STOP_STREAM` | 客户端→设备 | 无 |
| `0x09` | `AUTH_REQUEST` | 客户端→设备 | 6 位 PIN |
| `0x0A` | `AUTH_RESULT` | 设备→客户端 | 1 字节结果 |
| `0x20` | `STREAM_SAMPLE` | 设备→客户端 | **接入方定义，见第三节** |
| `0x21` | `TARGETS` | 设备→客户端 | **接入方定义**（可不用） |
| `0x30` | `LOG_EVENT` | 设备→客户端 | 8 字节 |
| `0x31` | `LOG_ACK` | 客户端→设备 | 无 |
| `0x32`~`0x35` | 存储日志分页 | 双向 | 与 MCC 一致，见“结构化日志” |
| `0x36`~`0x37` | 日志占用 | 双向 | 与 Profile 1 相同的严格 13 字节响应，见“结构化日志” |
| `0x38`~`0x39` | 日志模块统计 | 双向 | 严格 8 字节，仅输液操作、输液报警两项 |
| `0x7F` | `ERROR` | 设备→客户端 | 1 字节，回显未识别的 opcode |

输液泵与 MCC 共用设备历史读取、分页、容量与分片导出机制；
`profile_id` 只决定记录目录的可读语义，不能把 Profile 2 的动作/报警码按 CPR 事件解释。

### 配网与会话相关

| opcode | 名称 | 方向 | 说明 |
| ---: | --- | --- | --- |
| `0x0B` | `WIFI_SCAN_REQUEST` | 客户端→设备 | 仅 BLE 通路 |
| `0x0C` | `WIFI_SCAN_RESULT` | 设备→客户端 | 分片：`status, total_len, offset, data[]`，单片数据 ≤ 9 字节 |
| `0x0D` | `WIFI_PROV_BEGIN` | 客户端→设备 | `ssid_len, password_len`；SSID ≤ 20、密码 ≤ 32，越界回 `ERROR` |
| `0x0E` | `WIFI_PROV_CHUNK` | 客户端→设备 | `offset, data[]`；单片数据仅受最大 payload 限制（≤ 31 字节） |
| `0x0F` | `WIFI_PROV_COMMIT` | 客户端→设备 | 无 |
| `0x10` | `WIFI_PROV_RESULT` | 设备→客户端 | 9 字节：结果、错误码、IPv4、端口 |
| `0x11`~`0x14` | `SETUP_AUTH_*` | 双向 | SoftAP 配网的会话绑定，见下 |
| `0x15` | `WIFI_PROV_ACK` | 客户端→设备 | `session_id_le32`；seq 与结果相同 |
| `0x16` | `WIFI_ONBOARDING_CANCEL` | 客户端→设备 | `session_id_le32, reason` |
| `0x17` | `SESSION_CLOSING` | 设备→客户端 | 1 字节关闭原因，见下 |

凭据按 `ssid || password` 拼成一段连续字节，分片必须**按 `offset` 顺序连续送**：
`offset` 不等于当前进度、或越过 `BEGIN` 声明的总长度，都回 `ERROR`。同一片重传
（偏移落在已收区间且内容完全一致）是幂等的，设备照常 ACK 而不报错。

配网从 `BEGIN` 到 `COMMIT` 的总时限是 120 秒；`COMMIT` 时若未收齐声明的长度，
回 `ERROR`。

BLE 配网的 COMMIT 会启动真实联网，设备在 `WIFI_GOT_IP` 后查询 `STAINFO`；只有
`+STAINFO:3` 与格式完整的详情行同时成立、其中 IPv4 非零，且 `AT+WAUTOCONN=1`
成功，才发送 9 字节成功结果：
`result, error_code_le16, ipv4[4], port_le16`。

SoftAP 的 COMMIT 使用当前整机相同的两阶段握手：第一帧只武装事务并回普通 ACK，
客户端收到后再发第二帧，设备才提交凭据，避免客户端尚未确认收齐就拆掉热点链路。
结果用第二帧 COMMIT 的 seq，每 1 秒重发、最多 40 次；客户端解析完整结果后发送
同 seq 的 `WIFI_PROV_ACK`，payload 必须是当前 `session_id_le32`。错误 seq、旧 session
或错误长度全部忽略，正确确认本身不再回普通 ACK。断线重连后客户端可用新 seq 重发
COMMIT 续取同一终态，不会再次提交凭据。成功联网后原热点 TCP 已失效，客户端回到
目标局域网后用 UDP 端口 `18080` 重新发现设备并完成上述续取；确认后设备退出 UDP
透传、删除临时 UDP server，再恢复普通 TCP server。
成功结果确认后退出 SoftAP；失败结果确认或发送超时后清理本次提交并重建 SoftAP，
onboarding session id 继续有效，客户端重连并重新认证绑定后可再次发送
`BEGIN/CHUNK/COMMIT`。`WIFI_ONBOARDING_CANCEL` 的 reason 仅接受
1（用户取消）、2（WiFi 关闭）、3（超时）、4（无线恢复），合法取消会撤销待执行或
在途的本次联网操作。

### `SESSION_CLOSING`（1 字节）

设备在主动关机或关闭当前无线链路前发出，客户端以**同序号 `ACK`** 确认并进入
"正在关闭"提示。原因值：`1` 设备关机、`2` 蓝牙关闭、`3` WiFi 关闭、
`4` 无线模块重启。

设备最多等 1 秒；客户端不确认也必须继续执行关闭——软件响应不能成为设备安全
状态的前置条件。异常掉电没有机会发这一帧，客户端仍须通过链路事件或遥测静默
超时收敛。

这条帧走设备主动帧的 seq 区间（WiFi 上是高半区），因此客户端回的 `ACK` 也带
高半区 seq，是高半区丢弃规则的例外之一。

### `SETUP_AUTH_*` 是会话绑定，不是密码学挑战应答

PIN 已经由 `AUTH_REQUEST` 单独验证过。`SETUP_AUTH_BEGIN` 的应答只回填当前配网
session id、其余字段清零，作用是把已通过的认证绑定到某一次 SoftAP 配网会话上，
防止跨会话串用。其中没有 nonce 校验，也没有 HMAC 比对。

SoftAP 配网会话期间，WiFi 通路只走配网握手：`HELLO` 也会被回 `ERROR`，
PIN 未过时回的是 `SETUP_AUTH_RESULT` 而不是 `AUTH_RESULT`。

### `STATUS`（11 字节，Profile 2 活动态与报警态独立）

| 偏移 | 长度 | 字段 |
| ---: | ---: | --- |
| 0 | 1 | `state`：0 待机、1 运行、2 暂停；3 保留，客户端必须拒绝 |
| 1 | 1 | `mode`：当前输液模式，0 滴数、1 容量、2 体重、3 药物、4 编程、5 时间总量、6 新生儿、7 微量 |
| 2 | 4 | `runtime_seconds` |
| 6 | 2 | `battery_voltage_mv`，小端毫伏，`0xFFFF` 未知 |
| 8 | 2 | `fault_code`：0 无报警，1..20 当前活动报警 |
| 10 | 1 | `charge_state`：0 未充电、1 充电中、2 已充满 |

`state` 只描述输注活动，`fault_code` 独立描述报警；因此“待机 + 长时间未操作”必须编码为
`state=0, fault_code=20`，不得把报警覆盖成故障运行态。客户端协议模型将非零
`fault_code` 解码为 `AlarmLifecycle.Active`。

电池电量仅传输电压，固件直接使用从机上报的 mV 值，避免 HMI 的 0.1 V 截断。
`0xFFFF` 和 0 mV 均显示未知。桌面端与小程序使用相同的分段线性估算并四舍五入到整数，
结果限制在 0..100%；充电状态独立展示，不覆盖电压估算结果。

电池参数为三节串联锂电池、标称 11.1 V、2200 mAh / 24.42 Wh。容量不是电压换算系数，
标称电压也不代表满电。默认显示曲线如下，9.7 V 取自现有固件耗尽阈值，12.6 V 为
3 × 4.2 V；中间点是产品显示估算值，尚未经过该型号电池实测标定。

| 电压（V） | 估算电量（%） |
| ---: | ---: |
| ≤ 9.7 | 0 |
| 10.5 | 5 |
| 10.8 | 10 |
| 11.1 | 20 |
| 11.4 | 40 |
| 11.7 | 60 |
| 12.0 | 80 |
| 12.3 | 90 |
| ≥ 12.6 | 100 |

电压法受负载、充电、温度和老化影响；后续应使用该电池包的实测曲线校准，不能据此保证
剩余运行时间。参见 [TI 电量计说明](https://www.ti.com/product-category/battery-management-ics/battery-fuel-gauges/overview.html)。
这次变更不支持旧的 10 字节百分比状态包，固件与客户端必须同步升级。
CPR Profile 0x0001 保持原有协议。

### `AUTH_RESULT` 结果码

`0x00` 通过、`0x01` PIN 错误、`0x02` 锁定、`0x03` 需要认证。

未通过认证前，除 `AUTH_REQUEST` 外的任何 opcode 都会收到 `AUTH_RESULT=0x03`。
连续 5 次 PIN 错误后锁定 30 秒，锁定期内即使 PIN 正确也回 `0x02`。

**例外**：WiFi 通路上 `HELLO` 免认证应答，让客户端先确认这是不是自己要找的设备。
BLE 通路上 `HELLO` 仍需先认证。

## 二、需要修改：通用层的长度上限

profile `0x0002` 的实时页使用协议上限 32 字节 payload，因此通用层必须同时接受
`payload_len <= 32`、完整帧长 `<= 44`；桌面端和小程序的流式解码器必须用同一上限，
不能由业务页突破这一上限。

完整出厂编号也不能继续使用 CPR 旧客户端的 16 字节假设。

完整出厂编号 = **型号前缀 + 8 位数字后缀**，前缀长度随产品变化：

| 型号前缀 | 完整编号示例 | 长度 |
| --- | --- | ---: |
| `TS-3003E` | `TS-3003E20260001` | 16 |
| `TS-1003AH` | `TS-1003AH20260001` | **17** |

握手固定头 5 字节，型号长度 1..16，编号后缀长度只能为 0 或 8。
型号始终返回，编号后缀只在已编号时返回；最大载荷 29 字节。客户端把二者拼接为完整编号，
未编号时保持 `productNumber=null`，使用独立的 `model` 展示型号。
此格式与 MCC 一致，固件与桌面/小程序需配套升级，不保留旧握手格式降级。

**发现列表的广播名也不得按固定长度切分**，前缀长度是变量。

两端测试同时覆盖 32 字节实时页的完整传输路径，以及 17 字节编号的读取。

## 二·五、设备命名与 PIN（硬性标准）

客户端按下列规则识别设备与计算 PIN，**规则由设备、客户端、产线三方共同遵守，
任何一方都不得自行更改**。设备侧不下发名称，也不下发 PIN，两端各自从出厂编号推导。

完整编号 = **型号前缀 + 8 位出厂后缀**，例如 `TS-3003E` + `20260001`：

| 项 | 派生规则 | 示例 |
| --- | --- | --- |
| BLE 广播名 | **等于完整编号** | `TS-3003E20260001` |
| SoftAP 热点名 | 完整编号 + `-SETUP` | `TS-3003E20260001-SETUP` |
| SoftAP 热点密码 | `TSYD` + PIN | `TSYD260001` |
| 配对 PIN | **出厂后缀的后 6 位** | `260001` |

用户在设备列表里看到的就是机身上印的那串编号，需要输入的 PIN 就是该编号的后六位。

**未写出厂编号的设备**：后缀不是恰好 8 位数字时一律视为未编号，此时广播名退化为
型号前缀（如 `TS-3003E`），热点名为 `TS-3003E-SETUP`，PIN 为工厂默认 `123456`，
热点密码为 `TSYD123456`。这是合法状态，客户端必须能正常连接这类设备。

**长度不固定**：型号前缀随产品变化（`TS-3003E` 8 字符、`TS-1003AH` 9 字符），
完整编号上限 24 字符。客户端解析编号与广播名时必须按长度字段读取，
不得按固定长度切分——这正是第二节要放宽长度上限的原因。

## 三、输液泵 `STREAM_SAMPLE` 分页

所有页都以 `schema, page_kind, generation, flags` 开头；当前 `schema=1`。整数均为
小端。配置变化时 `generation` 递增，客户端收到新 generation 后丢弃上一代辅助页。

### kind 0：实时页（32 字节）

`flags.bit0..2` 分别表示压力、加热设定、当前温度有效；`flags.bit3..7`
持续携带设备端锁存的当前报警编号（0 无报警，1..20 对应报警目录）。报警产生后该字段
保持非零，只有设备实体报警复位操作生效后才清零；App 无权清除常驻报警。`LOG_EVENT`
是独立的一次性事件并进入事件历史；仅在没有同设备同码活动报警时显示 3 秒提醒，活动
报警接管后必须取消对应临时提醒，设备复位后不得再次浮现。
客户端协议模型将 `LOG_EVENT` 解码为 `AlarmLifecycle.Transient`。
特殊状态占偏移 5 的 bit0..1，活动状态占 bit2..3（0 待机、1 输液、2 暂停；3 保留并拒绝）。
活动状态与 `flags.bit3..7` 的当前报警编号相互独立。

| 偏移 | 长度 | 字段与单位 |
| ---: | ---: | --- |
| 4 | 1 | 输液模式：0 滴数、1 容量、2 体重、3 药物、4 编程、5 时间总量、6 新生儿、7 微量 |
| 5 | 1 | bit0..1 特殊状态：0 无、1 KVO、2 Bolus、3 预充；bit2..3 运行状态 |
| 6 | 2 | 滴系数，滴/mL |
| 8 | 4 | 当前流速，`mL/h × 100` |
| 12 | 4 | 预置量，`mL × 10` |
| 16 | 4 | 累计量，`mL × 10` |
| 20 | 4 | 剩余秒数；`0xFFFFFFFF` 未知 |
| 24 | 2 | 当前压力，`kPa × 10`；`flags.bit0` 有效 |
| 26 | 2 | 压力量程，`kPa × 10` |
| 28 | 2 | 加热设定，`°C × 10`；`flags.bit1` 有效 |
| 30 | 2 | 当前温度，`°C × 10`；`flags.bit2` 有效 |

### kind 1：模式详情页（28 字节）

| 偏移 | 长度 | 字段与单位 |
| ---: | ---: | --- |
| 4 | 4 | 药物浓度 ×100，`0xFFFFFFFF` 未知 |
| 8 | 4 | 剂量速度 ×100，`0xFFFFFFFF` 未知 |
| 12 | 2 | 体重 ×10，`0xFFFF` 未知 |
| 14 | 1 | 当前编程阶段，零基 |
| 15 | 1 | 已配置阶段数 |
| 16 | 4 | 阶段等待秒数，`0xFFFFFFFF` 未知 |
| 20 | 4 | 总输注秒数，`0xFFFFFFFF` 未知 |
| 24 | 4 | 已输注秒数，`0xFFFFFFFF` 未知 |

### kind 2：文本分片（7–32 字节）

`payload[4]=text_kind`（0 输液器品牌、1 药物名），随后为 `total_len, offset,
utf8_bytes[]`。单片最多 25 字节；offset 是**字节偏移**，可能落在多字节字符中间。
客户端必须按 generation、kind、offset 先组装完整字节串，之后只做一次 UTF-8 解码，
不得逐片转换成 JavaScript 字符串再拼接。

### kind 3：编程阶段（18 字节）

`index, configured, duration_seconds_le32, volume_x10_le32, flow_x100_le32`。
index 为 0–7；未配置的阶段用 `configured=0` 明确清除。

设备每 500 ms 发布一页：实时页与辅助页交替，辅助页依次轮转模式详情、两类文本
分片和八个编程阶段。

### 结构化日志

`LOG_EVENT` 仍为 8 字节：`level, module, code_le16, arg0_le16, arg1_le16`。
输液泵使用 `module=1`，实时无线仅发送 `0x0200 + alarm_id` 报警：高优先级为
ERROR，中低优先级为 WARN。设备操作的 INFO 记录继续写入本地历史，不进入
实时 `LOG_EVENT` 队列；无线协议不传输本地化文本。

报警目录与设备屏幕使用同一编号：`1` 下气泡报警、`3` 下游阻塞、`4` 上游阻塞、
`9` 上气泡传感器故障、`10` 上压力传感器故障、`14` 上气泡报警、`15` 下气泡
传感器故障、`16` 下压力传感器故障；`17..20` 依次为电池电量低、加热器故障、
交流电源断开、长时间未操作。`STATUS.fault_code`、`LOG_EVENT.code` 与屏幕必须保持一致。
编号 `6`（输液速度异常）与 `12`（系统故障）当前仅保留在目录中，固件尚无产生路径。

`STATUS.fault_code` 表示设备端锁存的当前活动报警，客户端连接或重连后必须立即按报警目录
常驻显示；只有设备实体报警复位操作可以使其变为 0。`LOG_EVENT` 表示本次连接期间发生过
的一次性报警事件，只用于通知与历史，不得累计成“活动报警”数量；与活动报警同设备同码
时只保留常驻显示。当前协议只提供一个活动报警编号，因此概览统计“报警设备”，每台设备
计 `0` 或 `1`。

#### 存储历史、总条数与分片导出

Profile 2 使用与 MCC 同类的二进制按日文件、运行时索引和固定容量循环保留，但记录目录
只包含输液泵实际产生的操作与报警：

| opcode | 名称 | payload |
| ---: | --- | --- |
| `0x32` | `LOG_DAY_REQUEST` | `day_index_le16`，0 为最新日期 |
| `0x33` | `LOG_DAY` | `total_days_le16, valid_u8, date_yyyymmdd_le32, record_count_le32` |
| `0x34` | `STORED_LOG_REQUEST` | `date_yyyymmdd_le32, record_index_le32` |
| `0x35` | `STORED_LOG` | `timestamp_sec_le32, level_u8, module_u8, code_le16, arg0_le16, arg1_le16` |
| `0x36` | `LOG_STORAGE_REQUEST` | 无 |
| `0x37` | `LOG_STORAGE` | 严格 13 字节：`flags_u8, capacity_bytes_le32, total_records_le32, record_slot_size_le16, total_days_le16` |
| `0x38` | `LOG_MODULE_USAGE_REQUEST` | 无 |
| `0x39` | `LOG_MODULE_USAGE` | 严格 8 字节：`operation_records_le32, alarm_records_le32` |

设备端每条二进制槽固定 32 字节，含结构化字段、CRC 与保留字节；CRC 只用于设备端读取
校验，不进入 `0x35`。日志按日期文件存储，设备维护日期、总数与模块计数；到达容量水位后
循环删除最旧日期文件。客户端容量条按 `total_records * record_slot_size` 计算日志记录占用，
组成条只按 `0x39` 返回的两个真实模块计数生成，计数为零的模块不制造可见色段。

`LOG_STORAGE.total_records` 是日志页显示的设备总条数与无筛选总页数的唯一依据，不能用
本次连接期间收到的 `LOG_EVENT` 数组代替。客户端按日期从新到旧、日期内按
`record_index` 从大到小读取，每个可见页面最多 10 条；导出按 50 条扫描批次分片读取，
不能一次把设备全部历史装入内存。

桌面端 `HistoryCursor` 保存 `day_index, record_offset, date_yyyymmdd,
snapshot_record_count, before_date_yyyymmdd`。首次进入或刷新从空游标开始；翻页保存每页
起点；导出每完成一个批次便持久化下一游标、已扫描条数、已匹配条数和文件已提交字节数。
任何 Profile 的连接中断后都不得自动继续导出；已有检查点只供用户重新连接后手动继续。
重复批次通过截断到已提交字节数保证幂等。
若保留策略已移除游标日期或日期记录数回退，客户端必须明确提示游标失效并重新查询，
不得静默跳记录。Profile 2 的 `timestamp_sec` 是当天秒数，显示时间由
`date_yyyymmdd + timestamp_sec` 组合，不能按 Unix epoch 解读。

存储目录独立于 CPR：`module=1` 只接受当前固件实际产生的关机 `0x0102`、开始输注
`0x0105`、停止输注 `0x0106`、开始预充 `0x0107`、开始/停止 Bolus `0x0109/0x010A`；
`module=2` 的 `0x0201..0x0214` 对应 20 个输液泵报警。客户端必须以中文
可读名称和原因显示这些事件，不能展示裸代码、参数或 CRC。

## 四、传输层

- **BLE**：GATT 透传，Service `55535343-fe7d-4ae5-8fa9-9fafd205e455`、
  TX `49535343-8841-43f4-a8d4-ecbe34729bb3`（NOTIFY）、
  RX `49535343-1e4d-4bd9-ba61-23c647249616`（WRITE）。与 CPR 完全相同。
- **WiFi 常规会话**：`TSL1` + 两位十六进制长度 + 帧的十六进制文本，TCP 端口
  `18080`。
- **SoftAP 成功结果回程**：客户端回到目标局域网后向端口 `18080` 发 UDP 发现包，
  设备以同一 `TSL1` 信封回传结果；ACK 后恢复普通 TCP。

`TSL1` 信封是 ASCII，接收侧要认大小写十六进制，并处理半包、粘包、前导噪声。
BLE、LAN 与 SoftAP 会话在发送第一帧前按广播名/热点名/发现结果选择 profile；LAN
首次发现会探测 `0x0001` 与 `0x0002`，已信任设备沿用其保存的 profile。

## 五、seq 分区（WiFi 通路）

客户端请求用 `0..127`，设备主动帧（`STREAM_SAMPLE` / `LOG_EVENT` /
`SESSION_CLOSING`）用 `128..255`。**客户端用高半区 seq 发的请求会被设备整帧
丢弃、不作任何应答。**

两个例外：`LOG_ACK` 与 `SESSION_CLOSING` 的 `ACK`，它们本来就要回带设备发出的
高半区 seq。

BLE 通路没有这个划分，设备主动帧从 1 开始循环。

## 六、连接流程

1. 建立 GATT 连接并订阅 TX（或建立 TCP 连接）。
2. 发 `AUTH_REQUEST`，PIN 按第二·五节的硬性标准计算：出厂编号的后 6 位；
   未编号设备用 `123456`。
3. 收到 `AUTH_RESULT=0x00` 后发 `HELLO`。（WiFi 上可以先发 `HELLO` 确认设备身份。）
4. 从 `HELLO_ACK` 读固件版本与出厂编号。
5. 发 `START_STREAM`，收到同序号 `ACK` 后开始接收 `STREAM_SAMPLE`。
6. 收到 `LOG_EVENT` 时回同序号 `LOG_ACK`，否则设备会重传 3 次后丢弃。
7. 收到 `SESSION_CLOSING` 时回同序号 `ACK`，然后按原因提示用户；实时会话在
   BLE/TCP 真实断开后才结束。
