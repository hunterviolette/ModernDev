use std::str::FromStr;
use std::collections::HashMap;

use sqlx::{sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions}, AssertSqlSafe, Row, SqlitePool};
use uuid::Uuid;

use crate::engine::capabilities::changeset::persistence::{CHANGESET_ATTEMPTS_TABLE_SQL, CHANGESET_FILE_EFFECTS_TABLE_SQL};

pub fn normalize_repo_ref(repo_ref: &str) -> String {
    repo_ref.trim().to_string()
}

pub fn repo_basename_for_workflow_key(repo_ref: &str) -> String {
    let normalized = repo_ref.trim().replace('\\', "/");
    let raw = normalized
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("workflow");

    let mut out = raw
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '-' })
        .collect::<String>();

    while out.contains("--") {
        out = out.replace("--", "-");
    }

    let out = out.trim_matches('-').to_string();
    if out.is_empty() { "workflow".to_string() } else { out }
}

pub fn new_workflow_key(repo_ref: &str) -> String {
    format!("{}-{}", repo_basename_for_workflow_key(repo_ref), Uuid::new_v4())
}

async fn backfill_workflow_keys(db: &SqlitePool) -> anyhow::Result<()> {
    let rows = sqlx::query(
        "SELECT id, title, repo_ref FROM workflow_runs WHERE TRIM(COALESCE(workflow_key, '')) = '' ORDER BY created_at ASC, id ASC",
    )
    .fetch_all(db)
    .await?;

    let mut keys_by_group = HashMap::<(String, String), String>::new();
    for row in rows {
        let id: String = row.get("id");
        let title: String = row.get("title");
        let repo_ref: String = row.get("repo_ref");
        let key = keys_by_group
            .entry((title, repo_ref.clone()))
            .or_insert_with(|| new_workflow_key(&repo_ref))
            .clone();

        sqlx::query("UPDATE workflow_runs SET workflow_key = ? WHERE id = ?")
            .bind(key)
            .bind(id)
            .execute(db)
            .await?;
    }

    Ok(())
}

async fn backfill_changeset_workflow_keys(db: &SqlitePool) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        UPDATE changeset_attempts
        SET workflow_key = (
            SELECT workflow_runs.workflow_key
            FROM workflow_runs
            WHERE workflow_runs.id = changeset_attempts.run_id
        )
        WHERE TRIM(COALESCE(workflow_key, '')) = ''
          AND run_id IS NOT NULL
          AND EXISTS (
              SELECT 1
              FROM workflow_runs
              WHERE workflow_runs.id = changeset_attempts.run_id
                AND TRIM(COALESCE(workflow_runs.workflow_key, '')) != ''
          )
        "#,
    )
    .execute(db)
    .await?;

    Ok(())
}

async fn ensure_column(db: &SqlitePool, table: &str, column: &str, definition: &str) -> anyhow::Result<()> {
    let rows = sqlx::query(AssertSqlSafe(format!("PRAGMA table_info({})", table)))
        .fetch_all(db)
        .await?;
    let exists = rows
        .iter()
        .any(|row| row.get::<String, _>("name") == column);
    if !exists {
        sqlx::query(AssertSqlSafe(format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, definition)))
            .execute(db)
            .await?;
    }
    Ok(())
}

pub async fn connect(url: &str) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str(url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal);

    Ok(SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?)
}

pub async fn migrate(db: &SqlitePool) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS workflow_templates (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL,
            repo_ref TEXT NOT NULL DEFAULT '',
            definition_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS workflow_runs (
            id TEXT PRIMARY KEY,
            template_id TEXT,
            definition_json TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            current_step_id TEXT,
            title TEXT NOT NULL,
            repo_ref TEXT NOT NULL,
            workflow_key TEXT NOT NULL DEFAULT '',
            context_json TEXT NOT NULL,
            archived_at TEXT,
            archived_reason TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS inference_sessions (
            id TEXT PRIMARY KEY,
            repo_ref TEXT NOT NULL,
            title TEXT NOT NULL,
            transport TEXT NOT NULL,
            lifecycle TEXT NOT NULL DEFAULT 'persistent',
            config_json TEXT NOT NULL DEFAULT '{}',
            transport_state_json TEXT NOT NULL DEFAULT '{}',
            automation_state_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_used_at TEXT
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("DROP TABLE IF EXISTS inference_invocation_inputs").execute(db).await?;
    sqlx::query("DROP TABLE IF EXISTS inference_invocation_outputs").execute(db).await?;
    let columns = sqlx::query("PRAGMA table_info(inference_invocations)").fetch_all(db).await?;
    if !columns.is_empty() && !columns.iter().any(|row| row.get::<String, _>("name") == "input_json") {
        sqlx::query("DROP TABLE inference_invocations").execute(db).await?;
    }
    sqlx::query(r#"
        CREATE TABLE IF NOT EXISTS inference_invocations (
            id TEXT PRIMARY KEY,
            inference_session_id TEXT NOT NULL REFERENCES inference_sessions(id),
            workflow_run_id TEXT NOT NULL,
            step_id TEXT NOT NULL,
            stage_type TEXT NOT NULL,
            capability_invocation_id TEXT,
            transport TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            status TEXT NOT NULL,
            error_message TEXT,
            input_json TEXT NOT NULL DEFAULT '[]',
            output_json TEXT NOT NULL DEFAULT '{}',
            accounting_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            completed_at TEXT
        )
    "#).execute(db).await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_inference_invocations_session ON inference_invocations(inference_session_id, created_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_inference_invocations_workflow ON inference_invocations(workflow_run_id, created_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_inference_invocations_capability ON inference_invocations(capability_invocation_id)")
        .execute(db)
        .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS workflow_inference_stage_bindings (
            workflow_run_id TEXT NOT NULL,
            stage_type TEXT NOT NULL,
            inference_session_id TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(workflow_run_id, stage_type)
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_inference_sessions_repo_used ON inference_sessions (repo_ref, last_used_at, updated_at)")
        .execute(db)
        .await?;

    sqlx::query("DROP INDEX IF EXISTS idx_inference_sessions_repo_transport_provider")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_inference_sessions_repo_transport ON inference_sessions (repo_ref, transport)")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_inference_stage_bindings_session ON workflow_inference_stage_bindings (inference_session_id)")
        .execute(db)
        .await?;

    sqlx::query("DROP TABLE IF EXISTS workflow_inference_session_bindings")
        .execute(db)
        .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS workflow_events (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL,
            step_id TEXT,
            stage_execution_id TEXT,
            capability_invocation_id TEXT,
            parent_invocation_id TEXT,
            sequence_no INTEGER NOT NULL,
            is_header_event INTEGER NOT NULL,
            level TEXT NOT NULL,
            kind TEXT NOT NULL,
            message TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_events_run_seq ON workflow_events (run_id, sequence_no)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_events_stage_exec_seq ON workflow_events (run_id, step_id, stage_execution_id, sequence_no)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_events_header_seq ON workflow_events (run_id, is_header_event, sequence_no)")
    .execute(db)
    .await?;

    sqlx::query(CHANGESET_ATTEMPTS_TABLE_SQL)
        .execute(db)
        .await?;

    sqlx::query(CHANGESET_FILE_EFFECTS_TABLE_SQL)
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_attempts_repo_created ON changeset_attempts (repo_ref, created_at)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow_key ON workflow_runs (workflow_key)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_attempts_workflow_created ON changeset_attempts (workflow_key, created_at)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_attempts_status ON changeset_attempts (status)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_attempts_reverses ON changeset_attempts (reverses_attempt_id)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_file_effects_attempt ON changeset_file_effects (attempt_id, op_index, action_index)")
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_file_effects_action_status ON changeset_file_effects (action, status)")
    .execute(db)
    .await?;

    sqlx::query("CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_templates_name ON workflow_templates (name)")
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS app_settings (
            id TEXT PRIMARY KEY,
            settings_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS app_users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL COLLATE NOCASE UNIQUE,
            display_name TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_app_users_enabled_email ON app_users (enabled, email)")
        .execute(db)
        .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS supervisor_runs (
            id TEXT PRIMARY KEY,
            mode TEXT NOT NULL,
            status TEXT NOT NULL,
            title TEXT NOT NULL,
            root_repo_path TEXT NOT NULL,
            selected_planner_id TEXT,
            context_json TEXT NOT NULL DEFAULT '{}',
            archived_at TEXT,
            archived_reason TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_supervisor_runs_status_updated ON supervisor_runs (status, updated_at)")
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS supervisor_work_units (
            id TEXT PRIMARY KEY,
            supervisor_run_id TEXT NOT NULL,
            repo_id TEXT,
            feature_id TEXT,
            workflow_run_id TEXT,
            patch_id TEXT,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            state TEXT NOT NULL,
            root_repo_path TEXT NOT NULL,
            workspace_path TEXT,
            shard_path TEXT,
            integration_path TEXT,
            integration_state TEXT NOT NULL DEFAULT 'available',
            archived_at TEXT,
            archived_reason TEXT,
            priority INTEGER NOT NULL DEFAULT 0,
            queue_position INTEGER,
            integration_position INTEGER,
            blocked_reason TEXT,
            waiting_user_input_json TEXT NOT NULL DEFAULT '{}',
            context_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;



    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS supervisor_workflow_patches (
            root_repo_path TEXT NOT NULL,
            workflow_key TEXT NOT NULL,
            source_work_unit_id TEXT NOT NULL,
            source_workflow_run_id TEXT,
            source_kind TEXT NOT NULL,
            feature_id TEXT,
            supervisor_run_id TEXT NOT NULL,
            integration_workflow_run_id TEXT,
            archive_status TEXT NOT NULL CHECK (archive_status IN ('applied', 'unapplied')),
            base_commit TEXT,
            patch_text TEXT NOT NULL,
            patch_hash TEXT NOT NULL,
            patch_bytes INTEGER NOT NULL,
            applied_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (root_repo_path, workflow_key, archive_status)
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_supervisor_workflow_patches_source ON supervisor_workflow_patches (source_work_unit_id, updated_at)"
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_supervisor_workflow_patches_supervisor ON supervisor_workflow_patches (supervisor_run_id, updated_at)"
    )
    .execute(db)
    .await?;

    sqlx::query(r#"
        CREATE TABLE IF NOT EXISTS workflow_git_archives (
            run_id TEXT PRIMARY KEY,
            supervisor_run_id TEXT NOT NULL,
            work_unit_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            root_repo_path TEXT NOT NULL,
            baseline_json TEXT NOT NULL,
            final_json TEXT,
            archived_at TEXT,
            archived_reason TEXT
        )
    "#).execute(db).await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_workflow_git_archives_supervisor ON workflow_git_archives(supervisor_run_id, archived_at)")
        .execute(db).await?;

    sqlx::query(r#"
        CREATE TABLE IF NOT EXISTS workflow_replay_deltas (
            run_id TEXT NOT NULL,
            sequence INTEGER NOT NULL CHECK (sequence > 0),
            attempt_id TEXT NOT NULL UNIQUE REFERENCES changeset_attempts(id) ON DELETE CASCADE,
            from_tree TEXT NOT NULL,
            before_tree TEXT NOT NULL,
            after_tree TEXT NOT NULL,
            gap_patch BLOB NOT NULL,
            effective_patch BLOB NOT NULL,
            PRIMARY KEY (run_id, sequence)
        )
    "#).execute(db).await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_changeset_attempts_run ON changeset_attempts(run_id)").execute(db).await?;

    sqlx::query(r#"
        CREATE UNIQUE INDEX IF NOT EXISTS idx_supervisor_active_reconstruction
        ON supervisor_work_units (
            supervisor_run_id,
            json_extract(context_json, '$.reconstructed_from_run_id')
        )
        WHERE archived_at IS NULL
          AND kind = 'manual'
          AND json_extract(context_json, '$.reconstructed_from_run_id') IS NOT NULL
    "#).execute(db).await?;

    sqlx::query("DROP TABLE IF EXISTS supervisor_integration_patches")
        .execute(db)
        .await?;

    ensure_column(db, "workflow_runs", "archived_at", "TEXT").await?;
    ensure_column(db, "workflow_runs", "archived_reason", "TEXT").await?;
    ensure_column(db, "inference_sessions", "lifecycle", "TEXT NOT NULL DEFAULT 'persistent'").await?;
    ensure_column(db, "inference_sessions", "automation_state_json", "TEXT NOT NULL DEFAULT '{}'").await?;
    ensure_column(db, "inference_sessions", "config_json", "TEXT NOT NULL DEFAULT '{}'").await?;
    ensure_column(db, "workflow_events", "global_sequence_no", "INTEGER NOT NULL DEFAULT 0").await?;

    sqlx::query(
        "UPDATE workflow_events SET global_sequence_no = rowid WHERE global_sequence_no = 0",
    )
    .execute(db)
    .await?;

    sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_events_global_sequence ON workflow_events (global_sequence_no)",
    )
    .execute(db)
    .await?;
    ensure_column(db, "supervisor_runs", "archived_at", "TEXT").await?;
    ensure_column(db, "supervisor_runs", "archived_reason", "TEXT").await?;
    ensure_column(db, "supervisor_runs", "selected_planner_id", "TEXT").await?;

    sqlx::query(
        r#"
        UPDATE supervisor_runs
        SET selected_planner_id = COALESCE(
            NULLIF(TRIM(selected_planner_id), ''),
            NULLIF(TRIM(json_extract(context_json, '$.selected_planner_id')), ''),
            NULLIF(TRIM(json_extract(context_json, '$.queue_planner_id')), '')
        )
        WHERE TRIM(COALESCE(selected_planner_id, '')) = ''
          AND json_valid(context_json)
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE supervisor_runs
        SET context_json = json_remove(
            CASE WHEN json_valid(context_json) THEN context_json ELSE '{}' END,
            '$.selected_planner_id',
            '$.queue_planner_id'
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_supervisor_runs_status_updated ON supervisor_runs (status, updated_at)")
        .execute(db)
        .await?;
    ensure_column(db, "supervisor_work_units", "workspace_path", "TEXT").await?;
    ensure_column(db, "supervisor_work_units", "shard_id", "TEXT").await?;
    ensure_column(db, "supervisor_work_units", "integration_state", "TEXT").await?;
    ensure_column(db, "supervisor_work_units", "integration_position", "INTEGER").await?;
    sqlx::query(
        r#"
        WITH ranked AS (
            SELECT id, ROW_NUMBER() OVER (
                PARTITION BY supervisor_run_id
                ORDER BY COALESCE(queue_position, 9223372036854775807), updated_at, id
            ) - 1 AS position
            FROM supervisor_work_units
            WHERE integration_state IN ('included', 'skipped')
              AND archived_at IS NULL
              AND kind IN ('feature', 'manual')
        )
        UPDATE supervisor_work_units
        SET integration_position = (
            SELECT position FROM ranked WHERE ranked.id = supervisor_work_units.id
        )
        WHERE integration_position IS NULL
          AND id IN (SELECT id FROM ranked)
        "#,
    )
    .execute(db)
    .await?;

    ensure_column(db, "supervisor_work_units", "archived_at", "TEXT").await?;
    ensure_column(db, "supervisor_work_units", "archived_reason", "TEXT").await?;

    sqlx::query(
        r#"
        UPDATE supervisor_work_units
        SET state = CASE state
            WHEN 'error' THEN 'failed'
            WHEN 'complete' THEN 'completed'
            ELSE state
        END
        WHERE state IN ('error', 'complete')
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE supervisor_work_units
        SET integration_state = CASE
            WHEN COALESCE(json_extract(context_json, '$.integration_skipped'), 0) = 1 THEN 'skipped'
            WHEN COALESCE(json_extract(context_json, '$.staged_to_integration'), json_extract(context_json, '$.integration_input'), 0) = 1 THEN 'included'
            ELSE 'available'
        END
        WHERE integration_state IS NULL OR TRIM(integration_state) = ''
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE supervisor_work_units
        SET state = 'completed',
            integration_state = 'included',
            archived_at = NULL,
            archived_reason = NULL,
            updated_at = COALESCE(updated_at, created_at)
        WHERE archived_reason = 'integration applied'
          AND kind IN ('feature', 'manual')
          AND EXISTS (
              SELECT 1
              FROM supervisor_workflow_patches swp
              WHERE swp.supervisor_run_id = supervisor_work_units.supervisor_run_id
                AND swp.source_work_unit_id = supervisor_work_units.id
                AND swp.archive_status = 'applied'
          )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE supervisor_work_units
        SET context_json = json_remove(
            CASE WHEN json_valid(context_json) THEN context_json ELSE '{}' END,
            '$.integration_input',
            '$.staged_to_integration',
            '$.integration_skipped'
        )
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_work_units_supervisor_state ON supervisor_work_units (supervisor_run_id, state, updated_at)")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_work_units_repo_state ON supervisor_work_units (root_repo_path, state, updated_at)")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_work_units_workflow ON supervisor_work_units (workflow_run_id)")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_work_units_feature ON supervisor_work_units (feature_id)")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_work_units_workspace ON supervisor_work_units (workspace_path)")
        .execute(db)
        .await?;

    sqlx::query(
        "UPDATE supervisor_work_units SET workspace_path = COALESCE(NULLIF(workspace_path, ''), NULLIF(shard_path, ''), NULLIF(integration_path, '')) WHERE TRIM(COALESCE(workspace_path, '')) = ''"
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO supervisor_work_units (
            id,
            supervisor_run_id,
            repo_id,
            feature_id,
            workflow_run_id,
            patch_id,
            kind,
            title,
            state,
            root_repo_path,
            workspace_path,
            shard_path,
            integration_path,
            integration_state,
            priority,
            queue_position,
            blocked_reason,
            waiting_user_input_json,
            context_json,
            archived_at,
            archived_reason,
            created_at,
            updated_at
        )
        SELECT
            sr.id || ':integration',
            sr.id,
            NULL,
            NULL,
            NULL,
            NULL,
            'integration',
            'Integration',
            'queued',
            sr.root_repo_path,
            NULL,
            NULL,
            NULL,
            'available',
            0,
            NULL,
            NULL,
            '{}',
            json_object(
                'status', 'queued',
                'materialization_state', 'pending',
                'workflow_type', 'integration',
                'pool_key', 'integration',
                'work_unit_id', sr.id || ':integration'
            ),
            NULL,
            NULL,
            sr.created_at,
            sr.updated_at
        FROM supervisor_runs sr
        WHERE sr.archived_at IS NULL
          AND NOT EXISTS (
              SELECT 1
              FROM supervisor_work_units wu
              WHERE wu.supervisor_run_id = sr.id
                AND wu.kind = 'integration'
                AND wu.archived_at IS NULL
          )
        ON CONFLICT(id) DO UPDATE SET
            supervisor_run_id = excluded.supervisor_run_id,
            feature_id = NULL,
            kind = 'integration',
            title = 'Integration',
            root_repo_path = excluded.root_repo_path,
            integration_state = 'available',
            archived_at = NULL,
            archived_reason = NULL,
            updated_at = excluded.updated_at
        WHERE supervisor_work_units.archived_at IS NOT NULL
        "#,
    )
    .execute(db)
    .await?;



    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS planner_workspaces (
            id TEXT PRIMARY KEY,
            root_repo_path TEXT NOT NULL,
            repo_key TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    ensure_column(db, "planner_workspaces", "repo_key", "TEXT NOT NULL DEFAULT ''").await?;
    ensure_column(db, "planner_workspaces", "is_default", "INTEGER NOT NULL DEFAULT 0").await?;

    let has_legacy_planner_repos = sqlx::query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'planner_repos'")
        .fetch_optional(db)
        .await?
        .is_some();

    if has_legacy_planner_repos {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO planner_workspaces (id, root_repo_path, repo_key, title, is_default, created_at, updated_at)
            SELECT id, root_repo_path, repo_key, repo_key || ' Planner', 1, created_at, updated_at
            FROM planner_repos
            "#,
        )
        .execute(db)
        .await?;
    }

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS planner_features (
            id TEXT PRIMARY KEY,
            planner_id TEXT NOT NULL DEFAULT '' REFERENCES planner_workspaces(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'rough',
            sort_order INTEGER NOT NULL DEFAULT 0,
            payload_json TEXT NOT NULL DEFAULT '{}',
            refined_at TEXT,
            locked_supervisor_run_id TEXT,
            locked_at TEXT,
            completed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    ensure_column(db, "planner_features", "planner_id", "TEXT NOT NULL DEFAULT ''").await?;
    ensure_column(db, "planner_features", "refined_at", "TEXT").await?;
    ensure_column(db, "planner_features", "locked_supervisor_run_id", "TEXT").await?;
    ensure_column(db, "planner_features", "locked_at", "TEXT").await?;
    ensure_column(db, "planner_features", "completed_at", "TEXT").await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS planner_feature_patches (
            id TEXT PRIMARY KEY,
            feature_id TEXT NOT NULL REFERENCES planner_features(id) ON DELETE CASCADE,
            planner_id TEXT NOT NULL DEFAULT '' REFERENCES planner_workspaces(id) ON DELETE CASCADE,
            supervisor_run_id TEXT,
            workflow_run_id TEXT,
            patch_kind TEXT NOT NULL DEFAULT 'development',
            repo_ref TEXT NOT NULL,
            base_commit TEXT,
            head_commit TEXT,
            patch_text TEXT NOT NULL,
            patch_hash TEXT NOT NULL,
            patch_path TEXT,
            created_at TEXT NOT NULL
        )
        "#,
    )
    .execute(db)
    .await?;

    ensure_column(db, "planner_feature_patches", "planner_id", "TEXT NOT NULL DEFAULT ''").await?;

    let patch_columns = sqlx::query("PRAGMA table_info(planner_feature_patches)")
        .fetch_all(db)
        .await?;
    let patches_need_rebuild = patch_columns.iter().any(|row| {
        matches!(row.get::<String, _>("name").as_str(), "repo_id" | "sprint_id")
    });

    if patches_need_rebuild {
        sqlx::query(
            r#"
            CREATE TABLE planner_feature_patches_next (
                id TEXT PRIMARY KEY,
                feature_id TEXT NOT NULL REFERENCES planner_features(id) ON DELETE CASCADE,
                planner_id TEXT NOT NULL DEFAULT '' REFERENCES planner_workspaces(id) ON DELETE CASCADE,
                supervisor_run_id TEXT,
                workflow_run_id TEXT,
                patch_kind TEXT NOT NULL DEFAULT 'development',
                repo_ref TEXT NOT NULL,
                base_commit TEXT,
                head_commit TEXT,
                patch_text TEXT NOT NULL,
                patch_hash TEXT NOT NULL,
                patch_path TEXT,
                created_at TEXT NOT NULL
            )
            "#,
        )
        .execute(db)
        .await?;

        sqlx::query(
            r#"
            INSERT OR REPLACE INTO planner_feature_patches_next (id, feature_id, planner_id, supervisor_run_id, workflow_run_id, patch_kind, repo_ref, base_commit, head_commit, patch_text, patch_hash, patch_path, created_at)
            SELECT id, feature_id, COALESCE(NULLIF(planner_id, ''), NULLIF(repo_id, ''), ''), supervisor_run_id, workflow_run_id, patch_kind, repo_ref, base_commit, head_commit, patch_text, patch_hash, patch_path, created_at
            FROM planner_feature_patches
            "#,
        )
        .execute(db)
        .await?;

        sqlx::query("DROP TABLE planner_feature_patches")
            .execute(db)
            .await?;
        sqlx::query("ALTER TABLE planner_feature_patches_next RENAME TO planner_feature_patches")
            .execute(db)
            .await?;
    }

    sqlx::query("DROP TABLE IF EXISTS sprint_events")
        .execute(db)
        .await?;
    sqlx::query("DROP TABLE IF EXISTS sprint_features")
        .execute(db)
        .await?;
    sqlx::query("DROP TABLE IF EXISTS sprints")
        .execute(db)
        .await?;
    sqlx::query("DROP TABLE IF EXISTS planner_repos")
        .execute(db)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_workspaces_root_default_updated ON planner_workspaces (root_repo_path, is_default, updated_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_features_planner_order ON planner_features (planner_id, sort_order, created_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_features_planner_status_updated ON planner_features (planner_id, status, updated_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_features_supervisor_lock ON planner_features (locked_supervisor_run_id, planner_id, completed_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_feature_patches_feature_created ON planner_feature_patches (feature_id, created_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_feature_patches_planner_created ON planner_feature_patches (planner_id, created_at)")
        .execute(db)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_planner_feature_patches_workflow ON planner_feature_patches (workflow_run_id)")
        .execute(db)
        .await?;

    let template_columns = sqlx::query("PRAGMA table_info(workflow_templates)")
        .fetch_all(db)
        .await?;
    let has_template_repo_ref = template_columns
        .iter()
        .any(|row| row.get::<String, _>("name") == "repo_ref");
    if !has_template_repo_ref {
        sqlx::query("ALTER TABLE workflow_templates ADD COLUMN repo_ref TEXT NOT NULL DEFAULT ''")
            .execute(db)
            .await?;
    }

    let run_columns = sqlx::query("PRAGMA table_info(workflow_runs)")
        .fetch_all(db)
        .await?;
    let has_run_definition_json = run_columns
        .iter()
        .any(|row| row.get::<String, _>("name") == "definition_json");
    if !has_run_definition_json {
        sqlx::query("ALTER TABLE workflow_runs ADD COLUMN definition_json TEXT NOT NULL DEFAULT ''")
            .execute(db)
            .await?;
    }

    let run_columns = sqlx::query("PRAGMA table_info(workflow_runs)")
        .fetch_all(db)
        .await?;
    let has_run_workflow_key = run_columns
        .iter()
        .any(|row| row.get::<String, _>("name") == "workflow_key");
    if !has_run_workflow_key {
        sqlx::query("ALTER TABLE workflow_runs ADD COLUMN workflow_key TEXT NOT NULL DEFAULT ''")
            .execute(db)
            .await?;
    }

    let attempt_columns = sqlx::query("PRAGMA table_info(changeset_attempts)")
        .fetch_all(db)
        .await?;
    let has_attempt_workflow_key = attempt_columns
        .iter()
        .any(|row| row.get::<String, _>("name") == "workflow_key");
    if !has_attempt_workflow_key {
        sqlx::query("ALTER TABLE changeset_attempts ADD COLUMN workflow_key TEXT NOT NULL DEFAULT ''")
            .execute(db)
            .await?;
    }

    sqlx::query("UPDATE workflow_runs SET status = 'complete' WHERE status = 'success'")
        .execute(db)
        .await?;

    sqlx::query(
        r#"
        UPDATE supervisor_work_units
        SET state = CASE (
                SELECT wr.status
                FROM workflow_runs wr
                WHERE wr.id = supervisor_work_units.workflow_run_id
            )
                WHEN 'draft' THEN 'draft'
                WHEN 'queued' THEN 'queued'
                WHEN 'running' THEN 'running'
                WHEN 'waiting' THEN 'waiting'
                WHEN 'paused' THEN 'paused'
                WHEN 'success' THEN 'completed'
                WHEN 'complete' THEN 'completed'
                WHEN 'error' THEN 'failed'
                WHEN 'cancelled' THEN 'cancelled'
                ELSE state
            END,
            updated_at = ?
        WHERE workflow_run_id IS NOT NULL
          AND archived_at IS NULL
          AND EXISTS (
              SELECT 1
              FROM workflow_runs wr
              WHERE wr.id = supervisor_work_units.workflow_run_id
          )
        "#,
    )
    .bind(chrono::Utc::now().to_rfc3339())
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE workflow_runs
        SET context_json = json_remove(
            context_json,
            '$.workflow_engine.global_state.capabilities.inference.shared_inference_state'
        )
        WHERE json_valid(context_json)
          AND json_type(
              context_json,
              '$.workflow_engine.global_state.capabilities.inference.shared_inference_state'
          ) IS NOT NULL
        "#,
    )
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE workflow_runs
        SET context_json = json_remove(
            context_json,
            '$.workflow_engine.global_state.capabilities.inference.shared_inference_state'
        )
        WHERE json_valid(context_json)
          AND json_type(
              context_json,
              '$.workflow_engine.global_state.capabilities.inference.shared_inference_state'
          ) IS NOT NULL
        "#,
    )
    .execute(db)
    .await?;

    backfill_workflow_keys(db).await?;
    backfill_changeset_workflow_keys(db).await?;

    sqlx::query(
        r#"
        UPDATE workflow_runs
        SET definition_json = (
            SELECT workflow_templates.definition_json
            FROM workflow_templates
            WHERE workflow_templates.id = workflow_runs.template_id
        )
        WHERE TRIM(COALESCE(definition_json, '')) = ''
          AND template_id IS NOT NULL
        "#,
    )
    .execute(db)
    .await?;

    Ok(())
}
