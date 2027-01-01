//! Tolerant BibTeX reader for the reference index.
//!
//! Bibliographies are read while they are being edited, so one malformed entry
//! must not hide the others. Every entry is confined to the text before the
//! next line that starts an entry, and an unterminated value is confined to its
//! own line. All scans move forward only, which keeps the work linear.

use std::{collections::HashMap, sync::OnceLock};

use regex::Regex;

/// Bounds `@string` expansion so nested macros cannot grow exponentially.
const MAX_MACRO_VALUE_BYTES: usize = 1024;

#[derive(Debug)]
pub(super) struct RawEntry {
    pub(super) entry_type: String,
    pub(super) key: String,
    /// Byte offset of the entry's `@`.
    pub(super) offset: usize,
    fields: Vec<(String, String)>,
}

impl RawEntry {
    /// The first non-empty value of the field with exactly this lowercase name.
    pub(super) fn field(&self, name: &str) -> Option<&str> {
        self.fields
            .iter()
            .find(|(field, value)| field == name && !value.is_empty())
            .map(|(_, value)| value.as_str())
    }

    /// A field whose braces only group text, such as a year or an identifier.
    pub(super) fn plain_field(&self, name: &str) -> Option<String> {
        let value = self.field(name)?.replace(['{', '}'], "");
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_owned())
    }
}

pub(super) fn parse(content: &str) -> Vec<RawEntry> {
    let mut starts = line_entry_regex()
        .find_iter(content)
        .map(|found| found.end())
        .peekable();
    let mut macros = HashMap::new();
    let mut entries = Vec::new();
    let mut position = 0;

    while let Some(header) = entry_header_regex().captures_at(content, position) {
        let (Some(header_match), Some(entry_type)) = (header.get(0), header.get(1)) else {
            break;
        };
        let body_start = header_match.end();
        while starts.next_if(|start| *start <= body_start).is_some() {}
        // `starts` holds the end of each header; its `@` is the last one before it.
        let limit = starts
            .peek()
            .and_then(|end| content[..*end].rfind('@'))
            .unwrap_or(content.len());
        let mut scanner = Scanner {
            text: &content[..limit],
            position: body_start,
            close: if header_match.as_str().ends_with('(') {
                b')'
            } else {
                b'}'
            },
            broken: false,
        };
        let entry_type = entry_type.as_str().to_ascii_lowercase();
        match entry_type.as_str() {
            // BibTeX ignores only the word itself and keeps reading after it.
            "comment" => {}
            "preamble" => {
                scanner.value(&macros);
            }
            "string" => {
                for (name, value) in scanner.fields(&macros) {
                    if value.len() <= MAX_MACRO_VALUE_BYTES {
                        macros.insert(name, value);
                    }
                }
            }
            _ => {
                if let Some(key) = scanner.key() {
                    let fields = scanner.fields(&macros);
                    entries.push(RawEntry {
                        entry_type,
                        key,
                        offset: header_match.start(),
                        fields,
                    });
                }
            }
        }
        position = scanner.position;
    }

    entries
}

struct Scanner<'a> {
    text: &'a str,
    position: usize,
    close: u8,
    /// Set after an unterminated value; later values must end on their own line.
    broken: bool,
}

impl Scanner<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.position).copied()
    }

    fn skip_whitespace(&mut self) {
        while self.peek().is_some_and(|byte| byte.is_ascii_whitespace()) {
            self.position += 1;
        }
    }

    /// Reads up to an ASCII delimiter, so the slice ends on a char boundary.
    fn take_word(&mut self) -> &str {
        let start = self.position;
        while self.peek().is_some_and(|byte| {
            !byte.is_ascii_whitespace()
                && byte != self.close
                && !matches!(byte, b'{' | b'}' | b'"' | b'#' | b',' | b'=')
        }) {
            self.position += 1;
        }
        &self.text[start..self.position]
    }

    fn key(&mut self) -> Option<String> {
        self.skip_whitespace();
        let start = self.position;
        while self
            .peek()
            .is_some_and(|byte| !byte.is_ascii_whitespace() && byte != b',' && byte != self.close)
        {
            self.position += 1;
        }
        let key = self.text[start..self.position].to_owned();
        self.skip_whitespace();
        let terminated = self
            .peek()
            .is_some_and(|byte| byte == b',' || byte == self.close);
        (terminated && !key.is_empty()).then_some(key)
    }

    /// Reads `name = value` pairs through the entry's closing delimiter.
    fn fields(&mut self, macros: &HashMap<String, String>) -> Vec<(String, String)> {
        let mut fields = Vec::new();
        while let Some(byte) = self.peek() {
            if byte == self.close {
                self.position += 1;
                break;
            }
            let name = self.take_word().to_ascii_lowercase();
            if name.is_empty() {
                // A separator, or stray text in a malformed entry.
                if matches!(byte, b'{' | b'"') {
                    self.delimited();
                } else {
                    self.position += 1;
                }
                continue;
            }
            self.skip_whitespace();
            if self.peek() == Some(b'=') {
                self.position += 1;
                let value = self.value(macros);
                fields.push((name, value));
            }
        }
        fields
    }

    /// Reads a value, joining parts concatenated with `#`.
    fn value(&mut self, macros: &HashMap<String, String>) -> String {
        let mut value = String::new();
        loop {
            self.skip_whitespace();
            if matches!(self.peek(), Some(b'{' | b'"')) {
                value.push_str(self.delimited());
            } else {
                let word = self.take_word();
                // An unknown macro may be defined in another file (for example
                // IEEEabrv.bib), so its name is more useful than nothing.
                let part = macros
                    .get(&word.to_ascii_lowercase())
                    .map_or(word, String::as_str);
                if value.len() + part.len() <= MAX_MACRO_VALUE_BYTES {
                    value.push_str(part);
                }
            }
            self.skip_whitespace();
            if self.peek() != Some(b'#') {
                break;
            }
            self.position += 1;
        }
        collapse_whitespace(&value)
    }

    /// Reads a braced or quoted string, returning the text inside it.
    fn delimited(&mut self) -> &str {
        let text = self.text;
        let start = self.position + 1;
        if !self.broken {
            if let Some(end) = self.delimiter_end(text.len()) {
                // With nothing left to close the entry, the value has taken the
                // entry's own brace, so one is missing further up.
                if !text[end + 1..].trim_ascii_start().is_empty() {
                    self.position = end + 1;
                    return &text[start..end];
                }
            }
            self.broken = true;
        }
        let line_end = text[start..]
            .find('\n')
            .map_or(text.len(), |length| start + length);
        if let Some(end) = self.delimiter_end(line_end) {
            self.position = end + 1;
            return &text[start..end];
        }
        self.position = line_end;
        text[start..line_end].trim_end().trim_end_matches(',')
    }

    /// Finds the delimiter that closes the string opened at the current position.
    fn delimiter_end(&self, limit: usize) -> Option<usize> {
        let bytes = &self.text.as_bytes()[..limit];
        let close = if bytes[self.position] == b'"' {
            b'"'
        } else {
            b'}'
        };
        let mut depth = 0_usize;
        for (index, byte) in bytes.iter().enumerate().skip(self.position + 1) {
            match byte {
                _ if *byte == close && depth == 0 => return Some(index),
                b'{' => depth += 1,
                b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        None
    }
}

fn collapse_whitespace(value: &str) -> String {
    let mut collapsed = String::with_capacity(value.len());
    for word in value.split_whitespace() {
        if !collapsed.is_empty() {
            collapsed.push(' ');
        }
        collapsed.push_str(word);
    }
    collapsed
}

fn entry_header_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"@\s*(\w+)\s*[{(]").unwrap())
}

fn line_entry_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?m)^[ \t]*@\s*\w+\s*[{(]").unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(entries: &[RawEntry]) -> Vec<&str> {
        entries.iter().map(|entry| entry.key.as_str()).collect()
    }

    #[test]
    fn reads_quotes_concatenation_macros_and_parentheses() {
        let entries = parse(
            r#"@string{ieee = "IEEE " # {Trans.}}
@article(a, title = "A {"}quoted{"} word", journal = IEEE # " Robotics", month = jan)
@misc{b}
@misc{c, note = {user@example.com}, title = {한글 {제목}}}"#,
        );
        assert_eq!(keys(&entries), ["a", "b", "c"]);
        assert_eq!(entries[0].field("title"), Some(r#"A {"}quoted{"} word"#));
        assert_eq!(entries[0].field("journal"), Some("IEEE Trans. Robotics"));
        assert_eq!(entries[0].field("month"), Some("jan"));
        assert_eq!(entries[2].field("title"), Some("한글 {제목}"));
    }

    #[test]
    fn malformed_entries_keep_their_neighbours_and_other_fields() {
        let entries = parse(
            "@article{good, title = {One}}\n\
             @article{unclosed,\n title = {Two,\n author = {Ada},\n year = 2024\n}\n\
             @article{quote,\n title = \"Three,\n year = {2025}\n}\n\
             @article{, title = {No key}}\n\
             @article{nocomma\n title = {No comma}}\n\
             @article{missing, title {Four} year = 2026}\n\
             @article{last, title = {Five}}",
        );
        assert_eq!(
            keys(&entries),
            ["good", "unclosed", "quote", "missing", "last"]
        );
        assert_eq!(entries[1].field("title"), Some("Two"));
        assert_eq!(entries[1].field("author"), Some("Ada"));
        assert_eq!(entries[1].field("year"), Some("2024"));
        assert_eq!(entries[2].field("year"), Some("2025"));
        assert_eq!(entries[3].field("year"), Some("2026"));
        assert_eq!(entries[4].field("title"), Some("Five"));
    }

    #[test]
    fn nested_macros_stay_bounded() {
        let mut content = "@string{m0 = {0123456789}}\n".to_owned();
        for index in 1..64 {
            let previous = index - 1;
            content.push_str(&format!(
                "@string{{m{index} = m{previous} # m{previous}}}\n"
            ));
        }
        content.push_str("@misc{a, title = m63 # m6 # m6}");
        let entries = parse(&content);
        assert!(entries[0].field("title").unwrap().len() <= MAX_MACRO_VALUE_BYTES);
    }

    #[test]
    fn truncated_input_never_panics() {
        let content =
            "@string{s = {값}}\n@article{키, title = {가 {나}} # s # \"다\", year = 2024}";
        for (index, _) in content.char_indices() {
            parse(&content[..index]);
        }
    }
}
