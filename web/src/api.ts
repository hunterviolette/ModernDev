export type AutomationMode = 'manual' | 'assisted' | 'automatic';

export type WorkflowCapabilityBinding = {
  capability: string;
  enabled: boolean;
  config: Record<string, unknown>;
  input_mapping: Record<string, unknown>;
  output_mapping: Record<string, unknown>;
};

export type QaEnvironmentSpec = {
  port_range: {
    start: number;
    end: number;
  };
  hostname_template: string;
  prepare: TerminalSequenceSpec;
  services: QaServiceSpec[];
  shutdown_grace_seconds: number;
};

export type QaStageSpec = {
  environment: QaEnvironmentSpec;
};

export type WorkflowStepExecutionConfig = {
  changeset_apply: Record<string, unknown>;
  compile_checks: Record<string, unknown>;
};

export type WorkflowStepPromptConfig = {
  include_repo_context: boolean;
  include_changeset_schema: boolean;
  include_user_context: boolean;
};

export type WorkflowStepAdvancementConfig = {
  mode?: string | null;
  auto_run_on_enter?: boolean;
  auto_advance_on_success?: boolean;
  auto_advance_on_error?: boolean;
  auto_advance_on_paused?: boolean;
};

export type WorkflowTransitionWhen = {
  type: 'success' | 'error' | 'paused' | 'retry_stage' | 'error_code' | 'outcome';
  value?: string;
};

export type WorkflowTransition = {
  when: WorkflowTransitionWhen;
  target_step_id: string;
};

export type WorkflowExecutionNode = {
  kind: 'capability' | 'stage_logic';
  key: string;
  enabled: boolean;
  config: Record<string, unknown>;
  input_mapping: Record<string, unknown>;
  output_mapping: Record<string, unknown>;
  run_after: string[];
  condition: unknown;
};

export type WorkflowStageGovernancePolicy = {
  key: string;
  config: Record<string, unknown>;
};

export type WorkflowGovernanceConfig = Record<string, Record<string, unknown>>;

export type WorkflowStepDefinition = {
  id: string;
  name: string;
  step_type: string;
  automation_mode: AutomationMode;
  execution: WorkflowStepExecutionConfig;
  prompt: WorkflowStepPromptConfig;
  config: Record<string, unknown>;
  capabilities: WorkflowCapabilityBinding[];
  execution_logic?: Record<string, unknown>;
  execution_plan?: WorkflowExecutionNode[];
  transitions: WorkflowTransition[];
  advancement?: WorkflowStepAdvancementConfig;
};

export type SharedDependenciesConfig = {
  enabled: boolean;
  providers: DependencyProviderSpec[];
};

export type WorkflowGlobalConfig = {
  resources: Record<string, unknown>;
  capabilities: Record<string, unknown> & {
    shared_dependencies?: SharedDependenciesConfig;
    qa_environment?: Record<string, unknown>;
  };
  automation: Record<string, unknown>;
  shared_dependencies?: SharedDependenciesConfig;
};

export type WorkflowTemplateDefinition = {
  version: number;
  globals: WorkflowGlobalConfig;
  governance?: WorkflowGovernanceConfig;
  steps: WorkflowStepDefinition[];
};

export type InferenceConfigPanelSession = {
  editor_id?: string;
  name: string;
  transport: 'api' | 'browser' | string;
  lifecycle: 'persistent' | 'non_persistent' | string;
  provider?: string | null;
  model?: string | null;
  endpoint?: string | null;
  provider_options?: Record<string, unknown> | null;
  browser_url?: string | null;
  is_default: boolean;
  source_mode: 'new' | 'existing' | string;
  repository_session_id?: string | null;
};

export type InferenceConfigPanelStageMapping = {
  stage_type: string;
  session: string;
};

export type InferenceConfigPanel = {
  sessions: InferenceConfigPanelSession[];
  stage_mappings: InferenceConfigPanelStageMapping[];
};

export type ProviderModelsResponse = {
  ok: boolean;
  models: string[];
};

export type RepositoryInferenceSessionUsage = {
  invocation_count: number;
  completed_count: number;
  failed_count: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_input_tokens: number | null;
  cost_amount: number | null;
  cost_currency: string | null;
};

export type RepositoryInferenceSession = {
  id: string;
  repo_ref: string;
  title: string;
  transport: 'api' | 'browser' | string;
  lifecycle: 'persistent' | 'non_persistent' | string;
  config: Record<string, unknown>;
  transport_state: Record<string, unknown>;
  status: string;
  created_at: string;
  updated_at: string;
  last_used_at?: string | null;
  usage: RepositoryInferenceSessionUsage;
};

export type RepositoryInferenceSessionsResponse = {
  ok: boolean;
  sessions: RepositoryInferenceSession[];
  bindings: Record<string, string>;
};

export type TerminalShell = 'system' | 'direct' | 'cmd' | 'power_shell' | 'sh' | 'bash';

export type TerminalCommandMode = 'run' | 'service';

export type TerminalCommandSpec = {
  id: string;
  label: string;
  command: string;
  arguments: string[];
  working_directory: string;
  environment: Record<string, string>;
  shell: TerminalShell;
  mode: TerminalCommandMode;
  timeout_seconds: number | null;
  continue_on_error: boolean;
};

export type ProcessExecutionOwner = {
  run_id: string;
  step_id: string;
  capability: string;
  service_id: string | null;
};

export type RuntimeProcessRecord = {
  execution_id: string;
  pid: number | null;
  command_id: string;
  label: string;
  command: string;
  arguments: string[];
  working_directory: string;
  environment_keys: string[];
  environment: Record<string, string>;
  mode: TerminalCommandMode;
  status: string;
  exit_code: number | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  stdout: string;
  stderr: string;
  owner: ProcessExecutionOwner;
};

export type RuntimeProcessesResponse = {
  ok: boolean;
  processes: RuntimeProcessRecord[];
};

export type TerminalSequenceSpec = {
  strategy?: 'series' | 'parallel';
  commands: TerminalCommandSpec[];
  stop_on_failure: boolean;
};

export type DependencyProviderSpec = {
  id: string;
  label: string;
  ecosystem: 'node' | 'cargo';
  root: string;
  manifests: string[];

  trusted_artifact?: Record<string, unknown>;
  isolated?: {
    storage_path: string;
    seed_from_trusted: boolean;
    install?: TerminalSequenceSpec;
  };
  mismatch?: {
    disposition: 'operator_checkpoint' | 'skip_stage' | 'continue_trusted_with_warning';
    allowed_dispositions: Array<'create_isolated_dependencies' | 'continue_trusted_with_warning' | 'skip_stage'>;
  };
};

export type QaServiceSpec = {
  id: string;
  label: string;
  command: TerminalCommandSpec;
  port: {
    environment_variable: string;
    preferred: number | null;
  };
  readiness: Record<string, unknown>;
  public: boolean;
};

async function runtimeProcessRequest<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const configuredBase = String(import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/$/, '');
  const apiBase = configuredBase || '/api';
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const contentType = response.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error?: unknown }).error)
        : typeof payload === 'string' && payload.trim()
          ? payload
          : `Runtime API request failed with status ${response.status}`;

    throw new Error(message);
  }

  return payload as T;
}

export async function getRuntimeProcesses(): Promise<RuntimeProcessesResponse> {
  const payload = await runtimeProcessRequest<unknown>('/processes');

  if (Array.isArray(payload)) {
    return {
      ok: true,
      processes: payload as RuntimeProcessRecord[],
    };
  }

  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const nestedData = record.data && typeof record.data === 'object'
      ? record.data as Record<string, unknown>
      : null;
    const processes = Array.isArray(record.processes)
      ? record.processes
      : Array.isArray(nestedData?.processes)
        ? nestedData.processes
        : [];

    return {
      ok: record.ok !== false,
      processes: processes as RuntimeProcessRecord[],
    };
  }

  return {
    ok: false,
    processes: [],
  };
}

export async function terminateRuntimeProcess(
  executionId: string,
  force = false
): Promise<{ ok: boolean; process: RuntimeProcessRecord }> {
  return runtimeProcessRequest(`/processes/${encodeURIComponent(executionId)}/terminate`, {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}

export async function terminateRuntimeDeployment(
  runId: string,
  stepId: string,
  force = false
): Promise<RuntimeProcessesResponse> {
  return runtimeProcessRequest<RuntimeProcessesResponse>('/processes/deployment/terminate', {
    method: 'POST',
    body: JSON.stringify({ run_id: runId, step_id: stepId, force }),
  });
}

export async function terminateRuntimeRun(
  runId: string,
  force = false
): Promise<RuntimeProcessesResponse> {
  return runtimeProcessRequest<RuntimeProcessesResponse>(`/processes/run/${encodeURIComponent(runId)}/terminate`, {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}

export async function clearCompletedRuntimeProcesses(): Promise<{
  ok: boolean;
  removed: number;
}> {
  return runtimeProcessRequest('/processes/completed', { method: 'DELETE' });
}

export type WorkflowStageFieldOption = {
  value: string;
  label: string;
};

export type WorkflowStageFieldUi = {
  control: 'text' | 'textarea' | 'switch' | 'number' | 'select' | 'string_list' | 'terminal_command' | 'qa_services' | 'dependency_providers';
  placeholder?: string;
  min_rows?: number;
  format?: string;
};

export type WorkflowStageFieldVisibility = {
  path: string;
  equals: unknown;
};

export type WorkflowStageField = {
  key: string;
  label: string;
  type: 'boolean' | 'integer' | 'text' | 'multiline_text' | 'string_list' | 'terminal_command' | 'qa_services' | 'dependency_providers';
  bind_to: string;
  default: unknown;
  description?: string;
  required?: boolean;
  options?: WorkflowStageFieldOption[];
  visible_when?: WorkflowStageFieldVisibility[];
  ui?: WorkflowStageFieldUi;
};

export type WorkflowStageFieldGroup = {
  key: string;
  label: string;
  fields: WorkflowStageField[];
};

export type WorkflowGovernancePolicyDescriptor = {
  key: string;
  label: string;
  description: string;
  capability: string;
  required_capabilities: string[];
  fields: WorkflowStageField[];
};

export type WorkflowStageRoute = {
  key: string;
  label: string;
  description?: string;
  target: string;
  target_required?: boolean;
  allow_terminate?: boolean;
};

export type WorkflowStageDescriptor = {
  step_type: string;
  label: string;
  category: string;
  description: string;
  definition_template: WorkflowStepDefinition;
  editable_fields: WorkflowStageFieldGroup[];
  available_governance_policies?: WorkflowGovernancePolicyDescriptor[];
  routes: WorkflowStageRoute[];
};

export type WorkflowAutomationControlDescriptor = {
  key: string;
  label: string;
  description: string;
  section: string;
  field_type: 'integer' | 'boolean';
  default: number | boolean;
  required_capabilities: string[];
};

export type WorkflowBuilderCatalog = {
  version: number;
  stage_descriptors: WorkflowStageDescriptor[];
  stage_capabilities?: Record<string, string[]>;
  automation_controls?: WorkflowAutomationControlDescriptor[];
};

export type WorkflowBuilderStageDocument = {
  id: string;
  name: string;
  step_type: string;
  field_values: Record<string, unknown>;
};

export type WorkflowBuilderDocument = {
  version: number;
  globals: WorkflowGlobalConfig;
  governance?: WorkflowGovernanceConfig;
  stages: WorkflowBuilderStageDocument[];
};

export type WorkflowCapabilitySummaryItem = {
  key: string;
  stage_ids: string[];
  stage_types: string[];
};

export type CompileWorkflowBuilderResponse = {
  ok: boolean;
  definition: WorkflowTemplateDefinition;
  capability_summary: WorkflowCapabilitySummaryItem[];
  warnings: string[];
  errors: string[];
};

export type WorkflowBuilderFieldContract = {
  key: string;
  label: string;
  type: 'boolean' | 'integer' | 'text' | 'multiline_text';
  default: boolean | number | string;
};

export type WorkflowBuilderStageContract = {
  step_type: string;
  label: string;
  automation_mode_default: AutomationMode;
  fields: WorkflowBuilderFieldContract[];
  transition_defaults: {
    on_success: string;
    on_error: string;
    on_paused: string;
  };
};

export type WorkflowBuilderContract = {
  version: number;
  stages: WorkflowBuilderStageContract[];
};

export type WorkflowTemplate = {
  id: string;
  name: string;
  description: string;
  repo_ref: string;
  definition: WorkflowTemplateDefinition;
  created_at: string;
  updated_at: string;
};

export type WorkflowRunStatus = 'draft' | 'queued' | 'running' | 'waiting' | 'paused' | 'success' | 'complete' | 'error' | 'cancelled' | 'archived';

export type InferenceTransport = string;

export type BrowserProbeResult = {
  session_id: string;
  browser_connected: boolean;
  page_open: boolean;
  url: string;
  profile: string;
  chat_input_found: boolean;
  chat_input_visible: boolean;
  chat_submit_found: boolean;
  ready: boolean;
};

export type WorkflowRun = {
  id: string;
  template_id: string | null;
  definition: WorkflowTemplateDefinition;
  status: WorkflowRunStatus;
  current_step_id: string | null;
  title: string;
  repo_ref: string;
  workflow_key: string;
  context: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export type WorkflowEvent = {
  id: string;
  run_id: string;
  step_id: string | null;
  level: string;
  kind: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
};

export type EventChainCapabilitySummaryItem = {
  key: string;
  capability_id: string;
  name: string;
  status: string;
  message: string;
  started_at: string | null;
  completed_at?: string | null;
  duration_ms: number | null;
  latest_created_at: string;
  latest_kind?: string;
  latest_level?: string;
  is_active: boolean;
  event_count: number;
  start_event_id?: string | null;
  end_event_id?: string | null;
  start_payload?: Record<string, unknown> | null;
  end_payload?: Record<string, unknown> | null;
  latest_payload?: Record<string, unknown> | null;
};

export type EventChainSummaryItem = {
  key: string;
  step_id: string;
  label: string;
  stage_execution_id: string;
  status: string;
  latest_kind: string;
  latest_message: string;
  latest_level: string;
  latest_created_at: string;
  is_current: boolean;
  is_active: boolean;
  event_count: number;
  duration_ms: number | null;
  capabilities: EventChainCapabilitySummaryItem[];
};

export type EventChainSummaryResponse = {
  run_id: string;
  stages: EventChainSummaryItem[];
};

export type StageExecutionEvent = {
  id: string;
  run_id: string;
  step_id: string | null;
  stage_execution_id: string | null;
  capability_invocation_id: string | null;
  parent_invocation_id: string | null;
  sequence_no: number;
  global_sequence_no: number;
  level: string;
  kind: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
};

export type StageExecutionChain = {
  run_id: string;
  step_id: string;
  stage_execution_id: string;
  items: StageExecutionEvent[];
};

export type RuntimeNode = {
  key: string;
  node_type: string;
  id: string;
  status: string;
  title: string;
  repo_ref: string;
  workflow_key?: string | null;
  current_step_id?: string | null;
  updated_at: string;
  payload: Record<string, unknown>;
};

export type RuntimeEdge = {
  key: string;
  parent_key: string;
  child_key: string;
  edge_type: string;
  label: string;
  sort_order: number;
  payload: Record<string, unknown>;
};

export type RuntimeSnapshotResponse = {
  nodes: RuntimeNode[];
  edges: RuntimeEdge[];
  latest_sequence_no: number;
  server_time: string;
};

export type RuntimeEventEnvelope = {
  scope: string;
  node_key: string;
  run_id?: string | null;
  supervisor_run_id?: string | null;
  workflow_key?: string | null;
  repo_ref?: string | null;
  event: StageExecutionEvent;
};

export type SupervisorEvent = {
  id: string;
  supervisor_run_id: string;
  sequence_no: number;
  event_type: string;
  event_time: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
};

export type SupervisorEventEnvelope = {
  scope: string;
  node_key: string;
  run_id?: string | null;
  supervisor_run_id?: string | null;
  workflow_key?: string | null;
  repo_ref?: string | null;
  event: SupervisorEvent;
};

export type RuntimeProjectionResponse = {
  runs: EventChainSummaryResponse[];
};

export type RuntimeEventQuery = {
  run_id?: string | null;
  supervisor_run_id?: string | null;
  workflow_key?: string | null;
  repo_ref?: string | null;
  scope?: string | null;
  after_cursor?: number | null;
  limit?: number | null;
};

export type WorkflowRunActionResult = {
  ok: boolean;
  status?: string;
  step_id?: string;
  current_step_id?: string;
  next_step_id?: string;
  step_type?: string;
  message?: string | null;
  run?: WorkflowRun;
  local_state?: Record<string, unknown>;
  execution_plan?: Array<Record<string, unknown>>;
  capability_results?: Array<Record<string, unknown>>;
};

export type RepoSyncDirection = 'send' | 'receive' | 'both';

export type RepoSyncMode = 'manual' | 'auto_apply';

export type RepoSyncMapping = {
  id: string;
  workflow_run_id: string;
  link_id?: string;
  peer_ipv4: string;
  peer_port?: number | null;
  direction: RepoSyncDirection;
  peer_certificate_pem: string;
  enabled: boolean;
  sync_mode: RepoSyncMode;
  connected: boolean;
};

export type RepoSyncPairingSession = {
  id: string;
  mapping_id: string;
  verification_code: string;
  peer_ipv4: string;
  local_port: number;
  peer_port?: number | null;
  expires_at_unix_ms: number;
  local_certificate_pem: string;
  peer_certificate_pem: string;
  local_confirmed: boolean;
  remote_confirmed: boolean;
  complete: boolean;
};

export type RepoSyncStatus = {
  identity_ready: boolean;
  certificate_fingerprint: string;
  local_certificate_pem?: string;
  local_ipv4: string | null;
  pairing_listener_running: boolean;
  pairing_listener_port: number | null;
  pairings: RepoSyncPairingSession[];
  mappings: RepoSyncMapping[];
};

export type RepoSyncPeerMessageBlock =
  | { type: 'text'; text: string }
  | { type: 'code'; language: string; text: string }
  | { type: 'file'; name: string; mime_type: string; data_base64: string }
  | { type: 'image'; name: string; mime_type: string; data_base64: string };

export type RepoSyncPeerMessage = {
  id: string;
  sent_at_unix_ms: number;
  expires_at_unix_ms: number;
  author: 'self' | 'peer';
  blocks: RepoSyncPeerMessageBlock[];
};

export type RepoSyncManualPreview = {
  ok: boolean;
  file_count: number;
  total_bytes: number;
};

export type RepoSyncManualResult = {
  ok: boolean;
  sync_id: string;
  file_count: number;
  total_bytes: number;
  remote_response: string;
};

export type RepoTreeEntry = {
  name: string;
  path: string;
  kind: 'file' | 'dir';
  has_children: boolean;
};

export type RepoTreeResponse = {
  repo_ref: string;
  git_ref: string;
  base_path: string;
  entries: RepoTreeEntry[];
  refreshed_at: string;
};

export type RepoFilesResponse = {
  repo_ref: string;
  git_ref: string;
  files: string[];
  refreshed_at: string;
};

export type RepoValidateResponse = {
  ok: boolean;
  repo_ref: string;
  exists: boolean;
  is_dir: boolean;
  git_repo: boolean;
  message: string;
};

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  const res = await fetch(path, {
    ...init,
    headers
  });
  const contentType = res.headers.get('content-type') ?? '';
  const body = await res.text();

  if (contentType.toLowerCase().includes('text/html') || /^\s*<(?:!doctype\s+html|html)/i.test(body)) {
    throw new Error(`${method} ${path} returned HTML instead of JSON (HTTP ${res.status}). Verify the backend version and API routing.`);
  }

  if (!res.ok) {
    throw new Error(`${method} ${path} failed (HTTP ${res.status}): ${body || res.statusText}`);
  }

  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`${method} ${path} returned invalid JSON (HTTP ${res.status}, Content-Type: ${contentType || 'unknown'}).`);
  }
}

export type PortableWorkflowTemplate = Pick<WorkflowTemplate, 'name' | 'description' | 'repo_ref' | 'definition'>;

export type WorkflowTemplateBundle = {
  format: 'mdev-workflow-templates';
  version: 1;
  templates: PortableWorkflowTemplate[];
};

export type TemplateConflictStrategy = 'skip' | 'overwrite' | 'rename';

export type ImportTemplatesResponse = {
  imported: number;
  updated: number;
  skipped: number;
  renamed: number;
  templates: WorkflowTemplate[];
};

export function importTemplates(
  bundle: WorkflowTemplateBundle,
  selectedIndices: number[],
  conflictStrategy: TemplateConflictStrategy
) {
  return fetchJson<ImportTemplatesResponse>('/api/workflow-templates/import', {
    method: 'POST',
    body: JSON.stringify({
      ...bundle,
      selected_indices: selectedIndices,
      conflict_strategy: conflictStrategy
    })
  });
}

export function buildTemplateExport(templates: WorkflowTemplate[]): WorkflowTemplateBundle {
  return {
    format: 'mdev-workflow-templates',
    version: 1,
    templates: templates.map(({ name, description, repo_ref, definition }) => ({
      name,
      description,
      repo_ref,
      definition
    }))
  };
}

export function parseTemplateBundle(value: unknown): WorkflowTemplateBundle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid template bundle');
  }
  const bundle = value as Record<string, unknown>;
  if (bundle.format !== 'mdev-workflow-templates' || bundle.version !== 1 || !Array.isArray(bundle.templates)) {
    throw new Error('Unsupported template bundle format or version');
  }
  if (bundle.templates.length > 1000) {
    throw new Error('Template bundle exceeds the 1000-template limit');
  }
  const templates = bundle.templates.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Invalid template at index ${index}`);
    }
    const template = value as Record<string, unknown>;
    if (typeof template.name !== 'string' || !template.name.trim() || template.name.length > 255) {
      throw new Error(`Invalid template name at index ${index}`);
    }
    if (template.description !== undefined && typeof template.description !== 'string') {
      throw new Error(`Invalid template description at index ${index}`);
    }
    if (template.repo_ref !== undefined && typeof template.repo_ref !== 'string') {
      throw new Error(`Invalid repository reference at index ${index}`);
    }
    if (!template.definition || typeof template.definition !== 'object' || Array.isArray(template.definition)) {
      throw new Error(`Invalid workflow definition at index ${index}`);
    }
    const definition = template.definition as Record<string, unknown>;
    if (typeof definition.version !== 'number' || !Array.isArray(definition.steps) || !definition.steps.length || !definition.globals || typeof definition.globals !== 'object') {
      throw new Error(`Incomplete workflow definition at index ${index}`);
    }
    return {
      name: template.name as string,
      description: (template.description ?? '') as string,
      repo_ref: (template.repo_ref ?? '') as string,
      definition: template.definition as WorkflowTemplateDefinition
    };
  });
  return {
    format: 'mdev-workflow-templates',
    version: 1,
    templates
  };
}

export function listTemplates() {
  return fetchJson<WorkflowTemplate[]>('/api/workflow-templates');
}

export function getWorkflowBuilderContract() {
  return fetchJson<WorkflowBuilderContract>('/api/workflow-builder-contract');
}

export function getWorkflowBuilderCatalog() {
  return fetchJson<WorkflowBuilderCatalog>('/api/workflow-builder-catalog');
}

export function compileWorkflowBuilderDocument(document: WorkflowBuilderDocument) {
  return fetchJson<CompileWorkflowBuilderResponse>('/api/workflow-builder/compile', {
    method: 'POST',
    body: JSON.stringify({ document })
  });
}

export function listInferenceProviderModels(provider: string, endpoint = '') {
  const query = endpoint.trim() ? `?${new URLSearchParams({ endpoint })}` : '';
  return fetchJson<ProviderModelsResponse>(`/api/inference-providers/${encodeURIComponent(provider)}/models${query}`);
}

export type InferenceInputRecord = {
  id: string;
  invocation_id: string;
  workflow_run_id: string;
  step_id: string;
  stage_type: string;
  session_id: string;
  provider: string;
  model: string;
  invocation_status: string;
  invocation_error: string | null;
  sequence_no: number;
  input_type: string;
  input_origin: string;
  input_source: string;
  label: string;
  content: string;
  created_at: string;
};

export type InferenceInputsResponse = {
  inputs: InferenceInputRecord[];
  total: number;
  has_more: boolean;
  next_offset: number | null;
  non_default_by_session: Record<string, number>;
};

export type InferenceInputsFilters = {
  search?: string;
  stage_type?: string;
  session_id?: string;
  hide_defaults?: boolean;
  offset?: number;
  limit?: number;
};

export function getInferenceInputs(runId: string, filters: InferenceInputsFilters = {}) {
  const params = new URLSearchParams();
  if (filters.search?.trim()) params.set('search', filters.search.trim());
  if (filters.stage_type) params.set('stage_type', filters.stage_type);
  if (filters.session_id) params.set('session_id', filters.session_id);
  if (filters.hide_defaults !== undefined) params.set('hide_defaults', String(filters.hide_defaults));
  params.set('offset', String(filters.offset ?? 0));
  params.set('limit', String(filters.limit ?? 100));
  return fetchJson<InferenceInputsResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/inference/inputs?${params.toString()}`);
}

export function listInferenceSessions(repoRef: string, runId?: string | null) {
  const params = new URLSearchParams({ repo_ref: repoRef });
  if (runId?.trim()) params.set('run_id', runId.trim());
  return fetchJson<RepositoryInferenceSessionsResponse>(`/api/inference-sessions?${params.toString()}`);
}

export function selectInferenceSession(runId: string, stageType: string, sessionId: string | null) {
  return fetchJson<RepositoryInferenceSessionsResponse>('/api/inference-sessions/select', {
    method: 'POST',
    body: JSON.stringify({
      run_id: runId,
      stage_type: stageType,
      session_id: sessionId,
    }),
  });
}

export function archiveInferenceSession(runId: string, sessionId: string) {
  return fetchJson<RepositoryInferenceSessionsResponse>('/api/inference-sessions/archive', {
    method: 'POST',
    body: JSON.stringify({
      run_id: runId,
      session_id: sessionId,
    }),
  });
}

const repoSyncStatusRequests = new Map<string, Promise<RepoSyncStatus>>();

export function getRepoSyncStatus(workflowRunId: string) {
  const key = workflowRunId.trim();
  const existing = repoSyncStatusRequests.get(key);
  if (existing) return existing;

  const params = new URLSearchParams({ workflow_run_id: key });
  const request = fetchJson<RepoSyncStatus>(`/api/repo-sync/status?${params.toString()}`)
    .finally(() => {
      if (repoSyncStatusRequests.get(key) === request) {
        repoSyncStatusRequests.delete(key);
      }
    });

  repoSyncStatusRequests.set(key, request);
  return request;
}

export function upsertRepoSyncMapping(mapping: {
  id?: string;
  workflow_run_id: string;
  peer_ipv4: string;
  direction: RepoSyncDirection;
  enabled: boolean;
  sync_mode: RepoSyncMode;
}) {
  return fetchJson<RepoSyncMapping>('/api/repo-sync/mappings', {
    method: 'PUT',
    body: JSON.stringify(mapping),
  });
}

export function startRepoSyncPairing(mappingId: string, passphrase: string) {
  return fetchJson<RepoSyncPairingSession>(
    `/api/repo-sync/mappings/${encodeURIComponent(mappingId)}/pairing/start`,
    {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    }
  );
}

export function confirmRepoSyncPairing(sessionId: string) {
  return fetchJson<RepoSyncPairingSession>(
    `/api/repo-sync/pairing/${encodeURIComponent(sessionId)}/confirm`,
    {
      method: 'POST',
      body: '{}',
    }
  );
}

export function reconnectRepoSyncMapping(mappingId: string) {
  return fetchJson<RepoSyncMapping>(
    `/api/repo-sync/mappings/${encodeURIComponent(mappingId)}/reconnect`,
    { method: 'POST', body: '{}' }
  );
}

export function unpairRepoSyncMapping(mappingId: string) {
  return fetchJson<{ ok: boolean }>(
    `/api/repo-sync/mappings/${encodeURIComponent(mappingId)}`,
    { method: 'DELETE' }
  );
}

export function getRepoSyncPeerMessages(mappingId: string) {
  return fetchJson<RepoSyncPeerMessage[]>(
    `/api/repo-sync/mappings/${encodeURIComponent(mappingId)}/messages`
  );
}

export function sendRepoSyncPeerMessage(
  mappingId: string,
  blocks: RepoSyncPeerMessageBlock[]
) {
  return fetchJson<RepoSyncPeerMessage>(
    `/api/repo-sync/mappings/${encodeURIComponent(mappingId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({ blocks }),
    }
  );
}

export function previewRepoSyncManual(workflowRunId: string) {
  return fetchJson<RepoSyncManualPreview>('/api/repo-sync/manual-sync', {
    method: 'POST',
    body: JSON.stringify({
      workflow_run_id: workflowRunId,
      preview: true,
    }),
  });
}

export function sendRepoSyncManual(workflowRunId: string) {
  return fetchJson<RepoSyncManualResult>('/api/repo-sync/manual-sync', {
    method: 'POST',
    body: JSON.stringify({
      workflow_run_id: workflowRunId,
      preview: false,
    }),
  });
}

export function validateRepoRef(repoRef: string) {
  const params = new URLSearchParams({
    repo_ref: repoRef,
  });
  return fetchJson<RepoValidateResponse>(`/api/repo/validate?${params.toString()}`);
}

export type FileContentsResponse = {
  ok: boolean;
  repo_ref: string;
  path: string;
  contents: string;
};

export type MutatePathResponse = {
  ok: boolean;
  repo_ref: string;
  path: string;
  kind: string;
  bytes: number;
};

export function createTemplate(body: { name: string; description: string; repo_ref: string; definition: WorkflowTemplateDefinition }) {
  return fetchJson<WorkflowTemplate>('/api/workflow-templates', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function deleteTemplate(templateId: string) {
  return fetchJson<{ ok: boolean }>(`/api/workflow-templates/${templateId}`, {
    method: 'DELETE'
  });
}

export function listRuns() {
  return fetchJson<WorkflowRun[]>('/api/workflow-runs');
}

export function getRun(runId: string) {
  return fetchJson<WorkflowRun>(`/api/workflow-runs/${runId}`);
}

export function openWorkflowRun(runId: string) {
  return fetchJson<WorkflowRun>(`/api/workflow-runs/${runId}/open`, {
    method: 'POST'
  });
}

export function createRun(body: { template_id?: string | null; title: string; repo_ref: string; definition?: WorkflowTemplateDefinition; context: Record<string, unknown> }) {
  return fetchJson<WorkflowRun>('/api/workflow-runs', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function deleteRun(runId: string) {
  return fetchJson<{ ok: boolean }>(`/api/workflow-runs/${runId}`, {
    method: 'DELETE'
  });
}

export function listRunEvents(runId: string, limit = 20) {
  const params = new URLSearchParams({ limit: String(limit) });
  return fetchJson<StageExecutionEvent[]>(`/api/workflow-runs/${runId}/events?${params.toString()}`);
}

export function getEventChainSummary(runId: string) {
  return fetchJson<EventChainSummaryResponse>(`/api/workflow-runs/${runId}/event-chain`);
}

export function getStageExecutionChain(runId: string, stepId: string, stageExecutionId: string) {
  return fetchJson<StageExecutionChain>(
    `/api/workflow-runs/${runId}/stages/${encodeURIComponent(stepId)}/executions/${encodeURIComponent(stageExecutionId)}`
  );
}

function runtimeEventQueryString(query: RuntimeEventQuery = {}) {
  const params = new URLSearchParams();
  if (query.run_id) params.set('run_id', query.run_id);
  if (query.supervisor_run_id) params.set('supervisor_run_id', query.supervisor_run_id);
  if (query.workflow_key) params.set('workflow_key', query.workflow_key);
  if (query.repo_ref) params.set('repo_ref', query.repo_ref);
  if (query.scope) params.set('scope', query.scope);
  if (typeof query.after_cursor === 'number') params.set('after_cursor', String(query.after_cursor));
  if (typeof query.limit === 'number') params.set('limit', String(query.limit));
  const value = params.toString();
  return value ? `?${value}` : '';
}

export function getRuntimeSnapshot(query: RuntimeEventQuery = {}) {
  return fetchJson<RuntimeSnapshotResponse>(`/api/events/snapshot${runtimeEventQueryString(query)}`);
}

export function getRuntimeProjection(query: RuntimeEventQuery = {}) {
  return fetchJson<RuntimeProjectionResponse>(`/api/events/projection${runtimeEventQueryString(query)}`);
}

export function openRuntimeEventStream(query: RuntimeEventQuery = {}): EventSource {
  return new EventSource(`/api/events/stream${runtimeEventQueryString(query)}`);
}

export type WorkflowActionExpectation = {
  expectedStatus?: string | null;
  expectedStepId?: string | null;
};

export function sendRunAction(
  runId: string,
  body: {
    action: string;
    step_id?: string | null;
    payload?: Record<string, unknown>;
  },
  expectation?: WorkflowActionExpectation
) {
  const payload = {
    ...(body.payload ?? {}),
    ...(expectation?.expectedStatus
      ? { expected_status: expectation.expectedStatus }
      : {}),
    ...(expectation?.expectedStepId
      ? { expected_step_id: expectation.expectedStepId }
      : {})
  };

  return fetchJson<WorkflowRunActionResult>(`/api/workflow-runs/${runId}/actions`, {
    method: 'POST',
    body: JSON.stringify({
      ...body,
      payload
    })
  });
}

export function startWorkflowRun(
  runId: string,
  stepId?: string | null,
  userInput?: string,
  clientId?: string
) {
  return sendRunAction(runId, {
    action: 'start_run',
    step_id: stepId ?? undefined,
    payload: typeof userInput === 'string'
      ? {
          user_input: userInput,
          ...(clientId ? { client_id: clientId } : {})
        }
      : undefined
  });
}

export function prepareWorkflowStage(runId: string, stepId?: string | null) {
  return sendRunAction(runId, { action: 'prepare_stage', step_id: stepId ?? undefined });
}

export function resumeWorkflowRun(runId: string) {
  return sendRunAction(runId, { action: 'resume_run' });
}

export function pauseWorkflowRun(runId: string) {
  return sendRunAction(runId, { action: 'pause_run' });
}

export function forceWaitWorkflowRun(runId: string) {
  return sendRunAction(runId, { action: 'cancel_run' });
}

export function selectWorkflowStep(runId: string, stepId: string) {
  return sendRunAction(runId, { action: 'select_step', step_id: stepId });
}

export function runCurrentWorkflowStep(
  runId: string,
  stepId?: string | null,
  payload?: Record<string, unknown>
) {
  return sendRunAction(runId, {
    action: 'run_step',
    step_id: stepId ?? undefined,
    payload
  });
}

export function restartWorkflowStage(
  runId: string,
  stepId?: string | null
) {
  return sendRunAction(runId, {
    action: 'restart_stage',
    step_id: stepId ?? undefined
  });
}

export type OperatorCheckpointIdentity = {
  stageExecutionId: string;
  capabilityInvocationId: string;
};

export function resolveWorkflowOperatorCheckpoint(
  runId: string,
  disposition: string,
  checkpoint: OperatorCheckpointIdentity,
  selectedStepId?: string | null
) {
  return sendRunAction(runId, {
    action: 'resolve_operator_checkpoint',
    payload: {
      disposition,
      stage_execution_id: checkpoint.stageExecutionId,
      capability_invocation_id: checkpoint.capabilityInvocationId,
      ...(selectedStepId ? { selected_step_id: selectedStepId } : {})
    }
  });
}

export function resolveWorkflowDispositionReview(
  runId: string,
  disposition: string,
  checkpoint: OperatorCheckpointIdentity,
  selectedStepId?: string | null
) {
  return resolveWorkflowOperatorCheckpoint(runId, disposition, checkpoint, selectedStepId);
}

export function nextWorkflowStep(runId: string) {
  return sendRunAction(runId, { action: 'next_step' });
}

export function previousWorkflowStep(runId: string) {
  return sendRunAction(runId, { action: 'previous_step' });
}

export function patchWorkflowStageState(runId: string, stepId: string, payload: Record<string, unknown>) {
  return sendRunAction(runId, { action: 'patch_stage_state', step_id: stepId, payload });
}

export function getWorkflowStageUserInput(runId: string, stepId: string) {
  return sendRunAction(runId, {
    action: 'get_transient_stage_user_input',
    step_id: stepId,
    payload: {},
  }) as Promise<{ ok: boolean; run_id: string; step_id: string; text: string }>;
}

export function patchWorkflowStageUserInput(
  runId: string,
  stepId: string,
  text: string,
  clientId?: string
) {
  return sendRunAction(runId, {
    action: 'patch_transient_stage_user_input',
    step_id: stepId,
    payload: {
      text,
      ...(clientId ? { client_id: clientId } : {})
    },
  }) as Promise<{
    ok: boolean;
    run_id: string;
    step_id: string;
    text: string;
    client_id?: string;
  }>;
}

export type DevelopmentIntegrationTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  example?: Record<string, unknown>;
  selection?: {
    result_key: string;
    id_key: string;
    label_key: string;
    detail_key?: string;
    tool: string;
    argument: string;
  };
};

export type SapSystemDefinition = {
  id: string;
  name: string;
  base_url: string;
  client: string;
};

export type SapConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'temporarily_unavailable' | 'expired' | 'failed' | 'unavailable';

export type SapSystem = SapSystemDefinition & { status: SapConnectionStatus };

export type SapSystemRegistry = {
  systems: SapSystem[];
  authentication_available: boolean;
  configuration_available: boolean;
};

export function getSapSystems() {
  return fetchJson<SapSystemRegistry>('/api/sap/systems');
}

export function saveSapSystems(systems: SapSystemDefinition[]) {
  return fetchJson<Record<string, unknown>>('/api/app-settings', {
    method: 'PATCH',
    body: JSON.stringify({ patch: { sap_systems: systems } })
  });
}

export function connectSapSystem(id: string) {
  return fetchJson<{ ok: boolean; status: SapConnectionStatus }>(`/api/sap/systems/${encodeURIComponent(id)}/connect`, { method: 'POST' });
}

export function disconnectSapSystem(id: string) {
  return fetchJson<{ ok: boolean; status: SapConnectionStatus }>(`/api/sap/systems/${encodeURIComponent(id)}/disconnect`, { method: 'POST' });
}

export type DevelopmentIntegrationDescriptor = {
  id: string;
  label: string;
  description: string;
  access_configured?: boolean;
  config: Record<string, unknown>;
  default_config: Record<string, unknown>;
  tools: DevelopmentIntegrationTool[];
};

export function getDevelopmentIntegrations(runId: string) {
  return fetchJson<{ integrations: DevelopmentIntegrationDescriptor[] }>(`/api/workflow-runs/${encodeURIComponent(runId)}/integrations`);
}

export function executeDevelopmentTool(runId: string, integration: string, tool: string, args: Record<string, unknown>) {
  return fetchJson<Record<string, unknown>>(`/api/workflow-runs/${encodeURIComponent(runId)}/integrations/${encodeURIComponent(integration)}/tools`, {
    method: 'POST',
    body: JSON.stringify({ tool, arguments: args }),
  });
}

export function patchWorkflowGlobalState(runId: string, payload: Record<string, unknown>) {
  return sendRunAction(runId, { action: 'patch_global_state', payload });
}

export function getPayloadGatewaySchema() {
  return fetchJson<{
    ok: boolean;
    name: string;
    version: number;
    example: string;
  }>(`/api/capabilities/payload-gateway/schema`);
}

export async function getChangesetSchema(runId?: string): Promise<{ ok: boolean; schema: string; run_id?: string }> {
  if (!runId) return { ok: true, schema: '' };

  const capabilities = await listWorkflowCapabilities(runId);
  const available = Array.isArray(capabilities.capabilities)
    ? capabilities.capabilities.some((item) => {
        const capability = item as Record<string, unknown>;
        return capability.capability === 'changeset_schema';
      })
    : false;

  if (!available) return { ok: true, schema: '' };

  const response = await executeWorkflowCapability(runId, 'changeset_schema', {});
  const results = Array.isArray(response.results) ? response.results : [];
  const result = results.find((item) => {
    const entry = item as Record<string, unknown>;
    return entry.capability === 'changeset_schema';
  }) as Record<string, unknown> | undefined;
  const payload = result?.payload as Record<string, unknown> | undefined;

  if (response.ok !== true || result?.ok !== true || typeof payload?.schema !== 'string') {
    throw new Error('Changeset schema capability execution failed');
  }

  return {
    ok: true,
    run_id: runId,
    schema: payload.schema,
  };
}

export function listWorkflowCapabilities(runId: string) {
  return fetchJson<Record<string, unknown>>(`/api/workflow-runs/${runId}/capabilities`);
}

export function getWorkflowContextExportSummary(runId: string, config: Record<string, unknown>) {
  return fetchJson<{
    ok: boolean;
    run_id: string;
    included_file_count: number;
  }>(`/api/workflow-runs/${runId}/context-export/summary`, {
    method: 'POST',
    body: JSON.stringify({ config })
  });
}

export function executeWorkflowCapability(runId: string, capabilityId: string, input: unknown) {
  return fetchJson<Record<string, unknown>>(`/api/workflow-runs/${runId}/capabilities/${encodeURIComponent(capabilityId)}/execute`, {
    method: 'POST',
    body: JSON.stringify({ input })
  });
}

export function listWorkflowRepoTree(
  runId: string,
  gitRef = 'WORKTREE',
  options?: { basePath?: string; recursive?: boolean; skipBinary?: boolean; skipGitignore?: boolean }
) {
  const params = new URLSearchParams({
    git_ref: gitRef || 'WORKTREE',
    base_path: options?.basePath ?? '',
    recursive: String(Boolean(options?.recursive)),
    skip_binary: String(Boolean(options?.skipBinary)),
    skip_gitignore: String(Boolean(options?.skipGitignore))
  });
  return fetchJson<RepoTreeResponse>(`/api/workflow-runs/${runId}/repository/tree?${params.toString()}`);
}

export function listWorkflowRepoFiles(
  runId: string,
  gitRef = 'WORKTREE',
  options?: { skipBinary?: boolean; skipGitignore?: boolean }
) {
  const params = new URLSearchParams({
    git_ref: gitRef || 'WORKTREE',
    skip_binary: String(Boolean(options?.skipBinary)),
    skip_gitignore: String(Boolean(options?.skipGitignore))
  });
  return fetchJson<RepoFilesResponse>(`/api/workflow-runs/${runId}/repository/files?${params.toString()}`);
}

export function readWorkflowFile(runId: string, path: string) {
  const params = new URLSearchParams({ path });
  return fetchJson<FileContentsResponse>(`/api/workflow-runs/${runId}/filesystem/read?${params.toString()}`);
}

export function writeWorkflowFile(runId: string, body: { path: string; contents: string }) {
  return fetchJson<MutatePathResponse>(`/api/workflow-runs/${runId}/filesystem/write`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function createWorkflowFile(runId: string, body: { path: string; contents?: string }) {
  return fetchJson<MutatePathResponse>(`/api/workflow-runs/${runId}/filesystem/create-file`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function createWorkflowFolder(runId: string, body: { path: string }) {
  return fetchJson<MutatePathResponse>(`/api/workflow-runs/${runId}/filesystem/create-folder`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function deleteWorkflowPath(runId: string, path: string) {
  return fetchJson<{ ok: boolean; repo_ref: string; path: string }>(`/api/workflow-runs/${runId}/filesystem/delete`, {
    method: 'POST',
    body: JSON.stringify({ path })
  });
}

export type ChangesetAttemptSummary = {
  id: string;
  run_id: string | null;
  step_id: string | null;
  repo_ref: string;
  git_ref: string;
  direction: string;
  reverses_attempt_id: string | null;
  source: string;
  status: 'applied' | 'failed' | 'partial' | string;
  total_ops: number;
  applied_ops: number;
  failed_ops: number;
  skipped_ops: number;
  total_actions: number;
  applied_actions: number;
  failed_actions: number;
  touched_file_count: number;
  success_rate: number;
  created_count: number;
  modified_count: number;
  deleted_count: number;
  moved_count: number;
  duration_ms: number | null;
  error_summary: string | null;
  display_summary: string;
  created_at: string;
  successful_files: string[];
  failed_files?: string[];
  file_action_summaries?: Array<{ path: string; applied: number; failed: number; total: number }>;
};

export type ChangesetAttemptDetail = ChangesetAttemptSummary & {
  input: string;
  output: {
    summary: string;
    lines: string[];
  };
};

export type ApplyChangesetResponse = Record<string, unknown> & {
  ok?: boolean;
  summary?: string;
  status?: string;
  lines?: string[];
  payload_text?: string;
  normalized_payload?: string;
  changeset_attempt_id?: string;
  stats?: Record<string, unknown>;
};

export function listWorkflowChangesets(workflowKey: string, limit = 50) {
  const params = new URLSearchParams({ limit: String(limit) });
  return fetchJson<ChangesetAttemptSummary[]>(`/api/workflows/${encodeURIComponent(workflowKey)}/changesets?${params.toString()}`);
}

export function getWorkflowChangeset(workflowKey: string, attemptId: string) {
  return fetchJson<ChangesetAttemptDetail>(`/api/workflows/${encodeURIComponent(workflowKey)}/changesets/${encodeURIComponent(attemptId)}`);
}

export function applyWorkflowChangeset(workflowKey: string, body: { git_ref?: string; payload_text: string }) {
  return fetchJson<ApplyChangesetResponse>(`/api/workflows/${encodeURIComponent(workflowKey)}/changesets/apply`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export type ReviewDiffScope = 'staged' | 'unstaged';

export type GitPatchScope = 'staged' | 'unstaged' | 'both';

export type ReviewStatusFileEntry = {
  path: string;
  additions: number;
  deletions: number;
  index_status: string;
  worktree_status: string;
  untracked: boolean;
};

export type ReviewStatusResponse = {
  ok: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: ReviewStatusFileEntry[];
  unstaged: ReviewStatusFileEntry[];
};

export type ReviewDiffResponse = {
  ok: boolean;
  scope: ReviewDiffScope;
  path?: string | null;
  from_ref: string;
  to_ref: string;
  patch: string;
};

export type ReviewDiffSessionResponse = {
  ok: boolean;
  session_id: string;
  scope: ReviewDiffScope;
  from_ref: string;
  to_ref: string;
  files: ReviewDiffManifestFileEntry[];
  file_count: number;
  byte_count: number;
};

export type ReviewDiffSessionWindowResponse = {
  ok: boolean;
  session_id: string;
  path: string;
  start_line: number;
  line_count: number;
  total_lines: number;
  has_more: boolean;
  lines: string[];
};

export type ReviewDiffSessionCloseResponse = {
  ok: boolean;
  session_id: string;
  removed: boolean;
};

export type GitPatchResponse = {
  ok: boolean;
  scope: GitPatchScope;
  from_ref: string;
  to_ref: string;
  base_head: string;
  patch: string;
};

export function getReviewStatus(repoRef: string) {
  return fetchJson<ReviewStatusResponse>('/api/review/status', {
    method: 'POST',
    body: JSON.stringify({ repo_ref: repoRef })
  });
}

export function getReviewDiff(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
  path?: string | null;
  context_lines?: number;
  whole_file?: boolean;
}) {
  return fetchJson<ReviewDiffResponse>('/api/review/diff', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function createReviewDiffSession(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
  context_lines?: number;
  whole_file?: boolean;
}) {
  return fetchJson<ReviewDiffSessionResponse>('/api/review/diff/session', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewDiffSessionWindow(body: {
  session_id: string;
  path: string;
  start_line?: number;
  line_count?: number;
}) {
  return fetchJson<ReviewDiffSessionWindowResponse>('/api/review/diff/session/window', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function createReviewCommitDiffSession(body: {
  repo_ref: string;
  commit: string;
  context_lines?: number;
  whole_file?: boolean;
}) {
  return fetchJson<ReviewDiffSessionResponse>('/api/review/diff/session/commit', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function closeReviewDiffSession(body: {
  session_id: string;
}) {
  return fetchJson<ReviewDiffSessionCloseResponse>('/api/review/diff/session/close', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function generateGitApplyPatch(body: {
  repo_ref: string;
  scope: GitPatchScope;
  paths?: string[] | null;
  context_lines?: number;
}) {
  return fetchJson<GitPatchResponse>('/api/review/git-patch', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export type ReviewDiffManifestFileEntry = {
  path: string;
  additions: number;
  deletions: number;
  index_status: string;
  worktree_status: string;
  untracked: boolean;
};

export type ReviewDiffManifestResponse = {
  ok: boolean;
  scope: ReviewDiffScope;
  from_ref: string;
  to_ref: string;
  files: ReviewDiffManifestFileEntry[];
};

export type ReviewFilePatchResponse = {
  ok: boolean;
  scope: ReviewDiffScope;
  path: string;
  from_ref: string;
  to_ref: string;
  patch: string;
};

export function getReviewDiffManifest(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
}) {
  return fetchJson<ReviewDiffManifestResponse>('/api/review/diff/manifest', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewFilePatch(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
  path: string;
  context_lines?: number;
  whole_file?: boolean;
}) {
  return fetchJson<ReviewFilePatchResponse>('/api/review/diff/file', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export type ReviewCommitFileStat = {
  path: string;
  additions: number;
  deletions: number;
};

export type ReviewCommitSummary = {
  sha: string;
  short_sha: string;
  subject: string;
  author_name: string;
  author_email: string;
  authored_at: string;
  files_changed?: number | null;
  additions?: number | null;
  deletions?: number | null;
  files?: ReviewCommitFileStat[];
};

export type ReviewCommitListResponse = {
  ok: boolean;
  commits: ReviewCommitSummary[];
  next_offset?: number | null;
  next_cursor?: string | null;
  has_more: boolean;
};

export type ReviewCommitReportExtensionBucket = {
  extension: string;
  additions: number;
  deletions: number;
  net: number;
};

export type ReviewCommitReportMonthBucket = {
  month: string;
  additions: number;
  deletions: number;
  net: number;
  files_changed: number;
  commits: number;
  extensions: ReviewCommitReportExtensionBucket[];
  groups?: ReviewCommitReportGroupBucket[];
};

export type ReviewCommitReportGroupBucket = {
  key: string;
  label: string;
  additions: number;
  deletions: number;
  net: number;
};

export type ReviewCommitReportBucket = {
  period: string;
  additions: number;
  deletions: number;
  net: number;
  files_changed: number;
  commits: number;
  groups: ReviewCommitReportGroupBucket[];
};

export type ReviewCommitReportResponse = {
  ok: boolean;
  commits: ReviewCommitSummary[];
  months: ReviewCommitReportMonthBucket[];
  buckets?: ReviewCommitReportBucket[];
  aggregation_window?: string;
  aggregation_days?: number;
  color_by?: string;
  exclude_regex: string[];
  next_offset?: number | null;
  has_more: boolean;
};

export type ReviewCommitAnalyticsResponse = {
  ok: boolean;
  status: 'complete' | 'partial' | string;
  months: ReviewCommitReportMonthBucket[];
  buckets?: ReviewCommitReportBucket[];
  totals: {
    commits: number;
    additions: number;
    deletions: number;
    files_changed: number;
    net: number;
  };
  aggregation_window?: string;
  aggregation_days?: number;
  color_by?: string;
  exclude_regex: string[];
};

export type ReviewCommitRefOption = {
  value: string;
  label: string;
};

export type ReviewCommitOptionsResponse = {
  ok: boolean;
  refs: ReviewCommitRefOption[];
  default_ref: string;
  default_since?: string | null;
};

export type ReviewCommitDiffManifestResponse = {
  ok: boolean;
  commit: string;
  from_ref: string;
  to_ref: string;
  files: ReviewDiffManifestFileEntry[];
};

export type ReviewCommitDiffResponse = {
  ok: boolean;
  commit: string;
  path?: string | null;
  from_ref: string;
  to_ref: string;
  patch: string;
};

export function getReviewCommits(body: {
  repo_ref: string;
  limit?: number;
  offset?: number;
  cursor?: string | null;
  ref_name?: string | null;
  since?: string | null;
  until?: string | null;
  include_paths?: string[] | null;
  exclude_paths?: string[] | null;
  include_extensions?: string[] | null;
  exclude_extensions?: string[] | null;
  include_regex?: string[] | null;
  exclude_regex?: string[] | null;
}) {
  return fetchJson<ReviewCommitListResponse>('/api/review/commits/query', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewCommitReport(body: {
  repo_ref: string;
  limit?: number;
  offset?: number;
  ref_name?: string | null;
  aggregation_window?: string | null;
  aggregation_days?: number | null;
  color_by?: string | null;
  since?: string | null;
  until?: string | null;
  include_paths?: string[] | null;
  exclude_paths?: string[] | null;
  include_extensions?: string[] | null;
  exclude_extensions?: string[] | null;
  include_regex?: string[] | null;
  exclude_regex?: string[] | null;
}) {
  return fetchJson<ReviewCommitReportResponse>('/api/review/commit-dataset', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewCommitAnalytics(body: {
  repo_ref: string;
  ref_name?: string | null;
  aggregation_window?: string | null;
  aggregation_days?: number | null;
  color_by?: string | null;
  since?: string | null;
  until?: string | null;
  include_paths?: string[] | null;
  exclude_paths?: string[] | null;
  include_extensions?: string[] | null;
  exclude_extensions?: string[] | null;
  include_regex?: string[] | null;
  exclude_regex?: string[] | null;
}) {
  return fetchJson<ReviewCommitAnalyticsResponse>('/api/review/commits/analytics', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewCommitOptions(body: { repo_ref: string }) {
  return fetchJson<ReviewCommitOptionsResponse>('/api/review/commit-options', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewCommitDiffManifest(body: {
  repo_ref: string;
  commit: string;
}) {
  return fetchJson<ReviewCommitDiffManifestResponse>('/api/review/commit/diff/manifest', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getReviewCommitDiff(body: {
  repo_ref: string;
  commit: string;
  path?: string | null;
  context_lines?: number;
  whole_file?: boolean;
}) {
  return fetchJson<ReviewCommitDiffResponse>('/api/review/commit/diff', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function stageReviewDiff(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
  path?: string | null;
}) {
  return fetchJson<{ ok: boolean }>('/api/review/stage', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function unstageReviewDiff(body: {
  repo_ref: string;
  scope: ReviewDiffScope;
  path?: string | null;
}) {
  return fetchJson<{ ok: boolean }>('/api/review/unstage', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function discardWorkflowReviewDiff(runId: string, body: {
  scope: ReviewDiffScope;
  path?: string | null;
}) {
  return fetchJson<{ ok: boolean }>(`/api/workflow-runs/${encodeURIComponent(runId)}/review/discard`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export type ReviewCumulativeDiffResponse = {
  ok: boolean;
  files: number;
  additions: number;
  deletions: number;
  from_ref: string;
  to_ref: string;
};

export type WorkflowArchive = {
  version: number;
  run_id: string;
  supervisor_run_id: string;
  work_unit_id: string;
  kind: string;
  archived_at: string;
  archived_reason: string;
  root_repo_path: string;
  baseline: { base_commit: string; base_ref: string; remote_name?: string | null; baseline_commit: string; baseline_tree: string; initial_patch_base64: string };
  final_state: {
    final_tree: string; index_tree: string; original_status: string; final_patch_base64: string; index_patch_base64: string;
    replay_attempt_ids?: string[] | null;
    residual_patch_base64?: string | null;
    unrecorded_attempts?: number;
    summary: { files: number; additions: number; deletions: number; binary_files: number; entries: { path: string; additions: number | null; deletions: number | null }[] };
    usage: { input_tokens: number; output_tokens: number; input_tokens_estimated: boolean; output_tokens_estimated: boolean; input_tokens_incomplete: boolean; output_tokens_incomplete: boolean; invocations: number };
  };
};

export function getWorkflowArchive(runId: string) {
  return fetchJson<WorkflowArchive>(`/api/workflow-runs/${encodeURIComponent(runId)}/archive`);
}

export type WorkflowArchiveReconstruction = {
  ok: boolean;
  supervisor_run_id: string;
  workflow_run_id: string;
  work_unit_id: string;
  workspace_path: string;
  pool_kind: 'manual';
  title: string;
  source_workflow_run_id: string;
  checkpoint: string;
};

export function reconstructWorkflowArchive(runId: string, attemptId?: string, direct = false) {
  const params = new URLSearchParams();
  if (attemptId) params.set('attempt_id', attemptId);
  if (direct) params.set('direct', 'true');
  const query = params.toString();
  return fetchJson<WorkflowArchiveReconstruction>(`/api/workflow-runs/${encodeURIComponent(runId)}/archive/reconstruct${query ? `?${query}` : ''}`, { method: 'POST' });
}

export function getWorkflowCumulativeDiff(runId: string) {
  return fetchJson<ReviewCumulativeDiffResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/review/cumulative-diff`);
}

export function getWorkflowReviewStatus(runId: string) {
  return fetchJson<ReviewStatusResponse>(`/api/workflow-runs/${runId}/review/status`);
}

export function getWorkflowReviewDiff(runId: string, body: {
  scope: ReviewDiffScope;
  path?: string | null;
  context_lines?: number;
  whole_file?: boolean;
}) {
  const params = new URLSearchParams({
    scope: body.scope,
    path: body.path ?? '',
    context_lines: String(body.context_lines ?? ''),
    whole_file: String(Boolean(body.whole_file))
  });
  return fetchJson<ReviewDiffResponse>(`/api/workflow-runs/${runId}/review/diff?${params.toString()}`);
}

export function getWorkflowReviewDiffManifest(runId: string, scope: ReviewDiffScope) {
  const params = new URLSearchParams({ scope });
  return fetchJson<ReviewDiffManifestResponse>(`/api/workflow-runs/${runId}/review/diff/manifest?${params.toString()}`);
}

export function stageWorkflowReviewDiff(runId: string, body: { scope: ReviewDiffScope; path?: string | null }) {
  return fetchJson<{ ok: boolean }>(`/api/workflow-runs/${runId}/review/stage`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function unstageWorkflowReviewDiff(runId: string, body: { scope: ReviewDiffScope; path?: string | null }) {
  return fetchJson<{ ok: boolean }>(`/api/workflow-runs/${runId}/review/unstage`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export function getWorkflowCommits(runId: string, body?: {
  limit?: number;
  offset?: number;
  since?: string | null;
  until?: string | null;
  exclude_regex?: string[] | null;
}) {
  return fetchJson<ReviewCommitListResponse>(`/api/workflow-runs/${runId}/commits`, {
    method: 'POST',
    body: JSON.stringify(body ?? {})
  });
}

export type SapSearchObject = {
  uri: string;
  source_uri?: string | null;
  name: string;
  object_type: string;
  package_name?: string | null;
};

export type SapSearchResponse = {
  ok: boolean;
  package_name: string;
  objects: SapSearchObject[];
  count: number;
};

export type SapManifestResource = {
  id: string;
  path?: string | null;
  uri?: string | null;
  source_uri?: string | null;
  content_type?: string | null;
};

export type SapManifestDocument = {
  path: string;
  contents: string;
  content_type?: string | null;
  resource_id?: string | null;
};

export type SapObjectManifest = {
  schema_version?: number;
  metadata_uri?: string | null;
  object_uri?: string | null;
  object_name?: string | null;
  object_type?: string | null;
  package_name?: string | null;
  resources?: SapManifestResource[];
  documents?: SapManifestDocument[];
};

export type SapExportScanItem = {
  manifest_path: string;
  object_name: string;
  object_type: string;
  package_name?: string | null;
  candidate_count: number;
  resource_paths: string[];
};

export type SapExportScanResponse = {
  ok: boolean;
  manifests: SapExportScanItem[];
  count: number;
};

export function sapSearchObjects(runId: string, packageName: string, includeSubpackages: boolean) {
  return fetchJson<SapSearchResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/integrations/sap/tools`, {
    method: 'POST',
    body: JSON.stringify({
      tool: 'list_objects',
      arguments: {
        package: packageName,
        recursive: includeSubpackages
      }
    })
  });
}

export function sapScanExportCandidates(runId: string) {
  return fetchJson<SapExportScanResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/sap/export-scan`, {
    method: 'POST',
    body: JSON.stringify({})
  });
}

export type WorkflowImpact = {
  run_id: string;
  user_inputs: number;
  inference_outputs: number;
  input_tokens: number;
  output_tokens: number;
  stage_executions: number;
  completed_stages: number;
  failed_stages: number;
  capability_activations: number;
  changeset_attempts: number;
  changeset_applied: number;
  files_changed: number;
  files_created: number;
  files_modified: number;
  files_deleted: number;
  files_moved: number;
  file_paths: string[];
  lines_added: number | null;
  lines_removed: number | null;
};

export function getWorkflowImpact(runId: string) {
  return fetchJson<WorkflowImpact>(`/api/workflow-runs/${encodeURIComponent(runId)}/impact`);
}
export type ImpactEffect = { attempt_id: string; step_id: string | null; attempt_status: string; created_at: string; action: string; status: string; path_before: string | null; path_after: string | null; operation: { op?: string; action?: string; match?: { text?: string }; replacement?: string; text?: string; changes?: Array<{ action?: string; match?: { text?: string }; replacement?: string; text?: string }>; contents?: string; from?: string; to?: string }; error: string | null };
export type ImpactInferenceAccounting = {
  reported_usage: {
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number | null;
    reasoning_output_tokens: number | null;
  } | null;
  theoretical_usage: {
    input_tokens: number;
    output_tokens: number;
    tokenizer: 'o200k_base';
    input_scope: 'submitted_content' | 'full_known_context';
  } | null;
  costs: Array<{
    source: {
      kind: 'provider_reported' | 'calculated';
      provider?: string;
      pricing?: {
        provider: string;
        model: string;
        version: string;
        effective_from?: string | null;
      };
      usage_source?: 'reported' | 'theoretical';
    };
    amount: {
      amount: string;
      currency: string;
    };
  }>;
};

export type ImpactInvocation = { id: string; session_id: string; step_id: string; stage_type: string; provider: string; model: string; transport: string; status: string; error: string | null; created_at: string; completed_at: string | null; input_tokens: number | null; output_tokens: number | null; cached_tokens: number | null; cost: number | null; currency: string | null; metadata: unknown; accounting: ImpactInferenceAccounting | null };
export type ImpactAttempt = { id: string; step_id: string | null; status: string; total_ops: number; applied_ops: number; failed_ops: number; skipped_ops: number; total_actions: number; applied_actions: number; failed_actions: number; created_at: string };
export type ImpactDetail = { effects: ImpactEffect[]; inference: ImpactInvocation[]; attempts: ImpactAttempt[] };
export async function getImpactDetail(runId: string): Promise<ImpactDetail> {
  const path = `/api/workflow-runs/${encodeURIComponent(runId)}/impact/detail`;
  const response = await fetch(path, {
    headers: { Accept: 'application/json' },
    cache: 'no-store'
  });
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Impact detail request failed (${response.status}) at ${response.url || path}: ${body.startsWith('<') ? 'Server returned HTML instead of API data.' : body.slice(0, 300)}`);
  }
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error(`Impact detail endpoint returned ${contentType || 'an unknown content type'} instead of JSON. Request: ${response.url || path}. Verify the running Rust API includes /impact/detail and that the frontend API proxy targets it.`);
  }
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Impact detail API returned an invalid response object.');
  }
  const value = result as Record<string, unknown>;
  if (!Array.isArray(value.effects) || !Array.isArray(value.inference)) {
    throw new Error('Impact detail API response is missing effects or inference arrays.');
  }
  return result as ImpactDetail;
}

export type ImpactEvent = {
  id: string;
  sequence_no: number;
  step_id: string | null;
  stage_execution_id: string | null;
  capability_invocation_id: string | null;
  parent_invocation_id: string | null;
  is_header_event: boolean;
  level: string;
  kind: string;
  message: string;
  payload: unknown;
  created_at: string;
};

export type ImpactInferenceRecord = {
  id: string;
  inference_session_id: string;
  step_id: string;
  stage_type: string;
  capability_invocation_id: string | null;
  provider: string;
  model: string;
  transport: string;
  status: string;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
  inputs: Array<{ sequence_no: number; input_type: string; input_origin: string; input_source: string; label: string; content: string }>;
  response_text: string | null;
  response_payload: unknown;
  provider_metadata: unknown;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_input_tokens: number | null;
  cost_amount: number | null;
  cost_currency: string | null;
  accounting: ImpactInferenceAccounting | null;
};

export type ImpactEventsResponse = { events: ImpactEvent[]; has_more: boolean; next_cursor: number | null };
export type ImpactInferenceResponse = { invocations: ImpactInferenceRecord[]; has_more: boolean };

export function getImpactEvents(runId: string, filters: { after?: number; before?: number; from?: string; to?: string; step_id?: string; stage_execution_id?: string; capability_invocation_id?: string; kind?: string; level?: string; search?: string; limit?: number } = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') query.set(key, String(value));
  return fetchJson<ImpactEventsResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/impact/events?${query}`);
}

export function getImpactInference(runId: string, filters: { invocation_id?: string; step_id?: string; capability_invocation_id?: string; from?: string; to?: string; before?: string; before_id?: string; limit?: number } = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') query.set(key, String(value));
  return fetchJson<ImpactInferenceResponse>(`/api/workflow-runs/${encodeURIComponent(runId)}/impact/inference?${query}`);
}




