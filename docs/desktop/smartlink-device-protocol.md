# SmartLink 通用设备协议

状态：当前实现基线。桌面端与设备端均只实现本文定义的 V1.0 应用协议，
不兼容开发阶段的旧线格式。

## 1. 设计边界

BLE 和 Wi-Fi 只负责传输同一种应用帧。通用层提供帧边界、版本、Profile、操作码、
序号、长度和 CRC；每个产品 Profile 独立定义自己的 Payload。

客户端以 `(profile_id, opcode)` 选择解码器。未知 Profile 不得套用其他设备的状态、
控制或界面。

## 2. 通用二进制帧

| 偏移 | 长度 | 字段 |
| ---: | ---: | --- |
| 0 | 2 | Magic：`AA 56` |
| 2 | 1 | `version_major`：`01` |
| 3 | 1 | `version_minor`：`00` |
| 4 | 2 | `profile_id`，little-endian |
| 6 | 1 | `opcode` |
| 7 | 1 | `seq` |
| 8 | 2 | `payload_len`，little-endian，范围 `0..32` |
| 10 | N | Profile Payload |
| 10+N | 2 | CRC16-Modbus，little-endian |

完整帧长度为 `12 + payload_len`，最大 44 字节。CRC 初值 `0xFFFF`、多项式
`0xA001`，覆盖 `version_major` 到 Payload 末尾，不包含 Magic 和 CRC 自身。

接收端必须支持拆包、粘包、前导噪声、坏 CRC 后重新同步，并严格拒绝错误版本和
错误长度。通用帧解码层保留未知 Profile，具体产品 codec 必须拒绝不属于自己的
`profile_id`。

## 3. 传输映射

BLE 使用同一字节流进行写入与通知；一次 GATT 操作不代表一帧边界。客户端将单次
写入以连接的 ATT MTU 减 3 为上限；未知时按 20 字节分片。30 字节的历史 READ 和
21 字节的 CREDIT 在链路容量足够时整帧写入。接收端按应用帧长度重组跨写入的数据。

Wi-Fi TCP 使用 ASCII 信封传输二进制应用帧：

```text
TSL1LL<UPPERCASE_HEX_FRAME>
```

`LL` 是两位大写十六进制的原始二进制帧字节数，完整设备帧的范围是 `0C..2C`；正文长度必须严格
等于 `LL × 2` 个十六进制字符。信封没有逗号、空格或 CRLF 终止符，接收端按
`TSL1` 前缀和 `LL` 流式分帧。

## 4. TSYD CPR Profile

`profile_id = 0x0001`。

| Opcode | 名称 | 方向 | Payload |
| ---: | --- | --- | --- |
| `01` | `HELLO` | Client → Device | 空 |
| `02` | `HELLO_ACK` | Device → Client | `fw_major, fw_minor, fw_patch, model_len, serial_suffix_len, model[], serial_suffix[]` |
| `03` | `GET_STATUS` | Client → Device | 空 |
| `04` | `STATUS` | Device → Client | 固定 10 字节：末字节为 `charge_state`（0 未充电、1 充电中、2 已充满） |
| `05` | `START_STREAM` | Client → Device | 空 |
| `06` | `ACK` | Device → Client | 空 |
| `07` | `NACK` | Device → Client | 空 |
| `08` | `STOP_STREAM` | Client → Device | 空 |
| `09` | `AUTH_REQUEST` | Client → Device | 6 位 PIN |
| `0A` | `AUTH_RESULT` | Device → Client | 1 字节结果 |
| `0B` | `WIFI_SCAN_REQUEST` | Client → Device | 空 |
| `0C` | `WIFI_SCAN_RESULT` | Device → Client | CPR 自定义扫描数据 |
| `0D` | `WIFI_PROVISION_BEGIN` | Client → Device | CPR 自定义配网数据 |
| `0E` | `WIFI_PROVISION_CHUNK` | Client → Device | CPR 自定义分片数据 |
| `0F` | `WIFI_PROVISION_COMMIT` | Client → Device | CPR 自定义提交数据 |
| `10` | `WIFI_PROVISION_RESULT` | Device → Client | CPR 自定义结果数据 |
| `20` | `STREAM_SAMPLE` | Device → Client | 固定 14 字节 |
| `21` | `TARGETS` | Device → Client | 固定 6 字节 |
| `22` | `GET_BATTERY` | Client → Device | 空 |
| `23` | `BATTERY` | Device → Client | 固定 7 字节 |
| `30` | `LOG_EVENT` | Device → Client | 固定 8 字节 |
| `31` | `LOG_ACK` | Client → Device | 空 |
| `32` | `LOG_DAY_REQUEST` | Client → Device | 存储日志日期查询 |
| `33` | `LOG_DAY` | Device → Client | 固定 11 字节 |
| `34` | `STORED_LOG_REQUEST` | Client → Device | 存储日志记录查询 |
| `35` | `STORED_LOG` | Device → Client | CPR 固定 31 字节，含 11 字节元数据和 20 字节数据区 |
| `7F` | `ERROR` | Device → Client | 1 字节错误码 |

`STREAM_SAMPLE` 的深度字段（偏移 0，u16，单位 0.1 mm，有效位 flags bit 0）
表示设备最近完整按压周期的实际峰值，与 debug-app 周期报告一致，不是瞬时光学深度。
设备在周期之间重复发送该结果；首个周期完成前深度无效。客户端按有效位解码为数值或
`null`，不再次扣除零点、不将相同值去重为丢失，也不从采样帧数量推算按压次数。

CPR Profile 内的多字节字段统一使用 little-endian。实时日志等级只定义
`1=Warn`、`2=Error`；模块编号 `7` 为 Handle。

电池详情不进入周期 `STATUS` 或 `STREAM_SAMPLE`。用户打开电池页或点击手动刷新时，
客户端发送一次 `GET_BATTERY`，设备返回同序号 `BATTERY`：`soh_percent(u8),
cycle_count(u16), remaining_capacity_mah(u16), full_charge_capacity_mah(u16)`。
SOH 的未知值为 `0xFF`，三个 `u16` 字段的未知值为 `0xFFFF`。

## 无线历史导出

BLE 和 Wi-Fi 在已认证的连接上使用下列消息。历史列表按页批读，遇到日期边界、设备单批上限或筛选结果不足一页时继续读取。以下字段均按表内顺序紧密排列，多字节整数使用小端序。外层帧序号关联一次请求，非零的 32 位 `token` 标识导出快照，非零的 32 位 `batch` 标识一次批读。客户端为新任务生成随机 token，同一连接只有一个进行中的批次。

| 十六进制操作码 | 方向 | 载荷，从左到右 |
| --- | --- | --- |
| `40 OPEN` | 客户端 → 设备 | token:u32、mode:u8。0 建立新快照，1 恢复已有快照。 |
| `41 OPENED` | 设备 → 客户端 | token:u32、maxBatch:u8（1–50 条）。 |
| `47 SNAP_DAY` | 客户端 → 设备 | token:u32、目录索引:u16，索引 0 为最新。响应使用同序号的 `33 LOG_DAY`，返回快照中的目录总数、有效标志、流键及条数。 |
| `42 READ` | 客户端 → 设备 | token:u32、batch:u32、流键:u32、起始物理索引:u32、记录数:u8、初始发送额度:u8。设备从起始索引倒序发送指定条数。 |
| `43 DATA` | 设备 → 客户端 | batch:u32、从 0 连续递增的分片号:u16、1–26 字节正文。 |
| `44 END` | 设备 → 客户端 | batch:u32、状态:u8、完整记录数:u8、分片数:u16、正文 CRC16:u16。 |
| `45 CREDIT` | 客户端 → 设备 | token:u32、batch:u32、追加额度:u8。单向发送，无应答。 |
| `46 CLOSE` | 客户端 → 设备 | token:u32。释放传输资源，返回同序号 ACK；快照可用于手动恢复。 |

设备对 READ 返回的全部 DATA 和 END 均回显 READ 的外层序号。初始和追加额度每次允许 1–16 个 DATA，END 无需额度。客户端接收并释放缓冲后补充额度。设备仅在有额度且链路可发送时推进；历史帧须让出控制响应和实时报警的发送机会。批次不得超过 OPENED 上限或跨越一个流的边界。

各 DATA 正文拼接成连续字节流，分片可以跨越记录边界。每条记录以一字节主记录长度开头，后跟对应 Profile 的完整 STORED_LOG 载荷。CPR 主记录长 31 字节，输液泵长 12 字节；注射泵主记录长 32 字节，紧接同一物理索引的 32 字节 STORED_LOG_DETAIL。CRC16-Modbus 从 `FFFF` 起算，覆盖拼接后的全部正文，含各条长度字节。END 状态 0 表示成功，1 表示快照过期，2 表示范围非法，3 表示设备无法完成本批读取或发送。CPR 的蓝牙链路遇到从板明确拒收时在原发送期限内重试同一分片；分片最终发送失败时尝试返回状态 3。失败 END 的记录数和分片数均为 0，CRC 为 FFFF。OPEN 和 SNAP_DAY 失败时返回同序号 ERROR，载荷为失败操作码和一字节状态（1 快照过期，2 参数或范围非法，3 存储失败或忙）。仅含操作码的普通 ERROR 表示未分类错误，保留已有断点。

客户端仅提交分片连续、正文完整、记录数和 CRC 均相符的批次。文件追加成功后保存下一游标和已提交字节数；恢复时先截断未提交的文件尾，使用原 token 恢复快照。关闭或断连可释放正在发送的数据。快照失效后，客户端必须提示重新开始。实时日志的 LOG_ACK 与批量导出的流控相互独立。

文件导出通过 BLE 或 Wi-Fi 发送 OPEN 后，每次等待应答 4 秒。超时最多重发 2 次，沿用同一连接、请求序号、token 和模式。读取批次时，连续 8 秒没有有效分片即超时。可恢复的批次错误最多自动重读 3 次。每次先用 CLOSE 结束上一轮，再用原 token 恢复快照，换新 batch 读取同一范围。重试用尽时保留已提交的断点。暂停、取消、断连、快照过期和范围错误会终止当前读取。

CPR、输液泵和注射泵各自保留一份导出快照。OPEN 成功的连接在批次结束及客户端写文件期间继续占用快照。其他连接使用不同 token 新建导出时，设备返回忙。CLOSE、断连或认证重置释放当前连接的占用。所有连接释放后，客户端可以用原 token 恢复；若已创建新快照，再恢复旧 token 会返回快照过期。

## 5. 会话与产品路由

每条 BLE 或 Wi-Fi 连接拥有独立 `sessionId`，所有状态、遥测和日志必须按会话隔离。
断开一台设备不得清除其他会话。产品路由使用 `profile_id`，`HELLO_ACK` 中的
`product_number` 用于识别具体设备；广播名称只用于发现列表展示。

`HELLO_ACK` 固定头为 5 字节：固件版本 3 字节、型号长度 1 字节、编号后缀长度 1 字节。
随后依次携带型号和编号后缀。型号为 1..16 字节 ASCII 字母、数字或连字符，必须存在；
编号后缀为 0 或 8 字节，非空时只允许 ASCII 数字。最大载荷 29 字节。
客户端独立保留 `model`；`productNumber` 为型号加编号后缀，未编号时为 `null`。
因此未编号设备仍能显示真实型号，且不会用型号冒充可恢复信任的设备编号。
固件与客户端需同步升级，此格式不接受旧的仅上报完整编号的握手载荷。

新增产品时必须分配独立 Profile，并提供对应的 codec、状态归约器、界面和协议测试；
不得向 CPR Payload 添加跨产品字段，也不得用 TLV 或旧帧格式做隐式降级。
