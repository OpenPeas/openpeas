//! Language data for [`crate::outgoing`].

/// A secret said in Chinese: "password / key / token / code" followed by a value.
pub const SECRET_RULES_ZH: [&str; 3] = [
    r#"(?:密码|口令|密钥|秘钥|私钥|令牌|验证码)["'”’」』]? ?[=:：] ?["'“‘「『]?[!-~]{3}"#,
    r#"(?:密码|口令|密钥|秘钥|私钥|令牌|验证码) ?(?:就是|是|为|叫) ?["'“‘「『]?[!-~]{3}"#,
    // Without a colon or "is": only what looks like one (a digit in it, or long).
    r#"(?:密码|口令|密钥|秘钥|私钥|令牌|验证码) *["'“‘「『]?(?:[!-~]{0,20}[0-9][!-~]{3}|[!-~]{3,20}[0-9]|[!-~]{8})"#,
];
