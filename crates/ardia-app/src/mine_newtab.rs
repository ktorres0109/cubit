use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use ardia_engine::{EngineEvent, EngineProfileId};
use ardia_state::ProfileId;
use ardia_state::new_tab_extensions::{NewTabCandidate, is_extension_new_tab};
use parking_lot::Mutex;

use crate::coordinator::AppCoordinator;

const ASKED: &str = "#cubit-search";
const WATCH: &str = r##"(() => {
  if (window.__cubitSearch) return;
  window.__cubitSearch = true;
  addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.target.closest?.('#search-form .chip')) return;
    event.preventDefault();
    event.stopPropagation();
    history.replaceState(null, "", "#cubit-search");
  }, true);
})()"##;
// mine: gestures.js pinch-in at 100% marks the active page this way for a moment; it only opens the tab overview.
const MINE_TAB_OVERVIEW: &str = "#cubit-gesture-tabs";
const MINE_PEEK_LINK: &str = "#cubit-peek=";

pub(crate) fn peek_link(url: &str) -> Option<String> {
    let (_, link) = url.split_once(MINE_PEEK_LINK)?;
    let link = crate::bookmark_actions::percent_decoded(link);
    (link.starts_with("https://") || link.starts_with("http://")).then_some(link)
}
const CLEAR: &str = "history.replaceState(null, '', location.pathname + location.search)";

fn asks_for_search(url: &str) -> bool {
    is_extension_new_tab(url) && url.ends_with(ASKED)
}

impl AppCoordinator {
    pub(crate) fn mine_newtab_event(&self, event: &EngineEvent) {
        let (engine_tab, code) = match event {
            EngineEvent::LoadingChanged {
                tab,
                loading: false,
            } => {
                let Some(state_tab) = self.state_tab(*tab) else {
                    return;
                };
                let shown = self.store.snapshot();
                if !shown
                    .tab(state_tab.as_str())
                    .is_some_and(|t| is_extension_new_tab(&t.url))
                {
                    return;
                }
                let data_dir = self.config().data_dir.clone();
                let mut push = crate::mine_screentime::new_tab_script(data_dir.as_deref());
                if !shown
                    .tab(state_tab.as_str())
                    .is_some_and(|t| t.profile_id.is_incognito())
                {
                    let cards = crate::mine_newtab_cards::cards(&shown, data_dir.as_deref());
                    push.push('\n');
                    push.push_str(&crate::mine_newtab_cards::cards_script(&cards));
                }
                if let Some(engine) = self.engine() {
                    let engine_tab = *tab;
                    self.spawn(async move {
                        crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, &push)
                            .await;
                    });
                }
                (*tab, WATCH)
            }
            EngineEvent::UrlChanged { tab, url } if crate::mine_newtab_cards::command(url).is_some() => {
                if let Some((verb, id)) = crate::mine_newtab_cards::command(url) {
                    self.mine_newtab_command(self.state_tab(*tab), &verb, &id);
                }
                (*tab, CLEAR)
            }
            EngineEvent::UrlChanged { tab, url } if asks_for_search(url) => {
                let Some(state_tab) = self.state_tab(*tab) else {
                    return;
                };
                let shown = self.store.snapshot();
                let window = shown
                    .windows
                    .values()
                    .find(|w| w.active_tab_ids.get(&w.profile_id) == Some(&state_tab))
                    .map(|w| w.id.clone());
                if let Err(problem) = self.for_ui(window, "focusCommandBar", None) {
                    log::warn!("the new tab search didn't open: {problem}");
                }
                (*tab, CLEAR)
            }
            EngineEvent::UrlChanged { tab, url } if peek_link(url).is_some() => {
                let (Some(state_tab), Some(link)) = (self.state_tab(*tab), peek_link(url)) else {
                    return;
                };
                let shown = self.store.snapshot();
                let Some(window) = shown.tab(state_tab.as_str()).map(|t| t.window_id.clone()) else {
                    return;
                };
                if let Err(problem) = self.store.dispatch(ardia_state::Action::OpenPeek {
                    window,
                    url: link,
                    source: Some(state_tab),
                }) {
                    log::warn!("shift right-click peek didn't open: {problem:?}");
                }
                return;
            }
            EngineEvent::UrlChanged { tab, url } if url.ends_with(MINE_TAB_OVERVIEW) => {
                let Some(state_tab) = self.state_tab(*tab) else {
                    return;
                };
                let shown = self.store.snapshot();
                let window = shown
                    .windows
                    .values()
                    .find(|w| w.active_tab_ids.get(&w.profile_id) == Some(&state_tab))
                    .map(|w| w.id.clone());
                if window.is_some()
                    && let Err(problem) = self.for_ui(window, "tabSwitcher", Some("overview"))
                {
                    log::warn!("the pinch tab overview didn't open: {problem}");
                }
                return;
            }
            _ => return,
        };
        let Some(engine) = self.engine() else {
            return;
        };
        self.spawn(async move {
            crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, code).await;
        });
    }

    /// Loads the baked-in extensions (New Tab, Theme, Hide Shorts, YouTube Transcript, Instagram Non-Mutuals, Privacy) into a
    /// profile as components; their fixed keys keep the ids, and with them the saved settings, the same as the
    /// unpacked copies they replace.
    pub(crate) fn mine_bake_extensions(&self, profile: &ProfileId, id: EngineProfileId) {
        if profile.is_incognito() {
            return;
        }
        let Some(engine) = self.engine() else {
            return;
        };
        if !BAKED.lock().loading.insert(id) {
            return;
        }
        for name in baked_folders() {
            let Some(folder) = built_in_folder(name) else {
                continue;
            };
            if !has_public_key(&folder) {
                log::warn!("[built-in] {name} has no manifest key, so the engine would crash loading it");
                continue;
            }
            let newtab = name == "newtab";
            if newtab {
                BAKED.lock().requested.insert(profile.clone());
            }
            let reply = engine.load_component_extension(id, &folder.to_string_lossy());
            let profile = profile.clone();
            self.spawn(async move {
                let answer = reply.await;
                if !matches!(&answer, Ok(Some(_))) {
                    log::warn!("[built-in] {name} didn't load in {profile}: {answer:?}");
                }
                if newtab && !matches!(&answer, Ok(Some(loaded)) if loaded == BAKED_ID) {
                    BAKED.lock().failed.insert(profile);
                }
            });
        }
    }
}

pub const BAKED_ID: &str = "jdjanamnhidhlgmhjdhkdohghmhmnhpm";
const BAKED_LIST: &str = include_str!("../resources/extensions/baked.txt");

fn baked_folders() -> impl Iterator<Item = &'static str> {
    BAKED_LIST.lines().map(str::trim).filter(|name| !name.is_empty())
}

#[derive(Default)]
struct Baked {
    loading: HashSet<EngineProfileId>,
    requested: HashSet<ProfileId>,
    failed: HashSet<ProfileId>,
}

static BAKED: LazyLock<Mutex<Baked>> = LazyLock::new(Default::default);

pub fn built_in_folder_in(resources: &Path, name: &str) -> Option<PathBuf> {
    let folder = resources.join("Extensions").join(name);
    folder.join("manifest.json").is_file().then_some(folder)
}

fn has_public_key(folder: &Path) -> bool {
    std::fs::read(folder.join("manifest.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|manifest| manifest.get("key")?.as_str().map(|key| !key.is_empty()))
        .unwrap_or(false)
}

pub fn built_in_folder(name: &str) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    built_in_folder_in(&exe.parent()?.parent()?.join("Resources"), name)
}

/// Component extensions are not in the engine's list, so the profile's New Tab choice is told about this one.
pub fn with_baked(profile: &ProfileId, mut list: Vec<NewTabCandidate>) -> Vec<NewTabCandidate> {
    let baked = BAKED.lock();
    let offered = baked.requested.contains(profile) && !baked.failed.contains(profile);
    drop(baked);
    if offered && !list.iter().any(|candidate| candidate.id == BAKED_ID) {
        list.push(NewTabCandidate {
            id: BAKED_ID.to_owned(),
            enabled: true,
            new_tab_page: Some("newtab.html".to_owned()),
            new_tab_rank: None,
        });
    }
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_the_built_in_new_tab_is_offered_once_and_only_where_it_loaded() {
        let personal = ProfileId::from("mine-baked-personal");
        let school = ProfileId::from("mine-baked-school");
        BAKED.lock().requested.insert(personal.clone());
        let offered = with_baked(&personal, Vec::new());
        assert_eq!(offered.len(), 1);
        assert_eq!(
            ardia_state::new_tab_extensions::chrome_new_tab_override(&offered).as_deref(),
            Some("chrome-extension://jdjanamnhidhlgmhjdhkdohghmhmnhpm/newtab.html")
        );
        assert_eq!(with_baked(&personal, offered.clone()), offered, "never listed twice");
        assert!(with_baked(&school, Vec::new()).is_empty(), "not before it was asked to load there");
        BAKED.lock().failed.insert(personal.clone());
        assert!(with_baked(&personal, Vec::new()).is_empty(), "not where it failed to load");
        let dir = std::env::temp_dir().join(format!("cubit-baked-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(built_in_folder_in(&dir, "newtab"), None);
        std::fs::create_dir_all(dir.join("Extensions/newtab")).unwrap();
        std::fs::write(dir.join("Extensions/newtab/manifest.json"), "{}").unwrap();
        assert_eq!(built_in_folder_in(&dir, "newtab"), Some(dir.join("Extensions/newtab")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_every_built_in_has_a_key_or_the_engine_crashes() {
        let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/extensions");
        for name in baked_folders() {
            assert!(has_public_key(&shipped.join(name)), "{name} has no manifest key");
        }
        let dir = std::env::temp_dir().join(format!("cubit-keyless-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("manifest.json"), r#"{"name": "x"}"#).unwrap();
        assert!(!has_public_key(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_brand_copies_the_one_baked_list() {
        let brand = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/mine/dress.sh"),
        )
        .unwrap();
        assert!(brand.contains("resources/extensions/baked.txt"));
        assert!(baked_folders().any(|name| name == "newtab"));
        assert_eq!(baked_folders().count(), 7);
    }

    #[test]
    fn mine_every_built_in_popup_closes_on_escape() {
        let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/extensions");
        for popup in [
            "theme/popup.js",
            "hide-shorts/src/menu/popup.js",
            "ig-nonmutuals/popup.js",
        ] {
            let script = std::fs::read_to_string(shipped.join(popup)).unwrap();
            assert!(
                script.contains(r#"event.key === "Escape") window.close()"#),
                "{popup} ignores Escape"
            );
        }
    }

    #[test]
    fn mine_a_website_cannot_open_the_command_bar() {
        assert!(asks_for_search(
            "chrome-extension://abc/newtab.html#cubit-search"
        ));
        assert!(!asks_for_search(
            "https://evil.example/newtab.html#cubit-search"
        ));
        assert!(!asks_for_search("chrome-extension://abc/newtab.html"));
        assert!(WATCH.contains(ASKED));
    }

    #[test]
    fn mine_a_shift_right_click_hash_names_the_link_to_peek() {
        let marked = "https://a.example/page#cubit-peek=https%3A%2F%2Fb.example%2Fx%3Fq%3D1";
        assert_eq!(super::peek_link(marked).as_deref(), Some("https://b.example/x?q=1"));
        assert_eq!(super::peek_link("https://a.example/#cubit-peek=javascript%3Aalert(1)"), None);
        assert_eq!(super::peek_link("https://a.example/#other"), None);
    }
}
