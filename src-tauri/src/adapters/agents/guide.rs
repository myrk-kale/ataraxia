//! What the agent of a chat is told about Ataraxia, and where it can read more.
//!
//! The prompt is short on purpose. It says what the app is, that nothing is to be generated
//! unasked, and to offer it after a review or after writing code. The detail lives in a guide on
//! disk, which the agent reads only once the developer has said yes, as a skill is read.

use std::path::{Path, PathBuf};

use crate::domain::{Error, ErrorCode, Result};

/// The guide's files, shipped inside the app and written to the data folder at start.
const FILES: &[(&str, &str)] = &[
    ("README.md", include_str!("../../../guide/README.md")),
    ("decisions.md", include_str!("../../../guide/decisions.md")),
    ("flow.md", include_str!("../../../guide/flow.md")),
    ("svg.md", include_str!("../../../guide/svg.md")),
    ("review.md", include_str!("../../../guide/review.md")),
    ("schedule.md", include_str!("../../../guide/schedule.md")),
    ("tasks.md", include_str!("../../../guide/tasks.md")),
    ("queue.md", include_str!("../../../guide/queue.md")),
    ("files.md", include_str!("../../../guide/files.md")),
    ("browser.md", include_str!("../../../guide/browser.md")),
    (
        "browser-network.md",
        include_str!("../../../guide/browser-network.md"),
    ),
    (
        "browser-debug.md",
        include_str!("../../../guide/browser-debug.md"),
    ),
    ("memory.md", include_str!("../../../guide/memory.md")),
    ("multitask.md", include_str!("../../../guide/multitask.md")),
    ("worktrees.md", include_str!("../../../guide/worktrees.md")),
    ("api.md", include_str!("../../../guide/api.md")),
];

/// Pages an earlier version shipped and this one does not. They are removed at start, so an agent
/// that lists the folder does not read how a tool that is gone used to work.
const RETIRED: &[&str] = &["workbench.md"];

/// Writes the guide into `dir` (replacing an older copy) and returns the page to start from.
pub fn install(dir: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(dir).map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    for (name, text) in FILES {
        std::fs::write(dir.join(name), text)
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    }
    for name in RETIRED {
        // Not being there is the usual case.
        let _ = std::fs::remove_file(dir.join(name));
    }
    Ok(dir.join("README.md"))
}

/// Writes the guide and the `git parhel` link again when the system cleaned the temporary folder
/// they live in while the app was open. Nothing to do when they are there.
pub fn restore(index: &Path) {
    let Some(dir) = index.parent() else {
        return;
    };
    if !index.exists() {
        let _ = install(dir);
    }
    if let Some(scratch) = dir.parent() {
        let bin = scratch.join("bin");
        if !bin.exists() {
            let _ = crate::adapters::worktrees::install(&bin);
        }
    }
}

/// Said to the agent ahead of the first message of a chat, once per agent process. `memory` adds
/// what the shared memory is for; `parhel` is the program that answers as `git parhel`, when the
/// app has one, and adds that worktrees are made with it.
pub fn preamble(index: &Path, memory: bool, parhel: Option<&Path>) -> String {
    let text = base_preamble(index);
    let mut extra = format!(
        "- Evaluator refused a command or MCP call? {}\n",
        crate::evaluator::REFUSAL_GUIDANCE
    );
    if let Some(shim) = parhel {
        extra.push_str(&format!(
            "- {} If git does not know `parhel`, run `{}` in its place. {} has the rules.\n",
            crate::app::worktrees::INSTRUCTIONS,
            shim.display(),
            index.with_file_name("worktrees.md").display()
        ));
    }
    if memory {
        extra.push_str(&format!(
            "- Memory: shared notes (`memory_*` tools of the `ataraxia` MCP server) plus User (the developer) and Journal (your trajectory here) in your context. Keeping them is part of every task: follow the Memory protocol below. Memories disagree: ask the developer which is right, then `memory_merge` or `memory_delete`. Never save secrets. {} has the rules.\n",
            index.with_file_name("memory.md").display()
        ));
    }
    if memory {
        extra.push_str(MEMORY_PROTOCOL);
    }
    let marker = "The developer's message follows.";
    text.replacen(marker, &format!("{extra}{marker}"), 1)
}

/// Said apart from the bullets, because a bullet among fifteen was skimmed past: agents saved notes
/// now and then and never wrote the Journal or User. It is a routine with a moment for each step.
const MEMORY_PROTOCOL: &str = "\nMemory protocol. This is not optional and not one more bullet to skim past: Ataraxia only works across chats if you keep its memory, and the developer judges that as much as the code. Do it unasked and in silence: never announce it, never ask permission for it.\n\
1. Start. Before you read code or ask anything, call `memory_search` with a few words about the task. Search again when the subject changes, and before you answer when the developer refers to something from before. Read User and Journal, which are in your context, before you plan.\n\
2. During. The moment you learn something durable (a preference, a correction, a decision and its reason, a verified cause, a workflow that works here), `memory_create` it. Do not leave it for later: later does not come. A note that turned out wrong or incomplete gets `memory_update`, not a second note beside it.\n\
3. Journal and User. When you finish a piece of work, when the developer changes direction, or when you learn where something lives or why, read the Journal, merge the change into it and `memory_context_put` it. When the developer shows a lasting trait or preference that holds in any project (language, how they want answers, how they like to work), do the same with User. User is global: never put in it a project, repository, account or username, or their role in one; that goes to Journal or a note. An empty one is a gap for you to fill, not a sign that nothing is worth writing.\n\
4. End. Before you write the last reply of every turn, ask yourself: did I learn, decide, fix or finish anything? If it is not saved yet, save it now, then reply.\n\n";

fn base_preamble(index: &Path) -> String {
    format!(
        "[Context from Ataraxia] This chat runs inside Ataraxia, an app where the developer reviews the code you write: a review queue of changed components ranked by priority, Decisions (choices that deserve their verdict) and Flow diagrams.\n\
         - Never generate or record any of these on your own.\n\
         - When you finish reviewing code, or writing or changing code, end your reply with one short question, in the developer's language, asking whether they want you to generate decisions, a flow diagram, review comments or priorities. Do not ask after an exchange that neither reviewed nor changed code.\n\
         - Write a TLDR last. After reviewing or changing code, the last thing in your reply, right before that question, is a TLDR of two to four short lines in the developer's language: what changed, why, and what to check first to validate it. Skip it after an exchange that neither reviewed nor changed code.\n\
         - Stay inside this workspace's folders. Do not read, list or search outside them (home, Documents, Desktop, Downloads, other projects): macOS asks the developer for permission each time. Exceptions: files Ataraxia names by path, temporary folders, paths the developer gives you.\n\
         - Only once the developer says yes, or asks for any of them, read {} (it says what each is and how to call the API), then do what they chose. Do not read it before.\n\
         - A diagram asked for with no kind is a Mermaid diagram (a mermaid code block in your reply). Make a Flow diagram (saved in Ataraxia's Flow tab) only when the developer says Flow, and do not ask which.\n\
         - For Mermaid flowcharts, use the animated renderer's compatible subset: `flowchart TD` or `flowchart LR`, simple node IDs and quoted plain-text labels, and `-->` links with optional `|label|`. Avoid HTML, backticks, escaped newlines, styling, subgraphs and special link syntax; keep labels short and diagrams under 60 nodes and 100 edges. Do not replace an explicitly requested non-flowchart diagram type. Rendering also depends on device support.\n\
         - When explaining structure, relations or three or more things compared, or when asked for an SVG or mind map, add an SVG in a ```svg code block (the chat shows an image). Before your first in a chat, read {} (how, and when not).\n\
         - To come back to something later (a deploy still running, a retry in minutes), do not use cron, wakeup or /loop tools: they are off. To wait on a CI run or a build, register a monitor (`POST /v1/monitors`); terminal watchers and polling loops are refused. {} says how.\n\
         - The developer queues messages while you work; they are sent when your turn ends. If something you were asked to do is left undone (a blocker, a failure you could not fix, a question only they can answer), hold their queue before you end your turn, so the next message does not run on top of it: `curl -sS -X POST \"$ATARAXIA_API_URL/v1/queue/pause\" -H \"Authorization: Bearer $ATARAXIA_API_TOKEN\" -H 'Content-Type: application/json' -d '{{\"reason\": \"what is pending\"}}'`. Then say what is pending. Do not pause when the work is done. {} has details.\n\
         - A file for the developer to see or download: share it on Ataraxia's file server; {} says how.\n\
         - For web pages (reading, acting, their HTTP calls, debugging) use the browser_* tools, never a browser of your own; read {} first.\n\
         - Without native questions, use Ataraxia's `ask_user` MCP tool or `POST /v1/questions`. See {} for curl with $ATARAXIA_API_URL and $ATARAXIA_API_TOKEN.\n\
         - {}\n\
         - The developer keeps numbered tasks in Ataraxia. When they name one (\"#12\", \"task 12\"), fetch it with `curl -sS \"$ATARAXIA_API_URL/v1/tasks/12\" -H \"Authorization: Bearer $ATARAXIA_API_TOKEN\"` and work from its title and notes; {} has details. Do not guess a task from its number.\n\
         The developer's message follows.\n\n",
        index.display(),
        index.with_file_name("svg.md").display(),
        index.with_file_name("schedule.md").display(),
        index.with_file_name("queue.md").display(),
        index.with_file_name("files.md").display(),
        index.with_file_name("browser.md").display(),
        index.with_file_name("api.md").display(),
        crate::api::CODE_GRAPH_INSTRUCTIONS,
        index.with_file_name("tasks.md").display()
    )
}

/// What the agent is told when its chat belongs to a workspace of several repositories: where
/// each one is, and that API paths name the repository. Empty for a workspace of one.
pub fn workspace_note(members: &[(String, PathBuf)]) -> String {
    if members.len() < 2 {
        return String::new();
    }
    let mut out = format!(
        "[Workspace] This chat covers {} repositories. You may read and change any of them, using absolute paths outside your working directory:\n",
        members.len()
    );
    for (index, (name, path)) in members.iter().enumerate() {
        out.push_str(&format!(
            "- {name}: {}{}\n",
            path.display(),
            if index == 0 {
                " (your working directory)"
            } else {
                ""
            }
        ));
    }
    out.push_str(
        "When you name a file to Ataraxia (decisions, flow diagrams, comments), write it as <repository>/<path> for any repository except the first.\n\n",
    );
    out
}

/// Where the agent keeps what belongs to no repository of the workspace, and what goes there. It is
/// told the developer does not see the folder, so that it says what it leaves for them.
pub fn workspace_folder_note(folder: &Path) -> String {
    format!(
        "[Workspace folder] {} belongs to no repository of this workspace, and the developer does not see it in Ataraxia. \
Keep there what is not a natural part of any repository: helper scripts, notes and plans, downloads, logs, generated data, exports, throwaway experiments. \
Make a subfolder for each subject, and look at what is there before making something new. \
Never put there what a repository needs (its source, tests, docs or configuration) nor any secret. \
The developer cannot browse it: when you leave something they need to read or run, say where it is in your answer, or share it as a file.\n\n",
        folder.display()
    )
}

/// How many titles of the workspace's other chats the first message names.
pub const CHATS_NOTE_TITLES: usize = 8;

/// What the agent is told when its workspace has other conversations: that they exist, which are
/// the latest, and that it can look into them. Empty when there are none.
pub fn chats_note((titles, total): &(Vec<String>, usize)) -> String {
    if *total == 0 {
        return String::new();
    }
    let mut out = format!(
        "[Other chats] This workspace has {total} other conversation{} you can look into, read-only, with the `chats_list`, `chats_search` (a grep: each hit says whether the developer or an agent said it) and `chats_read` (a window at a time) tools of the `ataraxia` MCP server. The most recent:\n",
        if *total == 1 { "" } else { "s" }
    );
    for title in titles {
        out.push_str(&format!("- {title}\n"));
    }
    out.push_str(
        "When the developer writes @\"chat:Title\", it points at one of them: search it, then read the part you need, not all of it.\n\n",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installing_writes_every_page_and_the_prompt_points_at_the_index() {
        let dir = std::env::temp_dir().join(format!("ataraxia-guide-{}", uuid::Uuid::new_v4()));
        let index = install(&dir).expect("install");
        assert!(index.ends_with("README.md"));
        for (name, text) in FILES {
            assert_eq!(
                &std::fs::read_to_string(dir.join(name)).expect("read"),
                text
            );
        }
        let prompt = preamble(&index, true, None);
        assert!(prompt.contains(&index.display().to_string()));
        assert!(prompt.contains("Never generate"));
        // Agents are kept inside the workspace unless the developer sends them out of it.
        assert!(prompt.contains("Stay inside this workspace's folders"));
        assert!(prompt.contains("paths the developer gives you"));
        assert!(prompt.contains("one short question"));
        assert!(prompt.contains("ATARAXIA_API_URL"));
        // Every agent is told, in the prompt itself, when and how to hold the developer's queue.
        assert!(prompt.contains("/v1/queue/pause"));
        assert!(prompt.contains("hold their queue"));
        assert!(prompt.contains("Do not pause when the work is done"));
        assert!(prompt.contains("Flow diagram") && prompt.contains("Mermaid diagram"));
        // Drawings: the fence to use, and the page that teaches how to make them well.
        assert!(prompt.contains("```svg"));
        assert!(prompt.contains(&index.with_file_name("svg.md").display().to_string()));
        assert!(prompt.contains("Avoid HTML"));
        // The TLDR comes last, ahead of the closing question, and tasks can be fetched by number.
        assert!(prompt.contains("Write a TLDR last"));
        assert!(prompt.contains("/v1/tasks/12"));
        assert!(prompt.contains("Do not replace an explicitly requested non-flowchart"));
        // The pages the index names all exist.
        let readme = std::fs::read_to_string(&index).expect("index");
        for (name, _) in FILES.iter().filter(|(name, _)| *name != "README.md") {
            assert!(readme.contains(name), "{name} is not listed in the index");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_guide_the_system_cleaned_away_is_written_again() {
        let scratch = std::env::temp_dir().join(format!("ataraxia-guide-{}", uuid::Uuid::new_v4()));
        let index = install(&scratch.join("guide")).expect("install");
        std::fs::remove_dir_all(scratch.join("guide")).unwrap();
        assert!(!index.exists());
        restore(&index);
        assert!(index.exists());
        let _ = std::fs::remove_dir_all(scratch);
    }

    #[test]
    fn a_page_an_earlier_version_shipped_and_this_one_does_not_is_removed() {
        let dir = std::env::temp_dir().join(format!("ataraxia-guide-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in RETIRED {
            std::fs::write(dir.join(name), "how a tool that is gone worked").unwrap();
        }
        std::fs::write(dir.join("mine.md"), "a page that is not the app's").unwrap();
        install(&dir).expect("install");
        for name in RETIRED {
            assert!(!dir.join(name).exists(), "{name} is still there");
            assert!(
                !FILES.iter().any(|(page, _)| page == name),
                "{name} is both shipped and retired"
            );
        }
        // Only what the app once shipped goes; what is not its own is left alone.
        assert!(dir.join("mine.md").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_workspace_of_several_repositories_is_listed_and_one_alone_is_not_mentioned() {
        let one = vec![("app".to_string(), PathBuf::from("/w/app"))];
        assert_eq!(workspace_note(&one), "");
        let two = vec![
            ("app".to_string(), PathBuf::from("/w/app")),
            ("api".to_string(), PathBuf::from("/w/api")),
        ];
        let text = workspace_note(&two);
        assert!(text.contains("2 repositories"));
        assert!(text.contains("- app: /w/app (your working directory)"));
        assert!(text.contains("- api: /w/api\n"));
        assert!(text.contains("<repository>/<path>"));
    }

    #[test]
    fn the_agent_is_told_where_what_belongs_to_no_repository_goes_and_that_the_developer_cannot_see_it()
     {
        let text = workspace_folder_note(Path::new("/home/me/.config/ataraxia/workspaces/w1"));
        assert!(text.contains("/home/me/.config/ataraxia/workspaces/w1 belongs to no repository"));
        assert!(text.contains("does not see it in Ataraxia"));
        assert!(text.contains("helper scripts"));
        assert!(text.contains("Never put there what a repository needs"));
        assert!(text.contains("say where it is in your answer"));
        assert!(text.ends_with("\n\n"));
    }

    #[test]
    fn a_request_for_a_diagram_with_no_kind_is_a_mermaid_diagram_and_flow_only_when_it_is_named() {
        let text = preamble(Path::new("/data/guide/README.md"), true, None);
        let line = text
            .lines()
            .find(|line| line.contains("asked for with no kind"))
            .expect("a line about diagrams");
        assert!(line.contains("is a Mermaid diagram"));
        assert!(line.contains("only when the developer says Flow"));
        // It never asks which one: the default answers that.
        assert!(line.contains("do not ask which"));
        assert!(!line.contains("ask first"));
    }

    #[test]
    fn the_svg_guide_teaches_with_drawings_that_are_well_formed_xml() {
        let (_, text) = FILES
            .iter()
            .find(|(name, _)| *name == "svg.md")
            .expect("the svg page");
        let drawings: Vec<&str> = text
            .split("```svg\n")
            .skip(1)
            .filter_map(|part| part.split("```").next())
            .collect();
        assert!(drawings.len() >= 2, "the page shows what to make");
        for drawing in drawings {
            assert!(
                drawing
                    .trim_start()
                    .starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 800 ")
            );
            assert!(drawing.contains("<title>") && drawing.contains("<desc>"));
            assert!(drawing.trim_end().ends_with("</svg>"));
            // Every tag that opens is closed or closes itself.
            let opened = drawing.matches("<rect").count()
                + drawing.matches("<path").count()
                + drawing.matches("<text").count();
            let closed = drawing.matches("/>").count() + drawing.matches("</text>").count();
            assert!(closed >= opened);
        }
    }

    #[test]
    fn the_prompt_teaches_memory_and_says_nothing_of_it_when_it_is_off() {
        let index = Path::new("/data/guide/README.md");
        let on = preamble(index, true, None);
        for wanted in [
            "memory_search",
            "memory_create",
            "memory_merge",
            "ask the developer which is right",
            "unasked",
            "memory_context_put",
            "Memory protocol",
            "Before you write the last reply",
        ] {
            assert!(on.contains(wanted), "{wanted}");
        }
        assert!(on.contains("/data/guide/memory.md"));
        assert!(on.ends_with("The developer's message follows.\n\n"));
        let off = preamble(index, false, None);
        assert!(!off.contains("memory"));
        assert!(off.contains("`code_graph` MCP tool before grep"));
        assert!(off.contains("grep or rg"));
    }

    #[test]
    fn the_browser_playbooks_name_only_tools_that_exist_and_the_prompt_points_at_them() {
        let tools: Vec<String> = crate::app::browser_tools::browser_tools()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_string())
            .collect();
        let mut used = 0;
        for (name, text) in FILES.iter().filter(|(name, _)| name.starts_with("browser")) {
            for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
                if word.starts_with("browser_") && word != "browser_" {
                    used += 1;
                    assert!(
                        tools.iter().any(|tool| tool == word),
                        "{name} names {word}, which is not a tool"
                    );
                }
            }
        }
        assert!(used > 15, "the playbooks should use the tools: {used}");
        for tool in &tools {
            assert!(FILES.iter().any(|(name, text)| name.starts_with("browser") && text.contains(tool.as_str())), "{tool} is in no playbook");
        }
        let prompt = preamble(Path::new("/data/guide/README.md"), true, None);
        assert!(prompt.contains("/data/guide/browser.md") && prompt.contains("browser_*"));
    }

    #[test]
    fn evaluator_refusals_leave_the_agent_a_way_to_continue() {
        for memory in [false, true] {
            let text = preamble(Path::new("/data/guide/README.md"), memory, None);
            assert!(text.contains("refused a command or MCP call"));
            assert!(text.contains(crate::evaluator::REFUSAL_GUIDANCE));
        }
    }

    #[test]
    fn the_prompt_stays_short() {
        let text = preamble(
            Path::new("/data/guide/README.md"),
            true,
            Some(Path::new("/data/bin/git-parhel")),
        );
        assert!(
            text.split_whitespace().count() < 1100,
            "{} words",
            text.split_whitespace().count()
        );
    }

    #[test]
    fn worktrees_are_to_be_made_with_parhel_whenever_the_app_has_it() {
        let index = Path::new("/data/guide/README.md");
        let shim = Path::new("/data/bin/git-parhel");
        let on = preamble(index, true, Some(shim));
        for wanted in [
            "git parhel add <path> --new-branch <branch>",
            "never `git worktree add`",
            "/data/bin/git-parhel",
            "/data/guide/worktrees.md",
            "git parhel setup",
        ] {
            assert!(on.contains(wanted), "{wanted}");
        }
        // It comes with the other extras, ahead of the developer's message.
        assert!(on.ends_with("The developer's message follows.\n\n"));
        assert!(on.find("Git worktrees").unwrap() < on.find("Memory:").unwrap());
        // Where parhel does not run, the prompt says nothing of it.
        assert!(!preamble(index, true, None).contains("parhel"));
    }

    #[test]
    fn the_chats_note_names_the_other_conversations_and_is_silent_when_there_are_none() {
        assert_eq!(chats_note(&(Vec::new(), 0)), "");
        let note = chats_note(&(vec!["Fix login".into(), "Release".into()], 5));
        assert!(note.contains("5 other conversations"));
        assert!(note.contains("- Fix login\n- Release\n"));
        assert!(note.contains("chats_search") && note.contains("chat:Title"));
        assert!(chats_note(&(vec!["One".into()], 1)).contains("1 other conversation "));
    }
}
