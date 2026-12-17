//! mine: Site Controls rows that need nothing but a site: one list here instead of a host method per row.

use ardia_state::settings::SettingsPatch;
use ardia_state::{Action, TabId};
use ardia_ui::host::SiteToggle;

use crate::busy_tabs::{kept_active, site_to_keep_active};
use crate::coordinator::AppCoordinator;

const AWAKE: &str = "awake";
const STYLE: &str = "style";

/// The kept-awake list with this page's site added, or without every entry that covers it.
pub fn flipped(mut sites: Vec<String>, url: &str) -> Vec<String> {
    let before = sites.len();
    sites.retain(|rule| !kept_active(url, std::slice::from_ref(rule)));
    if sites.len() == before {
        sites.extend(site_to_keep_active(url));
    }
    sites
}

impl AppCoordinator {
    pub(crate) fn mine_site_toggles(&self, tab: &TabId) -> Vec<SiteToggle> {
        let state = self.store().snapshot();
        let Some(listed) = state.tab(tab.as_str()) else {
            return Vec::new();
        };
        let mut rows = Vec::new();
        if !listed.profile_id.is_incognito() {
            let on = kept_active(&listed.url, &state.settings.keep_active_sites);
            rows.push(SiteToggle {
                id: AWAKE,
                icon: "cup.and.saucer",
                title: "Keep This Site Awake",
                value: if on { "Never sleeps or gets cleaned up" } else { "Off" }.to_owned(),
                on,
            });
        }
        if let Some(on) = self.mine_style_on(&listed.url) {
            rows.push(SiteToggle {
                id: STYLE,
                icon: "paintbrush",
                title: "Your Own Style",
                value: if on { "On · click to edit the CSS" } else { "Write CSS for this site" }.to_owned(),
                on,
            });
        }
        rows
    }

    pub(crate) fn mine_flip_site_toggle(&self, tab: &TabId, id: &str) {
        let state = self.store().snapshot();
        let Some(url) = state.tab(tab.as_str()).map(|t| t.url.clone()) else {
            return;
        };
        match id {
            AWAKE => {
                self.dispatch_quietly(Action::UpdateSettings {
                    patch: SettingsPatch::new().set(
                        "keepActiveSites",
                        flipped(state.settings.keep_active_sites.clone(), &url),
                    ),
                    from_sync: false,
                });
            }
            STYLE => self.mine_edit_style(&url),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::flipped;

    #[test]
    fn mine_keeping_a_site_awake_adds_it_once_and_a_second_click_removes_it() {
        let on = flipped(vec!["other.org".into()], "https://www.example.com/a");
        assert_eq!(on, ["other.org", "example.com"]);
        assert_eq!(flipped(on, "https://mail.example.com/"), ["other.org"]);
        assert!(flipped(Vec::new(), "ardia://library").is_empty());
    }
}
