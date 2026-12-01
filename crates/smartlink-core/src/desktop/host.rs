//! 封装后台任务与发送给桌面界面的事件通道。

use serde::Serialize;
use tokio::sync::mpsc::UnboundedSender;

pub(crate) mod async_runtime {
    pub(crate) use tokio::{
        spawn,
        task::{JoinHandle, spawn_blocking},
    };

    #[cfg(test)]
    pub(crate) fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime")
            .block_on(future)
    }
}

#[derive(Serialize)]
pub struct Event {
    pub name: String,
    pub payload: serde_json::Value,
}

#[derive(Clone)]
pub(crate) struct EventSink {
    /// 应用事件队列，所有连接共用同一发送顺序。
    pub sender: UnboundedSender<Event>,
    /// 当前物理连接的标识，应用级发送端为空。
    pub connection_id: Option<String>,
}

impl EventSink {
    /// 将事件发送端绑定到一次物理连接，使异步断线通知与同地址重连可区分。
    pub(crate) fn for_connection(&self, connection_id: &str) -> Self {
        Self {
            sender: self.sender.clone(),
            connection_id: Some(connection_id.to_owned()),
        }
    }

    pub(crate) fn emit(
        &self,
        name: &str,
        payload: impl Serialize,
    ) -> Result<(), serde_json::Error> {
        let payload = serde_json::to_value(payload)?;
        let _ = self.sender.send(Event {
            name: name.into(),
            payload,
        });
        Ok(())
    }
}
