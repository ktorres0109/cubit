//! mine: the link rule that opens a made app's site in its own small window with no sidebar (see mine_apps.rs).

use ardia_state::air_traffic::{AirTrafficConfig, LinkCondition, OpenAs, Rule, Target};
use ardia_state::ids::RuleId;
use ardia_state::ProfileId;

pub fn app_rule_id(host: &str) -> RuleId {
    RuleId::new(format!("cubit-app-{host}"))
}

pub fn remembered(config: &AirTrafficConfig, host: &str, profile: &ProfileId) -> Option<AirTrafficConfig> {
    let id = app_rule_id(host);
    if config.rules.iter().any(|rule| rule.id == id) {
        return None;
    }
    let mut next = config.clone();
    next.add(Rule {
        id,
        enabled: true,
        from: None,
        when: LinkCondition::Site(host.to_owned()),
        target: Target {
            profile_id: Some(profile.clone()),
            open: OpenAs::LittleArdia,
            group_key: None,
        },
    })
    .ok()?;
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_an_app_window_site_gets_one_link_rule_to_a_little_window() {
        let profile = ProfileId::new("p1");
        let config = remembered(&AirTrafficConfig::default(), "notion.so", &profile).unwrap();
        assert_eq!(config.rules.len(), 1);
        let rule = &config.rules[0];
        assert_eq!(rule.when, LinkCondition::Site("notion.so".into()));
        assert_eq!(rule.target.open, OpenAs::LittleArdia);
        assert_eq!(rule.target.profile_id, Some(profile.clone()));
        assert!(remembered(&config, "notion.so", &profile).is_none(), "only once");
        assert_eq!(remembered(&config, "linear.app", &profile).unwrap().rules.len(), 2);
    }
}
