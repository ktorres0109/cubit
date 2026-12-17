use std::time::Duration;

use ardia_state::TabId;

use crate::coordinator::AppCoordinator;

const COPY: &str = r#"const copy = document.querySelector('[data-yt-extension="transcript-copier"] button');
if (copy) copy.click();
post("result", String(Boolean(copy)))"#;

impl AppCoordinator {
    pub(crate) fn mine_copy_transcript(&self, tab: &TabId) {
        let reply = self.evaluate_page_within(tab, COPY, Duration::from_secs(2));
        self.spawn(async move {
            if reply.await != Some(serde_json::Value::Bool(true)) {
                log::warn!("[transcript] the YouTube page has no Transcript button yet");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mine_the_transcript_script_is_never_refused() {
        assert!(crate::page_script::posts_its_result(super::COPY));
        assert!(crate::page_script::posts_only_strings(super::COPY));
    }
}
