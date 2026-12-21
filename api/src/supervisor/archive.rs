use std::{fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, LazyLock}};
use tokio::sync::{Mutex, OwnedMutexGuard};
use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use uuid::Uuid;
use super::repo_snapshot::{git, source_tree};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Baseline {
    pub base_commit: String,
    pub base_ref: String,
    #[serde(default)]
    pub remote_name: Option<String>,
    pub baseline_commit: String,
    pub baseline_tree: String,
    pub initial_patch_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSummary {
    pub path: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Summary {
    pub files: usize,
    pub additions: u64,
    pub deletions: u64,
    pub binary_files: usize,
    pub entries: Vec<FileSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ArchivedUsage {
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub input_tokens_estimated: bool,
    pub output_tokens_estimated: bool,
    pub input_tokens_incomplete: bool,
    pub output_tokens_incomplete: bool,
    pub invocations: i64,
}

async fn archived_usage(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, run_id: Uuid) -> Result<ArchivedUsage> {
    let row = sqlx::query(r#"
        WITH usage AS (
            SELECT json_extract(accounting_json, '$.reported_usage.input_tokens') AS ri,
                json_extract(accounting_json, '$.theoretical_usage.input_tokens') AS ti,
                json_extract(accounting_json, '$.reported_usage.output_tokens') AS ro,
                json_extract(accounting_json, '$.theoretical_usage.output_tokens') AS tout
            FROM inference_invocations WHERE workflow_run_id = ?
        )
        SELECT COUNT(*) AS invocations,
            COALESCE(SUM(CAST(COALESCE(ri,ti) AS INTEGER)),0) AS input_tokens,
            COALESCE(SUM(CAST(COALESCE(ro,tout) AS INTEGER)),0) AS output_tokens,
            COALESCE(MAX(ri IS NULL AND ti IS NOT NULL),0) AS input_estimated,
            COALESCE(MAX(ro IS NULL AND tout IS NOT NULL),0) AS output_estimated,
            COALESCE(MAX(ri IS NULL AND ti IS NULL),0) AS input_incomplete,
            COALESCE(MAX(ro IS NULL AND tout IS NULL),0) AS output_incomplete
        FROM usage
    "#).bind(run_id.to_string()).fetch_one(&mut **tx).await?;
    Ok(ArchivedUsage { input_tokens: row.get("input_tokens"), output_tokens: row.get("output_tokens"),
        input_tokens_estimated: row.get::<i64,_>("input_estimated") != 0,
        output_tokens_estimated: row.get::<i64,_>("output_estimated") != 0,
        input_tokens_incomplete: row.get::<i64,_>("input_incomplete") != 0,
        output_tokens_incomplete: row.get::<i64,_>("output_incomplete") != 0,
        invocations: row.get("invocations") })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinalState {
    pub final_tree: String,
    pub index_tree: String,
    pub original_status: String,
    pub final_patch_base64: String,
    pub index_patch_base64: String,
    #[serde(default)]
    pub replay_attempt_ids: Option<Vec<String>>,
    #[serde(default)]
    pub residual_patch_base64: Option<String>,
    #[serde(default)]
    pub unrecorded_attempts: usize,
    pub summary: Summary,
    #[serde(default)]
    pub usage: ArchivedUsage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Archive {
    pub version: u32,
    pub run_id: Uuid,
    pub supervisor_run_id: Uuid,
    pub work_unit_id: String,
    pub kind: String,
    pub root_repo_path: String,
    pub baseline: Baseline,
    pub final_state: FinalState,
    pub archived_at: String,
    pub archived_reason: String,
}

pub struct Capture {
    run_id: Uuid,
    supervisor_run_id: Uuid,
    work_unit_id: String,
    kind: String,
    root_repo_path: String,
    baseline: Baseline,
    final_state: FinalState,
}

fn bytes(repo: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let output = Command::new("git").arg("-C").arg(repo).args(args).output()
        .with_context(|| format!("git {}", args.join(" ")))?;
    if !output.status.success() { bail!("git {}: {}", args.join(" "), String::from_utf8_lossy(&output.stderr)); }
    Ok(output.stdout)
}

fn patch(repo: &Path, from: &str, to: &str) -> Result<Vec<u8>> {
    bytes(repo, &["-c", "core.quotePath=true", "diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", from, to, "--"])
}

fn summary(repo: &Path, from: &str, to: &str) -> Result<Summary> {
    let raw = bytes(repo, &["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", from, to, "--"])?;
    let mut entries = Vec::new();
    for record in raw.split(|&b| b == 0).filter(|r| !r.is_empty()) {
        let mut fields = record.splitn(3, |&b| b == b'\t');
        let a = fields.next().ok_or_else(|| anyhow!("invalid numstat"))?;
        let d = fields.next().ok_or_else(|| anyhow!("invalid numstat"))?;
        let p = fields.next().ok_or_else(|| anyhow!("invalid numstat"))?;
        let count = |field: &[u8]| -> Result<Option<u64>> {
            if field == b"-" { Ok(None) } else { Ok(Some(std::str::from_utf8(field)?.parse()?)) }
        };
        entries.push(FileSummary { path: String::from_utf8_lossy(p).into_owned(), additions: count(a)?, deletions: count(d)? });
    }
    Ok(Summary { files: entries.len(), additions: entries.iter().filter_map(|v| v.additions).sum(),
        deletions: entries.iter().filter_map(|v| v.deletions).sum(),
        binary_files: entries.iter().filter(|v| v.additions.is_none()).count(), entries })
}

fn replay_tree(repo: &Path, from: &str, patch_data: &[u8]) -> Result<String> {
    let index = std::env::temp_dir().join(format!("mdev-archive-{}.index", Uuid::new_v4()));
    let result = (|| -> Result<String> {
        git(repo, &["read-tree", from], Some(&index))?;
        if !patch_data.is_empty() {
            let patch_path = index.with_extension("patch");
            fs::write(&patch_path, patch_data)?;
            let input = fs::File::open(&patch_path)?;
            let result = Command::new("git").arg("-C").arg(repo)
                .args(["-c", "apply.whitespace=nowarn", "apply", "--cached", "--binary", "--whitespace=nowarn", "-"])
                .env("GIT_INDEX_FILE", &index).stdin(Stdio::from(input)).output();
            let _ = fs::remove_file(&patch_path);
            let output = result?;
            if !output.status.success() { bail!("archive patch replay failed: {}", String::from_utf8_lossy(&output.stderr)); }
        }
        git(repo, &["write-tree"], Some(&index))
    })();
    let _ = fs::remove_file(&index);
    let _ = fs::remove_file(index.with_extension("index.lock"));
    let _ = fs::remove_file(index.with_extension("patch"));
    result
}

fn verify(repo: &Path, from: &str, data: &[u8], expected: &str) -> Result<()> {
    let actual = replay_tree(repo, from, data)?;
    if actual != expected { bail!("archive tree mismatch: expected {}, got {}", expected, actual); }
    Ok(())
}

fn remote_name(root: &Path, reference: &str) -> Option<String> {
    let remotes = git(root, &["remote"], None).ok()?;
    remotes.lines()
        .filter(|name| !name.is_empty() && reference.starts_with(&format!("refs/remotes/{}/", name)))
        .max_by_key(|name| name.len())
        .map(str::to_owned)
}

fn ensure_base(root: &Path, baseline: &Baseline) -> Result<()> {
    let sha = &baseline.base_commit;
    if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("invalid archived base commit");
    }
    let commit = format!("{}^{{commit}}", sha);
    if git(root, &["cat-file", "-e", &commit], None).is_ok() {
        return Ok(());
    }
    let remote = baseline.remote_name.clone()
        .or_else(|| remote_name(root, &baseline.base_ref))
        .ok_or_else(|| anyhow!("archived base commit is missing and no remote is recorded"))?;
    let remotes = git(root, &["remote"], None)?;
    if remote.starts_with('-') || !remotes.lines().any(|name| name == remote.as_str()) {
        bail!("archived Git remote is no longer configured: {}", remote);
    }
    if git(root, &["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--", &remote, sha], None).is_err() {
        git(root, &["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--", &remote], None)?;
    }
    git(root, &["cat-file", "-e", &commit], None)
        .context("original archived commit is no longer retrievable")?;
    Ok(())
}

fn restore_baseline(root: &Path, baseline: &Baseline) -> Result<String> {
    ensure_base(root, baseline)?;
    let tree = replay_tree(root, &baseline.base_commit, &STANDARD.decode(&baseline.initial_patch_base64)?)?;
    if tree != baseline.baseline_tree {
        bail!("archive baseline checksum mismatch");
    }
    Ok(tree)
}

fn baseline_from_workspace(root: &Path, workspace: &Path) -> Result<Baseline> {
    let baseline_commit = git(workspace, &["rev-parse", "HEAD^{commit}"], None)?;
    let baseline_tree = git(workspace, &["rev-parse", "HEAD^{tree}"], None)?;
    let subject = git(workspace, &["show", "-s", "--format=%s", &baseline_commit], None)?;
    if subject != "supervisor source snapshot" { bail!("original supervisor baseline unavailable; cannot safely infer it from current HEAD"); }
    let common = git(workspace, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    let root_common = git(root, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    if fs::canonicalize(common)? != fs::canonicalize(root_common)? { bail!("workflow is not a linked worktree of the root repository"); }
    let message = git(workspace, &["show", "-s", "--format=%B", &baseline_commit], None)?;
    let (base_commit, base_ref) = if let Some(reference) = message.lines().find_map(|s| s.strip_prefix("mdev-base-ref: ")) {
        (git(workspace, &["rev-parse", "HEAD^1"], None)?, reference.to_owned())
    } else {
        (baseline_commit.clone(), "legacy local snapshot (upstream unknown)".to_string())
    };
    let initial = patch(root, &base_commit, &baseline_tree)?;
    verify(root, &base_commit, &initial, &baseline_tree)?;
    let remote_name = remote_name(root, &base_ref);
    Ok(Baseline { base_commit, base_ref, remote_name, baseline_commit, baseline_tree, initial_patch_base64: STANDARD.encode(initial) })
}

pub async fn register_baseline(db: &SqlitePool, run_id: Uuid, supervisor_id: Uuid, work_unit_id: &str,
    kind: &str, root: &str, workspace: &str) -> Result<()> {
    let baseline = baseline_from_workspace(Path::new(root), Path::new(workspace))?;
    sqlx::query("INSERT INTO workflow_git_archives (run_id, supervisor_run_id, work_unit_id, kind, root_repo_path, baseline_json) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(run_id.to_string()).bind(supervisor_id.to_string()).bind(work_unit_id).bind(kind).bind(root)
        .bind(serde_json::to_string(&baseline)?).execute(db).await?;
    Ok(())
}

static REPLAY_LOCKS: LazyLock<dashmap::DashMap<Uuid, Arc<Mutex<()>>>> = LazyLock::new(dashmap::DashMap::new);

pub async fn lock_run(run_id: Uuid) -> OwnedMutexGuard<()> {
    let lock = REPLAY_LOCKS.entry(run_id)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone();
    lock.lock_owned().await
}

pub struct ReplayDelta {
    sequence: i64,
    from_tree: String,
    before_tree: String,
    after_tree: String,
    gap_patch: Vec<u8>,
    effective_patch: Vec<u8>,
}

struct ReplayStep {
    attempt_id: String,
    delta: ReplayDelta,
}

async fn load_steps(db: &SqlitePool, run_id: Uuid) -> Result<Vec<ReplayStep>> {
    let rows = sqlx::query("SELECT attempt_id, sequence, from_tree, before_tree, after_tree, gap_patch, effective_patch FROM workflow_replay_deltas WHERE run_id = ? ORDER BY sequence")
        .bind(run_id.to_string())
        .fetch_all(db).await?;
    Ok(rows.into_iter().map(|row| ReplayStep {
        attempt_id: row.get("attempt_id"),
        delta: ReplayDelta {
            sequence: row.get("sequence"),
            from_tree: row.get("from_tree"),
            before_tree: row.get("before_tree"),
            after_tree: row.get("after_tree"),
            gap_patch: row.get("gap_patch"),
            effective_patch: row.get("effective_patch"),
        },
    }).collect())
}

fn replay_steps(root: &Path, initial_tree: &str, steps: &[ReplayStep], checkpoint: Option<&str>) -> Result<String> {
    let mut tree = initial_tree.to_owned();
    for (index, step) in steps.iter().enumerate() {
        let delta = &step.delta;
        if delta.sequence != index as i64 + 1 || delta.from_tree != tree {
            bail!("workflow replay chain is discontinuous");
        }
        tree = replay_tree(root, &tree, &delta.gap_patch)?;
        if tree != delta.before_tree {
            bail!("changeset {} starting tree mismatch", step.attempt_id);
        }
        tree = replay_tree(root, &tree, &delta.effective_patch)?;
        if tree != delta.after_tree {
            bail!("changeset {} resulting tree mismatch", step.attempt_id);
        }
        if checkpoint == Some(step.attempt_id.as_str()) {
            return Ok(tree);
        }
    }
    if checkpoint.is_some() {
        bail!("requested changeset has no replay checkpoint");
    }
    Ok(tree)
}

struct PendingDelta {
    root: PathBuf,
    workspace: PathBuf,
    sequence: i64,
    from_tree: String,
    before_tree: String,
    gap_patch: Vec<u8>,
}

pub struct ChangesetReplay {
    _lock: Option<OwnedMutexGuard<()>>,
    pending: Option<PendingDelta>,
}

pub async fn begin_changeset(db: &SqlitePool, run_id: Option<&str>, repo_ref: &str) -> Result<ChangesetReplay> {
    let Some(run_id) = run_id else {
        return Ok(ChangesetReplay { _lock: None, pending: None });
    };
    let id = Uuid::parse_str(run_id)?;
    let lock = lock_run(id).await;
    let row = sqlx::query("SELECT w.status, w.repo_ref, w.archived_at, a.root_repo_path, a.baseline_json FROM workflow_runs w LEFT JOIN workflow_git_archives a ON a.run_id = w.id WHERE w.id = ?")
        .bind(run_id).fetch_one(db).await?;
    if row.get::<String, _>("status") == "archived" || row.get::<Option<String>, _>("archived_at").is_some() {
        bail!("archived workflows are read-only");
    }
    let Some(raw) = row.get::<Option<String>, _>("baseline_json") else {
        return Ok(ChangesetReplay { _lock: Some(lock), pending: None });
    };
    let baseline: Baseline = serde_json::from_str(&raw)?;
    let root = PathBuf::from(row.get::<String, _>("root_repo_path"));
    let workspace = PathBuf::from(repo_ref);
    if fs::canonicalize(&workspace)? != fs::canonicalize(row.get::<String, _>("repo_ref"))? {
        bail!("changeset target differs from the workflow workspace");
    }
    let common = git(&workspace, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    let root_common = git(&root, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    if fs::canonicalize(common)? != fs::canonicalize(root_common)? {
        bail!("workflow workspace object store differs from archive root");
    }
    let previous = sqlx::query("SELECT sequence, after_tree FROM workflow_replay_deltas WHERE run_id = ? ORDER BY sequence DESC LIMIT 1")
        .bind(run_id).fetch_optional(db).await?;
    let (sequence, from_tree) = match previous {
        Some(previous) => (previous.get::<i64, _>("sequence") + 1, previous.get::<String, _>("after_tree")),
        None => (1, baseline.baseline_tree.clone()),
    };
    if git(&root, &["cat-file", "-e", &format!("{}^{{tree}}", from_tree)], None).is_err() {
        let initial = restore_baseline(&root, &baseline)?;
        let steps = load_steps(db, id).await?;
        if replay_steps(&root, &initial, &steps, None)? != from_tree {
            bail!("previous workflow checkpoint unavailable");
        }
    }
    let before_tree = source_tree(&workspace)?;
    let gap_patch = patch(&root, &from_tree, &before_tree)?;
    verify(&root, &from_tree, &gap_patch, &before_tree)?;
    Ok(ChangesetReplay {
        _lock: Some(lock),
        pending: Some(PendingDelta { root, workspace, sequence, from_tree, before_tree, gap_patch }),
    })
}

impl ChangesetReplay {
    pub fn finish(&self) -> Result<Option<ReplayDelta>> {
        let Some(pending) = self.pending.as_ref() else {
            return Ok(None);
        };
        let after_tree = source_tree(&pending.workspace)?;
        let effective_patch = patch(&pending.root, &pending.before_tree, &after_tree)?;
        verify(&pending.root, &pending.before_tree, &effective_patch, &after_tree)?;
        Ok(Some(ReplayDelta {
            sequence: pending.sequence,
            from_tree: pending.from_tree.clone(),
            before_tree: pending.before_tree.clone(),
            after_tree,
            gap_patch: pending.gap_patch.clone(),
            effective_patch,
        }))
    }
}

pub async fn persist_delta(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, run_id: &str, attempt_id: &str, delta: ReplayDelta) -> Result<()> {
    sqlx::query("INSERT INTO workflow_replay_deltas (run_id, sequence, attempt_id, from_tree, before_tree, after_tree, gap_patch, effective_patch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(run_id)
        .bind(delta.sequence)
        .bind(attempt_id)
        .bind(delta.from_tree)
        .bind(delta.before_tree)
        .bind(delta.after_tree)
        .bind(delta.gap_patch)
        .bind(delta.effective_patch)
        .execute(&mut **tx).await?;
    Ok(())
}

pub async fn capture(db: &SqlitePool, run_id: Uuid, supervisor_id: Uuid, work_unit_id: &str,
    kind: &str, root: &str, workspace: &str) -> Result<Capture> {
    let row = sqlx::query("SELECT baseline_json, archived_at FROM workflow_git_archives WHERE run_id = ?")
        .bind(run_id.to_string()).fetch_optional(db).await?;
    let root_path = Path::new(root);
    let workspace_path = Path::new(workspace);
    let baseline: Baseline = match row {
        Some(row) => {
            if row.get::<Option<String>, _>("archived_at").is_some() { bail!("workflow archive already exists"); }
            serde_json::from_str(&row.get::<String, _>("baseline_json"))?
        }
        None => baseline_from_workspace(root_path, workspace_path)?,
    };
    let common = git(workspace_path, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    let root_common = git(root_path, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None)?;
    if fs::canonicalize(common)? != fs::canonicalize(root_common)? { bail!("workspace object store differs from archive root"); }
    let original_status: String = sqlx::query_scalar("SELECT status FROM workflow_runs WHERE id = ?")
        .bind(run_id.to_string()).fetch_one(db).await?;
    let initial_tree = restore_baseline(root_path, &baseline)?;
    let steps = load_steps(db, run_id).await?;
    let replay_tree_oid = replay_steps(root_path, &initial_tree, &steps, None)?;
    let unrecorded_attempts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM changeset_attempts a WHERE a.run_id = ? AND NOT EXISTS (SELECT 1 FROM workflow_replay_deltas d WHERE d.attempt_id = a.id AND d.run_id = a.run_id)")
        .bind(run_id.to_string()).fetch_one(db).await?;
    let index_tree = git(workspace_path, &["write-tree"], None)?;
    let final_tree = source_tree(workspace_path)?;
    let residual_patch = patch(root_path, &replay_tree_oid, &final_tree)?;
    verify(root_path, &replay_tree_oid, &residual_patch, &final_tree)?;
    let final_patch = patch(root_path, &initial_tree, &final_tree)?;
    let index_patch = patch(root_path, &baseline.baseline_tree, &index_tree)?;
    verify(root_path, &baseline.baseline_tree, &final_patch, &final_tree)?;
    verify(root_path, &baseline.baseline_tree, &index_patch, &index_tree)?;
    let stats = summary(root_path, &baseline.baseline_tree, &final_tree)?;
    Ok(Capture { run_id, supervisor_run_id: supervisor_id, work_unit_id: work_unit_id.into(), kind: kind.into(), root_repo_path: root.into(), baseline,
        final_state: FinalState {
            final_tree,
            index_tree,
            original_status,
            final_patch_base64: STANDARD.encode(final_patch),
            index_patch_base64: STANDARD.encode(index_patch),
            replay_attempt_ids: Some(steps.into_iter().map(|step| step.attempt_id).collect()),
            residual_patch_base64: Some(STANDARD.encode(residual_patch)),
            unrecorded_attempts: unrecorded_attempts as usize,
            summary: stats,
            usage: ArchivedUsage::default(),
        } })
}

impl Capture {
    pub fn verify_workspace(&self, workspace: &str) -> Result<()> {
        let path = Path::new(workspace);
        if source_tree(path)? != self.final_state.final_tree || git(path, &["write-tree"], None)? != self.final_state.index_tree {
            bail!("workflow workspace changed during archival; retry after repository mutations stop");
        }
        Ok(())
    }
}

pub async fn persist(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, capture: &Capture, now: &str, reason: &str) -> Result<()> {
    let mut final_state = capture.final_state.clone();
    final_state.usage = archived_usage(tx, capture.run_id).await?;
    let result = sqlx::query(r#"INSERT INTO workflow_git_archives
        (run_id, supervisor_run_id, work_unit_id, kind, root_repo_path, baseline_json, final_json, archived_at, archived_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET final_json=excluded.final_json,
        archived_at=excluded.archived_at, archived_reason=excluded.archived_reason
        WHERE workflow_git_archives.archived_at IS NULL"#)
        .bind(capture.run_id.to_string()).bind(capture.supervisor_run_id.to_string()).bind(&capture.work_unit_id).bind(&capture.kind)
        .bind(&capture.root_repo_path).bind(serde_json::to_string(&capture.baseline)?).bind(serde_json::to_string(&final_state)?)
        .bind(now).bind(reason).execute(&mut **tx).await?;
    if result.rows_affected() != 1 { bail!("workflow archive is immutable"); }
    Ok(())
}

pub async fn load_usage(db: &SqlitePool, run_id: &str) -> Result<Option<ArchivedUsage>> {
    let usage: Option<String> = sqlx::query_scalar::<_, Option<String>>("SELECT json_extract(final_json, '$.usage') FROM workflow_git_archives WHERE run_id = ? AND archived_at IS NOT NULL")
        .bind(run_id).fetch_optional(db).await?.flatten();
    usage.map(|value| serde_json::from_str(&value).map_err(anyhow::Error::from)).transpose()
}

pub async fn load_summary(db: &SqlitePool, run_id: Uuid) -> Result<Option<(Summary, String, String)>> {
    let row = sqlx::query("SELECT json_extract(final_json, '$.summary') AS summary, json_extract(baseline_json, '$.baseline_tree') AS baseline_tree, json_extract(final_json, '$.final_tree') AS final_tree FROM workflow_git_archives WHERE run_id = ? AND archived_at IS NOT NULL AND final_json IS NOT NULL")
        .bind(run_id.to_string()).fetch_optional(db).await?;
    row.map(|row| -> Result<(Summary, String, String)> {
        Ok((serde_json::from_str(&row.get::<String, _>("summary"))?, row.get("baseline_tree"), row.get("final_tree")))
    }).transpose()
}

pub async fn load(db: &SqlitePool, run_id: Uuid) -> Result<Option<Archive>> {
    let row = sqlx::query("SELECT * FROM workflow_git_archives WHERE run_id = ? AND archived_at IS NOT NULL AND final_json IS NOT NULL")
        .bind(run_id.to_string()).fetch_optional(db).await?;
    row.map(|row| -> Result<Archive> {
        let final_state: FinalState = serde_json::from_str(&row.get::<String, _>("final_json"))?;
        Ok(Archive { version: if final_state.replay_attempt_ids.is_some() { 2 } else { 1 }, run_id, supervisor_run_id: Uuid::parse_str(&row.get::<String, _>("supervisor_run_id"))?,
            work_unit_id: row.get("work_unit_id"), kind: row.get("kind"), root_repo_path: row.get("root_repo_path"),
            baseline: serde_json::from_str(&row.get::<String, _>("baseline_json"))?,
            final_state,
            archived_at: row.get("archived_at"), archived_reason: row.get("archived_reason") })
    }).transpose()
}

pub async fn reconstruct(db: &SqlitePool, archive: Archive, attempt_id: Option<String>, direct: bool) -> Result<PathBuf> {
    if direct && attempt_id.is_some() {
        bail!("direct reconstruction is only available for the final state");
    }
    let steps = if !direct && attempt_id.as_deref() != Some("initial") && archive.final_state.replay_attempt_ids.is_some() {
        load_steps(db, archive.run_id).await?
    } else {
        Vec::new()
    };
    tokio::task::spawn_blocking(move || reconstruct_workspace(&archive, &steps, attempt_id.as_deref(), direct)).await?
}

fn reconstruct_workspace(archive: &Archive, steps: &[ReplayStep], attempt_id: Option<&str>, direct: bool) -> Result<PathBuf> {
    let root = Path::new(&archive.root_repo_path);
    let baseline = &archive.baseline;
    let final_state = &archive.final_state;
    let baseline_tree = restore_baseline(root, baseline)?;
    let final_tree = if attempt_id == Some("initial") {
        baseline_tree.clone()
    } else if !direct && final_state.replay_attempt_ids.is_some() {
        let expected = final_state.replay_attempt_ids.as_ref().unwrap();
        if !steps.iter().map(|step| &step.attempt_id).eq(expected.iter()) {
            bail!("archive replay journal does not match its manifest");
        }
        let tree = replay_steps(root, &baseline_tree, steps, attempt_id)?;
        if attempt_id.is_some() {
            tree
        } else {
            let residual = final_state.residual_patch_base64.as_ref()
                .ok_or_else(|| anyhow!("archive residual delta missing"))?;
            replay_tree(root, &tree, &STANDARD.decode(residual)?)?
        }
    } else {
        if attempt_id.is_some() {
            bail!("legacy archive has no intermediate replay checkpoints");
        }
        replay_tree(root, &baseline_tree, &STANDARD.decode(&final_state.final_patch_base64)?)?
    };
    let index_tree = if attempt_id.is_some() {
        final_tree.clone()
    } else {
        if final_tree != final_state.final_tree {
            bail!("archive final checksum mismatch");
        }
        let tree = replay_tree(root, &baseline_tree, &STANDARD.decode(&final_state.index_patch_base64)?)?;
        if tree != final_state.index_tree {
            bail!("archive index checksum mismatch");
        }
        tree
    };
    let base_tree = git(root, &["rev-parse", &format!("{}^{{tree}}", baseline.base_commit)], None)?;
    let commit = if base_tree == baseline_tree {
        baseline.base_commit.clone()
    } else {
        git(root, &["-c", "user.name=mdev supervisor", "-c", "user.email=mdev-supervisor@example.invalid",
            "commit-tree", &baseline_tree, "-p", &baseline.base_commit, "-m", "reconstructed workflow baseline"], None)?
    };
    let workspace = super::repo_snapshot::workspace_for(&archive.root_repo_path)?;
    fs::create_dir_all(&workspace.root)?;
    let path = workspace.root.join(Uuid::new_v4().to_string());
    let path_text = path.to_str().ok_or_else(|| anyhow!("non-UTF-8 archive workspace path"))?;
    git(root, &["worktree", "add", "--detach", "--", path_text, &commit], None)?;
    let restored = (|| -> Result<()> {
        git(&path, &["read-tree", "--reset", "-u", &final_tree], None)?;
        git(&path, &["read-tree", &index_tree], None)?;
        if source_tree(&path)? != final_tree || git(&path, &["write-tree"], None)? != index_tree {
            bail!("restored worktree does not match archive (check Git filters and platform)");
        }
        Ok(())
    })();
    if let Err(error) = restored {
        let _ = super::repo_snapshot::delete_supervisor_workspace_path(&archive.root_repo_path, archive.supervisor_run_id, path_text);
        return Err(error);
    }
    Ok(path)
}
