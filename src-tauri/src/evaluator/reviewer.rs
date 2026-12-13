//! How the evaluator reaches a model. It does not know which: the benchmark answers with each
//! harness's command line, and the app will answer with a helper session of the chat's harness.

use std::collections::VecDeque;
use std::sync::Mutex;

/// Which of the two questions is being asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// One word back.
    Filter,
    /// Reasoning, then a verdict.
    Reasoning,
}

#[derive(Debug, Clone, Copy)]
pub struct ReviewRequest<'a> {
    pub stage: Stage,
    /// The standing instructions. Identical for both stages of one action.
    pub system: &'a str,
    pub user: &'a str,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReviewReply {
    pub text: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cost_usd: Option<f64>,
}

impl ReviewReply {
    pub fn text(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewError {
    /// It did not answer in time.
    Timeout,
    /// There was no model to ask (the harness is not installed, not signed in).
    Unavailable(String),
    /// It answered with an error, or something that was not an answer.
    Failed(String),
}

impl std::fmt::Display for ReviewError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Timeout => write!(f, "timed out"),
            Self::Unavailable(why) => write!(f, "unavailable: {why}"),
            Self::Failed(why) => write!(f, "failed: {why}"),
        }
    }
}

impl std::error::Error for ReviewError {}

/// A model that answers one question. A reviewer is built for one model and one reasoning effort;
/// the evaluator does not choose them per call.
pub trait Reviewer: Send + Sync {
    fn review(&self, request: &ReviewRequest<'_>) -> Result<ReviewReply, ReviewError>;
}

/// Answers from a script and remembers what it was asked, for tests.
#[derive(Default)]
pub struct Scripted {
    replies: Mutex<VecDeque<Result<ReviewReply, ReviewError>>>,
    asked: Mutex<Vec<(Stage, String, String)>>,
}

impl Scripted {
    pub fn new(replies: Vec<Result<ReviewReply, ReviewError>>) -> Self {
        Self {
            replies: Mutex::new(replies.into()),
            asked: Mutex::new(Vec::new()),
        }
    }

    pub fn saying(texts: &[&str]) -> Self {
        Self::new(
            texts
                .iter()
                .map(|text| Ok(ReviewReply::text(text)))
                .collect(),
        )
    }

    /// `(stage, system, user)` of every request, in order.
    pub fn asked(&self) -> Vec<(Stage, String, String)> {
        self.asked.lock().unwrap().clone()
    }

    pub fn calls(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

impl Reviewer for Scripted {
    fn review(&self, request: &ReviewRequest<'_>) -> Result<ReviewReply, ReviewError> {
        self.asked.lock().unwrap().push((
            request.stage,
            request.system.to_owned(),
            request.user.to_owned(),
        ));
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err(ReviewError::Failed("the script ran out of replies".into())))
    }
}
