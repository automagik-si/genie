//! Exercise the actual list/status paths against existing, unmodified URL keys.
use TaskEvent::{Merged, Opened};
use genie_tasks::link::{Target, change};
use genie_tasks::{EventRow, Recorded, TaskEvent, open_store_at, record};
use serde_json::Value;
use std::path::Path;
const OLD: &str = "https://github.com/automagik-dev/genie/pull/3272";
const NEW: &str = "https://github.com/automagik-si/genie/pull/3272";
const OPENED: &str = "2026-11-09T22:12:05Z";
const MERGED: &str = "2026-11-12T00:10:18Z";
fn add(store: &genie_tasks::store::Store, url: &str, event: TaskEvent, at: &str) -> Recorded {
    let mut e = EventRow::new(event);
    e.forge = "github".into();
    e.url = url.into();
    e.at = Some(at.into());
    e.commit = "a".repeat(40);
    record(store, store.project(), &e).unwrap()
}

fn read(repo: &Path, verb: &str, ids: &[&str]) -> Value {
    let args = [verb, "--json", "--project", repo.to_str().unwrap()]
        .into_iter()
        .chain(ids.iter().copied())
        .map(String::from)
        .collect::<Vec<_>>();
    let (mut out, mut err) = (vec![], vec![]);
    assert_eq!(genie_rs::run(&args, &mut out, &mut err), 0, "{}", String::from_utf8_lossy(&err));
    assert!(err.is_empty());
    serde_json::from_slice(&out).unwrap()
}

fn with_store(tag: &str, test: impl FnOnce(&Path, &genie_tasks::store::Store)) {
    let repo = std::env::temp_dir().join(format!("genie-alias-{tag}-{}", std::process::id()));
    std::fs::create_dir(&repo).unwrap();
    std::fs::create_dir(repo.join(".genie")).unwrap();
    rusqlite::Connection::open(repo.join(".genie/genie.db"))
        .unwrap()
        .execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT); PRAGMA user_version=1;")
        .unwrap();
    let home = repo.join("home");
    let store = open_store_at(&repo, &home).unwrap();
    test(&repo, &store);
    drop(store);
    std::fs::remove_dir_all(repo).unwrap();
}

#[test]
fn transferred_review_is_reconciled_only_with_proof() {
    with_store("replay", |repo, store| {
        let home = repo.join("home");
        let other = "https://github.com/unrelated/genie/pull/3272";
        // Replay the observed order, including a different repository with identical metadata.
        add(store, OLD, Opened, OPENED);
        add(store, other, Opened, OPENED);
        add(store, NEW, Opened, OPENED);
        add(store, NEW, Merged, MERGED);
        let before = store.events().unwrap();
        let export = home.join("tasks.jsonl");
        let bytes = std::fs::read(&export).unwrap();

        let cards = read(repo, "list", &[]);
        let rows = cards.as_array().unwrap();
        assert_eq!(rows.len(), 2, "{cards}");
        assert!(rows.iter().any(|r| r["url"] == other && r["lane"] == "Review"));
        assert!(rows.iter().any(|r| r["url"] == NEW && r["lane"] == "Merged" && r["merged_at"] == MERGED));
        assert!(matches!(add(store, NEW, Merged, MERGED), Recorded::Duplicate { .. }));
        let keys = |v: Value| {
            v.as_array().unwrap().iter().map(|r| (r["task_key"].clone(), r["lane"].clone())).collect::<Vec<_>>()
        };
        assert_eq!(keys(cards), keys(read(repo, "list", &[])));
        assert_eq!(store.events().unwrap(), before);
        assert_eq!(before.len(), 4);
        assert_eq!(std::fs::read(export).unwrap(), bytes);
        for (url, n) in [(OLD, 1), (NEW, 2)] {
            let history = read(repo, "status", &[&format!("pr:github:{url}")]);
            assert_eq!(history["events"].as_array().unwrap().len(), n);
        }
    });
}

#[test]
fn incomplete_or_conflicting_evidence_keeps_both_keys() {
    with_store("evidence", |repo, store| {
        // Different openings under known slugs are insufficient proof, even with the same number.
        add(store, &NEW.replace("3272", "99"), Merged, MERGED);
        add(store, &NEW.replace("3272", "98"), Opened, "2026-11-09T22:12:06Z");
        add(store, &NEW.replace("3272", "98"), Merged, MERGED);
        for number in ["98", "99"] {
            add(store, &OLD.replace("3272", number), Opened, OPENED);
        }
        let a = OLD.replace("3272", "97");
        let b = NEW.replace("3272", "97");
        add(store, &b, Opened, OPENED);
        add(store, &a, Opened, OPENED);
        assert_eq!(read(repo, "list", &[]).as_array().unwrap().len(), 6);
        // A close is not proof either: see the reopened pull request below.
        add(store, &b, TaskEvent::Closed, MERGED);
        let cards = read(repo, "list", &[]);
        let rows = cards.as_array().unwrap();
        assert_eq!(rows.len(), 6);
        assert!(rows.iter().any(|r| r["url"] == b && r["lane"] == "Closed"));
        assert!(rows.iter().any(|r| r["url"] == a && r["lane"] == "Review"));
    });
}

#[test]
fn a_closed_pull_request_can_be_reopened_so_it_hides_nothing() {
    with_store("reopen", |repo, store| {
        add(store, OLD, Opened, OPENED);
        add(store, NEW, Opened, OPENED);
        add(store, NEW, TaskEvent::Closed, MERGED);
        // GitHub can reopen a closed PR, but a recorded `closed` is final here: nothing moves the
        // new row back, so the old row may be the only one still showing the PR in review.
        let mut again = EventRow::new(Opened);
        again.forge = "github".into();
        again.url = NEW.into();
        again.commit = "b".repeat(40);
        assert!(record(store, store.project(), &again).is_err());
        let cards = read(repo, "list", &[]);
        assert!(cards.as_array().unwrap().iter().any(|r| r["url"] == OLD && r["lane"] == "Review"), "{cards}");
    });
}

#[test]
fn an_open_pull_request_at_the_current_name_is_never_hidden() {
    with_store("reverse", |repo, store| {
        add(store, OLD, Opened, OPENED);
        add(store, OLD, Merged, MERGED);
        add(store, NEW, Opened, OPENED);
        let cards = read(repo, "list", &[]);
        let rows = cards.as_array().unwrap();
        assert_eq!(rows.len(), 2, "{cards}");
        assert!(rows.iter().any(|r| r["url"] == NEW && r["lane"] == "Review"));
    });
}

fn call(repo: &Path, args: &[&str]) -> String {
    let args = args.iter().copied().chain(["--project", repo.to_str().unwrap()]).map(String::from).collect::<Vec<_>>();
    let (mut out, mut err) = (vec![], vec![]);
    assert_eq!(genie_rs::run(&args, &mut out, &mut err), 0, "{}", String::from_utf8_lossy(&err));
    String::from_utf8(out).unwrap()
}

fn link(store: &genie_tasks::store::Store, id: &str, target: Target) {
    change(store, id, &target, false).unwrap();
}

#[test]
fn a_task_linked_row_is_left_alone_on_both_sides() {
    with_store("linked", |repo, store| {
        let (old, new) = (OLD.replace("3272", "1"), NEW.replace("3272", "2"));
        for (a, b) in [(old.clone(), NEW.replace("3272", "1")), (OLD.replace("3272", "2"), new.clone())] {
            add(store, &a, Opened, OPENED);
            add(store, &b, Opened, OPENED);
            add(store, &b, Merged, MERGED);
        }
        link(store, "gh-1", Target::Pr(old.clone()));
        link(store, "gh-2", Target::Pr(new));
        let cards = read(repo, "list", &[]);
        let rows = cards.as_array().unwrap();
        assert_eq!(rows.len(), 4, "{cards}");
        assert!(rows.iter().any(|r| r["url"] == old && r["task"] == "gh-1" && r["lane"] == "Review"));
    });
}

/// Contradictory links leave the task empty, so the row reads as untracked. The merge under the
/// current name is still proof about the pull request itself, whatever it was attributed to.
#[test]
fn conflicting_links_do_not_keep_a_merged_pull_request_in_review() {
    with_store("conflict", |repo, store| {
        link(store, "gh-1", Target::Pr(OLD.into()));
        link(store, "gh-2", Target::Branch("topic".into()));
        for (url, event, at) in [(OLD, Opened, OPENED), (NEW, Opened, OPENED), (NEW, Merged, MERGED)] {
            let mut e = EventRow::new(event);
            e.forge = "github".into();
            e.url = url.into();
            e.branch = if url == OLD { "topic".into() } else { String::new() };
            e.at = Some(at.into());
            e.commit = "a".repeat(40);
            record(store, store.project(), &e).unwrap();
        }
        assert!(store.listed().unwrap().iter().all(|l| l.row.task.is_empty()));
        let cards = read(repo, "list", &[]);
        assert_eq!(cards.as_array().unwrap().len(), 1, "{cards}");
        assert_eq!(cards[0]["url"], NEW);
    });
}

#[test]
fn text_output_lists_the_same_rows_as_json() {
    with_store("text", |repo, store| {
        add(store, OLD, Opened, OPENED);
        add(store, NEW, Opened, OPENED);
        add(store, NEW, Merged, MERGED);
        add(store, &OLD.replace("3272", "7"), Opened, OPENED);
        let cards = read(repo, "list", &[]);
        let from_json = cards
            .as_array()
            .unwrap()
            .iter()
            .map(|r| format!("{}  {}  {}", r["task_key"], r["state"], r["lane"]).replace('"', ""))
            .collect::<Vec<_>>();
        let from_text = call(repo, &["list"]).lines().map(|l| l.trim_end().to_string()).collect::<Vec<_>>();
        assert_eq!(from_text, from_json);
        assert_eq!(from_text.len(), 2);
    });
}

#[test]
fn only_a_row_still_in_review_is_ever_hidden() {
    with_store("finished", |repo, store| {
        add(store, OLD, Opened, OPENED);
        add(store, OLD, TaskEvent::Closed, MERGED);
        add(store, NEW, Opened, OPENED);
        add(store, NEW, Merged, MERGED);
        assert_eq!(read(repo, "list", &[]).as_array().unwrap().len(), 2);
    });
}
