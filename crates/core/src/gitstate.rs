//! Where a task's branch stands (C24): commits not in the main branch, files not committed, whether
//! it is in the main branch. Only facts git can tell; "merged" also needs the core to have seen the
//! branch ahead first (a fresh branch is in the main branch too), which the engine keeps.

use std::path::Path;
use std::process::Command;

/// What git says about one folder's branch.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GitState {
    /// The branch checked out; `None` on a detached head.
    pub branch: Option<String>,
    /// The repository's main branch: the remote's default, else `main`, else `master`.
    pub main_branch: Option<String>,
    /// Commits on the branch not in the main branch (0 on the main branch itself).
    pub commits: u32,
    /// Files those commits change.
    pub files: u32,
    /// The first of those files' paths, at most [`NAMES`] (the merge card shows what changed).
    pub file_names: Vec<String>,
    /// What each of those commits says (its first line), oldest first, merges left out, at most
    /// [`NAMES`]: the merge card's "What was done" (what was done is the point).
    pub subjects: Vec<String>,
    /// The folder is a separate copy of the project (a linked worktree, as Claude Code's desktop
    /// app makes for each task): its changes are not in the project folder yet.
    pub in_copy: bool,
    /// Files changed and not committed (tracked or not).
    pub uncommitted: u32,
    /// Those files, each as `git status` gives it with when it was last written and its size (at
    /// most [`DIRTY_MAX`]): what a new task found already changed in its folder is not its own (a
    /// task just opened in a main folder "15 files changed").
    pub dirty: Vec<String>,
    /// The branch's last commit, milliseconds since the epoch.
    pub committed_at: Option<u64>,
    /// The branch's last commit's id (the recap counts lines from the last one counted).
    pub tip: Option<String>,
    /// What the branch is counted against (the main branch, or a remote's copy further on).
    pub base: Option<String>,
    /// The branch's tip is in the main branch (true for a branch never ahead too).
    pub in_main: bool,
    /// The repository's latest GitHub release, `(tag, published ms)`, read with the logged-in `gh`;
    /// `None` without `gh`, not logged in, or no release: no release check.
    pub release: Option<(String, u64)>,
}

/// The latest GitHub release of the repository at `dir` with `gh release view` (cached 5 minutes
/// per repository, `gh` being a network call). `None` when `gh` is missing, not logged in, or the
/// repository has no release.
pub fn release_of(dir: &Path) -> Option<(String, u64)> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    type Release = Option<(String, u64)>;
    type Cache = Option<HashMap<String, (std::time::Instant, Release)>>;
    static CACHE: Mutex<Cache> = Mutex::new(None);
    let root = match git_dirs(dir) {
        Some((_, common)) => common.to_string_lossy().into_owned(),
        None => git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?,
    };
    if let Some((at, v)) = CACHE
        .lock()
        .ok()?
        .get_or_insert_with(HashMap::new)
        .get(&root)
        && at.elapsed() < std::time::Duration::from_secs(300)
    {
        return v.clone();
    }
    let out = Command::new("gh")
        .args(["release", "view", "--json", "tagName,publishedAt"])
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok();
    let v = out.filter(|o| o.status.success()).and_then(|o| {
        let j: serde_json::Value = serde_json::from_slice(&o.stdout).ok()?;
        let tag = j["tagName"].as_str()?.to_string();
        let at = pocketpane_ledger::parse_iso(j["publishedAt"].as_str()?)?;
        Some((tag, at))
    });
    CACHE
        .lock()
        .ok()?
        .get_or_insert_with(HashMap::new)
        .insert(root, (std::time::Instant::now(), v.clone()));
    v
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        // Paths as they are: by default git writes non-ASCII names as "\346\226\271…" (a writing
        // project's Chinese file names showed up like that on the card).
        .args(["-c", "core.quotePath=false"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn exists(dir: &Path, branch: &str) -> bool {
    git(
        dir,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_some()
}

/// The main branch: the remote's default branch when it is set and exists here, else `main`,
/// else `master`.
pub fn main_branch(dir: &Path) -> Option<String> {
    if let Some(r) = git(
        dir,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    ) {
        let name = r.strip_prefix("origin/").unwrap_or(&r).to_string();
        if exists(dir, &name) {
            return Some(name);
        }
    }
    ["main", "master"]
        .into_iter()
        .find(|b| exists(dir, b))
        .map(String::from)
}

/// What to count a branch against: the main branch, or a remote's copy of it when that is further
/// on (a local `main` three weeks behind `upstream/main` made every branch look 1,000+ commits
/// ahead and raised a "ready to merge" card for work long merged).
fn compare_with(dir: &Path, main: &str) -> String {
    let mut best = main.to_string();
    let remotes = git(dir, &["remote"]).unwrap_or_default();
    for r in remotes.lines().map(str::trim).filter(|r| !r.is_empty()) {
        let rr = format!("refs/remotes/{r}/{main}");
        if git(dir, &["rev-parse", "--verify", "--quiet", &rr]).is_none() {
            continue;
        }
        if git(dir, &["merge-base", "--is-ancestor", &best, &rr]).is_some()
            && git(dir, &["merge-base", "--is-ancestor", &rr, &best]).is_none()
        {
            best = rr;
        }
    }
    best
}

/// How many changed files' paths a [`GitState`] keeps.
pub const NAMES: usize = 20;

/// Reads `dir`'s branch. `Err("not_git")` outside a repository.
pub fn read(dir: &Path) -> Result<GitState, String> {
    // Not known yet: read again once made, nothing kept from now.
    if settling(dir) {
        return Err("settling".into());
    }
    git(dir, &["rev-parse", "--show-toplevel"]).ok_or("not_git")?;
    let branch = git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD");
    let main = main_branch(dir);
    let dirty = dirty(dir);
    let uncommitted = dirty.len() as u32;
    // A linked worktree has its own git dir apart from the shared one.
    let in_copy = match (
        git(dir, &["rev-parse", "--path-format=absolute", "--git-dir"]),
        git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        ),
    ) {
        (Some(own), Some(common)) => own != common,
        _ => false,
    };
    let mut st = GitState {
        branch: branch.clone(),
        main_branch: main.clone(),
        uncommitted,
        dirty,
        in_copy,
        ..GitState::default()
    };
    st.release = release_of(dir);
    let (Some(b), Some(m)) = (branch, main) else {
        return Ok(st);
    };
    if b == m {
        st.in_main = true;
        return Ok(st);
    }
    ahead(dir, &mut st, &m, "HEAD");
    Ok(st)
}

/// Commits, files and times of `tip` against the main branch `m`, into `st`.
fn ahead(dir: &Path, st: &mut GitState, m: &str, tip: &str) {
    let m = compare_with(dir, m);
    let range = format!("{m}..{tip}");
    st.commits = git(dir, &["rev-list", "--count", &range])
        .and_then(|n| n.parse().ok())
        .unwrap_or(0);
    if st.commits > 0 {
        let three = format!("{m}...{tip}");
        let names: Vec<String> = git(dir, &["diff", "--name-only", &three])
            .map(|s| {
                s.lines()
                    .filter(|l| !l.is_empty())
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        st.files = names.len() as u32;
        st.file_names = names.into_iter().take(NAMES).collect();
        st.subjects = git(
            dir,
            &["log", "--reverse", "--no-merges", "--format=%s", &range],
        )
        .map(|s| {
            let mut out: Vec<String> = vec![];
            for l in s.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if !out.iter().any(|x| x == l) {
                    out.push(l.to_string());
                }
            }
            out
        })
        .unwrap_or_default()
        .into_iter()
        .take(NAMES)
        .collect();
    }
    let last = git(dir, &["log", "-1", "--format=%ct %H", tip]).unwrap_or_default();
    let mut last = last.split_whitespace();
    st.committed_at = last
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .map(|s| s * 1000);
    st.tip = last.next().map(String::from);
    st.base = Some(m.clone());
    st.in_main = git(dir, &["merge-base", "--is-ancestor", tip, &m]).is_some();
}

/// What the branch's own new commits changed, file by file: `(path, lines added, lines removed)`,
/// from the commits after `from` up to `tip` on the branch's own line (`--first-parent`; what a
/// merge brought in from the main branch is not the task's work), merges left out; a binary file
/// counts no lines ("how many files and lines changed" from the projects' git records, never from the
/// conversations). `from` is the last commit counted, which must be in `tip`'s history (`None`
/// after a rebase or an amend: not counted rather than counted wrong), or, the first time, the main
/// branch the branch is counted against with `since` (seconds since the epoch): only commits made
/// since then (CouchShip's own start), not the branch's older work. A file in two commits is listed
/// twice. Lock files ([`LOCK_FILES`]) and files `.gitattributes` marks `linguist-generated` or
/// `-diff` are left out, file and lines (made by tools, not the task's work); a binary file (`-` in
/// `--numstat`) is a file with no lines.
pub fn new_lines(
    dir: &Path,
    from: &str,
    tip: &str,
    since: Option<u64>,
) -> Option<Vec<(String, u64, u64)>> {
    Some(
        new_commits(dir, from, tip, since)?
            .into_iter()
            .flat_map(|(_, rows)| rows)
            .collect(),
    )
}

/// A commit's files: `(path, added, removed)`.
pub type Rows = Vec<(String, u64, u64)>;

/// [`new_lines`] commit by commit, `(commit, rows)`, oldest first: the same commits are not counted
/// twice when another task's branch brings them in (a worktree moved onto another task's
/// branch counted its 382 files again).
pub fn new_commits(
    dir: &Path,
    from: &str,
    tip: &str,
    since: Option<u64>,
) -> Option<Vec<(String, Rows)>> {
    if since.is_none() && git(dir, &["merge-base", "--is-ancestor", from, tip]).is_none() {
        return None;
    }
    let range = format!("{from}..{tip}");
    let after = since.map(|s| format!("--since=@{s}"));
    let mut args = vec![
        "log",
        "--reverse",
        "--first-parent",
        "--no-merges",
        "--no-renames",
        "--numstat",
        "--format=%x01%H",
    ];
    if let Some(a) = &after {
        args.push(a);
    }
    args.push(&range);
    let out = git(dir, &args)?;
    let mut commits: Vec<(String, Rows)> = Vec::new();
    for l in out.lines() {
        if let Some(sha) = l.strip_prefix('\u{1}') {
            commits.push((sha.trim().to_string(), Vec::new()));
            continue;
        }
        let mut p = l.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (p.next(), p.next(), p.next()) else {
            continue;
        };
        if is_lock_file(path) {
            continue;
        }
        if let Some((_, rows)) = commits.last_mut() {
            rows.push((
                path.to_string(),
                a.parse().unwrap_or(0),
                r.parse().unwrap_or(0),
            ));
        }
    }
    let generated = generated_files(
        dir,
        commits
            .iter()
            .flat_map(|(_, rows)| rows.iter().map(|r| r.0.as_str())),
    );
    for (_, rows) in &mut commits {
        rows.retain(|(path, _, _)| !generated.contains(path));
    }
    Some(commits)
}

/// Lock files package managers write: their lines are not the task's work.
pub const LOCK_FILES: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "bun.lock",
    "Cargo.lock",
    "Podfile.lock",
    "Gemfile.lock",
    "composer.lock",
    "poetry.lock",
    "Pipfile.lock",
    "uv.lock",
    "pdm.lock",
    "go.sum",
    "mix.lock",
    "pubspec.lock",
    "Package.resolved",
    "flake.lock",
    "packages.lock.json",
    "gradle.lockfile",
    "deno.lock",
];

/// The file (any folder) is a package manager's lock file.
pub fn is_lock_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    LOCK_FILES.contains(&name)
}

/// The paths `.gitattributes` marks `linguist-generated` (set or true) or `-diff`, as the
/// working copy's attributes say.
fn generated_files<'a>(
    dir: &Path,
    paths: impl Iterator<Item = &'a str>,
) -> std::collections::HashSet<String> {
    let paths: std::collections::BTreeSet<&str> = paths.collect();
    let mut out = std::collections::HashSet::new();
    let all: Vec<&str> = paths.into_iter().collect();
    for chunk in all.chunks(200) {
        let mut args = vec!["check-attr", "-z", "linguist-generated", "diff", "--"];
        args.extend(chunk.iter().copied());
        let Some(s) = git(dir, &args) else { continue };
        // `path NUL attribute NUL value NUL`, again and again.
        let f: Vec<&str> = s.split('\0').collect();
        for t in f.chunks(3) {
            if let [path, attr, value] = t {
                let marked = match *attr {
                    "linguist-generated" => matches!(*value, "set" | "true"),
                    "diff" => *value == "unset",
                    _ => false,
                };
                if marked {
                    out.insert((*path).to_string());
                }
            }
        }
    }
    out
}

/// Reads `branch` of the repository at `dir`, which may have another branch checked out (the
/// project's folder standing in for a closed window's copy): where `branch` is checked out in a
/// worktree, that folder; checked out nowhere (its copy was cleaned up), the branch itself, with
/// nothing uncommitted and not in a copy. `None` is [`read`]. `Err("no_branch")` when there is
/// no such branch.
pub fn read_branch(dir: &Path, branch: Option<&str>) -> Result<GitState, String> {
    let st = read(dir)?;
    let Some(want) = branch else {
        return Ok(st);
    };
    if st.branch.as_deref() == Some(want) {
        return Ok(st);
    }
    let list = git(dir, &["worktree", "list", "--porcelain"]).unwrap_or_default();
    let mut path: Option<&str> = None;
    for line in list.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            path = Some(p);
        } else if line.strip_prefix("branch refs/heads/") == Some(want)
            && let Some(p) = path
            && Path::new(p).is_dir()
        {
            return read(Path::new(p));
        }
    }
    if !exists(dir, want) {
        return Err("no_branch".into());
    }
    let mut out = GitState {
        branch: Some(want.to_string()),
        main_branch: st.main_branch.clone(),
        release: st.release.clone(),
        ..GitState::default()
    };
    match st.main_branch.as_deref() {
        Some(m) if m == want => out.in_main = true,
        Some(m) => ahead(dir, &mut out, m, &format!("refs/heads/{want}")),
        None => {}
    }
    Ok(out)
}

/// [`read_branch`] for a task (2026-12-03). A closed task's copy is often deleted once its work is
/// merged, and its branch with it: the project's own folder `root` is read then. A branch no longer
/// there is merged when its last commit known (`tip`) is in the main branch; else `no_branch`: it
/// was given up.
pub fn read_task(
    dir: &Path,
    root: Option<&Path>,
    want: Option<&str>,
    tip: Option<&str>,
) -> Result<GitState, String> {
    let dir = match root {
        Some(r) if want.is_some() && !dir.is_dir() => r,
        _ => dir,
    };
    let r = read_branch(dir, want);
    if r.as_ref().err().map(String::as_str) != Some("no_branch") {
        return r;
    }
    let (Some(tip), Some(m)) = (tip, main_branch(dir)) else {
        return r;
    };
    let base = compare_with(dir, &m);
    if git(dir, &["merge-base", "--is-ancestor", tip, &base]).is_none() {
        return r;
    }
    Ok(GitState {
        branch: want.map(String::from),
        main_branch: Some(m),
        in_main: true,
        tip: Some(tip.into()),
        base: Some(base),
        committed_at: git(dir, &["log", "-1", "--format=%ct", tip])
            .and_then(|s| s.parse::<u64>().ok())
            .map(|s| s * 1000),
        release: release_of(dir),
        ..GitState::default()
    })
}

/// Reads the tasks' branches again and again without asking git for what cannot have changed
/// (2026-12-04: every task waiting to be merged and every open window, some two hundred, read every
/// 30 s with a dozen git runs each: one was always running, and starting them cost the system more
/// than git itself). What a branch's reading says comes from its refs; as long as the files git
/// keeps them in are the same, so is the answer, and only the files changed and not committed are
/// asked for, where a window is at work.
#[derive(Default)]
pub struct Reader {
    seen: std::collections::HashMap<String, Seen>,
    /// How many times git was really read (for the tests).
    pub whole: u64,
}

struct Seen {
    stamp: Vec<(std::path::PathBuf, Option<(std::time::SystemTime, u64)>)>,
    at: std::time::Instant,
    /// When the files not committed were last counted.
    counted: std::time::Instant,
    state: GitState,
}

/// A branch is read whole again after this long whatever its files say.
const READ_AGAIN: std::time::Duration = std::time::Duration::from_secs(3600);
/// With no window at work in it, a folder's files are counted again after this long.
const COUNT_AGAIN: std::time::Duration = std::time::Duration::from_secs(300);

impl Reader {
    /// [`read_task`], by the task's id; `at_work`: a window is busy in the folder.
    pub fn read(
        &mut self,
        task: &str,
        dir: &Path,
        root: Option<&Path>,
        want: Option<&str>,
        tip: Option<&str>,
        at_work: bool,
    ) -> Result<GitState, String> {
        let at = match root {
            Some(r) if want.is_some() && !dir.is_dir() => r,
            _ => dir,
        };
        let key = format!("{task}\n{}\n{}", at.display(), want.unwrap_or(""));
        let now = stamp(at, want);
        if let (Some(now), Some(had)) = (&now, self.seen.get_mut(&key))
            && &had.stamp == now
            && had.at.elapsed() < READ_AGAIN
        {
            if want.is_none() && (at_work || had.counted.elapsed() >= COUNT_AGAIN) && !settling(at)
            {
                had.state.dirty = dirty(at);
                had.state.uncommitted = had.state.dirty.len() as u32;
                had.counted = std::time::Instant::now();
            }
            let mut st = had.state.clone();
            st.release = release_of(at);
            return Ok(st);
        }
        self.whole += 1;
        let out = read_task(dir, root, want, tip);
        // The files as they were before reading: one written meanwhile is read again next time.
        match (&out, now) {
            (Ok(state), Some(stamp)) => {
                // Those of tasks long gone go too.
                if self.seen.len() > 2000 {
                    self.seen.retain(|_, s| s.at.elapsed() < READ_AGAIN);
                }
                let (state, at) = (state.clone(), std::time::Instant::now());
                self.seen.insert(
                    key,
                    Seen {
                        stamp,
                        at,
                        counted: at,
                        state,
                    },
                );
            }
            _ => {
                self.seen.remove(&key);
            }
        }
        out
    }
}

/// The folder is a worktree still being made (`git worktree add`, which `claude --worktree` and the
/// desktop app's new sessions run): nothing it says about changed files can be trusted yet, so it
/// is not read (a new task's page read "200 files changed" the moment it opened). While git checks
/// the files out, `git status` lists every file of the repository as deleted and those written so
/// far as new, thousands in a big project, and nothing a second later (measured 2026-12-07: 6,000
/// files, 1.2 s). Told without git, as git leaves it: the worktree's own git folder has `locked`
/// saying `initializing` and no `index` yet; before that, a folder under `.claude/worktrees/{name}`
/// without its `.git`, where git would answer for the project's folder.
pub fn settling(dir: &Path) -> bool {
    let parts: Vec<_> = dir.components().collect();
    let made = parts
        .windows(3)
        .position(|w| w[0].as_os_str() == ".claude" && w[1].as_os_str() == "worktrees")
        .map(|i| parts[..i + 3].iter().collect::<std::path::PathBuf>());
    if let Some(top) = &made
        && top.is_dir()
        && !top.join(".git").exists()
    {
        return true;
    }
    let Some((own, common)) = git_dirs(dir) else {
        return false;
    };
    let own = own.canonicalize().unwrap_or(own);
    if own == common {
        return false;
    }
    !own.join("index").exists()
        || std::fs::read_to_string(own.join("locked")).is_ok_and(|s| s.trim() == "initializing")
}

/// The folder's own git folder and the repository's, found without git (`.git` is a folder, or a
/// file saying where; the folder may be inside the checkout).
fn git_dirs(dir: &Path) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let dot = dir
        .ancestors()
        .map(|d| d.join(".git"))
        .find(|p| p.exists())?;
    if dot.is_dir() {
        return Some((dot.clone(), dot));
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let own = dot.parent()?.join(text.strip_prefix("gitdir:")?.trim());
    let common = match std::fs::read_to_string(own.join("commondir")) {
        Ok(c) => own.join(c.trim()),
        Err(_) => own.clone(),
    };
    Some((own, common.canonicalize().ok()?))
}

/// The files that say where a branch stands, and how each is now. `None`: cannot be told this way
/// (no repository, or refs kept otherwise), git is asked.
#[allow(clippy::type_complexity)]
fn stamp(
    dir: &Path,
    want: Option<&str>,
) -> Option<Vec<(std::path::PathBuf, Option<(std::time::SystemTime, u64)>)>> {
    let (own, common) = git_dirs(dir)?;
    if common.join("reftable").exists() {
        return None;
    }
    let mut files = vec![
        own.join("HEAD"),
        common.join("packed-refs"),
        common.join("config"),
        // A copy made or deleted: the branch may be checked out elsewhere now.
        common.join("worktrees"),
    ];
    let head = std::fs::read_to_string(own.join("HEAD")).ok()?;
    let here = head.trim().strip_prefix("ref: refs/heads/");
    let mut names = vec!["main", "master"];
    names.extend(here);
    names.extend(want);
    let origin = std::fs::read_to_string(common.join("refs/remotes/origin/HEAD")).ok();
    names.extend(
        origin
            .as_deref()
            .and_then(|h| h.trim().strip_prefix("ref: refs/remotes/origin/")),
    );
    files.extend(names.iter().map(|n| common.join("refs/heads").join(n)));
    for r in std::fs::read_dir(common.join("refs/remotes"))
        .into_iter()
        .flatten()
        .flatten()
    {
        files.push(r.path());
        files.push(r.path().join("HEAD"));
        files.extend(names.iter().map(|n| r.path().join(n)));
    }
    files.sort();
    files.dedup();
    Some(
        files
            .into_iter()
            .map(|f| {
                let m = std::fs::metadata(&f).ok();
                let m = m.and_then(|m| Some((m.modified().ok()?, m.len())));
                (f, m)
            })
            .collect(),
    )
}

/// A changed file's last write and size (`ms:bytes`), empty when it is not there: the same
/// mark again is the same change.
pub fn mark(dir: &Path, path: &str) -> String {
    std::fs::metadata(dir.join(path))
        .ok()
        .map(|m| {
            let at = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            format!("{at}:{}", m.len())
        })
        .unwrap_or_default()
}

/// The `path\tmark` of each [`GitState::dirty`] line (its `git status` letters left out).
pub fn path_marks<'a>(
    lines: impl Iterator<Item = &'a String>,
) -> std::collections::HashSet<String> {
    lines
        .filter_map(|l| {
            l.split_once('\t')
                .map(|(_, path_mark)| path_mark.to_string())
        })
        .collect()
}

/// How many changed files [`GitState::dirty`] lists; more are counted, not listed.
pub const DIRTY_MAX: usize = 2000;

/// Files changed and not committed (tracked or not), each as `status\tpath\tmark` (`git status
/// --porcelain`'s letters, the path, its [`mark`]): the same line again is the same change.
pub fn dirty(dir: &Path) -> Vec<String> {
    let Some(out) = git(dir, &["status", "--porcelain", "--untracked-files=all"]) else {
        return vec![];
    };
    let lines: Vec<&str> = out.lines().filter(|l| !l.trim().is_empty()).collect();
    let n = lines.len();
    let mut v: Vec<String> = lines
        .iter()
        .take(DIRTY_MAX)
        .map(|l| {
            // The output comes trimmed: the first line may have lost its leading space (" M x").
            let (st, rest) = l.split_at(l.len().min(2));
            // A name git quotes (spaces, Chinese: 「"\346\210\252\345\233\276/a b.txt"」) as
            // itself, as the changes list has it (the quoted one never matched it, nor its file).
            let path =
                crate::diffread::unquote(rest.trim_start().rsplit(" -> ").next().unwrap_or(""));
            let path = path.as_str();
            format!("{}\t{path}\t{}", st.trim(), mark(dir, path))
        })
        .collect();
    // Past the cap: placeholders keep the count right.
    v.extend((DIRTY_MAX..n).map(|i| format!("…{i}")));
    v
}

/// Where a folder's automatic-tier rules are kept (B8: a worktree shares its main repository's
/// rules): the main working tree of the repository (`--git-common-dir`'s parent), else the folder.
pub fn rules_root(dir: &Path) -> String {
    let fallback = || {
        dir.canonicalize()
            .unwrap_or_else(|_| dir.to_path_buf())
            .to_string_lossy()
            .into_owned()
    };
    match git(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    ) {
        Some(common) => {
            let p = Path::new(common.trim());
            match p.file_name().and_then(|n| n.to_str()) {
                Some(".git") => p
                    .parent()
                    .map(|x| x.to_string_lossy().into_owned())
                    .unwrap_or_else(fallback),
                _ => fallback(),
            }
        }
        None => fallback(),
    }
}
