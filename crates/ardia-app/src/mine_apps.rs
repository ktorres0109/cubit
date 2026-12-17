//! mine: "Make App…" turns a site into a real Mac app: its own name, its iOS icon redrawn for this Mac's Dock, a
//! running dot, and a window of its own in Cubit with the chosen space's sign-ins. The app itself is a tiny launcher
//! (scripts/mine/app-launcher.swift) that asks Cubit for the window through cubit-app:// links.
//! The list is <data>/mine-apps.json; the apps go to ~/Applications.

use std::collections::BTreeSet;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use ardia_state::windows::WindowKind;
use ardia_state::{Action, BrowserState, ProfileId, TabId, WindowId};
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::coordinator::{AppCoordinator, ShellEffect};
use crate::mine_app_icon::{self as icon, Fill, IconSet, Look};

const FILE: &str = "mine-apps.json";
pub(crate) const SCHEME: &str = "cubit-app://";
const BUNDLE_PREFIX: &str = "com.cubit.app.";
const SMALLEST_ICON: u32 = 120;
const MAX_ICON_BYTES: usize = 8 << 20;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MadeApp {
    pub id: String,
    pub name: String,
    pub url: String,
    pub profile: String,
    pub path: PathBuf,
}

static LOADED: Mutex<Option<Vec<MadeApp>>> = Mutex::new(None);
static SEEN_OPEN: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn made(data_dir: Option<&Path>) -> Vec<MadeApp> {
    let Some(dir) = data_dir else {
        return Vec::new();
    };
    LOADED
        .lock()
        .unwrap()
        .get_or_insert_with(|| {
            std::fs::read(dir.join(FILE))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default()
        })
        .clone()
}

fn keep(data_dir: &Path, apps: Vec<MadeApp>) {
    let bytes = serde_json::to_vec_pretty(&apps).unwrap_or_default();
    if let Err(problem) = crate::mine_kit::write_atomic(&data_dir.join(FILE), &bytes) {
        log::warn!("[apps] {FILE} wasn't saved: {problem}");
    }
    *LOADED.lock().unwrap() = Some(apps);
}

struct Known {
    site: &'static str,
    path: &'static str,
    bundle: &'static str,
    name: &'static str,
    start: &'static str,
}

const fn known(
    site: &'static str,
    path: &'static str,
    bundle: &'static str,
    name: &'static str,
    start: &'static str,
) -> Known {
    Known { site, path, bundle, name, start }
}

/// Sites whose iOS app a search by name would miss or confuse.
const KNOWN: &[Known] = &[
    known("mail.google.com", "", "com.google.Gmail", "Gmail", "/mail/"),
    known("docs.google.com", "/document", "com.google.Docs", "Google Docs", "/document/"),
    known("docs.google.com", "/spreadsheets", "com.google.Sheets", "Google Sheets", "/spreadsheets/"),
    known("docs.google.com", "/presentation", "com.google.Slides", "Google Slides", "/presentation/"),
    known("drive.google.com", "", "com.google.Drive", "Google Drive", "/drive/"),
    known("calendar.google.com", "", "com.google.calendar", "Google Calendar", "/calendar/"),
    known("photos.google.com", "", "com.google.photos", "Google Photos", "/"),
    known("gemini.google.com", "", "com.google.gemini", "Gemini", "/app"),
    known("www.google.com", "/maps", "com.google.Maps", "Google Maps", "/maps"),
    known("music.youtube.com", "", "com.google.ios.youtubemusic", "YouTube Music", "/"),
    known("www.youtube.com", "", "com.google.ios.youtube", "YouTube", "/"),
    known("bcourses.example.edu", "", "com.instructure.icanvas", "bCourses", "/"),
    known("chatgpt.com", "", "com.openai.chat", "ChatGPT", "/"),
    known("claude.ai", "", "com.anthropic.claude", "Claude", "/new"),
    known("x.com", "", "com.atebits.Tweetie2", "X", "/home"),
    known("web.whatsapp.com", "", "net.whatsapp.WhatsApp", "WhatsApp", "/"),
    known("www.messenger.com", "", "com.facebook.Messenger", "Messenger", "/"),
];

const FRONT_DOORS: [&str; 10] =
    ["www", "m", "app", "web", "open", "mobile", "play", "my", "home", "listen"];

#[derive(Clone, Debug, PartialEq)]
pub struct Site {
    pub id: String,
    pub host: String,
    pub start: String,
    pub name: String,
    pub bundle: Option<&'static str>,
}

fn parts(url: &str) -> Option<(String, String, String)> {
    let parsed = url::Url::parse(url).ok()?;
    let scheme = parsed.scheme();
    (scheme == "http" || scheme == "https").then_some(())?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let origin = parsed.origin().ascii_serialization();
    Some((host, parsed.path().to_owned(), origin))
}

/// The last two labels, or three for addresses such as bbc.co.uk.
fn owner(host: &str) -> &str {
    let dots: Vec<usize> = host.rmatch_indices('.').map(|(at, _)| at).collect();
    let pair = dots.get(1).map_or(0, |at| at + 1);
    let second = host[pair..].split('.').next().unwrap_or_default();
    let country = host.rsplit('.').next().is_some_and(|last| last.len() == 2);
    if country && matches!(second, "co" | "com" | "ac" | "org" | "gov" | "edu" | "net") {
        return &host[dots.get(2).map_or(0, |at| at + 1)..];
    }
    &host[pair..]
}

fn titled(word: &str) -> String {
    let mut letters = word.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

pub fn site_of(url: &str) -> Option<Site> {
    let (host, path, origin) = parts(url)?;
    if let Some(found) = KNOWN.iter().find(|known| known.site == host && path.starts_with(known.path)) {
        return Some(Site {
            id: format!("{host}{}", found.path),
            start: format!("{origin}{}", found.start),
            name: found.name.to_owned(),
            bundle: Some(found.bundle),
            host,
        });
    }
    let label = owner(&host).split('.').next().unwrap_or_default();
    Some(Site {
        id: host.clone(),
        start: format!("{origin}/"),
        name: titled(label),
        bundle: None,
        host,
    })
}

/// The word to look up in Apple's app search. Only for a site's front door: a search for a page deep inside a big
/// domain, a device at home or a bare number would find somebody else's app.
fn search_word(host: &str) -> Option<String> {
    let home = owner(host);
    let before = host.strip_suffix(home)?.trim_end_matches('.');
    if host.parse::<std::net::IpAddr>().is_ok()
        || !home.contains('.')
        || home.ends_with(".local")
        || home.ends_with(".ts.net")
        || !(before.is_empty() || FRONT_DOORS.contains(&before))
    {
        return None;
    }
    home.split('.').next().map(str::to_owned)
}

fn plain(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn belongs(found: &Value, host: &str, word: &str) -> bool {
    let seller = found["sellerUrl"].as_str().and_then(parts).map(|(seller, _, _)| seller);
    seller.is_some_and(|seller| owner(&seller) == owner(host))
        && found["trackName"].as_str().is_some_and(|name| plain(name).starts_with(&plain(word)))
}

fn get(url: &str) -> Option<Vec<u8>> {
    let mut url = url.to_owned();
    for _ in 0..4 {
        let reply = crate::net::shared()?.send("GET", &url, &[], None).ok()?;
        if reply.ok() {
            return (reply.body.len() <= MAX_ICON_BYTES).then_some(reply.body);
        }
        let next = reply.header("location").filter(|_| (300..400).contains(&reply.status))?;
        url = url::Url::parse(&url).ok()?.join(next).ok()?.to_string();
        parts(&url)?;
    }
    None
}

fn picture(url: &str) -> Option<RgbaImage> {
    let found = image::load_from_memory(&get(url)?).ok()?.to_rgba8();
    (found.width() > 0 && found.height() > 0).then_some(found)
}

struct Found {
    art: RgbaImage,
    name: Option<String>,
}

fn short(name: &str) -> String {
    let end = [":", " - ", " | ", " – ", " by "]
        .iter()
        .filter_map(|mark| name.find(mark))
        .min()
        .unwrap_or(name.len());
    name[..end].trim().to_owned()
}

fn from_app_store(site: &Site) -> Option<Found> {
    let word = search_word(&site.host);
    let query = match (site.bundle, &word) {
        (Some(bundle), _) => format!("https://itunes.apple.com/lookup?bundleId={bundle}&country=us"),
        (None, Some(word)) => {
            format!("https://itunes.apple.com/search?term={word}&entity=software&country=us&limit=5")
        }
        (None, None) => return None,
    };
    let reply: Value = serde_json::from_slice(&get(&query)?).ok()?;
    let found = reply["results"].as_array()?.iter().find(|found| {
        site.bundle.is_some() || word.as_ref().is_some_and(|word| belongs(found, &site.host, word))
    })?;
    let small = found["artworkUrl512"].as_str()?;
    let art = picture(&small.replace("512x512bb.jpg", "1024x1024bb.png")).or_else(|| picture(small))?;
    Some(Found { art, name: found["trackName"].as_str().map(short) })
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct Hint {
    url: String,
    size: u32,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct Hints {
    name: String,
    manifest: String,
    icons: Vec<Hint>,
    plain: Vec<Hint>,
}

fn manifest_icons(address: &str) -> (Option<String>, Vec<Hint>) {
    let read = || -> Option<(Option<String>, Vec<Hint>)> {
        let base = url::Url::parse(address).ok()?;
        let manifest: Value = serde_json::from_slice(&get(address)?).ok()?;
        let name = ["short_name", "name"]
            .iter()
            .find_map(|key| manifest[*key].as_str())
            .map(str::to_owned);
        let icons = manifest["icons"].as_array().into_iter().flatten();
        let icons = icons.filter_map(|listed| {
            let sizes = listed["sizes"].as_str().unwrap_or_default();
            let size = sizes.split([' ', 'x', 'X']).filter_map(|n| n.parse().ok()).max().unwrap_or(0);
            let url = base.join(listed["src"].as_str()?).ok()?.to_string();
            let solid = listed["purpose"].as_str().is_some_and(|purpose| purpose.contains("maskable"));
            (listed["purpose"] != "monochrome").then_some(Hint { url, size: size + u32::from(solid) })
        });
        Some((name, icons.collect()))
    };
    (!address.is_empty()).then(read).flatten().unwrap_or_default()
}

/// The site's own best picture: square, and large enough not to blur.
fn from_page(hints: &Hints) -> Option<Found> {
    let (name, mut listed) = manifest_icons(&hints.manifest);
    listed.extend(hints.icons.iter().cloned());
    listed.extend(hints.plain.iter().filter(|hint| hint.size >= SMALLEST_ICON).cloned());
    listed.retain(|hint| parts(&hint.url).is_some());
    listed.sort_by_key(|hint| std::cmp::Reverse(hint.size));
    let art = listed.iter().take(5).find_map(|hint| {
        picture(&hint.url)
            .filter(|art| art.width() >= SMALLEST_ICON && art.width().abs_diff(art.height()) <= 4)
    })?;
    Some(Found { art, name })
}

/// No usable picture: the first letter on our own tile, in the color of the site's little icon.
fn lettered(name: &str, hints: &Hints) -> IconSet {
    let tint = hints.plain.iter().find_map(|hint| picture(&hint.url)).and_then(|small| strongest(&small));
    let color = tint.unwrap_or([10.0, 132.0, 255.0]);
    let letter = name.chars().find(|c| c.is_alphanumeric()).unwrap_or('•').to_uppercase().to_string();
    let drawn = |shade: [f32; 3]| draw_letter(&letter, shade).unwrap_or_else(|| RgbaImage::new(icon::SIDE, icon::SIDE));
    let base = icon::make(&drawn([255.0; 3]));
    let deep = color.map(|v| v * 0.82);
    IconSet {
        light: Look { fill: Fill { top: color, bottom: deep }, art: drawn([255.0; 3]) },
        dark: Look { fill: base.dark.fill, art: drawn(color) },
        tinted: base.tinted,
    }
}

fn strongest(small: &RgbaImage) -> Option<[f32; 3]> {
    let vivid = |pixel: &image::Rgba<u8>| {
        let (low, high) = (pixel.0[..3].iter().min()?, pixel.0[..3].iter().max()?);
        (pixel[3] > 200 && high - low > 70).then_some(())
    };
    let (mut sum, mut count) = ([0.0f32; 3], 0.0f32);
    for pixel in small.pixels().filter(|pixel| vivid(pixel).is_some()) {
        for (total, part) in sum.iter_mut().zip(pixel.0) {
            *total += f32::from(part);
        }
        count += 1.0;
    }
    (count > 8.0).then(|| sum.map(|total| total / count))
}

fn draw_letter(letter: &str, color: [f32; 3]) -> Option<RgbaImage> {
    let [r, g, b] = color.map(|v| v as u8);
    let png = mac::letter_png(letter, (r, g, b), icon::SIDE)?;
    Some(image::load_from_memory(&png).ok()?.to_rgba8())
}

fn png(art: &RgbaImage) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    let _ = art.write_to(&mut out, image::ImageFormat::Png);
    out.into_inner()
}

fn fill_json(fill: &Fill) -> Value {
    let color = |c: [f32; 3]| format!("srgb:{:.5},{:.5},{:.5},1.00000", c[0] / 255.0, c[1] / 255.0, c[2] / 255.0);
    json!({
        "linear-gradient": [color(fill.top), color(fill.bottom)],
        "orientation": { "start": { "x": 0.5, "y": 0 }, "stop": { "x": 0.5, "y": 1 } }
    })
}

/// Apple's layered icon format: one artwork and one background for each of light, dark and tinted.
fn icon_document(set: &IconSet) -> Value {
    json!({
        "fill-specializations": [
            { "value": fill_json(&set.light.fill) },
            { "appearance": "dark", "value": fill_json(&set.dark.fill) },
            { "appearance": "tinted", "value": fill_json(&set.tinted.fill) }
        ],
        "groups": [{
            "layers": [{
                "name": "art",
                "glass": false,
                "image-name-specializations": [
                    { "value": "light.png" },
                    { "appearance": "dark", "value": "dark.png" },
                    { "appearance": "tinted", "value": "tinted.png" }
                ]
            }],
            "shadow": { "kind": "none", "opacity": 0 },
            "specular": false,
            "translucency": { "enabled": false, "value": 0.5 }
        }],
        "supported-platforms": { "squares": ["macOS"] }
    })
}

fn ran(command: &mut Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn xcode() -> Option<&'static str> {
    ["/Applications/Xcode.app/Contents/Developer", "/Applications/Xcode-beta.app/Contents/Developer"]
        .into_iter()
        .find(|path| Path::new(path).join("usr/bin/actool").exists())
}

/// Writes the icon files. With Xcode the icon follows the Mac's light, dark and tinted looks; without it the app
/// gets the dark look as a plain .icns.
fn write_icon(set: &IconSet, resources: &Path, work: &Path) -> std::io::Result<bool> {
    let document = work.join("AppIcon.icon");
    std::fs::create_dir_all(document.join("Assets"))?;
    for (name, look) in [("light", &set.light), ("dark", &set.dark), ("tinted", &set.tinted)] {
        std::fs::write(document.join(format!("Assets/{name}.png")), png(&look.art))?;
    }
    std::fs::write(document.join("icon.json"), icon_document(set).to_string())?;
    if let Some(developer) = xcode() {
        let built = ran(Command::new(Path::new(developer).join("usr/bin/actool"))
            .env("DEVELOPER_DIR", developer)
            .arg("--compile")
            .arg(resources)
            .args(["--app-icon", "AppIcon", "--platform", "macosx"])
            .args(["--minimum-deployment-target", "14.0", "--output-partial-info-plist"])
            .arg(work.join("partial.plist"))
            .arg(&document));
        if built && resources.join("Assets.car").exists() {
            return Ok(true);
        }
    }
    let iconset = work.join("AppIcon.iconset");
    std::fs::create_dir_all(&iconset)?;
    let whole = icon::flattened(&set.dark, icon::SIDE, 0.098);
    for size in [16u32, 32, 128, 256, 512] {
        for (scale, suffix) in [(1, ""), (2, "@2x")] {
            let side = size * scale;
            let small = image::imageops::resize(&whole, side, side, image::imageops::FilterType::Lanczos3);
            std::fs::write(iconset.join(format!("icon_{size}x{size}{suffix}.png")), png(&small))?;
        }
    }
    let built = ran(Command::new("/usr/bin/iconutil")
        .args(["-c", "icns", "-o"])
        .arg(resources.join("AppIcon.icns"))
        .arg(&iconset));
    if built { Ok(false) } else { Err(std::io::Error::other("the icon wasn't built")) }
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn bundle_id(id: &str) -> String {
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    format!("{BUNDLE_PREFIX}{}", safe.trim_matches('-'))
}

fn info_plist(app: &MadeApp, browser: &str, adaptive: bool) -> String {
    let mut pairs = vec![
        ("CFBundleIdentifier", bundle_id(&app.id)),
        ("CFBundleName", app.name.clone()),
        ("CFBundleDisplayName", app.name.clone()),
        ("CFBundleExecutable", "launcher".to_owned()),
        ("CFBundlePackageType", "APPL".to_owned()),
        ("CFBundleShortVersionString", "1.0".to_owned()),
        ("CFBundleVersion", "1".to_owned()),
        ("CFBundleIconFile", "AppIcon".to_owned()),
        ("LSMinimumSystemVersion", "14.0".to_owned()),
        ("CubitAppID", app.id.clone()),
        ("CubitBundleID", browser.to_owned()),
    ];
    if adaptive {
        pairs.push(("CFBundleIconName", "AppIcon".to_owned()));
    }
    let body: String = pairs
        .iter()
        .map(|(key, value)| format!("<key>{key}</key><string>{}</string>\n", escaped(value)))
        .collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\n{body}<key>NSHighResolutionCapable</key><true/>\n</dict></plist>\n"
    )
}

fn file_name(name: &str) -> String {
    let safe: String = name.chars().map(|c| if matches!(c, '/' | ':' | '\0') { '-' } else { c }).collect();
    let safe = safe.trim().trim_start_matches('.').to_owned();
    if safe.is_empty() { "Web App".to_owned() } else { safe }
}

fn is_ours(app: &Path) -> bool {
    std::fs::read_to_string(app.join("Contents/Info.plist")).is_ok_and(|text| text.contains("CubitAppID"))
}

/// Where the app goes. An app somebody else made is never replaced.
fn place_for(folder: &Path, name: &str, id: &str) -> PathBuf {
    let ours = |path: &Path| {
        std::fs::read_to_string(path.join("Contents/Info.plist"))
            .is_ok_and(|text| text.contains(&format!("<string>{}</string>", escaped(id))))
    };
    let name = file_name(name);
    (1..)
        .map(|n| folder.join(if n == 1 { format!("{name}.app") } else { format!("{name} {n}.app") }))
        .find(|path| !path.exists() || ours(path))
        .unwrap_or_else(|| folder.join(format!("{name}.app")))
}

fn write_app(app: &MadeApp, set: &IconSet, launcher: &Path, browser: &str) -> std::io::Result<()> {
    let work = crate::mine_kit::temp_file("cubit-app", "work");
    let made = || -> std::io::Result<()> {
        let bundle = work.join("New.app");
        let (program, resources) = (bundle.join("Contents/MacOS"), bundle.join("Contents/Resources"));
        std::fs::create_dir_all(&program)?;
        std::fs::create_dir_all(&resources)?;
        std::fs::copy(launcher, program.join("launcher"))?;
        let adaptive = write_icon(set, &resources, &work)?;
        std::fs::write(bundle.join("Contents/Info.plist"), info_plist(app, browser, adaptive))?;
        if !ran(Command::new("/usr/bin/codesign").args(["--force", "--sign", "-"]).arg(&bundle)) {
            return Err(std::io::Error::other("the app wasn't signed"));
        }
        std::fs::create_dir_all(app.path.parent().unwrap_or(Path::new("/")))?;
        if app.path.exists() {
            if !is_ours(&app.path) {
                return Err(std::io::Error::other("another app has that name"));
            }
            std::fs::remove_dir_all(&app.path)?;
        }
        if !ran(Command::new("/usr/bin/ditto").arg(&bundle).arg(&app.path)) {
            return Err(std::io::Error::other("the app wasn't copied into place"));
        }
        Ok(())
    };
    let result = made();
    let _ = std::fs::remove_dir_all(&work);
    if result.is_ok() {
        ran(Command::new(
            "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
        )
        .arg("-f")
        .arg(&app.path));
    }
    result
}

fn dock(action: &str, app: &Path) -> String {
    Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", crate::mine_kit::asset!("apps/dock.js"), action])
        .arg(app)
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default()
}

fn refresh_dock() {
    ran(Command::new("/usr/bin/killall").arg("Dock"));
}

fn launcher() -> Option<PathBuf> {
    let contents = std::env::current_exe().ok()?.parent()?.parent()?.to_owned();
    Some(contents.join("Helpers/CubitAppLauncher")).filter(|path| path.is_file())
}

fn decoded(id: &str) -> String {
    url::form_urlencoded::parse(format!("id={id}").as_bytes())
        .next()
        .map(|(_, id)| id.into_owned())
        .unwrap_or_default()
}

enum Ask {
    Open(String),
    Close(String),
}

fn asked(url: &str) -> Option<Ask> {
    let (verb, id) = url.strip_prefix(SCHEME)?.split_once('/')?;
    let id = decoded(id);
    match verb {
        "open" => Some(Ask::Open(id)),
        "close" => Some(Ask::Close(id)),
        _ => None,
    }
}

fn shows(app: &MadeApp, url: &str) -> bool {
    let Some((host, path, _)) = parts(url) else {
        return false;
    };
    let (site, folder) = app.id.split_at(app.id.find('/').unwrap_or(app.id.len()));
    host == site && path.starts_with(folder)
}

fn window_of(state: &BrowserState, app: &MadeApp) -> Option<WindowId> {
    let showing = |exact: bool| {
        state
            .windows
            .values()
            .filter(|window| window.kind == WindowKind::LittleArdia && window.profile_id.as_str() == app.profile)
            .find(|window| {
                state.active_tab(window.id.as_str()).is_some_and(|tab| {
                    shows(app, &tab.url)
                        || (!exact && parts(&tab.url).is_some_and(|(host, _, _)| app.id.starts_with(&host)))
                })
            })
            .map(|window| window.id.clone())
    };
    showing(true).or_else(|| showing(false).filter(|_| !app.id.contains('/')))
}

struct Draft {
    site: Site,
    name: String,
    profile: ProfileId,
    window: WindowId,
    icons: IconSet,
    spaces: Vec<(String, String)>,
    again: bool,
}

impl AppCoordinator {
    pub(crate) fn mine_make_app(&self, tab: &TabId) {
        let state = self.store().snapshot();
        let Some(found) = state.tab(tab.as_str()).filter(|tab| !tab.profile_id.is_incognito()) else {
            return;
        };
        let Some(site) = site_of(found.pinned_url.as_deref().unwrap_or(&found.url)) else {
            return;
        };
        let before = made(self.config().data_dir.as_deref()).into_iter().find(|app| app.id == site.id);
        let window = found.window_id.clone();
        let profile = before
            .as_ref()
            .map(|app| ProfileId::new(app.profile.clone()))
            .filter(|profile| state.profiles.contains_key(profile))
            .unwrap_or_else(|| found.profile_id.clone());
        let spaces = state
            .profile_order
            .iter()
            .filter_map(|id| Some((id.as_str().to_owned(), state.profiles.get(id)?.name.clone())))
            .collect();
        self.mine_toast(window.clone(), &format!("Finding {}’s icon…", site.name), "sparkles");
        let read = self.evaluate_page_within(tab, crate::mine_kit::asset!("apps/hints.js"), Duration::from_secs(3));
        let me = self.weak();
        self.spawn(async move {
            let hints: Hints = read
                .await
                .and_then(crate::mine_kit::posted)
                .unwrap_or_default();
            let _ = crate::counted::thread_under("mine-apps", crate::counted::token(), move || {
                let found = from_app_store(&site).or_else(|| from_page(&hints));
                let name = before
                    .as_ref()
                    .map(|app| app.name.clone())
                    .or_else(|| site.bundle.map(|_| site.name.clone()))
                    .or_else(|| found.as_ref().and_then(|found| found.name.clone()))
                    .or_else(|| Some(short(&hints.name)).filter(|name| !name.is_empty() && name.len() < 30))
                    .unwrap_or_else(|| site.name.clone());
                let icons = found.map_or_else(|| lettered(&name, &hints), |found| icon::make(&found.art));
                let draft = Draft { site, name, profile, window, icons, spaces, again: before.is_some() };
                if let Some(me) = me.upgrade() {
                    me.post(move |me| me.mine_ask_about_app(draft));
                }
            });
        });
    }

    fn mine_ask_about_app(&self, draft: Draft) {
        let me = self.weak();
        let answer = move |draft: Draft, choice: mac::Choice| {
            let Some(me) = me.upgrade() else {
                return;
            };
            match choice {
                mac::Choice::Make { name, space } => {
                    let name = Some(name.trim().to_owned()).filter(|name| !name.is_empty());
                    let profile = draft.spaces.get(space).map(|(id, _)| ProfileId::new(id.clone()));
                    let draft = Draft {
                        name: name.unwrap_or(draft.name),
                        profile: profile.unwrap_or(draft.profile),
                        ..draft
                    };
                    me.mine_build_app(draft);
                }
                mac::Choice::Picture(path) => {
                    let Some(art) = std::fs::read(path)
                        .ok()
                        .and_then(|bytes| Some(image::load_from_memory(&bytes).ok()?.to_rgba8()))
                    else {
                        return;
                    };
                    me.post(move |me| {
                        me.mine_ask_about_app(Draft { icons: icon::make(&art), ..draft });
                    });
                }
                mac::Choice::Nothing => {}
            }
        };
        if self.config().background {
            let name = draft.name.clone();
            let space = draft.spaces.iter().position(|(id, _)| id == draft.profile.as_str()).unwrap_or(0);
            return answer(draft, mac::Choice::Make { name, space });
        }
        mac::ask(draft, answer);
    }

    fn mine_build_app(&self, draft: Draft) {
        let (Some(data_dir), Some(home)) = (self.config().data_dir.clone(), std::env::home_dir()) else {
            return;
        };
        let hidden = self.config().background;
        let folder = if hidden { data_dir.join("Applications") } else { home.join("Applications") };
        let app = MadeApp {
            path: place_for(&folder, &draft.name, &draft.site.id),
            id: draft.site.id.clone(),
            name: draft.name.clone(),
            url: draft.site.start.clone(),
            profile: draft.profile.as_str().to_owned(),
        };
        let old = made(Some(&data_dir)).into_iter().find(|old| old.id == app.id && old.path != app.path);
        let browser = mac::own_bundle_id();
        let me = self.weak();
        let _ = crate::counted::thread_under("mine-apps", crate::counted::token(), move || {
            let built = launcher()
                .ok_or_else(|| std::io::Error::other("the launcher is missing"))
                .and_then(|launcher| write_app(&app, &draft.icons, &launcher, &browser));
            let mut docked = String::new();
            if built.is_ok() {
                if let Some(old) = old.filter(|old| is_ours(&old.path)) {
                    if !hidden {
                        dock("remove", &old.path);
                    }
                    let _ = std::fs::remove_dir_all(&old.path);
                }
                if !hidden {
                    docked = dock("add", &app.path);
                    refresh_dock();
                }
            }
            let Some(me) = me.upgrade() else {
                return;
            };
            me.post(move |me| {
                let message = match &built {
                    Ok(()) => {
                        me.mine_app_made(&data_dir, &app, &draft.site.host);
                        let place = if docked.is_empty() { "your Applications folder" } else { "your Dock" };
                        format!("{} is in {place}", app.name)
                    }
                    Err(problem) => {
                        log::warn!("[apps] {} wasn't made: {problem}", app.id);
                        format!("{} couldn’t be made: {problem}", app.name)
                    }
                };
                me.mine_toast(draft.window.clone(), &message, "dock.rectangle");
            });
        });
    }

    fn mine_app_made(&self, data_dir: &Path, app: &MadeApp, host: &str) {
        let mut apps = made(Some(data_dir));
        apps.retain(|old| old.id != app.id);
        apps.push(app.clone());
        keep(data_dir, apps);
        let profile = ProfileId::new(app.profile.clone());
        let mut config = (*self.store().snapshot().air_traffic).clone();
        config.rules.retain(|rule| rule.id != crate::mine_app_window::app_rule_id(host));
        if let Some(config) = crate::mine_app_window::remembered(&config, host, &profile) {
            let _ = self.dispatch_action(Action::SetAirTraffic { config });
        }
        self.signal.emit(ardia_ui::host_data::HostTopics::SITE);
    }

    pub(crate) fn mine_made_apps(&self) -> Vec<(String, String)> {
        made(self.config().data_dir.as_deref()).into_iter().map(|app| (app.id, app.name)).collect()
    }

    pub(crate) fn mine_made_app_for(&self, tab: &TabId) -> Option<String> {
        let state = self.store().snapshot();
        let site = site_of(&state.tab(tab.as_str())?.url)?;
        made(self.config().data_dir.as_deref())
            .into_iter()
            .find(|app| app.id == site.id)
            .map(|app| app.name)
    }

    pub(crate) fn mine_remove_app(&self, id: &str) {
        let Some(data_dir) = self.config().data_dir.clone() else {
            return;
        };
        let mut apps = made(Some(&data_dir));
        let Some(at) = apps.iter().position(|app| app.id == id) else {
            return;
        };
        let gone = apps.remove(at);
        let host = gone.id.split('/').next().unwrap_or_default().to_owned();
        let shared = apps.iter().any(|app| app.id.split('/').next() == Some(host.as_str()));
        keep(&data_dir, apps);
        if !shared {
            let mut config = (*self.store().snapshot().air_traffic).clone();
            config.rules.retain(|rule| rule.id != crate::mine_app_window::app_rule_id(&host));
            let _ = self.dispatch_action(Action::SetAirTraffic { config });
        }
        mac::quit(&bundle_id(&gone.id));
        let hidden = self.config().background;
        let _ = crate::counted::thread_under("mine-apps", crate::counted::token(), move || {
            if !hidden && dock("remove", &gone.path) == "changed" {
                refresh_dock();
            }
            if is_ours(&gone.path) {
                let _ = crate::native_ui::move_to_trash(&gone.path.to_string_lossy());
            }
        });
    }

    /// A link from one of our launchers. Gives back the site's address when it has no window yet: opened as a link from
    /// another app, it follows the site's own rule into a small window in the right space.
    pub(crate) fn mine_app_link(&self, url: &str) -> Option<String> {
        let ask = asked(url)?;
        let (Ask::Open(id) | Ask::Close(id)) = &ask;
        let app = made(self.config().data_dir.as_deref()).into_iter().find(|app| app.id == *id)?;
        let window = window_of(&self.store().snapshot(), &app);
        match (ask, window) {
            (Ask::Open(_), None) => Some(app.url),
            (Ask::Open(_), Some(window)) => {
                let _ = self.dispatch_action(Action::FocusWindow { window: window.clone() });
                self.effect(ShellEffect::FocusWindow { window });
                None
            }
            (Ask::Close(_), window) => {
                if let Some(window) = window {
                    let _ = self.dispatch_action(Action::CloseWindow { window });
                }
                None
            }
        }
    }

    /// Keeps each app's Dock dot true: it runs while its window is open and quits when the window closes.
    pub(crate) fn mine_apps_follow(&self) {
        let apps = made(self.config().data_dir.as_deref());
        if apps.is_empty() {
            return;
        }
        let state = self.store().snapshot();
        let open: BTreeSet<String> = apps
            .iter()
            .filter(|app| window_of(&state, app).is_some())
            .map(|app| app.id.clone())
            .collect();
        let was = std::mem::replace(&mut *SEEN_OPEN.lock().unwrap(), open.clone());
        for id in was.difference(&open) {
            mac::quit(&bundle_id(id));
        }
        for app in apps.iter().filter(|app| open.contains(&app.id) && !was.contains(&app.id)) {
            if !mac::runs(&bundle_id(&app.id)) && app.path.exists() {
                let path = app.path.clone();
                let _ = crate::counted::thread_under("mine-apps", crate::counted::token(), move || {
                    ran(Command::new("/usr/bin/open").arg("-g").arg("-a").arg(path).args(["--args", "--quiet"]));
                });
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::{NSArray, NSData, NSPoint, NSRect, NSSize, NSString};

    use super::{Draft, icon, png};

    const FIRST_BUTTON: isize = 1000;
    const WIDTH: f64 = 260.0;

    pub enum Choice {
        Make { name: String, space: usize },
        Picture(String),
        Nothing,
    }

    fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
    }

    pub fn own_bundle_id() -> String {
        let own: Option<Retained<NSString>> = unsafe {
            let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
            msg_send![bundle, bundleIdentifier]
        };
        own.map_or_else(|| "com.ardia.browser".to_owned(), |id| id.to_string())
    }

    fn running(bundle: &str) -> Retained<NSArray<AnyObject>> {
        let bundle = NSString::from_str(bundle);
        unsafe {
            msg_send![class!(NSRunningApplication), runningApplicationsWithBundleIdentifier: &*bundle]
        }
    }

    pub fn runs(bundle: &str) -> bool {
        !running(bundle).is_empty()
    }

    pub fn quit(bundle: &str) {
        for app in running(bundle) {
            let _: bool = unsafe { msg_send![&*app, terminate] };
        }
    }

    /// One heavy rounded letter in the system font, as a PNG with a clear background.
    pub fn letter_png(letter: &str, (r, g, b): (u8, u8, u8), side: u32) -> Option<Vec<u8>> {
        unsafe {
            let size = f64::from(side);
            let plane: *const *mut u8 = std::ptr::null();
            let rep: *mut AnyObject = msg_send![class!(NSBitmapImageRep), alloc];
            let space = NSString::from_str("NSDeviceRGBColorSpace");
            let rep: Option<Retained<AnyObject>> = Retained::from_raw(msg_send![
                rep,
                initWithBitmapDataPlanes: plane.cast_mut(),
                pixelsWide: side as isize,
                pixelsHigh: side as isize,
                bitsPerSample: 8isize,
                samplesPerPixel: 4isize,
                hasAlpha: true,
                isPlanar: false,
                colorSpaceName: &*space,
                bytesPerRow: 0isize,
                bitsPerPixel: 0isize
            ]);
            let rep = rep?;
            let context: Option<Retained<AnyObject>> =
                msg_send![class!(NSGraphicsContext), graphicsContextWithBitmapImageRep: &*rep];
            let context = context?;
            let _: () = msg_send![class!(NSGraphicsContext), saveGraphicsState];
            let _: () = msg_send![class!(NSGraphicsContext), setCurrentContext: &*context];
            let font: Retained<AnyObject> =
                msg_send![class!(NSFont), systemFontOfSize: size * 0.8, weight: 0.56f64];
            let round = NSString::from_str("NSCTFontUIFontDesignRounded");
            let descriptor: Retained<AnyObject> = msg_send![&*font, fontDescriptor];
            let descriptor: Option<Retained<AnyObject>> =
                msg_send![&*descriptor, fontDescriptorWithDesign: &*round];
            let font = descriptor
                .and_then(|descriptor| -> Option<Retained<AnyObject>> {
                    msg_send![class!(NSFont), fontWithDescriptor: &*descriptor, size: size * 0.8]
                })
                .unwrap_or(font);
            let [red, green, blue] = [r, g, b].map(|part| f64::from(part) / 255.0);
            let color: Retained<AnyObject> =
                msg_send![class!(NSColor), colorWithSRGBRed: red, green: green, blue: blue, alpha: 1.0f64];
            let keys = [NSString::from_str("NSFont"), NSString::from_str("NSColor")];
            let attributes: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
            let _: () = msg_send![&*attributes, setObject: &*font, forKey: &*keys[0]];
            let _: () = msg_send![&*attributes, setObject: &*color, forKey: &*keys[1]];
            let text = NSString::from_str(letter);
            let drawn: NSSize = msg_send![&*text, sizeWithAttributes: &*attributes];
            let at = NSPoint::new((size - drawn.width) / 2.0, (size - drawn.height) / 2.0);
            let _: () = msg_send![&*text, drawAtPoint: at, withAttributes: &*attributes];
            let _: () = msg_send![class!(NSGraphicsContext), restoreGraphicsState];
            let options: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
            let data: Option<Retained<NSData>> =
                msg_send![&*rep, representationUsingType: 4usize, properties: &*options];
            data.map(|data| data.to_vec())
        }
    }

    fn dark_mode() -> bool {
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let look: Retained<AnyObject> = msg_send![app, effectiveAppearance];
            let name: Retained<NSString> = msg_send![&*look, name];
            name.to_string().contains("Dark")
        }
    }

    fn label(text: &str, frame: NSRect) -> Retained<AnyObject> {
        let text = NSString::from_str(text);
        unsafe {
            let label: Retained<AnyObject> = msg_send![class!(NSTextField), labelWithString: &*text];
            let _: () = msg_send![&*label, setFrame: frame];
            let _: () = msg_send![&*label, setAlignment: 2isize];
            label
        }
    }

    fn choose_picture() -> Option<String> {
        unsafe {
            let panel: Retained<AnyObject> = msg_send![class!(NSOpenPanel), openPanel];
            let kinds: Vec<Retained<NSString>> =
                ["png", "jpg", "jpeg", "webp"].iter().map(|kind| NSString::from_str(kind)).collect();
            let kinds = NSArray::from_retained_slice(&kinds);
            let _: () = msg_send![&*panel, setAllowedFileTypes: &*kinds];
            let answer: isize = msg_send![&*panel, runModal];
            if answer != 1 {
                return None;
            }
            let url: Option<Retained<AnyObject>> = msg_send![&*panel, URL];
            let path: Option<Retained<NSString>> = msg_send![&*url?, path];
            path.map(|path| path.to_string())
        }
    }

    pub fn ask(draft: Draft, answer: impl Fn(Draft, Choice) + 'static) {
        let look = if dark_mode() { &draft.icons.dark } else { &draft.icons.light };
        let picture = png(&icon::flattened(look, 512, 0.06));
        unsafe {
            let alert: Retained<AnyObject> = msg_send![class!(NSAlert), new];
            let title = NSString::from_str(if draft.again { "Update App" } else { "Make App" });
            let note = NSString::from_str("Opens in its own window, from the Dock or Spotlight.");
            let _: () = msg_send![&*alert, setMessageText: &*title];
            let _: () = msg_send![&*alert, setInformativeText: &*note];
            let data = NSData::with_bytes(&picture);
            let image: *mut AnyObject = msg_send![class!(NSImage), alloc];
            let image: Option<Retained<AnyObject>> =
                Retained::from_raw(msg_send![image, initWithData: &*data]);

            let form: *mut AnyObject = msg_send![class!(NSView), alloc];
            let form: Retained<AnyObject> =
                Retained::from_raw(msg_send![form, initWithFrame: rect(0.0, 0.0, WIDTH, 196.0)]).unwrap();
            if let Some(image) = &image {
                let _: () = msg_send![&*image, setSize: NSSize::new(116.0, 116.0)];
                let view: Retained<AnyObject> = msg_send![class!(NSImageView), imageViewWithImage: &**image];
                let _: () = msg_send![&*view, setFrame: rect((WIDTH - 116.0) / 2.0, 74.0, 116.0, 116.0)];
                let _: () = msg_send![&*form, addSubview: &*view];
            }
            let name = NSString::from_str(&draft.name);
            let field: Retained<AnyObject> = msg_send![class!(NSTextField), textFieldWithString: &*name];
            let _: () = msg_send![&*field, setFrame: rect(58.0, 36.0, WIDTH - 58.0, 24.0)];
            let _: () = msg_send![&*form, addSubview: &*label("Name", rect(0.0, 39.0, 50.0, 17.0))];
            let _: () = msg_send![&*form, addSubview: &*field];
            let menu: *mut AnyObject = msg_send![class!(NSPopUpButton), alloc];
            let menu: Retained<AnyObject> = Retained::from_raw(
                msg_send![menu, initWithFrame: rect(55.0, 2.0, WIDTH - 52.0, 26.0), pullsDown: false],
            )
            .unwrap();
            for (_, space) in &draft.spaces {
                let space = NSString::from_str(space);
                let _: () = msg_send![&*menu, addItemWithTitle: &*space];
            }
            let at = draft.spaces.iter().position(|(id, _)| id == draft.profile.as_str()).unwrap_or(0);
            let _: () = msg_send![&*menu, selectItemAtIndex: at as isize];
            let _: () = msg_send![&*form, addSubview: &*label("Space", rect(0.0, 7.0, 50.0, 17.0))];
            let _: () = msg_send![&*form, addSubview: &*menu];
            let _: () = msg_send![&*alert, setAccessoryView: &*form];
            for title in [if draft.again { "Update" } else { "Add to Dock" }, "Cancel", "Choose Icon…"] {
                let title = NSString::from_str(title);
                let _: *mut AnyObject = msg_send![&*alert, addButtonWithTitle: &*title];
            }
            let sheet: *mut AnyObject = msg_send![&*alert, window];
            let _: () = msg_send![sheet, setInitialFirstResponder: &*field];

            let draft = std::cell::RefCell::new(Some(draft));
            let carried = crate::counted::carried();
            let finish = move |response: isize| {
                let Some(draft) = draft.borrow_mut().take() else {
                    return;
                };
                let typed: Retained<NSString> = msg_send![&*field, stringValue];
                let space: isize = msg_send![&*menu, indexOfSelectedItem];
                match response - FIRST_BUTTON {
                    0 => answer(draft, Choice::Make { name: typed.to_string(), space: space.max(0) as usize }),
                    2 => {
                        let draft = Draft { name: typed.to_string(), ..draft };
                        let picked = choose_picture();
                        answer(draft, picked.map_or(Choice::Nothing, Choice::Picture));
                    }
                    _ => answer(draft, Choice::Nothing),
                }
            };
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let parent: Option<Retained<AnyObject>> = msg_send![app, mainWindow];
            match parent {
                Some(parent) => {
                    let block = RcBlock::new(move |response: isize| {
                        let _counting = carried.enter();
                        finish(response);
                    });
                    let _: () =
                        msg_send![&*alert, beginSheetModalForWindow: &*parent, completionHandler: &*block];
                }
                None => finish(msg_send![&*alert, runModal]),
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::Draft;

    pub enum Choice {
        Make { name: String, space: usize },
        Picture(String),
        Nothing,
    }

    pub fn own_bundle_id() -> String {
        String::new()
    }
    pub fn runs(_: &str) -> bool {
        false
    }
    pub fn quit(_: &str) {}
    pub fn letter_png(_: &str, _: (u8, u8, u8), _: u32) -> Option<Vec<u8>> {
        None
    }
    pub fn ask(draft: Draft, answer: impl Fn(Draft, Choice) + 'static) {
        answer(draft, Choice::Nothing);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_an_app_is_named_and_started_for_its_site() {
        let docs = site_of("https://docs.google.com/document/d/abc/edit").unwrap();
        assert_eq!((docs.id.as_str(), docs.name.as_str()), ("docs.google.com/document", "Google Docs"));
        assert_eq!(docs.start, "https://docs.google.com/document/");
        let sheets = site_of("https://docs.google.com/spreadsheets/d/abc").unwrap();
        assert_ne!(docs.id, sheets.id);
        let plain = site_of("https://news.ycombinator.com/item?id=1").unwrap();
        assert_eq!(
            (plain.name.as_str(), plain.start.as_str()),
            ("Ycombinator", "https://news.ycombinator.com/")
        );
        assert!(site_of("file:///Users/k/a.pdf").is_none());
        assert!(site_of("ardia://library").is_none());
    }

    #[test]
    fn mine_only_a_sites_own_ios_app_gives_the_icon() {
        assert_eq!(owner("www.bbc.co.uk"), "bbc.co.uk");
        assert_eq!(owner("open.spotify.com"), "spotify.com");
        assert_eq!(owner("localhost"), "localhost");
        assert_eq!(search_word("open.spotify.com").as_deref(), Some("spotify"));
        assert_eq!(search_word("www.bbc.co.uk").as_deref(), Some("bbc"));
        for private in ["localhost", "192.168.1.4", "nas.local", "arch.tail1.ts.net", "stat.example.edu"] {
            assert_eq!(search_word(private), None, "{private}");
        }
        let app = |name: &str, seller: &str| json!({ "trackName": name, "sellerUrl": seller });
        assert!(belongs(&app("Spotify: Music", "https://www.spotify.com/"), "open.spotify.com", "spotify"));
        assert!(!belongs(&app("Spotify Widgets", "https://lookalike.app/"), "open.spotify.com", "spotify"));
        assert!(!belongs(&app("Car Thing", "https://www.spotify.com/"), "open.spotify.com", "spotify"));
        assert_eq!(short("Twitch: Live Streaming"), "Twitch");
    }

    #[test]
    fn mine_launcher_links_name_one_app() {
        assert!(matches!(asked("cubit-app://open/docs%2Egoogle%2Ecom%2Fdocument"), Some(Ask::Open(id)) if id == "docs.google.com/document"));
        assert!(matches!(asked("cubit-app://close/x%2Ecom"), Some(Ask::Close(id)) if id == "x.com"));
        assert!(asked("cubit-app://erase/x").is_none());
        assert!(asked("https://x.com/").is_none());
        let app = MadeApp {
            id: "docs.google.com/document".into(),
            name: "Google Docs".into(),
            url: String::new(),
            profile: "p".into(),
            path: PathBuf::new(),
        };
        assert!(shows(&app, "https://docs.google.com/document/d/1/edit"));
        assert!(!shows(&app, "https://docs.google.com/spreadsheets/d/1"));
    }

    #[test]
    fn mine_an_app_somebody_else_made_is_never_replaced() {
        let dir = crate::mine_kit::temp_file("cubit-apps", "dir");
        let other = dir.join("Spotify.app/Contents");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("Info.plist"), "<plist/>").unwrap();
        assert_eq!(place_for(&dir, "Spotify", "open.spotify.com"), dir.join("Spotify 2.app"));
        let app = MadeApp {
            id: "open.spotify.com".into(),
            name: "Spotify & Co".into(),
            url: String::new(),
            profile: "p".into(),
            path: dir.join("Mine.app"),
        };
        let plist = info_plist(&app, "com.ardia.browser", true);
        assert!(plist.contains("Spotify &amp; Co") && plist.contains("com.cubit.app.open-spotify-com"));
        std::fs::create_dir_all(dir.join("Mine.app/Contents")).unwrap();
        std::fs::write(dir.join("Mine.app/Contents/Info.plist"), plist).unwrap();
        assert_eq!(place_for(&dir, "Mine", "open.spotify.com"), dir.join("Mine.app"));
        assert_eq!(place_for(&dir, "Mine", "other.com"), dir.join("Mine 2.app"));
        assert_eq!(file_name("a/b:c"), "a-b-c");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_a_white_glyph_takes_its_background_color_on_the_dark_tile() {
        let blue = image::Rgba([88, 101, 242, 255]);
        let art = RgbaImage::from_fn(512, 512, |x, y| {
            if (160..352).contains(&x) && (160..352).contains(&y) { image::Rgba([255; 4]) } else { blue }
        });
        let set = icon::make(&art);
        let middle = set.dark.art.get_pixel(512, 512);
        assert!(middle[2] > 200 && middle[0] < 130 && middle[3] == 255, "{middle:?}");
        assert_eq!(set.dark.art.get_pixel(120, 512)[3], 0, "the blue around it is gone");
        assert_eq!(set.light.art.get_pixel(512, 512).0, [255; 4]);
    }
}
