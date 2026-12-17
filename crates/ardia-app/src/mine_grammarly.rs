//! mine: Grammarly's site switches follow the user between profiles. When the profile in front changes, the one he left is
//! read and what changed there since its last look is written into the other loaded profiles. Only the site entries and
//! two preferences travel: never its sign-in, and nothing is logged but counts. Grammarly listens for storage changes,
//! so open pages follow at once. Profiles listed in mine-fresh-profiles.json stay apart, as in extsync.py.

use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::Duration;

use ardia_engine::EngineProfileId;
use serde_json::Value;

use crate::coordinator::AppCoordinator;

const ID: &str = "kbfnbcaeplbcioakkpcpgfkobkghlhen";
const FRESH: &str = "mine-fresh-profiles.json";
const LOOK_AFTER: Duration = Duration::from_secs(1);

// A preference is listed as "*name", a site by its host.
const EXCHANGE: &str = r#"const updates = UPDATES;
const prefs = ['enabledDefs', 'keyboardShortcuts'];
const kept = (s) => Object.fromEntries([
  ...Object.entries(s).filter(([k, v]) => k !== 'common' && k !== 'field' && v && typeof v === 'object'),
  ...prefs.filter((k) => k in s.common).map((k) => ['*' + k, s.common[k]])]);
Promise.resolve().then(async () => {
  const s = (await chrome.storage.local.get('extensionSettings')).extensionSettings;
  if (!s || !s.common || typeof s.common !== 'object') return null;
  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    const [place, name] = key[0] === '*' ? [s.common, key.slice(1)] : [s, key];
    if (JSON.stringify(place[name]) === JSON.stringify(value)) continue;
    place[name] = value;
    changed = true;
  }
  if (changed) await chrome.storage.local.set({extensionSettings: s});
  return kept(s);
}).then((value) => post('result', JSON.stringify({value})), (e) => post('result', JSON.stringify({error: String(e && e.message || e)})))"#;

type Settings = BTreeMap<String, Value>;

#[derive(Default)]
struct Book {
    /// What each loaded profile had at its last look.
    seen: HashMap<String, Settings>,
    /// What was changed since Cubit started, in any profile.
    changed: Settings,
    front: Option<String>,
    looking: bool,
}

static BOOK: Mutex<Option<Book>> = Mutex::new(None);

impl Book {
    /// Takes in a new look at the profile he left. True when something there changed since the last one.
    fn take(&mut self, profile: &str, now: Settings) -> bool {
        let mut news = false;
        if let Some(before) = self.seen.get(profile) {
            for (key, value) in &now {
                if before.get(key) != Some(value) {
                    self.changed.insert(key.clone(), value.clone());
                    news = true;
                }
            }
        }
        self.seen.insert(profile.to_owned(), now);
        news
    }

    /// The profiles that still need the changes: all others after news, otherwise only ones not looked at yet.
    fn behind(&self, left: Option<&str>, news: bool, loaded: &[String]) -> Vec<String> {
        loaded
            .iter()
            .filter(|profile| !self.seen.contains_key(*profile) || (news && Some(profile.as_str()) != left))
            .cloned()
            .collect()
    }
}

fn with_book<T>(work: impl FnOnce(&mut Book) -> T) -> T {
    work(BOOK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Book::default))
}

fn script(updates: &Settings) -> String {
    let updates = serde_json::to_string(updates).unwrap_or_else(|_| "{}".into());
    EXCHANGE.replacen("UPDATES", &updates, 1)
}

fn fresh_profiles(text: &str) -> Vec<String> {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|all| serde_json::from_value(all["profiles"].clone()).ok())
        .unwrap_or_default()
}

impl AppCoordinator {
    fn mine_front_profile(&self) -> Option<String> {
        let state = self.store().snapshot();
        let window = self.command_window(&state)?;
        Some(state.active_tab(window.as_str())?.profile_id.as_str().to_owned())
    }

    /// Runs on every state change, so it only compares the profile in front with the last one.
    pub(crate) fn mine_grammarly_follow(&self) {
        if cfg!(test) {
            return;
        }
        let front = self.mine_front_profile();
        let start = with_book(|book| {
            front.is_some() && book.front != front && !std::mem::replace(&mut book.looking, true)
        });
        if !start {
            return;
        }
        let me = self.weak();
        self.spawn(async move {
            loop {
                let _ = crate::content_blocker::delay(LOOK_AFTER).await;
                let Some(app) = me.upgrade() else { return };
                app.mine_grammarly_look().await;
                let front = app.mine_front_profile();
                let moved_on = with_book(|book| {
                    book.looking = front.is_some() && book.front != front;
                    book.looking
                });
                if !moved_on {
                    return;
                }
            }
        });
    }

    fn mine_grammarly_profiles(&self) -> BTreeMap<String, EngineProfileId> {
        let apart = self
            .config()
            .data_dir
            .as_ref()
            .and_then(|dir| std::fs::read_to_string(dir.join(FRESH)).ok())
            .map(|text| fresh_profiles(&text))
            .unwrap_or_default();
        self.store()
            .snapshot()
            .profiles
            .keys()
            .filter(|profile| !profile.is_incognito() && !apart.iter().any(|id| id == profile.as_str()))
            .filter_map(|profile| Some((profile.as_str().to_owned(), self.engine_profile(profile)?)))
            .collect()
    }

    async fn mine_grammarly_look(&self) {
        let front = self.mine_front_profile();
        let profiles = self.mine_grammarly_profiles();
        let left = with_book(|book| std::mem::replace(&mut book.front, front))
            .filter(|left| with_book(|book| book.seen.contains_key(left)));
        log::debug!("[grammarly] looking: left {left:?}, loaded {:?}", profiles.keys());
        let mut news = false;
        if let Some(left) = &left
            && let Some(id) = profiles.get(left)
            && let Some(now) = self.mine_grammarly_exchange(*id, &Settings::new()).await
        {
            news = with_book(|book| book.take(left, now));
        }
        let loaded: Vec<String> = profiles.keys().cloned().collect();
        let (behind, changed) =
            with_book(|book| (book.behind(left.as_deref(), news, &loaded), book.changed.clone()));
        let mut reached = 0;
        for profile in behind {
            let now = self.mine_grammarly_exchange(profiles[&profile], &changed).await;
            reached += usize::from(now.is_some());
            // A profile that didn't answer is forgotten, so the next look brings it every change again.
            with_book(|book| match now {
                Some(now) => drop(book.seen.insert(profile, now)),
                None => drop(book.seen.remove(&profile)),
            });
        }
        if news {
            log::info!("[grammarly] changed settings reached {reached} other profiles");
        }
    }

    async fn mine_grammarly_exchange(&self, profile: EngineProfileId, updates: &Settings) -> Option<Settings> {
        match self.mine_extension_call(profile, ID, &script(updates)).await {
            Ok(value) => serde_json::from_value(value).ok(),
            Err(problem) => {
                log::debug!("[grammarly] profile {profile} didn't answer: {problem}");
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn settings(listed: &[(&str, bool)]) -> Settings {
        listed.iter().map(|(site, on)| ((*site).to_owned(), json!({ "enabled": on }))).collect()
    }

    #[test]
    fn mine_a_site_switched_in_one_profile_reaches_the_others_once() {
        let loaded = ["default".to_owned(), "school".to_owned()];
        let mut book = Book::default();
        assert_eq!(book.behind(None, false, &loaded), loaded, "both need a first look");
        book.seen.insert("default".into(), settings(&[("a.com", true)]));
        book.seen.insert("school".into(), settings(&[("a.com", true), ("own.com", false)]));
        assert!(!book.take("default", settings(&[("a.com", true)])));
        assert!(book.behind(Some("default"), false, &loaded).is_empty());

        assert!(book.take("default", settings(&[("a.com", false)])));
        assert_eq!(book.changed, settings(&[("a.com", false)]), "only the change travels");
        assert_eq!(book.behind(Some("default"), true, &loaded), ["school"]);

        let arrived = settings(&[("a.com", false), ("own.com", false)]);
        book.seen.insert("school".into(), arrived.clone());
        assert!(!book.take("school", arrived), "what arrived is not sent back");
        assert!(!book.take("default", Settings::new()), "a missing entry never deletes one elsewhere");
    }

    #[test]
    fn mine_the_script_posts_its_answer_and_never_names_a_sign_in() {
        let script = script(&settings(&[("a.com", false)]));
        assert!(crate::page_script::posts_its_result(&script));
        assert!(crate::page_script::posts_only_strings(&script));
        assert!(script.contains(r#"{"a.com":{"enabled":false}}"#));
        assert!(!script.contains("get(null"), "only the settings entry is read");
    }

    #[test]
    fn mine_profiles_kept_apart_are_read_from_the_file() {
        assert_eq!(fresh_profiles(r#"{"profiles": ["p-1"]}"#), ["p-1"]);
        assert!(fresh_profiles("").is_empty());
    }
}
