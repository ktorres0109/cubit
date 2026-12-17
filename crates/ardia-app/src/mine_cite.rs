//! mine: Copy MLA Citation, a command-bar-only command (no button) that reads a page's citation tags.

use std::time::Duration;

use ardia_state::TabId;
use serde::Deserialize;

use crate::coordinator::AppCoordinator;

pub(crate) const READ: &str = r#"const meta = (name) => [...document.querySelectorAll(`meta[name="${name}"],meta[property="${name}"],meta[itemprop="${name}"]`)].map((m) => (m.content || "").trim()).filter(Boolean);
const people = (v) => [].concat(v || []).map((p) => (typeof p === "string" ? p : p && p.name)).filter(Boolean);
let ld = {};
for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
  try {
    const j = JSON.parse(s.textContent);
    const found = [].concat(j["@graph"] || j).find((i) => i && (i.headline || i.name) && (i.author || i.datePublished));
    if (found) { ld = found; break; }
  } catch (_) {}
}
const youtube = /(^|\.)youtube\.com$/.test(location.hostname) && location.pathname === "/watch";
const channel = document.querySelector('span[itemprop="author"] link[itemprop="name"]')?.getAttribute("content")
  || document.querySelector("ytd-video-owner-renderer #channel-name a, #owner #channel-name a")?.textContent?.trim() || "";
const cited = meta("citation_author");
const info = {
  title: meta("citation_title")[0] || ld.headline || (youtube ? document.querySelector("h1.ytd-watch-metadata")?.textContent?.trim() : "") || meta("og:title")[0] || document.title || "",
  authors: cited.length ? cited : people(ld.author).length ? people(ld.author) : meta("author").slice(0, 1),
  container: meta("citation_journal_title")[0] || meta("citation_conference_title")[0] || (meta("citation_arxiv_id").length || location.hostname.endsWith("arxiv.org") ? "arXiv" : "") || ld.isPartOf?.name || meta("og:site_name")[0] || "",
  publisher: meta("citation_publisher")[0] || ld.publisher?.name || "",
  volume: meta("citation_volume")[0] || "",
  issue: meta("citation_issue")[0] || "",
  first_page: meta("citation_firstpage")[0] || "",
  last_page: meta("citation_lastpage")[0] || "",
  date: meta("citation_publication_date")[0] || meta("citation_date")[0] || meta("citation_online_date")[0] || meta("uploadDate")[0] || meta("datePublished")[0] || ld.datePublished || meta("article:published_time")[0] || "",
  channel,
  youtube,
  scholarly: meta("citation_title").length > 0 || meta("citation_doi").length > 0,
  url: location.href,
};
post("result", JSON.stringify(info));"#;

#[derive(Debug, Default, Deserialize, serde::Serialize)]
#[serde(default)]
pub struct Source {
    pub title: String,
    pub authors: Vec<String>,
    pub container: String,
    pub publisher: String,
    pub volume: String,
    pub issue: String,
    pub first_page: String,
    pub last_page: String,
    pub date: String,
    pub channel: String,
    pub youtube: bool,
    pub scholarly: bool,
    pub url: String,
}

const MONTHS: [&str; 12] = [
    "Jan.", "Feb.", "Mar.", "Apr.", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec.",
];

pub fn mla_date(raw: &str) -> String {
    let parts: Vec<u32> = raw
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .take(3)
        .filter_map(|p| p.parse().ok())
        .collect();
    match parts.as_slice() {
        [year, month, day, ..]
            if (1..=12).contains(month) && (1..=31).contains(day) && *year > 999 =>
        {
            format!("{day} {} {year}", MONTHS[*month as usize - 1])
        }
        [year, month, ..] if (1..=12).contains(month) && *year > 999 => {
            format!("{} {year}", MONTHS[*month as usize - 1])
        }
        [year, ..] if *year > 999 => year.to_string(),
        _ => String::new(),
    }
}

fn split_name(name: &str) -> (String, String) {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some((last, first)) = name.split_once(',') {
        return (last.trim().to_owned(), first.trim().to_owned());
    }
    match name.rsplit_once(' ') {
        Some((first, last)) => (last.to_owned(), first.to_owned()),
        None => (name, String::new()),
    }
}

fn inverted(name: &str) -> String {
    match split_name(name) {
        (last, first) if first.is_empty() => last,
        (last, first) => format!("{last}, {first}"),
    }
}

fn natural(name: &str) -> String {
    match split_name(name) {
        (last, first) if first.is_empty() => last,
        (last, first) => format!("{first} {last}"),
    }
}

fn authors(names: &[String]) -> String {
    let names: Vec<&String> = names.iter().filter(|n| !n.trim().is_empty()).collect();
    match names.as_slice() {
        [] => String::new(),
        [one] => inverted(one),
        [one, two] => format!("{}, and {}", inverted(one), natural(two)),
        [one, ..] => format!("{}, et al", inverted(one)),
    }
}

fn bare_url(url: &str) -> String {
    let url = url.split('#').next().unwrap_or(url);
    let url = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    url.trim_end_matches('/').to_owned()
}

fn with_period(text: &str) -> String {
    let text = text.trim();
    if text.ends_with(['.', '?', '!']) {
        text.to_owned()
    } else {
        format!("{text}.")
    }
}

fn quoted_title(title: &str) -> String {
    format!("\u{201c}{}\u{201d}", with_period(title))
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub struct Citation {
    pub plain: String,
    pub html: String,
}

pub fn mla(source: &Source, accessed: &str) -> Citation {
    let mut lead = String::new();
    if !source.youtube {
        let names = authors(&source.authors);
        if !names.is_empty() {
            lead = format!("{} ", with_period(&names));
        }
    }
    let title = quoted_title(&source.title);
    let mut container = if source.youtube {
        "YouTube".to_owned()
    } else {
        source.container.trim().to_owned()
    };
    if container.eq_ignore_ascii_case(source.title.trim()) {
        container.clear();
    }
    let mut rest: Vec<String> = Vec::new();
    if source.youtube && !source.channel.trim().is_empty() {
        rest.push(format!("uploaded by {}", source.channel.trim()));
    }
    let publisher = source.publisher.trim();
    if !source.youtube && !publisher.is_empty() && !publisher.eq_ignore_ascii_case(&container) {
        rest.push(publisher.to_owned());
    }
    if !source.volume.trim().is_empty() {
        rest.push(format!("vol. {}", source.volume.trim()));
    }
    if !source.issue.trim().is_empty() {
        rest.push(format!("no. {}", source.issue.trim()));
    }
    let date = mla_date(&source.date);
    if !date.is_empty() {
        rest.push(date);
    }
    match (source.first_page.trim(), source.last_page.trim()) {
        ("", _) => {}
        (first, "") => rest.push(format!("p. {first}")),
        (first, last) => rest.push(format!("pp. {first}-{last}")),
    }
    rest.push(bare_url(&source.url));
    let tail = rest.join(", ");
    let accessed_part = if source.youtube || accessed.is_empty() {
        String::new()
    } else {
        format!(" Accessed {accessed}.")
    };
    let (plain_container, html_container) = if container.is_empty() {
        (String::new(), String::new())
    } else {
        (
            format!("{container}, "),
            format!("<i>{}</i>, ", escape(&container)),
        )
    };
    let plain = format!("{lead}{title} {plain_container}{tail}.{accessed_part}");
    let html = format!(
        "{}{} {html_container}{}.{}",
        escape(&lead),
        escape(&title),
        escape(&tail),
        escape(&accessed_part)
    );
    Citation { plain, html }
}

pub(crate) fn today() -> String {
    let mut now: libc::time_t = 0;
    let mut local: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe {
        libc::time(&mut now);
        !libc::localtime_r(&now, &mut local).is_null()
    };
    if !filled {
        return String::new();
    }
    mla_date(&format!(
        "{}-{}-{}",
        local.tm_year + 1900,
        local.tm_mon + 1,
        local.tm_mday
    ))
}

pub(crate) fn copy_citation(me: &AppCoordinator, citation: &Citation) {
    #[cfg(target_os = "macos")]
    {
        let _ = me;
        copy_rich(citation);
    }
    #[cfg(not(target_os = "macos"))]
    me.copy_text(citation.plain.clone());
}

#[cfg(target_os = "macos")]
fn copy_rich(citation: &Citation) {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    let html = format!("<meta charset=\"utf-8\"><span>{}</span>", citation.html);
    unsafe {
        let board: Option<Retained<AnyObject>> = msg_send![class!(NSPasteboard), generalPasteboard];
        let Some(board) = board else { return };
        let _: isize = msg_send![&*board, clearContents];
        let html = NSString::from_str(&html);
        let html_kind = NSString::from_str("public.html");
        let _: bool = msg_send![&*board, setString: &*html, forType: &*html_kind];
        let text = NSString::from_str(&citation.plain);
        let text_kind = NSString::from_str("public.utf8-plain-text");
        let _: bool = msg_send![&*board, setString: &*text, forType: &*text_kind];
    }
}

impl AppCoordinator {
    pub(crate) fn mine_copy_mla(&self, tab: &TabId) {
        let state = self.store().snapshot();
        let Some(window) = state.tab(tab.as_str()).map(|t| t.window_id.clone()) else {
            return;
        };
        let reply = self.evaluate_page_within(tab, READ, Duration::from_secs(3));
        let me = self.weak();
        self.spawn(async move {
            let Some(me) = me.upgrade() else {
                return;
            };
            let source = reply
                .await
                .and_then(crate::mine_kit::posted::<Source>)
                .filter(|source| !source.title.trim().is_empty());
            let Some(source) = source else {
                return me.mine_toast(window, "Couldn't read a citation here", "quote.opening");
            };
            let citation = mla(&source, &today());
            copy_citation(&me, &citation);
            me.mine_toast(window, "Copied MLA citation", "quote.opening");
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(authors: &[&str]) -> Source {
        Source {
            title: "Attention Is All You Need".into(),
            authors: authors.iter().map(|a| (*a).to_owned()).collect(),
            container: "arXiv".into(),
            date: "2017/06/12".into(),
            url: "https://arxiv.org/abs/1706.03762/".into(),
            ..Source::default()
        }
    }

    #[test]
    fn mine_mla_citations_follow_the_handbook() {
        assert!(crate::page_script::posts_its_result(READ));
        assert!(crate::page_script::posts_only_strings(READ));
        assert_eq!(mla_date("2017-06-12T10:00:00Z"), "12 June 2017");
        assert_eq!(mla_date("2020/9"), "Sept. 2020");
        assert_eq!(mla_date("1999"), "1999");
        assert_eq!(mla_date("soon"), "");

        let one = mla(&source(&["Vaswani, Ashish"]), "3 Dec. 2026");
        assert_eq!(
            one.plain,
            "Vaswani, Ashish. \u{201c}Attention Is All You Need.\u{201d} arXiv, 12 June 2017, arxiv.org/abs/1706.03762. Accessed 3 Dec. 2026."
        );
        assert!(one.html.contains("<i>arXiv</i>, "));

        let two = mla(&source(&["Ashish Vaswani", "Noam Shazeer"]), "");
        assert!(two.plain.starts_with("Vaswani, Ashish, and Noam Shazeer. "));
        assert!(!two.plain.contains("Accessed"));

        let many = mla(
            &source(&["Vaswani, Ashish", "Shazeer, Noam", "Parmar, Niki"]),
            "",
        );
        assert!(many.plain.starts_with("Vaswani, Ashish, et al. "));

        let video = mla(
            &Source {
                title: "How GPUs Work?".into(),
                channel: "Branch Education".into(),
                date: "2024-04-01".into(),
                youtube: true,
                url: "https://www.youtube.com/watch?v=abc".into(),
                ..Source::default()
            },
            "3 Dec. 2026",
        );
        assert_eq!(
            video.plain,
            "\u{201c}How GPUs Work?\u{201d} YouTube, uploaded by Branch Education, 1 Apr. 2024, www.youtube.com/watch?v=abc."
        );

        let journal = mla(
            &Source {
                title: "A & B".into(),
                authors: vec!["Ng, Andrew".into()],
                container: "Nature".into(),
                publisher: "Nature".into(),
                volume: "5".into(),
                issue: "2".into(),
                first_page: "10".into(),
                last_page: "20".into(),
                date: "2021".into(),
                url: "https://doi.org/x".into(),
                ..Source::default()
            },
            "",
        );
        assert_eq!(
            journal.plain,
            "Ng, Andrew. \u{201c}A & B.\u{201d} Nature, vol. 5, no. 2, 2021, pp. 10-20, doi.org/x."
        );
        assert!(journal.html.contains("A &amp; B"));
    }
}
