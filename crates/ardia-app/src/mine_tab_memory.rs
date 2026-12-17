//! mine: how much memory a tab's page uses, read for the tab hover card only while one is on screen.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ardia_state::TabId;
use serde_json::Value;

use crate::coordinator::AppCoordinator;

const FRESH: Duration = Duration::from_secs(3);
const ROUNDED: u64 = 10_000_000;

static READ: Mutex<Option<Reading>> = Mutex::new(None);

#[derive(Clone, Debug, Default)]
struct Reading {
    at: Option<Instant>,
    tabs: HashMap<i64, u64>,
}

#[cfg(target_os = "macos")]
fn footprint(pid: i32) -> Option<u64> {
    let mut info: libc::rusage_info_v4 = unsafe { std::mem::zeroed() };
    let read = unsafe {
        libc::proc_pid_rusage(
            pid,
            libc::RUSAGE_INFO_V4,
            (&mut info as *mut libc::rusage_info_v4).cast(),
        )
    };
    (read == 0).then_some(info.ri_phys_footprint)
}

#[cfg(not(target_os = "macos"))]
fn footprint(_pid: i32) -> Option<u64> {
    None
}

/// Every engine tab's memory. A process that holds several tabs counts in full for each of them.
fn by_tab(tasks: &Value, footprint: impl Fn(i32) -> Option<u64>) -> HashMap<i64, u64> {
    let rows = tasks
        .get("tasks")
        .and_then(Value::as_array)
        .or_else(|| tasks.as_array());
    let mut pages: std::collections::HashSet<(i64, i32)> = Default::default();
    for task in rows.into_iter().flatten() {
        let pid = task
            .get("pid")
            .and_then(Value::as_i64)
            .and_then(|pid| i32::try_from(pid).ok())
            .filter(|pid| *pid > 0);
        let tabs = task.get("tabIds").and_then(Value::as_array);
        for tab in tabs.into_iter().flatten().filter_map(Value::as_i64) {
            pages.extend(pid.map(|pid| (tab, pid)));
        }
    }
    let mut out = HashMap::new();
    for (tab, pid) in pages {
        if let Some(bytes) = footprint(pid) {
            *out.entry(tab).or_insert(0) += bytes;
        }
    }
    out
}

pub fn label(bytes: u64) -> String {
    if bytes >= 1_000_000_000 {
        format!("{:.1} GB of memory", bytes as f64 / 1e9)
    } else {
        format!("{} MB of memory", (bytes + ROUNDED / 2) / ROUNDED * 10)
    }
}

impl AppCoordinator {
    pub(crate) fn mine_tab_memory(&self, tab: &TabId) -> Option<String> {
        let mut read = READ.lock().unwrap();
        let reading = read.get_or_insert_with(Reading::default);
        if reading.at.is_none_or(|at| at.elapsed() >= FRESH) {
            reading.at = Some(Instant::now());
            self.mine_read_memory();
        }
        let tabs = reading.tabs.clone();
        drop(read);
        let engine = self.engine()?;
        let info = engine.tab_info(self.engine_tab(tab)?).ok()?;
        let bytes = tabs.get(&i64::from(info.tab_id)).copied()?;
        (bytes > 0).then(|| label(bytes))
    }

    fn mine_read_memory(&self) {
        let Some(engine) = self.engine().filter(|engine| engine.is_started()) else {
            return;
        };
        let reply = engine.call_service("ac_tasks_list", "", "{}");
        let me = self.weak();
        self.spawn(async move {
            let (Ok(tasks), Some(me)) = (reply.await, me.upgrade()) else {
                return;
            };
            let tabs = by_tab(&tasks, footprint);
            let shown = |tabs: &HashMap<i64, u64>| -> HashMap<i64, String> {
                tabs.iter().map(|(tab, bytes)| (*tab, label(*bytes))).collect()
            };
            let mut read = READ.lock().unwrap();
            let reading = read.get_or_insert_with(Reading::default);
            let changed = shown(&reading.tabs) != shown(&tabs);
            reading.tabs = tabs;
            drop(read);
            if changed {
                me.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mine_tab_memory_adds_each_process_of_a_tab_once() {
        let tasks = json!({ "tasks": [
            { "pid": 10, "tabIds": [1] },
            { "pid": 10, "tabIds": [1] },
            { "pid": 11, "tabIds": [1, 2] },
            { "pid": 0, "tabIds": [3] },
            { "pid": 12 },
        ] });
        let tabs = by_tab(&tasks, |pid| Some(pid as u64 * 1_000_000));
        assert_eq!((tabs.get(&1), tabs.get(&2), tabs.get(&3)), (Some(&21_000_000), Some(&11_000_000), None));
        assert_eq!(label(214_000_000), "210 MB of memory");
        assert_eq!(label(1_640_000_000), "1.6 GB of memory");
    }
}
