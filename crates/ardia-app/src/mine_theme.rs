use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use ardia_engine::EngineEvent;
use ardia_state::TabId;
use parking_lot::Mutex;
use serde_json::Value;

use crate::coordinator::AppCoordinator;

const READ: &str =
    r#"post("result", JSON.stringify(String(document.documentElement.dataset.cubitTheme || "")))"#;

const LOOK_FILE: &str = "mine-document-look.txt";
const LOOKS: [&str; 4] = ["auto", "light", "dark", "warm"];
const DARK: &str = "invert(0.92) hue-rotate(180deg)";
const WARM: &str = "sepia(0.35) brightness(0.97)";

pub fn document_filter(look: &str, app_dark: bool) -> &'static str {
    match look {
        "dark" => DARK,
        "warm" => WARM,
        "light" => "",
        _ if app_dark => DARK,
        _ => "",
    }
}

fn paint_document(filter: &str) -> String {
    format!(r#"document.documentElement.style.filter = "{filter}"; post("result", "true")"#)
}

pub fn is_document_copy(url: &str) -> bool {
    ardia_state::omnibox::url::mine_docview_copy(url) && url.ends_with(".pdf")
}

pub fn word_file_behind(url: &str) -> Option<String> {
    if !is_document_copy(url) {
        return None;
    }
    let source = ardia_state::omnibox::url::mine_local_file(url)?;
    let word = source.extension().is_some_and(|e| e.eq_ignore_ascii_case("docx"));
    (word && source.is_file())
        .then(|| crate::mine_docview::file_url(&source))
        .flatten()
}

static KINDS: LazyLock<Mutex<HashMap<TabId, String>>> = LazyLock::new(Default::default);

pub fn kind_of(tab: &TabId) -> Option<String> {
    KINDS.lock().get(tab).cloned()
}

impl AppCoordinator {
    pub(crate) fn mine_theme_event(&self, event: &EngineEvent) {
        let EngineEvent::LoadingChanged {
            tab,
            loading: false,
        } = event
        else {
            return;
        };
        if let Some(state_tab) = self.state_tab(*tab) {
            if self.mine_leave_old_pdf(&state_tab) {
                return;
            }
            self.mine_dark_document(&state_tab);
            self.mine_theme_read(state_tab, Duration::from_millis(300));
        }
    }

    fn mine_leave_old_pdf(&self, tab: &TabId) -> bool {
        let state = self.store().snapshot();
        let Some(input) = state.tab(tab.as_str()).and_then(|t| word_file_behind(&t.url)) else {
            return false;
        };
        let me = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            if let Some(me) = me.upgrade() {
                let _ = me.dispatch_action(ardia_state::Action::Navigate { tab, input });
            }
        });
        true
    }

    fn mine_dark_document(&self, tab: &TabId) {
        let state = self.store().snapshot();
        let Some(url) = state.tab(tab.as_str()).map(|t| t.url.clone()) else {
            return;
        };
        if !is_document_copy(&url) {
            return;
        }
        let filter = document_filter(&self.document_look(), state.app_dark(self.system_dark()));
        let me = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            if let Some(me) = me.upgrade() {
                let _ = me.evaluate_page(&tab, &paint_document(filter)).await;
            }
        });
    }

    pub(crate) fn document_look(&self) -> String {
        self.config
            .data_dir
            .as_ref()
            .and_then(|dir| std::fs::read_to_string(dir.join(LOOK_FILE)).ok())
            .map(|look| look.trim().to_owned())
            .filter(|look| LOOKS.contains(&look.as_str()))
            .unwrap_or_else(|| "auto".to_owned())
    }

    pub(crate) fn set_document_look(&self, look: &str) {
        if !LOOKS.contains(&look) {
            return;
        }
        if let Some(dir) = &self.config.data_dir
            && let Err(problem) = crate::mine_kit::write_atomic(&dir.join(LOOK_FILE), look.as_bytes())
        {
            log::warn!("the document look wasn't saved: {problem}");
        }
        let state = self.store().snapshot();
        let documents: Vec<TabId> = state
            .tabs
            .values()
            .filter(|tab| is_document_copy(&tab.url))
            .map(|tab| tab.id.clone())
            .collect();
        for tab in documents {
            self.mine_dark_document(&tab);
        }
    }

    pub(crate) fn mine_theme_read(&self, tab: TabId, after: Duration) {
        let me = self.weak();
        let wait = crate::content_blocker::delay(after);
        self.spawn(async move {
            let _ = wait.await;
            let Some(me) = me.upgrade() else {
                return;
            };
            me.mine_docs_refresh(&tab);
            let answer = me.evaluate_page(&tab, READ).await;
            let mut kinds = KINDS.lock();
            match answer {
                Some(Value::String(kind)) if !kind.is_empty() => {
                    kinds.insert(tab, kind);
                }
                _ => {
                    kinds.remove(&tab);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mine_an_old_pdf_copy_leads_back_to_its_word_file() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("docview");
        std::fs::create_dir_all(&folder).unwrap();
        let word = dir.path().join("paper.docx");
        std::fs::write(folder.join("ab.source"), word.to_str().unwrap()).unwrap();
        let copy = crate::mine_docview::file_url(&folder.join("ab.pdf")).unwrap();
        assert_eq!(super::word_file_behind(&copy), None, "the original is gone");
        std::fs::write(&word, "x").unwrap();
        assert_eq!(super::word_file_behind(&copy), crate::mine_docview::file_url(&word));
        assert_eq!(super::word_file_behind("file:///tmp/paper.pdf"), None);
    }

    #[test]
    fn mine_only_converted_documents_get_the_dark_filter() {
        assert!(super::is_document_copy("file:///Users/k/Library/Application%20Support/com.ardia.browser/docview/ab12.pdf"));
        assert!(!super::is_document_copy("file:///Users/k/paper.pdf"));
        assert!(!super::is_document_copy("file:///Users/k/docview/ab12.html"));
        assert!(!super::is_document_copy("https://a.test/docview/ab12.pdf"));
        for filter in [super::DARK, super::WARM, ""] {
            let script = super::paint_document(filter);
            assert!(crate::page_script::posts_its_result(&script));
            assert!(crate::page_script::posts_only_strings(&script));
        }
    }

    #[test]
    fn mine_a_document_look_choice_overrides_cubits_appearance() {
        assert_eq!(super::document_filter("auto", true), super::DARK);
        assert_eq!(super::document_filter("auto", false), "");
        assert_eq!(super::document_filter("light", true), "");
        assert_eq!(super::document_filter("dark", false), super::DARK);
        assert_eq!(super::document_filter("warm", true), super::WARM);
        assert_eq!(super::document_filter("bogus", false), "");
    }

    #[test]
    fn mine_the_page_theme_read_is_never_refused() {
        assert!(crate::page_script::posts_its_result(super::READ));
        assert!(crate::page_script::posts_only_strings(super::READ));
    }
}
