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
| `0x02` | `HELLO_ACK` | 设备→客户端 | `fw_major, fw_minor, fw_patch, product_number_len, product_number[]` |
| `0x03` | `GET_STATUS` | 客户端→设备 | 无 |
| `0x04` | `STATUS` | 设备→客户端 | 10 字节，布局与 CPR 相同 |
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
| `0x32`~`0x35` | 存储日志分页 | 双向 | SDK 支持接入方回调；当前输液泵固件未接入本地历史，客户端不得主动查询 |
| `0x7F` | `ERROR` | 设备→客户端 | 1 字节，回显未识别的 opcode |

当前输液泵接入只发布经过可读目录约束的实时报警，不注册存储日志、日志占用或电池详情
回调。SmartLink 连接到 `profile_id=0x0002` 后不得发送 CPR 专属的 `0x36`~`0x39`
日志占用请求，也不得把这些未实现能力的失败显示成设备故障。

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

### `STATUS`（10 字节，与 CPR 相同）

| 偏移 | 长度 | 字段 |
| ---: | ---: | --- |
| 0 | 1 | `state`：0 待机、1 运行、2 暂停、3 故障 |
| 1 | 1 | `mode`：仅运行态有效，其余固定 `0x00` |
| 2 | 4 | `runtime_seconds` |
| 6 | 1 | `battery_percent`，`0xFF` 未知 |
| 7 | 2 | `fault_code` |
| 9 | 1 | `charge_state`：0 未充电、1 充电中、2 已充满 |

### `AUTH_RESULT` 结果码

`0x00` 通过、`0x01` PIN 错误、`0x02` 锁定、`0x03` 需要认证。

未通过认证前，除 `AUTH_REQUEST` 外的任何 opcode 都会收到 `AUTH_RESULT=0x03`。
连续 5 次 PIN 错误后锁定 30 秒，锁定期内即使 PIN 正确也回 `0x02`。

**例外**：WiFi 通路上 `HELLO` 免认证应答，让客户端先确认这是不是自己要找的设备。
BLE 通路上 `HELLO` 仍需先认证。

## 二、需要修改：通用层的长度上限

profile `0x0002` 的实时页占满 32 字节 payload，因此通用层必须同时接受
`payload_len <= 32`、完整帧长 `<= 44`；桌面端和小程序的流式解码器必须用同一上限，
不能只让 profile codec 接受 32 字节、却在外层传输解析时提前拒绝。

完整出厂编号也不能继续使用 CPR 旧客户端的 16 字节假设。

完整出厂编号 = **型号前缀 + 8 位数字后缀**，前缀长度随产品变化：

| 型号前缀 | 完整编号示例 | 长度 |
| --- | --- | ---: |
| `TS-3003E` | `TS-3003E20260001` | 16 |
| `TS-1003AH` | `TS-1003AH20260001` | **17** |

客户端此前把 `product_number_len > 16` 判为非法帧，17 字符编号的设备会**直接
连不上**。上限须放宽到协议上限 `28`（最大 payload `32` − `HELLO_ACK` 固定头 `4`），
并一律按 `product_number_len` 字段读取，不得假设固定长度。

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

| 偏移 | 长度 | 字段与单位 |
| ---: | ---: | --- |
| 4 | 1 | 输液模式：0 滴数、1 容量、2 体重、3 药物、4 编程、5 时间总量、6 新生儿、7 微量 |
| 5 | 1 | 特殊状态：0 无、1 KVO、2 Bolus、3 预充 |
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

现有传感器故障不得合并：`alarm_id=9` 为上气泡传感器故障、`10` 为上压力
传感器故障、`18` 为下气泡传感器故障、`19` 为下压力传感器故障。设备屏幕可继续
复用气泡/压力故障图标，但 `STATUS.fault_code` 与 `LOG_EVENT.code` 必须保留实际编号。
编号 `6`（输液速度异常）与 `12`（系统故障）当前仅保留在目录中，固件尚无产生路径。

`STATUS.fault_code` 表示当前活动报警，客户端连接或重连后必须立即按报警目录显示；
`LOG_EVENT` 表示本次连接期间发生过的报警事件，只用于通知与历史，不得累计成“活动报警”
数量。当前协议只提供一个活动报警编号，因此概览统计“报警设备”，每台设备计 `0` 或 `1`。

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
