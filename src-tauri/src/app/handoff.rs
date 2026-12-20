//! The handoff a chat's own model writes when everything has to stop (a usage limit, a rule) or
//! the harness is switched: a note for the agent that takes the conversation over. When the model
//! cannot write it (it is out of limit, it does not answer in time) the note the app made from the
//! conversation stands in for it.

use std::time::Duration;

use super::engine::Engine;
use crate::domain::ids::SessionId;
use crate::domain::{ChatItem, ChatRole, Error, ErrorCode, Result, SessionKind};

/// How long the model has to write the note. A model that is out of limit answers at once with an
/// error; this is for one that hangs.
const WRITE_TIMEOUT: Duration = Duration::from_secs(90);
/// A note shorter than this is not a handoff.
const MIN_NOTE_CHARS: usize = 40;

/// The note, and who wrote it.
pub struct WrittenHandoff {
    pub text: String,
    pub by_model: bool,
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        text.to_string()
    } else {
        text.chars()
            .take(max)
            .collect::<String>()
            .trim_end()
            .to_string()
            + " …"
    }
}

/// How much of the user's messages the model that writes the note is shown.
const DIGEST_CHARS: usize = 9_000;
const DIGEST_EACH_CHARS: usize = 500;
const DIGEST_LATEST_CHARS: usize = 4_000;

/// The prompt that asks the model of a chat to write the handoff of its own conversation.
/// `ATARAXIA_TASK:handoff` is what the fake agent of the tests recognises.
pub fn generation_prompt(reason: &str, facts: &str, items: &[ChatItem]) -> String {
    let said: Vec<String> = items
        .iter()
        .filter_map(|item| match item {
            ChatItem::Message(message)
                if message.role == ChatRole::User && !message.text.trim().is_empty() =>
            {
                Some(clip(&message.text, DIGEST_EACH_CHARS))
            }
            _ => None,
        })
        .collect();
    let numbered = |range: std::ops::Range<usize>| {
        range
            .map(|at| format!("{}. {}", at + 1, said[at]))
            .collect::<Vec<_>>()
    };
    let total: usize = said.iter().map(|text| text.chars().count()).sum();
    let asked = if total <= DIGEST_CHARS {
        numbered(0..said.len()).join("\n")
    } else {
        let head = 3.min(said.len());
        let mut tail_from = said.len();
        let mut used: usize = said[..head].iter().map(|text| text.chars().count()).sum();
        while tail_from > head {
            let cost = said[tail_from - 1].chars().count();
            if used + cost > DIGEST_CHARS {
                break;
            }
            used += cost;
            tail_from -= 1;
        }
        let mut lines = numbered(0..head);
        if tail_from > head {
            lines.push(format!(
                "[{} messages in between left out]",
                tail_from - head
            ));
        }
        lines.extend(numbered(tail_from..said.len()));
        lines.join("\n")
    };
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
    let (last_user, last_agent) = (last(ChatRole::User), last(ChatRole::Assistant));
    format!(
        "ATARAXIA_TASK:handoff\n\
         You are writing a handoff: a note for the agent that takes over this conversation after you, who will have none of its memory. Why it is being written: {reason}\n\
         Write it from the conversation you have been in; the material below is there to help you remember it.\n\
         - Write in the language the developer wrote in. At most 500 words, in markdown, nothing before or after it.\n\
         - Sections: Goal; What is done (files, commands, results); Where it stopped, including what was cut short and may be half done; What the developer asked for or decided that must still hold (preferences, constraints, things to avoid); Next steps, in order, with what to check first.\n\
         - Say what you know, not what would be nice: leave out what you are not sure of, or mark it as unsure.\n\
         - Use no tools and read no files. Answer with the note alone.\n\n\
         What the app collected:\n{facts}\n\n\
         The developer's messages:\n{asked}\n\n\
         The developer's latest message:\n{}\n\n\
         Your latest message:\n{}\n",
        last_user.map_or_else(|| "(none)".into(), |text| clip(&text, DIGEST_LATEST_CHARS)),
        last_agent.map_or_else(|| "(none)".into(), |text| clip(&text, DIGEST_LATEST_CHARS)),
    )
}

impl Engine {
    /// Asks the model the chat is on to write the handoff of its conversation. Whatever goes
    /// wrong, `fallback` (the note the app made from the conversation) is what comes back, with
    /// `by_model` false: stopping must never end with nothing saved.
    pub fn write_handoff(
        &self,
        session_id: SessionId,
        reason: &str,
        fallback: &str,
    ) -> Result<WrittenHandoff> {
        let session = self
            .db
            .get_session(session_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "session not found"))?;
        let items = self
            .runtime
            .snapshot(&session_id)
            .map(|snapshot| snapshot.items)
            .ok()
            .filter(|items| !items.is_empty())
            .or_else(|| self.db.list_chat_items(session_id).ok())
            .unwrap_or_default();
        let by_model = (|| -> Result<String> {
            // The model of the chat, not the harness's default: it is the one that knows the work.
            let hidden = self.hidden_session_with(
                &session,
                SessionKind::Analysis,
                "Handoff",
                Some(session.provider),
                session.model.clone(),
            )?;
            let answer = self.ask_and_wait_within(
                &hidden,
                &generation_prompt(reason, fallback, &items),
                WRITE_TIMEOUT,
            );
            let _ = self.db.delete_session(hidden.id);
            self.runtime.forget_session(&hidden.id);
            let answer = answer?;
            let text = answer.trim();
            if text.chars().count() < MIN_NOTE_CHARS {
                return Err(Error::new(ErrorCode::Agent, "the agent wrote no handoff"));
            }
            Ok(text.to_string())
        })();
        Ok(match by_model {
            Ok(text) => WrittenHandoff {
                text,
                by_model: true,
            },
            Err(error) => {
                eprintln!("ataraxia: the model could not write the handoff: {error}");
                WrittenHandoff {
                    text: fallback.to_string(),
                    by_model: false,
                }
            }
        })
    }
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

    #[test]
    fn the_prompt_carries_the_reason_the_notes_and_the_latest_messages_whole() {
        let items = vec![
            message(ChatRole::User, "first ask"),
            message(ChatRole::Assistant, "first answer"),
            message(ChatRole::User, "last ask"),
            message(ChatRole::Assistant, "last answer"),
        ];
        let prompt = generation_prompt("limit at 90%", "Notes made by the app", &items);
        assert!(prompt.starts_with("ATARAXIA_TASK:handoff"));
        assert!(prompt.contains("limit at 90%"));
        assert!(prompt.contains("Notes made by the app"));
        assert!(prompt.contains("1. first ask\n2. last ask"));
        assert!(prompt.contains("The developer's latest message:\nlast ask"));
        assert!(prompt.contains("Your latest message:\nlast answer"));
    }

    #[test]
    fn a_long_conversation_is_shown_by_its_start_and_its_end() {
        let items: Vec<ChatItem> = (1..=60)
            .map(|at| message(ChatRole::User, &format!("message {at} {}", "x".repeat(480))))
            .collect();
        let prompt = generation_prompt("limit", "", &items);
        assert!(prompt.contains("1. message 1 "));
        assert!(prompt.contains("3. message 3 "));
        assert!(prompt.contains("messages in between left out]"));
        assert!(prompt.contains("60. message 60 "));
        assert!(!prompt.contains("4. message 4 "));
        assert!(prompt.chars().count() < 20_000);
    }

    #[test]
    fn a_message_of_any_length_is_cut_at_a_character_not_a_byte() {
        let long = "é".repeat(5_000);
        let prompt = generation_prompt("limit", "", &[message(ChatRole::User, &long)]);
        assert!(prompt.contains(" …"));
    }
}
