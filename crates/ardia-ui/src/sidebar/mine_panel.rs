use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use ardia_state::downloads::{Download, DownloadState};
use ardia_state::{Action, BrowserState, ProfileId, TabId, WindowId};
use ardia_theme::layout::sidebar;
use gpui::{
    AnyElement, App, ElementId, Entity, FontWeight, IntoElement, MouseButton,
    ParentElement, RenderOnce, SharedString, Styled, Subscription, Window, div, img, prelude::*,
};

use crate::host::{HostCommand, UiHost};
use crate::look::Palette;
use crate::msg::{Emit, Msg};
use crate::pages::history_model::{day_start, host_label, matches_query, time_label};
use crate::pages::links::{OpenMode, open_mode_for, open_url};
use crate::primitives::a11y::Accessible;
use crate::primitives::controls::tooltip;
use crate::primitives::favicon::{Favicon, favicon_of, render_favicon, resolve_favicon};
use crate::primitives::icons::{Icon, icon};
use crate::primitives::text_input::{InputEvent, SubmitKind, TextInput};
use crate::primitives::tokens::type_size;
use crate::primitives::virtual_list::{self, VirtualItem, virtual_list};
use crate::scale::px;
use crate::window::chrome::Chrome;

pub const MINE_PANEL: bool = !cfg!(test);
pub const RAIL: f32 = 80.0;
pub const WIDTH: f32 = 380.0;
const ROW: f32 = 44.0;
const HEADER: f32 = 30.0;
const ART: f32 = 18.0;
const RECENT: usize = 300;
const ELSEWHERE: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Section {
    Spaces,
    Downloads,
    Media,
    Saved,
    Bookmarks,
    History,
    Routing,
}

impl Section {
    pub const ALL: [Section; 7] = [
        Section::Spaces,
        Section::Downloads,
        Section::Media,
        Section::Saved,
        Section::Bookmarks,
        Section::History,
        Section::Routing,
    ];

    fn title(self) -> &'static str {
        match self {
            Section::Spaces => "Spaces",
            Section::Downloads => "Downloads",
            Section::Media => "Media",
            Section::Saved => "Saved",
            Section::Bookmarks => "Bookmarks",
            Section::History => "History",
            Section::Routing => "Routing",
        }
    }

    fn icon(self) -> Icon {
        match self {
            Section::Spaces => Icon::Tabs,
            Section::Downloads => Icon::ArrowDownCircle,
            Section::Media => Icon::Photo,
            Section::Saved => Icon::Books,
            Section::Bookmarks => Icon::Bookmark,
            Section::History => Icon::History,
            Section::Routing => Icon::SwapHorizontal,
        }
    }

    fn filters(self) -> &'static [&'static str] {
        match self {
            Section::Downloads => &["All", "Docs", "Images", "Media", "Other"],
            Section::Saved => &["All", "Unread", "Videos", "Papers"],
            Section::History => &["All", "Today", "Closed Tabs"],
            _ => &[],
        }
    }

    fn empty(self) -> &'static str {
        match self {
            Section::Spaces => "No open tabs",
            Section::Downloads => "Files you download appear here",
            Section::Media => "Playing tabs and media files appear here",
            Section::Saved => "Save a page for later with ⌃⌘S",
            Section::Bookmarks => "No bookmarks in this space",
            Section::History => "Pages you visit appear here",
            Section::Routing => "No link rules yet",
        }
    }

    fn full_page(self) -> Option<&'static str> {
        match self {
            Section::Downloads => Some("ardia://downloads"),
            Section::Saved => Some("ardia://library"),
            Section::Bookmarks => Some("ardia://bookmarks"),
            Section::History => Some("ardia://history"),
            _ => None,
        }
    }
}

#[derive(Clone, Copy)]
struct Open {
    shown: bool,
    section: Section,
    filter: usize,
    cursor: usize,
    focus: bool,
    pressed: Option<InputEvent>,
}

struct Search {
    input: Entity<TextInput>,
    _listening: Subscription,
}

thread_local! {
    static PANELS: RefCell<HashMap<String, Open>> = RefCell::new(HashMap::new());
}

fn with_panel<T>(window: &str, work: impl FnOnce(&mut Open) -> T) -> T {
    PANELS.with(|all| {
        work(all.borrow_mut().entry(window.to_owned()).or_insert(Open {
            shown: false,
            section: Section::Spaces,
            filter: 0,
            cursor: 0,
            focus: false,
            pressed: None,
        }))
    })
}

pub fn is_open(window: &str) -> bool {
    MINE_PANEL && PANELS.with(|all| all.borrow().get(window).is_some_and(|open| open.shown))
}

pub fn forget_window(window: &str) {
    PANELS.with(|all| all.borrow_mut().remove(window));
}

pub fn toggle(window: &str, section: Option<Section>) {
    with_panel(window, |open| {
        let same = section.is_none_or(|section| section == open.section);
        if open.shown && same {
            open.shown = false;
            return;
        }
        show(open, section.unwrap_or(open.section));
    });
}

fn show(open: &mut Open, section: Section) {
    if open.section != section {
        open.filter = 0;
    }
    *open = Open {
        shown: true,
        section,
        cursor: 0,
        focus: true,
        ..*open
    };
}

pub fn width(window: &str, sidebar: f32, available: f32) -> f32 {
    if is_open(window) {
        sidebar.max(WIDTH.min(available * 0.6))
    } else {
        sidebar
    }
}

type Act = Rc<dyn Fn(&mut Window, &mut App)>;

enum Art {
    Site(Favicon),
    File(String),
    Glyph(Icon),
    Space(gpui::Hsla),
}

enum Run {
    Page(String),
    Do(Act),
}

struct Tool {
    icon: Icon,
    tip: &'static str,
    run: Act,
}

struct Row {
    art: Art,
    title: String,
    detail: String,
    current: bool,
    run: Run,
    tools: Vec<Tool>,
}

enum Item {
    Header(String),
    Row(Box<Row>),
}

pub fn file_kind(name: &str) -> usize {
    let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext).to_ascii_lowercase();
    match ext.as_str() {
        "pdf" | "doc" | "docx" | "txt" | "md" | "rtf" | "pages" | "ppt" | "pptx" | "key" | "xls" | "xlsx" | "csv"
        | "numbers" | "epub" => 1,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "svg" | "avif" | "tiff" => 2,
        "mp4" | "mov" | "webm" | "mkv" | "m4v" | "mp3" | "m4a" | "wav" | "flac" | "aac" | "ogg" => 3,
        _ => 4,
    }
}

fn site_label(url: &str) -> String {
    if url.starts_with("file:") {
        "File on this Mac".into()
    } else {
        host_label(url)
    }
}

#[derive(IntoElement)]
struct Panel {
    state: Arc<BrowserState>,
    window: WindowId,
    profile: ProfileId,
    tab: TabId,
    host: Arc<dyn UiHost>,
    emit: Emit,
    p: Palette,
    header: f32,
}

pub fn panel(c: &Chrome) -> Option<AnyElement> {
    if !is_open(c.window.id.as_str()) {
        return None;
    }
    let ink = c.ink();
    Some(
        Panel {
            state: c.state.clone(),
            window: c.window.id.clone(),
            profile: c.window.profile_id.clone(),
            tab: c.active.map_or_else(|| TabId::from(""), |tab| tab.id.clone()),
            host: Arc::clone(c.host),
            emit: c.emit.clone(),
            p: *ink.p,
            header: c.layout.header,
        }
        .into_any_element(),
    )
}

impl Panel {
    fn msg(&self, msg: Msg) -> Act {
        let emit = self.emit.clone();
        Rc::new(move |window, cx| {
            emit.send(msg.clone(), window, cx);
            window.refresh();
        })
    }

    fn act(&self, work: impl Fn(&Arc<dyn UiHost>) + 'static) -> Act {
        let host = Arc::clone(&self.host);
        Rc::new(move |window, _| {
            work(&host);
            window.refresh();
        })
    }

    fn site(&self, url: &str, favicon: Option<&str>) -> Art {
        Art::Site(match self.host.page_favicon(&self.profile, url) {
            Some(image) => Favicon::Image(image),
            None => resolve_favicon(
                favicon_of(url, favicon, None, &host_label(url)),
                self.host.as_ref(),
                &self.profile,
            ),
        })
    }

    fn space_name(&self, id: &str) -> String {
        self.state.profile(id).map_or_else(|| "a deleted space".into(), |p| p.name.clone())
    }

    fn file_row(&self, download: &Download) -> Row {
        let active = download.state == DownloadState::Downloading;
        let path = download.path.clone();
        let reveal = path.clone();
        let id = download.id.to_string();
        let mut tools = Vec::new();
        if !active && download.state == DownloadState::Finished {
            tools.push(Tool {
                icon: Icon::Folder,
                tip: "Show in Finder",
                run: self.act(move |host| host.send(HostCommand::RevealPath(reveal.clone()))),
            });
        }
        if !active {
            tools.push(Tool {
                icon: Icon::XMark,
                tip: "Remove from List",
                run: self.msg(Msg::Store(Action::RemoveDownload { id })),
            });
        }
        let status = crate::pages::downloads::download_status(download, true);
        let finished = download.state == DownloadState::Finished;
        Row {
            art: Art::File(if path.is_empty() { download.filename.clone() } else { path.clone() }),
            title: if download.filename.is_empty() { "Preparing…".into() } else { download.filename.clone() },
            detail: format!("{status} · {}", host_label(&download.url)),
            current: active,
            run: Run::Do(self.act(move |host| {
                if finished {
                    host.send(HostCommand::OpenDownload(path.clone()));
                }
            })),
            tools,
        }
    }

    fn tab_row(&self, tab: &ardia_state::tabs::Tab) -> Row {
        let (id, mute) = (tab.id.clone(), tab.id.clone());
        let muted = tab.muted;
        let mut tools = Vec::new();
        if tab.live.audible || muted {
            tools.push(Tool {
                icon: if muted { Icon::SpeakerSlash } else { Icon::Speaker },
                tip: if muted { "Unmute" } else { "Mute" },
                run: self.msg(Msg::Mute { tab: mute, muted: !muted }),
            });
        }
        tools.push(Tool {
            icon: Icon::XMark,
            tip: "Close Tab",
            run: self.msg(Msg::CloseTab(tab.id.clone())),
        });
        Row {
            art: self.site(&tab.url, tab.favicon.as_deref()),
            title: tab.display_title().to_string(),
            detail: site_label(&tab.url),
            current: id == self.tab,
            run: Run::Do(self.msg(Msg::SwitchToTab(id))),
            tools,
        }
    }

    fn spaces(&self, query: &str) -> Vec<Item> {
        let tabs = |id: &ProfileId| {
            self.state
                .tabs
                .values()
                .filter(|tab| tab.profile_id == *id && tab.pin.is_none())
                .filter(|tab| {
                    !ardia_state::tabs::is_new_tab_url(&tab.url)
                        && !ardia_state::new_tab_extensions::is_extension_new_tab(&tab.url)
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        let mut out = vec![Item::Header("Spaces".into())];
        for id in self.state.profile_order.iter() {
            let Some(space) = self.state.profile(id.as_str()) else { continue };
            if !matches_query(query, &[&space.name]) {
                continue;
            }
            let hidden = self.state.mine_space_hidden(id);
            let open = tabs(id).len();
            out.push(Item::Row(Box::new(Row {
                art: Art::Space(crate::primitives::theme_bridge::hsla(ardia_theme::profile_accent(space.look()))),
                title: space.name.clone(),
                detail: format!(
                    "{open} open {}{}",
                    if open == 1 { "tab" } else { "tabs" },
                    if hidden { " · skipped when swiping" } else { "" }
                ),
                current: *id == self.profile,
                run: Run::Do(self.msg(Msg::Store(Action::SwitchProfile {
                    window: self.window.clone(),
                    profile: id.clone(),
                }))),
                tools: vec![Tool {
                    icon: if hidden { Icon::EyeSlash } else { Icon::Eye },
                    tip: if hidden { "Show When Swiping" } else { "Hide When Swiping" },
                    run: self.msg(crate::profiles::menu::mine_flip_hidden(&self.state, id)),
                }],
            })));
        }
        if out.len() == 1 {
            out.clear();
        }
        for id in self.state.mine_swipe_order(&self.profile).iter() {
            let shown: Vec<Item> = tabs(id)
                .iter()
                .filter(|tab| matches_query(query, &[&tab.display_title(), &tab.url]))
                .map(|tab| Item::Row(Box::new(self.tab_row(tab))))
                .collect();
            if !shown.is_empty() {
                out.push(Item::Header(format!("Open in {}", self.space_name(id.as_str()))));
                out.extend(shown);
            }
        }
        out
    }

    fn downloads(&self, query: &str, filter: usize, media: bool) -> Vec<Item> {
        let all = crate::pages::downloads::shown_downloads(&self.state, &self.window).items;
        let (here, gone): (Vec<_>, Vec<_>) = all
            .iter()
            .filter(|d| matches_query(query, &[&d.filename, &d.url]))
            .filter(|d| {
                let kind = file_kind(&d.filename);
                if media { kind == 2 || kind == 3 } else { filter == 0 || filter == kind }
            })
            .partition(|d| crate::pages::downloads::file_exists(d));
        let mut out: Vec<Item> = here.iter().map(|d| Item::Row(Box::new(self.file_row(d)))).collect();
        if !media && !gone.is_empty() {
            let ids: Vec<String> = gone.iter().map(|d| d.id.to_string()).collect();
            let clear = self.msg(Msg::Stores(
                ids.into_iter().map(|id| Action::RemoveDownload { id }).collect(),
            ));
            let many = gone.len();
            out.push(Item::Header("Moved or Deleted".into()));
            out.push(Item::Row(Box::new(Row {
                art: Art::Glyph(Icon::Trash),
                title: format!("Clear {many} missing {}", if many == 1 { "file" } else { "files" }),
                detail: "Only takes them off this list".into(),
                current: false,
                run: Run::Do(clear),
                tools: Vec::new(),
            })));
        }
        out
    }

    fn media(&self, query: &str) -> Vec<Item> {
        let mut out: Vec<Item> = Vec::new();
        let playing: Vec<Item> = self
            .state
            .tabs
            .values()
            .filter(|tab| tab.live.audible && !tab.profile_id.is_incognito())
            .filter(|tab| tab.profile_id == self.profile || !self.state.mine_space_hidden(&tab.profile_id))
            .filter(|tab| matches_query(query, &[&tab.display_title(), &tab.url]))
            .map(|tab| Item::Row(Box::new(self.tab_row(tab))))
            .collect();
        if !playing.is_empty() {
            out.push(Item::Header("Playing Now".into()));
            out.extend(playing);
        }
        let files = self.downloads(query, 0, true);
        if !files.is_empty() {
            out.push(Item::Header("Downloaded".into()));
            out.extend(files);
        }
        out
    }

    fn grouped<T>(&self, list: &[T], at: impl Fn(&T) -> i64, row: impl Fn(&T) -> Row) -> Vec<Item> {
        let today = day_start(ardia_state::store::now_ms());
        let mut out = Vec::new();
        let mut last = "";
        for entry in list {
            let label = crate::pages::library::day_label(at(entry), today);
            if label != last {
                out.push(Item::Header(label.into()));
                last = label;
            }
            out.push(Item::Row(Box::new(row(entry))));
        }
        out
    }

    fn saved(&self, query: &str, filter: usize) -> Vec<Item> {
        use crate::pages::library::{Filter, shown};
        let filter = [Filter::All, Filter::Unread, Filter::Videos, Filter::Papers][filter.min(3)];
        let items = shown(&self.host.library_items(), filter, query);
        self.grouped(
            &items,
            |item| item.saved_ms,
            |item| {
                let (read, remove) = (item.url.clone(), item.url.clone());
                let mut tools = vec![Tool {
                    icon: Icon::XMark,
                    tip: "Remove",
                    run: self.act(move |host| host.library_remove(remove.clone())),
                }];
                if !item.read {
                    tools.insert(
                        0,
                        Tool {
                            icon: Icon::Check,
                            tip: "Mark as Read",
                            run: self.act(move |host| host.library_mark_read(read.clone())),
                        },
                    );
                }
                Row {
                    art: self.site(&item.url, None),
                    title: if item.title.trim().is_empty() { item.url.clone() } else { item.title.clone() },
                    detail: format!("{}{}", if item.read { "" } else { "Unread · " }, site_label(&item.url)),
                    current: false,
                    run: Run::Page(item.url.clone()),
                    tools,
                }
            },
        )
    }

    fn bookmarks(&self, query: &str) -> Vec<Item> {
        let Some(tree) = self.state.bookmarks_of(&self.profile) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let mut folder = None;
        for node in tree.nodes() {
            let ardia_state::bookmarks::BookmarkNode::Url { title, url, favicon, parent_id, .. } = node else {
                continue;
            };
            if !matches_query(query, &[title, url]) {
                continue;
            }
            if folder != Some(parent_id) {
                folder = Some(parent_id);
                let name = tree.get(parent_id.as_str()).map_or("Bookmarks", |node| node.label());
                out.push(Item::Header(name.to_owned()));
            }
            out.push(Item::Row(Box::new(Row {
                art: self.site(url, favicon.as_deref()),
                title: if title.is_empty() { url.clone() } else { title.clone() },
                detail: host_label(url),
                current: false,
                run: Run::Page(url.clone()),
                tools: Vec::new(),
            })));
        }
        out
    }

    fn closed(&self, query: &str) -> Vec<Item> {
        self.state
            .closed
            .tabs
            .iter()
            .filter(|closed| !closed.tab.url.is_empty())
            .filter(|closed| matches_query(query, &[&closed.tab.title, &closed.tab.url]))
            .map(|closed| {
                let label = &closed.tab.title;
                Item::Row(Box::new(Row {
                    art: self.site(&closed.tab.url, closed.tab.favicon.as_deref()),
                    title: if label.is_empty() { closed.tab.url.clone() } else { label.clone() },
                    detail: format!("Closed {} · {}", time_label(closed.closed_at), site_label(&closed.tab.url)),
                    current: false,
                    run: Run::Do(self.msg(Msg::Store(Action::RestoreClosed {
                        id: closed.id.clone(),
                        window: Some(self.window.clone()),
                    }))),
                    tools: Vec::new(),
                }))
            })
            .collect()
    }

    fn history(&self, query: &str, filter: usize) -> Vec<Item> {
        if filter == 2 {
            return self.closed(query);
        }
        let Some(history) = self.state.history_of(&self.profile) else {
            return Vec::new();
        };
        let today = day_start(ardia_state::store::now_ms());
        let mut entries: Vec<_> = if query.contains(char::is_whitespace) {
            let mut found: Vec<_> =
                history.entries().filter(|e| matches_query(query, &[&e.title, &e.url])).collect();
            found.sort_by_key(|e| std::cmp::Reverse(e.last_visit));
            found.truncate(RECENT);
            found
        } else {
            history.search(query, RECENT)
        };
        if filter == 1 {
            entries.retain(|entry| entry.last_visit >= today);
        }
        self.grouped(
            &entries,
            |entry| entry.last_visit,
            |entry| Row {
                art: self.site(&entry.url, entry.favicon.as_deref()),
                title: if entry.title.is_empty() { entry.url.clone() } else { entry.title.clone() },
                detail: format!("{} · {}", time_label(entry.last_visit), site_label(&entry.url)),
                current: false,
                run: Run::Page(entry.url.clone()),
                tools: vec![Tool {
                    icon: Icon::XMark,
                    tip: "Remove from History",
                    run: self.msg(Msg::Store(Action::RemoveHistoryPages {
                        profile: self.profile.clone(),
                        urls: vec![entry.url.clone()],
                    })),
                }],
            },
        )
    }

    fn opens_in(&self, target: &ardia_state::air_traffic::Target) -> String {
        use ardia_state::air_traffic::OpenAs;
        let space = match &target.profile_id {
            Some(id) => self.space_name(id.as_str()),
            None => "the space you used last".into(),
        };
        match target.open {
            OpenAs::Tab => format!("Opens in {space}"),
            OpenAs::Window => format!("Opens in {space}, new window"),
            OpenAs::LittleArdia => format!("Opens in {space}, small window"),
        }
    }

    fn routing(&self, query: &str) -> Vec<Item> {
        use ardia_state::air_traffic::LinkCondition;
        let settings = || {
            crate::settings::SettingsDestination::from_section("automations", None)
                .map_or(Msg::Command("openSettings".into()), Msg::SettingsTo)
        };
        let config = &self.state.air_traffic;
        let mut rules = Vec::new();
        for (index, rule) in config.rules.iter().enumerate() {
            let what = match &rule.when {
                LinkCondition::Any => "Every link".to_owned(),
                LinkCondition::Site(site) => site.clone(),
                LinkCondition::Pattern(text) => text.clone(),
                LinkCondition::Contains(text) => format!("Contains {text}"),
                LinkCondition::Equals(text) => format!("Exactly {text}"),
            };
            let title = match &rule.from {
                Some(app) => format!("{what}, from {}", app.name),
                None => what,
            };
            let detail = self.opens_in(&rule.target);
            if !matches_query(query, &[&title, &detail]) {
                continue;
            }
            let (mut flipped, mut without) = ((**config).clone(), (**config).clone());
            flipped.rules[index].enabled = !rule.enabled;
            without.rules.remove(index);
            rules.push(Item::Row(Box::new(Row {
                art: Art::Glyph(Icon::Link),
                title,
                detail: if rule.enabled { detail } else { format!("Off · {detail}") },
                current: false,
                run: Run::Do(self.msg(settings())),
                tools: vec![
                    Tool {
                        icon: if rule.enabled { Icon::Pause } else { Icon::Play },
                        tip: if rule.enabled { "Turn Off" } else { "Turn On" },
                        run: self.msg(Msg::Store(Action::SetAirTraffic { config: flipped })),
                    },
                    Tool {
                        icon: Icon::XMark,
                        tip: "Delete Rule",
                        run: self.msg(Msg::Store(Action::SetAirTraffic { config: without })),
                    },
                ],
            })));
        }
        let mut out = Vec::new();
        if !rules.is_empty() {
            out.push(Item::Header("Links from Other Apps".into()));
            out.extend(rules);
        }
        let homes: Vec<Item> = self
            .host
            .site_homes()
            .into_iter()
            .filter(|(site, space)| matches_query(query, &[site, space]))
            .map(|(site, space)| {
                let address = format!("https://{site}");
                Item::Row(Box::new(Row {
                    art: self.site(&address, None),
                    title: site,
                    detail: format!("Always opens in {space}"),
                    current: false,
                    run: Run::Page(address),
                    tools: Vec::new(),
                }))
            })
            .collect();
        if !homes.is_empty() {
            out.push(Item::Header("Sites That Stay in One Space".into()));
            out.extend(homes);
        }
        if query.is_empty() {
            out.push(Item::Header("Everything Else".into()));
            out.push(Item::Row(Box::new(Row {
                art: Art::Glyph(Icon::Globe),
                title: "Links no rule catches".into(),
                detail: config
                    .fallback
                    .as_ref()
                    .map_or_else(|| "Open where you are".into(), |target| self.opens_in(target)),
                current: false,
                run: Run::Do(self.msg(settings())),
                tools: Vec::new(),
            })));
            out.push(Item::Row(Box::new(Row {
                art: Art::Glyph(Icon::Plus),
                title: "New Rule".into(),
                detail: "Opens Settings, Automations".into(),
                current: false,
                run: Run::Do(self.msg(settings())),
                tools: Vec::new(),
            })));
        }
        out
    }

    fn list(&self, section: Section, query: &str, filter: usize) -> Vec<Item> {
        match section {
            Section::Spaces => self.spaces(query),
            Section::Downloads => self.downloads(query, filter, false),
            Section::Media => self.media(query),
            Section::Saved => self.saved(query, filter),
            Section::Bookmarks => self.bookmarks(query),
            Section::History => self.history(query, filter),
            Section::Routing => self.routing(query),
        }
    }

    fn items(&self, open: Open, query: &str) -> Vec<Item> {
        let mut out = self.list(open.section, query, open.filter);
        if query.is_empty() {
            return out;
        }
        for section in Section::ALL {
            if section == open.section || section == Section::Media {
                continue;
            }
            let rows = self
                .list(section, query, 0)
                .into_iter()
                .filter(|item| matches!(item, Item::Row(_)))
                .take(ELSEWHERE);
            let before = out.len();
            out.push(Item::Header(format!("In {}", section.title())));
            out.extend(rows);
            if out.len() == before + 1 {
                out.pop();
            }
        }
        out
    }

    fn runner(&self, run: &Run) -> Rc<dyn Fn(OpenMode, &mut Window, &mut App)> {
        match run {
            Run::Do(act) => {
                let act = Rc::clone(act);
                Rc::new(move |_, window, cx| act(window, cx))
            }
            Run::Page(url) => {
                let (host, at, tab, url) =
                    (Arc::clone(&self.host), self.window.clone(), self.tab.clone(), url.clone());
                Rc::new(move |mode, _, _| {
                    host.library_mark_read(url.clone());
                    open_url(&host, &at, &tab, &url, mode);
                })
            }
        }
    }

    fn rail(&self, current: Section) -> AnyElement {
        let p = self.p;
        let key = self.window.as_str().to_owned();
        let close = key.clone();
        div()
            .flex_none()
            .w(px(RAIL))
            .h_full()
            .flex()
            .flex_col()
            .items_center()
            .child(crate::sidebar::header::window_drag(
                div().flex_none().w_full().h(px(self.header.max(38.0))),
            ))
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .flex()
                    .flex_col()
                    .justify_center()
                    .gap(px(4.))
                    .children(Section::ALL.iter().map(|&section| {
                        let on = section == current;
                        let key = key.clone();
                        div()
                            .id(SharedString::from(format!("mine-rail-{}", section.title())))
                            .debug_selector(move || format!("mine-rail-{}", section.title()))
                            .a11y_button(section.title())
                            .w(px(68.))
                            .h(px(56.))
                            .flex_shrink(1.0)
                            .flex()
                            .flex_col()
                            .items_center()
                            .justify_center()
                            .gap(px(5.))
                            .rounded(px(10.))
                            .when(on, |this| this.bg(p.tab_selected))
                            .when(!on, |this| this.hover(move |style| style.bg(p.tab_hover)))
                            .child(icon(section.icon(), 19., if on { p.accent } else { p.text }))
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(if on { p.text } else { p.text_secondary })
                                    .child(section.title()),
                            )
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(move |_, window, _| {
                                with_panel(&key, |open| show(open, section));
                                window.refresh();
                            })
                    })),
            )
            .child(
                div()
                    .id("mine-panel-back")
                    .debug_selector(|| "mine-panel-back".into())
                    .a11y_button("Back to Tabs")
                    .flex_none()
                    .mb(px(10.))
                    .size(px(28.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(8.))
                    .hover(move |style| style.bg(p.tab_hover))
                    .tooltip(tooltip("Back to Tabs (Esc)".into(), &p))
                    .child(icon(Icon::ChevronLeft, 14., p.text_secondary))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(move |_, window, _| {
                        with_panel(&close, |open| open.shown = false);
                        window.refresh();
                    }),
            )
            .into_any_element()
    }

    fn row(&self, row: &Row, at: usize, lit: bool) -> AnyElement {
        let p = self.p;
        let run = self.runner(&row.run);
        let middle = Rc::clone(&run);
        let group = SharedString::from(format!("mine-row-{at}"));
        let art = match &row.art {
            Art::Site(favicon) => render_favicon(favicon, ART, &p),
            Art::File(path) => match self.host.file_icon(path, ART) {
                Some(image) => img(image).size(px(ART)).into_any_element(),
                None => icon(Icon::Doc, 16., p.icon).into_any_element(),
            },
            Art::Glyph(glyph) => icon(*glyph, 15., p.icon).into_any_element(),
            Art::Space(color) => div().size(px(11.)).rounded_full().bg(*color).into_any_element(),
        };
        div()
            .id(("mine-row", at))
            .debug_selector(move || format!("mine-row-{at}"))
            .a11y_button(SharedString::from(row.title.clone()))
            .group(group.clone())
            .w_full()
            .h(px(ROW))
            .px(px(8.))
            .flex()
            .items_center()
            .gap(px(10.))
            .rounded(px(8.))
            .cursor_pointer()
            .when(lit, |this| this.bg(p.tab_selected))
            .when(!lit, |this| this.hover(move |style| style.bg(p.tab_hover)))
            .on_click(move |event, window, cx| {
                let keys = event.modifiers();
                let held = crate::keybindings::primary_held(&keys);
                let mode = match open_mode_for(held, keys.shift, keys.alt, false) {
                    OpenMode::Current => OpenMode::Foreground,
                    mode => mode,
                };
                run(mode, window, cx);
            })
            .on_mouse_down(MouseButton::Middle, move |_, window, cx| {
                cx.stop_propagation();
                middle(OpenMode::Background, window, cx);
            })
            .child(div().flex_none().size(px(ART)).flex().items_center().justify_center().child(art))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .truncate()
                            .text_size(px(type_size::body()))
                            .font_weight(if row.current { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                            .text_color(p.text)
                            .child(SharedString::from(row.title.clone())),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(px(type_size::small()))
                            .text_color(p.text_secondary)
                            .child(SharedString::from(row.detail.clone())),
                    ),
            )
            .children(row.tools.iter().enumerate().map(|(n, tool)| {
                let run = Rc::clone(&tool.run);
                div()
                    .id(("mine-tool", at * 8 + n))
                    .debug_selector(move || format!("mine-tool-{at}-{n}"))
                    .a11y_button(tool.tip)
                    .flex_none()
                    .size(px(24.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(6.))
                    .when(!lit, |this| this.opacity(0.).group_hover(group.clone(), |style| style.opacity(1.)))
                    .hover(move |style| style.bg(p.toolbar_pressed))
                    .tooltip(tooltip(tool.tip.into(), &p))
                    .child(icon(tool.icon, 12., p.text_secondary))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(move |_, window, cx| {
                        cx.stop_propagation();
                        run(window, cx);
                    })
            }))
            .into_any_element()
    }

    fn chips(&self, open: Open) -> Option<AnyElement> {
        let p = self.p;
        let filters = open.section.filters();
        (!filters.is_empty()).then(|| {
            div()
                .flex_none()
                .flex()
                .flex_wrap()
                .gap(px(4.))
                .pb(px(6.))
                .children(filters.iter().enumerate().map(|(at, title)| {
                    let on = at == open.filter;
                    let key = self.window.as_str().to_owned();
                    div()
                        .id(("mine-filter", at))
                        .debug_selector(move || format!("mine-filter-{at}"))
                        .a11y_button(*title)
                        .h(px(22.))
                        .px(px(8.))
                        .flex()
                        .items_center()
                        .rounded(px(6.))
                        .text_size(px(type_size::small()))
                        .text_color(if on { p.text } else { p.text_secondary })
                        .when(on, |this| this.bg(p.tab_selected))
                        .when(!on, |this| this.hover(move |style| style.bg(p.tab_hover)))
                        .child(*title)
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(move |_, window, _| {
                            with_panel(&key, |open| {
                                open.filter = at;
                                open.cursor = 0;
                            });
                            window.refresh();
                        })
                }))
                .into_any_element()
        })
    }
}

impl RenderOnce for Panel {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let p = self.p;
        let key = self.window.as_str().to_owned();
        let search = window.use_keyed_state(
            ElementId::Name(SharedString::from(format!("mine-panel:{key}"))),
            cx,
            |window, cx| {
                let input = crate::pages::shell_search(
                    format!("mine-panel-search:{key}"),
                    "Search everything",
                    &p,
                    window,
                    cx,
                );
                let key = key.clone();
                let listening = cx.subscribe(&input, move |_, _, event: &InputEvent, cx| {
                    with_panel(&key, |open| open.pressed = Some(*event));
                    cx.notify();
                });
                Search { input, _listening: listening }
            },
        );
        let search = search.read(cx).input.clone();
        let pressed = with_panel(&key, |open| open.pressed.take());
        match pressed {
            Some(InputEvent::Changed { .. }) => with_panel(&key, |open| open.cursor = 0),
            Some(InputEvent::Down) => with_panel(&key, |open| open.cursor += 1),
            Some(InputEvent::Up) => with_panel(&key, |open| open.cursor = open.cursor.saturating_sub(1)),
            Some(InputEvent::Cancel) if search.read(cx).text().is_empty() => {
                with_panel(&key, |open| open.shown = false);
                window.defer(cx, |window, _| window.refresh());
            }
            Some(InputEvent::Cancel) => {
                with_panel(&key, |open| open.cursor = 0);
                search.update(cx, |input, cx| input.set_text("", false, cx));
            }
            _ => {}
        }
        let open = with_panel(&key, |open| {
            let now = *open;
            open.focus = false;
            now
        });
        if open.focus {
            search.update(cx, |input, cx| input.select_all_text(cx));
            crate::primitives::text_input::focus_input(&search, window, cx);
        }
        let query = search.read(cx).text().trim().to_owned();
        let items = self.items(open, &query);
        let picks: Vec<usize> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| matches!(item, Item::Row(_)))
            .map(|(at, _)| at)
            .collect();
        let cursor = picks.get(open.cursor.min(picks.len().saturating_sub(1))).copied();
        let chosen = cursor.and_then(|at| match &items[at] {
            Item::Row(row) => Some(self.runner(&row.run)),
            Item::Header(_) => None,
        });
        with_panel(&key, |open| open.cursor = open.cursor.min(picks.len().saturating_sub(1)));
        if let (Some(InputEvent::Submit(kind)), Some(run)) = (pressed, chosen) {
            let mode = match kind {
                SubmitKind::Alternate => OpenMode::Background,
                _ => OpenMode::Foreground,
            };
            window.defer(cx, move |window, cx| run(mode, window, cx));
        }
        let list_key = SharedString::from(format!("mine-panel:{key}:{}:{}", open.section.title(), open.filter));
        let handle = virtual_list::owned_scroll_handle(list_key.clone(), &key);
        let lit = cursor.filter(|_| open.cursor > 0 || !query.is_empty());
        let body = if items.is_empty() {
            div()
                .flex_1()
                .flex()
                .items_center()
                .justify_center()
                .px(px(20.))
                .text_size(px(type_size::body()))
                .text_color(p.text_tertiary)
                .child(if query.is_empty() { open.section.empty() } else { "Nothing matches" })
                .into_any_element()
        } else {
            let rows = virtual_list(list_key, &handle)
                .items_with(virtual_list::next_revision(), items.len(), |at| match &items[at] {
                    Item::Header(_) => VirtualItem::header(SharedString::from(format!("h{at}")), HEADER),
                    Item::Row(_) => VirtualItem::new(SharedString::from(format!("r{at}")), ROW),
                })
                .keep(lit.map(|at| SharedString::from(format!("r{at}"))))
                .render(|at, _| match &items[at] {
                    Item::Header(title) => div()
                        .h(px(HEADER))
                        .px(px(8.))
                        .pb(px(5.))
                        .flex()
                        .items_end()
                        .text_size(px(type_size::small()))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(p.text_secondary)
                        .child(SharedString::from(title.clone()))
                        .into_any_element(),
                    Item::Row(row) => self.row(row, at, lit == Some(at)),
                });
            div()
                .id("mine-panel-list")
                .debug_selector(|| "mine-panel-list".into())
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .track_scroll(&handle)
                .child(div().w_full().pb(px(16.)).child(rows))
                .into_any_element()
        };
        let full = open.section.full_page().map(|url| {
            let (host, at, tab) = (Arc::clone(&self.host), self.window.clone(), self.tab.clone());
            div()
                .id("mine-panel-full")
                .debug_selector(|| "mine-panel-full".into())
                .a11y_button("Open as Page")
                .flex_none()
                .size(px(30.))
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(8.))
                .hover(move |style| style.bg(p.tab_hover))
                .tooltip(tooltip("Open as Page".into(), &p))
                .child(icon(Icon::Expand, 13., p.text_secondary))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(move |_, _, _| open_url(&host, &at, &tab, url, OpenMode::Foreground))
        });
        div()
            .id("mine-panel")
            .debug_selector(|| "mine-panel".into())
            .size_full()
            .flex()
            .text_color(p.text)
            .child(self.rail(open.section))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .flex_col()
                    .pr(px(sidebar::INSET))
                    .pt(px(10.))
                    .child(
                        div()
                            .flex_none()
                            .pb(px(8.))
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(
                                div()
                                    .id("mine-panel-field")
                                    .debug_selector(|| "mine-panel-field".into())
                                    .flex_1()
                                    .min_w_0()
                                    .h(px(32.))
                                    .px(px(10.))
                                    .rounded(px(9.))
                                    .bg(p.pinned_resting)
                                    .border(px(0.5))
                                    .border_color(p.pinned_resting_stroke)
                                    .flex()
                                    .items_center()
                                    .gap(px(7.))
                                    .child(icon(Icon::Search, 13., p.text_secondary))
                                    .child(div().flex_1().min_w_0().child(search)),
                            )
                            .children(full),
                    )
                    .children(self.chips(open))
                    .child(body),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_the_panel_toggles_and_remembers_its_section() {
        let state = |window: &str| with_panel(window, |open| (open.shown, open.section));
        toggle("w", Some(Section::History));
        assert_eq!(state("w"), (true, Section::History));
        with_panel("w", |open| open.filter = 2);
        toggle("w", Some(Section::Saved));
        assert_eq!(state("w"), (true, Section::Saved), "another section switches, it does not close");
        assert_eq!(with_panel("w", |open| open.filter), 0);
        toggle("w", Some(Section::Saved));
        assert_eq!(state("w"), (false, Section::Saved));
        toggle("w", None);
        assert_eq!(state("w"), (true, Section::Saved));
        forget_window("w");
        assert_eq!(state("w"), (false, Section::Spaces));
    }

    #[test]
    fn mine_files_sort_into_the_filter_with_the_same_number() {
        let filters = Section::Downloads.filters();
        for (name, kind) in [("a.PDF", "Docs"), ("b.jpeg", "Images"), ("c.mov", "Media"), ("d", "Other")] {
            assert_eq!(filters[file_kind(name)], kind, "{name}");
        }
    }
}
