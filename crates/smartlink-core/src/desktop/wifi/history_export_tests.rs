//! 使用本机 TCP 对端和虚拟时钟检验文件导出的超时、重读边界及快照释放。

use super::*;
use crate::desktop::{
    ble::DesktopBleState,
    history_export,
    host::{EventSink, async_runtime},
};
use serde_json::json;
use smartlink_protocol::common::{
    CPR_PROFILE_ID, FrameType, ProductFrame,
    device::{DeviceFrame, crc16_modbus},
    wifi::envelope::{WifiEnvelopeParser, encode_wifi_envelope},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time,
};

/// 已建立的本机设备会话及对应的导出调用入口。
struct Fixture {
    /// 无线导出共用的蓝牙连接表，本夹具使用 Wi-Fi。
    ble: DesktopBleState,
    /// 保存当前测试连接的 TCP 会话表。
    wifi: DesktopWifiState,
    /// 发送应用进度事件的测试端口。
    app: EventSink,
    /// 本机测试端点。
    endpoint: String,
}

impl Fixture {
    /// 建立一对 TCP 连接，返回已登记的客户端与模拟设备的写读端。建立连接失败时测试失败。
    async fn connect() -> (Self, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = listener.local_addr().unwrap().to_string();
        let socket = TcpStream::connect(&endpoint).await.unwrap();
        let (peer, _) = listener.accept().await.unwrap();
        peer.set_nodelay(true).unwrap();
        let (sender, _events) = mpsc::unbounded_channel();
        let app = EventSink {
            sender,
            connection_id: None,
        };
        let session = Arc::new(DesktopWifiSession::default());
        session
            .adopt_connected_stream(app.clone(), endpoint.clone(), socket, 1, CPR_PROFILE_ID)
            .await
            .unwrap();
        let wifi = DesktopWifiState::default();
        let connected = WifiConnectedDto {
            connection_id: "local-export".into(),
            endpoint: endpoint.clone(),
            protocol_version: "1.0".into(),
            profile_id: CPR_PROFILE_ID,
            firmware: "test".into(),
            product_number: None,
            model: "MCC".into(),
        };
        wifi.sessions
            .lock()
            .await
            .insert(endpoint.clone(), (connected, session));
        (
            Self {
                ble: DesktopBleState::default(),
                wifi,
                app,
                endpoint,
            },
            peer,
        )
    }

    /// 通过正常入口建立新的 `token` 快照，返回设备批次上限或命令错误。
    async fn open(&self, token: u32) -> Result<u8, String> {
        let request = serde_json::from_value(json!({
            "transport": "wifi", "address": self.endpoint, "token": token, "resume": false, "requestId": 1
        })).unwrap();
        history_export::open(&self.ble, &self.wifi, request, None).await
    }

    /// 通过正常入口读取 `token` 的第一页，返回记录或传输错误。
    async fn read(&self, token: u32) -> Result<HistoryPageDto, String> {
        let request = serde_json::from_value(json!({
            "transport": "wifi", "address": self.endpoint, "token": token, "limit": 50, "requestId": 2,
            "filters": { "startDate": "", "endDate": "", "level": "all" }
        })).unwrap();
        history_export::read(self.app.clone(), &self.ble, &self.wifi, request, None).await
    }

    /// 结束 `token` 的传输，返回 CLOSE 结果。
    async fn close(&self, token: u32) -> Result<(), String> {
        let target = serde_json::from_value(
            json!({"transport":"wifi","address":self.endpoint,"token":token}),
        )
        .unwrap();
        history_export::close(&self.ble, &self.wifi, target, None).await
    }
}

/// 读取 `peer` 上一个完整的 TSL1 信封并校验操作码 `opcode`，超时或坏帧会使测试失败。
async fn take(peer: &mut TcpStream, opcode: FrameType) -> DeviceFrame {
    time::timeout(std::time::Duration::from_secs(2), async {
        let mut header = [0; 6];
        peer.read_exact(&mut header).await.unwrap();
        assert_eq!(&header[..4], b"TSL1");
        let len = usize::from_str_radix(std::str::from_utf8(&header[4..]).unwrap(), 16).unwrap();
        let mut bytes = vec![0; 2 * len];
        peer.read_exact(&mut bytes).await.unwrap();
        let mut parser = WifiEnvelopeParser::new();
        assert!(parser.push_bytes(&header).is_empty());
        let frame = parser.push_bytes(&bytes).pop().unwrap().unwrap();
        assert_eq!(frame.opcode(), opcode as u8);
        frame
    })
    .await
    .expect("expected a device command")
}

/// 以 `request` 的序号向 `peer` 返回 `opcode` 和 `payload`，写入失败时测试失败。
async fn reply(peer: &mut TcpStream, request: &DeviceFrame, opcode: FrameType, payload: &[u8]) {
    let frame =
        ProductFrame::new_for_profile(CPR_PROFILE_ID, opcode, request.seq(), payload).unwrap();
    peer.write_all(&encode_wifi_envelope(&frame.to_device_frame().encode()))
        .await
        .unwrap();
}

/// 将已在等待应答的任务推进 `seconds` 秒，实际 TCP 交互期间恢复正常时钟。
async fn elapse(seconds: u64) {
    time::pause();
    time::advance(std::time::Duration::from_secs(seconds)).await;
    time::resume();
}

/// 前两次 OPEN 的响应和前三批的部分响应丢失后，仅返回第四批的完整记录。
#[test]
fn history_export_retries_open_and_three_idle_reads() {
    async_runtime::block_on(async {
        let (f, mut peer) = Fixture::connect().await;
        let client = async {
            assert_eq!(f.open(42).await.unwrap(), 50);
            let page = f.read(42).await.unwrap();
            assert_eq!(page.scanned_records, 1);
            assert_eq!(page.records.len(), 1);
        };
        let device = async {
            let open = take(&mut peer, FrameType::HistoryExportOpen).await;
            for _ in 0..2 {
                elapse(4).await;
                assert_eq!(take(&mut peer, FrameType::HistoryExportOpen).await, open);
            }
            reply(
                &mut peer,
                &open,
                FrameType::HistoryExportOpened,
                &[42, 0, 0, 0, 50],
            )
            .await;
            let day = take(&mut peer, FrameType::HistoryExportDay).await;
            let mut date = [1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
            date[3..7].copy_from_slice(&20261202_u32.to_le_bytes());
            reply(&mut peer, &day, FrameType::LogDay, &date).await;
            let first = take(&mut peer, FrameType::HistoryExportRead).await;
            let mut current = first.clone();
            // MCC 的 0x0105 记录带有 12 字节事件数据。
            let mut body = [0u8; 32];
            body[..21].copy_from_slice(&[
                31, 0, 0, 0, 0, 0, 1, 5, 1, 0, 128, 12, 4, 35, 110, 0, 244, 1, 83, 1, 0,
            ]);
            for _ in 0..3 {
                let mut partial = current.payload()[4..8].to_vec();
                partial.extend_from_slice(&[0, 0, 31]);
                reply(&mut peer, &current, FrameType::HistoryExportData, &partial).await;
                // Allow the client to process the partial record and arm its next idle deadline.
                tokio::task::yield_now().await;
                time::sleep(std::time::Duration::from_millis(10)).await;
                elapse(8).await;
                let close = take(&mut peer, FrameType::HistoryExportClose).await;
                assert_eq!(close.payload(), &42u32.to_le_bytes());
                reply(&mut peer, &close, FrameType::Ack, &[]).await;
                let resume = take(&mut peer, FrameType::HistoryExportOpen).await;
                assert_eq!(resume.payload(), &[42, 0, 0, 0, 1]);
                reply(
                    &mut peer,
                    &resume,
                    FrameType::HistoryExportOpened,
                    &[42, 0, 0, 0, 50],
                )
                .await;
                let next = take(&mut peer, FrameType::HistoryExportRead).await;
                assert_eq!(&next.payload()[..4], &first.payload()[..4]);
                assert_eq!(&next.payload()[8..], &first.payload()[8..]);
                assert_ne!(&next.payload()[4..8], &current.payload()[4..8]);
                current = next;
            }
            // A delayed END has the current outer sequence here, but an obsolete batch identifier.
            let mut end = first.payload()[4..8].to_vec();
            end.extend_from_slice(&[3, 0, 0, 0, 255, 255]);
            reply(&mut peer, &current, FrameType::HistoryExportEnd, &end).await;
            for (i, chunk) in body.chunks(26).enumerate() {
                let mut data = current.payload()[4..8].to_vec();
                data.extend_from_slice(&(i as u16).to_le_bytes());
                data.extend_from_slice(chunk);
                reply(&mut peer, &current, FrameType::HistoryExportData, &data).await;
            }
            let mut end = current.payload()[4..8].to_vec();
            end.extend_from_slice(&[0, 1, 2, 0]);
            end.extend_from_slice(&crc16_modbus(&body).to_le_bytes());
            reply(&mut peer, &current, FrameType::HistoryExportEnd, &end).await;
        };
        futures::future::join(client, device).await;
    });
}

/// 确认 OPEN 连续丢失会在第三次退出，未重新绑定的会话不会误报快照过期。
#[test]
fn history_export_bounds_open_and_preserves_unbound_checkpoint() {
    async_runtime::block_on(async {
        let (f, mut peer) = Fixture::connect().await;
        assert!(f.read(42).await.unwrap_err().contains("连接已变更"));
        let client = async {
            assert!(f.open(42).await.unwrap_err().contains("超时"));
        };
        let device = async {
            let open = take(&mut peer, FrameType::HistoryExportOpen).await;
            for _ in 0..2 {
                elapse(4).await;
                assert_eq!(take(&mut peer, FrameType::HistoryExportOpen).await, open);
            }
            elapse(4).await;
        };
        futures::future::join(client, device).await;
    });
}

/// 确认 CLOSE 失去应答后下次打开先释放原标识，迟到的旧 CLOSE 不会关闭新快照。
#[test]
fn history_export_releases_unconfirmed_close_before_new_open() {
    async_runtime::block_on(async {
        let (f, mut peer) = Fixture::connect().await;
        let client = async {
            f.open(42).await.unwrap();
            assert!(f.close(42).await.is_err());
            f.open(43).await.unwrap();
            f.close(42).await.unwrap();
            f.close(43).await.unwrap();
        };
        let device = async {
            let open = take(&mut peer, FrameType::HistoryExportOpen).await;
            reply(
                &mut peer,
                &open,
                FrameType::HistoryExportOpened,
                &[42, 0, 0, 0, 50],
            )
            .await;
            let first = take(&mut peer, FrameType::HistoryExportClose).await;
            elapse(4).await;
            let last_try = take(&mut peer, FrameType::HistoryExportClose).await;
            assert_eq!(first.payload(), last_try.payload());
            elapse(4).await;
            let repeated = take(&mut peer, FrameType::HistoryExportClose).await;
            assert_eq!(first.payload(), repeated.payload());
            reply(&mut peer, &repeated, FrameType::Ack, &[]).await;
            let next = take(&mut peer, FrameType::HistoryExportOpen).await;
            reply(
                &mut peer,
                &next,
                FrameType::HistoryExportOpened,
                &[43, 0, 0, 0, 50],
            )
            .await;
            let close = take(&mut peer, FrameType::HistoryExportClose).await;
            assert_eq!(close.payload(), &43u32.to_le_bytes());
            reply(&mut peer, &close, FrameType::Ack, &[]).await;
        };
        futures::future::join(client, device).await;
    });
}

/// 连续四次读取均无数据时返回最后一次超时，三个恢复请求始终使用同一快照。
#[test]
fn history_export_stops_after_four_idle_reads() {
    async_runtime::block_on(async {
        let (f, mut peer) = Fixture::connect().await;
        let client = async {
            f.open(7).await.unwrap();
            assert!(f.read(7).await.unwrap_err().contains("批次超时"));
        };
        let device = async {
            let open = take(&mut peer, FrameType::HistoryExportOpen).await;
            reply(
                &mut peer,
                &open,
                FrameType::HistoryExportOpened,
                &[7, 0, 0, 0, 50],
            )
            .await;
            let day = take(&mut peer, FrameType::HistoryExportDay).await;
            let mut payload = [1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
            payload[3..7].copy_from_slice(&20261202u32.to_le_bytes());
            reply(&mut peer, &day, FrameType::LogDay, &payload).await;
            for attempt in 0..4 {
                if attempt > 0 {
                    let close = take(&mut peer, FrameType::HistoryExportClose).await;
                    reply(&mut peer, &close, FrameType::Ack, &[]).await;
                    let resume = take(&mut peer, FrameType::HistoryExportOpen).await;
                    assert_eq!(resume.payload(), &[7, 0, 0, 0, 1]);
                    reply(
                        &mut peer,
                        &resume,
                        FrameType::HistoryExportOpened,
                        &[7, 0, 0, 0, 50],
                    )
                    .await;
                }
                let read = take(&mut peer, FrameType::HistoryExportRead).await;
                assert_eq!(&read.payload()[..4], &7u32.to_le_bytes());
                elapse(8).await;
            }
        };
        // 四个 8 秒静默窗口之外仍未结束即为意外的第五次尝试。
        time::timeout(
            std::time::Duration::from_secs(35),
            futures::future::join(client, device),
        )
        .await
        .expect("batch retry limit");
    });
}

/// 暂停可以立即中断等待 OPENED；同 token 续开后，明确的设备错误不触发 OPEN 重试。
#[test]
fn history_export_cancels_pending_open_and_returns_device_rejection() {
    async_runtime::block_on(async {
        let (f, mut peer) = Fixture::connect().await;
        let cancel = async {
            take(&mut peer, FrameType::HistoryExportOpen).await;
            futures::future::join(f.close(7), async {
                let close = take(&mut peer, FrameType::HistoryExportClose).await;
                reply(&mut peer, &close, FrameType::Ack, &[]).await;
            })
            .await
            .0
            .unwrap();
        };
        let (result, ()) = futures::future::join(f.open(7), cancel).await;
        assert!(result.unwrap_err().contains("已取消"));
        let (result, ()) = futures::future::join(f.open(7), async {
            let open = take(&mut peer, FrameType::HistoryExportOpen).await;
            reply(
                &mut peer,
                &open,
                FrameType::Error,
                &[FrameType::HistoryExportOpen as u8, 1],
            )
            .await;
        })
        .await;
        assert!(result.unwrap_err().contains("快照已失效"));
    });
}
