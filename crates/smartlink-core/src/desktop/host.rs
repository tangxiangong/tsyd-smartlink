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
pub(crate) struct EventSink(pub UnboundedSender<Event>);

impl EventSink {
    pub(crate) fn emit(
        &self,
        name: &str,
        payload: impl Serialize,
    ) -> Result<(), serde_json::Error> {
        let payload = serde_json::to_value(payload)?;
        let _ = self.0.send(Event {
            name: name.into(),
            payload,
        });
        Ok(())
    }
}
