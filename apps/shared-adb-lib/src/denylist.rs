//! ADB command denylist.
//!
//! Single source of truth for blocked commands. Used by both the
//! agent worker and Android device (via JNI).

use std::fmt;

/// Validation error when a command is blocked.
#[derive(Debug, Clone)]
pub struct ValidationError {
    pub command: String,
    pub reason: String,
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Blocked command '{}': {}", self.command, self.reason)
    }
}

impl std::error::Error for ValidationError {}

/// Exact commands that are always blocked.
const BLOCKED_COMMANDS: &[&str] = &[
    "rm",
    "mv",
    "su",
    "reboot",
    "wipe",
    "factory_reset",
    "shutdown",
    "sh",
    "bash",
    "ash",
    "exec",
    "busybox",
    "chmod",
    "chown",
    "mount",
    "umount",
    "dd",
    "mkfs",
    "kill",
    "killall",
    "mksh",
    "toybox",
    "dash",
    "ksh",
    "zsh",
    "eval",
    "source",
    ".",
    "xargs",
];

/// Command and subcommand prefixes that are blocked.
const BLOCKED_PREFIXES: &[(&str, &str)] = &[
    ("pm", "uninstall"),
    ("pm", "clear"),
    ("pm", "disable"),
    ("pm", "install"),
    ("settings", "put"),
    ("settings", "delete"),
    ("am", "broadcast"),
    ("content", "insert"),
    ("content", "delete"),
    ("content", "update"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuoteState {
    None,
    Single,
    Double,
}

fn blocked(command: &str, reason: impl Into<String>) -> ValidationError {
    ValidationError {
        command: command.to_string(),
        reason: reason.into(),
    }
}

/// Check if a single command (already split from a chain) is blocked.
pub fn is_blocked(command: &str) -> bool {
    validate_command(command).is_err()
}

/// Validate a single command against the denylist.
/// Returns Ok(()) if the command is safe, Err(ValidationError) if blocked.
pub fn validate_command(command: &str) -> Result<(), ValidationError> {
    let trimmed = command.trim_matches([' ', '\t']);
    if trimmed.is_empty() {
        return Ok(());
    }

    check_metacharacters(trimmed)?;

    let words = tokenize_shell_words(trimmed);
    let Some(cmd_idx) = resolve_effective_command(&words, trimmed)? else {
        return Ok(());
    };

    let lower_cmd = words[cmd_idx].to_lowercase();
    let basename = command_basename(&lower_cmd);

    for blocked_cmd in BLOCKED_COMMANDS {
        if lower_cmd == *blocked_cmd || basename == *blocked_cmd {
            return Err(blocked(
                trimmed,
                format!("'{}' is a blocked command", blocked_cmd),
            ));
        }
    }

    let mut sub_idx = cmd_idx + 1;
    if basename == "settings" {
        while let Some(arg) = words.get(sub_idx) {
            let lower_arg = arg.to_lowercase();
            if lower_arg == "--user" {
                sub_idx = sub_idx.saturating_add(2);
            } else if lower_arg.starts_with("--user=") {
                sub_idx = sub_idx.saturating_add(1);
            } else {
                break;
            }
        }
    }

    if let Some(sub_word) = words.get(sub_idx) {
        let subcmd = sub_word.to_lowercase();
        for &(blocked_cmd, blocked_sub) in BLOCKED_PREFIXES {
            if basename == blocked_cmd && subcmd.starts_with(blocked_sub) {
                return Err(blocked(
                    trimmed,
                    format!(
                        "'{} {}' is a blocked command prefix",
                        blocked_cmd, blocked_sub
                    ),
                ));
            }
        }
    }

    Ok(())
}

fn command_basename(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or(word)
}

fn is_posix_dollar_expansion_start(ch: char) -> bool {
    ch.is_ascii_alphanumeric()
        || matches!(
            ch,
            '_' | '{' | '(' | '[' | '*' | '@' | '?' | '#' | '$' | '!' | '-'
        )
}

fn check_metacharacters(input: &str) -> Result<(), ValidationError> {
    for ch in input.chars() {
        match ch {
            '\n' => return Err(blocked(input, "shell metacharacter '\\n' is not allowed")),
            '\r' => return Err(blocked(input, "shell metacharacter '\\r' is not allowed")),
            '\0' => return Err(blocked(input, "shell metacharacter '\\0' is not allowed")),
            _ => {}
        }
    }

    let mut quote = QuoteState::None;
    let mut chars = input.char_indices();
    while let Some((_i, ch)) = chars.next() {
        match quote {
            QuoteState::Single => {
                // INVARIANT: In POSIX sh, backslash is literal inside single quotes.
                if ch == '\'' {
                    quote = QuoteState::None;
                }
            }
            QuoteState::Double => match ch {
                '\\' => {
                    if chars.next().is_none() {
                        return Err(blocked(input, "unclosed double quote is not allowed"));
                    }
                }
                '"' => {
                    quote = QuoteState::None;
                }
                '`' => {
                    return Err(blocked(input, "shell metacharacter '`' is not allowed"));
                }
                '$' => {
                    if let Some(next) = chars.as_str().chars().next() {
                        if next == '(' {
                            return Err(blocked(input, "shell metacharacter '$(' is not allowed"));
                        }
                        if next == '{' {
                            return Err(blocked(input, "shell metacharacter '${' is not allowed"));
                        }
                        if is_posix_dollar_expansion_start(next) {
                            return Err(blocked(input, "shell expansion '$' is not allowed"));
                        }
                    }
                }
                _ => {}
            },
            QuoteState::None => match ch {
                '\\' => {
                    if chars.next().is_none() {
                        return Err(blocked(input, "trailing backslash is not allowed"));
                    }
                }
                '\'' => {
                    quote = QuoteState::Single;
                }
                '"' => {
                    quote = QuoteState::Double;
                }
                '`' => {
                    return Err(blocked(input, "shell metacharacter '`' is not allowed"));
                }
                '$' => {
                    if let Some(next) = chars.as_str().chars().next() {
                        if next == '(' {
                            return Err(blocked(input, "shell metacharacter '$(' is not allowed"));
                        }
                        if next == '{' {
                            return Err(blocked(input, "shell metacharacter '${' is not allowed"));
                        }
                        if is_posix_dollar_expansion_start(next) || matches!(next, '\'' | '"') {
                            return Err(blocked(input, "shell expansion '$' is not allowed"));
                        }
                    }
                }
                '>' | '<' | ';' | '|' | '&' | '(' | ')' => {
                    return Err(blocked(
                        input,
                        format!("shell metacharacter '{}' is not allowed", ch),
                    ));
                }
                _ => {}
            },
        }
    }

    match quote {
        QuoteState::None => Ok(()),
        QuoteState::Single => Err(blocked(input, "unclosed single quote is not allowed")),
        QuoteState::Double => Err(blocked(input, "unclosed double quote is not allowed")),
    }
}

fn tokenize_shell_words(input: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut in_word = false;
    let mut quote = QuoteState::None;
    let mut chars = input.chars();

    while let Some(ch) = chars.next() {
        match quote {
            QuoteState::Single => {
                if ch == '\'' {
                    quote = QuoteState::None;
                } else {
                    current.push(ch);
                }
            }
            QuoteState::Double => match ch {
                '"' => {
                    quote = QuoteState::None;
                }
                '\\' => {
                    if let Some(next) = chars.next() {
                        if matches!(next, '"' | '\\' | '$' | '`') {
                            current.push(next);
                        } else {
                            current.push('\\');
                            current.push(next);
                        }
                    }
                }
                _ => current.push(ch),
            },
            QuoteState::None => match ch {
                ' ' | '\t' => {
                    if in_word {
                        words.push(std::mem::take(&mut current));
                        in_word = false;
                    }
                }
                '\'' => {
                    in_word = true;
                    quote = QuoteState::Single;
                }
                '"' => {
                    in_word = true;
                    quote = QuoteState::Double;
                }
                '\\' => {
                    in_word = true;
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                }
                _ => {
                    in_word = true;
                    current.push(ch);
                }
            },
        }
    }

    if in_word {
        words.push(current);
    }

    words
}

fn is_env_assignment(word: &str) -> bool {
    let Some((name, _value)) = word.split_once('=') else {
        return false;
    };
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn consume_option_value(
    words: &[String],
    idx: usize,
    opt: &str,
    wrapper: &str,
    input: &str,
) -> Result<usize, ValidationError> {
    if idx + 1 >= words.len() {
        return Err(blocked(
            input,
            format!("'{}' option '{}' requires a value", wrapper, opt),
        ));
    }
    Ok(idx + 2)
}

fn resolve_effective_command(
    words: &[String],
    input: &str,
) -> Result<Option<usize>, ValidationError> {
    let mut idx = 0;
    while idx < words.len() {
        while idx < words.len() && is_env_assignment(&words[idx]) {
            idx += 1;
        }
        let Some(word) = words.get(idx) else {
            return Ok(None);
        };
        let lower = word.to_lowercase();
        let basename = command_basename(&lower);
        match basename {
            "env" => {
                idx = unwrap_env(words, idx + 1, input)?;
            }
            "command" | "builtin" | "nohup" => {
                idx = unwrap_simple_wrapper(words, idx + 1);
            }
            "time" => {
                idx = unwrap_time(words, idx + 1, input)?;
            }
            "nice" => {
                idx = unwrap_nice(words, idx + 1, input)?;
            }
            "timeout" => {
                idx = unwrap_timeout(words, idx + 1, input)?;
            }
            "!" | "{" | "if" | "then" | "elif" | "else" | "do" | "while" | "until" => {
                idx += 1;
            }
            _ => return Ok(Some(idx)),
        }
    }
    Ok(None)
}

fn unwrap_env(words: &[String], mut idx: usize, input: &str) -> Result<usize, ValidationError> {
    while let Some(arg) = words.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if arg == "-" {
            idx += 1;
            continue;
        }
        if !arg.starts_with('-') {
            break;
        }
        if arg == "--split-string" || arg.starts_with("--split-string=") {
            return Err(blocked(input, "'env -S' / '--split-string' is not allowed"));
        }
        if let Some(long) = arg.strip_prefix("--") {
            if matches!(long, "ignore-environment" | "null" | "debug")
                || long.starts_with("unset=")
                || long.starts_with("chdir=")
                || long.starts_with("argv0=")
                || long == "default-signal"
                || long.starts_with("default-signal=")
                || long == "ignore-signal"
                || long.starts_with("ignore-signal=")
                || long == "block-signal"
                || long.starts_with("block-signal=")
            {
                idx += 1;
                continue;
            }
            if matches!(long, "unset" | "chdir" | "argv0") {
                idx = consume_option_value(words, idx, arg, "env", input)?;
                continue;
            }
            return Err(blocked(
                input,
                format!("unsupported 'env' option '{}' is not allowed", arg),
            ));
        }

        let Some(short) = arg.strip_prefix('-') else {
            break;
        };
        let mut takes_next = false;
        let mut chars = short.chars();
        while let Some(flag) = chars.next() {
            match flag {
                'S' => {
                    return Err(blocked(input, "'env -S' / '--split-string' is not allowed"));
                }
                'i' | '0' | 'v' => {}
                'u' | 'C' | 'a' => {
                    if chars.as_str().is_empty() {
                        takes_next = true;
                    }
                    break;
                }
                _ => {
                    return Err(blocked(
                        input,
                        format!("unsupported 'env' option '{}' is not allowed", arg),
                    ));
                }
            }
        }
        if takes_next {
            idx = consume_option_value(words, idx, arg, "env", input)?;
        } else {
            idx += 1;
        }
    }
    Ok(idx)
}

fn unwrap_simple_wrapper(words: &[String], mut idx: usize) -> usize {
    while let Some(arg) = words.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if arg.starts_with('-') && arg.len() > 1 {
            idx += 1;
            continue;
        }
        break;
    }
    idx
}

fn unwrap_time(words: &[String], mut idx: usize, input: &str) -> Result<usize, ValidationError> {
    while let Some(arg) = words.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            if matches!(long, "format" | "output") {
                idx = consume_option_value(words, idx, arg, "time", input)?;
            } else {
                idx += 1;
            }
            continue;
        }
        let Some(short) = arg.strip_prefix('-') else {
            break;
        };
        let mut takes_next = false;
        let mut chars = short.chars();
        while let Some(flag) = chars.next() {
            if matches!(flag, 'f' | 'o') {
                if chars.as_str().is_empty() {
                    takes_next = true;
                }
                break;
            }
        }
        if takes_next {
            idx = consume_option_value(words, idx, arg, "time", input)?;
        } else {
            idx += 1;
        }
    }
    Ok(idx)
}

fn is_nice_numeric_flag(arg: &str) -> bool {
    let Some(rest) = arg.strip_prefix('-') else {
        return false;
    };
    let digits = rest
        .strip_prefix('-')
        .or_else(|| rest.strip_prefix('+'))
        .unwrap_or(rest);
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

fn unwrap_nice(words: &[String], mut idx: usize, input: &str) -> Result<usize, ValidationError> {
    while let Some(arg) = words.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            break;
        }
        if arg == "-n" || arg == "--adjustment" {
            idx = consume_option_value(words, idx, arg, "nice", input)?;
            continue;
        }
        if arg.starts_with("-n") || arg.starts_with("--adjustment=") || is_nice_numeric_flag(arg) {
            idx += 1;
            continue;
        }
        return Err(blocked(
            input,
            format!("unsupported 'nice' option '{}' is not allowed", arg),
        ));
    }
    Ok(idx)
}

fn unwrap_timeout(words: &[String], mut idx: usize, input: &str) -> Result<usize, ValidationError> {
    while let Some(arg) = words.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            if matches!(long, "preserve-status" | "foreground" | "verbose")
                || long.starts_with("signal=")
                || long.starts_with("kill-after=")
            {
                idx += 1;
                continue;
            }
            if matches!(long, "signal" | "kill-after") {
                idx = consume_option_value(words, idx, arg, "timeout", input)?;
                continue;
            }
            return Err(blocked(
                input,
                format!("unsupported 'timeout' option '{}' is not allowed", arg),
            ));
        }

        let Some(short) = arg.strip_prefix('-') else {
            break;
        };
        let mut takes_next = false;
        let mut chars = short.chars();
        while let Some(flag) = chars.next() {
            match flag {
                'v' => {}
                's' | 'k' => {
                    if chars.as_str().is_empty() {
                        takes_next = true;
                    }
                    break;
                }
                _ => {
                    return Err(blocked(
                        input,
                        format!("unsupported 'timeout' option '{}' is not allowed", arg),
                    ));
                }
            }
        }
        if takes_next {
            idx = consume_option_value(words, idx, arg, "timeout", input)?;
        } else {
            idx += 1;
        }
    }

    if idx < words.len() {
        idx += 1;
    }
    Ok(idx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ios_ffi, parse_and_validate};

    #[test]
    fn blocks_single_quote_backslash_chain_escape() {
        assert!(parse_and_validate("echo 'a\\'; reboot; echo 'b'").is_err());
        assert!(parse_and_validate("echo 'a\\' && rm -rf /").is_err());
        assert!(parse_and_validate("echo 'a\\'| su").is_err());
    }

    #[test]
    fn blocks_double_quoted_command_substitution() {
        assert!(validate_command(r#"echo "$(reboot)""#).is_err());
        assert!(validate_command(r#"echo "`reboot`""#).is_err());
        assert!(parse_and_validate(r#"echo "$(reboot)""#).is_err());
        assert!(parse_and_validate(r#"echo "`reboot`""#).is_err());
    }

    #[test]
    fn blocks_path_and_whitespace_prefix_normalization_bypasses() {
        assert!(validate_command("/system/bin/pm uninstall com.x").is_err());
        assert!(validate_command("pm  uninstall com.x").is_err());
        assert!(validate_command("pm\tuninstall com.x").is_err());
        assert!(validate_command("/system/bin/pm\t  clear com.x").is_err());
        assert!(validate_command("pm disable-user 0 com.x").is_err());
        assert!(validate_command("pm install-create").is_err());
        assert!(validate_command("settings   put global adb_enabled 0").is_err());
        assert!(validate_command("settings --user 0 put global x 1").is_err());
        assert!(validate_command("settings --user=0 delete global x").is_err());
        assert!(validate_command("/system/bin/am  broadcast -a foo").is_err());
        assert!(validate_command("content\tinsert --uri content://x").is_err());
        assert!(validate_command("content  delete --uri content://x").is_err());
        assert!(validate_command("content  update --uri content://x").is_err());
    }

    #[test]
    fn handles_double_quote_and_single_quote_escape_tricks() {
        assert!(validate_command(r#"echo "\\$(reboot)""#).is_err());
        assert!(validate_command(r#"echo "\\\\$(reboot)""#).is_err());
        assert!(validate_command(r#"echo "\"$(reboot)\"""#).is_err());
        assert!(validate_command(r#"echo "\\`reboot`""#).is_err());
        assert!(validate_command("echo 'a\\'$(reboot)").is_err());
        assert!(validate_command("echo 'a\\'`reboot`").is_err());
        assert!(parse_and_validate(r#"echo "a\\" && reboot"#).is_err());
        assert!(parse_and_validate(r#"echo "a\" && reboot"#).is_err());

        assert!(parse_and_validate(r#"echo "a\" && reboot""#).is_ok());
        assert!(validate_command(r#"echo "\$(literal)""#).is_ok());
        assert!(validate_command(r#"echo "\\\$(literal)""#).is_ok());
        assert!(validate_command(r#"echo "\`literal\`""#).is_ok());
        assert!(validate_command("echo 'a\\'").is_ok());
        assert!(validate_command("echo 'a'\\''b'").is_ok());
        assert!(validate_command("echo '$(literal)'").is_ok());
        assert!(validate_command("echo '`literal`'").is_ok());

        assert!(validate_command("echo 'a\\''").is_err());
    }

    #[test]
    fn blocks_dollar_expansions_outside_single_quotes() {
        assert!(validate_command("pm${IFS}uninstall").is_err());
        assert!(validate_command("pm$IFS").is_err());
        assert!(validate_command(r#"echo "$VAR""#).is_err());
        assert!(validate_command(r#"echo "${VAR}""#).is_err());
        assert!(validate_command(r#"echo "$1""#).is_err());
        assert!(validate_command(r#"echo "$@""#).is_err());
        assert!(validate_command(r#"echo "$*""#).is_err());
        assert!(validate_command(r#"echo "$?""#).is_err());
        assert!(validate_command(r#"echo "$#""#).is_err());
        assert!(validate_command(r#"echo "$$""#).is_err());
        assert!(validate_command(r#"echo "$!""#).is_err());
        assert!(validate_command(r#"echo "$-""#).is_err());
        assert!(validate_command(r#"echo "$_foo""#).is_err());
        assert!(validate_command(r#"echo "$[1+1]""#).is_err());
        assert!(validate_command(r"echo $'\x72\x6d'").is_err());
        assert!(validate_command(r#"echo $"rm""#).is_err());

        assert!(validate_command("echo 'price $10'").is_ok());
        assert!(validate_command(r#"echo "price \$10""#).is_ok());
        assert!(validate_command(r#"echo "price $""#).is_ok());
        assert!(validate_command(r#"echo "price $ ""#).is_ok());
    }

    #[test]
    fn fails_closed_on_unclosed_quotes_trailing_backslash_and_control_chars() {
        assert!(validate_command("echo 'a").is_err());
        assert!(validate_command("echo \"a").is_err());
        assert!(validate_command("echo a\\").is_err());
        assert!(validate_command("echo \"a\\").is_err());
        assert!(validate_command("echo a\nreboot").is_err());
        assert!(validate_command("echo 'a\nreboot'").is_err());
        assert!(validate_command("echo \"a\nreboot\"").is_err());
        assert!(validate_command("echo a\\\nreboot").is_err());
        assert!(validate_command("echo a\rreboot").is_err());
        assert!(validate_command("echo 'a\rreboot'").is_err());
        assert!(validate_command("echo a\0b").is_err());
        assert!(validate_command("echo 'a\0b'").is_err());
        assert!(validate_command("\n").is_err());
        assert!(parse_and_validate("echo a\nreboot").is_err());
        assert!(parse_and_validate("echo a;\nreboot").is_err());
        assert!(parse_and_validate("echo a\n").is_err());
    }

    #[test]
    fn blocks_unquoted_separators_redirections_and_subshells_directly() {
        assert!(validate_command("com.apple.Preferences; reboot").is_err());
        assert!(validate_command("com.apple.Preferences | id").is_err());
        assert!(validate_command("com.apple.Preferences & id").is_err());
        assert!(validate_command("com.apple.Preferences && id").is_err());
        assert!(validate_command("com.apple.Preferences || id").is_err());
        assert!(validate_command("echo a > /tmp/out").is_err());
        assert!(validate_command("echo a < /tmp/in").is_err());
        assert!(validate_command("(reboot)").is_err());
        assert!(parse_and_validate("{ reboot; }").is_err());
        assert!(validate_command("! reboot").is_err());
        assert!(parse_and_validate("if reboot; then echo ok; fi").is_err());
        assert!(parse_and_validate("if true; then reboot; fi").is_err());
    }

    #[test]
    fn blocks_quote_and_escape_token_obfuscation() {
        assert!(validate_command(r#""rm" -rf /"#).is_err());
        assert!(validate_command("'rm' -rf /").is_err());
        assert!(validate_command(r"r\m -rf /").is_err());
        assert!(validate_command("r''m -rf /").is_err());
        assert!(validate_command(r#"p""m "uninstall" com.x"#).is_err());
        assert!(validate_command(r"/system/bin/r\m -rf /").is_err());
        assert!(validate_command(r#"s''ettings --user 0 "put" global x 1"#).is_err());
    }

    #[test]
    fn blocks_env_assignments_wrappers_and_alternate_shells() {
        assert!(validate_command("FOO=1 rm -rf /").is_err());
        assert!(validate_command("FOO=1 BAR=2 /system/bin/pm uninstall com.x").is_err());
        assert!(validate_command("env rm -rf /").is_err());
        assert!(validate_command("env -i FOO=1 /system/bin/pm uninstall com.x").is_err());
        assert!(validate_command("env -u PATH rm -rf /").is_err());
        assert!(validate_command("env -uPATH rm -rf /").is_err());
        assert!(validate_command(r#"env -u "" rm -rf /"#).is_err());
        assert!(validate_command("env -C /tmp rm -rf /").is_err());
        assert!(validate_command("env --unset=PATH --chdir=/tmp rm -rf /").is_err());
        assert!(validate_command("env - rm -rf /").is_err());
        assert!(validate_command("env -- FOO=1 rm -rf /").is_err());
        assert!(validate_command(r#"env -S "rm -rf /""#).is_err());
        assert!(validate_command(r#"env -iS "rm -rf /""#).is_err());
        assert!(validate_command(r#"env --split-string="rm -rf /""#).is_err());
        assert!(validate_command(r#"env --split-string "rm -rf /""#).is_err());
        assert!(validate_command(r#"env --sp="rm -rf /""#).is_err());

        assert!(validate_command("command -p rm -rf /").is_err());
        assert!(validate_command("command -p -- rm -rf /").is_err());
        assert!(validate_command("builtin eval id").is_err());
        assert!(validate_command("nohup reboot").is_err());
        assert!(validate_command("time -p reboot").is_err());
        assert!(validate_command(r#"/usr/bin/time -f "%e" rm -rf /"#).is_err());
        assert!(validate_command("timeout 5 reboot").is_err());
        assert!(validate_command("timeout -s KILL -k 2 5 reboot").is_err());
        assert!(validate_command(
            "timeout --signal=9 --kill-after=2 --preserve-status --foreground 5 reboot"
        )
        .is_err());
        assert!(validate_command("timeout -- 5 reboot").is_err());
        assert!(validate_command("nice -n 10 rm -rf /").is_err());
        assert!(validate_command("nice -n10 rm -rf /").is_err());
        assert!(validate_command("nice --adjustment=10 rm -rf /").is_err());
        assert!(validate_command("nice -10 rm -rf /").is_err());
        assert!(validate_command(
            "env -i nohup timeout 5 nice -n 10 command -p /system/bin/pm uninstall com.x"
        )
        .is_err());

        assert!(validate_command("toybox rm").is_err());
        assert!(validate_command("mksh -c id").is_err());
        assert!(validate_command("dash -c id").is_err());
        assert!(validate_command("ksh -c id").is_err());
        assert!(validate_command("zsh -c id").is_err());
        assert!(validate_command("eval id").is_err());
        assert!(validate_command("source /tmp/x").is_err());
        assert!(validate_command(". /tmp/x").is_err());
        assert!(validate_command("xargs rm").is_err());
    }

    #[test]
    fn allows_valid_commands_ios_fields_and_typed_text() {
        assert!(validate_command("env").is_ok());
        assert!(validate_command("env -i").is_ok());
        assert!(validate_command("env FOO=1").is_ok());
        assert!(validate_command("dumpsys window").is_ok());
        assert!(validate_command("pm list packages").is_ok());
        assert!(validate_command("settings get global adb_enabled").is_ok());
        assert!(validate_command("settings --user 0 get global adb_enabled").is_ok());
        assert!(validate_command("am start -n com.example/.Main").is_ok());
        assert!(validate_command("input tap 100 200").is_ok());
        assert!(
            parse_and_validate("echo 'hello world' && getprop ro.build.version.release").is_ok()
        );
        assert!(validate_command("echo 'price $10'").is_ok());
        assert!(validate_command(r#"echo "\$(safe)""#).is_ok());
        assert!(validate_command("com.apple.Preferences").is_ok());
        assert!(validate_command("100,200,300,400").is_ok());
        assert!(validate_command("{{0,0},{390,844}}").is_ok());
        assert!(ios_ffi::validate_ios_text("hello $(world)\nline 2\t!").is_ok());
    }
}
