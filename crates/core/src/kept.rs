//! What the store has of the state, as digests (2026-12-04): what to write is told by comparing
//! with them, item by item, without keeping the texts a second time.

use crate::store::{Dirty, Kind, ROWS, ROWS_MARK, RowChange, base};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// A text's digest.
pub fn digest(s: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

/// The digests of what is written.
#[derive(Default)]
pub struct Kept {
    fields: HashMap<&'static str, u64>,
    /// part → id → its place and digest.
    rows: HashMap<&'static str, HashMap<String, (f64, u64)>>,
}

impl Kept {
    /// From the rows the store has.
    pub fn seed(rows: Vec<(String, String, f64, String)>) -> Kept {
        let mut k = Kept::default();
        for (part, id, at, json) in rows {
            if let Some(r) = ROWS.iter().find(|r| r.0 == part) {
                let d = digest(&json);
                k.rows.entry(r.0).or_default().insert(id, (at, d));
            }
        }
        k
    }

    /// The field, when it is not what is written.
    pub fn field(&self, name: &'static str, json: String, out: &mut Dirty) {
        if self.fields.get(name) != Some(&digest(&json)) {
            out.fields.push((name, json));
        }
    }

    /// The items of `part` (in order, for a list) that are not what is written.
    pub fn rows(
        &self,
        part: &'static str,
        items: impl IntoIterator<Item = (String, String)>,
        out: &mut Dirty,
    ) {
        let none = HashMap::new();
        let had = self.rows.get(part).unwrap_or(&none);
        let list = ROWS.iter().any(|r| r.0 == part && r.3 == Kind::List);
        let items: Vec<(String, String)> = items.into_iter().collect();
        let mut here: HashSet<&str> = HashSet::with_capacity(items.len());
        let mut last = 0.0;
        for (i, (id, json)) in items.iter().enumerate() {
            if !here.insert(id) {
                continue;
            }
            let was = had.get(id).copied();
            let at = match was {
                _ if !list => 0.0,
                Some((at, _)) if at > last => at,
                // New, or moved: between the one before and the next one after that stays.
                _ => {
                    let next = (!had.is_empty())
                        .then(|| {
                            items[i + 1..]
                                .iter()
                                .filter_map(|(id, _)| had.get(id))
                                .map(|x| x.0)
                                .find(|at| *at > last)
                        })
                        .flatten();
                    next.map_or(last + 1.0, |n| (last + n) / 2.0)
                }
            };
            if list {
                last = at;
            }
            if was != Some((at, digest(json))) {
                out.rows.push(RowChange {
                    part,
                    id: id.clone(),
                    at,
                    json: Some(json.clone()),
                });
            }
        }
        for id in had.keys().filter(|id| !here.contains(id.as_str())) {
            out.rows.push(RowChange {
                part,
                id: id.clone(),
                at: 0.0,
                json: None,
            });
        }
    }

    /// A whole field given as its JSON value: the items of [`ROWS`] a row each, the rest the field.
    pub fn split(&self, name: &'static str, mut v: Value, out: &mut Dirty) {
        for (part, _, key, kind) in ROWS.iter().filter(|r| r.1 == name) {
            let x = match key.is_empty() {
                true => std::mem::take(&mut v),
                false => v
                    .as_object_mut()
                    .and_then(|o| o.remove(*key))
                    .unwrap_or_default(),
            };
            self.rows(part, items_of(x, *kind), out);
        }
        match ROWS.iter().any(|r| r.1 == name && r.2.is_empty()) {
            true => self.field(name, ROWS_MARK.into(), out),
            false => self.field(name, base(&v.to_string()), out),
        }
    }

    /// `d` is written now.
    pub fn written(&mut self, d: &Dirty) {
        for (k, v) in &d.fields {
            self.fields.insert(k, digest(v));
        }
        for r in &d.rows {
            let t = self.rows.entry(r.part).or_default();
            match &r.json {
                Some(j) => t.insert(r.id.clone(), (r.at, digest(j))),
                None => t.remove(&r.id),
            };
        }
    }
}

/// A map's entries, a list's items by their `id` (or `msg_id`); without one by `at` and how many
/// of that `at` came before, which stays the same when the oldest are dropped.
fn items_of(v: Value, kind: Kind) -> Vec<(String, String)> {
    match (v, kind) {
        (Value::Object(o), Kind::Map) => o.into_iter().map(|(k, v)| (k, v.to_string())).collect(),
        (Value::Array(a), Kind::List) => {
            let mut same: HashMap<String, usize> = HashMap::new();
            a.into_iter()
                .map(|v| {
                    let id = match v["id"].as_str().or(v["msg_id"].as_str()) {
                        Some(id) => id.to_string(),
                        None => {
                            let at = v["at"].to_string();
                            let n = same.entry(at.clone()).or_default();
                            *n += 1;
                            format!("{at}-{n}")
                        }
                    };
                    (id, v.to_string())
                })
                .collect()
        }
        _ => vec![],
    }
}
