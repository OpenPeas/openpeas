//! The automatic tier's book (C25; `auto.*`): the main switch, each project's own rules, and every
//! automatic decision for 30 days. The judging itself is `pocketpane_ledger::rules`; this keeps
//! what the person set and what happened.

use pocketpane_ledger::rules::{self, Decision, NewRule, Project, RuleKind, UserRule, Verdict};
use pocketpane_ledger::{Ms, iso};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// How long automatic decisions are kept.
pub const KEEP_MS: Ms = 30 * 24 * 3_600_000;
/// The most items one `auto.state` carries (newest first).
pub const MAX_SENT: usize = 300;

/// A rule the person added, kept with when.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedRule {
    /// Its id, `r_<n>`.
    pub id: String,
    /// Allow or refuse.
    pub kind: RuleKind,
    /// The class of command (`npm test`).
    pub pattern: String,
    /// When it was added.
    pub added_at: Ms,
}

/// One automatic decision.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Item {
    /// Its id, `a_<n>`.
    pub id: String,
    /// When.
    pub at: Ms,
    /// `allow` or `deny`.
    pub verdict: String,
    /// The task.
    pub task_id: String,
    /// Its name.
    pub task_name: String,
    /// Its project.
    pub project: String,
    /// The rule: `base.<name>` or the person's `r_<n>`.
    pub rule_id: String,
    /// The rule in words.
    pub rule_label: String,
    /// What ran or was refused: the command, or the tool and its file.
    pub command: String,
    /// A built-in rule decided: it cannot be undone.
    pub locked: bool,
    /// A file edit: the change itself, line by line; none for a file shown by name only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<Vec<pocketpane_protocol::sync::DiffLine>>,
}

/// The switch, the rules, the decisions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoBook {
    /// The automatic tier's main switch (on unless the person turned it off).
    #[serde(default = "yes")]
    pub enabled: bool,
    /// "Don't ask me about read-only commands": under "Ask me every time" a command that only looks goes without a
    /// card, on the log. On unless the person turned it off.
    #[serde(default = "yes")]
    pub read_only: bool,
    /// Project id → the person's rules there.
    #[serde(default)]
    pub rules: BTreeMap<String, Vec<SavedRule>>,
    /// The last 30 days' decisions, oldest first.
    #[serde(default)]
    pub items: Vec<Item>,
    /// The next id.
    #[serde(default)]
    pub next: u64,
}

fn yes() -> bool {
    true
}

impl Default for AutoBook {
    fn default() -> Self {
        AutoBook {
            enabled: true,
            read_only: true,
            rules: BTreeMap::new(),
            items: vec![],
            next: 0,
        }
    }
}

/// What the log shows for a request: the command, or the tool and its file.
pub fn describe(tool: &str, input: &Value) -> String {
    let s = |k: &str| input.get(k).and_then(Value::as_str);
    match tool {
        "Bash" => s("command").unwrap_or("").to_string(),
        _ => match s("file_path")
            .or_else(|| s("notebook_path"))
            .or_else(|| s("path"))
        {
            Some(f) => format!("{tool} {f}"),
            None => tool.to_string(),
        },
    }
}

/// A fixed rule in words (English; the phone shows its own words by `rule_id` when it has them).
pub fn base_label(rule: &str) -> &'static str {
    match rule {
        "base.reset_hard" => "git reset --hard always asks",
        "base.clean" => "git clean -f always asks",
        "base.sensitive" => "Touching keys, credentials or .env always asks",
        "base.write_outside" => "Writing outside the project always asks",
        "base.write_git" => "Writing inside .git always asks",
        "base.git_alias" => "git aliases given on the command line always ask",
        "base.read" => "Read the project",
        "base.delete_built" => "Build output the project makes again",
        "base.edit" => "Edit the project",
        "base.git_read" => "Look at git",
        "base.read_only" => "Only looks, changes nothing",
        "base.checks" => "The project's own tests and checks",
        "base.install_locked" => "Install from the lock file",
        "base.release" => "Releases, deploys and migrations always ask",
        "base.push" => "Pushes always ask",
        "base.network" => "The network always asks",
        "base.delete_file" => "Deleting files always asks",
        "base.permissions" => "Changing permissions and system settings always asks",
        "base.cloud" => "Cloud services always ask",
        "base.external" => "Messages and other outside actions always ask",
        "base.settings" => "Changing CI, hooks and settings always asks",
        // Regular auto lets through what is not on the always-ask list.
        "base.routine" => "Not on the always-ask list",
        "base.tool" => "Claude Code's own tool",
        "base.web" => "Looks at the web",
        "base.fetch" => "Downloads to this computer, sends nothing",
        _ => "Fixed rule",
    }
}

impl AutoBook {
    /// The person's rules for a project, for judging.
    pub fn user_rules(&self, project_id: &str) -> Vec<UserRule> {
        self.rules
            .get(project_id)
            .map(|v| {
                v.iter()
                    .map(|r| UserRule {
                        id: r.id.clone(),
                        kind: r.kind,
                        pattern: r.pattern.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn label(&self, rule: &str) -> String {
        match rule.strip_prefix("user:") {
            Some(id) => self
                .rules
                .values()
                .flatten()
                .find(|r| r.id == id)
                .map(|r| r.pattern.clone())
                .unwrap_or_else(|| id.to_string()),
            None => base_label(rule).to_string(),
        }
    }

    /// Records an automatic allow or refusal.
    #[allow(clippy::too_many_arguments)]
    pub fn record(
        &mut self,
        v: &Verdict,
        task_id: &str,
        task_name: &str,
        project: &str,
        command: String,
        diff: Option<Vec<pocketpane_protocol::sync::DiffLine>>,
        now: Ms,
    ) {
        if v.decision == Decision::Ask {
            return;
        }
        self.next += 1;
        let rule_id = v.rule.strip_prefix("user:").unwrap_or(&v.rule).to_string();
        let item = Item {
            id: format!("a_{}", self.next),
            at: now,
            verdict: if v.decision == Decision::Allow {
                "allow"
            } else {
                "deny"
            }
            .into(),
            task_id: task_id.into(),
            task_name: task_name.into(),
            project: project.into(),
            rule_label: self.label(&v.rule),
            rule_id,
            command,
            locked: v.locked,
            diff,
        };
        self.items.push(item);
        self.prune(now);
    }

    /// Forgets decisions older than 30 days.
    pub fn prune(&mut self, now: Ms) {
        self.items.retain(|i| i.at + KEEP_MS > now);
    }

    /// Adds a rule; `Err((outcome, rule))` when refused: `hits_baseline` (with the fixed rule it
    /// hits), `too_broad`, `failed`.
    pub fn add_rule(
        &mut self,
        project_id: &str,
        kind: &str,
        pattern: &str,
        p: &Project,
        now: Ms,
    ) -> Result<String, (&'static str, Option<String>)> {
        let pattern = pattern.trim();
        let kind = match kind {
            "allow" => RuleKind::Allow,
            "deny" => RuleKind::Deny,
            _ => return Err(("failed", None)),
        };
        match kind {
            RuleKind::Allow => match rules::check_new_allow(pattern, p) {
                NewRule::Ok => {}
                NewRule::HitsBaseline(r) => return Err(("hits_baseline", Some(r))),
                NewRule::TooBroad => return Err(("too_broad", None)),
            },
            // A refusal can be any one class of command.
            RuleKind::Deny => {
                if rules::key(pattern).as_deref() != Some(pattern) {
                    return Err(("too_broad", None));
                }
            }
        }
        let list = self.rules.entry(project_id.to_string()).or_default();
        if let Some(r) = list.iter().find(|r| r.pattern == pattern && r.kind == kind) {
            return Ok(r.id.clone());
        }
        // The same class can't be both: the new one replaces the other.
        list.retain(|r| r.pattern != pattern);
        self.next += 1;
        let id = format!("r_{}", self.next);
        list.push(SavedRule {
            id: id.clone(),
            kind,
            pattern: pattern.into(),
            added_at: now,
        });
        Ok(id)
    }

    /// Takes a rule away: `applied`, `locked` (a fixed rule), `failed` (no such rule).
    pub fn revoke(&mut self, rule_id: &str) -> &'static str {
        if rule_id.starts_with("base.") {
            return "locked";
        }
        let id = rule_id.strip_prefix("user:").unwrap_or(rule_id);
        let mut found = false;
        for list in self.rules.values_mut() {
            let before = list.len();
            list.retain(|r| r.id != id);
            found |= list.len() != before;
        }
        self.rules.retain(|_, v| !v.is_empty());
        if found { "applied" } else { "failed" }
    }

    /// `auto.state`: the switch, today's counts (`day_start` is today's start), the newest
    /// decisions, the person's rules.
    pub fn state(&self, day_start: Ms) -> Map<String, Value> {
        let today: Vec<&Item> = self.items.iter().filter(|i| i.at >= day_start).collect();
        let allowed = today.iter().filter(|i| i.verdict == "allow").count();
        let denied = today.len() - allowed;
        let items: Vec<Value> = self
            .items
            .iter()
            .rev()
            .take(MAX_SENT)
            .map(|i| {
                let mut v = json!({
                    "id": i.id, "at": iso(i.at), "verdict": i.verdict, "task_id": i.task_id,
                    "task_name": i.task_name, "project": i.project, "rule_id": i.rule_id,
                    "rule_label": i.rule_label, "command": i.command, "locked": i.locked,
                });
                if let Some(d) = &i.diff {
                    v["diff"] = json!(d);
                }
                v
            })
            .collect();
        let rules: Vec<Value> = self
            .rules
            .iter()
            .flat_map(|(project, list)| {
                list.iter().map(move |r| {
                    json!({
                        "id": r.id, "project_id": project, "added_at": iso(r.added_at),
                        "kind": if r.kind == RuleKind::Allow { "allow" } else { "deny" },
                        "pattern": r.pattern,
                    })
                })
            })
            .collect();
        let mut m = Map::new();
        m.insert("enabled".into(), json!(self.enabled));
        m.insert("read_only".into(), json!(self.read_only));
        m.insert(
            "today".into(),
            json!({ "allowed": allowed, "denied": denied }),
        );
        m.insert("items".into(), Value::Array(items));
        m.insert("rules".into(), Value::Array(rules));
        m
    }
}
