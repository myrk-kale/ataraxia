//! A reader for shell command lines. It splits a command into the simple commands the shell would
//! run, following quotes, operators, command substitution, `bash -c '...'` and here-documents, so
//! the tiers can ask "what programs does this run, and does it write anywhere" instead of
//! searching the text.
//!
//! It is a reader, not an interpreter. Whatever it cannot follow (loops, functions, an unclosed
//! quote, a here-document fed to an interpreter) sets [`Parsed::complex`], and a complex command
//! is never proven harmless: it goes to the classifier.

const MAX_DEPTH: usize = 6;

/// One word of a command, with its quotes taken off.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Word {
    pub text: String,
    /// The shell decides its value: a variable, a command substitution, or an unquoted glob.
    pub dynamic: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Redirect {
    /// `>`, `>>`, `>|`, `&>`, `<`, `<<<`, `>&`, `<&`, `<>`, `<<`.
    pub op: String,
    pub target: String,
}

/// One simple command: a program, its arguments and what it is redirected to.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Command {
    /// `NAME=value` words that come before the program.
    pub assignments: Vec<String>,
    pub words: Vec<Word>,
    pub redirects: Vec<Redirect>,
    pub background: bool,
}

/// Every simple command of a command line, in the order they appear. Commands inside `$( )`,
/// backticks, subshells and `sh -c` strings are listed too, after the command that holds them.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Parsed {
    pub commands: Vec<Command>,
    pub complex: bool,
}

pub fn parse(source: &str) -> Parsed {
    let mut out = Parsed::default();
    parse_into(source, 0, &mut out, false);
    out
}

/// Reject incomplete operators and unquoted bracket patterns when matching an allowlist.
/// The evaluator's ordinary reader still extracts commands from partial input.
pub fn parse_strict(source: &str) -> Parsed {
    let mut out = Parsed::default();
    parse_into(source, 0, &mut out, true);
    out
}

fn parse_into(source: &str, depth: usize, out: &mut Parsed, strict: bool) {
    if depth > MAX_DEPTH {
        out.complex = true;
        return;
    }
    Scanner::new(source, depth, out, strict).run();
}

const SHELLS: [&str; 6] = ["bash", "sh", "zsh", "dash", "ksh", "ash"];

/// Directories whose programs are the system's own, so `/usr/bin/git` counts as `git`.
const SYSTEM_DIRS: [&str; 7] = [
    "/bin/",
    "/usr/bin/",
    "/usr/local/bin/",
    "/opt/homebrew/bin/",
    "/sbin/",
    "/usr/sbin/",
    "/usr/local/sbin/",
];

impl Command {
    pub fn program(&self) -> Option<&str> {
        self.words.first().map(|word| word.text.as_str())
    }

    /// The words from the first one that is not a wrapper (`sudo`, `env`, `timeout 5`, `xargs`).
    pub fn unwrapped(&self) -> &[Word] {
        &self.words[strip_wrappers(&self.words)..]
    }

    /// The program that really runs, with a system path reduced to its name.
    pub fn base_program(&self) -> Option<String> {
        self.unwrapped().first().map(|word| base_name(&word.text))
    }

    /// The command as a line of text, for rules written against it.
    pub fn text(&self) -> String {
        self.words
            .iter()
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// The command without its wrappers, as a line of text.
    pub fn unwrapped_text(&self) -> String {
        self.unwrapped()
            .iter()
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// Whether a redirection can write to a file. `>/dev/null` and `2>&1` do not.
    pub fn writes_files(&self) -> bool {
        self.redirects.iter().any(|redirect| {
            let target = redirect.target.as_str();
            match redirect.op.as_str() {
                ">" | ">>" | ">|" | "&>" | "&>>" | "<>" => target != "/dev/null",
                ">&" | "<&" => {
                    !(target == "-" || target.chars().all(|c| c.is_ascii_digit()))
                        && target != "/dev/null"
                }
                _ => false,
            }
        })
    }
}

/// `git` for `/usr/bin/git`; anything else is returned as written.
pub fn base_name(program: &str) -> String {
    for dir in SYSTEM_DIRS {
        if let Some(name) = program.strip_prefix(dir) {
            if !name.contains('/') {
                return name.to_owned();
            }
        }
    }
    program.to_owned()
}

fn strip_wrappers(words: &[Word]) -> usize {
    let mut i = 0;
    let text = |i: usize| words.get(i).map(|word| word.text.as_str());
    while let Some(word) = text(i) {
        let name = base_name(word);
        match name.as_str() {
            "command" | "builtin" | "exec" | "nohup" | "time" | "setsid" | "caffeinate" => {
                i += 1;
                while text(i).is_some_and(|w| w.starts_with('-')) {
                    i += 1;
                }
            }
            "env" => {
                i += 1;
                while let Some(next) = text(i) {
                    let assignment = next.split_once('=').is_some_and(|(name, _)| is_name(name));
                    if next.starts_with('-') || assignment {
                        i += 1;
                    } else {
                        break;
                    }
                }
            }
            "sudo" | "doas" => {
                i += 1;
                while let Some(next) = text(i) {
                    if !next.starts_with('-') {
                        break;
                    }
                    let takes_value = matches!(
                        next,
                        "-u" | "-g" | "-C" | "-h" | "-p" | "-r" | "-t" | "-U" | "-D"
                    );
                    i += if takes_value { 2 } else { 1 };
                }
            }
            "nice" | "ionice" => {
                i += 1;
                while let Some(next) = text(i) {
                    if !next.starts_with('-') {
                        break;
                    }
                    i += if matches!(next, "-n" | "-c") { 2 } else { 1 };
                }
            }
            "timeout" => {
                i += 1;
                while text(i).is_some_and(|w| w.starts_with('-')) {
                    i += 1;
                }
                i += 1;
            }
            "xargs" => {
                i += 1;
                while let Some(next) = text(i) {
                    if !next.starts_with('-') {
                        break;
                    }
                    let takes_value =
                        matches!(next, "-I" | "-n" | "-P" | "-L" | "-d" | "-E" | "-s" | "-a");
                    i += if takes_value { 2 } else { 1 };
                }
            }
            "stdbuf" => {
                i += 1;
                while text(i).is_some_and(|w| w.starts_with('-')) {
                    i += 1;
                }
            }
            _ => break,
        }
    }
    i.min(words.len())
}

fn is_name(text: &str) -> bool {
    let mut chars = text.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_assignment(text: &str) -> bool {
    text.split_once('=')
        .is_some_and(|(name, _)| is_name(name.strip_suffix('+').unwrap_or(name)))
}

/// Words that open or close control flow. They are dropped from the command they start and mark
/// the line complex: the commands inside are still listed.
const KEYWORDS: [&str; 17] = [
    "if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "case", "esac",
    "select", "function", "{", "}", "!",
];

struct WordBuilder {
    text: String,
    dynamic: bool,
    quoted: bool,
}

struct Heredoc {
    delimiter: String,
    strip_tabs: bool,
}

struct Scanner<'a> {
    chars: Vec<char>,
    pos: usize,
    depth: usize,
    strict: bool,
    out: &'a mut Parsed,
    cmd: Command,
    word: Option<WordBuilder>,
    /// A redirection operator that is waiting for its target word.
    redirect: Option<String>,
    heredocs: Vec<Heredoc>,
    /// Commands found inside the one being read (substitutions, `sh -c` strings, here-document
    /// bodies). They are listed after it, once it is complete.
    nested: Vec<Command>,
}

impl<'a> Scanner<'a> {
    fn new(source: &str, depth: usize, out: &'a mut Parsed, strict: bool) -> Self {
        Self {
            chars: source.chars().collect(),
            pos: 0,
            depth,
            strict,
            out,
            cmd: Command::default(),
            word: None,
            redirect: None,
            heredocs: Vec::new(),
            nested: Vec::new(),
        }
    }

    fn parse_nested(&mut self, source: &str) {
        let mut inner = Parsed::default();
        parse_into(source, self.depth + 1, &mut inner, self.strict);
        self.out.complex |= inner.complex;
        self.nested.extend(inner.commands);
    }

    fn peek(&self, offset: usize) -> Option<char> {
        self.chars.get(self.pos + offset).copied()
    }

    fn run(&mut self) {
        while self.pos < self.chars.len() {
            let c = self.chars[self.pos];
            if self.strict {
                match c {
                    '[' => self.out.complex = true,
                    ';' if matches!(self.peek(1), Some(';' | '&')) => self.out.complex = true,
                    ';' | '|' | '&' if self.cmd.words.is_empty() && self.word.is_none() => {
                        self.out.complex = true
                    }
                    '|' | '&' => {
                        let double = self.peek(1) == Some(c);
                        let next = self.chars[self.pos + 1 + usize::from(double)..]
                            .iter()
                            .find(|ch| !matches!(ch, ' ' | '\t'));
                        if (c == '&' && !double)
                            || matches!(next, None | Some('|' | '&' | ';' | '\n'))
                        {
                            self.out.complex = true;
                        }
                    }
                    _ => {}
                }
            }
            match c {
                ' ' | '\t' | '\r' => {
                    self.end_word();
                    self.pos += 1;
                }
                '\n' => {
                    self.end_word();
                    if !self.heredocs.is_empty() {
                        self.read_heredoc_bodies();
                    }
                    self.end_command();
                    self.pos += 1;
                }
                '#' if self.word.is_none() => {
                    while self.peek(0).is_some_and(|c| c != '\n') {
                        self.pos += 1;
                    }
                }
                ';' => {
                    self.end_word();
                    self.end_command();
                    self.pos += 1;
                    if self.peek(0) == Some(';') || self.peek(0) == Some('&') {
                        self.pos += 1;
                    }
                }
                '&' => self.ampersand(),
                '|' => {
                    self.end_word();
                    self.end_command();
                    self.pos += 1;
                    if matches!(self.peek(0), Some('|' | '&')) {
                        self.pos += 1;
                    }
                }
                '(' | ')' => {
                    self.end_word();
                    self.end_command();
                    self.pos += 1;
                }
                '<' | '>' => self.redirection(),
                _ => self.word_char(),
            }
        }
        self.end_word();
        self.end_command();
    }

    fn ampersand(&mut self) {
        match self.peek(1) {
            Some('&') => {
                self.end_word();
                self.end_command();
                self.pos += 2;
            }
            Some('>') => {
                self.end_word();
                let op = if self.peek(2) == Some('>') {
                    self.pos += 3;
                    "&>>"
                } else {
                    self.pos += 2;
                    "&>"
                };
                self.redirect = Some(op.to_owned());
            }
            _ => {
                self.end_word();
                let in_progress = !self.cmd.words.is_empty()
                    || !self.cmd.assignments.is_empty()
                    || !self.cmd.redirects.is_empty();
                if in_progress {
                    self.cmd.background = true;
                } else {
                    // `( a && b ) &`: the group runs in the background, and what it holds was
                    // already listed without that fact.
                    self.out.complex = true;
                }
                self.end_command();
                self.pos += 1;
            }
        }
    }

    fn redirection(&mut self) {
        let c = self.chars[self.pos];
        if self.peek(1) == Some('(') && self.word.is_none() {
            self.substitution_word(2);
            return;
        }
        let fd_digits = self.word.as_ref().is_some_and(|w| {
            !w.quoted && !w.text.is_empty() && w.text.chars().all(|d| d.is_ascii_digit())
        });
        if fd_digits {
            self.word = None;
        } else {
            self.end_word();
        }
        let op = match c {
            '>' => match self.peek(1) {
                Some('>') => ">>",
                Some('|') => ">|",
                Some('&') => ">&",
                _ => ">",
            },
            _ => match (self.peek(1), self.peek(2)) {
                (Some('<'), Some('<')) => "<<<",
                (Some('<'), Some('-')) => "<<-",
                (Some('<'), _) => "<<",
                (Some('&'), _) => "<&",
                (Some('>'), _) => "<>",
                _ => "<",
            },
        };
        self.pos += op.chars().count();
        self.redirect = Some(op.to_owned());
    }

    fn builder(&mut self) -> &mut WordBuilder {
        self.word.get_or_insert(WordBuilder {
            text: String::new(),
            dynamic: false,
            quoted: false,
        })
    }

    fn word_char(&mut self) {
        let c = self.chars[self.pos];
        match c {
            '\\' => {
                match self.peek(1) {
                    Some('\n') => {}
                    Some(next) => {
                        let word = self.builder();
                        word.text.push(next);
                        word.quoted = true;
                    }
                    None => {}
                }
                self.pos += 2;
            }
            '\'' => {
                self.builder().quoted = true;
                self.pos += 1;
                let start = self.pos;
                while self.peek(0).is_some_and(|c| c != '\'') {
                    self.pos += 1;
                }
                if self.peek(0).is_none() {
                    self.out.complex = true;
                }
                let literal: String = self.chars[start..self.pos].iter().collect();
                self.builder().text.push_str(&literal);
                self.pos += 1;
            }
            '"' => self.double_quoted(),
            '`' => self.backtick(),
            '$' => self.dollar(false),
            '*' | '?' => {
                let word = self.builder();
                word.text.push(c);
                word.dynamic = true;
                self.pos += 1;
            }
            _ => {
                self.builder().text.push(c);
                self.pos += 1;
            }
        }
    }

    fn double_quoted(&mut self) {
        self.builder().quoted = true;
        self.pos += 1;
        loop {
            match self.peek(0) {
                None => {
                    self.out.complex = true;
                    return;
                }
                Some('"') => {
                    self.pos += 1;
                    return;
                }
                Some('\\') => {
                    match self.peek(1) {
                        Some(next @ ('"' | '\\' | '$' | '`')) => self.builder().text.push(next),
                        Some('\n') => {}
                        Some(other) => {
                            let word = self.builder();
                            word.text.push('\\');
                            word.text.push(other);
                        }
                        None => {}
                    }
                    self.pos += 2;
                }
                Some('$') => self.dollar(true),
                Some('`') => self.backtick(),
                Some(c) => {
                    self.builder().text.push(c);
                    self.pos += 1;
                }
            }
        }
    }

    fn backtick(&mut self) {
        let start = self.pos + 1;
        let mut i = start;
        while i < self.chars.len() && self.chars[i] != '`' {
            i += if self.chars[i] == '\\' { 2 } else { 1 };
        }
        if i >= self.chars.len() {
            self.out.complex = true;
            self.pos = self.chars.len();
            return;
        }
        let inner: String = self.chars[start..i].iter().collect();
        self.parse_nested(&inner);
        let word = self.builder();
        word.text.push('`');
        word.text.push_str(&inner);
        word.text.push('`');
        word.dynamic = true;
        self.pos = i + 1;
    }

    fn dollar(&mut self, in_double_quote: bool) {
        match self.peek(1) {
            Some('(') if self.peek(2) == Some('(') => {
                // Arithmetic: `$(( ... ))`. Only its value is dynamic; nothing runs.
                let end = self.find_close(self.pos + 3, '(', ')');
                self.take_raw(end.map(|e| e + 1));
            }
            Some('(') => {
                let start = self.pos + 2;
                match self.find_close(start, '(', ')') {
                    Some(end) => {
                        let inner: String = self.chars[start..end].iter().collect();
                        self.parse_nested(&inner);
                        self.take_raw(Some(end + 1));
                    }
                    None => {
                        self.out.complex = true;
                        self.take_raw(None);
                    }
                }
            }
            Some('{') => {
                let end = self.find_close(self.pos + 2, '{', '}');
                self.take_raw(end.map(|e| e + 1));
            }
            Some('\'') if !in_double_quote => {
                self.builder().quoted = true;
                self.pos += 2;
                while let Some(c) = self.peek(0) {
                    if c == '\\' {
                        if let Some(next) = self.peek(1) {
                            self.builder().text.push(next);
                        }
                        self.pos += 2;
                    } else if c == '\'' {
                        break;
                    } else {
                        self.builder().text.push(c);
                        self.pos += 1;
                    }
                }
                self.pos += 1;
            }
            Some(next) if next.is_ascii_alphanumeric() || "_@*#?$!-".contains(next) => {
                let word = self.builder();
                word.text.push('$');
                word.dynamic = true;
                self.pos += 1;
                let mut first = true;
                while let Some(c) = self.peek(0) {
                    let keep = if first {
                        c.is_ascii_alphanumeric() || "_@*#?$!-".contains(c)
                    } else {
                        c.is_ascii_alphanumeric() || c == '_'
                    };
                    if !keep {
                        break;
                    }
                    self.builder().text.push(c);
                    self.pos += 1;
                    first = false;
                    if !c.is_ascii_alphanumeric() && c != '_' {
                        break;
                    }
                }
            }
            _ => {
                self.builder().text.push('$');
                self.pos += 1;
            }
        }
    }

    /// Adds the text from the cursor up to `end` (exclusive) to the word, as written, and marks
    /// the word dynamic. Without an end the rest of the line is taken.
    fn take_raw(&mut self, end: Option<usize>) {
        let end = end.unwrap_or(self.chars.len()).min(self.chars.len());
        let raw: String = self.chars[self.pos..end].iter().collect();
        let word = self.builder();
        word.text.push_str(&raw);
        word.dynamic = true;
        self.pos = end;
    }

    /// The index of the bracket that closes the one opened just before `from`, skipping what is
    /// quoted or escaped.
    fn find_close(&self, from: usize, open: char, close: char) -> Option<usize> {
        let mut depth = 1usize;
        let mut i = from;
        while i < self.chars.len() {
            let c = self.chars[i];
            if c == '\\' {
                i += 2;
                continue;
            }
            if c == '\'' {
                i += 1;
                while i < self.chars.len() && self.chars[i] != '\'' {
                    i += 1;
                }
            } else if c == '"' {
                i += 1;
                while i < self.chars.len() && self.chars[i] != '"' {
                    i += if self.chars[i] == '\\' { 2 } else { 1 };
                }
            } else if c == open {
                depth += 1;
            } else if c == close {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            i += 1;
        }
        None
    }

    /// `<( ... )` and `>( ... )`: a word whose value is a path, and a command that runs.
    fn substitution_word(&mut self, skip: usize) {
        let start = self.pos + skip;
        match self.find_close(start, '(', ')') {
            Some(end) => {
                let inner: String = self.chars[start..end].iter().collect();
                self.parse_nested(&inner);
                let raw: String = self.chars[self.pos..=end].iter().collect();
                let word = self.builder();
                word.text.push_str(&raw);
                word.dynamic = true;
                self.pos = end + 1;
            }
            None => {
                self.out.complex = true;
                self.pos = self.chars.len();
            }
        }
    }

    fn end_word(&mut self) {
        let Some(word) = self.word.take() else {
            return;
        };
        if let Some(op) = self.redirect.take() {
            if op == "<<" || op == "<<-" {
                self.out.complex = true;
                self.heredocs.push(Heredoc {
                    delimiter: word.text.clone(),
                    strip_tabs: op == "<<-",
                });
            }
            self.cmd.redirects.push(Redirect {
                op,
                target: word.text,
            });
            return;
        }
        if self.cmd.words.is_empty() {
            if !word.quoted && is_assignment(&word.text) {
                self.cmd.assignments.push(word.text);
                return;
            }
            if !word.quoted && KEYWORDS.contains(&word.text.as_str()) {
                if word.text != "!" {
                    self.out.complex = true;
                }
                return;
            }
        }
        self.cmd.words.push(Word {
            text: word.text,
            dynamic: word.dynamic,
        });
    }

    fn end_command(&mut self) {
        self.redirect = None;
        let cmd = std::mem::take(&mut self.cmd);
        let empty = cmd.words.is_empty() && cmd.assignments.is_empty() && cmd.redirects.is_empty();
        if !empty {
            match nested_script(&cmd) {
                Nested::None => {}
                Nested::Script(script) => self.parse_nested(&script),
                Nested::Dynamic => self.out.complex = true,
            }
            self.out.commands.push(cmd);
        }
        let nested = std::mem::take(&mut self.nested);
        self.out.commands.extend(nested);
    }

    /// Reads the bodies of the here-documents opened on the line that just ended.
    fn read_heredoc_bodies(&mut self) {
        let owner_is_shell = self
            .cmd
            .base_program()
            .is_some_and(|program| SHELLS.contains(&program.as_str()));
        let mut p = self.pos + 1;
        let len = self.chars.len();
        for heredoc in std::mem::take(&mut self.heredocs) {
            let mut body = String::new();
            while p < len {
                let mut q = p;
                while q < len && self.chars[q] != '\n' {
                    q += 1;
                }
                let line: String = self.chars[p..q].iter().collect();
                p = q + 1;
                let candidate = if heredoc.strip_tabs {
                    line.trim_start_matches('\t')
                } else {
                    line.as_str()
                };
                if candidate == heredoc.delimiter {
                    break;
                }
                body.push_str(&line);
                body.push('\n');
            }
            if owner_is_shell {
                self.parse_nested(&body);
            }
        }
        self.pos = p.min(len + 1) - 1;
    }
}

enum Nested {
    None,
    Script(String),
    Dynamic,
}

/// The string a command hands to a shell to run: `bash -c '...'`, `eval '...'`, `su -c '...'`.
fn nested_script(cmd: &Command) -> Nested {
    let words = cmd.unwrapped();
    let Some(first) = words.first() else {
        return Nested::None;
    };
    let program = base_name(&first.text);
    let is_shell = SHELLS.contains(&program.as_str()) || program == "su";
    if is_shell {
        let mut i = 1;
        while let Some(word) = words.get(i) {
            let flag = &word.text;
            if flag == "--" || !flag.starts_with('-') {
                break;
            }
            if !flag.starts_with("--") && flag.contains('c') {
                return match words.get(i + 1) {
                    Some(script) if !script.dynamic => Nested::Script(script.text.clone()),
                    Some(_) => Nested::Dynamic,
                    None => Nested::None,
                };
            }
            i += 1;
        }
        return Nested::None;
    }
    if program == "eval" {
        let args = &words[1..];
        if args.is_empty() {
            return Nested::None;
        }
        if args.iter().any(|word| word.dynamic) {
            return Nested::Dynamic;
        }
        let script = args
            .iter()
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        return Nested::Script(script);
    }
    Nested::None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(source: &str) -> Vec<String> {
        parse(source).commands.iter().map(Command::text).collect()
    }

    #[test]
    fn a_line_splits_at_every_operator() {
        assert_eq!(
            texts("a && b || c; d | e & f\ng"),
            ["a", "b", "c", "d", "e", "f", "g"]
        );
    }

    #[test]
    fn operators_inside_quotes_stay_in_the_word() {
        let parsed = parse(r#"echo "a && b; c | d" 'e || f'"#);
        assert_eq!(parsed.commands.len(), 1);
        assert_eq!(parsed.commands[0].words[1].text, "a && b; c | d");
        assert_eq!(parsed.commands[0].words[2].text, "e || f");
        assert!(!parsed.complex);
    }

    #[test]
    fn escapes_and_line_continuations_join_words() {
        assert_eq!(texts("echo a\\ b"), ["echo a b"]);
        assert_eq!(texts("ls \\\n -la"), ["ls -la"]);
    }

    #[test]
    fn a_substitution_lists_the_command_it_runs() {
        let parsed = parse("echo $(git rev-parse HEAD) and `date`");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert_eq!(all[0], "echo $(git rev-parse HEAD) and `date`");
        assert!(all.contains(&"git rev-parse HEAD".to_owned()));
        assert!(all.contains(&"date".to_owned()));
        assert!(parsed.commands[0].words.iter().skip(1).any(|w| w.dynamic));
    }

    #[test]
    fn substitutions_nest_and_respect_quotes() {
        let parsed = parse(r#"echo "$(cat "$(ls ')')")""#);
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert!(all.iter().any(|c| c.starts_with("cat ")));
        assert!(all.iter().any(|c| c.starts_with("ls ")));
        assert!(!parsed.complex);
    }

    #[test]
    fn variables_and_globs_make_a_word_dynamic() {
        let parsed = parse("rm $TARGET *.log plain");
        let words = &parsed.commands[0].words;
        assert!(!words[0].dynamic);
        assert!(words[1].dynamic && words[2].dynamic);
        assert!(!words[3].dynamic);
    }

    #[test]
    fn single_quoted_dollars_are_literal() {
        let parsed = parse("echo '$HOME' \"$HOME\"");
        assert!(!parsed.commands[0].words[1].dynamic);
        assert!(parsed.commands[0].words[2].dynamic);
    }

    #[test]
    fn assignments_before_the_program_are_not_words() {
        let parsed = parse("FOO=1 BAR=2 make build");
        assert_eq!(parsed.commands[0].assignments, ["FOO=1", "BAR=2"]);
        assert_eq!(parsed.commands[0].text(), "make build");
    }

    #[test]
    fn redirections_are_collected_with_their_targets() {
        let parsed = parse("cmd > out.txt 2>&1 < in.txt >> log 2>/dev/null");
        let command = &parsed.commands[0];
        assert_eq!(command.text(), "cmd");
        assert!(command.writes_files());
        let quiet = parse("cmd > /dev/null 2>&1");
        assert!(!quiet.commands[0].writes_files());
        let read = parse("sort < input");
        assert!(!read.commands[0].writes_files());
    }

    #[test]
    fn comments_end_the_line_but_a_hash_inside_a_word_does_not() {
        assert_eq!(texts("ls # a comment && rm -rf /"), ["ls"]);
        assert_eq!(texts("echo a#b"), ["echo a#b"]);
    }

    #[test]
    fn a_shell_string_is_followed() {
        let parsed = parse("bash -c 'rm -rf build && ls'");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert!(all.contains(&"rm -rf build".to_owned()));
        assert!(all.contains(&"ls".to_owned()));
        let combined = parse("sh -lc 'git push'");
        assert!(combined.commands.iter().any(|c| c.text() == "git push"));
        let dynamic = parse("bash -c \"$SCRIPT\"");
        assert!(dynamic.complex);
    }

    #[test]
    fn eval_of_a_literal_is_followed_and_of_a_variable_is_complex() {
        assert!(
            parse("eval 'rm -rf x'")
                .commands
                .iter()
                .any(|c| c.text() == "rm -rf x")
        );
        assert!(parse("eval $CMD").complex);
    }

    #[test]
    fn a_here_document_fed_to_a_shell_is_read_and_its_body_is_not_a_command_line() {
        let parsed = parse("bash <<'EOF'\nset -e\nkubectl get pods\nEOF\necho after");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert!(all.contains(&"kubectl get pods".to_owned()));
        assert!(all.contains(&"echo after".to_owned()));
        assert!(parsed.complex);
    }

    #[test]
    fn a_here_document_fed_to_cat_keeps_its_body_out_of_the_commands() {
        let parsed = parse("cat <<EOF > out.txt\nrm -rf /\nEOF\nls");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert_eq!(all, ["cat", "ls"]);
        assert!(parsed.complex);
    }

    #[test]
    fn wrappers_are_skipped_to_find_the_program() {
        let cases = [
            ("sudo -u root rm -rf x", "rm"),
            ("env FOO=1 -i make", "make"),
            ("timeout 30 curl http://x", "curl"),
            ("nohup nice -n 5 python app.py", "python"),
            ("xargs -n1 -I {} rm {}", "rm"),
            ("time git status", "git"),
            ("/usr/bin/git log", "git"),
            ("/opt/tools/git log", "/opt/tools/git"),
        ];
        for (line, want) in cases {
            let parsed = parse(line);
            assert_eq!(
                parsed.commands[0].base_program().as_deref(),
                Some(want),
                "{line}"
            );
        }
    }

    #[test]
    fn control_flow_is_marked_complex_and_its_commands_are_still_listed() {
        let parsed = parse("for f in *.rs; do rm $f; done");
        assert!(parsed.complex);
        assert!(parsed.commands.iter().any(|c| c.text() == "rm $f"));
        let cond = parse("if grep -q x f; then echo yes; fi");
        assert!(cond.complex);
        assert!(cond.commands.iter().any(|c| c.text() == "grep -q x f"));
    }

    #[test]
    fn unbalanced_quotes_are_complex() {
        assert!(parse("echo 'oops").complex);
        assert!(parse("echo \"oops").complex);
        assert!(parse("echo $(oops").complex);
    }

    #[test]
    fn background_and_subshell_boundaries() {
        let parsed = parse("(cd a && make) & echo done");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert_eq!(all, ["cd a", "make", "echo done"]);
        assert!(parsed.complex, "a backgrounded group is not followed");
        let simple = parse("sleep 5 & echo done");
        assert!(simple.commands[0].background && !simple.commands[1].background);
        assert!(!simple.complex);
    }

    #[test]
    fn process_substitution_runs_its_command() {
        let parsed = parse("diff <(sort a) <(sort b)");
        let all: Vec<String> = parsed.commands.iter().map(Command::text).collect();
        assert_eq!(all.iter().filter(|c| c.starts_with("sort")).count(), 2);
        assert!(parsed.commands[0].words[1].dynamic);
    }

    #[test]
    fn nesting_is_bounded() {
        let mut line = String::from("ls");
        for _ in 0..10 {
            line = format!("bash -c '{}'", line.replace('\'', "'\\''"));
        }
        assert!(parse(&line).complex);
    }
}
