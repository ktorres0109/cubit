//! mine: "Forget When Closed" sites lose their cookies and storage once no tab that visited them is left.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use ardia_state::{BrowserState, ProfileId, TabId};

use crate::coordinator::AppCoordinator;

const FILE: &str = "mine-forget.json";

static VISITS: LazyLock<Mutex<HashMap<TabId, HashSet<Visit>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Visit {
    origin: String,
    profile: ProfileId,
}

pub(crate) fn site_of(url: &str) -> Option<String> {
    ardia_ui::site::model::site_origin(url)?;
    Some(ardia_state::omnibox::url::host_of(url)).filter(|host| !host.is_empty())
}

pub(crate) use crate::mine_kit::covers;

static SITES: crate::mine_kit::SiteSet = crate::mine_kit::SiteSet::new(FILE);

fn sites(data_dir: Option<&Path>) -> BTreeSet<String> {
    SITES.sites(data_dir)
}

fn left_behind(
    visits: &mut HashMap<TabId, HashSet<Visit>>,
    open: Vec<(TabId, Visit)>,
    alive: impl Fn(&TabId) -> bool,
) -> Vec<Visit> {
    for (tab, visit) in open {
        visits.entry(tab).or_default().insert(visit);
    }
    let before: HashSet<Visit> = visits.values().flatten().cloned().collect();
    visits.retain(|tab, _| alive(tab));
    let after: HashSet<Visit> = visits.values().flatten().cloned().collect();
    before.difference(&after).cloned().collect()
}

impl AppCoordinator {
    pub(crate) fn mine_forgets_site(&self, tab: &TabId) -> bool {
        let state = self.store.snapshot();
        let Some(host) = state.tab(tab.as_str()).and_then(|tab| site_of(&tab.url)) else {
            return false;
        };
        covers(&sites(self.config().data_dir.as_deref()), &host)
    }

    pub(crate) fn mine_toggle_forget_site(&self, tab: &TabId) {
        let state = self.store.snapshot();
        let Some(host) = state.tab(tab.as_str()).and_then(|tab| site_of(&tab.url)) else {
            return;
        };
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        SITES.toggle(&data_dir, &host);
        self.mine_forget_left_sites(&state);
    }

    pub(crate) fn mine_forget_left_sites(&self, state: &BrowserState) {
        let sites = sites(self.config().data_dir.as_deref());
        let open: Vec<(TabId, Visit)> = state
            .tabs
            .iter()
            .filter(|(_, tab)| !tab.profile_id.is_incognito())
            .filter_map(|(id, tab)| {
                covers(&sites, &site_of(&tab.url)?).then_some(())?;
                let origin = ardia_ui::site::model::site_origin(&tab.url)?;
                Some((
                    id.clone(),
                    Visit {
                        origin,
                        profile: tab.profile_id.clone(),
                    },
                ))
            })
            .collect();
        let gone = left_behind(&mut VISITS.lock().unwrap(), open, |tab| {
            state.tab(tab.as_str()).is_some()
        });
        let Some(engine) = self.engine() else {
            return;
        };
        for visit in gone {
            let Some(dir) = self.service_profile_dir(&visit.profile) else {
                continue;
            };
            let carry = state.engine_profile(&visit.profile);
            let reply = self.clear_one_site(
                engine.clone(),
                dir,
                carry,
                visit.origin.clone(),
                crate::webkit::site_data::SiteReach::EveryContainer,
            );
            self.spawn(async move {
                match reply.await {
                    Ok(Ok(_)) => log::info!("[forget] cleared {}", visit.origin),
                    _ => log::warn!("[forget] {} wasn't cleared", visit.origin),
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mine_kit::toggled;

    fn visit(origin: &str) -> Visit {
        Visit {
            origin: origin.to_owned(),
            profile: ProfileId::from("personal"),
        }
    }

    #[test]
    fn mine_a_forgotten_site_is_cleared_only_when_its_last_tab_closes() {
        let sites: BTreeSet<String> = ["example.com".to_owned()].into();
        assert!(covers(&sites, "example.com") && covers(&sites, "mail.example.com"));
        assert!(!covers(&sites, "notexample.com"));
        assert_eq!(
            site_of("https://www.Example.com/a?b").as_deref(),
            Some("example.com")
        );
        assert_eq!(site_of("ardia://history"), None);
        assert_eq!(site_of("http://127.0.0.1:8765/x").as_deref(), Some("127.0.0.1"));

        let on = toggled(BTreeSet::new(), "mail.example.com");
        assert!(on.contains("mail.example.com"));
        assert!(toggled(sites.clone(), "mail.example.com").is_empty());

        let (a, b) = (TabId::from("a"), TabId::from("b"));
        let site = visit("https://example.com");
        let mut visits = HashMap::new();
        let open = vec![(a.clone(), site.clone()), (b.clone(), site.clone())];
        assert!(left_behind(&mut visits, open, |_| true).is_empty());
        assert!(left_behind(&mut visits, vec![], |tab| *tab == b).is_empty());
        assert!(left_behind(&mut visits, vec![], |_| true).is_empty());
        assert_eq!(left_behind(&mut visits, vec![], |_| false), vec![site]);
        assert!(visits.is_empty());
    }
}
