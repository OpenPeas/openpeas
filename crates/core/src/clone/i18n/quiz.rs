//! Language data for the quiz (`clone/build_quiz.rs`): what people type to pick one of the three.

/// What picks the first, second, third... choice, besides its own words (English and Chinese).
pub const CHOICE_NAMES: [&[&str]; 6] = [
    &[
        "1",
        "a",
        "一",
        "第一句",
        "第一个",
        "first",
        "thefirst",
        "one",
        "1st",
        "thefirstone",
    ],
    &[
        "2",
        "b",
        "二",
        "第二句",
        "第二个",
        "second",
        "thesecond",
        "two",
        "2nd",
        "thesecondone",
    ],
    &[
        "3",
        "c",
        "三",
        "第三句",
        "第三个",
        "third",
        "thethird",
        "three",
        "3rd",
        "thethirdone",
    ],
    &["4", "d", "四", "第四个"],
    &["5", "e", "五", "第五个"],
    &["6", "f", "六", "第六个"],
];
