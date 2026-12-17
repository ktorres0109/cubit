use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Focus,
    Break,
}

impl Phase {
    pub fn length(self) -> Duration {
        Duration::from_secs(60 * self.minutes())
    }

    /// A break is a fifth of the focus time, in 5 minute steps: 25 and 5, 50 and 10, 90 and 20.
    pub fn minutes(self) -> u64 {
        let focus = FOCUS_MINUTES.load(Ordering::Relaxed);
        match self {
            Phase::Focus => focus,
            Phase::Break => break_for(focus),
        }
    }

    pub const fn done_message(self) -> &'static str {
        match self {
            Phase::Focus => "Focus done. Take a break.",
            Phase::Break => "Break over. Back to work.",
        }
    }
}

#[derive(Clone, Copy)]
struct Run {
    phase: Phase,
    length: Duration,
    ends: Instant,
    id: u64,
}

const STEP: u64 = 5;
const LONGEST: u64 = 120;
static FOCUS_MINUTES: AtomicU64 = AtomicU64::new(25);
static KEPT_IN: OnceLock<PathBuf> = OnceLock::new();

fn break_for(focus: u64) -> u64 {
    ((focus + 12) / 25 * STEP).max(STEP)
}

fn stepped(focus: u64, steps: i64) -> u64 {
    (focus as i64 + steps * STEP as i64).clamp(STEP as i64, LONGEST as i64) as u64
}

/// Reads the chosen focus length from `file` and keeps later choices there.
pub fn remember_in(file: PathBuf) {
    if let Some(minutes) = std::fs::read_to_string(&file)
        .ok()
        .and_then(|text| text.trim().parse::<u64>().ok())
    {
        FOCUS_MINUTES.store(stepped(minutes, 0), Ordering::Relaxed);
    }
    let _ = KEPT_IN.set(file);
}

pub fn change_length(steps: i64) {
    let minutes = stepped(FOCUS_MINUTES.load(Ordering::Relaxed), steps);
    if FOCUS_MINUTES.swap(minutes, Ordering::Relaxed) != minutes
        && let Some(file) = KEPT_IN.get()
        && let Err(problem) = std::fs::write(file, minutes.to_string())
    {
        log::warn!("the Pomodoro length wasn't kept: {problem}");
    }
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);
static FINISHED: Mutex<Option<Phase>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub fn start(phase: Phase) {
    start_for(phase, phase.length());
}

fn start_for(phase: Phase, length: Duration) {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    *RUN.lock().unwrap() = Some(Run {
        phase,
        length,
        ends: Instant::now() + length,
        id,
    });
    std::thread::spawn(move || {
        std::thread::sleep(length);
        let mut run = RUN.lock().unwrap();
        if run.is_some_and(|current| current.id == id) {
            *run = None;
            *FINISHED.lock().unwrap() = Some(phase);
            drop(run);
            tell_outside_the_app(phase);
        }
    });
}

pub fn stop() {
    *RUN.lock().unwrap() = None;
}

pub fn running() -> Option<(Phase, Duration)> {
    let run = (*RUN.lock().unwrap())?;
    Some((run.phase, run.ends.saturating_duration_since(Instant::now())))
}

pub fn progress() -> f32 {
    RUN.lock().unwrap().map_or(0.0, |run| {
        let left = run.ends.saturating_duration_since(Instant::now());
        1.0 - left.as_secs_f32() / run.length.as_secs_f32().max(1.0)
    })
}

pub fn finished_pending() -> bool {
    FINISHED.lock().unwrap().is_some()
}

pub fn take_finished() -> Option<Phase> {
    FINISHED.lock().unwrap().take()
}

pub fn label(left: Duration) -> String {
    let seconds = left.as_secs() + u64::from(left.subsec_nanos() > 0);
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

fn tell_outside_the_app(phase: Phase) {
    if cfg!(test) || !cfg!(target_os = "macos") {
        return;
    }
    let script = format!(
        "display notification \"{}\" with title \"Cubit\"",
        phase.done_message()
    );
    let _ = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_pomodoro_counts_down_ends_once_and_can_be_stopped() {
        assert_eq!(label(Duration::from_secs(1500)), "25:00");
        assert_eq!(label(Duration::from_millis(61_400)), "1:02");
        assert_eq!(label(Duration::ZERO), "0:00");
        assert_eq!(Phase::Focus.length(), Duration::from_secs(1500));
        assert_eq!([25, 50, 90, 5].map(break_for), [5, 10, 20, 5]);
        assert_eq!((stepped(25, 2), stepped(10, -9), stepped(115, 9)), (35, 5, 120));

        start_for(Phase::Break, Duration::from_millis(30));
        assert_eq!(running().map(|(phase, _)| phase), Some(Phase::Break));
        std::thread::sleep(Duration::from_millis(200));
        assert!(running().is_none());
        assert_eq!(take_finished(), Some(Phase::Break));
        assert_eq!(take_finished(), None);

        start_for(Phase::Focus, Duration::from_millis(30));
        stop();
        std::thread::sleep(Duration::from_millis(200));
        assert!(running().is_none() && !finished_pending());
    }
}
