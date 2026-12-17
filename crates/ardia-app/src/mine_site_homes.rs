//! mine: sites that always open in one space. A tab in another space that lands on one is moved there (its logins,
//! e.g. YouTube Premium on Personal). Rules live in <data>/mine-site-homes.json as {"youtube.com": "<profile id>"}.

use ardia_engine::EngineEvent;
use ardia_state::{Action, ProfileId, TabId};

use crate::coordinator::AppCoordinator;

const FILE: &str = "mine-site-homes.json";

pub fn default_homes() -> Vec<(String, ProfileId)> {
    vec![
        ("youtube.com".to_owned(), ProfileId::default_profile()),
        ("youtu.be".to_owned(), ProfileId::default_profile()),
    ]
}

static LOADED: std::sync::Mutex<Option<Vec<(String, ProfileId)>>> = std::sync::Mutex::new(None);

pub fn homes(data_dir: Option<&std::path::Path>) -> Vec<(String, ProfileId)> {
    if data_dir.is_none() {
        return read_homes(None);
    }
    LOADED.lock().unwrap().get_or_insert_with(|| read_homes(data_dir)).clone()
}

fn read_homes(data_dir: Option<&std::path::Path>) -> Vec<(String, ProfileId)> {
    let read = data_dir
        .and_then(|dir| std::fs::read_to_string(dir.join(FILE)).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text).ok());
    match read {
        Some(map) => map
            .into_iter()
            .filter_map(|(site, profile)| Some((site.to_ascii_lowercase(), ProfileId::new(profile.as_str()?))))
            .collect(),
        None => default_homes(),
    }
}

pub fn site_key(url: &str) -> Option<String> {
    let host = crate::mine_forget::site_of(url)?;
    Some(host.strip_prefix("www.").unwrap_or(&host).to_owned())
}

pub fn toggled(mut homes: Vec<(String, ProfileId)>, url: &str, profile: &ProfileId) -> Vec<(String, ProfileId)> {
    let Some(site) = site_key(url) else {
        return homes;
    };
    let before = homes.len();
    homes.retain(|(listed, _)| !(site == *listed || site.ends_with(&format!(".{listed}"))));
    if homes.len() == before {
        homes.push((site, profile.clone()));
    }
    homes
}

fn save(data_dir: &std::path::Path, homes: &[(String, ProfileId)]) {
    let map: serde_json::Map<String, serde_json::Value> = homes
        .iter()
        .map(|(site, profile)| (site.clone(), serde_json::Value::from(profile.as_str())))
        .collect();
    let bytes = serde_json::to_vec_pretty(&map).unwrap_or_default();
    if let Err(problem) = crate::mine_kit::write_atomic(&data_dir.join(FILE), &bytes) {
        log::warn!("[site homes] {FILE} wasn't saved: {problem}");
    }
    *LOADED.lock().unwrap() = Some(homes.to_vec());
}

pub fn home_for(homes: &[(String, ProfileId)], url: &str) -> Option<ProfileId> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next()?.split(':').next()?.to_ascii_lowercase();
    homes
        .iter()
        .find(|(site, _)| host == *site || host.ends_with(&format!(".{site}")))
        .map(|(_, profile)| profile.clone())
}

impl AppCoordinator {
    pub(crate) fn mine_site_homes_listed(&self) -> Vec<(String, String)> {
        let state = self.store.snapshot();
        let mut listed: Vec<(String, String)> = homes(self.config().data_dir.as_deref())
            .into_iter()
            .filter_map(|(site, profile)| Some((site, state.profile(profile.as_str())?.name.clone())))
            .collect();
        listed.sort();
        listed
    }

    pub(crate) fn mine_remove_site_home(&self, site: &str) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let mut kept = homes(Some(&data_dir));
        kept.retain(|(listed, _)| listed != site);
        save(&data_dir, &kept);
    }

    pub(crate) fn mine_site_home_name(&self, tab: &TabId) -> Option<String> {
        let shown = self.store.snapshot();
        let listed = shown.tab(tab.as_str())?;
        let home = home_for(&homes(self.config().data_dir.as_deref()), &listed.url)?;
        Some(shown.profile(home.as_str())?.name.clone())
    }

    pub(crate) fn mine_toggle_site_home(&self, tab: &TabId) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let shown = self.store.snapshot();
        let Some(listed) = shown.tab(tab.as_str()) else {
            return;
        };
        if listed.profile_id.is_incognito() {
            return;
        }
        let next = toggled(homes(Some(&data_dir)), &listed.url, &listed.profile_id);
        save(&data_dir, &next);
    }

    pub(crate) fn mine_site_home_event(&self, event: &EngineEvent) {
        let EngineEvent::UrlChanged { tab, url } = event else {
            return;
        };
        let homes = homes(self.config().data_dir.as_deref());
        let Some(home) = home_for(&homes, url) else {
            return;
        };
        let Some(state_tab) = self.state_tab(*tab) else {
            return;
        };
        let shown = self.store.snapshot();
        let Some(listed) = shown.tab(state_tab.as_str()) else {
            return;
        };
        if listed.profile_id == home
            || listed.profile_id.is_incognito()
            || shown.profile(home.as_str()).is_none()
            || shown.in_pinned_container(state_tab.as_str())
        {
            return;
        }
        crate::close_warnings::without_warnings(|| {
            self.dispatch_quietly(Action::MoveTabsToProfile {
                tabs: vec![state_tab.clone()],
                profile: home,
                before: None,
                background: false,
            })
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_site_homes_match_the_site_and_its_subdomains_only() {
        let homes = default_homes();
        assert_eq!(home_for(&homes, "https://www.youtube.com/watch?v=x"), Some(ProfileId::default_profile()));
        assert_eq!(home_for(&homes, "https://music.youtube.com/"), Some(ProfileId::default_profile()));
        assert_eq!(home_for(&homes, "https://youtu.be/abc"), Some(ProfileId::default_profile()));
        assert_eq!(home_for(&homes, "https://notyoutube.com/"), None);
        assert_eq!(home_for(&homes, "https://example.com/?u=youtube.com"), None);
        assert_eq!(home_for(&homes, "ardia://newtab"), None);
    }

    #[test]
    fn mine_keeping_a_site_in_a_space_adds_it_and_a_second_click_removes_it() {
        let work = ProfileId::new("work");
        let kept = toggled(default_homes(), "https://www.notion.so/page", &work);
        assert_eq!(home_for(&kept, "https://notion.so/x"), Some(work.clone()));
        assert_eq!(kept.len(), 3);
        let undone = toggled(kept, "https://notion.so/other", &work);
        assert_eq!(home_for(&undone, "https://notion.so/x"), None);
        let youtube = toggled(default_homes(), "https://music.youtube.com/", &work);
        assert_eq!(home_for(&youtube, "https://youtube.com/"), None, "a subdomain clears its site's rule");
        assert_eq!(toggled(default_homes(), "ardia://newtab", &work), default_homes());
    }
}
