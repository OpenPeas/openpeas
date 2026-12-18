//! The public API price list the usage page converts tokens with and the models a task can be
//! switched to, from one file: the website's `/prices/v1.json`, whose source is
//! `assets/mockups/website/prices/v1.json`. The app builds that same file in; the core downloads it
//! at start and daily, takes it only when it is newer and sound, and keeps it in the data folder
//! for the next start. Every model and every tier is written out one by one: the multipliers differ
//! by model, so nothing is derived from a rule.
//!
//! Source of the numbers: Anthropic's pricing page,
//! https://platform.claude.com/docs/en/about-claude/pricing ("Model pricing" and "Long context
//! pricing"). The plugin is not told which cache tier a write went to; measured, Claude Code
//! writes the main loop's cache for 1 hour and a subagent's for 5 minutes, so those are the tiers
//! used.

use serde::Deserialize;
use std::path::Path;
use std::sync::RwLock;

/// The file built into the app (the website's copy, not a second one).
pub const BUILT_IN: &str = include_str!("../../../assets/mockups/website/prices/v1.json");

/// The built-in file's `version` (`prices_version` until a newer file is downloaded).
pub const PRICES_VERSION: &str = "2026-11-12";

/// Where the file is downloaded from unless the core config says otherwise.
pub const DEFAULT_URL: &str = "https://openpeas.com/prices/v1.json";

/// USD per million tokens.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rates {
    /// Base input.
    pub input: f64,
    /// Output.
    pub output: f64,
    /// Cache hits and refreshes.
    pub cache_read: f64,
    /// 1-hour cache writes (the main loop's).
    pub cache_write: f64,
    /// 5-minute cache writes (a subagent's).
    pub cache_write_5m: f64,
}

/// One model's prices.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Price {
    /// The model id the API reports.
    pub model: &'static str,
    /// The name the pages show.
    pub label: &'static str,
    /// The prices.
    pub rates: Rates,
    /// A request whose prompt (input + cache reads + cache writes) is over the first number pays
    /// the second rates for the whole request (Haiku 5.5 over 100,000).
    pub long: Option<(u64, Rates)>,
}

/// One model to pick, as the file lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct Pick {
    /// The alias the phone sends (`sonnet`).
    pub alias: &'static str,
    /// The full name.
    pub model: &'static str,
    /// The effort it starts with.
    pub default_effort: Option<&'static str>,
    /// A short word about it, by language.
    pub tag: Option<serde_json::Value>,
}

/// A whole price file, read and checked.
#[derive(Debug, Clone, PartialEq)]
pub struct Table {
    /// The file's `version` (`prices_version`).
    pub version: &'static str,
    /// Every model, in the file's order.
    pub prices: Vec<Price>,
    /// The models to pick, in the file's order, the reference first.
    pub picks: Vec<Pick>,
}

#[derive(Deserialize)]
struct FileRates {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write_5m: f64,
    cache_write_1h: f64,
}

#[derive(Deserialize)]
struct FileLong {
    over_prompt_tokens: u64,
    usd_per_mtok: FileRates,
}

#[derive(Deserialize)]
struct FileModel {
    model: String,
    #[serde(default)]
    alias: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    pick: bool,
    #[serde(default)]
    default_effort: Option<String>,
    usd_per_mtok: FileRates,
    #[serde(default)]
    long: Option<FileLong>,
    #[serde(default)]
    tag: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct File {
    format: u32,
    version: String,
    models: Vec<FileModel>,
}

/// A table lives as long as the process; a new one comes at most once a day.
fn leak(s: String) -> &'static str {
    String::leak(s)
}

fn rates(r: &FileRates, model: &str) -> Result<Rates, String> {
    let all = [
        r.input,
        r.output,
        r.cache_read,
        r.cache_write_5m,
        r.cache_write_1h,
    ];
    if all.iter().any(|x| !x.is_finite() || *x <= 0.0) {
        return Err(format!("{model}: every price must be above zero"));
    }
    Ok(Rates {
        input: r.input,
        output: r.output,
        cache_read: r.cache_read,
        cache_write: r.cache_write_1h,
        cache_write_5m: r.cache_write_5m,
    })
}

/// Reads and checks a price file: format 1, a version, every price above zero, every model to
/// pick with an alias and a label, at least one to pick.
pub fn parse(text: &str) -> Result<Table, String> {
    let f: File = serde_json::from_str(text).map_err(|e| format!("not a price file: {e}"))?;
    if f.format != 1 {
        return Err(format!("format {} (only 1 is read)", f.format));
    }
    if f.version.trim().is_empty() {
        return Err("no version".into());
    }
    let mut prices = vec![];
    let mut picks = vec![];
    for m in f.models {
        let label = m.label.clone().filter(|l| !l.trim().is_empty());
        let base = rates(&m.usd_per_mtok, &m.model)?;
        let long = match &m.long {
            Some(l) => Some((l.over_prompt_tokens, rates(&l.usd_per_mtok, &m.model)?)),
            None => None,
        };
        if m.pick {
            let alias = m.alias.clone().filter(|a| !a.trim().is_empty());
            if alias.is_none() || label.is_none() {
                return Err(format!(
                    "{}: a model to pick needs an alias and a label",
                    m.model
                ));
            }
        }
        let model = leak(m.model.clone());
        if m.pick {
            picks.push(Pick {
                alias: leak(m.alias.clone().unwrap_or_default()),
                model,
                default_effort: m.default_effort.clone().map(leak),
                tag: m.tag.clone(),
            });
        }
        prices.push(Price {
            model,
            label: leak(label.unwrap_or_else(|| m.model.clone())),
            rates: base,
            long,
        });
    }
    if picks.is_empty() {
        return Err("no model to pick".into());
    }
    Ok(Table {
        version: leak(f.version),
        prices,
        picks,
    })
}

static CURRENT: RwLock<Option<&'static Table>> = RwLock::new(None);

fn built_in() -> &'static Table {
    static ONCE: std::sync::OnceLock<&'static Table> = std::sync::OnceLock::new();
    ONCE.get_or_init(|| Box::leak(Box::new(parse(BUILT_IN).expect("the built-in price file"))))
}

/// The list in use.
pub fn table() -> &'static Table {
    CURRENT
        .read()
        .ok()
        .and_then(|t| *t)
        .unwrap_or_else(built_in)
}

/// Every model in the list in use, in the file's order.
pub fn all() -> &'static [Price] {
    &table().prices
}

/// The `version` of the list in use (`prices_version`).
pub fn version() -> &'static str {
    table().version
}

fn install(t: Table) {
    let t: &'static Table = Box::leak(Box::new(t));
    if let Ok(mut c) = CURRENT.write() {
        *c = Some(t);
    }
}

/// Back to the built-in list (tests).
pub fn reset_to_built_in() {
    if let Ok(mut c) = CURRENT.write() {
        *c = None;
    }
}

/// The downloaded file's place in the data folder.
fn saved(dir: &Path) -> std::path::PathBuf {
    dir.join("prices.json")
}

/// Takes a downloaded file when it is sound and newer than the list in use, and keeps it in the
/// data folder for the next start. `Ok(true)`: the list changed (send the models again);
/// `Ok(false)`: sound but not newer, nothing changed; `Err`: refused, the list kept.
pub fn accept(text: &str, dir: &Path) -> Result<bool, String> {
    let t = parse(text)?;
    if t.version <= version() {
        return Ok(false);
    }
    let _ = std::fs::create_dir_all(dir);
    std::fs::write(saved(dir), text).map_err(|e| format!("keeping the price file: {e}"))?;
    install(t);
    Ok(true)
}

/// At start: the file downloaded before, when it is sound and newer than the built-in one.
pub fn load_saved(dir: &Path) {
    let Ok(text) = std::fs::read_to_string(saved(dir)) else {
        return;
    };
    match parse(&text) {
        Ok(t) if t.version > version() => install(t),
        Ok(_) => {}
        Err(e) => eprintln!("core: saved price file ignored: {e}"),
    }
}

/// Downloads the file: `https://…`, or `file://…` for a local test without rebuilding.
pub async fn fetch(url: &str) -> Result<String, String> {
    if let Some(path) = url.strip_prefix("file://") {
        // A small local file: read in place.
        return std::fs::read_to_string(path).map_err(|e| format!("{url}: {e}"));
    }
    let r = reqwest::Client::new()
        .get(url)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("{url}: HTTP {}", r.status()));
    }
    r.text().await.map_err(|e| format!("{url}: {e}"))
}

/// `rest` is what follows a known id in a reported one: nothing, a context tag (`[1m]`) or a
/// snapshot date (`-20251001`).
fn same_model(rest: &str) -> bool {
    if rest.is_empty() || rest.starts_with('[') {
        return true;
    }
    let Some(d) = rest.strip_prefix('-') else {
        return false;
    };
    let digits: String = d.chars().take_while(char::is_ascii_digit).collect();
    digits.len() == 8 && (d.len() == 8 || d[8..].starts_with('['))
}

/// The prices of the model the API reported (`claude-opus-5-5`, `claude-haiku-4-5-20251001`,
/// `claude-opus-5-5[1m]`, a Bedrock `anthropic.` or `us.anthropic.` prefix); `None` when the list
/// has no such model.
pub fn price_of(model: &str) -> Option<&'static Price> {
    let id = model.rsplit_once("anthropic.").map_or(model, |(_, id)| id);
    all()
        .iter()
        .filter(|p| id.strip_prefix(p.model).is_some_and(same_model))
        .max_by_key(|p| p.model.len())
}

/// The newest of a family by its alias (`sonnet`): for a run that was cut off before it said which
/// one it was.
pub fn of_family(alias: &str) -> Option<&'static Price> {
    all()
        .iter()
        .filter(|p| p.model.contains(alias))
        .max_by(|a, b| a.model.cmp(b.model))
}

/// The name the pages show for a model: the price list's `label` when it has the model, else a name
/// written from the id itself ([`name_from_id`]), so a model newer than the list still reads
/// 「Fable 5.3」 and not `claude-fable-5-3`.
pub fn label_of(model: &str) -> String {
    // Claude Code's own name first, when its list has this model.
    let claude = CLAUDE.read().ok().and_then(|l| {
        l.as_ref()?
            .iter()
            .find(|m| m.value != "default" && m.full() == model)
            .map(|m| m.display_name.clone())
    });
    claude.unwrap_or_else(|| {
        price_of(model).map_or_else(|| name_from_id(model), |p| p.label.to_string())
    })
}

/// A model's name written from its id, the same rule on the phone (`modelName.ts`) and the Mac
/// (`ModelName.swift`): the Bedrock prefix (`anthropic.`, `us.anthropic.`), a context tag (`[1m]`),
/// a snapshot date (`-20251001`) and a Bedrock version (`-v1:0`) are dropped, as [`price_of`]
/// reads them; then `claude-` goes, the words get a capital and the numbers a dot between them:
/// `claude-fable-5-3` → 「Fable 5.3」, `claude-3-5-sonnet-20241022` → 「Sonnet 3.5」. An id that
/// is not a Claude model's (a gateway's own name) is returned as it is.
pub fn name_from_id(model: &str) -> String {
    let id = model.rsplit_once("anthropic.").map_or(model, |(_, id)| id);
    let id = id.split('[').next().unwrap_or(id);
    let Some(rest) = id.strip_prefix("claude-") else {
        return model.to_string();
    };
    let mut parts: Vec<&str> = rest.split('-').collect();
    // `-v1:0`, then the 8-digit date.
    if parts.last().is_some_and(|p| {
        p.strip_prefix('v')
            .is_some_and(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == ':'))
    }) {
        parts.pop();
    }
    if parts
        .last()
        .is_some_and(|p| p.len() == 8 && p.chars().all(|c| c.is_ascii_digit()))
    {
        parts.pop();
    }
    let sound = !parts.is_empty()
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()));
    if !sound {
        return model.to_string();
    }
    let is_num = |p: &str| p.chars().all(|c| c.is_ascii_digit());
    let words: Vec<String> = parts
        .iter()
        .filter(|p| !is_num(p))
        .map(|p| {
            let mut c = p.chars();
            c.next()
                .map(|f| f.to_ascii_uppercase().to_string() + c.as_str())
                .unwrap_or_default()
        })
        .collect();
    let numbers: Vec<&str> = parts.iter().copied().filter(|p| is_num(p)).collect();
    if words.is_empty() {
        return model.to_string();
    }
    let mut name = words.join(" ");
    if !numbers.is_empty() {
        name.push(' ');
        name.push_str(&numbers.join("."));
    }
    name
}

/// What one request cost at list price, USD.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Cost {
    /// Input, output, cache reads, cache writes.
    pub by_kind: [f64; 4],
    /// The same tokens with cache reads and writes at the input price.
    pub no_cache: f64,
}

impl Cost {
    /// The four added up.
    pub fn usd(&self) -> f64 {
        self.by_kind.iter().sum()
    }
}

/// One request's tokens at `price`: a long prompt (Haiku 5.5 over 100,000) pays the higher rates
/// for all of it, output too ("Long context pricing"). `subagent`: its cache writes are the
/// 5-minute tier, the main loop's the 1-hour one.
pub fn cost(
    price: &Price,
    subagent: bool,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
) -> Cost {
    let prompt = input + cache_read + cache_write;
    let rates = match price.long {
        Some((over, long)) if prompt > over => long,
        _ => price.rates,
    };
    let m = |n: u64, per: f64| n as f64 * per / 1_000_000.0;
    Cost {
        by_kind: [
            m(input, rates.input),
            m(output, rates.output),
            m(cache_read, rates.cache_read),
            m(
                cache_write,
                if subagent {
                    rates.cache_write_5m
                } else {
                    rates.cache_write
                },
            ),
        ],
        no_cache: m(prompt, rates.input) + m(output, rates.output),
    }
}

/// One model the person's own Claude Code offers, as its model picker lists it (the Agent SDK's
/// `supportedModels`, read by [`crate::claude_models`]; a new model or a new name shows on the
/// phone as soon as the person's Claude Code has it, not with a CouchShip update).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ClaudeModel {
    /// What is passed to Claude Code: an alias (`opus`, `default`) or a full id.
    pub value: String,
    /// The full id the alias stands for now (`claude-opus-5-5`).
    #[serde(rename = "resolvedModel", default)]
    pub resolved_model: Option<String>,
    /// Claude Code's own name for it (`Opus 5.5`).
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// Under 「more models」 in Claude Code's picker (older versions): not offered on the phone.
    #[serde(default)]
    pub overflow: bool,
    /// It takes a thinking effort.
    #[serde(rename = "supportsEffort", default)]
    pub supports_effort: bool,
}

impl ClaudeModel {
    fn full(&self) -> String {
        self.resolved_model
            .clone()
            .unwrap_or_else(|| self.value.clone())
    }
    /// In the picker as Claude Code shows it at first: not `default` (the phones always name the
    /// model) and not the older ones folded away.
    fn shown(&self) -> bool {
        !self.overflow && self.value != "default"
    }
}

static CLAUDE: RwLock<Option<Vec<ClaudeModel>>> = RwLock::new(None);

/// The list read from Claude Code (`None`: not read, the price file's picks are used). True when
/// it is not the one in use before.
pub fn set_claude_models(list: Option<Vec<ClaudeModel>>) -> bool {
    let list = list.filter(|l| l.iter().any(ClaudeModel::shown));
    match CLAUDE.write() {
        Ok(mut c) if *c != list => {
            *c = list;
            true
        }
        _ => false,
    }
}

fn ratio(r: f64) -> f64 {
    let digits = 3 - (r.abs().log10().floor() as i32) - 1;
    let f = 10f64.powi(digits.max(0));
    (r * f).round() / f
}

/// The models a task can be switched to (`computer.models`): the person's own Claude Code's list
/// when it was read ([`set_claude_models`]), else the price file's `pick: true` models in its
/// order. The reference is the first; the price ratio is (input + output) over the first one's, at
/// the base rates, three significant figures (none for a model the price file does not have). The
/// default effort and the short word come from the price file's entry with the same alias.
pub fn picks() -> Vec<pocketpane_protocol::sync::ModelInfo> {
    claude_picks().unwrap_or_else(file_picks)
}

fn claude_picks() -> Option<Vec<pocketpane_protocol::sync::ModelInfo>> {
    let list = CLAUDE.read().ok()?.clone()?;
    let t = table();
    let base = |m: &str| price_of(m).map(|p| p.rates.input + p.rates.output);
    let shown: Vec<&ClaudeModel> = list.iter().filter(|m| m.shown()).collect();
    let reference = shown.first().and_then(|m| base(&m.full()));
    Some(
        shown
            .into_iter()
            .map(|m| {
                let model = m.full();
                let pick = t
                    .picks
                    .iter()
                    .find(|p| p.alias == m.value || p.model == model);
                pocketpane_protocol::sync::ModelInfo {
                    id: m.value.clone(),
                    price_ratio: reference.zip(base(&model)).map(|(r, b)| ratio(b / r)),
                    model,
                    label: m.display_name.clone(),
                    default_effort: pick
                        .and_then(|p| p.default_effort.map(String::from))
                        .or_else(|| m.supports_effort.then(|| "medium".into())),
                    tag: pick.and_then(|p| p.tag.clone()),
                }
            })
            .collect(),
    )
}

fn file_picks() -> Vec<pocketpane_protocol::sync::ModelInfo> {
    let t = table();
    let base = |m: &str| price_of(m).map(|p| p.rates.input + p.rates.output);
    let reference = t.picks.first().and_then(|p| base(p.model)).unwrap_or(1.0);
    t.picks
        .iter()
        .filter_map(|k| {
            let p = price_of(k.model)?;
            Some(pocketpane_protocol::sync::ModelInfo {
                id: k.alias.into(),
                model: k.model.into(),
                label: p.label.into(),
                price_ratio: Some(ratio((p.rates.input + p.rates.output) / reference)),
                default_effort: k.default_effort.map(String::from),
                tag: k.tag.clone(),
            })
        })
        .collect()
}

/// The full name for an alias from [`picks`] (or a full name given as it is); one only the price
/// file has is still taken (a phone that has not got the new list yet).
pub fn model_for(alias: &str) -> Option<pocketpane_protocol::sync::ModelInfo> {
    let is = |m: &pocketpane_protocol::sync::ModelInfo| m.id == alias || m.model == alias;
    picks()
        .into_iter()
        .find(is)
        .or_else(|| file_picks().into_iter().find(is))
}

/// The five thinking efforts.
pub const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
