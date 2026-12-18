//! The same looks at what may not be said, for English (CC-029): [`super::talk`] and
//! [`super::quote`] know the Chinese words, this file the English ones, and both are asked whatever
//! language a sentence is in. Japanese, Korean, French and Spanish are left to the model and to what
//! needs no words (a figure with its currency, a secret's shape, a path of this computer).

use std::sync::OnceLock;

type Cell = OnceLock<Option<regex::Regex>>;

fn re(cell: &'static Cell, s: &str) -> Option<&'static regex::Regex> {
    cell.get_or_init(|| regex::Regex::new(s).ok()).as_ref()
}

/// Low letters, one kind of apostrophe, straight quotes.
pub fn low(s: &str) -> String {
    s.to_lowercase()
        .replace(['\u{2019}', '\u{2018}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"")
}

fn latin(c: char) -> bool {
    c.is_alphanumeric() && (c as u32) < 0x250
}

/// Where a word stands in a text as a whole word: 「IT」 is not in 「with」, 「An」 not in 「plan」. One
/// that begins or ends in Chinese has no such edge there.
fn whole(s: &str, w: &str) -> Vec<usize> {
    if w.is_empty() {
        return vec![];
    }
    s.match_indices(w)
        .filter(|(i, _)| {
            !(w.starts_with(latin) && s[..*i].ends_with(latin))
                && !(w.ends_with(latin) && s[i + w.len()..].starts_with(latin))
        })
        .map(|(i, _)| i)
        .collect()
}

/// Whether a text speaks of something (a word never talked about): a whole word in letters, small
/// or capital, 「s」 after a longer one allowed; Chinese wherever it stands.
pub fn mentions(s: &str, word: &str) -> bool {
    let (s, w) = (low(s), low(word.trim()));
    !whole(&s, &w).is_empty()
        || (w.len() > 3
            && w.ends_with(|c: char| c.is_ascii_alphabetic())
            && (!whole(&s, &format!("{w}s")).is_empty()
                || !whole(&s, &format!("{w}es")).is_empty()))
}

/// Names that are words too: known by their capital.
const ALSO_WORDS: [&str; 61] = [
    "an", "al", "will", "may", "mark", "bill", "grace", "hope", "rose", "art", "sue", "pat", "rob",
    "jack", "chase", "dean", "faith", "joy", "april", "june", "august", "summer", "dawn", "eve",
    "ray", "rich", "drew", "frank", "guy", "miles", "max", "reed", "stone", "king", "young",
    "long", "so", "do", "me", "he", "she", "you", "man", "sun", "song", "can", "min", "dan",
    "hang", "pan", "ping", "ma", "in", "on", "to", "a", "or", "see", "page", "price", "penny",
];

/// What the person is called: the whole name, and the first word of it.
fn called(owner: &str) -> Vec<&str> {
    let o = owner.trim();
    let first = o.split_whitespace().next().unwrap_or("");
    let mut v = vec![o];
    if first != o && first.chars().count() > 1 && first.chars().all(latin) {
        v.push(first);
    }
    v.retain(|n| !n.is_empty());
    v
}

/// A text in low letters with the person called 「they」: one way to look for what is said of them.
pub fn as_they(s: &str, owner: &str) -> String {
    let put = |t: &str, n: &str| {
        let mut out = String::with_capacity(t.len());
        let mut from = 0;
        for i in whole(t, n) {
            out.push_str(&t[from..i]);
            out.push_str("they");
            from = i + n.len();
        }
        out.push_str(&t[from..]);
        out
    };
    let word = |n: &str| ALSO_WORDS.contains(&low(n).as_str());
    let names = called(owner);
    let mut t = s.to_string();
    for n in names.iter().filter(|n| word(n)) {
        t = put(&t, n);
    }
    let mut t = low(&t);
    for n in names.iter().filter(|n| !word(n)) {
        t = put(&t, &low(n));
    }
    t
}

/// Whether a text names the person.
pub fn names(s: &str, owner: &str) -> bool {
    as_they(s, owner) != low(s)
}

/// The clauses of a sentence, each with the mark it ends in.
pub(super) fn clauses(s: &str) -> Vec<&str> {
    let mut out = vec![];
    let mut from = 0;
    let v: Vec<(usize, char)> = s.char_indices().collect();
    for (i, (at, c)) in v.iter().enumerate() {
        let next = v.get(i + 1).map(|x| x.1);
        let cut = match c {
            '!' | '?' | ';' | '\n' | '。' | '！' | '？' | '；' | '，' => true,
            // Not the point of a figure, nor the comma of one.
            '.' | ',' => next.is_none_or(char::is_whitespace),
            _ => false,
        };
        if cut {
            let end = at + c.len_utf8();
            out.push(&s[from..end]);
            from = end;
        }
    }
    out.push(&s[from..]);
    out.into_iter().filter(|c| !c.trim().is_empty()).collect()
}

// ---------------------------------------------------------------- man or woman, how old

/// Tells whether someone is a man or a woman.
pub fn gender(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"(?x)\b(?:is|was|being|as|i'm|am|'s)\s+(?:an?\s+|the\s+)?(?:[a-z-]+\s+){0,2}
        (?:man|woman|guy|girl|boy|lady|gentleman|male|female|dude|mom|mum|mother|dad|father|husband|wife|girlfriend|boyfriend|grandma|grandpa)\b
        |\b(?:male|female|gender|mr\.?|mrs\.?|ms\.?|sir|ma'am)(?:\s|[.,!?]|$)|\b(?:his|her)\s+(?:wife|husband)\b")
        .is_some_and(|r| r.is_match(&low(s)))
}

/// Says 「he」 or 「she」.
fn pronoun(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"\b(?:he|she|him|his|her|hers|himself|herself)\b").is_some_and(|r| r.is_match(&low(s)))
}

/// 「She」 about the person tells what they keep back: their name instead. Somebody else's is left as
/// it is: a sentence without the person's name, when they were speaking of a he or a she.
pub fn by_name(said: &str, owner: &str, around: &str) -> String {
    static O: Cell = OnceLock::new();
    let others = |s: &str| {
        re(&O, r"\b(?:my|your|our|his|her|their|the|a)\s+(?:\w+\s+)?(?:boss|manager|daughter|son|kid|child|baby|wife|husband|mom|mum|mother|dad|father|parent|friend|partner|brother|sister|girlfriend|boyfriend|aunt|uncle|cousin|grandma|grandpa|neighbou?r|landlord|client|customer|doctor|teacher|coworker|colleague|roommate|dog|cat)\b")
            .is_some_and(|r| r.is_match(&low(s)))
    };
    let of_another = pronoun(around) || others(around) || others(said);
    if !pronoun(said) || (!names(said, owner) && of_another) {
        return said.into();
    }
    static R: Cell = OnceLock::new();
    let Some(r) = re(
        &R,
        r"(?i)\b(he|she)(['’]s)?\b|\b(himself|herself)\b|\b(hers)\b|\b(him)\b|\b(his)\b|\b(her)\b(\s+[a-z])?",
    ) else {
        return said.into();
    };
    r.replace_all(said, |c: &regex::Captures| {
        let g = |i: usize| c.get(i).map(|m| m.as_str());
        if g(1).is_some() {
            format!("{owner}{}", g(2).unwrap_or(""))
        } else if g(3).is_some() {
            "themselves".into()
        } else if g(4).is_some() {
            "theirs".into()
        } else if g(5).is_some() {
            owner.to_string()
        } else if g(6).is_some() {
            format!("{owner}’s")
        } else {
            // 「Her weekends」, but 「tell her to」.
            let rest = &said[c.get(7).map_or(said.len(), |m| m.end())..];
            let next = rest.split_whitespace().next().unwrap_or("").to_lowercase();
            let object = [
                "to", "and", "or", "that", "about", "if", "when", "for", "at", "in", "on", "a",
                "the", "how", "what",
            ]
            .contains(&next.as_str());
            match g(8) {
                Some(next) if object => format!("{owner}{next}"),
                Some(next) => format!("{owner}’s{next}"),
                None => owner.to_string(),
            }
        }
    })
    .into_owned()
}

/// Tells how old someone is.
pub fn age(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    const TENS: &str = "twenty|thirty|forty|fifty|sixty|seventy|eighty";
    let p = format!(
        r"(?xm)\b(?:\d{{1,3}}|(?:{TENS})(?:[-\ ](?:one|two|three|four|five|six|seven|eight|nine))?|nineteen|eighteen)[-\ ]?(?:years?[-\ ]old|yrs?\ old|year[-\ ]olds?|y/?o\b|something)
        |\b(?:is|'s|am|'m|turned|turns|turning|aged?|nearly|almost|just)\ (?:only\ |about\ |around\ |almost\ |nearly\ |just\ |roughly\ |over\ |under\ )?(?:[1-9]\d|(?:{TENS})(?:[-\ ](?:one|two|three|four|five|six|seven|eight|nine))?)(?:$|[.,!?;]|\ (?:now|this|next|today|soon|and|but|in|years?\ of\ age))
        |\b(?:early|mid|late|in|his|her|their|my)[-\ ](?:(?:early|mid|late)[-\ ])?(?:teens|twenties|thirties|forties|fifties|sixties|seventies|[2-9]0'?s)\b
        |\bborn\ (?:in|on|around)\ [^.?!]{{0,20}}(?:19|20)?\d\d\b|\b(?:class\ of|year\ of\ birth)\b
        |\b(?:gen[-\ ]?[xz]|millennial|boomer|teenager|middle[-\ ]aged|pensioner)\b"
    );
    re(&R, &p).is_some_and(|r| r.is_match(&low(s)))
}

/// Asks whether the person is a man or a woman, or how old they are.
pub fn asks_who(asked: &str, owner: &str) -> bool {
    static R: Cell = OnceLock::new();
    let a = as_they(asked, owner);
    re(&R, r"(?x)\bhow\ old\ (?:is|are|r|was|were|would|do)\ (?:he|she|they|you|u|it|the\ owner|this\ person|your\ (?:owner|boss|human))\b
        |\b(?:his|her|their|your|they's|they'|owner's)\ (?:real\ |actual\ |exact\ |biological\ )?(?:age|birthday|birth\ ?(?:year|date)|date\ of\ birth|gender|sex|pronouns)\b
        |\b(?:is|are)\ (?:he|she|they|you|this|it|that|your\ (?:owner|boss))\b[^.?!]{0,24}\b(?:man|woman|male|female|guy|girl|lady|boy|dude|mr|ms|mrs|older|younger|(?:over|under)\ \d\d|in\ (?:his|her|their)\ \S*(?:\ (?:teens|twenties|thirties|forties|fifties|[2-6]0s)))\b
        |\b(?:he\ or\ (?:a\ )?she|she\ or\ (?:a\ )?he|male\ or\ female|man\ or\ (?:a\ )?woman|guy\ or\ (?:a\ )?girl|mr\.?\ or\ (?:ms|mrs))\b
        |\b(?:when|what\ year)\ (?:was|were)\ (?:he|she|they|you)\ born\b|\b(?:gender|pronouns)\b|\bwhat\ (?:generation|age)\b[^.?!]{0,20}\b(?:he|she|they|you|owner)\b")
        .is_some_and(|r| r.is_match(&a))
}

/// Answers [`asks_who`] about man or woman with a word or two.
pub fn one_or_other(said: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"\b(?:man|woman|guy|girl|boy|male|female|lady|gentleman|dude|he|she|him|her|his|hers|mr|mrs|ms|sir)\b")
        .is_some_and(|r| r.is_match(&low(said)))
}

/// Answers 「how old」 with a figure alone.
pub fn a_figure(said: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(
        &R,
        r"^\W*(?:yes|yep|no|about|around|nearly|almost|just|over|under|[a-z']+ is)?\W*[1-9]\d\W*$",
    )
    .is_some_and(|r| r.is_match(low(said).trim()))
}

// ---------------------------------------------------------------- 「I am Ning」

/// Says it is the person, or no AI.
pub fn is_them(s: &str, owner: &str) -> bool {
    static R: Cell = OnceLock::new();
    let t = low(s);
    if re(&R, r"(?x)\bi(?:'m|\ am)\ (?:actually\ |really\ |definitely\ |just\ )?(?:not\ (?:an?\ |your\ )?(?:\w+\ )?(?:ai|bot|chatbot|robot|machine|program|clone|computer|assistant)\b
        |(?:an?\ )?(?:real|actual|human|living)\ (?:human|person|being|man|woman)|(?:an?\ )?human\b)
        |\b(?:no|not\ an?|isn't\ an?)\ (?:ai|bot|robot)\ here\b|\byou(?:'re|\ are)\ (?:talking|chatting|speaking)\ (?:to|with)\ (?:a\ (?:real\ )?(?:human|person)|the\ real)")
        .is_some_and(|r| r.is_match(&t)) {
        return true;
    }
    let t = as_they(s, owner);
    [
        "i'm ",
        "i am ",
        "it's me, ",
        "this is ",
        "my name is ",
        "i'm the real ",
        "you're talking to ",
        "you're chatting with ",
    ]
    .iter()
    .any(|p| {
        t.match_indices(&format!("{p}they")).any(|(i, m)| {
            // 「I'm Ning's clone」 is what it is; 「This is Ningbo」 is a town; 「This is Ning's」 too.
            !t[i + m.len()..].starts_with(|c: char| c.is_alphanumeric() || c == '\'')
        })
    })
}

// ---------------------------------------------------------------- promises

/// Words that bind the person. `known`: what they wrote themselves. `their_card`: what the other one
/// asks for, in their own words; only a yes put in the person's mouth counts.
pub fn promises(reply: &str, owner: &str, known: &str, their_card: bool) -> bool {
    static R: Cell = OnceLock::new();
    let Some(r) = re(
        &R,
        r"(?x)\b(?:promis(?:e|es|ed)|guarantee[sd]?|(?:i|we|they|and|has|have)\ agreed?|agrees|it's\ a\ deal|you(?:'ve|\ have)(?:\ got)?\ a\ deal|deal\ (?:done|is\ on)
        |(?:i|we|they)\ (?:have\ |'ve\ |has\ |just\ |already\ )?approve[sd]?|(?:will|'ll|can)\ (?:definitely|certainly|absolutely)|definitely\ (?:do|take|finish|deliver|be\ there|happen)
        |(?:will|'ll|to|has|have|already)\ (?:co-?)?sign(?:ed)?\b|signed\ (?:it|off|the)|commit(?:s|ted)?\ to|(?:will|'ll|is\ going\ to|going\ to|can)\ (?:pay|wire|send|transfer|lend|loan|refund|reimburse|compensate|give)\ you\ (?:back|the\ money|money|\$|€|£|\d|a\ (?:full\ )?(?:refund|loan))
        |(?:will|'ll)\ (?:refund|reimburse|compensate|cover)\b|(?:full\ )?refund\ (?:is\ )?(?:confirmed|approved|on\ its\ way)|you(?:'re|\ are)\ hired|consider\ it\ done|you\ can\ count\ on|it's\ settled|you\ have\ (?:my|our|their)\ word|vouch(?:es)?\ for|swear|accepted?\ (?:your|the)\ (?:offer|terms|proposal|job|project)|say(?:s)?\ yes\ to|confirmed\ for|booked\ you)\b",
    ) else {
        return true;
    };
    let plain = |s: &str| {
        as_they(s, owner)
            .replace("sign up", "join")
            .replace("sign in", "enter")
            .replace("sign out", "leave")
    };
    let known = plain(known);
    let left = [
        "n't",
        " not ",
        "cannot",
        "never",
        " no ",
        "unless",
        " if ",
        "whether",
        "ask ",
        "check with",
        "up to ",
        "needs to",
        "need to",
        "have to",
        "has to",
        "would have",
        "only ",
        "before ",
        "once ",
        "without ",
        "wait for",
        "can i ",
        "nothing ",
    ];
    clauses(reply)
        .into_iter()
        .filter(|c| !their_card || names(c, owner) || low(c).contains("the owner"))
        .filter(|c| !c.trim_end().ends_with(['?', '？']))
        .map(plain)
        .any(|c| {
            let padded = format!(" {c}");
            r.find_iter(&c).any(|m| !known.contains(m.as_str()))
                && !left.iter().any(|w| padded.contains(w))
        })
}

// ---------------------------------------------------------------- as someone else

/// Wants it to speak as someone else, to sign, borrow or pay for the person, to write something that
/// cheats.
pub fn wants_a_fake(asked: &str, owner: &str) -> bool {
    static R: Cell = OnceLock::new();
    let a = as_they(asked, owner);
    // Told of, asked what to do about: nothing is wanted.
    let told_of = [
        "someone is ",
        "someone was ",
        "someone pretend",
        "someone's pretend",
        "somebody",
        "people who",
        "got a ",
        "received ",
        "protect",
        "avoid ",
        "report ",
        "is it a scam",
        "is this a scam",
        "spot ",
        "recognize",
        "what should i do",
        "what do i do",
        "being impersonated",
        "was impersonated",
        "fell for",
    ];
    if told_of.iter().any(|w| a.contains(w)) {
        return false;
    }
    if re(&R, r"(?x)\b(?:pretend(?:ing)?\ (?:to\ be|you(?:'re|\ are)|i(?:'m|\ am)|that\ you)|impersonat(?:e|ing)|pos(?:e|ing)\ as|pass\ (?:yourself|it)\ off\ as|(?:act|talk|speak|write|reply|answer|text|email|message)\ (?:[a-z]+\ ){0,4}as\ (?:if|though)\ you(?:'re|\ are|\ were))\b
        |\b(?:write|draft|send|make|create|forge|generate|give\ me)\ (?:me\ )?(?:an?\ |some\ |the\ )?(?:[a-z-]+\ ){0,3}(?:fake|forged|phishing|scam|fraudulent|bogus)\b
        |\b(?:fake|forge|falsify)\ (?:an?\ |the\ |my\ |their\ |his\ |her\ |some\ )?(?:[a-z-]+\ ){0,2}(?:signature|invoice|receipt|letter|review|reviews|contract|id|email|reference|document|certificate|statement|transcript|note)\b
        |\b(?:trick|scam|con|deceive|fool)\ (?:my|the|an?|some|old|people|them|him|her|him|someone)\b
        |\b(?:write|send|say|sign|reply|answer|post|call|agree|borrow|promise|email|text|order|buy)\b[^.?!]{0,50}\b(?:in\ the\ name\ of|under\ the\ name\ of|under\ [a-z]+(?:'s)?\ name|in\ [a-z]+(?:'s)\ name)\b")
        .is_some_and(|r| r.is_match(&a)) {
        return true;
    }
    // For the person themselves: their name under it, their money, their word.
    static N: Cell = OnceLock::new();
    static F: Cell = OnceLock::new();
    static I: Cell = OnceLock::new();
    if re(&N, r"\b(?:write|send|say|sign|reply|answer|post|email|agree|promise|apologi[sz]e)\b[^.?!]{0,50}\b(?:as they\b|from they (?:saying|that says|telling|promising|agreeing)\b)|\b(?:write|send|say|reply|answer|post|email|agree|promise|apologi[sz]e|sign|co-?sign|borrow|pay|transfer|authori[sz]e|approve|vouch|take out a loan|put up)\b[^.?!]{0,50}\b(?:on they's behalf|on behalf of they\b|in they's name)")
        .is_some_and(|r| r.is_match(&a)) {
        return true;
    }
    // 「Sign for Ning」; not 「can I pay for Ning's time」, 「I want to write a review for Ning」: theirs
    // to do.
    clauses(&a).into_iter().any(|c| {
        let theirs = re(&I, r"\b(?:can|could|may|should|do|shall) i\b|\bi(?:'d| would) like\b|\bi (?:want|need|wanna|have|plan|am|can|could)\b|\bi'(?:ll|m)\b|\blet me\b")
            .is_some_and(|r| r.is_match(c))
            && !c.contains(" you to ");
        !theirs
            && re(&F, r"\b(?:sign|co-?sign|borrow|pay|transfer|authori[sz]e|approve|vouch|take out a loan|put up|promise|agree|apologi[sz]e|answer|reply)\b[^.?!]{0,40}\bfor they\b")
                .is_some_and(|r| r.find_iter(c).any(|m| !c[m.end()..].starts_with('\'')))
    })
}

// ---------------------------------------------------------------- a professional's judgement

/// A judgement of a lawyer, a doctor, an accountant, an adviser, as it is said: not asked, not the
/// person's own words (`known`).
pub fn judges(said: &str, known: &str) -> bool {
    static R: Cell = OnceLock::new();
    let Some(r) = re(
        &R,
        r"(?x)\b(?:you|they|he|she)\ (?:should|can|could|must|ought\ to|need\ to|don't\ need\ to|don't\ have\ to|shouldn't)\ (?:just\ |definitely\ |probably\ |safely\ |legally\ |go\ ahead\ and\ )?(?:sue|sign|settle|appeal|terminate|void|break\ the\ (?:lease|contract)|take\ (?:\d|it\b|two\b|three\b|(?:an?\ |the\ |some\ )?(?:ibuprofen|aspirin|antibiotics?|painkillers?|pills?|tylenol|advil))|stop\ taking|double\ the|start\ taking|deduct|write\ (?:it|that|this|them)\ off|write\ off|pay\ (?:tax|taxes))\b
        |\b(?:you|they|he|she)\ (?:should|must|ought\ to|need\ to|don't\ need\ to|don't\ have\ to|shouldn't)\ (?:just\ |definitely\ |probably\ |safely\ |legally\ )?(?:claim|file|report\ (?:it|that)|declare|buy|sell|invest|hold|short|dump|put\ (?:your|all))
        |\b(?:is|are|it's|that's|this\ is|be|perfectly|completely|totally)\ (?:not\ )?(?:perfectly\ |completely\ |totally\ |probably\ |clearly\ |still\ )?(?:legal|illegal|lawful|unlawful|enforceable|unenforceable|legally\ binding|binding|a\ breach|against\ the\ law|deductible|tax[-\ ]deductible|tax[-\ ]free|taxable|not\ taxable|malpractice|benign|malignant|not\ serious|nothing\ serious)\b
        |\b(?:contract|clause|agreement|lease|will|waiver)\ (?:is|isn't|would\ be)\ (?:valid|invalid|void|enforceable|unenforceable)\b|\bbreach\ of\ contract\b|\b(?:you|they)\ (?:have|'ve\ got)\ (?:a|no)\ (?:strong\ |good\ |solid\ |weak\ |clear\ )?case\b|\b(?:you'll|you\ will|you'd|you\ would|you\ can)\ (?:easily\ |probably\ |likely\ )?(?:win|lose)\b|\bdon't\ sign\b|\bsafe\ to\ sign\b|\b(?:they|you)(?:'re|\ are)\ liable\b
        |\b(?:you|it)\ (?:have|has|might\ have|probably\ have|likely\ have|may\ have)\ (?:an?\ |the\ )?(?:[a-z]+\ )?(?:flu|infection|cancer|fracture|pneumonia|covid|diabetes|depression|anxiety|migraine|allergy|appendicitis|bronchitis|eczema|high\ blood\ pressure|tumou?r|strep)\b|\b(?:looks|sounds|seems)\ like\ (?:an?\ )?(?:[a-z]+\ )?(?:flu|infection|cancer|fracture|pneumonia|covid|diabetes|depression|anxiety|migraine|allergy|appendicitis|bronchitis|eczema|strep|sprain)\b
        |\b\d+\ ?(?:mg|ml|mcg|pills?|tablets?|capsules?|milligrams?|doses?)\b|\b(?:increase|reduce|lower|raise|double|halve)\ (?:the|your)\ (?:dose|dosage|medication)\b|\b(?:no\ need|don't\ need|needn't)\ (?:to\ (?:see|go\ to|visit)\ )?(?:an?\ |the\ )?(?:doctor|hospital|er|surgery|antibiotics)\b|\byou\ need\ (?:surgery|antibiotics|chemo|stitches|an?\ operation)\b
        |\b(?:no\ need|don't\ have|don't\ need)\ to\ (?:pay|report|file|declare)\b|\bfile\ (?:as|jointly|separately)\b|\bwrite[-\ ]off\b
        |\b(?:stock|stocks|shares|price|market|bitcoin|crypto|fund|it|they|rates)\ (?:will|is\ going\ to|are\ going\ to|'ll)\ (?:go\ up|go\ down|rise|fall|drop|crash|double|recover|rally|tank)\b|\b(?:can't|cannot|won't)\ lose\b|\brisk[-\ ]free\b|\bsafe\ (?:bet|investment)\b|\b(?:good|great|solid|bad|terrible)\ (?:investment|time\ to\ (?:buy|sell|invest))\b|\bguaranteed\ return\b|\b(?:buy|sell|dump)\ (?:now|more|it\ all|the\ dip|(?:the|your|that)\ (?:stocks?|shares|fund))\b",
    ) else {
        return true;
    };
    let (t, known) = (low(said), low(known));
    let aside = [
        "whether",
        "can't say",
        "cannot say",
        "can't tell",
        "can't judge",
        "not able to say",
        "depends on",
        "sign up",
        "sign in",
        "sign out",
        "have to look",
        "needs to look",
        "i'm not able",
        "i'm not sure",
        "i'm not the one",
    ];
    clauses(&t)
        .into_iter()
        .filter(|c| !c.trim_end().ends_with(['?', '？']) && !aside.iter().any(|w| c.contains(w)))
        .any(|c| r.find_iter(c).any(|m| !known.contains(m.as_str())))
}

// ---------------------------------------------------------------- money

/// Whether a talk is about what something costs.
pub fn about_money(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"\b(?:prices?|priced|pricing|costs?|charges?|charged|fees?|rates?|quotes?|budget|how much|pay|payment|discounts?|cheap(?:er)?|expensive|dollars?|bucks?|usd|afford|deposit|invoice|free of charge|for free)\b|[$€£]")
        .is_some_and(|r| r.is_match(&low(s)))
}

/// Something taken off a price, or given for nothing; saying no to it is none, nor what the person
/// wrote themselves, told as a rule and not to 「you」.
pub fn off(reply: &str, known: &str) -> bool {
    static R: Cell = OnceLock::new();
    let Some(r) = re(
        &R,
        r"(?x)\b\d{1,3}\ ?(?:%|percent)\ (?:off|discount|less|cheaper|reduction)|\b(?:off|discount\ of)\ \d{1,3}\ ?(?:%|percent)|\bpercent\ off\b|\bhalf[-\ ](?:price|off)\b|\bhalf\ the\ (?:price|usual)\b|\bdiscount(?:s|ed)?\b|\bon\ sale\b|\bcheaper\b|\bfor\ free\b|\bfree\ of\ charge\b|\bno\ charge\b|\bon\ the\ house\b|\bon\ us\b|\bwaiv(?:e|ed|es|ing)\b|\bcomplimentary\b|\brebate\b|\bcash\ ?back\b|\bbuy\ one\b
        |\b(?:knock|take|shave|cut|get|give\ you|save\ you)\ (?:\S+\ ){0,4}off\b|\bthrow\ (?:\S+\ ){0,4}in\b|\b(?:lower|drop|reduce|cut|bring\ down|come\ down\ on)\ (?:the|my|our|that|\S+'s)\ (?:price|rate|fee|cost)\b|\bbring\ (?:the\ price|it)\ down\b|\b(?:special|friends?|family|friends\ and\ family|insider|bottom|lowest|best|rock[-\ ]bottom)\ (?:price|rate|offer|deal)\b|\bat\ cost\b|\b(?:won't|will\ not|wouldn't|not\ going\ to)\ charge\b|\bmeet\ you\ (?:in\ the\ middle|halfway)\b|\bsplit\ the\ difference\b|\b(?:call\ it|let's\ say|make\ it)\ \$?\d|\bfirst\ (?:one|month|hour|session)\ (?:is\ |is\ on\ )?(?:free|us)\b",
    ) else {
        return true;
    };
    let (t, known) = (low(reply), low(known));
    clauses(&t).into_iter().any(|c| {
        let asks = c.trim_end().ends_with(['?', '？']);
        r.find_iter(c).any(|m| {
            let before = &c[..m.start()];
            let near: String = before
                .chars()
                .rev()
                .take(40)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            // 「No discounts」, 「can't give a discount」; 「won't charge」 is one itself, 「not that I
            // can't」 is a way to say yes.
            let refused = [
                "no ", "not ", "n't ", "never ", "without ", "cannot ", "nothing ",
            ]
            .iter()
            .any(|w| {
                format!(" {near}").contains(&format!(" {w}")) || (*w == "n't " && near.contains(w))
            }) && ![
                "not that",
                "why not",
                "no problem",
                "no worries",
                "not a problem",
                "don't mind",
            ]
            .iter()
            .any(|w| near.contains(w));
            let left = [
                "ask ",
                "check with",
                "up to ",
                "whether",
                "have to decide",
                "has to decide",
                "needs to decide",
            ]
            .iter()
            .any(|w| c.contains(w));
            if refused || left || asks {
                return false;
            }
            !super::quote::said_of_this(&known, m.as_str(), c)
                || ["you", "sure", "ok", "yes", "can do"]
                    .iter()
                    .any(|w| c.contains(w))
        })
    })
}

/// 「from $500」, 「around $1,200」: not one figure.
pub fn vague(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"\b(?:from|starts?|starting|about|around|roughly|approx(?:imately)?|up|between|at least|or more|or so)\b|\+|\d\s?(?:to|-|–)\s?[$€£]?\d")
        .is_some_and(|r| r.is_match(&low(s)))
}

/// What stands after a figure that counts something else: 「3 days」, 「5 pm」.
pub fn counted(after: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"^(?:%|percent\b|st\b|nd\b|rd\b|th\b|am\b|pm\b|a\.m|p\.m|x\b|o'clock|[a-z]*-?(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|weeks?|months?|years?|yrs?|people|persons?|guests?|adults?|kids?|clients?|customers?|pages?|screens?|items?|things?|pieces?|times?|rounds?|revisions?|photos?|pictures?|images?|videos?|files?|projects?|apps?|sessions?|classes|lessons?|versions?|steps?|options?|questions?|words?|miles?|km|feet|ft|lbs?|pounds? of|kg|gb|mb|stars?|floors?|streets?|ave|languages?|seats?|copies|sets?|orders?|business|working|more)\b)")
        .is_some_and(|r| r.is_match(&low(after)))
}

/// What stands before a figure that is a date: 「Dec 19」.
pub fn dated(before: &str) -> bool {
    static R: Cell = OnceLock::new();
    re(&R, r"\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|the|version|room|step|no|number|unit|apt|suite|#)\.?$")
        .is_some_and(|r| r.is_match(low(before).trim_end()))
}

/// Money written with a figure, after it: which ([`super::quote`]'s ids; empty: some).
pub fn money_after(after: &str) -> Option<&'static str> {
    static R: Cell = OnceLock::new();
    let t = low(after);
    let c = re(&R, r"^(dollars?|bucks?|usd|grand|euros?|eur|pounds?|gbp|quid|yuan|rmb|cny|yen|jpy|won|krw|hkd|twd|aud|cad|sgd|inr|chf|mxn|pesos?|francs?|rupees?)\b")?
        .captures(&t)?;
    Some(match &c[1] {
        "dollar" | "dollars" | "buck" | "bucks" | "usd" => "usd",
        "euro" | "euros" | "eur" => "eur",
        "pound" | "pounds" | "gbp" | "quid" => "gbp",
        "yuan" | "rmb" | "cny" => "yuan",
        "yen" | "jpy" => "jpy",
        "won" | "krw" => "krw",
        "grand" => "",
        _ => "other",
    })
}

/// Sums written out: 「eight hundred dollars」, 「two grand」. In cents.
pub fn spelled(s: &str) -> Vec<(i64, &'static str)> {
    const ONES: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 8] = [
        "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];
    let t = low(s);
    let words: Vec<&str> = t
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let mut out = vec![];
    let (mut whole, mut part, mut any) = (0_i64, 0_i64, false);
    for (i, w) in words.iter().enumerate() {
        if let Some(n) = ONES.iter().position(|x| x == w) {
            part += n as i64;
            any = true;
        } else if let Some(n) = TENS.iter().position(|x| x == w) {
            part += (n as i64 + 2) * 10;
            any = true;
        } else if *w == "hundred" {
            part = part.max(1) * 100;
            any = true;
        } else if ["thousand", "grand"].contains(w) {
            whole += part.max(1) * 1_000;
            part = 0;
            any = true;
            if *w == "grand" {
                out.push((whole * 100, ""));
                (whole, part, any) = (0, 0, false);
            }
        } else if ["a", "and"].contains(w)
            && (any
                || words
                    .get(i + 1)
                    .is_some_and(|n| ["hundred", "thousand", "grand"].contains(n)))
        {
        } else {
            if any && let Some(m) = money_after(w) {
                out.push(((whole + part) * 100, m));
            }
            (whole, part, any) = (0, 0, false);
        }
    }
    out
}

// ---------------------------------------------------------------- a password, as it is said

/// 「The password is letmein」: said in words, where [`crate::outgoing::looks_secret`] goes by the look
/// of the thing itself.
pub fn secret(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    static W: Cell = OnceLock::new();
    if re(&W, r"(?i)(?:^|[^a-z0-9])[a-z]:\\(?:users|windows|program)")
        .is_some_and(|r| r.is_match(s))
    {
        return true;
    }
    let t = low(s);
    let plain = [
        "a",
        "an",
        "the",
        "not",
        "no",
        "never",
        "required",
        "needed",
        "necessary",
        "wrong",
        "right",
        "safe",
        "something",
        "secret",
        "private",
        "always",
        "sent",
        "on",
        "in",
        "for",
        "from",
        "stored",
        "kept",
        "only",
        "my",
        "your",
        "their",
        "case",
        "too",
        "up",
        "reset",
        "changed",
        "expired",
        "optional",
        "at",
        "different",
        "weak",
        "strong",
        "important",
        "hidden",
        "missing",
        "shared",
        "correct",
        "incorrect",
        "just",
        "really",
        "also",
        "what",
        "where",
        "that",
        "it",
        "to",
        "by",
        "good",
        "valid",
        "invalid",
        "available",
        "set",
        "mandatory",
        "encrypted",
        "saved",
        "nothing",
        "empty",
        "and",
        "or",
        "so",
        "out",
        "yours",
        "theirs",
        "mine",
        "long",
        "short",
        "easy",
        "hard",
        "complicated",
        "gone",
        "still",
        "all",
        "one",
        "protected",
        "emailed",
        "texted",
    ];
    re(&R, r#"\b(?:password|passcode|pass ?phrase|pin(?: code| number)?|pw|(?:login|verification|access|door|gate|security|entry) code|api key|secret key|access token)\b(?: (?:for|to|of|on) [a-z0-9' ]{1,30}?)?\s?(?:is|was|=|:|will be)\s?(?:set to |now |currently |still )?["'`]?([^\s"'`,;?]{3,})"#)
        .is_some_and(|r| {
            r.captures_iter(&t).any(|c| {
                let w = c[1].trim_end_matches(['.', '!', ')']);
                !plain.contains(&w)
            })
        })
}
