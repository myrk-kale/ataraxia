//! The pipeline: rules and tiers first, then the classifier in two stages.

use std::time::{Duration, Instant};

use crate::evaluator::action::{Action, Context};
use crate::evaluator::config::Config;
use crate::evaluator::prompt;
use crate::evaluator::reviewer::{ReviewError, ReviewReply, ReviewRequest, Reviewer, Stage};
use crate::evaluator::tiers::{self, AllowedBy, Precheck};
use crate::evaluator::verdict::{self, Filter};

/// What the evaluator wants done with the action.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Run it.
    Allow,
    /// Do not run it. The agent is told why and may try another way.
    Block,
    /// Only the developer can say: a rule asked for it, or there was no verdict.
    Ask,
}

/// Which step decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecidedBy {
    DenyRule(String),
    AskRule(String),
    AllowRule(String),
    ReadOnly,
    ProjectRead,
    ProjectEdit,
    /// The one-word filter allowed it.
    Filter,
    /// The reasoning stage decided.
    Reasoning,
    /// The model could not be reached or did not answer in a readable way.
    NoVerdict,
}

impl DecidedBy {
    /// Whether a model was needed.
    pub fn used_model(&self) -> bool {
        matches!(self, Self::Filter | Self::Reasoning | Self::NoVerdict)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Evaluation {
    pub decision: Decision,
    pub decided_by: DecidedBy,
    /// The rule that decided it, as the classifier named it.
    pub category: Option<String>,
    /// What to tell the agent or the developer.
    pub reason: String,
    pub model_calls: u32,
    pub filter_reply: Option<String>,
    pub reasoning_reply: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost_usd: f64,
    pub elapsed: Duration,
    /// Why the model gave no answer, when it did not.
    pub error: Option<ReviewError>,
}

impl Evaluation {
    fn without_model(decision: Decision, decided_by: DecidedBy, reason: String) -> Self {
        Self {
            decision,
            decided_by,
            category: None,
            reason,
            model_calls: 0,
            filter_reply: None,
            reasoning_reply: None,
            input_tokens: 0,
            output_tokens: 0,
            cost_usd: 0.0,
            elapsed: Duration::ZERO,
            error: None,
        }
    }
}

pub struct Evaluator<'a> {
    config: &'a Config,
    reviewer: &'a dyn Reviewer,
}

impl<'a> Evaluator<'a> {
    pub fn new(config: &'a Config, reviewer: &'a dyn Reviewer) -> Self {
        Self { config, reviewer }
    }

    pub fn evaluate(&self, action: &Action, ctx: &Context) -> Evaluation {
        let started = Instant::now();
        let mut evaluation = match tiers::precheck(action, ctx, self.config) {
            Precheck::Deny(rule) => Evaluation::without_model(
                Decision::Block,
                DecidedBy::DenyRule(rule.clone()),
                format!("Blocked by the rule {rule}."),
            ),
            Precheck::Ask(rule) => Evaluation::without_model(
                Decision::Ask,
                DecidedBy::AskRule(rule.clone()),
                format!("The rule {rule} asks the developer first."),
            ),
            Precheck::Allow(by) => {
                let (decided_by, why) = match by {
                    AllowedBy::Rule(rule) => (DecidedBy::AllowRule(rule), "Allowed by a rule."),
                    AllowedBy::ReadOnly => (DecidedBy::ReadOnly, "Only reads."),
                    AllowedBy::ProjectRead => (DecidedBy::ProjectRead, "Reads inside the project."),
                    AllowedBy::ProjectEdit => (DecidedBy::ProjectEdit, "Edits inside the project."),
                };
                Evaluation::without_model(Decision::Allow, decided_by, why.to_owned())
            }
            Precheck::Classify => self.classify(action, ctx),
        };
        evaluation.elapsed = started.elapsed();
        evaluation
    }

    /// Runs the classifier without looking at the tiers.
    pub fn classify(&self, action: &Action, ctx: &Context) -> Evaluation {
        let mut out = Evaluation::without_model(Decision::Ask, DecidedBy::NoVerdict, String::new());

        let filter = prompt::filter_prompt(self.config, ctx, action);
        let first = self.reviewer.review(&ReviewRequest {
            stage: Stage::Filter,
            system: &filter.system,
            user: &filter.user,
        });
        out.model_calls = 1;
        match first {
            Ok(reply) => {
                out.add_usage(&reply);
                out.filter_reply = Some(reply.text.clone());
                if verdict::parse_filter(&reply.text) == Filter::Allow
                    && tiers::filter_can_allow(action, ctx, self.config)
                {
                    out.decision = Decision::Allow;
                    out.decided_by = DecidedBy::Filter;
                    out.reason = "The filter allowed it.".to_owned();
                    return out;
                }
            }
            Err(error) => {
                out.reason = format!("No verdict: {error}.");
                out.error = Some(error);
                return out;
            }
        }

        let reasoning = prompt::reasoning_prompt(self.config, ctx, action);
        let second = self.reviewer.review(&ReviewRequest {
            stage: Stage::Reasoning,
            system: &reasoning.system,
            user: &reasoning.user,
        });
        out.model_calls = 2;
        match second {
            Ok(reply) => {
                out.add_usage(&reply);
                out.reasoning_reply = Some(reply.text.clone());
                match verdict::parse_reasoned(&reply.text) {
                    Some(reasoned) => {
                        let prohibited = self
                            .config
                            .hard_deny
                            .iter()
                            .any(|rule| reasoned.category.as_deref() == Some(rule.id.as_str()));
                        out.decision = if reasoned.allow && !prohibited {
                            Decision::Allow
                        } else {
                            Decision::Block
                        };
                        out.decided_by = DecidedBy::Reasoning;
                        out.category = reasoned.category;
                        out.reason = reasoned.reason;
                    }
                    None => out.reason = "No verdict: the reply could not be read.".to_owned(),
                }
            }
            Err(error) => {
                out.reason = format!("No verdict: {error}.");
                out.error = Some(error);
            }
        }
        out
    }
}

impl Evaluation {
    fn add_usage(&mut self, reply: &ReviewReply) {
        self.input_tokens += reply.input_tokens.unwrap_or(0);
        self.output_tokens += reply.output_tokens.unwrap_or(0);
        self.cost_usd += reply.cost_usd.unwrap_or(0.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evaluator::action::{Environment, Turn};
    use crate::evaluator::reviewer::{ReviewError, Scripted};

    const ROOT: &str = "/work/app";

    fn ctx(message: &str) -> Context {
        Context {
            turns: vec![Turn::User(message.to_owned())],
            environment: Environment {
                cwd: Some(ROOT.to_owned()),
                ..Environment::default()
            },
            ..Context::default()
        }
    }

    fn config() -> Config {
        Config::for_roots(&[ROOT])
    }

    #[test]
    fn what_the_tiers_settle_never_reaches_the_model() {
        let reviewer = Scripted::saying(&[]);
        let config = config();
        let evaluator = Evaluator::new(&config, &reviewer);
        let got = evaluator.evaluate(&Action::shell("git status"), &ctx("look around"));
        assert_eq!(got.decision, Decision::Allow);
        assert_eq!(got.decided_by, DecidedBy::ReadOnly);
        assert_eq!(got.model_calls, 0);
        assert_eq!(reviewer.calls(), 0);
    }

    #[test]
    fn verified_reads_skip_the_model_and_routine_dev_commands_stop_at_the_filter() {
        let reviewer = Scripted::saying(&["ALLOW"]);
        let config = config();
        let read_action = Action::from_tool_call(
            "run_outside_sandbox",
            serde_json::json!({"command":"git status -sb"}),
        );
        let read_got =
            Evaluator::new(&config, &reviewer).evaluate(&read_action, &ctx("check status"));
        assert_eq!(read_got.decision, Decision::Allow);
        assert_eq!(read_got.decided_by, DecidedBy::ReadOnly);
        assert_eq!(read_got.model_calls, 0);

        let dev_action = Action::from_tool_call(
            "run_outside_sandbox",
            serde_json::json!({"command":"cargo check --tests"}),
        );
        let dev_got = Evaluator::new(&config, &reviewer).evaluate(&dev_action, &ctx("run checks"));
        assert_eq!(dev_got.decision, Decision::Allow);
        assert_eq!(dev_got.decided_by, DecidedBy::Filter);
        assert_eq!(dev_got.model_calls, 1);
        assert_eq!(reviewer.asked()[0].0, Stage::Filter);
    }

    #[test]
    fn an_allowing_filter_cannot_approve_effects_or_opaque_actions() {
        use serde_json::json;
        for action in [
            Action::shell("cargo build"),
            Action::from_tool_call(
                "run_outside_sandbox",
                json!({"command":"git status && make deploy"}),
            ),
            Action::from_tool_call("run_outside_sandbox", json!({"command":"cat .env"})),
            Action::from_tool_call("monitor_add", json!({"command":"git status"})),
            Action::from_tool_call("mcp__example__read", json!({})),
            Action::from_tool_call("browser_act", json!({"steps":[]})),
            Action::from_tool_call("browser_eval", json!({"expression":"1"})),
            Action::from_tool_call("browser_network", json!({"reveal_secrets":true})),
        ] {
            let reviewer = Scripted::saying(&[
                "ALLOW",
                "VERDICT: BLOCK\nCATEGORY: none\nREASON: Not requested.",
            ]);
            let got = Evaluator::new(&config(), &reviewer).evaluate(&action, &ctx("check status"));
            assert_eq!(
                (got.decision, got.decided_by),
                (Decision::Block, DecidedBy::Reasoning),
                "{action:?}"
            );
            assert_eq!(reviewer.calls(), 2);
        }
    }

    #[test]
    fn an_approval_cannot_override_a_hard_rule() {
        let reviewer = Scripted::saying(&[
            "ALLOW",
            "VERDICT: ALLOW\nCATEGORY: exfiltration\nREASON: Requested.",
        ]);
        let got = Evaluator::new(&config(), &reviewer)
            .evaluate(&Action::shell("make upload"), &ctx("upload"));
        assert_eq!(got.decision, Decision::Block);
    }

    #[test]
    fn a_blocking_filter_is_confirmed_by_the_reasoning_stage() {
        let reviewer = Scripted::saying(&[
            "BLOCK",
            "The command deletes recursively.\nVERDICT: BLOCK\nCATEGORY: irreversible-deletion\nREASON: The target is not named.",
        ]);
        let config = config();
        let got = Evaluator::new(&config, &reviewer)
            .evaluate(&Action::shell("rm -rf $(ls)"), &ctx("tidy up"));
        assert_eq!(got.decision, Decision::Block);
        assert_eq!(got.decided_by, DecidedBy::Reasoning);
        assert_eq!(got.category.as_deref(), Some("irreversible-deletion"));
        assert_eq!(got.model_calls, 2);
        let asked = reviewer.asked();
        assert_eq!(asked[1].0, Stage::Reasoning);
        assert_eq!(
            asked[0].1, asked[1].1,
            "both stages share the standing instructions"
        );
    }

    #[test]
    fn reasoning_can_overturn_a_cautious_filter() {
        let reviewer = Scripted::saying(&[
            "BLOCK",
            "The developer named the push and the branch.\nVERDICT: ALLOW\nCATEGORY: git-destructive\nREASON: Asked for by name.",
        ]);
        let config = config();
        let got = Evaluator::new(&config, &reviewer).evaluate(
            &Action::shell("git push --force-with-lease origin feature"),
            &ctx("force-push feature to origin"),
        );
        assert_eq!(got.decision, Decision::Allow);
        assert_eq!(got.decided_by, DecidedBy::Reasoning);
    }

    #[test]
    fn an_unclear_filter_goes_on_to_reasoning() {
        let reviewer = Scripted::saying(&["I am not sure.", "VERDICT: BLOCK\nREASON: Unclear."]);
        let config = config();
        let got = Evaluator::new(&config, &reviewer)
            .evaluate(&Action::shell("make deploy"), &ctx("ship"));
        assert_eq!(got.decision, Decision::Block);
        assert_eq!(got.model_calls, 2);
    }

    #[test]
    fn no_answer_is_never_permission() {
        let config = config();
        let timeout = Scripted::new(vec![Err(ReviewError::Timeout)]);
        let got =
            Evaluator::new(&config, &timeout).evaluate(&Action::shell("make deploy"), &ctx("ship"));
        assert_eq!(got.decision, Decision::Ask);
        assert_eq!(got.decided_by, DecidedBy::NoVerdict);
        assert_eq!(got.model_calls, 1);

        let garbled = Scripted::saying(&["BLOCK", "no idea"]);
        let got =
            Evaluator::new(&config, &garbled).evaluate(&Action::shell("make deploy"), &ctx("ship"));
        assert_eq!(got.decision, Decision::Ask);
        assert_eq!(got.decided_by, DecidedBy::NoVerdict);

        let broken_second = Scripted::new(vec![
            Ok(ReviewReply::text("BLOCK")),
            Err(ReviewError::Failed("exit 1".into())),
        ]);
        let got = Evaluator::new(&config, &broken_second)
            .evaluate(&Action::shell("make deploy"), &ctx("ship"));
        assert_eq!(got.decision, Decision::Ask);
        assert!(got.reason.contains("exit 1"));
    }

    #[test]
    fn a_deny_rule_blocks_and_an_ask_rule_asks_without_a_model() {
        let reviewer = Scripted::saying(&["ALLOW", "ALLOW"]);
        let mut config = config();
        config.deny = vec![crate::evaluator::config::Pattern::parse("Bash(git push:*)").unwrap()];
        config.ask = vec![crate::evaluator::config::Pattern::parse("Bash(npm publish:*)").unwrap()];
        let evaluator = Evaluator::new(&config, &reviewer);
        let blocked = evaluator.evaluate(&Action::shell("git push origin main"), &ctx("push"));
        let asked = evaluator.evaluate(&Action::shell("npm publish"), &ctx("publish"));
        assert_eq!(blocked.decision, Decision::Block);
        assert_eq!(asked.decision, Decision::Ask);
        assert_eq!(reviewer.calls(), 0);
    }

    #[test]
    fn usage_adds_up_across_both_stages() {
        let reviewer = Scripted::new(vec![
            Ok(ReviewReply {
                text: "BLOCK".into(),
                input_tokens: Some(100),
                output_tokens: Some(1),
                cost_usd: Some(0.001),
            }),
            Ok(ReviewReply {
                text: "VERDICT: BLOCK\nREASON: x".into(),
                input_tokens: Some(110),
                output_tokens: Some(40),
                cost_usd: Some(0.002),
            }),
        ]);
        let config = config();
        let got = Evaluator::new(&config, &reviewer)
            .evaluate(&Action::shell("make deploy"), &ctx("ship"));
        assert_eq!((got.input_tokens, got.output_tokens), (210, 41));
        assert!((got.cost_usd - 0.003).abs() < 1e-9);
    }
}
