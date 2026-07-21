# SmartLink 通用设备协议与模块内核

状态：设计基线。现有 `modelId = 0x01` 继续使用 CPR V1 帧；新型号按本文扩展。

## 1. 核心结构

```text
BLE / Wi-Fi 会话（可同时存在多个）
              ↓
DeviceProfile + DeviceEvent
              ↓
DeviceRegistry.resolve(modelId, protocolVersion)
              ↓
DeviceModule（每个型号独立）
              ↓
该型号自己的状态、指标、报警、控制和界面
```

连接层不包含产品类型判断。握手返回 `modelId` 后，注册表选择模块；没有匹配模块时保持连接并显示“不支持该型号”，不得套用其他设备界面。

前端内核接口位于 `src/lib/device-kernel/types.ts`：

```ts
interface DeviceModule {
  id: string;
  matches(profile: DeviceProfile): boolean;
  displayName(profile: DeviceProfile, locale: Locale): string;
  createInitialState(): DeviceModuleUpdate;
  reduce(state: unknown, event: DeviceEvent): DeviceModuleUpdate;
  logs(state: unknown): MachineLog[];
  View: ComponentType<DeviceModuleViewProps>;
}
```

新增型号只需新增一个 `DeviceModule` 并注册，不修改连接页、总览页和会话内核。

## 2. 多设备会话

每条连接必须有全局唯一 `sessionId`：

- BLE：`ble:<peripheralId>`
- Wi-Fi：`wifi:<ip>:<port>`

所有状态、遥测和报警事件必须携带 `sessionId`。客户端按 `sessionId` 分发到对应模块，任何模块不得读取其他设备的状态。

```ts
type DeviceProfile = {
  sessionId: string;
  transport: "bluetooth" | "wifi";
  address: string;
  alias: string;
  protocolVersion: number;
  modelId: number;
  firmware: string;
};
```

断开一台设备只结束该会话，不影响其他会话。重连生成同一个稳定 `sessionId` 时更新原会话。

## 3. 握手

```text
Client -> HELLO
Device -> HELLO_ACK(protocolVersion, modelId, firmware)
Client -> GET_CAPABILITIES          // V2
Device -> CAPABILITIES              // V2
Client -> SUBSCRIBE
Device -> ACK
```

`HELLO_ACK` 的 `modelId` 是界面选择的唯一依据；广播名称只用于发现列表显示。

## 4. 通用帧

V2 保留 `AA 56` 与 CRC16-Modbus：

| 字段 | 长度 |
|---|---:|
| `AA 56` | 2 |
| Version | 1 |
| Service | 1 |
| Opcode | 1 |
| Flags | 1 |
| Sequence | 2 |
| Payload Length | 2 |
| TLV Payload | N |
| CRC16 | 2 |

TLV：`Type:u16 + Length:u16 + Value:N`。未知可选字段跳过，未知必需字段返回错误。

## 5. 通用服务

| Service | 用途 |
|---:|---|
| `0x00` | 会话：握手、心跳、错误 |
| `0x01` | 设备：档案、能力 |
| `0x02` | 数据：订阅、快照、实时值 |
| `0x03` | 报警：发生、更新、清除、确认 |
| `0x04` | 控制：读取设置、写设置、命令结果 |
| `0x05` | 日志与文件 |

具体指标、枚举、控制命令均属于对应 `DeviceModule`，不进入通用内核。

## 6. 值与错误规则

- 未上报、无效、过期、传感器故障值统一为 `null`，UI 显示 `--`；
- 控制命令必须返回 `accepted / completed / rejected / failed`，收到命令不等于执行完成；
- 请求响应复用 Sequence；写操作携带唯一 operation ID，防止重试导致重复执行；
- 解析器必须处理拆包、粘包、坏 CRC 和重新同步；
- 自动重连不得自动重放治疗控制命令。

## 7. 新型号接入步骤

1. 分配稳定 `modelId`；
2. 实现该型号协议解码与 `DeviceModule.reduce`；
3. 实现该型号专属 `View`；
4. 注册模块；
5. 添加握手、事件隔离、未知值和界面路由测试。
