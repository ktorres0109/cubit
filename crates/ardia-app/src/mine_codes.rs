//! mine: sign-in codes from Messages. When a text arrives while the page in front asks for a code, a toast offers to
//! fill it. Messages is read only then, only its newest texts, and nothing is filled without a click. Needs Full Disk
//! Access; without it the feature stays off.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::{Duration, SystemTime};

use ardia_state::windows::{Toast, ToastKind};
use ardia_state::{Action, TabId, WindowId};
use ardia_ui::popovers::toast::{DISK_ACCESS_ACTION, FILL_CODE_ACTION};

use crate::coordinator::AppCoordinator;
use crate::import_readers::sqlite::Snapshot;
use crate::mine_forget::site_of;

const CHECK_EVERY: Duration = Duration::from_secs(2);
/// How long after a text arrives the page may still be getting to its code field.
const WAIT_MS: i64 = 30_000;
const FRESH_MS: i64 = 3 * 60_000;
const TOAST_MS: i64 = 30_000;
const APPLE_EPOCH_MS: i64 = 978_307_200_000;
const WORDS: [&str; 9] = [
    "code", "passcode", "otp", "pin", "verification", "verify", "código", "codigo", "clave",
];

static STARTED: AtomicBool = AtomicBool::new(false);
static LOOKING: AtomicBool = AtomicBool::new(false);
static UNTIL: AtomicI64 = AtomicI64::new(0);
static OFFERED: Mutex<Option<Offer>> = Mutex::new(None);

#[derive(Clone)]
struct Offer {
    row: i64,
    tab: TabId,
    host: String,
    code: String,
}

#[derive(Debug, PartialEq)]
struct Found {
    row: i64,
    code: String,
}

fn database() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("CUBIT_TEST_MESSAGES") {
        return Some(path.into());
    }
    Some(PathBuf::from(std::env::var_os("HOME")?).join("Library/Messages/chat.db"))
}

/// New Messages keep the text only in `attributedBody`, an archive where it follows NSString as + length bytes.
fn archived_text(blob: &[u8]) -> Option<String> {
    let name = b"NSString";
    let after = blob.windows(name.len()).position(|w| w == name)? + name.len();
    let plus = after + blob.get(after..)?.iter().take(16).position(|b| *b == b'+')?;
    let (length, start) = match *blob.get(plus + 1)? {
        0x81 => {
            let bytes = blob.get(plus + 2..plus + 4)?;
            (usize::from(u16::from_le_bytes([bytes[0], bytes[1]])), plus + 4)
        }
        short if short < 0x80 => (usize::from(short), plus + 2),
        _ => return None,
    };
    let text = blob.get(start..start.checked_add(length)?)?;
    Some(String::from_utf8_lossy(text).into_owned())
}

/// The code in a text: 4 to 8 digits nearest to a word like "code". Prices, phone numbers and links don't count.
fn code_in(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let words: Vec<usize> = WORDS
        .iter()
        .flat_map(|word| {
            lower.match_indices(word).filter_map(|(at, _)| {
                let alone = !lower[..at].ends_with(char::is_alphanumeric)
                    && !lower[at + word.len()..].starts_with(char::is_alphanumeric);
                alone.then_some(at)
            })
        })
        .collect();
    let mut tokens: Vec<(usize, &str)> = Vec::new();
    let mut at = 0;
    for piece in lower.split_inclusive(char::is_whitespace) {
        let token = piece
            .trim()
            .trim_start_matches(['(', '[', '"', '\'', '“', '#', ':', '*'])
            .trim_end_matches(['.', ',', ')', ']', '"', '\'', '”', '!', ';', ':', '*', '?']);
        let token = token.rsplit_once([':', '=']).map_or(token, |(_, last)| last);
        tokens.push((at, token.strip_prefix("g-").unwrap_or(token)));
        at += piece.len();
    }
    let all_digits = |token: &str| !token.is_empty() && token.bytes().all(|b| b.is_ascii_digit());
    let half = |token: &str| token.len() == 3 && all_digits(token);
    let mut best: Option<(usize, String)> = None;
    for (index, (start, token)) in tokens.iter().enumerate() {
        let next = tokens.get(index + 1).map_or("", |(_, next)| next);
        let code = if all_digits(token) && (4..=8).contains(&token.len()) {
            (*token).to_owned()
        } else if let Some((a, b)) = token.split_once('-').filter(|(a, b)| half(a) && half(b)) {
            format!("{a}{b}")
        } else if half(token) && half(next) {
            format!("{token}{next}")
        } else {
            continue;
        };
        let distance = words.iter().map(|word| word.abs_diff(*start)).min()?;
        if best.as_ref().is_none_or(|(nearest, _)| distance < *nearest) {
            best = Some((distance, code));
        }
    }
    best.map(|(_, code)| code)
}

/// A text may end in "@example.com #123456", which ties its code to that site.
fn tied_to_other_site(text: &str, host: &str) -> bool {
    let tied = text.lines().rev().find_map(|line| {
        let (site, rest) = line.trim().strip_prefix('@')?.split_once(' ')?;
        rest.trim_start().starts_with('#').then(|| site.to_lowercase())
    });
    tied.is_some_and(|site| host != site && !host.ends_with(&format!(".{site}")))
}

fn newest_code(path: &Path, host: &str, now_ms: i64) -> Option<Found> {
    let db = Snapshot::live(path)
        .inspect_err(|problem| log::warn!("[codes] Messages can't be read: {problem}"))
        .ok()?;
    let mut found = None;
    let read = db.query(
        "SELECT ROWID AS row, text, attributedBody AS body, date FROM message WHERE is_from_me = 0 ORDER BY ROWID DESC LIMIT 10",
        |row| {
            let sent = row.int("date").unwrap_or(0) / 1_000_000 + APPLE_EPOCH_MS;
            if now_ms - sent > FRESH_MS {
                return true;
            }
            let text = row
                .text("text")
                .filter(|text| !text.trim().is_empty())
                .or_else(|| archived_text(&row.blob("body")?));
            found = text
                .filter(|text| !tied_to_other_site(text, host))
                .and_then(|text| code_in(&text))
                .zip(row.int("row"))
                .map(|(code, row)| Found { row, code });
            found.is_none()
        },
    );
    if let Err(problem) = read {
        log::warn!("[codes] Messages can't be read: {problem}");
    }
    found
}

fn first_ask(data_dir: &Path) -> bool {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(data_dir.join("mine-asked-disk-access.txt"))
        .is_ok()
}

fn script(code: &str) -> String {
    let code = serde_json::Value::from(code).to_string();
    crate::mine_kit::asset!("codes/fill.js").replacen("CODE", &code, 1)
}

fn changed_at(wal: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(wal).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl AppCoordinator {
    pub(crate) fn mine_watch_codes(&self) {
        if cfg!(test) || STARTED.swap(true, Ordering::Relaxed) {
            return;
        }
        // Trying to open it also lists Cubit under Full Disk Access in System Settings.
        let Some(path) = database().filter(|path| std::fs::File::open(path).is_ok()) else {
            log::info!("[codes] off: no access to Messages");
            return;
        };
        let me = self.weak();
        let token = crate::counted::token();
        let wal = PathBuf::from(format!("{}-wal", path.display()));
        log::info!("[codes] watching Messages");
        // shortcut: asks for the file's time every 2 s, because Messages keeps it open and folder events wait for a close.
        let started = crate::counted::thread_under("mine-codes", token.clone(), move || {
            let mut last = changed_at(&wal);
            loop {
                std::thread::sleep(CHECK_EVERY);
                let now = changed_at(&wal);
                if now == last {
                    continue;
                }
                last = now;
                let me = me.clone();
                crate::counted::main_queue::later_under(token.clone(), Duration::ZERO, move || {
                    if let Some(me) = me.upgrade() {
                        me.mine_look_for_code();
                    }
                });
            }
        });
        if let Err(problem) = started {
            log::warn!("[codes] off: {problem}");
        }
    }

    pub(crate) fn mine_ask_for_messages(&self, window: &WindowId, data_dir: &Path) -> bool {
        let denied = database()
            .and_then(|path| std::fs::File::open(path).err())
            .is_some_and(|problem| problem.kind() == std::io::ErrorKind::PermissionDenied);
        if !denied || !first_ask(data_dir) {
            return false;
        }
        let now = ardia_state::store::now_ms();
        self.dispatch_quietly(Action::PushToast {
            window: window.clone(),
            toast: Toast {
                id: now.max(0) as u64,
                kind: ToastKind::Info,
                message: "Turn on Full Disk Access to fill login codes from Messages".into(),
                action: Some(DISK_ACCESS_ACTION.into()),
                icon: Some("key".into()),
                created_at: now,
                expires_at: Some(now + TOAST_MS),
            },
        });
        true
    }

    fn mine_front_page(&self) -> Option<(WindowId, TabId, String)> {
        let state = self.store().snapshot();
        let window = self.command_window(&state)?;
        let tab = state.active_tab(window.as_str())?;
        Some((window, tab.id.clone(), site_of(&tab.url)?))
    }

    fn mine_look_for_code(&self) {
        UNTIL.store(ardia_state::store::now_ms() + WAIT_MS, Ordering::Relaxed);
        if LOOKING.swap(true, Ordering::Relaxed) {
            return;
        }
        let me = self.weak();
        self.spawn(async move {
            while ardia_state::store::now_ms() < UNTIL.load(Ordering::Relaxed) {
                let Some(app) = me.upgrade() else { break };
                if app.mine_offer_code().await {
                    break;
                }
                drop(app);
                crate::mine_speak::off_main(|| std::thread::sleep(CHECK_EVERY)).await;
            }
            LOOKING.store(false, Ordering::Relaxed);
        });
    }

    async fn mine_offer_code(&self) -> bool {
        let Some((window, tab, host)) = self.mine_front_page() else {
            return false;
        };
        let asks = self
            .evaluate_page_within(&tab, &script(""), Duration::from_secs(2))
            .await;
        log::debug!("[codes] a text arrived; the page in front answers {asks:?}");
        if asks.as_ref().and_then(|answer| answer.as_str()) != Some("asks") {
            return false;
        }
        let now = ardia_state::store::now_ms();
        let site = host.clone();
        let found = crate::mine_speak::off_main(move || newest_code(&database()?, &site, now))
            .await
            .flatten();
        log::debug!("[codes] fresh code in Messages: {}", found.is_some());
        let Some(Found { row, code }) = found else {
            return false;
        };
        {
            let mut offered = OFFERED.lock().unwrap();
            if offered.as_ref().is_some_and(|offer| offer.row == row) {
                return false;
            }
            *offered = Some(Offer {
                row,
                tab,
                host: host.clone(),
                code: code.clone(),
            });
        }
        self.dispatch_quietly(Action::PushToast {
            window,
            toast: Toast {
                id: now.max(0) as u64,
                kind: ToastKind::Info,
                message: format!("Code {code} for {host}?"),
                action: Some(format!("{FILL_CODE_ACTION}{row}")),
                icon: Some("key".into()),
                created_at: now,
                expires_at: Some(now + TOAST_MS),
            },
        });
        true
    }

    pub(crate) fn mine_code_toast_command(&self, command: &str) -> bool {
        if command == DISK_ACCESS_ACTION {
            crate::import_readers::open_full_disk_access_settings();
            return true;
        }
        let Some(row) = command.strip_prefix(FILL_CODE_ACTION) else {
            return false;
        };
        let offer = OFFERED.lock().unwrap().clone();
        let Some(offer) = offer.filter(|offer| offer.row.to_string() == row) else {
            return true;
        };
        let state = self.store().snapshot();
        let same_site = state
            .tab(offer.tab.as_str())
            .and_then(|tab| site_of(&tab.url))
            .is_some_and(|host| host == offer.host);
        if !same_site {
            return true;
        }
        let fill = self.evaluate_page_within(&offer.tab, &script(&offer.code), Duration::from_secs(2));
        self.spawn(async move {
            let answer = fill.await;
            if answer.as_ref().and_then(|answer| answer.as_str()) != Some("filled") {
                log::warn!("[codes] the page didn't take the code");
            }
        });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_a_code_is_found_and_other_numbers_are_not() {
        let code = |text: &str| code_in(text);
        assert_eq!(code("Your verification code is 482913. Reply STOP to 28849").as_deref(), Some("482913"));
        assert_eq!(code("G-120934 is your Google verification code.").as_deref(), Some("120934"));
        assert_eq!(code("381 942 is your Instagram code").as_deref(), Some("381942"));
        assert_eq!(code("WhatsApp code: 381-942").as_deref(), Some("381942"));
        assert_eq!(code("Tu código es 5521").as_deref(), Some("5521"));
        assert_eq!(code("code:771204").as_deref(), Some("771204"));
        assert_eq!(code("Dinner at 1930?"), None);
        assert_eq!(code("Use code SAVE20 for $1000 off"), None);
        assert_eq!(code("Lost your code? Call 1-800-555-1234"), None);
        assert_eq!(code("Shipping 4821 to you, unicode"), None);
    }

    #[test]
    fn mine_disk_access_is_asked_for_once() {
        let dir = tempfile::tempdir().unwrap();
        assert!(first_ask(dir.path()));
        assert!(!first_ask(dir.path()));
    }

    #[test]
    fn mine_a_code_tied_to_a_site_stays_there() {
        let text = "Your code is 123456\n\n@example.com #123456";
        assert!(!tied_to_other_site(text, "example.com"));
        assert!(!tied_to_other_site(text, "login.example.com"));
        assert!(tied_to_other_site(text, "notexample.com"));
        assert!(!tied_to_other_site("Your code is 123456", "any.com"));
    }

    #[test]
    fn mine_only_a_fresh_text_from_someone_else_gives_a_code() {
        let path = crate::mine_kit::temp_file("cubit-codes", "db");
        let now = 1_797_000_000_000_i64;
        let date = |ago_ms: i64| (now - ago_ms - APPLE_EPOCH_MS) * 1_000_000;
        let body = "Your login code is 665544";
        let mut blob = b"\x04\x0bstreamtyped\x84\x01NSString\x01\x94\x84\x01+".to_vec();
        blob.push(body.len() as u8);
        blob.extend_from_slice(body.as_bytes());
        blob.extend_from_slice(b"\x86\x84");
        let hex: String = blob.iter().map(|byte| format!("{byte:02x}")).collect();
        crate::import_readers::sqlite::write_database(
            &path,
            &format!(
                "CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, date INTEGER);
                 INSERT INTO message VALUES (1, 'code 111111', NULL, 0, {});
                 INSERT INTO message VALUES (2, NULL, x'{hex}', 0, {});
                 INSERT INTO message VALUES (3, 'code 222222', NULL, 1, {});
                 INSERT INTO message VALUES (4, 'see you soon', NULL, 0, {});",
                date(600_000),
                date(20_000),
                date(10_000),
                date(5_000),
            ),
        );
        let before = std::fs::read(&path).unwrap();
        let found = newest_code(&path, "example.com", now);
        assert_eq!(found, Some(Found { row: 2, code: "665544".into() }));
        assert_eq!(newest_code(&path, "example.com", now + FRESH_MS), None);
        assert_eq!(std::fs::read(&path).unwrap(), before, "Messages is only read");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mine_the_code_script_posts_its_answer() {
        let script = script("12\"34");
        assert!(script.starts_with(r#"const code = "12\"34";"#));
        assert!(crate::page_script::posts_its_result(&script));
        assert!(crate::page_script::posts_only_strings(&script));
    }
}
