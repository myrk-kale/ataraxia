//! The checklist tools of the `ataraxia` MCP server: the agent keeps, for its chat, what the
//! developer asked and what it will do about it, and Ataraxia reminds it of what is open when its
//! turn ends (see `app::checklist`). Only chats have one, not the helper chats.

use serde_json::{Value, json};

use super::{ApiResult, ApiService, mcp};
use crate::app::checklist as list;
use crate::domain::{InsightEvent, SessionKind};

/// Said to the model, after the others', when its chat has a checklist.
pub(super) const INSTRUCTIONS: &str = "\
Keep a checklist for this chat with checklist_write (the whole list each time) and checklist_read.\n\
- When the developer asks for something, record each request as an item with origin developer, and the steps you will take as items with origin plan. Keep the statuses current as you work: pending, in_progress, done.\n\
- Mark an item blocked when only the developer can unblock it, and ask them. Mark it dropped when it is no longer needed.\n\
- When your turn ends with items still pending or in_progress, Ataraxia reminds you of them. The developer does not see the reminder.";

fn item_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "maxLength": 32, "description": "Keep the id an item already has; leave it out for a new one." },
            "text": { "type": "string", "maxLength": list::MAX_TEXT, "description": "One line." },
            "status": { "type": "string", "enum": ["pending", "in_progress", "done", "blocked", "dropped"], "description": "Default pending." },
            "origin": { "type": "string", "enum": ["developer", "plan"], "description": "developer: the developer asked for it. plan: a step you decided on. Default plan." }
        },
        "required": ["text"]
    })
}

pub(super) fn tools() -> Vec<Value> {
    vec![
        mcp::tool(
            "checklist_write",
            "Replace this chat's checklist with `items`: the developer's requests (origin developer) and the steps you will take (origin plan). Send the whole list every time, with the statuses as they stand. Answers with the stored list and how many items are open.",
            json!({
                "items": { "type": "array", "maxItems": list::MAX_ITEMS, "items": item_schema() }
            }),
            &["items"],
            false,
        ),
        mcp::tool(
            "checklist_read",
            "Read this chat's checklist and how many items are open.",
            json!({}),
            &[],
            true,
        ),
    ]
}

impl ApiService {
    /// Whether this chat keeps a checklist: it is a chat, not a helper of one.
    pub(super) fn has_checklist(&self) -> bool {
        self.db
            .get_session(self.scope)
            .ok()
            .flatten()
            .is_some_and(|session| session.kind == SessionKind::Chat)
    }

    pub(super) fn run_checklist_tool(&self, name: &str, args: &Value) -> ApiResult<Value> {
        if !self.has_checklist() {
            return Err(super::mcp::bad("only chats have a checklist"));
        }
        let items = if name == "checklist_write" {
            self.require_write()?;
            let items = args
                .get("items")
                .ok_or_else(|| super::mcp::bad("`items` is required: the whole list"))?;
            let stored = list::write(self.db.as_ref(), self.scope, items)?;
            if let Some(sink) = &self.sink {
                sink.emit_insight(InsightEvent::Checklist {
                    session_id: self.scope,
                    items: stored.clone(),
                });
            }
            stored
        } else {
            list::read(self.db.as_ref(), self.scope)?
        };
        Ok(json!({ "open": list::open_count(&items), "items": items }))
    }
}
