import type { DeviceState, ExportJob, MachineLog, RealtimeState, SettingsState, TrendPoint, WirelessDevice } from './types';

export const wifiDevices: WirelessDevice[] = [
  { id: 'wifi-001', name: 'TSYD-CPR-001', serial: 'SN20260609001', kind: 'wifi', signal: 'strong', lastConnected: true, hint: '同一网络 · 最近连接' },
  { id: 'wifi-002', name: 'TSYD-CPR-002', serial: 'SN20260609002', kind: 'wifi', signal: 'medium', lastConnected: false, hint: '同一网络' }
];

export const bluetoothDevices: WirelessDevice[] = [
  { id: 'bt-001', name: 'TSYD-CPR-001', serial: 'SN20260609001', kind: 'bluetooth', signal: 'strong', lastConnected: true, hint: '信号强 · 最近连接' },
  { id: 'bt-004', name: 'TSYD-CPR-004', serial: 'SN20260609004', kind: 'bluetooth', signal: 'weak', lastConnected: false, hint: '信号弱 · 可能距离较远' }
];

export const mockDeviceState: DeviceState = {
  connectionState: 'connected',
  connectionKind: 'wifi',
  name: 'TSYD-CPR-001',
  serial: 'SN20260609001',
  model: 'TSYD CPR',
  firmware: 'v0.9.8',
  batteryPercent: 82,
  lastSync: '12:08:36',
  wifiLabel: 'WiFi 已连接',
  bluetoothLabel: '蓝牙可用'
};

export const mockRealtime: RealtimeState = {
  running: true,
  mode: '30:2',
  runtimeSeconds: 522,
  lastRuntimeSeconds: 522,
  headline: '运行正常',
  headlineStatus: 'ok',
  summary: '无严重报警。最近机器日志：按压周期记录正常。',
  metrics: [
    { id: 'depth', label: '按压深度', value: '38', unit: 'mm', target: '目标 40 mm', status: 'ok', helper: '接近目标' },
    { id: 'rate', label: '按压频率', value: '108', unit: 'bpm', target: '目标 110 bpm', status: 'ok', helper: '频率稳定' },
    { id: 'tidalVolume', label: '潮气量', value: '500', unit: 'mL', target: '设定 500 mL', status: 'ok', helper: '估算输出' },
    { id: 'etco2', label: 'EtCO2', value: '36', unit: 'mmHg', status: 'ok', helper: '数据有效' }
  ]
};

export const trendPoints: TrendPoint[] = [
  { minute: '12:04', depth: 36, rate: 106, tidalVolume: 500, etco2: 34 },
  { minute: '12:05', depth: 38, rate: 108, tidalVolume: 500, etco2: 35 },
  { minute: '12:06', depth: 39, rate: 109, tidalVolume: 500, etco2: 36 },
  { minute: '12:07', depth: 37, rate: 108, tidalVolume: 500, etco2: null, anomaly: 'EtCO2 短暂无效' },
  { minute: '12:08', depth: 38, rate: 108, tidalVolume: 500, etco2: 36 }
];

export const machineLogs: MachineLog[] = [
  { id: 'log-001', time: '12:08:31.120', level: 'INFO', module: '按压控制', event: '周期记录', summary: '深度 38mm，频率 108bpm，运行稳定', rawText: '12:08:31 按压控制记录：深度 38mm，频率 108bpm，运行稳定。', integrity: '已校验' },
  { id: 'log-002', time: '12:07:42.008', level: 'WARN', module: '监测报警', event: '参数异常', summary: 'EtCO2 数据短暂无效，已恢复', rawText: '12:07:42 监测报警记录：EtCO2 数据短暂无效，随后恢复为有效读数。', integrity: '需复核' },
  { id: 'log-003', time: '12:06:10.452', level: 'INFO', module: '通气控制', event: '通气联动', summary: '潮气量 500mL，风扇输出正常', rawText: '12:06:10 通气控制记录：潮气量 500mL，风扇输出正常。', integrity: '已校验' },
  { id: 'log-004', time: '12:05:08.914', level: 'INFO', module: '电池管理', event: '周期记录', summary: '电量 82%，供电正常', rawText: '12:05:08 电池管理记录：电量 82%，供电正常。', integrity: '已校验' }
];

export const mockExportJob: ExportJob = {
  state: 'running',
  rangeLabel: '近 7 天',
  format: 'csv',
  fileName: 'cpr_logs_20260609.csv',
  progress: 64,
  completedBytes: '1.8 MB',
  totalBytes: '2.8 MB',
  recordCount: 1248,
  warningCount: 18
};

export const mockSettings: SettingsState = {
  themeMode: 'system',
  timeFormat: '24h',
  etco2Unit: 'mmHg',
  tidalVolumeUnit: 'mL',
  localCacheLabel: '本机缓存已启用，仅保存导出预览'
};
