//! 配网代次状态与操作互斥，确保清理只针对当前操作资源。

use smartlink_storage::diagnostics;
use std::sync::Mutex;

use tokio::{
    sync::{Mutex as AsyncMutex, MutexGuard},
    time::Instant,
};

use super::types::{
    WifiOnboardingEndpointDto, WifiOnboardingErrorCode, WifiOnboardingErrorDto,
    WifiOnboardingMethod, WifiOnboardingPhase,
};

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveOperation {
    generation: u64,
    method: WifiOnboardingMethod,
    phase: WifiOnboardingPhase,
    device_session_id: Option<u32>,
    peripheral_id: Option<String>,
    endpoint: Option<WifiOnboardingEndpointDto>,
    scan_only: bool,
    started_at: Instant,
    phase_started_at: Instant,
}

#[derive(Debug, Default)]
struct WifiOnboardingInner {
    latest_generation: u64,
    active: Option<ActiveOperation>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ActiveCleanup {
    pub(super) scan_only: bool,
    pub(super) peripheral_id: Option<String>,
    pub(super) endpoint: Option<WifiOnboardingEndpointDto>,
}

#[derive(Debug, Default)]
pub struct WifiOnboardingState {
    inner: Mutex<WifiOnboardingInner>,
    operation: AsyncMutex<()>,
}

impl WifiOnboardingState {
    pub fn prepare(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
    ) -> Result<(), WifiOnboardingErrorDto> {
        self.prepare_inner(generation, method, false)
    }

    pub fn prepare_scan(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
    ) -> Result<(), WifiOnboardingErrorDto> {
        self.prepare_inner(generation, method, true)
    }

    fn prepare_inner(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
        scan_only: bool,
    ) -> Result<(), WifiOnboardingErrorDto> {
        validate_generation(generation)?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        if let Some(active) = inner.active.as_mut() {
            if active.generation == generation && active.method == method {
                if !scan_only {
                    active.scan_only = false;
                }
                return Ok(());
            }
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::OperationBusy,
                None,
                true,
            ));
        }
        if generation <= inner.latest_generation {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::OperationBusy,
                None,
                true,
            ));
        }
        inner.latest_generation = generation;
        inner.active = Some(ActiveOperation {
            generation,
            method,
            phase: WifiOnboardingPhase::Preparing,
            device_session_id: None,
            peripheral_id: None,
            endpoint: None,
            scan_only,
            started_at: Instant::now(),
            phase_started_at: Instant::now(),
        });
        diagnostics::event(
            "INFO",
            "onboarding.generation.started",
            &format!("generation={generation} method={method:?} scan_only={scan_only}"),
        );
        Ok(())
    }

    pub fn set_phase(
        &self,
        generation: u64,
        phase: WifiOnboardingPhase,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        let previous_phase = active.phase;
        let phase_elapsed_ms = active.phase_started_at.elapsed().as_millis();
        let total_elapsed_ms = active.started_at.elapsed().as_millis();
        active.phase = phase;
        active.phase_started_at = Instant::now();
        diagnostics::event(
            "INFO",
            "onboarding.phase.changed",
            &format!(
                "generation={generation} method={:?} from={previous_phase:?} to={phase:?} phase_elapsed_ms={phase_elapsed_ms} total_elapsed_ms={total_elapsed_ms}",
                active.method
            ),
        );
        Ok(())
    }

    pub fn set_device_session(
        &self,
        generation: u64,
        device_session_id: u32,
    ) -> Result<(), WifiOnboardingErrorDto> {
        if device_session_id == 0 {
            return Err(WifiOnboardingErrorDto::internal());
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        active.device_session_id = Some(device_session_id);
        diagnostics::event(
            "INFO",
            "onboarding.device_session.received",
            &format!("generation={generation} device_session_id={device_session_id}"),
        );
        Ok(())
    }

    pub fn set_resources(
        &self,
        generation: u64,
        peripheral_id: Option<String>,
        endpoint: WifiOnboardingEndpointDto,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        active.peripheral_id = peripheral_id;
        diagnostics::event(
            "INFO",
            "onboarding.endpoint.received",
            &format!(
                "generation={generation} endpoint={}:{}",
                endpoint.host, endpoint.port
            ),
        );
        active.endpoint = Some(endpoint);
        Ok(())
    }

    pub(super) fn active_cleanup(
        &self,
        generation: u64,
    ) -> Result<ActiveCleanup, WifiOnboardingErrorDto> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_ref()
            .filter(|active| active.generation == generation)
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        Ok(ActiveCleanup {
            scan_only: active.scan_only,
            peripheral_id: active.peripheral_id.clone(),
            endpoint: active.endpoint.clone(),
        })
    }

    pub fn ensure_current(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        inner
            .active
            .as_ref()
            .is_some_and(|active| active.generation == generation)
            .then_some(())
            .ok_or_else(WifiOnboardingErrorDto::cancelled)
    }

    pub fn invalidate(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        validate_generation(generation)?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        match inner.active.as_ref() {
            Some(active) if active.generation != generation => {
                Err(WifiOnboardingErrorDto::cancelled())
            }
            Some(_) => {
                inner.active = None;
                Ok(())
            }
            None if generation <= inner.latest_generation => Ok(()),
            None => {
                inner.latest_generation = generation;
                Ok(())
            }
        }
    }

    pub fn finish(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        match inner.active.as_ref() {
            Some(active) if active.generation == generation => {
                diagnostics::event(
                    "INFO",
                    "onboarding.generation.finished",
                    &format!(
                        "generation={generation} method={:?} total_elapsed_ms={}",
                        active.method,
                        active.started_at.elapsed().as_millis()
                    ),
                );
                inner.active = None;
                Ok(())
            }
            Some(_) | None => Err(WifiOnboardingErrorDto::cancelled()),
        }
    }

    pub fn try_operation(&self) -> Result<MutexGuard<'_, ()>, WifiOnboardingErrorDto> {
        self.operation.try_lock().map_err(|_| {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::OperationBusy, None, true)
        })
    }

    pub async fn wait_for_operation(&self) -> MutexGuard<'_, ()> {
        self.operation.lock().await
    }
}

pub(super) fn validate_generation(generation: u64) -> Result<(), WifiOnboardingErrorDto> {
    (generation != 0)
        .then_some(())
        .ok_or_else(|| WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::Internal, None, false))
}
