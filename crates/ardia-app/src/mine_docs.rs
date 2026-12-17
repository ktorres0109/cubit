//! mine: Docs look. ChatGPT, Claude and Gemini drawn as a plain document (the user's AI Screen Disguise, built in).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use ardia_engine::EngineEvent;
use ardia_state::TabId;

use crate::coordinator::AppCoordinator;
use crate::mine_kit::asset;

fn parts() -> String {
    [
        asset!("docs/shim.js"),
        asset!("docs/defaults.js"),
        asset!("docs/ui-icons.data.js"),
        asset!("docs/ui-icons.js"),
        asset!("docs/doc-menu.js"),
        asset!("docs/doc-export.js"),
        asset!("docs/doc-scrollbar.js"),
        asset!("docs/adapters-common.js"),
        asset!("docs/adapters-chatgpt.js"),
        asset!("docs/adapters-claude.js"),
        asset!("docs/adapters-gemini.js"),
        asset!("docs/content.js"),
    ]
    .join("\n;")
}

const TOGGLE: &str = r#"document.dispatchEvent(new CustomEvent("cubit-docs-toggle"));
let on = false;
try { on = (JSON.parse(localStorage.getItem("cubit-docs")) || {}).enabled === true; } catch (_) {}
post("result", String(!on));"#;
const STATE: &str = r#"let on = false;
try { on = (JSON.parse(localStorage.getItem("cubit-docs")) || {}).enabled === true; } catch (_) {}
post("result", String(on));"#;

static SCRIPT: LazyLock<String> = LazyLock::new(|| {
    format!(
        "(() => {{\nif (document.documentElement.dataset.cubitDocsRan) return;\ndocument.documentElement.dataset.cubitDocsRan = \"1\";\nwindow.__cubitDocsCss = {};\n{}\n}})();",
        serde_json::to_string(asset!("docs/styles.css")).unwrap_or_else(|_| "\"\"".to_owned()),
        parts()
    )
});
static ON: LazyLock<Mutex<HashMap<TabId, bool>>> = LazyLock::new(Default::default);

pub fn docs_site(url: &str) -> bool {
    let host = ardia_state::omnibox::url::host_of(&url.to_ascii_lowercase());
    url.starts_with("https://")
        && matches!(
            host.as_str(),
            "chatgpt.com" | "chat.openai.com" | "claude.ai" | "gemini.google.com"
        )
}

impl AppCoordinator {
    pub(crate) fn mine_docs_on(&self, tab: &TabId) -> Option<bool> {
        let state = self.store().snapshot();
        let url = state.tab(tab.as_str()).map(|t| t.url.clone())?;
        docs_site(&url).then(|| ON.lock().unwrap().get(tab).copied().unwrap_or(false))
    }

    pub(crate) fn mine_docs_toggle(&self, tab: &TabId) {
        let reply = self.evaluate_page_within(tab, TOGGLE, Duration::from_secs(3));
        let me = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            let on = reply.await.and_then(crate::mine_kit::posted::<bool>);
            if let (Some(on), Some(me)) = (on, me.upgrade()) {
                ON.lock().unwrap().insert(tab, on);
                me.signal.emit(ardia_ui::host_data::HostTopics::SITE);
            }
        });
    }

    pub(crate) fn mine_docs_refresh(&self, tab: &TabId) {
        if self.mine_docs_on(tab).is_none() {
            return;
        }
        let read = self.evaluate_page_within(tab, STATE, Duration::from_secs(2));
        let me = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            let on = read.await.and_then(crate::mine_kit::posted::<bool>);
            if let (Some(on), Some(me)) = (on, me.upgrade()) {
                ON.lock().unwrap().insert(tab, on);
                me.signal.emit(ardia_ui::host_data::HostTopics::SITE);
            }
        });
    }

    pub(crate) fn mine_docs_event(&self, event: &EngineEvent) {
        let EngineEvent::LoadingChanged {
            tab: engine_tab,
            loading: false,
            ..
        } = event
        else {
            return;
        };
        let engine_tab = *engine_tab;
        let Some(state_tab) = self.state_tab(engine_tab) else {
            return;
        };
        let shown = self.store.snapshot();
        if !shown
            .tab(state_tab.as_str())
            .is_some_and(|t| docs_site(&t.url))
        {
            return;
        }
        let Some(engine) = self.engine() else {
            return;
        };
        let read = self.evaluate_page_within(&state_tab, STATE, Duration::from_secs(2));
        let me = self.weak();
        self.spawn(async move {
            crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, SCRIPT.as_str()).await;
            let on = read.await.and_then(crate::mine_kit::posted::<bool>);
            if let (Some(on), Some(me)) = (on, me.upgrade()) {
                ON.lock().unwrap().insert(state_tab, on);
                me.signal.emit(ardia_ui::host_data::HostTopics::SITE);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_the_docs_look_runs_only_on_the_three_chat_sites() {
        assert!(docs_site("https://chatgpt.com/c/1"));
        assert!(docs_site("https://claude.ai/new"));
        assert!(docs_site("https://gemini.google.com/app"));
        assert!(!docs_site("https://evil.example/claude.ai"));
        assert!(!docs_site("http://claude.ai/"));
        assert!(!docs_site("https://docs.google.com/"));
        assert!(SCRIPT.starts_with("(() => {\nif (document.documentElement.dataset.cubitDocsRan) return;"));
        assert!(SCRIPT.ends_with("\n})();"));
        for script in [TOGGLE, STATE] {
            assert!(crate::page_script::posts_its_result(script));
            assert!(crate::page_script::posts_only_strings(script));
        }
    }
}
