//! Command chain parser.

/// A single command extracted from a chain.
#[derive(Debug, Clone, PartialEq)]
pub struct ChainedCommand {
    /// The trimmed command string.
    pub command: String,
    /// The operator that follows this command, if present.
    pub operator: Option<ChainOperator>,
}

/// Shell chain operators.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ChainOperator {
    /// `&&` — execute next only if this succeeds
    And,
    /// `||` — execute next only if this fails
    Or,
    /// `;` — execute next unconditionally
    Seq,
    /// `|` — pipe stdout of this command to stdin of next
    Pipe,
    /// `&` — background the command (treated as separator for validation)
    Background,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuoteState {
    None,
    Single,
    Double,
}

/// Split on unquoted, unescaped `&&`, `||`, `;`, `|` and `&`.
/// Follows POSIX quoting: backslash is literal inside single quotes,
/// escapes the next character inside double quotes and outside quotes.
/// Raw newlines and carriage returns are preserved so validation rejects them.
pub fn parse_chain(raw: &str) -> Vec<ChainedCommand> {
    let mut commands = Vec::new();
    let mut push = |part: &str, operator| {
        let command = part.trim_matches([' ', '\t']);
        if !command.is_empty() {
            commands.push(ChainedCommand {
                command: command.to_owned(),
                operator,
            });
        }
    };

    let mut start = 0;
    let mut quote = QuoteState::None;
    let mut chars = raw.char_indices();
    while let Some((i, ch)) = chars.next() {
        match quote {
            QuoteState::Single => {
                // INVARIANT: In POSIX sh, backslash is literal inside single quotes.
                if ch == '\'' {
                    quote = QuoteState::None;
                }
            }
            QuoteState::Double => match ch {
                '\\' => {
                    chars.next();
                }
                '"' => {
                    quote = QuoteState::None;
                }
                _ => {}
            },
            QuoteState::None => {
                let operator = match ch {
                    '\\' => {
                        chars.next();
                        continue;
                    }
                    '\'' => {
                        quote = QuoteState::Single;
                        continue;
                    }
                    '"' => {
                        quote = QuoteState::Double;
                        continue;
                    }
                    '&' if chars.as_str().starts_with('&') => {
                        chars.next();
                        ChainOperator::And
                    }
                    '|' if chars.as_str().starts_with('|') => {
                        chars.next();
                        ChainOperator::Or
                    }
                    '&' => ChainOperator::Background,
                    '|' => ChainOperator::Pipe,
                    ';' => ChainOperator::Seq,
                    _ => continue,
                };
                push(&raw[start..i], Some(operator));
                start = raw.len() - chars.as_str().len();
            }
        }
    }
    push(&raw[start..], None);
    commands
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_standard_chain_operators() {
        let parsed = parse_chain("echo one && echo two || echo three ; echo four | grep four &");
        assert_eq!(
            parsed,
            vec![
                ChainedCommand {
                    command: "echo one".to_owned(),
                    operator: Some(ChainOperator::And),
                },
                ChainedCommand {
                    command: "echo two".to_owned(),
                    operator: Some(ChainOperator::Or),
                },
                ChainedCommand {
                    command: "echo three".to_owned(),
                    operator: Some(ChainOperator::Seq),
                },
                ChainedCommand {
                    command: "echo four".to_owned(),
                    operator: Some(ChainOperator::Pipe),
                },
                ChainedCommand {
                    command: "grep four".to_owned(),
                    operator: Some(ChainOperator::Background),
                },
            ]
        );
    }

    #[test]
    fn posix_single_quotes_treat_backslash_as_literal() {
        let parsed = parse_chain("echo 'a\\'; reboot; echo 'b'");
        assert_eq!(
            parsed,
            vec![
                ChainedCommand {
                    command: "echo 'a\\'".to_owned(),
                    operator: Some(ChainOperator::Seq),
                },
                ChainedCommand {
                    command: "reboot".to_owned(),
                    operator: Some(ChainOperator::Seq),
                },
                ChainedCommand {
                    command: "echo 'b'".to_owned(),
                    operator: None,
                },
            ]
        );
    }

    #[test]
    fn posix_escaped_single_quote_between_single_quoted_spans() {
        let parsed = parse_chain("echo 'a'\\''b' && getprop ro.build.version.release");
        assert_eq!(
            parsed,
            vec![
                ChainedCommand {
                    command: "echo 'a'\\''b'".to_owned(),
                    operator: Some(ChainOperator::And),
                },
                ChainedCommand {
                    command: "getprop ro.build.version.release".to_owned(),
                    operator: None,
                },
            ]
        );
    }

    #[test]
    fn double_quotes_respect_escaped_quote_and_escaped_backslash() {
        let kept_quoted = parse_chain(r#"echo "a\" && reboot""#);
        assert_eq!(
            kept_quoted,
            vec![ChainedCommand {
                command: r#"echo "a\" && reboot""#.to_owned(),
                operator: None,
            }]
        );

        let split_after_escaped_backslash = parse_chain(r#"echo "a\\" && reboot"#);
        assert_eq!(
            split_after_escaped_backslash,
            vec![
                ChainedCommand {
                    command: r#"echo "a\\""#.to_owned(),
                    operator: Some(ChainOperator::And),
                },
                ChainedCommand {
                    command: "reboot".to_owned(),
                    operator: None,
                },
            ]
        );
    }

    #[test]
    fn unquoted_backslash_escapes_next_character_only() {
        let escaped_semi = parse_chain(r"echo a\; reboot");
        assert_eq!(
            escaped_semi,
            vec![ChainedCommand {
                command: r"echo a\; reboot".to_owned(),
                operator: None,
            }]
        );

        let escaped_backslash = parse_chain(r"echo a\\; reboot");
        assert_eq!(
            escaped_backslash,
            vec![
                ChainedCommand {
                    command: r"echo a\\".to_owned(),
                    operator: Some(ChainOperator::Seq),
                },
                ChainedCommand {
                    command: "reboot".to_owned(),
                    operator: None,
                },
            ]
        );
    }

    #[test]
    fn preserves_raw_newlines_and_carriage_returns_without_splitting() {
        let with_nl = parse_chain("echo a\nreboot");
        assert_eq!(
            with_nl,
            vec![ChainedCommand {
                command: "echo a\nreboot".to_owned(),
                operator: None,
            }]
        );

        let with_cr = parse_chain("echo a\rreboot");
        assert_eq!(
            with_cr,
            vec![ChainedCommand {
                command: "echo a\rreboot".to_owned(),
                operator: None,
            }]
        );

        let trailing_nl = parse_chain("echo a\n");
        assert_eq!(
            trailing_nl,
            vec![ChainedCommand {
                command: "echo a\n".to_owned(),
                operator: None,
            }]
        );
    }
}
