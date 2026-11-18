//! 日志协议入口，汇集实时事件、历史记录、存储统计和注射泵详情。

mod archive;
mod events;
mod injection;
mod storage;

pub use archive::{StoredLogLevel, StoredLogPayload, stored_log_index};
pub use events::{AlarmLifecycle, LogEventPayload, LogLevel, SUPPORTED_LOG_EVENT_CODES};
pub use injection::{InjectionLogDetail, InjectionLogDetailDto};
pub use storage::{LOG_MODULE_COUNT, LogDayPayload, LogModuleUsagePayload, LogStoragePayload};
