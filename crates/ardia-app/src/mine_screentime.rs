//! mine: Screen Time. Counts seconds per site while the user uses Cubit; skips time an agent drives it.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::Duration;

use crate::coordinator::AppCoordinator;

const FILE: &str = "mine-screentime.json";
const TICK: Duration = Duration::from_secs(5);
const AGENT_QUIET_MS: i64 = 30_000;
const IDLE_SECONDS: f64 = 90.0;
const KEEP_DAYS: usize = 60;
const SAVE_EVERY: u32 = 12;

pub type Days = BTreeMap<String, BTreeMap<String, u64>>;

static LAST_AGENT_MS: AtomicI64 = AtomicI64::new(0);
static STARTED: AtomicBool = AtomicBool::new(false);
static DAYS: Mutex<Option<Days>> = Mutex::new(None);

fn now_ms() -> i64 {
    ardia_state::store::now_ms() as i64
}

pub fn note_agent() {
    LAST_AGENT_MS.store(now_ms(), Ordering::Relaxed);
}

pub fn agent_recent(now: i64, last_agent: i64) -> bool {
    last_agent > 0 && now - last_agent < AGENT_QUIET_MS
}

pub fn site_of(url: &str) -> Option<String> {
    let lower = url.trim().to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return None;
    }
    let host = ardia_state::omnibox::url::host_of(&lower);
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    (!host.is_empty()).then_some(host)
}

pub fn add(days: &mut Days, day: &str, site: &str, seconds: u64) {
    *days
        .entry(day.to_owned())
        .or_default()
        .entry(site.to_owned())
        .or_default() += seconds;
    while days.len() > KEEP_DAYS {
        let oldest = days.keys().next().cloned();
        if let Some(oldest) = oldest {
            days.remove(&oldest);
        }
    }
}

pub fn today_key() -> String {
    let mut now: libc::time_t = 0;
    let mut local: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        libc::time(&mut now);
        libc::localtime_r(&now, &mut local);
    }
    format!(
        "{:04}-{:02}-{:02}",
        local.tm_year + 1900,
        local.tm_mon + 1,
        local.tm_mday
    )
}

#[cfg(target_os = "macos")]
fn idle_seconds() -> f64 {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
    }
    unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) }
}

#[cfg(not(target_os = "macos"))]
fn idle_seconds() -> f64 {
    0.0
}

#[cfg(target_os = "macos")]
fn app_in_front() -> bool {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    unsafe {
        let app: Option<Retained<AnyObject>> = msg_send![class!(NSApplication), sharedApplication];
        app.is_some_and(|app| msg_send![&*app, isActive])
    }
}

#[cfg(not(target_os = "macos"))]
fn app_in_front() -> bool {
    true
}

fn load(data_dir: &Path) -> Days {
    std::fs::read(data_dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(data_dir: &Path, days: &Days) {
    let written = serde_json::to_vec(days)
        .map_err(std::io::Error::other)
        .and_then(|bytes| crate::mine_kit::write_atomic(&data_dir.join(FILE), &bytes));
    if let Err(problem) = written {
        log::warn!("[screentime] {FILE} wasn't saved: {problem}");
    }
}

pub fn days(data_dir: Option<&Path>) -> Days {
    let Some(data_dir) = data_dir else {
        return Days::new();
    };
    DAYS.lock()
        .unwrap()
        .get_or_insert_with(|| load(data_dir))
        .clone()
}

pub fn today_card(days: &Days, today: &str) -> serde_json::Value {
    let mut sites: Vec<(&String, &u64)> = days
        .get(today)
        .map(|d| d.iter().collect())
        .unwrap_or_default();
    sites.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
    let total: u64 = sites.iter().map(|(_, s)| **s).sum();
    let top: Vec<(&String, &u64)> = sites.into_iter().take(5).collect();
    serde_json::json!({ "total": total, "sites": top })
}

pub fn new_tab_script(data_dir: Option<&Path>) -> String {
    let card = today_card(&days(data_dir), &today_key());
    format!(
        "document.documentElement.dataset.cubitScreenTime = {};\ndocument.dispatchEvent(new CustomEvent(\"cubit-screentime\"));",
        serde_json::to_string(&card.to_string()).unwrap_or_else(|_| "\"null\"".to_owned())
    )
}

impl AppCoordinator {
    pub(crate) fn mine_screentime_start(&self) {
        if STARTED.swap(true, Ordering::Relaxed) {
            return;
        }
        let me = self.weak();
        self.spawn(async move {
            let mut ticks = 0u32;
            loop {
                if crate::counted::sleep_under("mine-screentime", TICK)
                    .await
                    .is_err()
                {
                    STARTED.store(false, Ordering::Relaxed);
                    return;
                }
                let Some(me) = me.upgrade() else {
                    return;
                };
                ticks = ticks.wrapping_add(1);
                me.mine_screentime_tick(ticks % SAVE_EVERY == 0);
            }
        });
    }

    fn mine_screentime_tick(&self, flush: bool) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let state = self.store().snapshot();
        let tab = self
            .command_window(&state)
            .and_then(|window| state.active_tab(window.as_str()).cloned());
        let counted = tab.as_ref().and_then(|tab| {
            let watching = tab.live.audible;
            let present = app_in_front() && (idle_seconds() < IDLE_SECONDS || watching);
            let agent = agent_recent(now_ms(), LAST_AGENT_MS.load(Ordering::Relaxed));
            (present && !agent && !tab.profile_id.is_incognito())
                .then(|| site_of(&tab.url))
                .flatten()
        });
        let mut cache = DAYS.lock().unwrap();
        let days = cache.get_or_insert_with(|| load(&data_dir));
        if let Some(site) = counted {
            add(days, &today_key(), &site, TICK.as_secs());
        }
        if flush {
            save(&data_dir, days);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_screen_time_counts_sites_and_skips_agent_time() {
        assert_eq!(
            site_of("https://www.YouTube.com/watch?v=1").as_deref(),
            Some("youtube.com")
        );
        assert_eq!(site_of("ardia://history"), None);
        assert!(agent_recent(100_000, 90_000));
        assert!(!agent_recent(200_000, 90_000));
        assert!(!agent_recent(200_000, 0));
        let mut days = Days::new();
        add(&mut days, "2026-12-12", "youtube.com", 5);
        add(&mut days, "2026-12-12", "youtube.com", 5);
        assert_eq!(days["2026-12-12"]["youtube.com"], 10);
        for day in 0..70 {
            add(
                &mut days,
                &format!("2027-{:02}-{:02}", day / 28 + 1, day % 28 + 1),
                "a.com",
                1,
            );
        }
        assert_eq!(days.len(), KEEP_DAYS);
        assert!(!days.contains_key("2026-12-12"));
        assert_eq!(today_key().len(), 10);
        let mut today = Days::new();
        for (site, seconds) in [("a.com", 50), ("b.com", 900), ("c.com", 10)] {
            add(&mut today, "d", site, seconds);
        }
        let card = today_card(&today, "d");
        assert_eq!(card["total"], 960);
        assert_eq!(card["sites"][0], serde_json::json!(["b.com", 900]));
        assert_eq!(today_card(&today, "other")["sites"], serde_json::json!([]));
    }
}
