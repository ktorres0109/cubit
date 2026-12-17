//! mine: a link that belongs in the small window only brings that window. Cubit's big windows stay where they are,
//! and start in the Dock when the link is what launched Cubit.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use ardia_state::air_traffic::{LinkSource, OpenAs};
use ardia_state::windows::WindowKind;
use ardia_state::{BrowserState, WindowId};

use crate::coordinator::AppCoordinator;

const LAUNCH: Duration = Duration::from_secs(20);
const STARTING: Duration = Duration::from_secs(6);

static BOOTED: OnceLock<Instant> = OnceLock::new();

static TUCKED: Mutex<Option<(Instant, Vec<WindowId>)>> = Mutex::new(None);

/// Whether any link from another app can open small: by the setting, a rule, or the choice for everything else.
pub fn some_links_open_small(state: &BrowserState) -> bool {
    let traffic = &state.air_traffic;
    state.settings.open_links_in_little_ardia
        || traffic
            .rules
            .iter()
            .filter(|rule| rule.enabled)
            .map(|rule| &rule.target)
            .chain(&traffic.fallback)
            .any(|target| target.open == OpenAs::LittleArdia)
}

pub fn link_opens_small(state: &BrowserState, urls: &[String], source: &LinkSource) -> bool {
    let small = urls
        .first()
        .is_some_and(|url| state.route_link(url, source).open == OpenAs::LittleArdia);
    crate::link_activation::opens_in_little_ardia(small, urls)
}

fn restored(state: &BrowserState) -> Vec<WindowId> {
    state
        .windows
        .values()
        .filter(|window| window.kind == WindowKind::Main)
        .map(|window| window.id.clone())
        .collect()
}

impl AppCoordinator {
    /// Call as a link arrives, before it opens. In Cubit's first seconds the link is why Cubit is starting: big windows
    /// that are up go to the Dock, and the ones still to come start there.
    pub(crate) fn mine_note_launch_link(&self, urls: &[String], source: &LinkSource) {
        if BOOTED.get().is_none_or(|at| at.elapsed() > STARTING) {
            return;
        }
        let state = self.store().snapshot();
        if !link_opens_small(&state, urls, source) {
            return;
        }
        let (up, coming): (Vec<WindowId>, Vec<WindowId>) = restored(&state)
            .into_iter()
            .partition(|window| self.gpui_window(window).is_some());
        log::info!("a small-window link started Cubit: {} big windows up, {} to come", up.len(), coming.len());
        *TUCKED.lock().unwrap() = Some((Instant::now(), coming));
        #[cfg(target_os = "macos")]
        for native in up.iter().filter_map(|window| self.native_of_window(window)) {
            crate::window_frames::minimize(ardia_engine::NativeWindowHandle(native as *mut _));
        }
    }
}

/// Call once as the app comes up.
pub fn booted() {
    let _ = BOOTED.set(Instant::now());
}

/// True once for each big window that should start in the Dock.
pub fn starts_in_dock(window: &WindowId) -> bool {
    let mut tucked = TUCKED.lock().unwrap();
    let Some((since, windows)) = tucked.as_mut().filter(|(since, _)| since.elapsed() < LAUNCH) else {
        *tucked = None;
        return false;
    };
    let _ = since;
    let found = windows.iter().position(|id| id == window);
    found.map(|at| windows.remove(at)).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ardia_state::air_traffic::{AirTrafficConfig, Target};

    fn small() -> Target {
        Target {
            profile_id: None,
            open: OpenAs::LittleArdia,
            group_key: None,
        }
    }

    #[test]
    fn mine_the_choice_for_everything_else_counts_as_opening_small() {
        let mut state = BrowserState::default();
        std::sync::Arc::make_mut(&mut state.settings).open_links_in_little_ardia = false;
        let urls = ["https://www.instagram.com/reel/x".to_owned()];
        let source = LinkSource::default();
        assert!(!some_links_open_small(&state) && !link_opens_small(&state, &urls, &source));
        state.air_traffic = AirTrafficConfig {
            fallback: Some(small()),
            fallback_chosen: true,
            ..Default::default()
        }
        .into();
        assert!(some_links_open_small(&state) && link_opens_small(&state, &urls, &source));
        assert!(!link_opens_small(&state, &["mailto:a@b.c".to_owned()], &source));
        let two = [urls[0].clone(), urls[0].clone()];
        assert!(!link_opens_small(&state, &two, &source), "several links open as tabs");
    }

    #[test]
    fn mine_only_windows_from_the_last_session_start_in_the_dock_and_only_once() {
        let (old, new) = (WindowId::new("old"), WindowId::new("new"));
        assert!(!starts_in_dock(&old));
        *TUCKED.lock().unwrap() = Some((Instant::now(), vec![old.clone()]));
        assert!(!starts_in_dock(&new));
        assert!(starts_in_dock(&old));
        assert!(!starts_in_dock(&old));
        *TUCKED.lock().unwrap() = None;
    }
}
