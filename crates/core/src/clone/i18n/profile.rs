//! Language data for the clone's profile (`clone/profile.rs`): the professions whose judgement is
//! held back, as people write them.

/// The professions with a switch: (English name, the name stored in the profile and sent to the
/// phone and the Mac, as older versions wrote it, how people write it).
pub const PROFESSIONS: [(&str, &str, &[&str]); 4] = [
    (
        "lawyer",
        "律师",
        &["律师", "法务", "律所", "lawyer", "attorney", "law firm"],
    ),
    (
        "doctor",
        "医生",
        &[
            "医生",
            "大夫",
            "医师",
            "诊所",
            "牙医",
            "药师",
            "physician",
            "dentist",
            "pharmacist",
            "medical doctor",
            "i'm a doctor",
            "i am a doctor",
        ],
    ),
    (
        "accountant",
        "会计",
        &[
            "会计",
            "税务师",
            "审计师",
            "报税",
            "accountant",
            "cpa",
            "tax preparer",
        ],
    ),
    (
        "financial advisor",
        "理财顾问",
        &[
            "理财",
            "投资顾问",
            "财务顾问",
            "基金经理",
            "证券",
            "保险经纪",
            "financial advisor",
            "financial adviser",
            "financial planner",
        ],
    ),
];
