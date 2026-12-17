use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use ardia_state::downloads::DownloadState;
use ardia_state::omnibox::url::host_of;
use ardia_state::state::BrowserState;
use ardia_state::{Action, TabId};
use serde_json::json;

use crate::coordinator::AppCoordinator;

const ASKED: &str = "#cubit-do?";
const KEEP_PAUSED: Duration = Duration::from_secs(30 * 60);
const TOGGLE: &str = r##"(() => {
  const here = location.hostname;
  const button = here === "open.spotify.com" ? document.querySelector("[data-testid=control-button-playpause]")
    : here === "music.youtube.com" ? document.querySelector("#play-pause-button") : null;
  if (button) { button.click(); return; }
  const media = [...document.querySelectorAll("video, audio")];
  const playing = media.filter((m) => !m.paused);
  if (playing.length) playing.forEach((m) => m.pause()); else media[0]?.play();
})()"##;

static HEARD: LazyLock<Mutex<HashMap<TabId, Instant>>> = LazyLock::new(Default::default);

pub fn command(url: &str) -> Option<(String, String)> {
    if !ardia_state::new_tab_extensions::is_extension_new_tab(url) {
        return None;
    }
    let (_, query) = url.split_once(ASKED)?;
    let mut verb = None;
    let mut id = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "do" => verb = Some(value.into_owned()),
            "id" => id = Some(value.into_owned()),
            _ => {}
        }
    }
    Some((verb?, id?))
}

fn skip_button(url: &str) -> Option<&'static str> {
    let host = host_of(url);
    if host == "open.spotify.com" {
        Some("[data-testid=control-button-skip-forward]")
    } else if host == "music.youtube.com" {
        Some(".next-button")
    } else if host.ends_with("youtube.com") {
        Some(".ytp-next-button")
    } else if host.ends_with("soundcloud.com") {
        Some(".skipControl__next")
    } else {
        None
    }
}

pub fn cards(state: &BrowserState, data_dir: Option<&Path>) -> serde_json::Value {
    let now = Instant::now();
    let mut heard = HEARD.lock().unwrap();
    for tab in state.tabs.values() {
        if tab.live.audible && !tab.muted {
            heard.insert(tab.id.clone(), now);
        }
    }
    heard.retain(|id, at| now.duration_since(*at) < KEEP_PAUSED && state.tabs.contains_key(id));
    let media: Vec<_> = state
        .tabs
        .values()
        .filter(|tab| heard.contains_key(&tab.id))
        .filter(|tab| !tab.profile_id.is_incognito() && tab.url.starts_with("http"))
        .take(3)
        .map(|tab| {
            json!({
                "id": tab.id.as_str(),
                "title": tab.title,
                "site": host_of(&tab.url).trim_start_matches("www.").to_owned(),
                "icon": tab.favicon.as_deref().filter(|icon| icon.starts_with("http") || icon.starts_with("data:image/")),
                "playing": tab.live.audible && !tab.muted,
                "skip": skip_button(&tab.url).is_some(),
            })
        })
        .collect();
    let reading: Vec<_> = crate::mine_library::items(data_dir)
        .into_iter()
        .filter(|item| !item.read)
        .take(4)
        .map(|item| json!({ "url": item.url, "title": item.title, "kind": item.kind }))
        .collect();
    let downloads: Vec<_> = state
        .downloads
        .items()
        .iter()
        .filter(|d| d.state == DownloadState::Finished && !d.is_private())
        .take(3)
        .map(|d| json!({ "id": d.id.as_str(), "name": d.filename }))
        .collect();
    let links = top_sites(&crate::mine_screentime::days(data_dir), 8);
    let privacy = crate::mine_privacy_report::report_card(&crate::mine_privacy_report::days(data_dir));
    json!({ "media": media, "reading": reading, "downloads": downloads, "links": links, "privacy": privacy })
}

pub fn top_sites(days: &crate::mine_screentime::Days, count: usize) -> Vec<String> {
    let mut week: HashMap<&str, u64> = HashMap::new();
    for sites in days.values().rev().take(7) {
        for (site, seconds) in sites {
            *week.entry(site.as_str()).or_default() += seconds;
        }
    }
    let mut ranked: Vec<(&str, u64)> = week.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    ranked.into_iter().take(count).map(|(site, _)| site.to_owned()).collect()
}

pub fn cards_script(cards: &serde_json::Value) -> String {
    format!(
        "document.documentElement.dataset.cubitCards = {};\ndocument.dispatchEvent(new CustomEvent(\"cubit-cards\"));",
        serde_json::to_string(&cards.to_string()).unwrap_or_else(|_| "\"null\"".to_owned())
    )
}

impl AppCoordinator {
    pub(crate) fn mine_newtab_command(&self, from: Option<TabId>, verb: &str, id: &str) {
        let state = self.store().snapshot();
        match verb {
            "library" => {
                if let Some(tab) = from {
                    self.dispatch_quietly(Action::Navigate {
                        tab,
                        input: "ardia://library".to_owned(),
                    });
                    self.mark_dirty();
                }
            }
            "tab" | "play" | "skip" => {
                let Some(tab) = state.tab(id).cloned() else {
                    return;
                };
                if tab.profile_id.is_incognito() {
                    return;
                }
                if verb == "tab" {
                    self.dispatch_quietly(Action::ActivateTab { tab: tab.id.clone() });
                    if state.focus_order.first() != Some(&tab.window_id) {
                        self.dispatch_quietly(Action::FocusWindow {
                            window: tab.window_id.clone(),
                        });
                        self.effect(crate::coordinator::ShellEffect::FocusWindow {
                            window: tab.window_id.clone(),
                        });
                    }
                    self.mark_dirty();
                    return;
                }
                let code = if verb == "play" {
                    HEARD.lock().unwrap().insert(tab.id.clone(), Instant::now());
                    TOGGLE.to_owned()
                } else {
                    let Some(button) = skip_button(&tab.url) else {
                        return;
                    };
                    format!(
                        "document.querySelector({})?.click()",
                        serde_json::to_string(button).unwrap_or_default()
                    )
                };
                let (Some(engine), Some(engine_tab)) = (self.engine(), self.engine_tab(&tab.id))
                else {
                    return;
                };
                self.spawn(async move {
                    crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, &code).await;
                });
            }
            "open" | "reveal" => {
                let Some(download) = state.downloads.get(id) else {
                    return;
                };
                if download.state != DownloadState::Finished {
                    return;
                }
                if verb == "open" {
                    drop(self.open_download_file(&download.path));
                } else {
                    crate::native_ui::reveal_path(&download.path);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_new_tab_cards_only_take_commands_from_the_new_tab() {
        assert_eq!(
            command("chrome-extension://abc/newtab.html#cubit-do?do=play&id=tab%2D1&n=5"),
            Some(("play".to_owned(), "tab-1".to_owned()))
        );
        assert_eq!(command("https://evil.example/newtab.html#cubit-do?do=open&id=1"), None);
        assert_eq!(command("chrome-extension://abc/newtab.html#cubit-do?do=open"), None);
        assert_eq!(skip_button("https://www.youtube.com/watch?v=1"), Some(".ytp-next-button"));
        assert_eq!(skip_button("https://example.com/"), None);
        let mut days = crate::mine_screentime::Days::new();
        days.entry("2026-01-01".into()).or_default().insert("old.com".into(), 9999);
        for day in 2..=8 {
            let sites = days.entry(format!("2026-01-0{day}")).or_default();
            sites.insert("a.com".into(), 10);
            sites.insert("b.com".into(), 20);
        }
        assert_eq!(top_sites(&days, 8), ["b.com", "a.com"], "only the last 7 days count");
        let script = cards_script(&json!({ "media": [], "reading": [], "downloads": [] }));
        assert!(script.contains("cubitCards") && script.contains("cubit-cards"));
    }
}
