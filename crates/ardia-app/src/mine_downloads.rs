use ardia_engine::DownloadItem;
use ardia_state::Action;
use ardia_state::downloads::{Download, DownloadState};
use ardia_state::windows::{Toast, ToastKind};
use ardia_ui::popovers::toast::REVEAL_ACTION;

use crate::coordinator::AppCoordinator;

const TOAST_MS: i64 = 10_000;

fn earlier<'a>(items: &'a [Download], id: &str, url: &str) -> Option<&'a Download> {
    if !url.starts_with("http") || items.iter().any(|known| known.id.as_str() == id) {
        return None;
    }
    items.iter().find(|known| {
        known.url == url
            && known.state == DownloadState::Finished
            && std::path::Path::new(&known.path).is_file()
    })
}

impl AppCoordinator {
    pub(crate) fn mine_note_repeat_download(&self, item: &DownloadItem) {
        if item.off_the_record {
            return;
        }
        let state = self.store().snapshot();
        let Some(known) = earlier(state.downloads.items(), &item.id, &item.url) else {
            return;
        };
        let Some(window) = self.command_window(&state) else {
            return;
        };
        let now = ardia_state::store::now_ms();
        self.dispatch_quietly(Action::PushToast {
            window,
            toast: Toast {
                id: now.max(0) as u64,
                kind: ToastKind::Info,
                message: format!("You already have {}", known.filename),
                action: Some(format!("{REVEAL_ACTION}{}", known.path)),
                icon: Some("arrow.down.circle".into()),
                created_at: now,
                expires_at: Some(now + TOAST_MS),
            },
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_a_repeat_download_is_noticed_once_and_only_while_the_file_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.pdf");
        let old: Download = serde_json::from_value(serde_json::json!({
            "id": "1", "url": "https://a.com/a.pdf", "filename": "a.pdf", "path": path, "state": "finished",
        }))
        .unwrap();
        let items = [old];
        assert!(earlier(&items, "2", "https://a.com/a.pdf").is_none(), "the file is gone");
        std::fs::write(&path, "x").unwrap();
        assert!(earlier(&items, "2", "https://a.com/a.pdf").is_some());
        assert!(earlier(&items, "1", "https://a.com/a.pdf").is_none(), "its own progress");
        assert!(earlier(&items, "2", "https://a.com/b.pdf").is_none());
    }

    fn app_with_page(url: &str) -> (std::sync::Arc<AppCoordinator>, std::sync::Arc<ardia_engine::MockBrowserEngine>) {
        let store = std::sync::Arc::new(ardia_state::BrowserStore::in_memory(
            ardia_state::BrowserState::from_session(
                ardia_state::persistence::session::SessionData::fresh(Default::default()),
                1_795_000_000_000,
            ),
            ardia_state::ids::IdGen::with_launch("mine-downloads"),
        ));
        let engine = std::sync::Arc::new(ardia_engine::MockBrowserEngine::started());
        let app = AppCoordinator::new(store, engine.clone(), crate::CoordinatorConfig::default());
        app.start();
        app.dispatch_action(Action::OpenWindow {
            kind: ardia_state::windows::WindowKind::Main,
            profile: None,
            url: Some(url.into()),
            frame: None,
        })
        .unwrap();
        app.pump();
        (app, engine)
    }

    #[test]
    fn mine_the_second_download_of_a_file_shows_where_the_first_one_is() {
        use ardia_engine::{DownloadEvent, EngineEvent};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.zip");
        std::fs::write(&path, "x").unwrap();
        let path = path.to_string_lossy().into_owned();
        let (app, engine) = app_with_page("https://files.example/");
        let toasts = |app: &AppCoordinator| -> Vec<String> {
            let state = app.store().snapshot();
            state.windows.values().flat_map(|w| w.chrome.toasts.iter().map(|t| t.message.clone())).collect()
        };
        let send = |id: &str, state: &str| {
            engine.emit(EngineEvent::Download(DownloadEvent::Changed {
                profile: None,
                item: Box::new(DownloadItem {
                    id: id.into(),
                    url: "https://files.example/a.zip".into(),
                    filename: "a.zip".into(),
                    path: path.clone(),
                    state: state.into(),
                    ..DownloadItem::default()
                }),
            }));
            app.pump();
        };
        send("1", "downloading");
        send("1", "finished");
        assert!(!toasts(&app).iter().any(|t| t.starts_with("You already")));
        send("2", "downloading");
        send("2", "downloading");
        let said = toasts(&app).iter().filter(|t| *t == "You already have a.zip").count();
        assert_eq!(said, 1);
    }

    #[test]
    fn mine_cmd_s_is_the_browsers_only_on_google_docs() {
        use ardia_engine::{HostPolicy, KeyChord, Modifiers};
        let save = KeyChord::new("s", Modifiers::COMMAND);
        for (url, ours) in [
            ("https://docs.google.com/document/d/1/edit", true),
            ("https://www.overleaf.com/project/1", false),
        ] {
            let (app, _engine) = app_with_page(url);
            let policy = crate::policy::AppPolicy::new(app.weak(), []);
            assert_eq!(policy.is_reserved_key(&save), ours, "{url}");
        }
    }
}
