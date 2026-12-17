//! mine: the Library (Save for Later). One file in the data folder, so every profile sees the same list.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use ardia_state::TabId;
use ardia_ui::pages::library::LibraryItem;

use crate::coordinator::AppCoordinator;
use crate::mine_cite::Source;

const FILE: &str = "mine-library.json";
const MAX_ITEMS: usize = 5000;

static ITEMS: Mutex<Option<Vec<LibraryItem>>> = Mutex::new(None);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Remove,
    Read,
}

fn read_file(data_dir: &Path) -> Vec<LibraryItem> {
    std::fs::read(data_dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn loaded(data_dir: &Path) -> Vec<LibraryItem> {
    ITEMS
        .lock()
        .unwrap()
        .get_or_insert_with(|| read_file(data_dir))
        .clone()
}

/// Changes the list in one step, so two saves finishing together both stay; answers whether it reached the disk.
fn update(
    cache: &Mutex<Option<Vec<LibraryItem>>>,
    data_dir: &Path,
    change: impl FnOnce(Vec<LibraryItem>) -> Vec<LibraryItem>,
) -> bool {
    let mut cache = cache.lock().unwrap();
    let items = change(cache.take().unwrap_or_else(|| read_file(data_dir)));
    let written = serde_json::to_vec_pretty(&items)
        .map_err(std::io::Error::from)
        .and_then(|bytes| crate::mine_kit::write_atomic(&data_dir.join(FILE), &bytes));
    if let Err(problem) = &written {
        log::warn!("[library] {FILE} wasn't saved: {problem}");
    }
    *cache = Some(items);
    written.is_ok()
}

pub fn items(data_dir: Option<&Path>) -> Vec<LibraryItem> {
    data_dir.map(loaded).unwrap_or_default()
}

pub fn kind_of(url: &str, scholarly: bool) -> &'static str {
    let lower = url.to_ascii_lowercase();
    let host = ardia_state::omnibox::url::host_of(&lower);
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    let video = (host.ends_with("youtube.com") && path.contains("/watch"))
        || host == "youtu.be"
        || (host.ends_with("vimeo.com")
            && path
                .rsplit('/')
                .next()
                .is_some_and(|id| id.chars().all(|c| c.is_ascii_digit()) && !id.is_empty()));
    let paper = scholarly
        || host.ends_with("arxiv.org")
        || host.ends_with("doi.org")
        || host.ends_with("semanticscholar.org")
        || host.ends_with("openreview.net")
        || path.ends_with(".pdf")
        || (host.ends_with("instructure.com") && path.contains("/files/"));
    if video {
        "video"
    } else if paper {
        "paper"
    } else {
        "page"
    }
}

pub fn upsert(mut items: Vec<LibraryItem>, item: LibraryItem) -> Vec<LibraryItem> {
    items.retain(|kept| kept.url != item.url);
    items.insert(0, item);
    items.truncate(MAX_ITEMS);
    items
}

/// Paints the saved quotes with the CSS Highlight API; quotes match across elements with whitespace collapsed.
pub const PAINT_HIGHLIGHTS: &str = r#"const painted = (() => {
  const quotes = %QUOTES%;
  if (typeof Highlight === 'undefined' || !document.body || !CSS.highlights) return 0;
  if (!document.getElementById('cubit-hl-style')) {
    const style = document.createElement('style');
    style.id = 'cubit-hl-style';
    style.textContent = '::highlight(cubit-hl){background-color:rgba(255,214,10,.5);color:inherit}';
    (document.head || document.documentElement).append(style);
  }
  const nodes = [];
  let full = '';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && full.length < 3000000; n = walker.nextNode()) {
    if (n.parentElement && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentElement.tagName)) continue;
    nodes.push([n, full.length]);
    full += n.data;
  }
  let flat = '';
  const at = [];
  for (let i = 0; i < full.length; i++) {
    const space = /\s/.test(full[i]);
    if (space && flat.endsWith(' ')) continue;
    flat += space ? ' ' : full[i].toLowerCase();
    at.push(i);
  }
  const place = (offset) => {
    let lo = 0, hi = nodes.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nodes[mid][1] <= offset) lo = mid; else hi = mid - 1; }
    return [nodes[lo][0], offset - nodes[lo][1]];
  };
  const ranges = [];
  for (const quote of quotes) {
    const want = quote.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!want) continue;
    const found = flat.indexOf(want);
    if (found < 0) continue;
    const [startNode, startOffset] = place(at[found]);
    const [endNode, endOffset] = place(at[found + want.length - 1]);
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset + 1);
    ranges.push(range);
  }
  CSS.highlights.set('cubit-hl', new Highlight(...ranges));
  return ranges.length;
})();
post("result", String(painted));"#;

pub fn with_highlight(mut items: Vec<LibraryItem>, url: &str, quote: &str) -> Vec<LibraryItem> {
    let quote: String = quote.split_whitespace().collect::<Vec<_>>().join(" ");
    if quote.is_empty() {
        return items;
    }
    if let Some(item) = items.iter_mut().find(|item| item.url == url)
        && !item.highlights.contains(&quote)
    {
        item.highlights.push(quote.chars().take(2000).collect());
    }
    items
}

pub fn paint_script(quotes: &[String]) -> String {
    PAINT_HIGHLIGHTS.replace(
        "%QUOTES%",
        &serde_json::to_string(quotes).unwrap_or_else(|_| "[]".into()),
    )
}

pub fn changed(mut items: Vec<LibraryItem>, url: &str, change: Change) -> Vec<LibraryItem> {
    match change {
        Change::Remove => items.retain(|item| item.url != url),
        Change::Read => {
            for item in items.iter_mut().filter(|item| item.url == url) {
                item.read = true;
            }
        }
    }
    items
}

fn saved_url(url: &str) -> String {
    ardia_state::omnibox::url::mine_local_file(url)
        .and_then(|path| url::Url::from_file_path(path).ok())
        .map_or_else(|| url.to_owned(), String::from)
}

impl AppCoordinator {
    /// `then_close` closes the tab, but only once the page is safely on the list.
    pub(crate) fn mine_library_save(&self, tab: &TabId, then_close: bool) {
        let state = self.store().snapshot();
        let Some(listed) = state.tab(tab.as_str()) else {
            return;
        };
        let url = saved_url(&listed.url);
        if !(url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("file://"))
        {
            return;
        }
        let (window, title) = (listed.window_id.clone(), listed.title.clone());
        let closing = then_close.then(|| tab.clone());
        let read = self.evaluate_page_within(tab, crate::mine_cite::READ, Duration::from_secs(3));
        let me = self.weak();
        self.spawn(async move {
            let Some(me) = me.upgrade() else {
                return;
            };
            let Some(data_dir) = me.config().data_dir.clone() else {
                return;
            };
            let source = read
                .await
                .and_then(crate::mine_kit::posted::<Source>);
            let scholarly = source.as_ref().is_some_and(|s| s.scholarly);
            let kind = kind_of(&url, scholarly);
            let title = source
                .as_ref()
                .map(|s| s.title.trim().to_owned())
                .filter(|t| !t.is_empty())
                .unwrap_or(title);
            let cite = source
                .filter(|_| kind == "paper" || kind == "video")
                .map(|mut s| {
                    s.url = url.clone();
                    s
                })
                .and_then(|s| serde_json::to_value(s).ok());
            let item = LibraryItem {
                url,
                title,
                kind: kind.to_owned(),
                saved_ms: ardia_state::store::now_ms() as i64,
                read: false,
                note: String::new(),
                cite,
                highlights: Vec::new(),
            };
            let url = item.url.clone();
            let saved = update(&ITEMS, &data_dir, |items| {
                let mut item = item;
                if let Some(kept) = items.iter().find(|kept| kept.url == item.url) {
                    item.highlights = kept.highlights.clone();
                }
                upsert(items, item)
            });
            me.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
            if !saved {
                me.mine_toast(
                    window,
                    "Couldn't save to Library",
                    "exclamationmark.triangle",
                );
                return;
            }
            let still_there = |tab: &TabId| {
                me.store()
                    .snapshot()
                    .tab(tab.as_str())
                    .is_some_and(|t| saved_url(&t.url) == url)
            };
            if let Some(tab) = closing.filter(still_there)
                && let Err(problem) = me.store().dispatch(ardia_state::Action::CloseTabs {
                    tabs: vec![tab],
                    last_closes_window: false,
                })
            {
                log::warn!("[library] the saved tab didn't close: {problem:?}");
            }
            me.mine_toast(window, "Saved to Library", "books.vertical");
        });
    }

    /// Saves the selection as a highlight on this page's Library item (saving the page first if needed) and paints it.
    pub(crate) fn mine_library_highlight(&self, tab: &TabId, quote: &str) {
        let state = self.store().snapshot();
        let Some(listed) = state.tab(tab.as_str()) else {
            return;
        };
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let url = saved_url(&listed.url);
        if !(url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("file://"))
        {
            return;
        }
        let mut quotes = Vec::new();
        update(&ITEMS, &data_dir, |mut items| {
            if !items.iter().any(|item| item.url == url) {
                items = upsert(
                    items,
                    LibraryItem {
                        url: url.clone(),
                        title: listed.title.clone(),
                        kind: kind_of(&url, false).to_owned(),
                        saved_ms: ardia_state::store::now_ms() as i64,
                        read: true,
                        note: String::new(),
                        cite: None,
                        highlights: Vec::new(),
                    },
                );
            }
            let items = with_highlight(items, &url, quote);
            quotes = items
                .iter()
                .find(|item| item.url == url)
                .map(|item| item.highlights.clone())
                .unwrap_or_default();
            items
        });
        self.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
        let _ = self.evaluate_page_within(tab, &paint_script(&quotes), Duration::from_secs(3));
        self.mine_toast(
            listed.window_id.clone(),
            "Highlighted · saved to Library",
            "books.vertical",
        );
    }

    /// Repaints a page's saved highlights when it finishes loading.
    pub(crate) fn mine_library_event(&self, event: &ardia_engine::EngineEvent) {
        let ardia_engine::EngineEvent::LoadingChanged {
            tab,
            loading: false,
        } = event
        else {
            return;
        };
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let Some(state_tab) = self.state_tab(*tab) else {
            return;
        };
        let state = self.store().snapshot();
        let Some(listed) = state.tab(state_tab.as_str()) else {
            return;
        };
        let url = saved_url(&listed.url);
        let quotes = loaded(&data_dir)
            .into_iter()
            .find(|item| item.url == url)
            .map(|item| item.highlights)
            .unwrap_or_default();
        if quotes.is_empty() {
            return;
        }
        let _ =
            self.evaluate_page_within(&state_tab, &paint_script(&quotes), Duration::from_secs(3));
    }

    pub(crate) fn mine_library_change(&self, url: &str, change: Change) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        update(&ITEMS, &data_dir, |items| changed(items, url, change));
        self.signal.emit(ardia_ui::host_data::HostTopics::PAGE);
    }

    pub(crate) fn mine_library_cite(&self, url: &str) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let source = loaded(&data_dir)
            .into_iter()
            .find(|item| item.url == url)
            .and_then(|item| item.cite)
            .and_then(|cite| serde_json::from_value::<Source>(cite).ok());
        let Some(source) = source else {
            return;
        };
        let citation = crate::mine_cite::mla(&source, &crate::mine_cite::today());
        crate::mine_cite::copy_citation(self, &citation);
        if let Some(window) = self.command_window(&self.store().snapshot()) {
            self.mine_toast(window, "Copied MLA citation", "quote.opening");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(url: &str, saved_ms: i64) -> LibraryItem {
        LibraryItem {
            url: url.into(),
            title: String::new(),
            kind: "page".into(),
            saved_ms,
            read: false,
            note: String::new(),
            cite: None,
            highlights: Vec::new(),
        }
    }

    #[test]
    fn mine_highlights_are_kept_once_per_page() {
        let items = vec![item("https://a.example/x", 1)];
        let items = with_highlight(items, "https://a.example/x", "  some   quoted\ntext ");
        let items = with_highlight(items, "https://a.example/x", "some quoted text");
        let items = with_highlight(items, "https://b.example/", "elsewhere");
        assert_eq!(items[0].highlights, vec!["some quoted text".to_owned()]);
        assert!(paint_script(&items[0].highlights).contains("[\"some quoted text\"]"));
        assert!(crate::page_script::posts_its_result(PAINT_HIGHLIGHTS));
        assert!(crate::page_script::posts_only_strings(PAINT_HIGHLIGHTS));
    }

    #[test]
    fn mine_saving_again_moves_an_item_to_the_top_and_kinds_are_guessed() {
        assert_eq!(
            kind_of("https://www.youtube.com/watch?v=abc", false),
            "video"
        );
        assert_eq!(kind_of("https://youtu.be/abc", false), "video");
        assert_eq!(kind_of("https://vimeo.com/123", false), "video");
        assert_eq!(kind_of("https://arxiv.org/abs/1706.03762", false), "paper");
        assert_eq!(kind_of("https://x.example/paper.PDF?dl=1", false), "paper");
        assert_eq!(
            kind_of(
                "https://bcourses.berkeley.instructure.com/courses/1/files/2",
                false
            ),
            "paper"
        );
        assert_eq!(kind_of("https://www.nature.com/articles/x", true), "paper");
        assert_eq!(kind_of("https://news.example/story", false), "page");

        let list = upsert(vec![item("a", 1), item("b", 2)], item("b", 3));
        assert_eq!(
            list.iter()
                .map(|i| (i.url.as_str(), i.saved_ms))
                .collect::<Vec<_>>(),
            [("b", 3), ("a", 1)]
        );
        let read = changed(list, "a", Change::Read);
        assert!(read.iter().find(|i| i.url == "a").unwrap().read);
        let gone = changed(read, "b", Change::Remove);
        assert_eq!(gone.len(), 1);
        let back: Vec<LibraryItem> =
            serde_json::from_str(r#"[{"url":"u","title":"t","kind":"page","saved_ms":1}]"#)
                .unwrap();
        assert!(!back[0].read && back[0].cite.is_none());
    }

    #[test]
    fn mine_library_saves_finishing_together_all_stay() {
        let dir = std::env::temp_dir().join(format!("mine-library-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cache = Mutex::new(None);
        std::thread::scope(|scope| {
            for n in 0..12 {
                let (cache, dir) = (&cache, &dir);
                scope.spawn(move || {
                    let page = item(&format!("https://a.example/{n}"), n);
                    assert!(update(cache, dir, |items| upsert(items, page)));
                });
            }
        });
        assert_eq!(read_file(&dir).len(), 12);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!update(&cache, &dir.join("gone"), |items| items));
    }
}
