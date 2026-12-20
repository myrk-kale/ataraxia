//! The record an agent inherits when it takes over a conversation it has no memory of: the user
//! switched providers or accounts mid-chat, or the agent could not pick its own conversation up
//! again (the app was restarted, its process died, its model changed).
//!
//! The whole exchange is written to a text file and the new agent is told, once, that it continues
//! that conversation and may read parts of it.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use crate::domain::ids::SessionId;
use crate::domain::{
    ChatItem, ChatRole, Error, ErrorCode, Result, SubagentRecord, SubagentStatus, ToolCallRecord,
};

/// Where a chat's handoff file lives: one file per chat, rewritten on each switch.
pub fn handoff_path(dir: &Path, session: &SessionId) -> PathBuf {
    dir.join(format!("{}.txt", session.0))
}

fn tool_entry(out: &mut String, label: &str, tool: &ToolCallRecord) {
    let _ = writeln!(out, "[{label}] {} ({})", tool.name, tool.status.as_str());
    if !tool.input.trim().is_empty() {
        let _ = writeln!(out, "input:\n{}", tool.input.trim());
    }
    if let Some(output) = tool
        .output
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        let _ = writeln!(out, "output:\n{}", output.trim());
    }
    out.push('\n');
}

fn items_into(out: &mut String, items: &[ChatItem], who: (&str, &str, &str)) {
    for item in items {
        match item {
            ChatItem::Message(message) if !message.text.trim().is_empty() => {
                let label = match message.role {
                    ChatRole::User => who.0,
                    ChatRole::Assistant => who.1,
                    ChatRole::System => "system",
                    ChatRole::Reasoning | ChatRole::Notice => continue,
                };
                let _ = writeln!(out, "[{label}]\n{}\n", message.text.trim());
            }
            ChatItem::Tool(tool) => tool_entry(out, who.2, tool),
            ChatItem::Message(_) => {}
        }
    }
}

/// The conversation as plain text, in order, every entry labelled by who it came from: the user,
/// the agent, a tool, or a subagent.
pub fn render(from_provider: &str, items: &[ChatItem], subagents: &[SubagentRecord]) -> String {
    render_record(from_provider, items, subagents).text
}

/// The record of a conversation and the index that lets an agent read it a piece at a time.
pub struct Record {
    pub text: String,
    pub index: String,
}

/// How many words of each user message the index shows.
const PREVIEW_WORDS: usize = 40;

fn lines_in(out: &str) -> usize {
    out.bytes().filter(|byte| *byte == b'\n').count()
}

fn words_in(text: &str) -> usize {
    text.split_whitespace().count()
}

fn preview(text: &str, words: usize) -> String {
    let mut parts = text.split_whitespace();
    let head = parts.by_ref().take(words).collect::<Vec<_>>().join(" ");
    if parts.next().is_some() {
        format!("{head} …")
    } else {
        head
    }
}

/// One user message and what the agent did after it, by line of the record.
struct Turn {
    user_lines: (usize, usize),
    user_words: usize,
    preview: String,
    reply_start: usize,
    reply_end: usize,
    reply_words: usize,
}

/// The record, with an index of the user's messages: for each, its lines, its length in words and
/// its first words, then the lines the agent's work after it takes and how much the agent said.
pub fn render_record(
    from_provider: &str,
    items: &[ChatItem],
    subagents: &[SubagentRecord],
) -> Record {
    let mut out = String::new();
    let _ = writeln!(
        out,
        "Conversation between the user and a coding agent ({from_provider}), up to the point where a new agent took over.\nEvery entry is labelled: [user], [agent], [tool], [subagent: <title>] with its own [user], [agent] and [tool] entries.\n"
    );
    let mut turns: Vec<Turn> = Vec::new();
    for item in items {
        let first = lines_in(&out) + 1;
        items_into(
            &mut out,
            std::slice::from_ref(item),
            ("user", "agent", "tool"),
        );
        let last = lines_in(&out);
        match item {
            ChatItem::Message(message)
                if message.role == ChatRole::User && !message.text.trim().is_empty() =>
            {
                if let Some(open) = turns.last_mut() {
                    open.reply_end = first - 1;
                }
                turns.push(Turn {
                    user_lines: (first, last),
                    user_words: words_in(&message.text),
                    preview: preview(&message.text, PREVIEW_WORDS),
                    reply_start: last + 1,
                    reply_end: last,
                    reply_words: 0,
                });
            }
            ChatItem::Message(message) if message.role == ChatRole::Assistant => {
                if let Some(open) = turns.last_mut() {
                    open.reply_words += words_in(&message.text);
                }
            }
            _ => {}
        }
    }
    if let Some(open) = turns.last_mut() {
        open.reply_end = lines_in(&out);
    }
    for subagent in subagents {
        let _ = writeln!(
            out,
            "---- subagent: {} ({}) ----\n",
            if subagent.title.trim().is_empty() {
                &subagent.id
            } else {
                &subagent.title
            },
            match subagent.status {
                SubagentStatus::Running => "running",
                SubagentStatus::Done => "done",
                SubagentStatus::Failed => "failed",
            }
        );
        let label = format!("subagent: {}", subagent.title.trim());
        items_into(
            &mut out,
            &subagent.items,
            (
                &format!("{label} / user"),
                &format!("{label} / agent"),
                &format!("{label} / tool"),
            ),
        );
    }
    let mut index = String::new();
    let _ = writeln!(
        index,
        "The user's messages in the record, oldest first. For each: its lines in the record, its size in words, the lines of what the agent did after it (replies and tools) with the words the agent said, and the first {PREVIEW_WORDS} words of the message.\n"
    );
    for (at, turn) in turns.iter().enumerate() {
        let _ = writeln!(
            index,
            "{n}. user lines {a}-{b} ({w} words) | agent lines {c}-{d} ({r} words said) | {p}",
            n = at + 1,
            a = turn.user_lines.0,
            b = turn.user_lines.1,
            w = turn.user_words,
            c = turn.reply_start,
            d = turn.reply_end.max(turn.reply_start),
            r = turn.reply_words,
            p = turn.preview,
        );
    }
    Record { text: out, index }
}

pub fn write(path: &Path, text: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    }
    std::fs::write(path, text).map_err(|error| Error::new(ErrorCode::Io, error.to_string()))
}

/// Where the index of a chat's record lives.
pub fn index_path(dir: &Path, session: &SessionId) -> PathBuf {
    dir.join(format!("{}.index.txt", session.0))
}

/// Where the note a model wrote about a chat lives.
pub fn note_path(dir: &Path, session: &SessionId) -> PathBuf {
    dir.join(format!("{}.handoff.md", session.0))
}

/// The user's last message and the agent's last message, in full.
pub fn latest(items: &[ChatItem]) -> (Option<String>, Option<String>) {
    let last = |role: ChatRole| {
        items.iter().rev().find_map(|item| match item {
            ChatItem::Message(message)
                if message.role == role && !message.text.trim().is_empty() =>
            {
                Some(message.text.trim().to_string())
            }
            _ => None,
        })
    };
    (last(ChatRole::User), last(ChatRole::Assistant))
}

/// What the new agent reads ahead of the user's next message when a model did not write a note:
/// where the conversation is and how to read it without reading all of it.
pub fn preamble(
    record: &Path,
    index: &Path,
    notes: Option<&str>,
    latest: &(Option<String>, Option<String>),
) -> String {
    let mut out = String::from(
        "[Context from Ataraxia] This chat continues a conversation that was already under way: the user talked with an agent before (another one, or this one before it restarted), and you start without its memory.\n\n",
    );
    if let Some(notes) = notes.filter(|text| !text.trim().is_empty()) {
        let _ = write!(out, "Notes taken when it stopped:\n{}\n\n", notes.trim());
    }
    let _ = write!(
        out,
        "What was said and done (user, agent, tool and subagent entries, in order) is saved at {record}. An index of the user's messages is at {index}. Do not read it all; read it in steps, and stop as soon as you know enough for the message below:\n\
         1. Read the user's messages first, through the index, in blocks of about 40 entries (a few hundred words) at a time. Start with the first ones, which say the goal, and the last ones, which say where things are. Read further blocks only if you still miss something.\n\
         2. When an entry looks important or its preview is cut (\"…\"), read it in full from the record by its lines (`sed -n 'FIRST,LASTp' <record>`); at most about 400 words per read, and more reads only if you need them.\n\
         3. From what the user said, decide whether you need what the agent said or did. If you do, read only the lines the index gives for those entries, the same way. If you do not, leave them.\n\
         4. The latest messages are given below in full; do not read them again.\n\n",
        record = record.display(),
        index = index.display(),
    );
    if let Some(user) = &latest.0 {
        let _ = write!(
            out,
            "Latest message of the user before the switch, in full:\n{user}\n\n"
        );
    }
    if let Some(agent) = &latest.1 {
        let _ = write!(
            out,
            "Latest message of the agent before the switch, in full:\n{agent}\n\n"
        );
    }
    out.push_str("If the message below needs nothing from before, just answer it.\n\n");
    out
}

/// What the new agent reads when a model wrote the note: the note, and where the whole
/// conversation is for what the note leaves out.
pub fn note_preamble(note: &str, record: &Path) -> String {
    format!(
        "[Context from Ataraxia] This chat continues a conversation that was already under way: the user talked with an agent before (another one, or this one before it stopped), and you start without its memory. The agent that was in it wrote this handoff:\n\n{}\n\nThe whole conversation (user, agent, tool and subagent entries, in order) is saved at {} for a detail the handoff leaves out. It can be long, so do not read it unless you need to: read the part you need, the end first, or search it for the words you need.\n\n",
        note.trim(),
        record.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ChatMessage;

    fn message(role: ChatRole, text: &str) -> ChatItem {
        ChatItem::Message(ChatMessage {
            developer_authored: false,
            id: text.into(),
            role,
            text: text.into(),
            turn_id: None,
            images: Vec::new(),
        })
    }

    fn conversation() -> Vec<ChatItem> {
        vec![
            message(ChatRole::User, "fix the parser"),
            message(ChatRole::Assistant, "looking at it now"),
            message(
                ChatRole::User,
                &format!("{} and then the lexer", "word ".repeat(60)),
            ),
            message(ChatRole::Assistant, "done with both of them"),
        ]
    }

    #[test]
    fn the_index_points_at_the_lines_of_each_user_message_in_the_record() {
        let record = render_record("codex", &conversation(), &[]);
        let lines: Vec<&str> = record.text.lines().collect();
        for entry in record
            .index
            .lines()
            .filter(|line| line.contains(" user lines "))
        {
            let range = entry.split("user lines ").nth(1).unwrap();
            let first: usize = range.split('-').next().unwrap().parse().unwrap();
            assert_eq!(lines[first - 1], "[user]", "{entry}");
        }
        assert!(record.index.contains("1. user lines 4-6 (3 words)"));
        assert!(record.index.contains("(64 words)"));
        assert!(record.index.contains("(4 words said)"));
        // The second message is longer than the preview, so it says so.
        assert!(record.index.contains(" …"));
    }

    #[test]
    fn the_agent_lines_of_a_turn_end_where_the_next_user_message_begins() {
        let record = render_record("codex", &conversation(), &[]);
        let entries: Vec<&str> = record
            .index
            .lines()
            .filter(|line| line.contains(" user lines "))
            .collect();
        let first_reply_end: usize = entries[0]
            .split("agent lines ")
            .nth(1)
            .unwrap()
            .split(' ')
            .next()
            .unwrap()
            .split('-')
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        let second_start: usize = entries[1]
            .split("user lines ")
            .nth(1)
            .unwrap()
            .split('-')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(first_reply_end + 1, second_start);
    }

    #[test]
    fn the_latest_messages_of_both_come_whole() {
        let (user, agent) = latest(&conversation());
        assert!(user.is_some_and(|text| text.ends_with("and then the lexer")));
        assert_eq!(agent.as_deref(), Some("done with both of them"));
        assert_eq!(latest(&[]), (None, None));
    }

    #[test]
    fn without_a_note_the_agent_is_told_how_to_read_and_given_the_latest_messages() {
        let items = conversation();
        let text = preamble(
            Path::new("/data/handoffs/a.txt"),
            Path::new("/data/handoffs/a.index.txt"),
            Some("Stopped at 90%"),
            &latest(&items),
        );
        assert!(text.contains("/data/handoffs/a.txt"));
        assert!(text.contains("/data/handoffs/a.index.txt"));
        assert!(text.contains("Stopped at 90%"));
        assert!(text.contains("Read the user's messages first"));
        assert!(text.contains("decide whether you need what the agent said"));
        assert!(text.contains("Latest message of the user before the switch, in full:\n"));
        assert!(text.contains(
            "Latest message of the agent before the switch, in full:\ndone with both of them"
        ));
    }

    #[test]
    fn a_note_of_a_model_is_given_whole_with_the_conversation_to_fall_back_on() {
        let text = note_preamble("Goal: fix the parser", Path::new("/data/handoffs/a.txt"));
        assert!(text.contains("Goal: fix the parser"));
        assert!(text.contains("/data/handoffs/a.txt"));
        assert!(!text.contains("in blocks of about 40 entries"));
    }
}
