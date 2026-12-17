use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use ardia_state::Action;
use ardia_state::windows::ToastKind;

use crate::coordinator::AppCoordinator;

const STAMP_FILE: &str = "cubit-build.txt";
const SEEN_FILE: &str = "mine-build-seen.txt";
const TOAST_MS: i64 = 8_000;
const RUNNING_FILE: &str = "mine-running.txt";
const EXITS_FILE: &str = "mine-exits.log";

static CHECKED: AtomicBool = AtomicBool::new(false);

pub fn stamp_in(resources: &Path) -> Option<String> {
    let text = std::fs::read_to_string(resources.join(STAMP_FILE)).ok()?;
    let line = text.lines().next()?.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

pub fn stamp() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    stamp_in(&exe.parent()?.parent()?.join("Resources"))
}

pub fn about_version(version: &str) -> String {
    match stamp() {
        Some(stamp) => format!("{version} · built {stamp}"),
        None => version.to_owned(),
    }
}

pub fn newly_updated(data_dir: &Path, stamp: &str) -> bool {
    let seen = data_dir.join(SEEN_FILE);
    if std::fs::read_to_string(&seen).is_ok_and(|was| was.trim() == stamp) {
        return false;
    }
    let _ = std::fs::write(&seen, stamp);
    true
}

fn log_exit(data_dir: &Path, line: &str) {
    use std::io::Write;
    if let Ok(mut log) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join(EXITS_FILE))
    {
        let _ = writeln!(log, "{} {line}", jiff::Timestamp::now());
    }
}

fn newest_crash_report(reports: &Path) -> Option<String> {
    std::fs::read_dir(reports)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let named = name.starts_with("Cubit") || name.starts_with("Ardia");
            let modified = entry.metadata().ok()?.modified().ok()?;
            named.then_some((modified, name))
        })
        .max()
        .map(|(_, name)| name)
}

pub fn note_launch(data_dir: &Path, reports: &Path) -> bool {
    let marker = data_dir.join(RUNNING_FILE);
    let unclean = std::fs::read_to_string(&marker).ok();
    if let Some(started) = &unclean {
        let crash = newest_crash_report(reports).unwrap_or_else(|| "none".to_owned());
        log_exit(
            data_dir,
            &format!(
                "previous run (started {}) ended without quitting; newest crash report: {crash}",
                started.trim()
            ),
        );
    }
    let _ = std::fs::write(&marker, jiff::Timestamp::now().to_string());
    unclean.is_some()
}

pub fn note_quit(data_dir: &Path) {
    if std::fs::remove_file(data_dir.join(RUNNING_FILE)).is_ok() {
        log_exit(data_dir, "quit");
    }
}

fn crash_reports() -> std::path::PathBuf {
    std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default()
        .join("Library/Logs/DiagnosticReports")
}

impl AppCoordinator {
    pub(crate) fn mine_build_toast(&self) {
        if CHECKED.load(Ordering::Relaxed) {
            return;
        }
        let state = self.store().snapshot();
        let Some(window) = state
            .windows
            .values()
            .find(|window| window.kind.shows_sidebar())
            .map(|window| window.id.clone())
        else {
            return;
        };
        CHECKED.store(true, Ordering::Relaxed);
        let (Some(stamp), Some(data_dir)) = (stamp(), self.config.data_dir.clone()) else {
            return;
        };
        note_launch(&data_dir, &crash_reports());
        ardia_ui::pomodoro::remember_in(data_dir.join("mine-pomodoro.txt"));
        if self.mine_ask_for_messages(&window, &data_dir) {
            return;
        }
        if !newly_updated(&data_dir, &stamp) {
            return;
        }
        let now = ardia_state::store::now_ms();
        let mut toast = ardia_ui::popovers::toast::toast(
            format!("Cubit updated · built {stamp}"),
            ToastKind::Info,
            None,
            now,
        );
        toast.icon = Some("checkmark.circle".into());
        toast.expires_at = Some(now + TOAST_MS);
        let _ = self.dispatch_quietly(Action::PushToast { window, toast });
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mine_an_update_is_announced_once_per_build() {
        let dir = std::env::temp_dir().join(format!("cubit-build-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(super::stamp_in(&dir), None);
        std::fs::write(dir.join(super::STAMP_FILE), "Dec 9, 11:02 PM\n").unwrap();
        assert_eq!(super::stamp_in(&dir).as_deref(), Some("Dec 9, 11:02 PM"));
        assert!(super::newly_updated(&dir, "Dec 9, 11:02 PM"));
        assert!(!super::newly_updated(&dir, "Dec 9, 11:02 PM"), "only once");
        assert!(super::newly_updated(&dir, "Dec 10, 9:15 AM"), "again after the next update");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_a_run_that_never_quit_is_logged_at_the_next_launch() {
        let dir = std::env::temp_dir().join(format!("cubit-exits-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!super::note_launch(&dir, &dir), "first launch is clean");
        super::note_quit(&dir);
        assert!(!super::note_launch(&dir, &dir), "a quit run is clean");
        std::fs::write(dir.join("Cubit-2026-12-13-120000.ips"), "").unwrap();
        assert!(super::note_launch(&dir, &dir), "no quit since the last launch");
        let log = std::fs::read_to_string(dir.join(super::EXITS_FILE)).unwrap();
        assert_eq!(log.lines().filter(|line| line.ends_with(" quit")).count(), 1);
        assert!(log.lines().last().unwrap().ends_with("Cubit-2026-12-13-120000.ips"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
