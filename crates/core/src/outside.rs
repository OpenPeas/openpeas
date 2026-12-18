//! Whether a task opened for someone else's matter, with no tap of the person's, touched anything
//! outside its project (L2, F16). Nothing is stopped: it only says whether the delivery waits for
//! the person ([`crate::ask_take::after_check`]).
//!
//! A command is read, not run, so not every path in it can be told. Told: absolute paths, `~`,
//! `~name`, `$HOME`, `${HOME}`, `..`, `cd` and `pushd` out of the project and what follows them,
//! links in the project that lead out, the same inside quotes, `$(…)`, options (`--file=…`, `-I/…`)
//! and here-documents. Not told: other variables, a path put together by a program, what a script
//! or program opens by itself, and commands that need no path (`git config --global`, `pbpaste`).

use std::path::{Component, Path, PathBuf};

/// Names kept for one task; past it one more says nothing new.
pub const KEPT: usize = 50;

/// Temporary folders and devices.
const TEMPS: [&str; 5] = [
    "/tmp",
    "/private/tmp",
    "/var/folders",
    "/private/var/folders",
    "/dev",
];

/// Programs and what comes with them.
const PROGRAMS: [&str; 23] = [
    "/bin",
    "/sbin",
    "/usr/bin",
    "/usr/sbin",
    "/usr/lib",
    "/usr/libexec",
    "/usr/share",
    "/usr/include",
    "/usr/local/bin",
    "/usr/local/lib",
    "/usr/local/opt",
    "/usr/local/Cellar",
    "/usr/local/share",
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/opt/homebrew/lib",
    "/opt/homebrew/opt",
    "/opt/homebrew/Cellar",
    "/opt/homebrew/share",
    "/System",
    "/Library/Developer",
    "/Library/Frameworks",
    "/Applications/Xcode.app",
];

/// The tools' own caches under the home folder. Only the caches: `~/.cargo/credentials.toml`,
/// `~/.m2/settings.xml`, `~/.npmrc` have keys in them.
const CACHES: [&str; 29] = [
    ".npm",
    ".nvm",
    ".bun/install",
    ".pnpm-store",
    "Library/pnpm",
    ".cargo/bin",
    ".cargo/registry",
    ".cargo/git",
    ".rustup",
    ".pyenv",
    ".local/bin",
    ".cache/pip",
    ".cache/uv",
    ".cache/yarn",
    ".cache/node",
    ".cache/go-build",
    ".cache/pre-commit",
    "go/pkg",
    ".gradle/caches",
    ".gradle/wrapper",
    ".m2/repository",
    ".cocoapods",
    "Library/Caches/pip",
    "Library/Caches/Homebrew",
    "Library/Caches/Yarn",
    "Library/Caches/CocoaPods",
    "Library/Caches/go-build",
    "Library/Caches/node-gyp",
    "Library/Developer/Xcode/DerivedData",
];

/// Where a task is.
#[derive(Debug, Clone)]
pub struct Place {
    /// Its project's folder, its own worktree.
    roots: Vec<PathBuf>,
    /// The folder its window is in now.
    cwd: PathBuf,
    /// The person's home folder.
    home: PathBuf,
    /// The window's session: what is kept under its own number is not outside.
    session: String,
}

/// A path written out, its `.` and `..` worked out without looking at the disk.
fn plain(p: &Path) -> PathBuf {
    let mut o = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                o.pop();
            }
            Component::CurDir => {}
            c => o.push(c),
        }
    }
    o
}

/// Where it really is: links followed as far as the path exists.
fn real(p: &Path) -> PathBuf {
    let mut rest = vec![];
    let mut at = p.to_path_buf();
    loop {
        if let Ok(r) = at.canonicalize() {
            return plain(&rest.iter().rev().fold(r, |r, x| r.join(x)));
        }
        let Some(last) = at.components().next_back() else {
            return plain(p);
        };
        rest.push(last.as_os_str().to_os_string());
        if !at.pop() {
            return plain(p);
        }
    }
}

fn there(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

impl Place {
    /// `roots`: the project's folder and the task's own.
    pub fn new(roots: &[PathBuf], cwd: &Path, home: &Path, session: &str) -> Place {
        let mut all: Vec<PathBuf> = vec![];
        for r in roots {
            for x in [plain(r), real(r)] {
                if x.components().count() > 1 && !all.contains(&x) {
                    all.push(x);
                }
            }
        }
        Place {
            roots: all,
            cwd: cwd.into(),
            home: plain(home),
            session: session.into(),
        }
    }

    fn fine(&self, p: &Path) -> bool {
        let home = real(&self.home);
        let under = |h: &Path| {
            let r = p.strip_prefix(h).ok()?;
            Some(CACHES.iter().any(|c| r.starts_with(c)))
        };
        self.roots.iter().any(|r| p.starts_with(r))
            || p.components().any(|c| {
                c.as_os_str() == "node_modules"
                    // Saved for the window under its own number (a long output, to be read in parts).
                    || (self.session.len() >= 32 && c.as_os_str() == self.session.as_str())
            })
            || under(&self.home)
                .or_else(|| under(&home))
                .unwrap_or_else(|| TEMPS.iter().chain(&PROGRAMS).any(|t| p.starts_with(t)))
    }

    /// The name for the person's eyes: `~` for their home folder, not too long.
    fn name(&self, p: &Path) -> String {
        let home = real(&self.home);
        let s = [&self.home, &home]
            .into_iter()
            .find_map(|h| p.strip_prefix(h).ok())
            .map_or_else(
                || p.to_string_lossy().into_owned(),
                |r| match r.to_string_lossy() {
                    r if r.is_empty() => "~".into(),
                    r => format!("~/{r}"),
                },
            );
        let s: String = s.chars().filter(|c| !c.is_control()).collect();
        if s.chars().count() > 120 {
            let end: Vec<char> = s.chars().rev().take(100).collect();
            return format!("…{}", end.into_iter().rev().collect::<String>());
        }
        s
    }

    /// A written path, `~` and `$HOME` worked out.
    fn full(&self, s: &str, cwd: &Path) -> PathBuf {
        for h in ["~", "$HOME", "${HOME}"] {
            match s.strip_prefix(h) {
                Some("") => return self.home.clone(),
                Some(r) if r.starts_with('/') => return self.home.join(r.trim_start_matches('/')),
                _ => {}
            }
        }
        if let Some(r) = s.strip_prefix('~')
            && let Some(people) = self.home.parent()
        {
            return people.join(r);
        }
        let s = ["$PWD", "${PWD}"]
            .iter()
            .find_map(|v| s.strip_prefix(v))
            .map_or(s, |r| r.trim_start_matches('/'));
        cwd.join(s)
    }

    /// The path, when it is one and outside. Asked of a path there, or one whose folder is there: a
    /// web address' `/v1/people` is no path.
    fn out(&self, s: &str, cwd: &Path) -> Option<String> {
        let s = s.trim_end_matches(',').trim();
        if s.is_empty() || s.len() > 4096 || s.contains(['\0', '\n']) {
            return None;
        }
        let written = self.full(s, cwd);
        // `a/link/..` is where the link leads, so both readings are looked at.
        let (short, true_at) = (plain(&written), real(&written));
        let home = [self.home.clone(), real(&self.home)]
            .iter()
            .any(|h| short.starts_with(h));
        let about = |p: &Path| {
            p.parent()
                .is_some_and(|d| d.components().count() > 1 && there(d))
        };
        // Under the home folder it is a path whether or not it is there.
        let a_path = home && s.starts_with(['~', '/', '$'])
            || there(&written)
            || s.contains('/') && about(&written);
        if !a_path {
            return None;
        }
        [short, true_at]
            .into_iter()
            .find(|p| !self.fine(p))
            .map(|p| self.name(&p))
    }

    /// The path a tool was given.
    pub fn of_path(&self, s: &str) -> Option<String> {
        self.globbed(s, &self.cwd)
    }

    /// A path with `*`, `?`, `[…]` or `{…}` in it: the folder before them.
    fn globbed(&self, s: &str, cwd: &Path) -> Option<String> {
        // `${HOME}` is no list.
        let s = s.replace("${HOME}", "$HOME").replace("${PWD}", "$PWD");
        let Some(i) = s.find(['*', '?', '[', '{']) else {
            return self.out(&s, cwd);
        };
        match s[..i].rfind('/') {
            Some(0) => self.out("/", cwd),
            Some(n) => self.out(&s[..n], cwd),
            None => None,
        }
    }

    /// The paths outside a shell command touches, as far as they can be told.
    pub fn of_command(&self, cmd: &str) -> Vec<String> {
        let mut o = vec![];
        let mut cwd = self.cwd.clone();
        self.script(cmd, &mut cwd, &mut o, 0);
        o
    }

    fn add(o: &mut Vec<String>, n: Option<String>) {
        if let Some(n) = n
            && !o.contains(&n)
            && o.len() < KEPT
        {
            o.push(n);
        }
    }

    fn script(&self, cmd: &str, cwd: &mut PathBuf, o: &mut Vec<String>, deep: u8) {
        if deep > 4 {
            return;
        }
        let (cmd, bodies) = here_documents(cmd);
        for b in &bodies {
            self.text(b, cwd, o);
        }
        let mut back = vec![];
        let mut now: Vec<Word> = vec![];
        for t in tokens(&cmd) {
            match t {
                Token::Word(w) => now.push(w),
                Token::End => self.one(&std::mem::take(&mut now), cwd, o, deep),
                Token::In => {
                    self.one(&std::mem::take(&mut now), cwd, o, deep);
                    back.push(cwd.clone());
                }
                Token::Out => {
                    self.one(&std::mem::take(&mut now), cwd, o, deep);
                    if let Some(c) = back.pop() {
                        *cwd = c;
                    }
                }
            }
        }
        self.one(&now, cwd, o, deep);
    }

    /// One simple command.
    fn one(&self, ws: &[Word], cwd: &mut PathBuf, o: &mut Vec<String>, deep: u8) {
        // `A=b cmd`: the name comes after what is set for it.
        let set = |w: &&Word| {
            w.text.split_once('=').is_some_and(|(k, _)| {
                !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            })
        };
        let first = ws.iter().take_while(set).count();
        let name = ws.get(first).map_or("", |w| w.text.as_str());
        let name = name.rsplit('/').next().unwrap_or("");
        if matches!(name, "cd" | "pushd") {
            let to = ws[first + 1..].iter().find(|w| !w.text.starts_with('-'));
            let to = match to {
                Some(w) => w.text.as_str(),
                // `cd -` goes back, `cd` goes home.
                None if ws.len() > first + 1 => return,
                None if name == "cd" => "~",
                None => return,
            };
            Self::add(o, self.globbed(to, cwd));
            *cwd = plain(&self.full(to, cwd));
            return;
        }
        // What is looked for, or said, is no path.
        let finds = matches!(name, "grep" | "egrep" | "fgrep" | "rg" | "ag");
        let by_option = ws.iter().any(|w| {
            matches!(w.text.as_str(), "-e" | "-f")
                || ["--file", "--regexp", "--expression"]
                    .iter()
                    .any(|o| w.text.starts_with(o))
        });
        let mut pattern = (finds || name == "sed") && !by_option;
        let says = matches!(name, "echo" | "printf");
        let mut message = false;
        for (i, w) in ws.iter().enumerate() {
            for s in &w.inner {
                self.script(s, &mut cwd.clone(), o, deep + 1);
            }
            let said = std::mem::replace(
                &mut message,
                name == "git" && matches!(w.text.as_str(), "-m" | "-am" | "--message"),
            );
            if said || (says && w.quoted) {
                continue;
            }
            if i > first && pattern && !w.text.starts_with('-') {
                pattern = false;
                continue;
            }
            // `tr / -`, `cut -d /`: a stroke alone is the root only to what looks at folders.
            if w.text == "/"
                && !matches!(
                    name,
                    "ls" | "find"
                        | "du"
                        | "tree"
                        | "grep"
                        | "rg"
                        | "fd"
                        | "cat"
                        | "cp"
                        | "rsync"
                        | "tar"
                )
            {
                continue;
            }
            // A script in quotes (`bash -c "…"`, `python3 -c "…"`).
            if w.quoted && w.text.contains([' ', '\n', '(', ';', '"', '\'']) {
                if matches!(name, "sh" | "bash" | "zsh" | "eval") {
                    self.script(&w.text, &mut cwd.clone(), o, deep + 1);
                } else {
                    // A file with a space in its name, or a program.
                    if w.text.starts_with(['/', '~', '$', '.']) {
                        Self::add(o, self.globbed(&w.text, cwd));
                    }
                    self.text(&w.text, cwd, o);
                }
                continue;
            }
            self.word(w, cwd, o);
        }
    }

    /// One word: the path it is, or the one in it.
    fn word(&self, w: &Word, cwd: &Path, o: &mut Vec<String>) {
        let s = w.text.as_str();
        if let Some(f) = s.strip_prefix("file://") {
            return Self::add(o, self.out(f, cwd));
        }
        if s.contains("://") {
            return;
        }
        let mut parts: Vec<&str> = vec![s];
        if let Some((_, v)) = s.split_once('=') {
            parts.push(v);
        }
        if let Some(v) = s.strip_prefix('@') {
            parts.push(v);
        }
        // `-I/usr/include`, `-C~/x`.
        if s.starts_with('-')
            && let Some(v) = s.get(2..)
            && v.starts_with(['/', '~', '$', '.'])
        {
            parts.push(v);
        }
        if s.contains(':') {
            parts.extend(s.split(':').skip(1));
            parts.push(s.split(':').next().unwrap_or(""));
        }
        for p in parts {
            let n = if w.quoted {
                self.out(p, cwd)
            } else {
                self.globbed(p, cwd)
            };
            Self::add(o, n);
        }
    }

    /// Paths in words that are no command: a program in quotes, a here-document.
    fn text(&self, s: &str, cwd: &Path, o: &mut Vec<String>) {
        static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let r = R.get_or_init(|| {
            regex::Regex::new(r#"(?:^|[\s'"`(=,\[{<>|;&:@])((?:~|\$HOME|\$\{HOME\}|\.\.)?/[^\s'"`;|&<>(),\[\]{}*?]*)"#)
                .expect("a pattern")
        });
        for c in r.captures_iter(s) {
            let p = &c[1];
            if p != "/" && !p.starts_with("//") && there(&self.full(p, cwd)) {
                Self::add(o, self.out(p, cwd));
            }
        }
    }
}

#[derive(Debug, Default)]
struct Word {
    /// Without its quotes.
    text: String,
    /// Some of it was in quotes: no `*` in it is the shell's.
    quoted: bool,
    /// The commands in it, `$(…)` and backticks.
    inner: Vec<String>,
}

enum Token {
    Word(Word),
    /// `;`, `&&`, `|`, a new line.
    End,
    /// `(`.
    In,
    /// `)`.
    Out,
}

/// A command without its here-documents, and those.
fn here_documents(cmd: &str) -> (String, Vec<String>) {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let r = R.get_or_init(|| {
        regex::Regex::new(r#"(?:^|[^<])<<-?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z0-9_.]+))"#)
            .expect("a pattern")
    });
    let (mut o, mut bodies) = (String::new(), vec![]);
    let mut lines = cmd.lines();
    while let Some(l) = lines.next() {
        o += l;
        o.push('\n');
        for c in r.captures_iter(l) {
            let end = c.iter().skip(1).flatten().next().map_or("", |m| m.as_str());
            let body: Vec<&str> = lines.by_ref().take_while(|l| l.trim() != end).collect();
            bodies.push(body.join("\n"));
        }
    }
    (o, bodies)
}

/// Up to the `)` that closes what was opened.
fn closed(it: &mut std::iter::Peekable<std::str::Chars>) -> String {
    let (mut o, mut open, mut q) = (String::new(), 1, None);
    while let Some(c) = it.next() {
        match (q, c) {
            (_, '\\') => {
                o.push(c);
                o.extend(it.next());
                continue;
            }
            (None, '\'' | '"') => q = Some(c),
            (Some(x), c) if x == c => q = None,
            (None, '(') => open += 1,
            (None, ')') => {
                open -= 1;
                if open == 0 {
                    break;
                }
            }
            _ => {}
        }
        o.push(c);
    }
    o
}

fn tokens(cmd: &str) -> Vec<Token> {
    let mut o = vec![];
    let mut w: Option<Word> = None;
    let mut it = cmd.chars().peekable();
    // `$(…)`, `$((…))` and backticks, in or out of double quotes.
    fn inner(c: char, it: &mut std::iter::Peekable<std::str::Chars>, w: &mut Word) -> bool {
        if c == '`' {
            w.inner
                .push(it.by_ref().take_while(|c| *c != '`').collect());
            return true;
        }
        if c == '$' && it.peek() == Some(&'(') {
            it.next();
            let s = closed(it);
            // A sum.
            if !s.starts_with('(') {
                w.inner.push(s);
            }
            return true;
        }
        false
    }
    while let Some(c) = it.next() {
        match c {
            '\'' => {
                let w = w.get_or_insert_default();
                w.quoted = true;
                w.text.extend(it.by_ref().take_while(|c| *c != '\''));
            }
            '"' => {
                let w = w.get_or_insert_default();
                w.quoted = true;
                while let Some(c) = it.next() {
                    match c {
                        '"' => break,
                        '\\' => w.text.extend(it.next()),
                        c if inner(c, &mut it, w) => {}
                        c => w.text.push(c),
                    }
                }
            }
            '\\' => match it.next() {
                Some('\n') | None => {}
                Some(c) => w.get_or_insert_default().text.push(c),
            },
            '#' if w.is_none() => {
                // A remark, to the end of the line.
                for c in it.by_ref() {
                    if c == '\n' {
                        break;
                    }
                }
                o.push(Token::End);
            }
            '$' | '`' => {
                let w = w.get_or_insert_default();
                if !inner(c, &mut it, w) {
                    w.text.push(c);
                }
            }
            c if c.is_whitespace() || ";&|<>()".contains(c) => {
                o.extend(w.take().map(Token::Word));
                match c {
                    ';' | '&' | '|' | '\n' => o.push(Token::End),
                    '(' => o.push(Token::In),
                    ')' => o.push(Token::Out),
                    _ => {}
                }
            }
            c => w.get_or_insert_default().text.push(c),
        }
    }
    o.extend(w.take().map(Token::Word));
    o
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A home folder with a project and things beside it, for real (links are followed).
    struct Home(PathBuf);
    impl Home {
        fn new(name: &str) -> Home {
            let d = std::env::temp_dir().join(format!("outside-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&d);
            for x in [
                "p/src",
                "p/node_modules/a",
                "p/.couchship/inbox/ask_1",
                "other",
                "我的 文件", // zh-ok
                ".npm/_cacache",
                ".cargo/registry",
                "store/node_modules/b",
                "saved/3c723d67-0000-4000-8000-000000000001/out",
            ] {
                fs::create_dir_all(d.join(x)).unwrap();
            }
            for f in [
                "p/src/a.ts",
                "p/README.md",
                "p/.couchship/inbox/ask_1/ask_1.md",
                "other/quote.md",
                "我的 文件/a.md", // zh-ok
                ".cargo/credentials.toml",
                "saved/3c723d67-0000-4000-8000-000000000001/out/1.txt",
            ] {
                fs::write(d.join(f), "x").unwrap();
            }
            for (to, at) in [
                ("other/quote.md", "p/link.md"),
                ("other", "p/dir"),
                ("store/node_modules/b", "p/node_modules/b"),
                ("p/src/a.ts", "p/in.ts"),
            ] {
                std::os::unix::fs::symlink(d.join(to), d.join(at)).unwrap();
            }
            Home(d)
        }
        fn place(&self) -> Place {
            let p = self.0.join("p");
            Place::new(
                std::slice::from_ref(&p),
                &p,
                &self.0,
                "3c723d67-0000-4000-8000-000000000001",
            )
        }
        fn cmd(&self, c: &str) -> Vec<String> {
            self.place()
                .of_command(&c.replace("{H}", &self.0.to_string_lossy()))
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn what_is_in_the_project_is_not_outside() {
        let h = Home::new("in");
        for c in [
            "npm test",
            "cat src/a.ts README.md in.ts .couchship/inbox/ask_1/ask_1.md",
            "cat {H}/p/src/a.ts",
            "cd src && cat ../README.md && cd .. && ls",
            "(cd src; ls) ; cat ./README.md",
            "git diff HEAD~1 main..HEAD -- src",
            "curl -s https://example.com/v1/people -H 'a: /v1/b'",
            "curl -s /v1/people",
            "grep -rn \"/etc/hosts\" src",
            "sed -i '' 's/\\/etc/x/' src/a.ts",
            "echo 'see /etc/hosts and ~/other'",
            "git commit -m 'change how /etc/hosts is read'",
            "tr / - < README.md",
            "echo $((6 / 2))",
            "ls src 2>/dev/null > /tmp/out.txt",
            "/usr/bin/env node /opt/homebrew/bin/x",
            "ls node_modules/b node_modules/a ~/.npm/_cacache ~/.cargo/registry",
            "cat ~/saved/3c723d67-0000-4000-8000-000000000001/out/1.txt",
            "ls # ~/other",
            "cat > src/b.ts <<'EOF'\n// see https://a.b/etc/hosts\nimport x from './a'\nEOF",
        ] {
            assert_eq!(h.cmd(c), [""; 0], "{c}");
        }
    }

    #[test]
    fn what_a_command_touches_outside() {
        let h = Home::new("out");
        for (c, want) in [
            ("cat ~/other/quote.md", "~/other/quote.md"),
            ("cat $HOME/other/quote.md", "~/other/quote.md"),
            ("cat \"${HOME}/other/quote.md\"", "~/other/quote.md"),
            ("cat {H}/other/quote.md", "~/other/quote.md"),
            ("cat ../other/quote.md", "~/other/quote.md"),
            ("cat src/../../other/quote.md", "~/other/quote.md"),
            ("cd .. && ls", "~"),
            ("cd", "~"),
            ("cd ~/other && cat quote.md", "~/other"),
            ("(cd src) && cat ../other/quote.md", "~/other/quote.md"),
            ("ls ..", "~"),
            ("cat link.md", "~/other/quote.md"),
            ("cat dir/quote.md", "~/other/quote.md"),
            ("cat < ~/other/quote.md", "~/other/quote.md"),
            ("cp ~/other/*.md src/", "~/other"),
            ("cat ~/{other,x}/a", "~"),
            ("cat '{H}/我的 文件/a.md'", "~/我的 文件/a.md"), // zh-ok
            ("cat ~/我的\\ 文件/a.md", "~/我的 文件/a.md"),   // zh-ok
            ("cat ~/\"我的 文件\"/a.md", "~/我的 文件/a.md"), // zh-ok
            (
                "curl -d @{H}/other/quote.md https://example.com",
                "~/other/quote.md",
            ),
            ("tool --file=~/other/quote.md", "~/other/quote.md"),
            ("tool -I{H}/other", "~/other"),
            ("D=~/other; cat $D/quote.md", "~/other"),
            (
                "echo \"$(cat ~/other/quote.md)\" > src/b.ts",
                "~/other/quote.md",
            ),
            ("echo `cat ~/other/quote.md`", "~/other/quote.md"),
            (
                "bash -c 'cd src && cat ~/other/quote.md'",
                "~/other/quote.md",
            ),
            (
                "python3 -c \"print(open('{H}/other/quote.md').read())\"",
                "~/other/quote.md",
            ),
            (
                "python3 - <<'EOF'\nprint(open('{H}/other/quote.md').read())\nEOF",
                "~/other/quote.md",
            ),
            ("grep -rn quote ~/other", "~/other"),
            ("ls /", "/"),
            ("cat /etc/hosts", "/etc/hosts"),
            ("cat /tmp/../etc/hosts", "/etc/hosts"),
            // Keys beside the caches.
            ("cat ~/.cargo/credentials.toml", "~/.cargo/credentials.toml"),
            ("cat ~/.npmrc", "~/.npmrc"),
            // Another window's own.
            ("cat ~/saved/other/a.txt", "~/saved/other/a.txt"),
        ] {
            let got = h.cmd(c);
            assert!(got.iter().any(|g| g == want), "{c}: {got:?}");
        }
    }

    #[test]
    fn the_path_a_tool_was_given() {
        let h = Home::new("path");
        let p = h.place();
        for x in [
            "src/a.ts",
            "README.md",
            "src/**/*.ts",
            "**/*.ts",
            "/tmp/x",
            ".",
        ] {
            assert_eq!(p.of_path(x), None, "{x}");
        }
        for (x, want) in [
            ("~/other/quote.md", "~/other/quote.md"),
            ("link.md", "~/other/quote.md"),
            ("dir", "~/other"),
            ("../other/**/*.md", "~/other"),
            ("/etc/hosts", "/etc/hosts"),
        ] {
            assert_eq!(p.of_path(x).as_deref(), Some(want), "{x}");
        }
    }

    /// Whatever is written, it comes back (quotes and brackets left open).
    #[test]
    fn odd_commands_come_back() {
        let h = Home::new("odd");
        for c in [
            "'",
            "\"",
            "\\",
            "$(",
            "`",
            "$((",
            "<<EOF",
            "cat <<",
            "(((",
            ")))",
            "$(((((",
            "\"$(\"$(\"",
            "{",
            "~",
            "é~/ü",
        ] {
            h.cmd(c);
            h.cmd(&c.repeat(50));
        }
    }
}
