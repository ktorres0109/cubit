//! mine: your own CSS for a site, kept as <data>/Styles/<site>.css and put back on its pages as soon as they commit.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use ardia_engine::EngineEvent;
use ardia_state::TabId;

use crate::coordinator::AppCoordinator;
use crate::mine_forget::site_of;

const DIR: &str = "Styles";
const STARTER: &str = "/* Your style for SITE. Save this file and open pages change at once.\n   Empty it to turn the style off. Example:\n\n   body { font-size: 18px !important; }\n*/\n";

static WATCHING: OnceLock<crate::folder_watch::FolderWatcher> = OnceLock::new();

/// The site's own name first, then each parent: mail.example.com, example.com.
fn names(host: &str) -> Vec<String> {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
    if host.is_empty() || host.starts_with('.') || !host.chars().all(plain) {
        return Vec::new();
    }
    let mut out = vec![host.to_owned()];
    let mut rest = host;
    while let Some((_, parent)) = rest.split_once('.') {
        if !parent.contains('.') || host.parse::<std::net::Ipv4Addr>().is_ok() {
            break;
        }
        out.push(parent.to_owned());
        rest = parent;
    }
    out
}

fn without_comments(css: &str) -> String {
    let mut out = String::new();
    let mut rest = css;
    while let Some((before, after)) = rest.split_once("/*") {
        out.push_str(before);
        rest = after.split_once("*/").map_or("", |(_, after)| after);
    }
    out.push_str(rest);
    out
}

fn css_for(data_dir: &Path, host: &str) -> String {
    names(host)
        .iter()
        .find_map(|name| std::fs::read_to_string(data_dir.join(DIR).join(format!("{name}.css"))).ok())
        .filter(|css| !without_comments(css).trim().is_empty())
        .unwrap_or_default()
}

fn script(css: &str) -> String {
    let css = serde_json::Value::from(css);
    format!(
        r#"(() => {{
  const css = {css};
  let style = document.getElementById("cubit-own-style");
  if (!css) return void style?.remove();
  if (!style) {{
    style = document.createElement("style");
    style.id = "cubit-own-style";
    (document.head || document.documentElement)?.append(style);
  }}
  if (style.textContent !== css) style.textContent = css;
}})();"#
    )
}

impl AppCoordinator {
    fn mine_styles_dir(&self) -> Option<PathBuf> {
        Some(self.config().data_dir.as_ref()?.join(DIR))
    }

    /// Whether this page has a style of yours, or None where one can't be written.
    pub(crate) fn mine_style_on(&self, url: &str) -> Option<bool> {
        let host = site_of(url).filter(|host| !names(host).is_empty())?;
        let data_dir = self.config().data_dir.clone()?;
        Some(!css_for(&data_dir, &host).is_empty())
    }

    pub(crate) fn mine_edit_style(&self, url: &str) {
        let (Some(host), Some(dir)) = (site_of(url), self.mine_styles_dir()) else {
            return;
        };
        let names = names(&host);
        let Some(own) = names.first() else {
            return;
        };
        let written = names
            .iter()
            .map(|name| dir.join(format!("{name}.css")))
            .find(|path| path.exists());
        let path = written.unwrap_or_else(|| dir.join(format!("{own}.css")));
        if !path.exists() {
            let made = std::fs::create_dir_all(&dir)
                .and_then(|()| std::fs::write(&path, STARTER.replace("SITE", own)));
            if let Err(problem) = made {
                log::warn!("[styles] {} wasn't made: {problem}", path.display());
                return;
            }
        }
        self.mine_watch_styles(&dir);
        if let Err(problem) = std::process::Command::new(crate::gpu_access::OPEN)
            .arg("-t")
            .arg(&path)
            .spawn()
        {
            log::warn!("[styles] the editor didn't open: {problem}");
        }
    }

    fn mine_watch_styles(&self, dir: &Path) {
        let me = self.weak();
        WATCHING
            .get_or_init(|| {
                crate::folder_watch::FolderWatcher::new(Box::new(move |_| {
                    let me = me.clone();
                    crate::counted::main_queue::later_under(
                        crate::counted::token(),
                        std::time::Duration::ZERO,
                        move || {
                            let Some(me) = me.upgrade() else {
                                return;
                            };
                            for tab in me.store().snapshot().tabs.keys() {
                                me.mine_style_tab(tab, true);
                            }
                            me.signal.emit(ardia_ui::host_data::HostTopics::SITE);
                        },
                    );
                }))
            })
            .watch(vec![dir.to_string_lossy().into_owned()]);
    }

    /// `also_remove` takes an emptied style off a page that is already open.
    fn mine_style_tab(&self, tab: &TabId, also_remove: bool) {
        let state = self.store().snapshot();
        let Some(listed) = state.tab(tab.as_str()) else {
            return;
        };
        let (Some(host), Some(data_dir)) = (site_of(&listed.url), self.config().data_dir.clone())
        else {
            return;
        };
        let css = css_for(&data_dir, &host);
        if css.is_empty() && !also_remove {
            return;
        }
        let (Some(engine), Some(engine_tab)) = (self.engine(), self.engine_tab(tab)) else {
            return;
        };
        self.spawn(async move {
            crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, &script(&css)).await;
        });
    }

    pub(crate) fn mine_style_event(&self, event: &EngineEvent) {
        let engine_tab = match event {
            EngineEvent::UrlChanged { tab, .. } => tab,
            EngineEvent::LoadingChanged { tab, loading: false } => tab,
            _ => return,
        };
        let Some(dir) = self.mine_styles_dir().filter(|dir| dir.is_dir()) else {
            return;
        };
        if WATCHING.get().is_none() {
            self.mine_watch_styles(&dir);
        }
        if let Some(tab) = self.state_tab(*engine_tab) {
            self.mine_style_tab(&tab, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_a_site_style_covers_subdomains_and_only_counts_real_css() {
        assert_eq!(names("mail.example.com"), ["mail.example.com", "example.com"]);
        assert_eq!(names("10.0.0.1"), ["10.0.0.1"]);
        assert!(names("../etc").is_empty() && names("").is_empty() && names("[::1]").is_empty());
        let dir = std::env::temp_dir().join(format!("mine-styles-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(DIR)).unwrap();
        let file = dir.join(DIR).join("example.com.css");
        std::fs::write(&file, STARTER).unwrap();
        assert_eq!(css_for(&dir, "example.com"), "");
        std::fs::write(&file, "/* hi */ p { color: red }").unwrap();
        assert!(css_for(&dir, "mail.example.com").contains("color: red"));
        assert_eq!(css_for(&dir, "other.com"), "");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(script("a::after { content: \"</style>\" }").contains(r#"\"</style>\""#));
    }
}
