//! mine: "Allow Copy & Paste" sites can't block selecting, copying, pasting or the right-click menu.

use std::time::Duration;

use ardia_engine::EngineEvent;
use ardia_state::TabId;

use crate::coordinator::AppCoordinator;
use crate::mine_forget::site_of;

const FILE: &str = "mine-unlock.json";
const UNLOCK: &str = r#"(() => {
  const root = document.documentElement;
  if (!root || root.dataset.cubitUnlock === "on") return;
  const fresh = root.dataset.cubitUnlock === undefined;
  root.dataset.cubitUnlock = "on";
  if (!fresh) return;
  const free = (event) => {
    if (root.dataset.cubitUnlock === "on") event.stopImmediatePropagation();
  };
  for (const type of ["copy", "cut", "paste", "selectstart", "contextmenu"]) {
    window.addEventListener(type, free, true);
  }
  const style = document.createElement("style");
  style.textContent = 'html[data-cubit-unlock="on"] * { -webkit-user-select: text !important; user-select: text !important; }';
  (document.head || root).append(style);
})();"#;
const LOCK: &str = r#"if (document.documentElement.dataset.cubitUnlock) document.documentElement.dataset.cubitUnlock = "off";
post("result", "ok");"#;

static SITES: crate::mine_kit::SiteSet = crate::mine_kit::SiteSet::new(FILE);

impl AppCoordinator {
    fn mine_unlock_host(&self, tab: &TabId) -> Option<String> {
        let state = self.store.snapshot();
        let tab = state.tab(tab.as_str())?;
        site_of(&tab.url)
    }

    pub(crate) fn mine_unlocks_site(&self, tab: &TabId) -> bool {
        self.mine_unlock_host(tab)
            .is_some_and(|host| SITES.covers(self.config().data_dir.as_deref(), &host))
    }

    pub(crate) fn mine_toggle_unlock_site(&self, tab: &TabId) {
        let (Some(host), Some(data_dir)) = (self.mine_unlock_host(tab), self.config().data_dir.clone())
        else {
            return;
        };
        let on = SITES.toggle(&data_dir, &host);
        if on {
            self.mine_unlock_tab(tab);
        } else {
            let _ = self.evaluate_page_within(tab, LOCK, Duration::from_secs(2));
        }
        self.signal.emit(ardia_ui::host_data::HostTopics::SITE);
    }

    fn mine_unlock_tab(&self, tab: &TabId) {
        let (Some(engine), Some(engine_tab)) = (self.engine(), self.engine_tab(tab)) else {
            return;
        };
        self.spawn(async move {
            crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, UNLOCK).await;
        });
    }

    pub(crate) fn mine_unlock_event(&self, event: &EngineEvent) {
        let EngineEvent::LoadingChanged {
            tab: engine_tab,
            loading: false,
            ..
        } = event
        else {
            return;
        };
        let Some(tab) = self.state_tab(*engine_tab) else {
            return;
        };
        if self.mine_unlocks_site(&tab) {
            self.mine_unlock_tab(&tab);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_unlock_scripts_stay_switchable() {
        assert!(UNLOCK.contains("stopImmediatePropagation"));
        assert!(UNLOCK.contains(r#"dataset.cubitUnlock === "on") return"#));
        assert!(crate::page_script::posts_its_result(LOCK));
        assert!(crate::page_script::posts_only_strings(LOCK));
    }
}
