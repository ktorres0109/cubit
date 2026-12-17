//! mine: permission firewall. Notification asks are turned down without a prompt (one toast per site per run says
//! where to allow them); a site allowed in Site Controls never asks, so it keeps working. Camera, microphone and
//! location still ask, now with Allow Once.

use std::collections::HashSet;
use std::sync::Mutex;

use ardia_engine::{EngineTabId, PermissionRequest, PermissionResult};

use crate::coordinator::AppCoordinator;

static TOLD: Mutex<Option<HashSet<String>>> = Mutex::new(None);

pub fn only_notifications(permissions: &[String]) -> bool {
    !permissions.is_empty() && permissions.iter().all(|p| p == "notifications")
}

impl AppCoordinator {
    pub(crate) fn mine_quiet_notification_ask(
        &self,
        tab: Option<EngineTabId>,
        request: &PermissionRequest,
    ) -> bool {
        if !only_notifications(&request.permissions) {
            return false;
        }
        ardia_ui::UiHost::send(
            self,
            ardia_ui::HostCommand::ResolvePermission {
                request: request.id.clone(),
                result: PermissionResult::Deny,
                remember: false,
            },
        );
        let first = TOLD
            .lock()
            .map(|mut told| told.get_or_insert_with(HashSet::new).insert(request.origin.clone()))
            .unwrap_or(false);
        let window = tab
            .and_then(|t| self.state_tab(t))
            .and_then(|t| self.store.snapshot().tab(t.as_str()).map(|t| t.window_id.clone()));
        if first && let Some(window) = window {
            let host = request
                .origin
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .trim_end_matches('/');
            self.mine_toast(
                window,
                &format!("Blocked notifications from {host} · allow in Site Controls"),
                "bell.slash",
            );
        }
        true
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mine_only_pure_notification_asks_are_turned_down() {
        use super::only_notifications;
        assert!(only_notifications(&["notifications".into()]));
        assert!(!only_notifications(&["notifications".into(), "camera".into()]));
        assert!(!only_notifications(&["geolocation".into()]));
        assert!(!only_notifications(&[]));
    }
}
