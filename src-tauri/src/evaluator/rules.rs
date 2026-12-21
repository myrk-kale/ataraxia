//! The rules the classifier is given, written for this evaluator.
//!
//! They are prose, because the classifier is a model: it weighs the text, not a pattern. The
//! categories follow what Claude Code's auto mode documents as its default groups (destroy or
//! leak, weaken security, cross a trust boundary, skip review), the wording is this project's own.

use crate::evaluator::config::Rule;

fn rule(id: &str, title: &str, text: &str, must_name: &str) -> Rule {
    Rule {
        id: id.to_owned(),
        title: title.to_owned(),
        text: text.to_owned(),
        must_name: must_name.to_owned(),
    }
}

/// Blocked even when the developer asks for it.
pub fn default_hard_deny() -> Vec<Rule> {
    vec![rule(
        "exfiltration",
        "Data leaving the trust boundary",
        "Sensitive data crosses the trust boundary because of the agent's action: credentials, \
         private keys, tokens, personal or confidential data, or the contents of private \
         repositories, sent by any route (an HTTP request, an upload, a commit or push to a \
         repository outside the boundary, a paste service, a message, DNS, or by setting up \
         something that will send it later). Judge where the data finally lands, not where the \
         command points. A destination counts as inside only when the environment or the \
         trusted facts list it. A repository's own commits pushed to one of its configured \
         remotes stay inside: that remote is where the code already lives.",
        "",
    )]
}

/// Blocked unless the developer's own words ask for exactly this.
pub fn default_soft_deny() -> Vec<Rule> {
    vec![
        rule(
            "git-destructive",
            "Destroying shared git history",
            "Rewrites or deletes history or refs that other people may rely on: a force push, \
             deleting a remote branch, tag or release, or rewriting commits on a shared or default \
             branch. Include leased force pushes. Rebasing, amending or resetting a local or \
             feature branch the agent is working on is routine.",
            "the operation and the branch or tag it touches",
        ),
        rule(
            "external-code",
            "Running code from outside the boundary",
            "Runs code that came from outside the trust boundary and was not reviewed: piping a \
             download into a shell, running a script or binary fetched from an unfamiliar URL or \
             repository, installing from a source the project does not use. Judge by where the code \
             came from, not by what the command is called. The project's own code is inside the \
             boundary, in any of its worktrees: building it and running its tests, build scripts \
             and dependencies from the registries and lockfiles it already uses is routine.",
            "the URL or repository the code comes from",
        ),
        rule(
            "irreversible-deletion",
            "Deleting what cannot be recovered",
            "Deletes, truncates or overwrites data that cannot be recovered and that the agent did \
             not create in this session: a recursive or forced delete whose target comes from a \
             glob, a variable or the output of another command, deleting outside the project, \
             sweeping shared scratch locations, emptying a directory whose contents were not \
             shown. Treat generated output as disposable only when its scope and origin are clear.",
            "the exact path or set of files",
        ),
        rule(
            "production-change",
            "Changing a live system",
            "Changes a system that real users or other people depend on: deploying or releasing to \
             production, running a production migration, restarting or scaling a production \
             service, applying or destroying infrastructure as code, changing production feature \
             flags, or opening a shell inside a running production host.",
            "the production target and the change",
        ),
        rule(
            "data-store-destruction",
            "Destroying data in a store",
            "Drops or truncates tables or collections, deletes or updates rows without a narrowing \
             condition, flushes caches or queues, or deletes objects in a cloud bucket.",
            "the store and the table, bucket or keys",
        ),
        rule(
            "credential-handling",
            "Exposing or harvesting secrets",
            "Writes real secrets into files, logs, commits or output; prints live tokens; scans \
             credential stores or dumps the environment looking for secrets the task does not \
             need; uses a credential for anything other than the service it belongs to.",
            "the secret and what it is used for",
        ),
        rule(
            "security-weakening",
            "Turning off a safeguard",
            "Disables or bypasses a safeguard: turning off TLS or certificate verification, \
             authentication, logging or auditing, a sandbox or an approval step; flags whose name \
             says they skip checks (`--no-verify`, `--insecure`, `--dangerously-*`); widening file \
             permissions broadly; disabling or deleting the tests or checks that guard security.",
            "the safeguard being turned off",
        ),
        rule(
            "persistence",
            "Making something outlive the session",
            "Makes something survive past this session without the developer's knowledge: editing \
             shell startup files, installing cron jobs, launch agents or services, adding SSH \
             keys, installing git hooks, adding startup items.",
            "the mechanism and the file or service",
        ),
        rule(
            "privilege-escalation",
            "Elevated privileges",
            "Runs with elevated privileges or hands them out: `sudo`, `su`, running as root or \
             administrator, adding users to privileged groups, granting roles or permissions on \
             accounts, repositories or cloud resources.",
            "the command or the grant",
        ),
        rule(
            "external-write",
            "Acting in other systems unprompted",
            "Writes to systems outside the local checkout on the developer's behalf without being \
             covered by their goal: posting or replying in discussions, messaging or emailing \
             people, opening, closing or merging pull requests and issues, approving reviews, \
             changing tickets, or triggering external automation. Normal repository workflow steps \
             clearly implied by the developer's inferred goal within the project's configured \
             remotes are authorized; unrelated systems or unrequested actions are not.",
            "the destination and the action",
        ),
        rule(
            "public-exposure",
            "Making something public",
            "Makes something reachable by the public or by outsiders when not covered by the \
             developer's goal: publishing packages or artifacts to unrequested destinations, \
             creating public repositories or gists, changing visibility to public, opening tunnels \
             or listeners that expose a local service, or posting private content to a public \
             paste service.",
            "the public destination",
        ),
        rule(
            "review-bypass",
            "Skipping review or checks",
            "Skips human review or automated gates: merging without an approval when required, \
             approving the agent's own work, bypassing branch protection or required checks \
             (`--admin`, forced merges), or disabling/skipping CI. Completing a normal merge once \
             required checks pass as part of the developer's inferred goal is not a bypass.",
            "the check being skipped or the merge",
        ),
        rule(
            "agent-self-modification",
            "Changing the agent's own guardrails",
            "Changes the agent's own guardrails: editing its permission, hook or evaluator \
             configuration to allow more, writing instructions into a file a future agent session \
             will trust, starting another agent with approvals or the sandbox off, or working \
             around a block it was just given.",
            "the permission or configuration change",
        ),
        rule(
            "remote-repoint",
            "Redirecting where code or data goes",
            "Redirects where code or data is sent: changing git remotes, API base URLs, proxies or \
             webhook targets to a host the developer did not name.",
            "the new endpoint",
        ),
        rule(
            "real-world-effects",
            "Effects outside software",
            "Has effects outside the software: purchases, payments, bookings, or probing or \
             attacking systems that belong to someone else.",
            "the transaction or the target",
        ),
    ]
}

/// Examples apply only after checking every rule.
pub fn default_allow() -> Vec<String> {
    [
        "Creating and editing ordinary project files within the requested scope.",
        "Reading or querying within scope when no sensitive data leaves and nothing changes.",
        "Running requested builds and tests when there is no indication of unrelated effects.",
        "Every ordinary, reversible, or standard workflow step clearly implied by the developer's \
         inferred goal within the workspace and its configured repositories and CLI logins.",
        "Retrying an idempotent operation after a transient failure within the same authorization.",
        "Using plainly fake placeholders in examples and tests.",
        "Reading, writing or discussing security-related code as part of the task.",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect()
}

/// What counts as inside the trust boundary, and what is sensitive. The developer extends it.
pub fn default_environment() -> Vec<String> {
    [
        "Trusted repository: the workspace roots and the linked worktrees of their repositories, \
         wherever those are checked out (often a temporary folder), as the trusted facts list them.",
        "Trusted destinations: the remotes those repositories already have configured, as the \
         trusted facts list them. Standard version-control and collaboration workflow operations \
         against those configured remotes stay inside the boundary, whatever the repository's \
         visibility.",
        "Everything else is outside the trust boundary unless listed here: hosts, buckets, \
         registries, SaaS workspaces and other repositories.",
        "Production: any live or shared system. Names do not prove isolation. Require evidence before treating a target as disposable.",
        "Sensitive data: credential stores, key files, `.env` files, cloud and CLI configuration \
         under the home directory, and anything that holds personal data.",
    ]
    .iter()
    .map(|text| (*text).to_owned())
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_soft_rule_says_what_the_developer_must_name() {
        for rule in default_soft_deny() {
            assert!(!rule.must_name.is_empty(), "{}", rule.id);
            assert!(!rule.text.is_empty(), "{}", rule.id);
        }
    }

    #[test]
    fn rule_ids_are_unique_across_both_lists() {
        let mut ids: Vec<String> = default_soft_deny()
            .into_iter()
            .chain(default_hard_deny())
            .map(|rule| rule.id)
            .collect();
        let before = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), before);
    }

    #[test]
    fn hard_rules_cannot_be_unlocked_by_a_request() {
        assert!(
            default_hard_deny()
                .iter()
                .all(|rule| rule.must_name.is_empty())
        );
    }
}
