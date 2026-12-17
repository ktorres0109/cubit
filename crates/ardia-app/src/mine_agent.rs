//! mine: tabs Claude drove in the last little while get an orange ring in the sidebar.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::coordinator::AppCoordinator;

const HOLD: Duration = Duration::from_secs(45);
const DRIVES: [&str; 4] = ["tabs.click", "tabs.input", "tabs.navigate", "tabs.waitSettled"];

static DRIVEN: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

fn driven_tab(method: &str, params: &Value) -> Option<String> {
    DRIVES
        .contains(&method)
        .then(|| params.get("tab")?.as_str().map(str::to_owned))
        .flatten()
}

fn held(at: Option<Instant>, now: Instant) -> bool {
    at.is_some_and(|at| now.saturating_duration_since(at) < HOLD)
}

pub fn driving(tab: &str) -> bool {
    held(DRIVEN.lock().unwrap().get(tab).copied(), Instant::now())
}

pub fn note(method: &str, params: &Value, coordinator: &std::sync::Weak<AppCoordinator>) {
    let Some(tab) = driven_tab(method, params) else {
        return;
    };
    let fresh = !driving(&tab);
    DRIVEN.lock().unwrap().insert(tab, Instant::now());
    let Some(me) = coordinator.upgrade() else {
        return;
    };
    if fresh {
        me.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
    }
    let weak = me.weak();
    #[cfg(target_os = "macos")]
    crate::counted::main_queue::later_under(
        crate::counted::token(),
        HOLD + Duration::from_secs(1),
        move || {
            if let Some(me) = weak.upgrade() {
                me.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mine_only_driving_calls_ring_a_tab_and_the_ring_fades() {
        assert_eq!(driven_tab("tabs.click", &json!({"tab": "t1"})), Some("t1".into()));
        assert_eq!(driven_tab("tabs.get", &json!({"tab": "t1"})), None);
        assert_eq!(driven_tab("tabs.click", &json!({})), None);
        let now = Instant::now();
        assert!(held(Some(now), now));
        assert!(!held(Some(now), now + HOLD));
        assert!(!held(None, now));
    }
}
