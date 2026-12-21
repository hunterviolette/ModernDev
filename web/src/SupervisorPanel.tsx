import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  JsonInput,
  HoverCard,
  Loader,
  Modal,
  MultiSelect,
  NumberInput,
  Paper,
  ScrollArea,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { listTemplates, type RuntimeEventEnvelope, type SupervisorEventEnvelope, type WorkflowTemplate } from './api';
import { PlannerModal } from './PlannerModal';
import { createPlanner, deletePlanner as deletePlannerApi, listPlanners, type PlannerWorkspace } from './planner_api';
import { createSupervisorRun, deleteSupervisorRun, getSupervisorProjection, getPendingSupervisorActions, getSupervisorActionStateVersion, getSupervisorQueue, getWorkflowEventHistory, listSupervisorRuns, openSupervisorHydrationStream, runSupervisorAction, subscribeSupervisorActionState, type SupervisorProjectionResponse, type SupervisorProjection, type SupervisorWorkUnitProjection, type PendingSupervisorAction, type SupervisorListItem, type SupervisorQueuedFeature, type SupervisorQueueProjection, type WorkflowEventHistoryItem, type WorkflowEventHistoryQuery } from './supervisor_api';
import { executionTone as tone, runtimeEventExecutionStatus, subscribeRuntimeEventBus } from './runtime_events';
import { AppHeader, AppHeaderAction, AppSurface, type AppHeaderView } from './AppHeader';
import { SupervisorImpactPanel } from './SupervisorImpactPanel';

type SupervisorPanelProps = {
  navigate?: (path: string) => void;
  onOpenPlanner?: (supervisor: SupervisorProjection, options?: OpenPlannerOptions) => void;
};

type OpenPlannerOptions = {
  createFeature?: boolean;
  selectFeature?: boolean;
  refinementTemplateId?: string | null;
};

type TemplateOption = { value: string; label: string };

function usePendingSupervisorActions(supervisorId: string): PendingSupervisorAction[] {
  useSyncExternalStore(
    subscribeSupervisorActionState,
    getSupervisorActionStateVersion,
    getSupervisorActionStateVersion
  );
  return getPendingSupervisorActions(supervisorId);
}

function pendingSupervisorActionLabel(pending: PendingSupervisorAction): string {

  switch (pending.action) {
    case 'create_work_unit':
      return pending.request.action === 'create_work_unit' && pending.request.pool_kind === 'manual'
        ? 'Creating manual workflow'
        : 'Creating workflow';
    case 'delete_work_unit':
      return 'Deleting workflow';
    case 'archive_work_unit':
      return 'Archiving workflow';
    case 'regenerate_work_unit':
      return 'Regenerating workflow';
    case 'start_work_unit':
      return 'Starting workflow';
    case 'pause_work_unit':
      return 'Pausing workflow';
    case 'stage_work_unit':
      return pending.request.action === 'stage_work_unit' && pending.request.staged === false
        ? 'Removing from integration'
        : 'Adding to integration';
    case 'update_supervisor_config':
      return 'Saving supervisor settings';
    case 'select_planner':
      return 'Changing planner';
    case 'enqueue_feature':
      return 'Queuing feature';
    case 'dequeue_feature':
      return 'Unqueuing feature';
    case 'reorder_feature_pool':
      return 'Reordering feature queue';
    case 'reorder_integration_inputs':
      return 'Reordering integration inputs';
    case 'refine_feature':
      return 'Starting refinement';
    case 'pause_feature_pool':
      return 'Pausing feature pool';
    case 'resume_feature_pool':
      return 'Resuming feature pool';
    case 'skip_integration_input':
      return 'Skipping integration input';
    case 'unskip_integration_input':
      return 'Restoring integration input';
    case 'apply_integration':
      return 'Applying integration';
    case 'cancel':
      return 'Pausing integration';
  }
}

function pendingSupervisorActionTone(pending: PendingSupervisorAction): string {
  switch (pending.action) {
    case 'delete_work_unit':
      return 'red';
    case 'create_work_unit':
    case 'regenerate_work_unit':
      return 'yellow';
    default:
      return 'blue';
  }
}

function pendingActionTargetsWorkUnit(pending: PendingSupervisorAction, unit: SupervisorWorkUnitProjection): boolean {
  if (pending.work_unit_id === unit.id) return true;
  return pending.action === 'cancel' && workflowType(unit) === 'integration';
}


type SupervisorPoolConfig = {
  template_id?: string | null;
  mode?: string | null;
  concurrency?: number | null;
};

type SupervisorConfig = {
  pools?: Record<string, SupervisorPoolConfig>;
  execution_event_limit?: number;
};

type StageProjection = {
  key: string;
  label: string;
  state: 'complete' | 'active' | 'waiting' | 'failed' | 'up_next' | 'future' | 'draft';
  message?: string;
};

type CapabilityProjection = {
  id: string;
  label: string;
  state: string;
  message: string;
  created_at?: string;
  duration_ms?: number;
  step_id?: string | null;
  stage_execution_id?: string | null;
  capability_invocation_id?: string | null;
};

type EventHistoryAnchor = {
  title: string;
  runId: string;
  stage?: string | null;
  capability?: string | null;
  stageExecutionId?: string | null;
  capabilityInvocationId?: string | null;
};

type WorkflowCardHistoryHydration = {
  capabilities: CapabilityProjection[];
  stages: Record<string, unknown>[];
};

const STAGE_LABELS: Record<string, string> = {
  design: 'Design',
  code: 'Code',
  compile: 'Compile',
  review: 'Review',
  merge: 'Merge',
  merge_patches: 'Merge patches',
  integration: 'Integration',
};

const WORK_POOL_GROUPS = [
  {
    key: 'refine',
    title: 'Refine pool',
    description: 'Feature-definition and planning refinement work.',
    empty: 'No refine work is currently active.',
  },
  {
    key: 'feature',
    title: 'Feature pool',
    description: 'Queued and active feature implementation work.',
    empty: 'No feature work is currently active.',
  },
  {
    key: 'manual',
    title: 'Manual pool',
    description: 'Operator-created workflow work.',
    empty: 'No manual work is currently active.',
  },
];

function workflowTemplateOptions(templates: WorkflowTemplate[]): TemplateOption[] {
  return templates.map((template) => ({ value: template.id, label: template.name }));
}

function supervisorConfig(supervisor: SupervisorProjection): SupervisorConfig {
  const pools = supervisor.context?.pools;
  const executionEventLimit = supervisor.context?.execution_event_limit;
  return {
    pools: pools && typeof pools === 'object' && !Array.isArray(pools) ? pools as Record<string, SupervisorPoolConfig> : {},
    execution_event_limit: typeof executionEventLimit === 'number' ? executionEventLimit : undefined,
  };
}

function supervisorExecutionEventLimit(supervisor: SupervisorProjection): number {
  const value = supervisorConfig(supervisor).execution_event_limit;
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(10, Math.min(1000, Math.floor(value)))
    : 100;
}

function poolSetting(supervisor: SupervisorProjection, groupKey: string): SupervisorPoolConfig {
  return supervisorConfig(supervisor).pools?.[groupKey] ?? {};
}

function nextSupervisorConfig(supervisor: SupervisorProjection, groupKey: string, patch: SupervisorPoolConfig): SupervisorConfig {
  const current = supervisorConfig(supervisor);
  return {
    ...current,
    pools: {
      ...(current.pools ?? {}),
      [groupKey]: {
        ...(current.pools?.[groupKey] ?? {}),
        ...patch,
      },
    },
  };
}

const FEATURE_MODE_OPTIONS = [
  { value: 'series', label: 'Series' },
  { value: 'parallel', label: 'Parallel' },
];

const INTEGRATION_MODE_OPTIONS = [
  { value: 'manual', label: 'Manual start after development' },
  { value: 'auto', label: 'Auto-run after development' },
];

function normalize(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function titleCase(value: string | null | undefined): string {
  return (value ?? 'unknown')
    .split(/[_\s-]+/g)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(' ');
}

function compactPath(value?: string | null): string {
  if (!value) return '—';
  const normalizedPath = value.replace(/\\/g, '/');
  const parts = normalizedPath.split('/').filter(Boolean);
  if (parts.length <= 4) return normalizedPath;
  return `…/${parts.slice(-4).join('/')}`;
}

function workflowHref(workflowRunId: string): string {
  return `/workflows/${encodeURIComponent(workflowRunId)}`;
}

function supervisorHref(supervisorId: string): string {
  return `/supervisors/${encodeURIComponent(supervisorId)}`;
}


function telemetryArray(unit: SupervisorWorkUnitProjection, key: string): Array<Record<string, unknown>> {
  const value = unit.telemetry?.[key];
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

function textField(item: Record<string, unknown>, key: string): string {
  const value = item[key];
  return typeof value === 'string' && value.trim() ? value : '';
}

function numberField(item: Record<string, unknown>, key: string): number | undefined {
  const value = item[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function relativeExecutionTime(value?: string): string {
  if (!value) return '';

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';

  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));

  if (elapsedSeconds < 60) {
    return `${elapsedSeconds} second${elapsedSeconds === 1 ? '' : 's'} ago`;
  }

  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) {
    return `${elapsedMinutes} minute${elapsedMinutes === 1 ? '' : 's'} ago`;
  }

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 72) {
    return `${elapsedHours} hour${elapsedHours === 1 ? '' : 's'} ago`;
  }

  const elapsedDays = Math.floor(elapsedHours / 24);
  return `${elapsedDays} day${elapsedDays === 1 ? '' : 's'} ago`;
}

function executionDuration(durationMs?: number): string {
  if (durationMs === undefined || durationMs < 0) return '';

  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return remainingSeconds > 0
      ? `${totalMinutes}m ${remainingSeconds}s`
      : `${totalMinutes}m`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  return remainingMinutes > 0
    ? `${hours}h ${remainingMinutes}m`
    : `${hours}h`;
}

function telemetryString(unit: SupervisorWorkUnitProjection, key: string): string {
  const value = unit.telemetry?.[key];
  return typeof value === 'string' && value.trim() ? value : '';
}

function currentStepId(unit: SupervisorWorkUnitProjection): string | null {
  const value = unit.telemetry?.current_step_id;
  return typeof value === 'string' && value.trim() ? value : null;
}

function workflowTelemetryHydrating(unit: SupervisorWorkUnitProjection): boolean {
  return unit.telemetry?.hydrating === true;
}

function stageKeyFromText(value: string): string {
  const normalized = normalize(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '')
    .replace(/[-_]+$/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || 'stage';
}

function stageExecutionDisplayName(stepId: string): string {
  const key = stageKeyFromText(stepId);
  return STAGE_LABELS[key] ?? titleCase(key);
}


function buildStageProjection(unit: SupervisorWorkUnitProjection): StageProjection[] {
  const templateStages = telemetryArray(unit, 'stage_template');
  const recentStages = telemetryArray(unit, 'recent_stage_executions');
  const activeStep = currentStepId(unit);
  const templateKeys = templateStages.map((stage, index) => textField(stage, 'key') || stageKeyFromText(textField(stage, 'step_id') || textField(stage, 'step_type') || textField(stage, 'label') || `stage_${index + 1}`));
  const labelByKey = new Map<string, string>();
  templateStages.forEach((stage, index) => {
    const key = templateKeys[index];
    if (key) labelByKey.set(key, textField(stage, 'label') || STAGE_LABELS[key] || titleCase(key));
  });
  const observedFromHistory = recentStages.map((stage) => stageKeyFromText(textField(stage, 'step_id'))).filter(Boolean);
  if (templateKeys.length === 0) {
    if (!unit.workflow_run_id && ['pending', 'materializing'].includes(workflowMaterializationState(unit))) {
      return [];
    }

    const error = textField(unit.telemetry, 'stage_template_error') || 'Workflow template stages are unavailable; Supervisor cannot render stage rails.';
    return [{
      key: 'template_error',
      label: 'Template error',
      state: 'failed',
      message: error,
    }];
  }

  const baseStageOrder = templateKeys;
  const observedKeys = new Set(baseStageOrder);

  for (const stage of recentStages) {
    const stepId = textField(stage, 'step_id');
    if (stepId) observedKeys.add(stageKeyFromText(stepId));
  }
  if (activeStep) observedKeys.add(stageKeyFromText(activeStep));
  if (activeStep && !baseStageOrder.includes(stageKeyFromText(activeStep))) observedKeys.add(stageKeyFromText(activeStep));

  const ordered = [...baseStageOrder, ...[...observedKeys].filter((key) => !baseStageOrder.includes(key))];
  const activeKey = activeStep ? stageKeyFromText(activeStep) : null;
  const activeIndex = activeKey ? ordered.indexOf(activeKey) : -1;
  const waiting = unit.state === 'waiting';

  const latestStageByKey = new Map<string, Record<string, unknown>>();
  for (const stage of recentStages) {
    const stepId = textField(stage, 'step_id');
    if (!stepId) continue;
    const key = stageKeyFromText(stepId);
    if (!latestStageByKey.has(key)) {
      latestStageByKey.set(key, stage);
    }
  }

  return ordered.map((key, index) => {
    const matching = latestStageByKey.get(key);
    const status = normalize(matching ? textField(matching, 'status') : '');
    let state: StageProjection['state'] = 'future';

    if (activeKey === key) state = waiting ? 'waiting' : 'active';
    else if (status === 'success' || status === 'complete' || status === 'completed') state = 'complete';
    else if (status === 'failed' || status === 'error' || status === 'cancelled') state = 'failed';
    else if (status === 'running' || status === 'active') state = 'active';
    else if (status === 'waiting' || status === 'waiting_user' || status === 'paused') state = 'waiting';
    else if (activeIndex >= 0 && index < activeIndex) state = 'complete';
    else if (activeIndex >= 0 && index === activeIndex + 1) state = 'up_next';

    return {
      key,
      label: labelByKey.get(key) ?? STAGE_LABELS[key] ?? titleCase(key),
      state,
      message: matching ? textField(matching, 'message') : undefined,
    };
  });
}

function buildCapabilityProjection(unit: SupervisorWorkUnitProjection): CapabilityProjection[] {
  const terminalRank: Record<string, number> = {
    failed: 6,
    success: 5,
    complete: 5,
    completed: 5,
    waiting_user: 4,
    waiting: 4,
    running: 3,
    active: 3,
    event: 1,
  };

  const byInvocation = new Map<string, CapabilityProjection>();

  const recentCapabilities = telemetryArray(unit, 'recent_capability_executions');
  const capabilityEvents = recentCapabilities.length > 0
    ? recentCapabilities
    : telemetryArray(unit, 'current_stage_recent_capabilities');

  capabilityEvents.forEach((capability, index) => {
    const id = textField(capability, 'capability_invocation_id') || `${unit.id}-capability-${index}`;
    const nextState = textField(capability, 'status') || 'event';
    const existing = byInvocation.get(id);
    const existingRank = terminalRank[normalize(existing?.state)] ?? 0;
    const nextRank = terminalRank[normalize(nextState)] ?? 0;
    if (existing && existingRank > nextRank) return;

    byInvocation.set(id, {
      id,
      label: titleCase(textField(capability, 'capability') || existing?.label || 'capability'),
      state: nextState,
      message: textField(capability, 'message') || existing?.message || 'No message',
      created_at: textField(capability, 'created_at') || existing?.created_at,
      duration_ms: numberField(capability, 'duration_ms') ?? existing?.duration_ms,
      step_id: textField(capability, 'step_id') || existing?.step_id || currentStepId(unit),
      stage_execution_id: textField(capability, 'stage_execution_id') || existing?.stage_execution_id || null,
      capability_invocation_id: textField(capability, 'capability_invocation_id') || existing?.capability_invocation_id || null,
    });
  });

  return [...byInvocation.values()];
}

function StageRail(props: { stages: StageProjection[] }) {
  const { stages } = props;
  return (
    <Group gap={0} align="stretch" wrap="nowrap" style={{ overflowX: 'auto', paddingBottom: 4 }}>
      {stages.map((stage, index) => (
        <Group key={stage.key} gap={0} align="center" wrap="nowrap" style={{ flex: '0 0 auto' }}>
          <Tooltip label={stage.message || titleCase(stage.state)} disabled={!stage.message}>
            <Paper
              withBorder
              radius="lg"
              p="sm"
              style={{
                minWidth: 116,
                borderColor: `var(--mantine-color-${tone(stage.state)}-5)`,
                background:
                  stage.state === 'active'
                    ? 'linear-gradient(135deg, rgba(34, 184, 207, 0.24), rgba(28, 126, 214, 0.18))'
                    : stage.state === 'complete'
                      ? 'linear-gradient(135deg, rgba(47, 158, 68, 0.2), rgba(47, 158, 68, 0.08))'
                      : stage.state === 'failed'
                        ? 'linear-gradient(135deg, rgba(250, 82, 82, 0.22), rgba(250, 82, 82, 0.08))'
                        : stage.state === 'waiting'
                          ? 'linear-gradient(135deg, rgba(250, 176, 5, 0.24), rgba(250, 176, 5, 0.08))'
                          : undefined,
              }}
            >
              <Stack gap={4}>
                <Group justify="space-between" gap="xs">
                  <Badge size="sm" color={tone(stage.state)}>{index + 1}</Badge>
                  <Badge size="xs" color={tone(stage.state)} variant="light">{titleCase(stage.state)}</Badge>
                </Group>
                <Text fw={800} size="sm">{stage.label}</Text>
              </Stack>
            </Paper>
          </Tooltip>
          {index < stages.length - 1 ? (
            <Box
              style={{
                width: 28,
                height: 2,
                background: `linear-gradient(90deg, var(--mantine-color-${tone(stage.state)}-5), var(--mantine-color-gray-6))`,
              }}
            />
          ) : null}
        </Group>
      ))}
    </Group>
  );
}

function historyItemCapabilityLabel(item: WorkflowEventHistoryItem): string {
  const payload = item.payload ?? {};
  const raw = typeof payload.capability === 'string'
    ? payload.capability
    : typeof payload.capability_key === 'string'
      ? payload.capability_key
      : item.capability_invocation_id || '';
  return raw ? titleCase(raw) : '';
}

function eventPayloadText(item: WorkflowEventHistoryItem): string {
  try {
    return JSON.stringify(item.payload ?? {}, null, 2);
  } catch {
    return '{}';
  }
}

function EventHistoryModal(props: { anchor: EventHistoryAnchor | null; onClose: () => void }) {
  const [items, setItems] = useState<WorkflowEventHistoryItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<WorkflowEventHistoryItem | null>(null);
  const [stageFilter, setStageFilter] = useState('');
  const [capabilityFilter, setCapabilityFilter] = useState('');
  const [startFilter, setStartFilter] = useState('');
  const [endFilter, setEndFilter] = useState('');

  const baseQuery = useMemo<WorkflowEventHistoryQuery>(() => ({
    limit: 120,
    stage: stageFilter || props.anchor?.stage || null,
    capability: capabilityFilter || props.anchor?.capability || null,
    stage_execution_id: props.anchor?.stageExecutionId || null,
    capability_invocation_id: props.anchor?.capabilityInvocationId || null,
    start: startFilter || null,
    end: endFilter || null,
  }), [props.anchor, stageFilter, capabilityFilter, startFilter, endFilter]);

  async function loadInitial() {
    if (!props.anchor) return;
    setLoading(true);
    try {
      const response = await getWorkflowEventHistory(props.anchor.runId, baseQuery);
      setItems(response.items);
      setCursor(response.next_before_sequence ?? null);
      setHasMore(response.has_more);
      setSelected(response.items[response.items.length - 1] ?? null);
    } finally {
      setLoading(false);
    }
  }

  async function loadOlder() {
    if (!props.anchor || !hasMore || loading || cursor === null) return;
    setLoading(true);
    try {
      const response = await getWorkflowEventHistory(props.anchor.runId, { ...baseQuery, before_sequence: cursor });
      setItems((current) => [...response.items, ...current]);
      setCursor(response.next_before_sequence ?? null);
      setHasMore(response.has_more);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!props.anchor) return;
    void loadInitial();
  }, [props.anchor, baseQuery]);

  useEffect(() => {
    if (!props.anchor) return;

    const anchor = props.anchor;
    const unsubscribe = subscribeRuntimeEventBus({
      onEvent: (incoming) => {
        const item = incoming.event;
        if (item.run_id !== anchor.runId) return;
        if (baseQuery.stage && item.step_id !== baseQuery.stage) return;
        if (baseQuery.stage_execution_id && item.stage_execution_id !== baseQuery.stage_execution_id) return;
        if (baseQuery.capability_invocation_id && item.capability_invocation_id !== baseQuery.capability_invocation_id) return;

        const capability = typeof item.payload?.capability === 'string'
          ? item.payload.capability
          : typeof item.payload?.capability_key === 'string'
            ? item.payload.capability_key
            : null;
        if (baseQuery.capability && capability !== baseQuery.capability) return;

        const createdAt = Date.parse(item.created_at);
        const start = baseQuery.start ? Date.parse(baseQuery.start) : Number.NaN;
        const end = baseQuery.end ? Date.parse(baseQuery.end) : Number.NaN;
        if (!Number.isNaN(start) && createdAt < start) return;
        if (!Number.isNaN(end) && createdAt > end) return;

        setItems((current) => current.some((existing) => existing.id === item.id)
          ? current
          : [...current, item]);
      }
    });

    return unsubscribe;
  }, [props.anchor, baseQuery]);

  const grouped = useMemo(() => {
    const groups = new Map<string, WorkflowEventHistoryItem[]>();
    for (const item of items) {
      const key = `${item.step_id || 'workflow'}::${item.stage_execution_id || 'run'}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    return [...groups.entries()].map(([key, events]) => ({ key, events }));
  }, [items]);

  return (
    <Modal opened={Boolean(props.anchor)} onClose={props.onClose} title={props.anchor?.title ?? 'Event history'} size="90vw" centered>
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, md: 4 }} spacing="xs">
          <TextInput label="Start" placeholder="2026-07-03T00:00:00Z" value={startFilter} onChange={(event) => setStartFilter(event.currentTarget.value)} />
          <TextInput label="End" placeholder="2026-07-03T23:59:59Z" value={endFilter} onChange={(event) => setEndFilter(event.currentTarget.value)} />
          <TextInput label="Stage" placeholder="code" value={stageFilter} onChange={(event) => setStageFilter(event.currentTarget.value)} />
          <TextInput label="Capability" placeholder="changeset" value={capabilityFilter} onChange={(event) => setCapabilityFilter(event.currentTarget.value)} />
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, xl: 2 }} spacing="sm">
          <ScrollArea h={520} onScrollPositionChange={({ y }) => { if (y < 32) void loadOlder(); }}>
            <Stack gap="xs" pr="xs">
              {loading ? <Loader size="sm" /> : null}
              {grouped.map((group) => {
                const first = group.events[0];
                return (
                  <Paper key={group.key} withBorder radius="md" p="sm" style={{ background: 'rgba(255,255,255,0.025)' }}>
                    <Stack gap="xs">
                      <Group gap="xs" wrap="nowrap">
                        <Badge color={tone(first.level)} size="sm">{titleCase(first.step_id || 'workflow')}</Badge>
                        <Text fw={800} size="sm" truncate>{first.stage_execution_id || 'workflow events'}</Text>
                      </Group>
                      {group.events.map((item) => {
                        const capabilityLabel = historyItemCapabilityLabel(item);
                        return (
                          <Paper
                            key={item.id}
                            withBorder
                            radius="sm"
                            p="xs"
                            onClick={() => setSelected(item)}
                            style={{
                              cursor: 'pointer',
                              marginLeft: item.capability_invocation_id ? 28 : 0,
                              borderColor: selected?.id === item.id ? `var(--mantine-color-${tone(item.level)}-5)` : undefined,
                              background: selected?.id === item.id ? 'rgba(34,184,207,0.08)' : 'rgba(255,255,255,0.018)',
                            }}
                          >
                            <Group justify="space-between" gap="xs" wrap="nowrap">
                              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                                <Badge color={tone(item.level)} size="xs">{titleCase(item.level)}</Badge>
                                {capabilityLabel ? <Badge color="gray" variant="light" size="xs">{capabilityLabel}</Badge> : null}
                                <Text fw={700} size="sm" truncate>{titleCase(item.kind)}</Text>
                              </Group>
                              <Text size="xs" c="dimmed" style={{ flex: '0 0 auto' }}>{new Date(item.created_at).toLocaleTimeString()}</Text>
                            </Group>
                            <Text size="xs" c="dimmed" lineClamp={2} mt={3}>{item.message}</Text>
                          </Paper>
                        );
                      })}
                    </Stack>
                  </Paper>
                );
              })}
            </Stack>
          </ScrollArea>
          <JsonInput label="Event payload" value={selected ? eventPayloadText(selected) : '{}'} autosize minRows={22} maxRows={22} readOnly />
        </SimpleGrid>
      </Stack>
    </Modal>
  );
}

function executionStatusFromEvent(item: WorkflowEventHistoryItem): string {
  if (item.level === 'error') return 'failed';
  if (item.kind.endsWith('_failed')) return 'failed';
  if (item.kind.endsWith('_completed') || item.kind === 'stage_executed') return 'success';
  if (item.kind.includes('waiting')) return 'waiting';
  return item.level || 'event';
}

function deriveWorkflowCardHistoryHydration(unit: SupervisorWorkUnitProjection, items: WorkflowEventHistoryItem[]): WorkflowCardHistoryHydration {
  const capabilityByKey = new Map<string, CapabilityProjection>();
  const stageByKey = new Map<string, Record<string, unknown>>();

  for (const item of [...items].reverse()) {
    if (item.capability_invocation_id) {
      const label = historyItemCapabilityLabel(item) || 'Capability';
      capabilityByKey.set(item.capability_invocation_id, {
        id: item.capability_invocation_id,
        label,
        state: executionStatusFromEvent(item),
        message: item.message || titleCase(item.kind),
        created_at: item.created_at,
        duration_ms:
          numberField(item.payload ?? {}, 'duration_ms')
          ?? numberField(item.payload ?? {}, 'elapsed_ms'),
        step_id: item.step_id || currentStepId(unit),
        stage_execution_id: item.stage_execution_id || null,
        capability_invocation_id: item.capability_invocation_id,
      });
      continue;
    }

    if (item.stage_execution_id || item.step_id) {
      const key = item.stage_execution_id || `${item.step_id || 'workflow'}-${item.sequence_no}`;
      stageByKey.set(key, {
        id: item.id,
        status: executionStatusFromEvent(item),
        step_id: item.step_id || currentStepId(unit) || 'workflow',
        stage_execution_id: item.stage_execution_id || null,
        message: item.message || titleCase(item.kind),
        created_at: item.created_at,
      });
    }
  }

  return {
    capabilities: [...capabilityByKey.values()],
    stages: [...stageByKey.values()],
  };
}

type ExecutionEventRowItem = {
  id: string;
  label: string;
  status: string;
  message?: string;
  createdAt?: string;
  durationMs?: number;
};

function ExecutionEventRow(props: {
  item: ExecutionEventRowItem;
  onClick?: () => void;
}) {
  const { item } = props;
  const statusTone = tone(item.status);
  const relativeTime = relativeExecutionTime(item.createdAt);
  const duration = executionDuration(item.durationMs);
  const timing = [duration, relativeTime].filter(Boolean).join(' · ');
  const exactTime = item.createdAt && Number.isFinite(Date.parse(item.createdAt))
    ? new Date(item.createdAt).toLocaleString()
    : '';

  const messageText = (
    <Text
      size="10px"
      c="dimmed"
      truncate
      style={{ flex: '1 1 auto', minWidth: 0 }}
    >
      {item.message}
    </Text>
  );

  return (
    <Group
      gap={8}
      wrap="nowrap"
      px={8}
      py={3}
      onClick={props.onClick}
      style={{
        minHeight: 24,
        cursor: props.onClick ? 'pointer' : undefined,
        border: `1px solid var(--mantine-color-${statusTone}-7)`,
        borderRadius: 'var(--mantine-radius-sm)',
        background: `var(--mantine-color-${statusTone}-light)`,
      }}
    >
      <Text
        fw={600}
        size="xs"
        truncate
        style={{ flex: '0 1 120px', minWidth: 64, maxWidth: 140 }}
      >
        {item.label}
      </Text>

      {item.message ? (
        <Tooltip
          label={(
            <Stack gap={4}>
              <Text size="xs" style={{ whiteSpace: 'normal' }}>
                {item.message}
              </Text>
              {duration ? (
                <Text size="10px" c="dimmed">
                  Duration: {duration}
                </Text>
              ) : null}
              {exactTime ? (
                <Text size="10px" c="dimmed">
                  Recorded: {exactTime}
                </Text>
              ) : null}
            </Stack>
          )}
          position="bottom-start"
          multiline
          maw={360}
          withArrow
          openDelay={350}
        >
          {messageText}
        </Tooltip>
      ) : (
        <Box style={{ flex: '1 1 auto', minWidth: 0 }} />
      )}

      {timing ? (
        <Text
          size="10px"
          c="dimmed"
          truncate
          style={{ flex: '0 0 auto', whiteSpace: 'nowrap', maxWidth: '42%' }}
        >
          {timing}
        </Text>
      ) : null}
    </Group>
  );
}

function CapabilityStrip(props: { capabilities: CapabilityProjection[]; onOpenHistory?: (capability: CapabilityProjection) => void }) {
  const { capabilities } = props;
  if (capabilities.length === 0) {
    return <Text size="sm" c="dimmed">No capability executions yet.</Text>;
  }

  let previousStageExecutionId: string | null | undefined;

  return (
    <Stack gap={4}>
      {capabilities.map((capability) => {
        const stageExecutionId = capability.stage_execution_id || capability.step_id || null;
        const stageChanged = previousStageExecutionId !== undefined
          && previousStageExecutionId !== stageExecutionId;
        previousStageExecutionId = stageExecutionId;

        return (
          <Box key={capability.id}>
            {stageChanged ? (
              <Group gap={6} my={2} wrap="nowrap">
                <Text
                  size="9px"
                  fw={700}
                  c="dimmed"
                  tt="uppercase"
                  style={{ flex: '0 0 auto', lineHeight: 1 }}
                >
                  {capability.step_id
                    ? stageExecutionDisplayName(capability.step_id)
                    : 'Stage'}
                </Text>
                <Box
                  style={{
                    height: 1,
                    flex: '1 1 auto',
                    background: 'var(--mantine-color-dark-4)',
                  }}
                />
              </Group>
            ) : null}
            <ExecutionEventRow
              item={{
                id: capability.id,
                label: capability.label,
                status: capability.state,
                message: capability.message,
                createdAt: capability.created_at,
                durationMs: capability.duration_ms,
              }}
              onClick={props.onOpenHistory
                ? () => props.onOpenHistory?.(capability)
                : undefined}
            />
          </Box>
        );
      })}
    </Stack>
  );
}

function RecentStageStrip(props: { unit: SupervisorWorkUnitProjection; fallbackStages?: Record<string, unknown>[]; onOpenHistory?: (stage: Record<string, unknown>) => void }) {
  const nativeStages = telemetryArray(props.unit, 'recent_stage_executions');
  const sourceStages = nativeStages.length > 0 ? nativeStages : props.fallbackStages ?? [];
  const stages = sourceStages
    .map((stage, index) => ({ stage, index }))
    .sort((a, b) => {
      const aStartedAt = textField(a.stage, 'started_at') || textField(a.stage, 'created_at');
      const bStartedAt = textField(b.stage, 'started_at') || textField(b.stage, 'created_at');
      const aTime = Date.parse(aStartedAt);
      const bTime = Date.parse(bStartedAt);

      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return bTime - aTime;
      }

      return b.index - a.index;
    });

  if (stages.length === 0) {
    return <Text size="sm" c="dimmed">No previous stage executions yet.</Text>;
  }

  return (
    <Stack gap={4}>
      {stages.map(({ stage, index }) => {
        const status = textField(stage, 'status') || 'event';
        const stepId = textField(stage, 'step_id') || 'stage';
        const stageExecutionId = textField(stage, 'stage_execution_id');
        const stageName = stageExecutionDisplayName(stepId);
        const message = textField(stage, 'message') || '';
        const createdAt = textField(stage, 'created_at');
        const durationMs = numberField(stage, 'duration_ms');

        return (
          <ExecutionEventRow
            key={stageExecutionId || `${stepId}-${index}-${createdAt}`}
            item={{
              id: stageExecutionId || `${stepId}-${index}-${createdAt}`,
              label: stageName,
              status,
              message,
              createdAt,
              durationMs,
            }}
            onClick={props.onOpenHistory
              ? () => props.onOpenHistory?.(stage)
              : undefined}
          />
        );
      })}
    </Stack>
  );
}

function workflowType(unit: SupervisorWorkUnitProjection): string {
  return unit.workflow_type ?? unit.kind;
}

function workUnitIsIntegrationInput(unit: SupervisorWorkUnitProjection): boolean {
  return workflowType(unit) !== 'integration' && unit.integration_state !== 'available';
}

function workUnitHasStagedChanges(unit: SupervisorWorkUnitProjection): boolean {
  return unit.has_staged_changes;
}

function workflowMaterializationState(unit: SupervisorWorkUnitProjection): string {
  return normalize(telemetryString(unit, 'materialization_state'));
}

function workflowIsMaterializing(unit: SupervisorWorkUnitProjection): boolean {
  return !unit.workflow_run_id && workflowMaterializationState(unit) === 'materializing';
}

function workflowIsMaterializationPending(unit: SupervisorWorkUnitProjection): boolean {
  return !unit.workflow_run_id && workflowMaterializationState(unit) === 'pending';
}

function workflowIsRegenerating(unit: SupervisorWorkUnitProjection): boolean {
  return !unit.workflow_run_id
    && Boolean(telemetryString(unit, 'regenerated_at'))
    && ['pending', 'materializing'].includes(workflowMaterializationState(unit));
}

function workflowMaterializationLabel(unit: SupervisorWorkUnitProjection): string | null {
  if (unit.workflow_run_id) return null;
  if (workflowIsRegenerating(unit)) return 'Regenerating';
  if (workflowIsMaterializing(unit)) return 'Starting';
  if (workflowIsMaterializationPending(unit)) return 'Queued';
  if (workflowMaterializationState(unit) === 'failed') return 'Failed';
  return null;
}

function workflowIsProcessing(unit: SupervisorWorkUnitProjection): boolean {
  return unit.state === 'running' || workflowIsMaterializing(unit) || workflowIsRegenerating(unit);
}

function workflowCanRun(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('start_work_unit') ?? false;
}

function workflowCanPause(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('pause_work_unit') ?? false;
}

function workflowCanRegenerate(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('regenerate_work_unit') ?? false;
}

function workflowCanDelete(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('delete_work_unit') ?? false;
}

function workflowDeleteLabel(unit: SupervisorWorkUnitProjection): string {
  return workflowType(unit) === 'feature' ? 'Unqueue' : 'Delete';
}

function workflowCanStageToIntegration(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('stage_to_integration') ?? false;
}

function workflowCanUnstageFromIntegration(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('remove_from_integration') ?? false;
}

function workflowCanArchive(unit: SupervisorWorkUnitProjection): boolean {
  return unit.available_actions?.includes('archive_work_unit') ?? false;
}

function WorkflowProjectionCard(props: {
  unit: SupervisorWorkUnitProjection;
  supervisor: SupervisorProjection;
  compact?: boolean;
  navigate?: (path: string) => void;
  onActionComplete?: () => void;
}) {
  const { unit, navigate } = props;
  const telemetryHydrating = workflowTelemetryHydrating(unit);
  const stages = buildStageProjection(unit);
  const capabilities = buildCapabilityProjection(unit);
  const recentStageExecutions = telemetryArray(unit, 'recent_stage_executions');
  const [historyAnchor, setHistoryAnchor] = useState<EventHistoryAnchor | null>(null);
  const [historyHydration, setHistoryHydration] = useState<WorkflowCardHistoryHydration | null>(null);
  const [hydratedRunId, setHydratedRunId] = useState<string | null>(null);
  const [archiveIntegratedWorkflows, setArchiveIntegratedWorkflows] = useState(false);
  const [archiveWarnings, setArchiveWarnings] = useState<string[]>([]);
  const pendingSupervisorActions = usePendingSupervisorActions(props.supervisor.id);
  const pendingAction = pendingSupervisorActions.find((pending) => pendingActionTargetsWorkUnit(pending, unit)) ?? null;
  const openCapabilityHistory = (capability: CapabilityProjection) => {
    if (!unit.workflow_run_id) return;
    setHistoryAnchor({
      title: `Capability execution · ${capability.label}`,
      runId: unit.workflow_run_id,
      stage: capability.step_id ?? null,
      capability: capability.label,
      stageExecutionId: capability.stage_execution_id ?? null,
      capabilityInvocationId: capability.capability_invocation_id ?? null,
    });
  };
  const openStageHistory = (stage: Record<string, unknown>) => {
    if (!unit.workflow_run_id) return;
    const stepId = textField(stage, 'step_id') || null;
    setHistoryAnchor({
      title: `Stage execution · ${titleCase(stepId || 'stage')}`,
      runId: unit.workflow_run_id,
      stage: stepId,
      stageExecutionId: textField(stage, 'stage_execution_id') || null,
      capability: null,
      capabilityInvocationId: null,
    });
  };

  useEffect(() => {
    setHistoryHydration(null);
    setHydratedRunId(null);
  }, [unit.workflow_run_id]);

  useEffect(() => {
    const runId = unit.workflow_run_id;
    if (!runId) return;
    if (capabilities.length > 0 || recentStageExecutions.length > 0) return;
    if (hydratedRunId === runId) return;

    let cancelled = false;
    setHydratedRunId(runId);
    void getWorkflowEventHistory(runId, { limit: 10 })
      .then((response) => {
        if (cancelled) return;
        setHistoryHydration(deriveWorkflowCardHistoryHydration(unit, response.items));
      })
      .catch(() => {
        if (cancelled) return;
        setHistoryHydration({ capabilities: [], stages: [] });
      });

    return () => {
      cancelled = true;
    };
  }, [unit.workflow_run_id, capabilities.length, recentStageExecutions.length, hydratedRunId]);

  const displayCapabilities = capabilities.length > 0 ? capabilities : historyHydration?.capabilities ?? [];
  const displayFallbackStages = recentStageExecutions.length > 0 ? [] : historyHydration?.stages ?? [];
  const canApplyFinalPatch = workflowType(unit) === 'integration'
    && unit.integration_apply_available;


  const title = unit.workflow_run_id ? (
    <Anchor
      fw={900}
      size="md"
      c="gray.0"
      href={workflowHref(unit.workflow_run_id)}
      onClick={(event) => {
        if (!navigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigate(workflowHref(unit.workflow_run_id!));
      }}
      style={{ minWidth: 0 }}
    >
      <Text span inherit lineClamp={1}>{unit.title}</Text>
    </Anchor>
  ) : (
    <Title order={5} lineClamp={1}>{unit.title}</Title>
  );

  async function runWorkflowAction(action: 'start_work_unit' | 'pause_work_unit' | 'regenerate_work_unit' | 'delete_work_unit' | 'archive_work_unit' | 'stage_work_unit' | 'unstage_work_unit' | 'apply_integration' | 'cancel') {
    if (pendingAction) return;
    if (action === 'regenerate_work_unit') {
      const confirmed = workflowType(unit) === 'refine'
        ? window.confirm(`Delete and recreate the refine workflow for ${unit.title}?`)
        : window.confirm(`Delete existing workflow/shard state for ${unit.title} and return it to queued draft state?`);
      if (!confirmed) return;
    }
    if (action === 'delete_work_unit') {
      const confirmed = workflowType(unit) === 'feature_development'
        ? window.confirm(`Unqueue ${unit.title}? This deletes the supervisor workflow/workspace state and returns the planner feature to the queueable pool.`)
        : window.confirm(`Delete ${unit.title}? This deletes the supervisor workflow/workspace state for this work unit.`);
      if (!confirmed) return;
    }
    if (action === 'archive_work_unit') {
      const confirmed = window.confirm(`Archive ${unit.title}? This archives the workflow and removes its workspace.`);
      if (!confirmed) return;
    }
    if (action === 'stage_work_unit') {
      const confirmed = window.confirm(`Stage available changes from ${unit.title} to Integration?`);
      if (!confirmed) return;
    }
    if (action === 'unstage_work_unit') {
      const confirmed = window.confirm(`Unstage ${unit.title} from the integration pool?`);
      if (!confirmed) return;
    }
    if (action === 'apply_integration') {
      const archiveMessage = archiveIntegratedWorkflows
        ? ' The integrated Feature/Manual workflows will be archived after the patch is applied successfully.'
        : ' The integrated Feature/Manual workflows will remain in the integration pool for further iteration.';
      const confirmed = window.confirm(`Apply the final integration patch to the root repository?${archiveMessage}`);
      if (!confirmed) return;
    }
    if (action === 'cancel') {
      const confirmed = window.confirm(`Pause integration workflow ${unit.title}?`);
      if (!confirmed) return;
    }

    if (action === 'stage_work_unit' || action === 'unstage_work_unit') {
      await runSupervisorAction(props.supervisor.id, {
        action: 'stage_work_unit',
        work_unit_id: unit.id,
        staged: action === 'stage_work_unit' && unit.has_staged_changes,
        include_unstaged: action === 'stage_work_unit' && unit.has_unstaged_changes,
      });
    } else if (action === 'apply_integration') {
      setArchiveWarnings([]);
      const result = await runSupervisorAction(props.supervisor.id, {
        action,
        work_unit_id: unit.id,
        archive_integrated_workflows: archiveIntegratedWorkflows,
      });
      if (Array.isArray(result.archive_errors)) {
        setArchiveWarnings(result.archive_errors.map((item: { work_unit_id?: string; error?: string }) => `${item.work_unit_id ?? 'Workflow'}: ${item.error ?? 'archive failed'}`));
      }
    } else if (action === 'cancel') {
      await runSupervisorAction(props.supervisor.id, { action });
    } else {
      await runSupervisorAction(props.supervisor.id, { action, work_unit_id: unit.id });
    }
    props.onActionComplete?.();
  }

  const materializationLabel = workflowMaterializationLabel(unit);
  const materializationActive = workflowIsMaterializing(unit) || workflowIsRegenerating(unit);
  const actionPending = pendingAction !== null;
  const actionLabel = pendingAction ? pendingSupervisorActionLabel(pendingAction) : null;
  const actionTone = pendingAction ? pendingSupervisorActionTone(pendingAction) : null;
  const workflowHeaderState = normalize(telemetryString(unit, 'status') || unit.state);
  const workflowHeaderWaiting = ['waiting', 'paused'].includes(workflowHeaderState);
  const workflowHeaderActive = actionPending || materializationActive || ['queued', 'running', 'active'].includes(workflowHeaderState);
  const workflowHeaderAnimated = telemetryHydrating || workflowHeaderWaiting || workflowHeaderActive;
  const workflowHeaderColor = telemetryHydrating
    ? '34, 139, 230'
    : actionTone === 'red'
      ? '250, 82, 82'
      : actionTone === 'yellow' || materializationActive || workflowIsMaterializationPending(unit)
        ? '250, 176, 5'
        : workflowHeaderWaiting
          ? '250, 176, 5'
          : '34, 139, 230';

  return (
    <Card
      withBorder
      radius="lg"
      p="sm"
      style={{
        background: 'linear-gradient(135deg, rgba(39, 42, 48, 0.96), rgba(31, 34, 39, 0.94))',
        borderColor: telemetryHydrating
          ? 'var(--mantine-color-blue-7)'
          : `var(--mantine-color-${tone(unit.state)}-7)`,
        marginLeft: props.compact ? 16 : 0,
        minHeight: 188,
        transition: 'border-color 220ms ease, box-shadow 220ms ease, background-color 220ms ease',
      }}
    >
      <Stack gap="sm">
        {archiveWarnings.length > 0 && <Alert color="yellow" title="Integration applied; some workflows could not be archived" withCloseButton onClose={() => setArchiveWarnings([])}>{archiveWarnings.map(warning => <Text key={warning} size="xs">{warning}</Text>)}</Alert>}
        <style>{`
          @keyframes supervisor-workflow-header-flow {
            0% { background-position: 0% 50%; }
            100% { background-position: 200% 50%; }
          }

          @keyframes supervisor-work-unit-content-in {
            0% {
              opacity: 0;
              transform: translateY(4px);
            }
            100% {
              opacity: 1;
              transform: translateY(0);
            }
          }
        `}</style>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'max-content minmax(260px, 0.9fr) minmax(420px, 1.7fr)',
            gap: 'var(--mantine-spacing-sm)',
            alignItems: 'start',
            overflowX: 'auto',
          }}
        >
          <Stack gap={6} style={{ minWidth: 0 }}>
            <Box
              px="xs"
              py={6}
              style={{
                border: workflowHeaderAnimated
                  ? `1px solid rgba(${workflowHeaderColor}, 0.46)`
                  : '1px solid transparent',
                borderRadius: 'var(--mantine-radius-sm)',
                backgroundColor: actionTone === 'red'
                  ? 'rgba(250, 82, 82, 0.10)'
                  : actionTone === 'yellow' || materializationActive || workflowIsMaterializationPending(unit) || workflowHeaderWaiting
                    ? 'rgba(250, 176, 5, 0.10)'
                    : workflowHeaderActive
                      ? 'rgba(34, 139, 230, 0.10)'
                      : 'transparent',
                backgroundImage: workflowHeaderAnimated
                  ? `linear-gradient(
                      105deg,
                      transparent 0%,
                      rgba(${workflowHeaderColor}, 0.015) 40%,
                      rgba(${workflowHeaderColor}, 0.10) 50%,
                      rgba(${workflowHeaderColor}, 0.015) 60%,
                      transparent 100%
                    )`
                  : undefined,
                backgroundSize: workflowHeaderAnimated ? '220% 100%' : undefined,
                boxShadow: workflowHeaderAnimated
                  ? `inset 2px 0 0 rgba(${workflowHeaderColor}, 0.78)`
                  : 'none',
                animation: workflowHeaderAnimated
                  ? 'supervisor-workflow-header-flow 3.6s linear infinite'
                  : undefined,
              }}
            >
              <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
                <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                  <Badge
                    color={telemetryHydrating ? 'blue' : actionTone ?? (materializationActive || workflowIsMaterializationPending(unit) ? 'yellow' : tone(actionPending ? 'running' : workflowHeaderState))}
                    variant="filled"
                  >
                    <Group gap={5} wrap="nowrap">
                      {telemetryHydrating || actionPending || materializationActive ? <Loader size={10} color="white" /> : null}
                      <span>{telemetryHydrating ? 'Rendering' : actionLabel ?? materializationLabel ?? titleCase(workflowHeaderState)}</span>
                    </Group>
                  </Badge>
                  {title}
                  {unit.workflow_deleted ? <Badge color="red" variant="outline">Deleted</Badge> : null}
                  {!unit.workflow_run_id && workflowIsMaterializationPending(unit) && !workflowIsRegenerating(unit) ? <Badge color="yellow" variant="light">Waiting to start</Badge> : null}
                  {unit.patch_id ? <Badge color="violet" variant="light">Patch {unit.patch_id.slice(0, 8)}</Badge> : null}
                </Group>
                <Group gap={6} wrap="nowrap">
                  {workflowCanUnstageFromIntegration(unit) ? (
                    <Button size="compact-xs" color="yellow" variant="outline" loading={pendingAction?.action === 'stage_work_unit' && pendingAction.request.action === 'stage_work_unit' && pendingAction.request.staged === false} disabled={actionPending} onClick={() => void runWorkflowAction('unstage_work_unit')}>Remove from integration</Button>
                  ) : null}
                  {workflowCanPause(unit) ? (
                    <Button size="compact-xs" variant="default" loading={pendingAction?.action === 'pause_work_unit' || pendingAction?.action === 'cancel'} disabled={actionPending} onClick={() => void runWorkflowAction(workflowType(unit) === 'integration' ? 'cancel' : 'pause_work_unit')}>Pause</Button>
                  ) : workflowType(unit) !== 'integration' && workflowCanRun(unit) ? (
                    <Button size="compact-xs" variant="default" loading={pendingAction?.action === 'start_work_unit'} disabled={actionPending} onClick={() => void runWorkflowAction('start_work_unit')}>Run</Button>
                  ) : null}
                  {workflowType(unit) !== 'integration' && workflowCanRegenerate(unit) ? (
                    <Button size="compact-xs" color="yellow" variant="outline" loading={pendingAction?.action === 'regenerate_work_unit'} disabled={actionPending} onClick={() => void runWorkflowAction('regenerate_work_unit')}>Regenerate</Button>
                  ) : null}
                  {workflowCanStageToIntegration(unit) ? (
                    <Button size="compact-xs" color="green" variant="outline" loading={pendingAction?.action === 'stage_work_unit' && pendingAction.request.action === 'stage_work_unit' && pendingAction.request.staged !== false} disabled={actionPending} onClick={() => void runWorkflowAction('stage_work_unit')}>Stage to Integration</Button>
                  ) : null}
                  {workflowCanDelete(unit) ? (
                    <Button size="compact-xs" color="red" variant="outline" loading={pendingAction?.action === 'delete_work_unit'} disabled={actionPending} onClick={() => void runWorkflowAction('delete_work_unit')}>{workflowDeleteLabel(unit)}</Button>
                  ) : null}
                  {workflowCanArchive(unit) ? (
                    <Button size="compact-xs" color="yellow" variant="outline" loading={pendingAction?.action === 'archive_work_unit'} disabled={actionPending} onClick={() => void runWorkflowAction('archive_work_unit')}>Archive</Button>
                  ) : null}
                </Group>
              </Group>
            </Box>
            {telemetryHydrating ? (
              <Stack gap="xs" mih={104}>
                <Group gap="xs" wrap="nowrap">
                  <Text fw={800} size="sm" c="dimmed">Workflow stages</Text>
                  <Badge variant="light" size="xs" color="gray">Loading</Badge>
                </Group>
                <Group gap="sm" wrap="nowrap" align="flex-start">
                  <Skeleton radius="md" h={74} w={144} />
                  <Skeleton radius="md" h={74} w={144} />
                  <Skeleton radius="md" h={74} w={144} />
                </Group>
              </Stack>
            ) : (
              <Box
                style={{
                  minHeight: 104,
                  animation: 'supervisor-work-unit-content-in 220ms ease-out both',
                }}
              >
                {stages.length > 0 ? (
                  <Stack gap="xs">
                    <Group gap="xs" wrap="nowrap">
                      <Text fw={800} size="sm">Workflow stages</Text>
                      <Badge variant="light" size="xs">Progression</Badge>
                    </Group>
                    <StageRail stages={stages} />
                  </Stack>
                ) : null}
              </Box>
            )}
            {!telemetryHydrating && canApplyFinalPatch ? (
              <Group gap="md" align="center" justify="center" wrap="wrap" mt="sm">
                <Button
                  size="md"
                  color="green"
                  variant="filled"
                  loading={pendingAction?.action === 'apply_integration'}
                  disabled={actionPending}
                  onClick={() => void runWorkflowAction('apply_integration')}
                  style={{ minWidth: 260 }}
                >
                  Apply Integration to root
                </Button>
                <Tooltip label="Archive integrated Feature and Manual workflows after successful apply">
                  <Checkbox
                    checked={archiveIntegratedWorkflows}
                    onChange={(event) => setArchiveIntegratedWorkflows(event.currentTarget.checked)}
                    disabled={actionPending}
                    label="Archive workflows"
                  />
                </Tooltip>
              </Group>
            ) : null}
          </Stack>
          {telemetryHydrating ? (
            <Stack gap={8} style={{ minWidth: 0 }} mih={132}>
              <Text fw={800} size="sm" c="dimmed">Capability execution</Text>
              <Skeleton h={18} radius="sm" />
              <Skeleton h={18} radius="sm" w="88%" />
              <Skeleton h={18} radius="sm" w="72%" />
            </Stack>
          ) : (
            <Stack
              gap={6}
              style={{
                minWidth: 0,
                minHeight: 132,
                animation: 'supervisor-work-unit-content-in 240ms ease-out both',
              }}
            >
              <Text fw={800} size="sm">Capability execution</Text>
              <ScrollArea.Autosize mah={240} offsetScrollbars scrollbarSize={6}>
                <CapabilityStrip capabilities={displayCapabilities} onOpenHistory={openCapabilityHistory} />
              </ScrollArea.Autosize>
            </Stack>
          )}
          {telemetryHydrating ? (
            <Stack gap={8} style={{ minWidth: 0 }} mih={132}>
              <Text fw={800} size="sm" c="dimmed">Stage execution</Text>
              <Skeleton h={18} radius="sm" />
              <Skeleton h={18} radius="sm" w="84%" />
              <Skeleton h={18} radius="sm" w="68%" />
            </Stack>
          ) : (
            <Stack
              gap={6}
              style={{
                minWidth: 0,
                minHeight: 132,
                animation: 'supervisor-work-unit-content-in 260ms ease-out both',
              }}
            >
              <Text fw={800} size="sm">Stage execution</Text>
              <ScrollArea.Autosize mah={240} offsetScrollbars scrollbarSize={6}>
                <RecentStageStrip unit={unit} fallbackStages={displayFallbackStages} onOpenHistory={openStageHistory} />
              </ScrollArea.Autosize>
            </Stack>
          )}
        </div>

        <EventHistoryModal anchor={historyAnchor} onClose={() => setHistoryAnchor(null)} />

      </Stack>
    </Card>
  );
}

function PoolSelectControl(props: { label: string; ariaLabel: string; data: TemplateOption[]; defaultValue?: string | null; value?: string | null; onChange?: (value: string | null) => void; width: number; searchable?: boolean }) {
  return (
    <Paper withBorder radius="md" p={0} style={{ display: 'flex', alignItems: 'stretch', overflow: 'hidden', background: 'rgba(255,255,255,0.035)' }}>
      <Box px="xs" style={{ display: 'flex', alignItems: 'center', background: 'rgba(34,184,207,0.14)', borderRight: '1px solid rgba(34,184,207,0.28)' }}>
        <Text size="xs" fw={900} tt="uppercase" c="cyan.1" style={{ whiteSpace: 'nowrap' }}>{props.label}</Text>
      </Box>
      <Select
        size="xs"
        variant="unstyled"
        aria-label={props.ariaLabel}
        data={props.data}
        value={props.value ?? null}
        onChange={props.onChange}
        searchable={props.searchable}
        allowDeselect={false}
        disabled={props.data.length === 0}
        w={props.width}
        styles={{ input: { minHeight: 28, paddingLeft: 10, paddingRight: 24, background: 'rgba(20,20,24,0.32)' } }}
      />
    </Paper>
  );
}

function PoolNumberControl(props: { label: string; ariaLabel: string; value: number; min: number; max: number; width: number; onChange?: (value: number) => void }) {
  return (
    <Paper withBorder radius="md" p={0} style={{ display: 'flex', alignItems: 'stretch', overflow: 'hidden', background: 'rgba(255,255,255,0.035)' }}>
      <Box px="xs" style={{ display: 'flex', alignItems: 'center', background: 'rgba(34,184,207,0.14)', borderRight: '1px solid rgba(34,184,207,0.28)' }}>
        <Text size="xs" fw={900} tt="uppercase" c="cyan.1" style={{ whiteSpace: 'nowrap' }}>{props.label}</Text>
      </Box>
      <NumberInput
        size="xs"
        variant="unstyled"
        aria-label={props.ariaLabel}
        value={props.value}
        min={props.min}
        max={props.max}
        onChange={(value) => props.onChange?.(typeof value === 'number' ? value : props.min)}
        w={props.width}
        styles={{ input: { minHeight: 28, paddingLeft: 10, background: 'rgba(20,20,24,0.32)' } }}
      />
    </Paper>
  );
}

function PoolControls(props: { groupKey: string; templateOptions: TemplateOption[]; settings: SupervisorPoolConfig; onSettingsChange: (patch: SupervisorPoolConfig) => void }) {
  const templateValue = props.settings.template_id ?? null;
  const modeValue = props.settings.mode ?? (props.groupKey === 'integration' ? 'manual' : 'series');
  const concurrencyValue = Math.max(1, Math.min(64, props.settings.concurrency ?? 1));

  if (props.groupKey === 'refine') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        <PoolSelectControl label="Template" ariaLabel="Refine template" data={props.templateOptions} value={templateValue} onChange={(value) => props.onSettingsChange({ template_id: value })} width={160} searchable />
      </Group>
    );
  }

  if (props.groupKey === 'feature') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        <PoolSelectControl label="Template" ariaLabel="Feature template" data={props.templateOptions} value={templateValue} onChange={(value) => props.onSettingsChange({ template_id: value })} width={160} searchable />
        <PoolSelectControl label="Mode" ariaLabel="Feature mode" data={FEATURE_MODE_OPTIONS} value={modeValue} onChange={(value) => props.onSettingsChange({ mode: value ?? 'series' })} width={110} />
        <PoolNumberControl label="Concurrency" ariaLabel="Feature concurrency" value={concurrencyValue} min={1} max={64} width={58} onChange={(value) => props.onSettingsChange({ concurrency: value })} />
      </Group>
    );
  }

  if (props.groupKey === 'manual') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        <PoolSelectControl label="Template" ariaLabel="Manual template" data={props.templateOptions} value={templateValue} onChange={(value) => props.onSettingsChange({ template_id: value })} width={160} searchable />
      </Group>
    );
  }

  if (props.groupKey === 'integration') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        <PoolSelectControl label="Template" ariaLabel="Integration template" data={props.templateOptions} value={templateValue} onChange={(value) => props.onSettingsChange({ template_id: value })} width={190} searchable />
        <PoolSelectControl label="Mode" ariaLabel="Integration mode" data={INTEGRATION_MODE_OPTIONS} value={modeValue} onChange={(value) => props.onSettingsChange({ mode: value ?? 'manual' })} width={210} />
      </Group>
    );
  }

  return null;
}

function manualShardIsStaged(unit: SupervisorWorkUnitProjection): boolean {
  return workUnitIsIntegrationInput(unit);
}

function integrationInputIsReady(unit: SupervisorWorkUnitProjection): boolean {
  const selectedChangesAvailable = (unit.integration_include_staged && unit.has_staged_changes)
    || (unit.integration_include_unstaged && unit.has_unstaged_changes);
  return selectedChangesAvailable && Boolean(unit.workspace_path?.trim());
}

function integrationInputIsSkipped(unit: SupervisorWorkUnitProjection): boolean {
  return unit.integration_state === 'skipped';
}

function integrationReadinessModel(supervisor: SupervisorProjection) {
  const features = supervisor.work_units.filter((unit) => (unit.workflow_type ?? unit.kind) === 'feature' && !unit.workflow_deleted);
  const manual = supervisor.work_units.filter((unit) => (unit.workflow_type ?? unit.kind) === 'manual' && !unit.workflow_deleted);

  const stagedFeatures = features.filter(workUnitIsIntegrationInput);
  const unstagedFeatures = features.filter((unit) => !workUnitIsIntegrationInput(unit));
  const stagedManual = manual.filter(workUnitIsIntegrationInput);
  const unstagedManual = manual.filter((unit) => !workUnitIsIntegrationInput(unit));

  const skippedFeatures = stagedFeatures.filter(integrationInputIsSkipped);
  const includedFeatures = stagedFeatures.filter((unit) => !integrationInputIsSkipped(unit));
  const skippedManualStaged = stagedManual.filter(integrationInputIsSkipped);
  const includedManualStaged = stagedManual.filter((unit) => !integrationInputIsSkipped(unit));

  const readyManualStaged = includedManualStaged.filter(integrationInputIsReady);
  const readyFeatures = includedFeatures.filter(integrationInputIsReady);
  const pendingFeatures = includedFeatures.filter((unit) => !integrationInputIsReady(unit));
  const blockedFeatures = includedFeatures.filter((unit) => ['blocked', 'failed'].includes(normalize(unit.state)));
  const skippedTotal = skippedFeatures.length + skippedManualStaged.length;
  const relevantTotal = includedFeatures.length + includedManualStaged.length;
  const readyTotal = readyFeatures.length + readyManualStaged.length;
  const readyPct = relevantTotal > 0 ? Math.round((readyTotal / relevantTotal) * 100) : 0;

  return {
    features,
    manual,
    stagedFeatures,
    unstagedFeatures,
    manualStaged: stagedManual,
    manualUnstaged: unstagedManual,
    skippedFeatures,
    includedFeatures,
    skippedManualStaged,
    includedManualStaged,
    readyFeatures,
    pendingFeatures,
    blockedFeatures,
    skippedTotal,
    relevantTotal,
    readyTotal,
    readyPct,
  };
}

function IntegrationReadinessSummary({ model }: { model: ReturnType<typeof integrationReadinessModel> }) {
  return (
    <Group gap="xs" wrap="wrap" aria-label="Integration input summary">
      <Badge color={model.relevantTotal > 0 && model.readyTotal === model.relevantTotal ? 'green' : 'yellow'}>
        {model.readyTotal}/{model.relevantTotal} ready
      </Badge>
      <Badge color="gray" variant="outline">Skipped {model.skippedTotal}</Badge>
      <Badge color="cyan" variant="light">Features {model.features.length}</Badge>
      <Badge color="violet" variant="light">Staged manual {model.manualStaged.length}</Badge>
      <Badge color="gray" variant="outline">Unstaged manual {model.manualUnstaged.length}</Badge>
    </Group>
  );
}

function IntegrationReadinessProgress({ model }: { model: ReturnType<typeof integrationReadinessModel> }) {
  const units = [...model.stagedFeatures, ...model.manualStaged];
  const total = units.length;
  const ready = units.filter((unit) => !integrationInputIsSkipped(unit) && integrationInputIsReady(unit)).length;
  const blocked = units.filter((unit) => !integrationInputIsSkipped(unit) && !integrationInputIsReady(unit) && ['blocked', 'failed'].includes(normalize(unit.state))).length;
  const pending = units.filter((unit) => !integrationInputIsSkipped(unit) && !integrationInputIsReady(unit) && !['blocked', 'failed'].includes(normalize(unit.state))).length;
  const skipped = units.filter(integrationInputIsSkipped).length;
  const segments = [
    { count: ready, color: 'var(--mantine-color-green-6)' },
    { count: pending, color: 'var(--mantine-color-yellow-6)' },
    { count: blocked, color: 'var(--mantine-color-red-6)' },
    { count: skipped, color: 'var(--mantine-color-gray-6)' },
  ];

  return (
    <HoverCard width={380} position="bottom" withArrow shadow="lg" openDelay={150} closeDelay={150} withinPortal>
      <HoverCard.Target>
        <Box
          role="img"
          aria-label={`${ready} ready, ${pending} pending, ${blocked} blocked, ${skipped} skipped out of ${total} integration inputs`}
          w="100%"
          h={10}
          style={{ display: 'flex', borderRadius: 999, overflow: 'hidden', background: 'var(--mantine-color-dark-5)', cursor: 'help' }}
        >
          {segments.filter((segment) => segment.count > 0).map((segment, index) => (
            <Box key={index} h="100%" style={{ flex: `${segment.count} 1 0`, background: segment.color, minWidth: 0 }} />
          ))}
        </Box>
      </HoverCard.Target>
      <HoverCard.Dropdown style={{ maxWidth: 'calc(100vw - 24px)', maxHeight: 'min(65dvh, 560px)', overflowY: 'auto' }}>
        <Stack gap="xs">
          <Group justify="space-between" gap="xs" wrap="wrap">
            <Text size="sm" fw={800}>Integration input snapshot</Text>
            <Text size="xs" c="dimmed">{total} total</Text>
          </Group>
          <Group gap={5} wrap="wrap">
            <Badge size="xs" color="green">{ready} ready</Badge>
            {pending > 0 && <Badge size="xs" color="yellow">{pending} pending</Badge>}
            {blocked > 0 && <Badge size="xs" color="red">{blocked} blocked</Badge>}
            <Badge size="xs" color="gray">{skipped} skipped</Badge>
          </Group>
          <Divider />
          {units.map((unit) => {
            const isSkipped = integrationInputIsSkipped(unit);
            const isReady = !isSkipped && integrationInputIsReady(unit);
            const isBlocked = !isSkipped && !isReady && ['blocked', 'failed'].includes(normalize(unit.state));
            const status = isSkipped ? 'Skipped' : isReady ? 'Ready' : isBlocked ? 'Blocked' : 'Pending';
            const statusColor = isSkipped ? 'gray' : isReady ? 'green' : isBlocked ? 'red' : 'yellow';
            return (
              <Box key={unit.id} py={5} style={{ borderBottom: '1px solid var(--mantine-color-dark-4)' }}>
                <Group justify="space-between" align="flex-start" gap="xs" wrap="nowrap">
                  <Text size="xs" fw={700} style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{unit.title}</Text>
                  <Badge size="xs" color={statusColor} variant={isSkipped ? 'outline' : 'light'}>{status}</Badge>
                </Group>
                <Group gap="xs" mt={5} wrap="wrap">
                  <Badge size="xs" color={unit.integration_include_staged ? 'blue' : 'gray'} variant="light">
                    Staged: {unit.has_staged_changes ? unit.integration_include_staged && !isSkipped ? 'Included' : 'Excluded' : 'None'}
                  </Badge>
                  <Badge size="xs" color={unit.integration_include_unstaged ? 'violet' : 'gray'} variant="light">
                    Unstaged: {unit.has_unstaged_changes ? unit.integration_include_unstaged && !isSkipped ? 'Included' : 'Excluded' : 'None'}
                  </Badge>
                </Group>
              </Box>
            );
          })}
          {total === 0 && <Text size="xs" c="dimmed">No integration inputs are selected.</Text>}
          <Text size="xs" c="dimmed">Ready percentage excludes skipped inputs. The bar includes all selected and skipped inputs.</Text>
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}

function IntegrationReadinessBar(props: { supervisor: SupervisorProjection; onActionComplete?: () => void; expanded?: boolean }) {
  const [opened, setOpened] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [reorderBusy, setReorderBusy] = useState(false);
  const [draftIntegrationOrder, setDraftIntegrationOrder] = useState<{ baseline: string[]; ids: string[]; saved: boolean } | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const pendingActions = usePendingSupervisorActions(props.supervisor.id);
  const model = integrationReadinessModel(props.supervisor);
  const inputs = [...model.features, ...model.manual];
  const includedInputs = inputs.filter((unit) => workUnitIsIntegrationInput(unit) && !integrationInputIsSkipped(unit));
  const skippedInputs = inputs.filter(integrationInputIsSkipped);
  const persistedInputs = inputs
    .filter(workUnitIsIntegrationInput)
    .sort((a, b) =>
      (a.integration_position ?? Number.MAX_SAFE_INTEGER) - (b.integration_position ?? Number.MAX_SAFE_INTEGER)
      || (a.created_at ?? '').localeCompare(b.created_at ?? '')
      || a.id.localeCompare(b.id));
  const persistedIds = persistedInputs.map((unit) => unit.id);
  const draftIds = draftIntegrationOrder?.ids ?? persistedIds;
  const inputById = new Map(persistedInputs.map((unit) => [unit.id, unit]));
  const orderedInputs = [...draftIds.map((id) => inputById.get(id)).filter((unit): unit is SupervisorWorkUnitProjection => Boolean(unit)),
    ...persistedInputs.filter((unit) => !draftIds.includes(unit.id))];
  const integrationOrderDirty = Boolean(draftIntegrationOrder && !draftIntegrationOrder.saved
    && draftIntegrationOrder.ids.join('|') !== draftIntegrationOrder.baseline.join('|'));
  const integrationOrderConflict = Boolean(draftIntegrationOrder && !draftIntegrationOrder.saved
    && draftIntegrationOrder.baseline.join('|') !== persistedIds.join('|'));

  useEffect(() => {
    if (draftIntegrationOrder?.saved && draftIntegrationOrder.ids.join('|') === persistedIds.join('|')) {
      setDraftIntegrationOrder(null);
    }
  }, [draftIntegrationOrder, persistedIds.join('|')]);

  const actionsBusy = bulkBusy || pendingActions.some((pending) =>
    ['skip_integration_input', 'unskip_integration_input', 'stage_work_unit', 'reorder_integration_inputs'].includes(pending.action)) || reorderBusy;

  function moveIntegrationInput(workUnitId: string, direction: -1 | 1) {
    if (actionsBusy || draftIntegrationOrder?.saved) return;
    setDraftIntegrationOrder((current) => {
      const ids = [...(current?.ids ?? persistedIds)];
      const index = ids.indexOf(workUnitId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= ids.length) return current;
      [ids[index], ids[target]] = [ids[target], ids[index]];
      return { baseline: current?.baseline ?? persistedIds, ids, saved: false };
    });
  }

  async function saveIntegrationOrder() {
    if (!draftIntegrationOrder || !integrationOrderDirty || actionsBusy) return;
    if (integrationOrderConflict) {
      setBulkError('Integration inputs changed in another session. Discard the draft and reorder again.');
      return;
    }
    setReorderBusy(true);
    setBulkError(null);
    try {
      await runSupervisorAction(props.supervisor.id, {
        action: 'reorder_integration_inputs',
        work_unit_ids: draftIntegrationOrder.ids,
      });
      setDraftIntegrationOrder((current) => current ? { ...current, saved: true } : null);
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'Could not save integration input order');
    } finally {
      setReorderBusy(false);
    }
  }

  async function skipFeature(unit: SupervisorWorkUnitProjection) {
    if (!unit.feature_id) return;
    const confirmed = window.confirm(`Skip ${unit.title} for this integration input set?`);
    if (!confirmed) return;
    await runSupervisorAction(props.supervisor.id, { action: 'skip_integration_input', work_unit_id: unit.id });
  }

  async function unskipFeature(unit: SupervisorWorkUnitProjection) {
    if (!unit.feature_id) return;
    await runSupervisorAction(props.supervisor.id, { action: 'unskip_integration_input', work_unit_id: unit.id });
  }

  async function skipManualShard(unit: SupervisorWorkUnitProjection) {
    const confirmed = window.confirm(`Skip manual shard ${unit.title} for this integration input set?`);
    if (!confirmed) return;
    await runSupervisorAction(props.supervisor.id, { action: 'skip_integration_input', work_unit_id: unit.id });
  }

  async function unskipManualShard(unit: SupervisorWorkUnitProjection) {
    await runSupervisorAction(props.supervisor.id, { action: 'unskip_integration_input', work_unit_id: unit.id });
  }

  async function updateIntegrationChangeScope(unit: SupervisorWorkUnitProjection, includeStaged: boolean, includeUnstaged: boolean) {
    await runSupervisorAction(props.supervisor.id, {
      action: 'stage_work_unit',
      work_unit_id: unit.id,
      staged: includeStaged,
      include_unstaged: includeUnstaged,
    });
  }

  async function bulkUpdate(kind: 'skip' | 'unskip' | 'staged_on' | 'staged_off' | 'unstaged_on' | 'unstaged_off') {
    if (actionsBusy) return;
    const targets = kind === 'skip' ? includedInputs
      : kind === 'unskip' ? skippedInputs
      : inputs.filter((unit) => !integrationInputIsSkipped(unit)
        && (kind.startsWith('staged') ? unit.has_staged_changes : unit.has_unstaged_changes)
        && (kind === 'staged_on' ? !unit.integration_include_staged
          : kind === 'staged_off' ? unit.integration_include_staged
          : kind === 'unstaged_on' ? !unit.integration_include_unstaged : unit.integration_include_unstaged));
    if (!targets.length) return;
    if (kind === 'skip' && !window.confirm(`Skip all ${targets.length} included integration inputs?`)) return;
    setBulkBusy(true);
    setBulkError(null);
    try {
      for (const unit of targets) {
        if (kind === 'skip' || kind === 'unskip') {
          await runSupervisorAction(props.supervisor.id, {
            action: kind === 'skip' ? 'skip_integration_input' : 'unskip_integration_input',
            work_unit_id: unit.id,
          });
        } else {
          const isStaged = kind.startsWith('staged');
          await updateIntegrationChangeScope(
            unit,
            isStaged ? kind === 'staged_on' : unit.integration_include_staged,
            !isStaged ? kind === 'unstaged_on' : unit.integration_include_unstaged,
          );
        }
      }
      props.onActionComplete?.();
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'Bulk update failed. Some inputs may have been updated.');
      props.onActionComplete?.();
    } finally {
      setBulkBusy(false);
    }
  }

  function inputRow(unit: SupervisorWorkUnitProjection, bucket: 'ready_feature' | 'pending_feature' | 'blocked_feature' | 'skipped_feature' | 'staged_manual' | 'skipped_manual' | 'unstaged_manual') {
    const skipped = bucket === 'skipped_feature' || bucket === 'skipped_manual';
    const ready = !skipped && integrationInputIsReady(unit);
    const blocked = !skipped && ['blocked', 'failed'].includes(normalize(unit.state));
    const manual = bucket === 'staged_manual' || bucket === 'skipped_manual' || bucket === 'unstaged_manual';
    const relevant = bucket !== 'unstaged_manual';
    const canSkip = relevant && !skipped;
    const canUnskip = skipped;
    const pendingAction = pendingActions.find((pending) => pending.work_unit_id === unit.id && ['skip_integration_input', 'unskip_integration_input', 'stage_work_unit'].includes(pending.action)) ?? null;
    const busy = pendingAction !== null;
    const integrationIndex = orderedInputs.findIndex((input) => input.id === unit.id);

    return (
      <Paper
        key={`${bucket}-${unit.id}`}
        withBorder
        radius="md"
        p="sm"
        style={{
          background: 'rgba(255,255,255,0.025)',
          borderLeft: `3px solid var(--mantine-color-${skipped ? 'gray' : blocked ? 'red' : manual ? 'violet' : ready ? 'cyan' : 'yellow'}-6)`,
          opacity: skipped ? 0.78 : 1,
        }}
      >
        <Group justify="space-between" gap="sm" align="center" wrap="nowrap">
          <Stack gap={3} style={{ minWidth: 0, flex: '1 1 auto' }}>
            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
              <Badge size="xs" color={skipped ? 'gray' : ready ? 'green' : blocked ? 'red' : 'yellow'}>{skipped ? 'Skipped' : ready ? 'Ready' : blocked ? 'Blocked' : 'Pending'}</Badge>
              <Badge size="xs" color={manual ? 'violet' : 'cyan'} variant="light">{manual ? 'Manual shard' : 'Feature'}</Badge>
              {!skipped ? <Badge size="xs" color={relevant ? 'blue' : 'gray'} variant={relevant ? 'light' : 'outline'}>{relevant ? 'Integration input' : 'Not included'}</Badge> : null}
              <Text fw={850} size="sm" truncate>{unit.title}</Text>
            </Group>
            <Group gap="xs" wrap="wrap">
              <Text size="xs" c="dimmed">State: {titleCase(unit.state)}</Text>
              {unit.patch_id ? <Text size="xs" c="dimmed">Patch: {unit.patch_id.slice(0, 8)}</Text> : null}
              {unit.workflow_run_id ? <Text size="xs" c="dimmed">Workflow: {unit.workflow_run_id.slice(0, 8)}</Text> : null}
              {unit.blocked_reason ? <Text size="xs" c="red.3">{unit.blocked_reason}</Text> : null}
            </Group>
            <Group gap="md" wrap="wrap">
              <Checkbox
                size="xs"
                checked={unit.integration_include_staged}
                disabled={skipped || busy || bulkBusy || !unit.has_staged_changes}
                label={unit.has_staged_changes ? 'Staged changes' : 'No staged changes'}
                onChange={(event) => void updateIntegrationChangeScope(
                  unit,
                  event.currentTarget.checked,
                  unit.integration_include_unstaged,
                )}
              />
              <Checkbox
                size="xs"
                checked={unit.integration_include_unstaged}
                disabled={skipped || busy || bulkBusy || !unit.has_unstaged_changes}
                label={unit.has_unstaged_changes ? 'Unstaged changes' : 'No unstaged changes'}
                onChange={(event) => void updateIntegrationChangeScope(
                  unit,
                  unit.integration_include_staged,
                  event.currentTarget.checked,
                )}
              />
            </Group>
          </Stack>
          <Stack gap={4} align="center">
            <Badge size="sm" variant="light" color="blue">#{integrationIndex + 1}</Badge>
            <Group gap={4} wrap="nowrap">
              <Button
                size="compact-xs"
                variant="default"
                aria-label={`Move ${unit.title} earlier`}
                disabled={actionsBusy || draftIntegrationOrder?.saved || integrationIndex <= 0}
                onClick={() => moveIntegrationInput(unit.id, -1)}
              >
                ↑
              </Button>
              <Button
                size="compact-xs"
                variant="default"
                aria-label={`Move ${unit.title} later`}
                disabled={actionsBusy || draftIntegrationOrder?.saved || integrationIndex < 0 || integrationIndex >= orderedInputs.length - 1}
                onClick={() => moveIntegrationInput(unit.id, 1)}
              >
                ↓
              </Button>
            </Group>
          </Stack>
          {manual && canUnskip ? (
            <Button size="compact-xs" color="green" variant="outline" disabled={busy || bulkBusy} loading={busy} onClick={() => void unskipManualShard(unit)}>
              Unskip shard
            </Button>
          ) : manual ? (
            <Button size="compact-xs" color="yellow" variant="outline" disabled={!canSkip || busy || bulkBusy} loading={busy} onClick={() => void skipManualShard(unit)}>
              Skip shard
            </Button>
          ) : canUnskip ? (
            <Button size="compact-xs" color="green" variant="outline" disabled={busy || bulkBusy} loading={busy} onClick={() => void unskipFeature(unit)}>
              Unskip feature
            </Button>
          ) : (
            <Button size="compact-xs" color="yellow" variant="outline" disabled={!canSkip || busy || bulkBusy} loading={busy} onClick={() => void skipFeature(unit)}>
              Skip feature
            </Button>
          )}
        </Group>
      </Paper>
    );
  }

  return (
    <>
      <Paper
        withBorder
        radius="md"
        px="md"
        py="sm"
        role="button"
        tabIndex={0}
        aria-label="View integration input readiness details"
        onClick={() => setOpened(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpened(true);
          }
        }}
        style={{
          width: '100%',
          cursor: 'pointer',
          background: 'linear-gradient(110deg, rgba(36, 47, 47, 0.42), rgba(255,255,255,0.018))',
          borderColor: 'rgba(255,255,255,0.12)',
        }}
      >
        <Stack gap="xs">
          <Group justify="space-between" align="center" gap="md" wrap="wrap">
            <Group gap="md" align="center" wrap="wrap" style={{ flex: '1 1 auto', minWidth: 0 }}>
              <Text size="xs" fw={800} c="gray.3" tt="uppercase">Integration inputs</Text>
              <IntegrationReadinessSummary model={model} />
            </Group>
            <Group gap="md" align="center" wrap="nowrap">
              <Text fw={900} size="sm" style={{ whiteSpace: 'nowrap' }}>{model.readyPct}% ready</Text>
              <Text size="xs" c="gray.4" style={{ whiteSpace: 'nowrap' }}>Manage inputs →</Text>
            </Group>
          </Group>
          <IntegrationReadinessProgress model={model} />
        </Stack>
      </Paper>

      <Modal
        opened={opened}
        onClose={() => {
          if (integrationOrderDirty && !window.confirm('Discard unsaved integration order?')) return;
          setDraftIntegrationOrder(null);
          setOpened(false);
        }}
        title="Integration input readiness"
        size="calc(100vw - 48px)"
        centered
        padding="md"
        scrollAreaComponent={ScrollArea.Autosize}
        styles={{
          content: { width: '100%', maxHeight: 'calc(100dvh - 48px)', display: 'flex', flexDirection: 'column' },
          body: { minHeight: 0, overflowY: 'auto', flex: '1 1 auto' },
          header: { flexShrink: 0 },
        }}
      >
        <Stack gap="md" style={{ minWidth: 0, width: '100%' }}>
          <IntegrationReadinessSummary model={model} />
          <IntegrationReadinessProgress model={model} />
          <Group gap="xs" wrap="wrap" aria-label="Bulk integration input actions">
            <Button size="compact-xs" variant="light" color="yellow" disabled={actionsBusy || includedInputs.length === 0} onClick={() => void bulkUpdate('skip')}>Skip all</Button>
            <Button size="compact-xs" variant="light" color="green" disabled={actionsBusy || skippedInputs.length === 0} onClick={() => void bulkUpdate('unskip')}>Unskip all</Button>
            <Button size="compact-xs" variant="default" disabled={actionsBusy || !inputs.some((u) => !integrationInputIsSkipped(u) && u.has_staged_changes && !u.integration_include_staged)} onClick={() => void bulkUpdate('staged_on')}>Include all staged</Button>
            <Button size="compact-xs" variant="default" disabled={actionsBusy || !inputs.some((u) => !integrationInputIsSkipped(u) && u.has_staged_changes && u.integration_include_staged)} onClick={() => void bulkUpdate('staged_off')}>Exclude all staged</Button>
            <Button size="compact-xs" variant="default" disabled={actionsBusy || !inputs.some((u) => !integrationInputIsSkipped(u) && u.has_unstaged_changes && !u.integration_include_unstaged)} onClick={() => void bulkUpdate('unstaged_on')}>Include all unstaged</Button>
            <Button size="compact-xs" variant="default" disabled={actionsBusy || !inputs.some((u) => !integrationInputIsSkipped(u) && u.has_unstaged_changes && u.integration_include_unstaged)} onClick={() => void bulkUpdate('unstaged_off')}>Exclude all unstaged</Button>
          </Group>
          <Group gap="xs" justify="flex-end">
            {integrationOrderDirty ? <Badge color="yellow" variant="light">Unsaved order</Badge> : null}
            {draftIntegrationOrder?.saved ? <Badge color="green" variant="light">Order saved</Badge> : null}
            <Button size="xs" variant="default" disabled={!draftIntegrationOrder || reorderBusy} onClick={() => setDraftIntegrationOrder(null)}>Discard order</Button>
            <Button size="xs" loading={reorderBusy} disabled={!integrationOrderDirty || actionsBusy || integrationOrderConflict} onClick={() => void saveIntegrationOrder()}>Save order</Button>
          </Group>
          {integrationOrderConflict ? <Alert color="yellow">Integration order changed remotely. Discard the draft to load the current order.</Alert> : null}
          {bulkError ? <Alert color="red" title="Bulk update incomplete">{bulkError}</Alert> : null}

          <Stack gap="sm" style={{ minWidth: 0, width: '100%' }}>
            <Group justify="space-between" align="center" gap="sm" wrap="wrap">
              <Group gap="xs" wrap="wrap">
                <Text fw={800} size="sm">Integration inputs ({model.relevantTotal + model.skippedTotal})</Text>
              </Group>
              <Text size="xs" c="dimmed">Patches apply sequentially in the displayed order. Use ↑ and ↓ to change precedence.</Text>
            </Group>
            <ScrollArea.Autosize mah="calc(100dvh - 300px)" type="auto" offsetScrollbars style={{ width: '100%', minWidth: 0 }}>
              <Box
                pr="xs"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: 'var(--mantine-spacing-sm)',
                  alignItems: 'stretch',
                  width: '100%',
                  minWidth: 0,
                }}
              >
                {orderedInputs.map((unit) => {
                  const manual = (unit.workflow_type ?? unit.kind) === 'manual';
                  const skipped = integrationInputIsSkipped(unit);
                  return inputRow(unit, manual
                    ? skipped ? 'skipped_manual' : 'staged_manual'
                    : skipped ? 'skipped_feature'
                    : ['blocked', 'failed'].includes(normalize(unit.state)) ? 'blocked_feature'
                    : integrationInputIsReady(unit) ? 'ready_feature' : 'pending_feature');
                })}
                {model.stagedFeatures.length === 0 && model.manualStaged.length === 0 ? (
                  <Text size="sm" c="dimmed" ta="center" py="md" style={{ gridColumn: '1 / -1' }}>No inputs are currently staged for integration.</Text>
                ) : null}
              </Box>
            </ScrollArea.Autosize>
          </Stack>
        </Stack>
      </Modal>
    </>
  );
}

function ManualPoolWorkflowList(props: {
  units: SupervisorWorkUnitProjection[];
  supervisor: SupervisorProjection;
  navigate?: (path: string) => void;
  onActionComplete?: () => void;
}) {
  const staged = props.units.filter(manualShardIsStaged);
  const unstaged = props.units.filter((unit) => !manualShardIsStaged(unit));
  const pendingActions = usePendingSupervisorActions(props.supervisor.id);
  const pendingManualCreates = pendingActions.filter(
    (pending) => pending.request.action === 'create_work_unit' && pending.request.pool_kind === 'manual'
  );
  const pendingManualNames = pendingManualCreates
    .map((pending) => pending.request.action === 'create_work_unit' ? pending.request.name.trim() : '')
    .filter((name) => name && !unstaged.some((unit) => unit.title === name));
  const visibleUnstagedCount = unstaged.length + pendingManualNames.length;

  return (
    <Stack gap="sm">
      {visibleUnstagedCount > 0 ? (
        <Stack gap="xs">
          <Group gap="xs">
            <Text fw={900} size="xs" tt="uppercase" c="gray.3">Unstaged manual workflows</Text>
            <Badge size="xs" color="gray" variant="outline">Not in integration input</Badge>
            <Badge size="xs" color="gray">{visibleUnstagedCount}</Badge>
          </Group>
          {unstaged.map((unit) => (
            <WorkflowProjectionCard key={unit.id} unit={unit} supervisor={props.supervisor} compact navigate={props.navigate} onActionComplete={props.onActionComplete} />
          ))}
          {pendingManualNames.map((name) => (
            <Card
              key={`pending-manual:${name}`}
              withBorder
              radius="lg"
              p="sm"
              style={{
                marginLeft: 16,
                background: 'linear-gradient(135deg, rgba(39, 42, 48, 0.96), rgba(31, 34, 39, 0.94))',
                borderColor: 'var(--mantine-color-yellow-7)',
              }}
            >
              <Stack gap="sm">
                <Box
                  px="xs"
                  py={6}
                  style={{
                    border: '1px solid rgba(250, 176, 5, 0.46)',
                    borderRadius: 'var(--mantine-radius-sm)',
                    backgroundColor: 'rgba(250, 176, 5, 0.10)',
                    boxShadow: 'inset 2px 0 0 rgba(250, 176, 5, 0.78)',
                  }}
                >
                  <Group gap="xs" wrap="nowrap">
                    <Badge color="yellow" variant="filled">
                      <Group gap={5} wrap="nowrap">
                        <Loader size={10} color="white" />
                        <span>Creating</span>
                      </Group>
                    </Badge>
                    <Text fw={900} size="md" c="gray.0" truncate>{name}</Text>
                  </Group>
                </Box>
                <Text size="sm" c="dimmed" px="xs">Creating manual workflow...</Text>
              </Stack>
            </Card>
          ))}
        </Stack>
      ) : null}

      {staged.length > 0 ? (
        <Stack gap="xs">
          <Group gap="xs">
            <Text fw={900} size="xs" tt="uppercase" c="green.2">Staged manual workflows</Text>
            <Badge size="xs" color="green" variant="light">Relevant to integration</Badge>
            <Badge size="xs" color="green">{staged.length}</Badge>
          </Group>
          {staged.map((unit) => (
            <WorkflowProjectionCard key={unit.id} unit={unit} supervisor={props.supervisor} compact navigate={props.navigate} onActionComplete={props.onActionComplete} />
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}

function WorkPoolActionRail(props: { groupKey: string; units: SupervisorWorkUnitProjection[]; supervisor: SupervisorProjection; templateOptions: TemplateOption[]; navigate?: (path: string) => void; onOpenPlanner?: (supervisor: SupervisorProjection, options?: OpenPlannerOptions) => void; onActionComplete?: () => void }) {
  const childRunning = props.units.some((unit) => unit.state === 'running');
  const poolRunning = props.groupKey === 'feature' && props.supervisor.status === 'running_children';
  const poolPaused = props.groupKey === 'feature' && props.supervisor.status === 'paused';
  const running = props.groupKey === 'feature' ? poolRunning : childRunning;
  const queued = props.units.some((unit) => unit.state === 'queued');
  const waiting = props.units.some((unit) => unit.state === 'waiting');
  const settings = poolSetting(props.supervisor, props.groupKey);
  const selectedTemplate = settings.template_id ?? null;
  const pendingActions = usePendingSupervisorActions(props.supervisor.id);
  const manualBusy = pendingActions.some((pending) => pending.action === 'create_work_unit' && pending.request.action === 'create_work_unit' && pending.request.pool_kind === 'manual');
  const featurePoolBusy = pendingActions.some((pending) => pending.action === 'pause_feature_pool' || pending.action === 'resume_feature_pool');
  const [manualNameOpen, setManualNameOpen] = useState(false);
  const [manualName, setManualName] = useState('');
  async function updateSettings(patch: SupervisorPoolConfig) {
    const config = nextSupervisorConfig(props.supervisor, props.groupKey, patch);
    await runSupervisorAction(props.supervisor.id, { action: 'update_supervisor_config', config: config as Record<string, unknown> });
    props.onActionComplete?.();
  }
  const poolControls = <PoolControls groupKey={props.groupKey} templateOptions={props.templateOptions} settings={settings} onSettingsChange={(patch) => void updateSettings(patch)} />;

  async function createManualShard() {
    const name = manualName.trim() || `Manual shard ${props.units.length + 1}`;
    await runSupervisorAction(props.supervisor.id, {
      action: 'create_work_unit',
      pool_kind: 'manual',
      name,
      template_id: selectedTemplate
    });
    setManualName('');
    setManualNameOpen(false);
    props.onActionComplete?.();
  }

  async function runFeaturePoolAction() {
    if (featurePoolBusy) return;
    await runSupervisorAction(props.supervisor.id, {
      action: running ? 'pause_feature_pool' : 'resume_feature_pool',
    });
    props.onActionComplete?.();
  }

  if (props.groupKey === 'integration') {
    const readiness = integrationReadinessModel(props.supervisor);
    const canRunIntegration = readiness.relevantTotal > 0 && readiness.readyTotal === readiness.relevantTotal && !running;
    const integrationWorkUnitId = `${props.supervisor.id}:integration`;
    const integrationBusy = pendingActions.some((pending) => pending.action === 'start_work_unit' && pending.work_unit_id === integrationWorkUnitId);
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        {poolControls}
        <Button size="xs" variant="default" loading={integrationBusy} disabled={!canRunIntegration || integrationBusy} onClick={() => void runSupervisorAction(props.supervisor.id, { action: 'start_work_unit', work_unit_id: integrationWorkUnitId }).then(() => props.onActionComplete?.())}>Run integration</Button>
      </Group>
    );
  }

  if (props.groupKey === 'feature') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        {poolControls}
        <Button
          size="xs"
          variant="light"
          onClick={() => props.onOpenPlanner?.(props.supervisor, { selectFeature: true })}
        >
          Manage queue
        </Button>
        <Button
          size="xs"
          variant="default"
          loading={featurePoolBusy}
          disabled={featurePoolBusy || (!running && !queued && !waiting && !poolPaused)}
          onClick={() => void runFeaturePoolAction()}
        >
          {featurePoolBusy
            ? running ? 'Pausing…' : 'Starting…'
            : running ? 'Pause' : 'Run'}
        </Button>
      </Group>
    );
  }

  if (props.groupKey === 'refine') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        {poolControls}
        <Button size="xs" variant="light" onClick={() => props.onOpenPlanner?.(props.supervisor, { refinementTemplateId: selectedTemplate })}>Refine feature</Button>
      </Group>
    );
  }

  if (props.groupKey === 'manual') {
    return (
      <Group gap="xs" align="center" wrap="nowrap">
        {poolControls}
        {manualNameOpen ? (
          <Stack gap="xs" miw={280}>
            <TextInput
              size="xs"
              placeholder="Work unit name"
              value={manualName}
              onChange={(event) => setManualName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void createManualShard();
                if (event.key === 'Escape') {
                  setManualName('');
                  setManualNameOpen(false);
                }
              }}
            />
            <Group gap="xs">
              <Button size="xs" variant="light" loading={manualBusy} onClick={() => void createManualShard()}>Create</Button>
              <Button size="xs" variant="subtle" onClick={() => { setManualName(''); setManualNameOpen(false); }}>Cancel</Button>
            </Group>
          </Stack>
        ) : (
          <Button size="xs" variant="light" onClick={() => setManualNameOpen(true)}>New work unit</Button>
        )}
      </Group>
    );
  }

  return (
    <Group gap="xs">
      <Button size="xs" variant="default" disabled={props.units.length === 0}>Run</Button>
      <Button size="xs" variant="default" disabled={props.units.length === 0}>Pause</Button>
    </Group>
  );
}

function WorkPoolProjectionSection(props: {
  groupKey: string;
  title: string;
  description: string;
  empty: string;
  units: SupervisorWorkUnitProjection[];
  supervisor: SupervisorProjection;
  navigate?: (path: string) => void;
  onOpenPlanner?: (supervisor: SupervisorProjection, options?: OpenPlannerOptions) => void;
  onActionComplete?: () => void;
  templateOptions: TemplateOption[];
}) {
  return (
    <Box py="sm" style={{ borderTop: '1px solid rgba(255,255,255,0.10)' }}>
      <Stack gap="sm">
        <Stack
          gap={props.groupKey === 'integration' ? 'xs' : 0}
          px="xs"
          py={6}
          style={{
            background: 'linear-gradient(90deg, rgba(255,255,255,0.045), rgba(255,255,255,0.015), transparent)',
            borderLeft: '3px solid rgba(255,255,255,0.20)',
          }}
        >
          <Group justify="space-between" align="center" wrap="nowrap">
            <Group gap="md" align="center" wrap="nowrap" style={{ minWidth: 0, flex: '1 1 auto' }}>
              <Stack gap={1} style={{ minWidth: 240 }}>
                <Group gap="xs">
                  <Text fw={950} size="md" tt="uppercase" c="gray.0">{props.title}</Text>
                  <Badge color={props.units.length > 0 ? 'cyan' : 'gray'} variant="filled">{props.units.length}</Badge>
                  {props.groupKey === 'feature' ? <Badge color={tone(props.supervisor.status)} variant="light">{titleCase(props.supervisor.status)}</Badge> : null}
                </Group>
                {props.groupKey === 'integration' ? null : <Text size="xs" c="gray.4">{props.units.length > 0 ? props.description : props.empty}</Text>}
              </Stack>
            </Group>
            <WorkPoolActionRail groupKey={props.groupKey} units={props.units} supervisor={props.supervisor} templateOptions={props.templateOptions} navigate={props.navigate} onOpenPlanner={props.onOpenPlanner} onActionComplete={props.onActionComplete} />
          </Group>

          {props.groupKey === 'integration' ? (
            <IntegrationReadinessBar supervisor={props.supervisor} onActionComplete={props.onActionComplete} expanded />
          ) : null}
        </Stack>

        {props.units.length > 0 ? (
          props.groupKey === 'manual' ? (
            <ManualPoolWorkflowList units={props.units} supervisor={props.supervisor} navigate={props.navigate} onActionComplete={props.onActionComplete} />
          ) : (
            <Stack gap="sm">
              {props.units.map((unit) => (
                <WorkflowProjectionCard key={unit.id} unit={unit} supervisor={props.supervisor} compact navigate={props.navigate} onActionComplete={props.onActionComplete} />
              ))}
            </Stack>
          )
        ) : null}
      </Stack>
    </Box>
  );
}

function IntegrationProjectionSection(props: { supervisor: SupervisorProjection; units: SupervisorWorkUnitProjection[]; templateOptions: TemplateOption[]; navigate?: (path: string) => void; onActionComplete?: () => void }) {
  return (
    <WorkPoolProjectionSection
      groupKey="integration"
      title="Integration pool"
      description="Integration work starts when feature patches are ready."
      empty="No integration work is currently active."
      units={props.units}
      supervisor={props.supervisor}
      templateOptions={props.templateOptions}
      navigate={props.navigate}
      onActionComplete={props.onActionComplete}
    />
  );
}

function TopologyMap(props: { supervisor: SupervisorProjection; templateOptions: TemplateOption[]; navigate?: (path: string) => void; onOpenPlanner?: (supervisor: SupervisorProjection, options?: OpenPlannerOptions) => void; onActionComplete?: () => void }) {
  const { supervisor, navigate } = props;
  const development = supervisor.work_units.filter((unit) => unit.kind !== 'integration');
  const integration = supervisor.work_units.filter((unit) => unit.kind === 'integration');

  return (
    <Box>
      <Stack gap="xs">
          {WORK_POOL_GROUPS.map((group) => (
            <WorkPoolProjectionSection
              key={group.key}
              groupKey={group.key}
              title={group.title}
              description={group.description}
              empty={group.empty}
              units={development.filter((unit) => (unit.workflow_type ?? unit.kind) === group.key)}
              supervisor={supervisor}
              templateOptions={props.templateOptions}
              navigate={navigate}
              onOpenPlanner={props.onOpenPlanner}
              onActionComplete={props.onActionComplete}
            />
          ))}

          <IntegrationProjectionSection supervisor={supervisor} units={integration} templateOptions={props.templateOptions} navigate={navigate} onActionComplete={props.onActionComplete} />
      </Stack>
    </Box>
  );
}

function SupervisorPlannerOptionsModal(props: {
  opened: boolean;
  supervisor: SupervisorProjection | null;
  onClose: () => void;
  onApplied: () => Promise<void> | void;
  onError?: (message: string) => void;
}) {
  const supervisor = props.supervisor;
  const [planners, setPlanners] = useState<PlannerWorkspace[]>([]);
  const [selectedPlannerId, setSelectedPlannerId] = useState<string | null>(null);
  const [newPlannerTitle, setNewPlannerTitle] = useState('');
  const [loading, setLoading] = useState(false);

  const supervisorSelectedPlannerId = supervisor?.selected_planner_id ?? null;

  async function load() {
    if (!supervisor) return;
    setLoading(true);
    try {
      const rows = await listPlanners(supervisor.root_repo_path);
      setPlanners(rows);
      setSelectedPlannerId(supervisorSelectedPlannerId);
      setNewPlannerTitle((current) => current.trim() || `${supervisor.title || 'Supervisor'} Planner`);
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!props.opened) return;
    setSelectedPlannerId(supervisorSelectedPlannerId);
    void load();
  }, [props.opened, supervisor?.id, supervisorSelectedPlannerId]);

  async function assignPlanner() {
    if (!supervisor || !selectedPlannerId) return;
    setLoading(true);
    try {
      await runSupervisorAction(supervisor.id, {
        action: 'select_planner',
        planner_id: selectedPlannerId,
      });
      await props.onApplied();
      props.onClose();
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function createSupervisorPlanner() {
    if (!supervisor) return;
    const title = newPlannerTitle.trim() || `${supervisor.title || 'Supervisor'} Planner`;
    setLoading(true);
    try {
      const planner = await createPlanner({
        repo_ref: supervisor.root_repo_path,
        title,
        make_default: false,
        features: [],
      });
      const rows = await listPlanners(supervisor.root_repo_path);
      setPlanners(rows.some((row) => row.id === planner.id) ? rows : [planner, ...rows]);
      setSelectedPlannerId(planner.id);
      setNewPlannerTitle('');
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function deleteSelectedPlanner() {
    if (!supervisor || !selectedPlannerId) return;
    const planner = planners.find((item) => item.id === selectedPlannerId);
    if (!planner) return;
    const confirmed = window.confirm(`Delete planner "${planner.title}"? This removes the planner feature log and cannot be undone.`);
    if (!confirmed) return;
    setLoading(true);
    try {
      await deletePlannerApi(planner.id);
      const rows = await listPlanners(supervisor.root_repo_path);
      setPlanners(rows);
      setSelectedPlannerId(rows.find((row) => row.id === supervisorSelectedPlannerId)?.id ?? rows.find((row) => row.is_default)?.id ?? rows[0]?.id ?? null);
      await props.onApplied();
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal opened={props.opened} onClose={props.onClose} title="Supervisor planner options" centered size="lg" zIndex={360}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          The supervisor owns the active planner assignment. Planner options only create/delete planner logs; assigning one writes to supervisor state.
        </Text>
        <Select
          label="Supervisor selected planner"
          placeholder="Select planner for this supervisor"
          value={selectedPlannerId}
          onChange={setSelectedPlannerId}
          data={planners.map((planner) => {
            const featureCount = planner.feature_count ?? planner.features?.length ?? 0;
            return {
              value: planner.id,
              label: `${planner.title} · ${featureCount} feature${featureCount === 1 ? '' : 's'}${planner.id === supervisorSelectedPlannerId ? ' · current' : ''}`,
            };
          })}
          searchable
          comboboxProps={{ withinPortal: true, zIndex: 700 }}
          disabled={loading || !supervisor}
        />
        <Group justify="space-between" align="end" wrap="nowrap">
          <TextInput
            label="New planner name"
            value={newPlannerTitle}
            onChange={(event) => setNewPlannerTitle(event.currentTarget.value)}
            style={{ flex: 1 }}
          />
          <Button size="xs" variant="light" onClick={() => void createSupervisorPlanner()} loading={loading} disabled={!supervisor}>Create planner</Button>
        </Group>
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Button size="xs" color="red" variant="light" onClick={() => void deleteSelectedPlanner()} loading={loading} disabled={!selectedPlannerId || selectedPlannerId === supervisorSelectedPlannerId}>
            Delete selected planner
          </Button>
          <Group gap="xs" wrap="nowrap">
            <Button size="xs" variant="default" onClick={props.onClose}>Cancel</Button>
            <Button size="xs" onClick={() => void assignPlanner()} loading={loading} disabled={!selectedPlannerId || selectedPlannerId === supervisorSelectedPlannerId}>
              Assign to supervisor
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

function SupervisorCockpit(props: { supervisor: SupervisorProjection; templateOptions: TemplateOption[]; navigate?: (path: string) => void; onOpenPlanner?: (supervisor: SupervisorProjection, options?: OpenPlannerOptions) => void; onOpenPlannerOptions?: (supervisor: SupervisorProjection) => void; onActionComplete?: () => void }) {
  const { supervisor, navigate } = props;
  const waiting = supervisor.work_units.filter((unit) => unit.state === 'waiting').length;
  const failed = supervisor.work_units.filter((unit) => unit.state === 'failed').length;
  const integrationState = String(supervisor.integration?.state ?? 'idle');
  const pendingActions = usePendingSupervisorActions(supervisor.id);
  const [impactOpen, setImpactOpen] = useState(false);

  return (
    <AppSurface p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Group gap="xs" wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
            <Text fw={950} size="xl" c="gray.0" truncate>
              {supervisor.title}
            </Text>
            <Badge variant="outline">{supervisor.work_units.length} work units</Badge>
            <Badge color={waiting > 0 ? 'yellow' : 'gray'} variant="outline">{waiting} waiting</Badge>
            <Badge color={failed > 0 ? 'red' : 'gray'} variant="outline">{failed} blocked</Badge>
            <Text
              size="xs"
              c="dimmed"
              truncate
              style={{ minWidth: 120, maxWidth: 360 }}
            >
              {compactPath(supervisor.root_repo_path)}
            </Text>
            {pendingActions.map((pending) => (
              <Badge key={pending.id} color={pendingSupervisorActionTone(pending)} variant="light" size="sm">
                <Group gap={6} wrap="nowrap">
                  <Loader size={10} />
                  <span>{pendingSupervisorActionLabel(pending)}</span>
                </Group>
              </Badge>
            ))}
          </Group>

          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <AppHeaderAction onClick={() => props.onOpenPlannerOptions?.(supervisor)}>
              Planner options
            </AppHeaderAction>
            <AppHeaderAction onClick={() => setImpactOpen(value => !value)}>
              {impactOpen ? 'Hide impact' : 'Supervisor impact'}
            </AppHeaderAction>
          </Group>
        </Group>

        <Divider color="rgba(139,148,158,0.20)" />

        {impactOpen ? (
          <SupervisorImpactPanel supervisorId={supervisor.id} navigate={navigate} />
        ) : (
          <TopologyMap supervisor={supervisor} templateOptions={props.templateOptions} navigate={navigate} onOpenPlanner={props.onOpenPlanner} onActionComplete={props.onActionComplete} />
        )}
      </Stack>
    </AppSurface>
  );
}

type SupervisorUrlState = {
  supervisorIds: string[];
  stateFilter: string | null;
  kindFilter: string | null;
  includeDeleted: boolean;
};

function readSupervisorUrlState(): SupervisorUrlState {
  const params = new URLSearchParams(window.location.search);
  const supervisorIds = (params.get('ids') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  return {
    supervisorIds: [...new Set(supervisorIds)],
    stateFilter: params.get('state') || null,
    kindFilter: params.get('kind') || null,
    includeDeleted: params.get('deleted') === '1',
  };
}

function writeSupervisorUrlState(state: SupervisorUrlState) {
  const url = new URL(window.location.href);

  if (state.supervisorIds.length > 0) url.searchParams.set('ids', state.supervisorIds.join(','));
  else url.searchParams.delete('ids');

  if (state.stateFilter) url.searchParams.set('state', state.stateFilter);
  else url.searchParams.delete('state');

  if (state.kindFilter) url.searchParams.set('kind', state.kindFilter);
  else url.searchParams.delete('kind');

  if (state.includeDeleted) url.searchParams.set('deleted', '1');
  else url.searchParams.delete('deleted');

  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

function MissionBar(props: {
  supervisorOptions: SupervisorListItem[];
  supervisorIds: string[];
  stateFilter: string | null;
  kindFilter: string | null;
  includeDeleted: boolean;
  controlsOpen: boolean;
  setSupervisorIds: (value: string[]) => void;
  setStateFilter: (value: string | null) => void;
  setKindFilter: (value: string | null) => void;
  setIncludeDeleted: (value: boolean) => void;
  setControlsOpen: (value: boolean) => void;
  onOpenSupervisorManagement: () => void;
  navigate?: (path: string) => void;
}) {
  const supervisorOptions = props.supervisorOptions.map((supervisor) => ({
    value: supervisor.id,
    label: supervisor.title || supervisor.id.slice(0, 8),
  }));
  const stateOptions = [
    { value: 'draft', label: 'Draft' },
    { value: 'queued', label: 'Queued' },
    { value: 'running', label: 'Running' },
    { value: 'waiting', label: 'Waiting' },
    { value: 'paused', label: 'Paused' },
    { value: 'success', label: 'Complete' },
    { value: 'error', label: 'Error' },
    { value: 'cancelled', label: 'Cancelled' },
  ];
  const kindOptions = ['refine', 'feature', 'manual', 'integration'].map((value) => ({ value, label: `${titleCase(value)} pool` }));

  function navigate(next: AppHeaderView) {
    if (next === 'workflows') props.navigate?.('/workflows');
    else if (next === 'templates') props.navigate?.('/templates');
    else if (next === 'runtime') props.navigate?.('/runtime');
    else props.navigate?.('/supervisors');
  }

  return (
    <AppHeader
      active="supervisor"
      onChange={navigate}
      onActiveTabClick={() => props.setControlsOpen(!props.controlsOpen)}
      actions={(
        <>
          <Badge size="sm" variant="light" color="gray">
            {props.supervisorIds.length > 0
              ? `${props.supervisorIds.length} selected`
              : 'All supervisors'}
          </Badge>
          <AppHeaderAction onClick={() => props.setControlsOpen(!props.controlsOpen)}>
            Supervisor config
          </AppHeaderAction>
        </>
      )}
    >
      {props.controlsOpen ? (
        <Group justify="space-between" align="flex-end" gap="sm" wrap="wrap">
          <Group gap="xs" align="flex-end" wrap="wrap" style={{ flex: 1 }}>
            <MultiSelect
              label="Supervisors"
              placeholder="All supervisors"
              data={supervisorOptions}
              value={props.supervisorIds}
              onChange={props.setSupervisorIds}
              searchable
              clearable
              hidePickedOptions
              w={360}
              maw="100%"
            />
            <Select
              label="State"
              placeholder="All states"
              data={stateOptions}
              value={props.stateFilter}
              onChange={props.setStateFilter}
              clearable
              w={150}
            />
            <Select
              label="Kind"
              placeholder="All work kinds"
              data={kindOptions}
              value={props.kindFilter}
              onChange={props.setKindFilter}
              clearable
              w={180}
            />
            <Checkbox
              mb={8}
              label="Deleted references"
              checked={props.includeDeleted}
              onChange={(event) => props.setIncludeDeleted(event.currentTarget.checked)}
            />
          </Group>
          <AppHeaderAction onClick={props.onOpenSupervisorManagement}>
            Manage supervisors
          </AppHeaderAction>
        </Group>
      ) : null}
    </AppHeader>
  );
}

const pageShellStyle: CSSProperties = {
  minHeight: '100vh',
  background: 'transparent',
};

function DequeueFeatureModal(props: {
  opened: boolean;
  feature: { feature_id: string; title: string; current_workflow_run_id?: string | null; development_state?: string | null; has_development_diff?: boolean | null } | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const hasWorkflow = Boolean(props.feature?.current_workflow_run_id);
  const hasDevelopmentDiff = Boolean(props.feature?.has_development_diff);
  const developmentState = props.feature?.development_state ?? 'queued';

  async function confirm() {
    setSubmitting(true);
    try {
      await props.onConfirm();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal opened={props.opened} onClose={props.onClose} title="Remove from queue" centered zIndex={340}>
      <Stack gap="sm">
        <Text size="sm">
          Remove <Text span fw={800}>{props.feature?.title ?? 'this feature'}</Text> from this supervisor queue.
        </Text>
        {hasDevelopmentDiff ? (
          <Alert color="yellow" title="Workspace changes found">
            Unqueue releases the planner feature from this supervisor. Backend reconciliation removes its workflow/workspace state and discards local file changes. The planner feature itself is not deleted.
          </Alert>
        ) : hasWorkflow ? (
          <Text size="sm" c="dimmed">This releases the planner feature from the supervisor queue. Backend reconciliation will remove the associated workflow state. The planner feature itself is not deleted.</Text>
        ) : (
          <Text size="sm" c="dimmed">Unqueue removes this feature from the supervisor queue. The planner feature itself is not deleted.</Text>
        )}
        <Group gap="xs">
          <Badge size="xs" color="gray">{titleCase(developmentState)}</Badge>
          {props.feature?.current_workflow_run_id ? <Badge size="xs" color="blue">Workflow exists</Badge> : null}
        </Group>
        <Group justify="flex-end" gap="xs">
          <Button size="xs" variant="default" onClick={props.onClose} disabled={submitting}>Cancel</Button>
          <Button size="xs" color="red" onClick={() => void confirm()} loading={submitting}>Unqueue</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function FeatureQueueModal(props: {
  opened: boolean;
  supervisor: SupervisorProjection | null;
  onClose: () => void;
  onApplied: () => Promise<void>;
}) {
  const supervisor = props.supervisor;
  const supervisorId = supervisor?.id ?? null;
  const [queue, setQueue] = useState<SupervisorQueueProjection | null>(null);
  const [queuedFeatures, setQueuedFeatures] = useState<SupervisorQueuedFeature[]>([]);
  const [featureOrderDraft, setFeatureOrderDraft] = useState<string[] | null>(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [plannerOptions, setPlannerOptions] = useState<PlannerWorkspace[]>([]);
  const selectedPlannerId = queue?.current_planner_id ?? null;
  const [dequeueFeature, setDequeueFeature] = useState<SupervisorQueueProjection['items'][number] | null>(null);
  const queuedFeaturesRef = useRef<SupervisorQueuedFeature[]>([]);
  const queueWriteRef = useRef<Promise<void>>(Promise.resolve());

  function updateQueuedFeatures(next: SupervisorQueuedFeature[]) {
    queuedFeaturesRef.current = next;
    setQueuedFeatures(next);
  }

  const uniquePlannerOptions = useMemo(() => {
    const seen = new Set<string>();
    return plannerOptions.filter((planner) => {
      const id = planner.id.trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [plannerOptions]);

  useEffect(() => {
    let cancelled = false;
    if (!props.opened || !supervisorId) {
      setQueue(null);
      updateQueuedFeatures([]);
      setQueueError(null);
      return () => {
        cancelled = true;
      };
    }
    setQueueLoading(true);
    setQueueError(null);
    void getSupervisorQueue(supervisorId)
      .then((next) => {
        if (cancelled) return;
        setQueue(next);
        updateQueuedFeatures(next.queued_features ?? []);
        const nextPlanners = next.planners ?? [];
        setPlannerOptions(nextPlanners.map((planner): PlannerWorkspace => ({
          id: planner.id,
          repo_ref: planner.root_repo_path,
          title: planner.title,
          is_default: planner.is_default,
          feature_count: planner.feature_count ?? 0,
          features: [],
          created_at: planner.created_at ?? '',
          updated_at: planner.updated_at ?? '',
        })));
      })
      .catch((err) => {
        if (!cancelled) setQueueError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setQueueLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.opened, supervisorId]);

  const persistedFeatureIds = queuedFeatures.map((item) => item.feature_id);
  const selectedIds = featureOrderDraft ?? persistedFeatureIds;
  const featureOrderDirty = featureOrderDraft !== null && selectedIds.join('|') !== persistedFeatureIds.join('|');
  const selectedSet = new Set(selectedIds);
  const rawItems = queue?.items ?? [];
  const items = useMemo(() => {
    const queueIndex = new Map(selectedIds.map((id, index) => [id, index]));
    return [...rawItems].sort((left, right) => {
      const leftQueued = queueIndex.has(left.feature_id);
      const rightQueued = queueIndex.has(right.feature_id);
      if (leftQueued && rightQueued) return (queueIndex.get(left.feature_id) ?? 0) - (queueIndex.get(right.feature_id) ?? 0);
      if (leftQueued !== rightQueued) return leftQueued ? -1 : 1;
      return 0;
    });
  }, [rawItems, selectedIds]);

  function latestQueueItem(featureId: string) {
    return items.find((item) => item.feature_id === featureId) ?? null;
  }

  async function autoDeleteDequeue(item: SupervisorQueueProjection['items'][number]) {
    if (!supervisor) return;

    await persistQueueSelection(
      queuedFeaturesRef.current.filter(
        (queued) => queued.feature_id !== item.feature_id,
      ),
    );
  }

  async function persistQueueSelection(nextQueuedFeatures: SupervisorQueuedFeature[]) {
    if (!supervisor || featureOrderDirty) return;

    const previousQueuedFeatures = queuedFeaturesRef.current;
    const uniqueQueuedFeatures = nextQueuedFeatures.filter(
      (item, index, rows) =>
        item.feature_id
        && item.planner_id
        && rows.findIndex(
          (candidate) => candidate.feature_id === item.feature_id && candidate.planner_id === item.planner_id,
        ) === index,
    );

    const keyOf = (item: SupervisorQueuedFeature) => `${item.planner_id}:${item.feature_id}`;
    const previousKeys = new Set(previousQueuedFeatures.map(keyOf));
    const nextKeys = new Set(uniqueQueuedFeatures.map(keyOf));
    const removed = previousQueuedFeatures.filter((item) => !nextKeys.has(keyOf(item)));
    const added = uniqueQueuedFeatures.filter((item) => !previousKeys.has(keyOf(item)));

    updateQueuedFeatures(uniqueQueuedFeatures);
    setQueueLoading(true);
    setQueueError(null);

    const write = async () => {
      try {
        for (const item of removed) {
          await runSupervisorAction(supervisor.id, {
            action: 'dequeue_feature',
            planner_id: item.planner_id,
            feature_id: item.feature_id,
          });
        }

        for (const item of added) {
          await runSupervisorAction(supervisor.id, {
            action: 'enqueue_feature',
            planner_id: item.planner_id,
            feature_id: item.feature_id,
          });
        }

        await runSupervisorAction(supervisor.id, {
          action: 'reorder_feature_pool',
          feature_ids: uniqueQueuedFeatures.map((item) => item.feature_id),
        });

        const next = await getSupervisorQueue(supervisor.id);
        setQueue(next);
        updateQueuedFeatures(next.queued_features ?? []);
        await props.onApplied();
      } catch (err) {
        setQueueError(err instanceof Error ? err.message : String(err));
        try {
          const canonical = await getSupervisorQueue(supervisor.id);
          setQueue(canonical);
          updateQueuedFeatures(canonical.queued_features ?? []);
        } catch {
          updateQueuedFeatures(previousQueuedFeatures);
        }
      }
    };

    queueWriteRef.current = queueWriteRef.current.then(write, write);
    try {
      await queueWriteRef.current;
    } finally {
      setQueueLoading(false);
    }
  }

  function setFeatureChecked(featureId: string, checked: boolean) {
    if (!checked) {
      const item = latestQueueItem(featureId);
      if (item && selectedSet.has(featureId)) {
        if (item.dequeue_without_prompt) {
          void autoDeleteDequeue(item);
          return;
        }
        setDequeueFeature(item);
        return;
      }
      void persistQueueSelection(queuedFeaturesRef.current.filter((item) => item.feature_id !== featureId));
      return;
    }

    const item = latestQueueItem(featureId);
    const plannerId = item?.planner_id ?? selectedPlannerId;
    if (!plannerId) {
      setQueueError('Supervisor has no selected planner');
      return;
    }

    const plannerTitle = item?.planner_title
      ?? uniquePlannerOptions.find((planner) => planner.id === plannerId)?.title
      ?? plannerId;

    void persistQueueSelection([
      ...queuedFeaturesRef.current.filter((queued) => queued.feature_id !== featureId),
      {
        feature_id: featureId,
        planner_id: plannerId,
        planner_title: plannerTitle
      }
    ]);
  }

  function moveQueuedFeature(featureId: string, direction: -1 | 1) {
    if (queueLoading) return;
    setFeatureOrderDraft((current) => {
      const next = [...(current ?? queuedFeaturesRef.current.map((item) => item.feature_id))];
      const index = next.indexOf(featureId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= next.length) return current;
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  }

  async function saveFeatureOrder() {
    if (!supervisor || !featureOrderDraft || !featureOrderDirty || queueLoading) return;
    setQueueLoading(true);
    setQueueError(null);
    try {
      await runSupervisorAction(supervisor.id, {
        action: 'reorder_feature_pool',
        feature_ids: featureOrderDraft,
      });
      const next = await getSupervisorQueue(supervisor.id);
      setQueue(next);
      updateQueuedFeatures(next.queued_features ?? []);
      setFeatureOrderDraft(null);
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : String(error));
    } finally {
      setQueueLoading(false);
    }
  }

  async function confirmDequeue() {
    if (!supervisor || !dequeueFeature) return;

    const featureId = dequeueFeature.feature_id;
    setDequeueFeature(null);

    await persistQueueSelection(
      queuedFeaturesRef.current.filter(
        (item) => item.feature_id !== featureId,
      ),
    );
  }

  async function applyQueue() {
    props.onClose();
  }

  return (
    <>
    <Modal opened={props.opened} onClose={props.onClose} title="Manage feature queue" size="calc(100vw - 160px)" centered zIndex={320}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">Queue and dequeue refined planner features for this supervisor. Planner remains the feature ledger; the supervisor owns queue execution.</Text>
        <Stack gap={2}>
          <Text size="sm" fw={700}>Queueable planner</Text>
          <Text size="sm" c="dimmed">
            {uniquePlannerOptions.find((planner) => planner.id === selectedPlannerId)?.title ?? selectedPlannerId ?? 'No supervisor planner selected'}
          </Text>
          <Text size="xs" c="dimmed">This planner controls which available features are being browsed. Already queued features from other planners remain in the feature pool.</Text>
        </Stack>
        <Group gap="xs">
          <Badge color="blue" variant="light">{selectedIds.length} queued</Badge>
          <Badge color="gray" variant="light">{items.length} supervisor-visible planner features</Badge>
        </Group>
        {queueError ? <Alert color="red" title="Queue load failed">{queueError}</Alert> : null}
        {queueLoading ? <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">Loading supervisor queue…</Text></Group> : null}
        <ScrollArea h="60vh">
          <Stack gap="xs">
            {items.map((item) => {
              const checked = selectedSet.has(item.feature_id);
              const canToggle = checked ? !item.locked_by_other : item.can_queue;
              const queueIndex = selectedIds.indexOf(item.feature_id);
              const canMoveUp = checked && queueIndex > 0 && !queueLoading;
              const canMoveDown = checked && queueIndex >= 0 && queueIndex < selectedIds.length - 1 && !queueLoading;
              const active = ['running', 'development_running', 'ready_for_integration', 'integrating', 'integrated'].includes(normalize(item.development_state ?? item.queue_state));
              const queueDetail = checked
                ? titleCase(item.development_state ?? item.queue_state)
                : active
                  ? titleCase(item.development_state ?? item.queue_state)
                  : titleCase(item.queue_state ?? 'available');
              return (
                <Paper key={item.feature_id} withBorder p="sm" radius="md">
                  <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <Group align="flex-start" wrap="nowrap" style={{ minWidth: 0 }}>
                      <Button
                        size="compact-xs"
                        variant={checked ? 'light' : 'filled'}
                        color={checked ? 'red' : 'blue'}
                        disabled={!canToggle || featureOrderDirty || queueLoading}
                        onClick={() => setFeatureChecked(item.feature_id, !checked)}
                        style={{ width: 76, minWidth: 76, flexShrink: 0 }}
                      >
                        {checked ? 'Dequeue' : 'Queue'}
                      </Button>
                      {checked ? (
                        <Group gap={4} wrap="nowrap" style={{ width: 58, minWidth: 58, flexShrink: 0 }}>
                          <Button size="compact-xs" variant="default" disabled={!canMoveUp} onClick={() => moveQueuedFeature(item.feature_id, -1)} style={{ width: 26, minWidth: 26, padding: 0 }}>↑</Button>
                          <Button size="compact-xs" variant="default" disabled={!canMoveDown} onClick={() => moveQueuedFeature(item.feature_id, 1)} style={{ width: 26, minWidth: 26, padding: 0 }}>↓</Button>
                        </Group>
                      ) : null}
                      <Stack gap={2} style={{ minWidth: 0 }}>
                        <Group gap="xs">
                          <Text fw={800} size="sm">{item.title}</Text>
                          <Badge size="xs" color={checked ? 'green' : 'gray'}>{checked ? 'Queued' : titleCase(item.queue_state)}</Badge>
                          {item.planner_title ? <Badge size="xs" color={item.is_current_planner ? 'blue' : 'violet'} variant="light">{item.is_current_planner ? 'Current planner' : item.planner_title}</Badge> : null}
                          {active ? <Badge size="xs" color="cyan">Active</Badge> : null}
                          {item.locked_by_other ? <Badge size="xs" color="red">Locked elsewhere</Badge> : null}
                        </Group>
                        <Text size="xs" c="dimmed" lineClamp={2}>{item.summary || 'No summary.'}</Text>
                        {!canToggle && !checked && item.disabled_reason ? <Text size="xs" c="orange">{item.disabled_reason}</Text> : null}
                      </Stack>
                    </Group>
                    <Stack gap={2} align="flex-end" style={{ width: 120, minWidth: 120, flexShrink: 0 }}>
                      <Badge size="xs" color={tone(item.planner_status)}>{titleCase(item.planner_status ?? 'unknown')}</Badge>
                      <Text size="xs" c="dimmed" ta="right">{queueDetail}</Text>
                    </Stack>
                  </Group>
                </Paper>
              );
            })}
            {!queueLoading && items.length === 0 ? <Text c="dimmed" size="sm">No planner features are available for this supervisor.</Text> : null}
          </Stack>
        </ScrollArea>
        <Group justify="flex-end" gap="xs">
          {featureOrderDirty ? <Badge color="yellow" variant="light">Unsaved order</Badge> : null}
          <Button size="xs" variant="default" disabled={!featureOrderDraft || queueLoading} onClick={() => setFeatureOrderDraft(null)}>Discard order</Button>
          <Button size="xs" loading={queueLoading} disabled={!featureOrderDirty || queueLoading} onClick={() => void saveFeatureOrder()}>Save order</Button>
          <Button size="xs" variant="default" onClick={() => { setFeatureOrderDraft(null); props.onClose(); }}>Cancel</Button>
          <Button size="xs" onClick={() => void applyQueue()} disabled={!supervisor || queueLoading || featureOrderDirty}>Done</Button>
        </Group>
      </Stack>
    </Modal>
    <DequeueFeatureModal
      opened={dequeueFeature !== null}
      feature={dequeueFeature}
      onClose={() => setDequeueFeature(null)}
      onConfirm={confirmDequeue}
    />
    </>
  );
}

function supervisorProjectionTotals(supervisors: SupervisorProjection[]): SupervisorProjectionResponse['totals'] {
  const units = supervisors.flatMap((supervisor) => supervisor.work_units);
  return {
    supervisors: supervisors.length,
    work_units: units.length,
    running: units.filter((unit) => unit.state === 'running').length,
    waiting_user: units.filter((unit) => unit.state === 'waiting').length,
    failed: units.filter((unit) => unit.state === 'failed' || unit.state === 'error').length,
    ready_for_integration: units.filter((unit) => unit.state === 'ready_for_integration').length,
    integrating: units.filter((unit) => unit.state === 'integrating').length,
  };
}

function rebuildSupervisorProjection(supervisors: SupervisorProjection[]): SupervisorProjectionResponse {
  return {
    supervisors,
    alerts: supervisors.flatMap((supervisor) => supervisor.alerts),
    totals: supervisorProjectionTotals(supervisors),
  };
}

function applyHydrationSupervisor(
  current: SupervisorProjectionResponse | null,
  supervisor: SupervisorProjection
): SupervisorProjectionResponse {
  const supervisors = current?.supervisors ?? [];
  const exists = supervisors.some((item) => item.id === supervisor.id);
  const next = exists
    ? supervisors.map((item) => item.id === supervisor.id ? supervisor : item)
    : [...supervisors, supervisor];
  return rebuildSupervisorProjection(next);
}

function applyHydrationWorkUnit(
  current: SupervisorProjectionResponse | null,
  supervisorId: string,
  index: number,
  workUnit: SupervisorWorkUnitProjection
): SupervisorProjectionResponse | null {
  if (!current) return current;

  const supervisors = current.supervisors.map((supervisor) => {
    if (supervisor.id !== supervisorId) return supervisor;

    const work_units = [...supervisor.work_units];
    const existingIndex = work_units.findIndex((unit) => unit.id === workUnit.id);
    if (existingIndex >= 0) {
      work_units[existingIndex] = workUnit;
    } else {
      work_units.splice(Math.min(index, work_units.length), 0, workUnit);
    }

    return {
      ...supervisor,
      work_units,
      alerts: work_units.flatMap((unit) => unit.alerts),
    };
  });

  return rebuildSupervisorProjection(supervisors);
}

function reconcileTelemetryArray(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
  key: string
): unknown {
  const nextValue = next[key];
  if (Array.isArray(nextValue) && nextValue.length > 0) return nextValue;

  const currentValue = current[key];
  if (Array.isArray(currentValue) && currentValue.length > 0) return currentValue;

  return nextValue ?? currentValue;
}

function reconcileSupervisorWorkUnitProjection(
  current: SupervisorWorkUnitProjection,
  next: SupervisorWorkUnitProjection
): SupervisorWorkUnitProjection {
  if (current.workflow_run_id !== next.workflow_run_id) {
    return next;
  }

  const currentTelemetry = current.telemetry ?? {};
  const nextTelemetry = next.telemetry ?? {};

  return {
    ...current,
    ...next,
    telemetry: {
      ...currentTelemetry,
      ...nextTelemetry,
      recent_capability_executions: reconcileTelemetryArray(currentTelemetry, nextTelemetry, 'recent_capability_executions'),
      current_stage_recent_capabilities: reconcileTelemetryArray(currentTelemetry, nextTelemetry, 'current_stage_recent_capabilities'),
      recent_stage_executions: reconcileTelemetryArray(currentTelemetry, nextTelemetry, 'recent_stage_executions'),
    },
  };
}

function reconcileSupervisorWorkUnitProjections(
  current: SupervisorWorkUnitProjection[],
  next: SupervisorWorkUnitProjection[]
): SupervisorWorkUnitProjection[] {
  const nextById = new Map(next.map((unit) => [unit.id, unit]));
  const currentIds = new Set(current.map((unit) => unit.id));
  const retained = current
    .filter((unit) => nextById.has(unit.id))
    .map((unit) => reconcileSupervisorWorkUnitProjection(unit, nextById.get(unit.id)!));
  const added = next.filter((unit) => !currentIds.has(unit.id));
  return [...retained, ...added];
}

function reconcileSupervisorProjection(
  current: SupervisorProjection,
  next: SupervisorProjection
): SupervisorProjection {
  return {
    ...current,
    ...next,
    work_units: reconcileSupervisorWorkUnitProjections(current.work_units, next.work_units),
  };
}

function applySupervisorEventToProjection(
  current: SupervisorProjectionResponse | null,
  envelope: SupervisorEventEnvelope
): SupervisorProjectionResponse | null {
  if (!current) return current;

  if (envelope.event.payload?.deleted === true) {
    const supervisors = current.supervisors.filter((item) => item.id !== envelope.event.supervisor_run_id);
    return supervisors.length === current.supervisors.length ? current : rebuildSupervisorProjection(supervisors);
  }

  const workUnitPatch = envelope.event.payload?.work_unit_patch;
  if (workUnitPatch && typeof workUnitPatch === 'object' && !Array.isArray(workUnitPatch)) {
    const patchEnvelope = workUnitPatch as Record<string, unknown>;
    const workUnitId = typeof patchEnvelope.id === 'string' ? patchEnvelope.id : '';
    const changes = patchEnvelope.changes;
    if (workUnitId && changes && typeof changes === 'object' && !Array.isArray(changes)) {
      let changed = false;
      const supervisors = current.supervisors.map((supervisor) => {
        if (supervisor.id !== envelope.event.supervisor_run_id) return supervisor;
        const work_units = supervisor.work_units.map((unit) => {
          if (unit.id !== workUnitId) return unit;
          changed = true;
          return { ...unit, ...(changes as Partial<SupervisorWorkUnitProjection>) };
        });
        return changed ? { ...supervisor, work_units } : supervisor;
      });
      if (changed) return rebuildSupervisorProjection(supervisors);
    }
  }

  const projection = envelope.event.payload?.supervisor;
  if (!projection || typeof projection !== 'object' || Array.isArray(projection)) return current;

  const supervisor = projection as SupervisorProjection;
  if (!supervisor.id) return current;

  const exists = current.supervisors.some((item) => item.id === supervisor.id);
  const supervisors = exists
    ? current.supervisors.map((item) => item.id === supervisor.id
      ? reconcileSupervisorProjection(item, supervisor)
      : item)
    : [supervisor, ...current.supervisors];

  return rebuildSupervisorProjection(supervisors);
}

function workflowEventProjection(event: RuntimeEventEnvelope['event']) {
  const status = runtimeEventExecutionStatus(event);
  const normalizedStatus = status === 'completed'
    ? 'success'
    : status === 'user_input'
      ? 'waiting'
      : status;

  return {
    status: normalizedStatus,
    level: event.level,
    kind: event.kind,
    message: event.message,
    created_at: event.created_at,
    step_id: event.step_id,
    stage_execution_id: event.stage_execution_id,
    capability_invocation_id: event.capability_invocation_id,
    parent_invocation_id: event.parent_invocation_id,
  };
}

function applyWorkflowEventToSupervisorProjection(
  current: SupervisorProjectionResponse | null,
  envelope: RuntimeEventEnvelope
): SupervisorProjectionResponse | null {
  if (!current) return current;

  let changed = false;
  const event = envelope.event;
  const projection = workflowEventProjection(event);

  const supervisors = current.supervisors.map((supervisor) => {
    let supervisorChanged = false;
    const work_units = supervisor.work_units.map((unit) => {
      if (unit.workflow_run_id !== event.run_id) return unit;

      supervisorChanged = true;
      changed = true;

      const telemetry = { ...unit.telemetry };
      if (event.step_id) telemetry.current_step_id = event.step_id;

      if (event.stage_execution_id) {
        const recent = Array.isArray(telemetry.recent_stage_executions)
          ? telemetry.recent_stage_executions.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          : [];
        const existingIndex = recent.findIndex((item) => item.stage_execution_id === event.stage_execution_id);
        const nextStage = {
          ...(existingIndex >= 0 ? recent[existingIndex] : {}),
          ...projection,
        };
        telemetry.recent_stage_executions = existingIndex >= 0
          ? [nextStage, ...recent.filter((_, index) => index !== existingIndex)]
          : [nextStage, ...recent];
      }

      if (event.capability_invocation_id) {
        const recent = Array.isArray(telemetry.recent_capability_executions)
          ? telemetry.recent_capability_executions.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          : [];
        const existingIndex = recent.findIndex((item) => item.capability_invocation_id === event.capability_invocation_id);
        const capability = typeof event.payload?.capability === 'string' ? event.payload.capability : undefined;
        const nextCapability = {
          ...(existingIndex >= 0 ? recent[existingIndex] : {}),
          ...projection,
          capability,
        };
        telemetry.recent_capability_executions = existingIndex >= 0
          ? [nextCapability, ...recent.filter((_, index) => index !== existingIndex)]
          : [nextCapability, ...recent];
      }

      const workflowStatus = event.kind === 'run_status_changed' && typeof event.payload?.status === 'string'
        ? event.payload.status
        : null;

      if (workflowStatus) telemetry.status = workflowStatus;

      return {
        ...unit,
        state: workflowStatus ?? unit.state,
        telemetry,
        updated_at: event.created_at,
      };
    });

    return supervisorChanged ? { ...supervisor, work_units } : supervisor;
  });

  return changed ? rebuildSupervisorProjection(supervisors) : current;
}

export function SupervisorPanel(props: SupervisorPanelProps) {
  const initialUrlState = useMemo(() => readSupervisorUrlState(), []);
  const [deck, setDeck] = useState<SupervisorProjectionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [supervisorIds, setSupervisorIds] = useState<string[]>(initialUrlState.supervisorIds);
  const [stateFilter, setStateFilter] = useState<string | null>(initialUrlState.stateFilter);
  const [kindFilter, setKindFilter] = useState<string | null>(initialUrlState.kindFilter);
  const [includeDeleted, setIncludeDeleted] = useState(initialUrlState.includeDeleted);
  const [supervisorOptions, setSupervisorOptions] = useState<SupervisorListItem[]>([]);
  const [supervisorControlsOpen, setSupervisorControlsOpen] = useState(false);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [plannerSupervisor, setPlannerSupervisor] = useState<SupervisorProjection | null>(null);
  const [plannerCreateFeatureOnOpen, setPlannerCreateFeatureOnOpen] = useState(false);
  const [plannerSelectFeatureOnOpen, setPlannerSelectFeatureOnOpen] = useState(false);
  const [queueSupervisor, setQueueSupervisor] = useState<SupervisorProjection | null>(null);
  const [plannerOptionsSupervisor, setPlannerOptionsSupervisor] = useState<SupervisorProjection | null>(null);
  const [newFineChoiceSupervisor, setNewFineChoiceSupervisor] = useState<SupervisorProjection | null>(null);
  const [plannerRefinementTemplateId, setPlannerRefinementTemplateId] = useState<string | null>(null);
  const [creatingRefineFeatureId, setCreatingRefineFeatureId] = useState<string | null>(null);
  const [supervisorManagementOpen, setSupervisorManagementOpen] = useState(false);
  const [newSupervisorTitle, setNewSupervisorTitle] = useState('Supervisor');
  const [newSupervisorRootRepoPath, setNewSupervisorRootRepoPath] = useState('');
  const [creatingSupervisor, setCreatingSupervisor] = useState(false);
  const [deleteSupervisorId, setDeleteSupervisorId] = useState<string | null>(null);
  const [deletingSupervisorId, setDeletingSupervisorId] = useState<string | null>(null);
  const [settingsSupervisorId, setSettingsSupervisorId] = useState<string | null>(null);
  const [executionEventLimit, setExecutionEventLimit] = useState<number | string>(100);
  const [savingExecutionEventLimit, setSavingExecutionEventLimit] = useState(false);
  const templateOptions = useMemo(() => workflowTemplateOptions(templates), [templates]);
  const refreshInFlightRef = useRef(false);
  const refreshPendingRef = useRef(false);
  const hydrationCloseRef = useRef<(() => void) | null>(null);
  const hydratingRef = useRef(false);
  const hydrationEventBufferRef = useRef<Array<
    | { type: 'workflow'; event: RuntimeEventEnvelope }
    | { type: 'supervisor'; event: SupervisorEventEnvelope }
  >>([]);
  const supervisorFiltersRef = useRef({ supervisor_ids: supervisorIds.join(',') || null, state: stateFilter, kind: kindFilter, include_deleted: includeDeleted });
  supervisorFiltersRef.current = { supervisor_ids: supervisorIds.join(',') || null, state: stateFilter, kind: kindFilter, include_deleted: includeDeleted };

  useEffect(() => {
    let cancelled = false;
    let revision = 0;
    const reload = () => {
      const requestRevision = ++revision;
      void listTemplates()
        .then((rows) => {
          if (!cancelled && requestRevision === revision) setTemplates(rows);
        })
        .catch((err) => {
          if (!cancelled && requestRevision === revision) setError(err instanceof Error ? err.message : String(err));
        });
    };
    reload();
    const unsubscribe = subscribeRuntimeEventBus({
      onOpen: reload,
      onTemplateEvent: reload,
      onTemplateResync: reload
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listSupervisorRuns()
      .then((rows) => {
        if (!cancelled) setSupervisorOptions(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    writeSupervisorUrlState({ supervisorIds, stateFilter, kindFilter, includeDeleted });
  }, [supervisorIds, stateFilter, kindFilter, includeDeleted]);

  const settingsSupervisor = (deck?.supervisors ?? []).find((supervisor) => supervisor.id === settingsSupervisorId) ?? null;
  const activePlannerSupervisor = plannerSupervisor
    ? (deck?.supervisors.find((supervisor) => supervisor.id === plannerSupervisor.id) ?? plannerSupervisor)
    : null;

  async function saveExecutionEventLimit() {
    if (!settingsSupervisor) return;
    const parsedLimit = typeof executionEventLimit === 'number'
      ? executionEventLimit
      : Number.parseInt(executionEventLimit, 10);
    const limit = Number.isFinite(parsedLimit) ? Math.max(10, Math.min(1000, Math.floor(parsedLimit))) : 100;
    setSavingExecutionEventLimit(true);
    try {
      await runSupervisorAction(settingsSupervisor.id, {
        action: 'update_supervisor_config',
        config: {
          ...supervisorConfig(settingsSupervisor),
          execution_event_limit: limit,
        },
      });
      setExecutionEventLimit(limit);
    } finally {
      setSavingExecutionEventLimit(false);
    }
  }

  async function refresh() {
    if (refreshInFlightRef.current) {
      refreshPendingRef.current = true;
      return;
    }

    refreshInFlightRef.current = true;
    try {
      do {
        refreshPendingRef.current = false;
        try {
          setError(null);
          const next = await getSupervisorProjection(supervisorFiltersRef.current);
          setDeck(next);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } while (refreshPendingRef.current);
    } finally {
      refreshInFlightRef.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    hydrationCloseRef.current?.();
    hydratingRef.current = true;
    hydrationEventBufferRef.current = [];
    setLoading(true);
    setError(null);
    setDeck(rebuildSupervisorProjection([]));

    const close = openSupervisorHydrationStream(supervisorFiltersRef.current, {
      onSupervisor: (supervisor) => {
        setDeck((current) => applyHydrationSupervisor(current, supervisor));
      },
      onWorkUnit: ({ supervisor_id, index, work_unit }) => {
        setDeck((current) => applyHydrationWorkUnit(current, supervisor_id, index, work_unit));
      },
      onSupervisorComplete: (supervisor) => {
        setDeck((current) => applyHydrationSupervisor(current, supervisor));
      },
      onComplete: () => {
        hydratingRef.current = false;
        const buffered = hydrationEventBufferRef.current;
        hydrationEventBufferRef.current = [];
        setDeck((current) => {
          let next = current;
          for (const bufferedEvent of buffered) {
            next = bufferedEvent.type === 'workflow'
              ? applyWorkflowEventToSupervisorProjection(next, bufferedEvent.event)
              : applySupervisorEventToProjection(next, bufferedEvent.event);
          }
          return next;
        });
        setLoading(false);
      },
      onError: () => {
        hydratingRef.current = false;
        hydrationEventBufferRef.current = [];
        void refresh();
      },
    });

    hydrationCloseRef.current = close;

    return () => {
      close();
      if (hydrationCloseRef.current === close) hydrationCloseRef.current = null;
      hydratingRef.current = false;
      hydrationEventBufferRef.current = [];
    };
  }, [supervisorIds, stateFilter, kindFilter, includeDeleted]);

  useEffect(() => {
    return subscribeRuntimeEventBus({
      onEvent: (event) => {
        if (hydratingRef.current) {
          hydrationEventBufferRef.current.push({ type: 'workflow', event });
          return;
        }
        setDeck((current) => applyWorkflowEventToSupervisorProjection(current, event));
      },
      onSupervisorEvent: (event) => {
        const selectedSupervisorIds = (supervisorFiltersRef.current.supervisor_ids ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);
        if (selectedSupervisorIds.length > 0 && !selectedSupervisorIds.includes(event.event.supervisor_run_id)) return;
        if (hydratingRef.current) {
          hydrationEventBufferRef.current.push({ type: 'supervisor', event });
          return;
        }
        setDeck((current) => applySupervisorEventToProjection(current, event));
      },
      onSupervisorResync: () => {
        hydrationCloseRef.current?.();
        hydrationCloseRef.current = null;
        hydratingRef.current = false;
        hydrationEventBufferRef.current = [];
        void refresh();
      }
    });
  }, []);

  function openPlanner(supervisor: SupervisorProjection, options?: OpenPlannerOptions) {
    if (options?.selectFeature) {
      setQueueSupervisor(supervisor);
      return;
    }
    if (options?.refinementTemplateId && !options.createFeature) {
      setNewFineChoiceSupervisor(supervisor);
      setPlannerRefinementTemplateId(options.refinementTemplateId);
      return;
    }
    setPlannerSupervisor(supervisor);
    setPlannerCreateFeatureOnOpen(Boolean(options?.createFeature));
    setPlannerSelectFeatureOnOpen(false);
    setPlannerRefinementTemplateId(options?.refinementTemplateId ?? null);
  }

  async function createRefineWorkflowForFeature(featureId: string) {
    const supervisor = activePlannerSupervisor;
    const templateId = plannerRefinementTemplateId;
    if (!supervisor || !templateId) {
      setError('Supervisor and refine template are required before creating a refine workflow.');
      return;
    }
    setCreatingRefineFeatureId(featureId);
    try {
      setPlannerSupervisor(null);
      setPlannerCreateFeatureOnOpen(false);
      setPlannerSelectFeatureOnOpen(false);
      await runSupervisorAction(supervisor.id, {
        action: 'refine_feature',
        feature_id: featureId,
        workflow_template_id: templateId,
      });
      setPlannerRefinementTemplateId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingRefineFeatureId(null);
    }
  }

  async function createSupervisorProjection() {
    const title = newSupervisorTitle.trim() || 'Supervisor';
    const rootRepoPath = newSupervisorRootRepoPath.trim();
    if (!rootRepoPath) {
      setError('Root repo path is required.');
      return;
    }

    setCreatingSupervisor(true);
    setError(null);
    try {
      await createSupervisorRun({
        title,
        root_repo_path: rootRepoPath,
        strategy: 'series',
        feature_plan_items: [],
        execution_plan_items: [],
        context: {}
      });
      setSupervisorOptions(await listSupervisorRuns());
      setNewSupervisorTitle('Supervisor');
      setNewSupervisorRootRepoPath('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingSupervisor(false);
    }
  }

  async function removeSupervisorProjection(supervisor: SupervisorProjection) {
    const confirmed = window.confirm(`Delete supervisor "${supervisor.title}"? This removes the supervisor record and cannot be undone from Supervisor.`);
    if (!confirmed) return;

    setDeletingSupervisorId(supervisor.id);
    setError(null);
    try {
      await deleteSupervisorRun(supervisor.id);
      setSupervisorIds((current) => current.filter((id) => id !== supervisor.id));
      setSupervisorOptions((current) => current.filter((item) => item.id !== supervisor.id));
      setDeleteSupervisorId((current) => current === supervisor.id ? null : current);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingSupervisorId(null);
    }
  }

  return (
    <Box px="md" pb="md" pt={0} style={pageShellStyle}>
      <Stack gap="md">
        <MissionBar
          supervisorOptions={supervisorOptions}
          supervisorIds={supervisorIds}
          stateFilter={stateFilter}
          kindFilter={kindFilter}
          includeDeleted={includeDeleted}
          controlsOpen={supervisorControlsOpen}
          setSupervisorIds={setSupervisorIds}
          setStateFilter={setStateFilter}
          setKindFilter={setKindFilter}
          setIncludeDeleted={setIncludeDeleted}
          setControlsOpen={setSupervisorControlsOpen}
          onOpenSupervisorManagement={() => setSupervisorManagementOpen(true)}
          navigate={props.navigate}
        />


        {error ? <Alert color="red">{error}</Alert> : null}
        {creatingRefineFeatureId ? <Alert color="blue">Creating refine workflow for selected feature…</Alert> : null}
        {loading && !deck ? <Loader /> : null}

        <Stack gap="lg" pr="sm">
          {deck?.supervisors.length ? deck.supervisors.map((supervisor) => (
            <SupervisorCockpit key={supervisor.id} supervisor={supervisor} templateOptions={templateOptions} navigate={props.navigate} onOpenPlanner={openPlanner} onOpenPlannerOptions={setPlannerOptionsSupervisor} onActionComplete={() => undefined} />
          )) : !loading ? (
            <Card withBorder radius="xl" p="lg">
              <Text c="dimmed">No supervisors matched the current filters.</Text>
            </Card>
          ) : null}
        </Stack>
      <Modal
        opened={newFineChoiceSupervisor !== null}
        onClose={() => setNewFineChoiceSupervisor(null)}
        title="Refine feature"
        centered
        size="md"
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">Start a refinement workflow from an existing planner feature or create a new planner feature first.</Text>
          <Group justify="flex-end" gap="xs" wrap="nowrap">
            <Button size="xs" variant="default" onClick={() => setNewFineChoiceSupervisor(null)}>Cancel</Button>
            <Button size="xs" variant="light" onClick={() => {
              if (!newFineChoiceSupervisor) return;
              const supervisor = newFineChoiceSupervisor;
              const templateId = plannerRefinementTemplateId;
              setNewFineChoiceSupervisor(null);
              setPlannerCreateFeatureOnOpen(false);
              setPlannerSelectFeatureOnOpen(true);
              setPlannerSupervisor(supervisor);
              setPlannerRefinementTemplateId(templateId);

            }}>Existing feature</Button>
            <Button size="xs" onClick={() => {
              if (!newFineChoiceSupervisor) return;
              const supervisor = newFineChoiceSupervisor;
              const templateId = plannerRefinementTemplateId;
              setNewFineChoiceSupervisor(null);
              setPlannerCreateFeatureOnOpen(true);
              setPlannerSelectFeatureOnOpen(false);
              setPlannerSupervisor(supervisor);
              setPlannerRefinementTemplateId(templateId);

            }}>New feature</Button>
          </Group>
        </Stack>
      </Modal>
      <Modal opened={supervisorManagementOpen} onClose={() => setSupervisorManagementOpen(false)} title="Supervisor management" centered size="lg">
        <Stack gap="lg">
          <Stack gap="sm">
            <Text fw={700}>Create supervisor</Text>
            <TextInput label="Title" value={newSupervisorTitle} onChange={(event) => setNewSupervisorTitle(event.currentTarget.value)} />
            <TextInput label="Root repo path" value={newSupervisorRootRepoPath} onChange={(event) => setNewSupervisorRootRepoPath(event.currentTarget.value)} />
            <Group justify="flex-end">
              <Button onClick={() => void createSupervisorProjection()} loading={creatingSupervisor}>Create supervisor</Button>
            </Group>
          </Stack>

          <Divider />

          <Stack gap="sm">
            <Text fw={700}>Execution history</Text>
            <Select
              label="Supervisor"
              placeholder="Select supervisor"
              value={settingsSupervisorId}
              onChange={(value) => {
                setSettingsSupervisorId(value);
                const supervisor = (deck?.supervisors ?? []).find((item) => item.id === value);
                setExecutionEventLimit(supervisor ? supervisorExecutionEventLimit(supervisor) : 100);
              }}
              data={(deck?.supervisors ?? []).map((supervisor) => ({ value: supervisor.id, label: supervisor.title }))}
              searchable
              clearable
            />
            <NumberInput
              label="Retained execution events per workflow"
              description="Controls how many recent stage and capability execution events Supervisor retains in each workflow projection."
              value={executionEventLimit}
              onChange={setExecutionEventLimit}
              min={10}
              max={1000}
              step={10}
              clampBehavior="strict"
              disabled={!settingsSupervisor}
            />
            <Group justify="flex-end">
              <Button
                variant="light"
                disabled={!settingsSupervisor}
                loading={savingExecutionEventLimit}
                onClick={() => void saveExecutionEventLimit()}
              >
                Save execution history setting
              </Button>
            </Group>
          </Stack>

          <Divider />

          <Divider />

          <Stack gap="sm">
            <Text fw={700}>Delete supervisor</Text>
            <Select
              label="Supervisor"
              placeholder="Select supervisor"
              value={deleteSupervisorId}
              onChange={setDeleteSupervisorId}
              data={(deck?.supervisors ?? []).map((supervisor) => ({ value: supervisor.id, label: supervisor.title }))}
              searchable
              clearable
            />
            <Group justify="flex-end">
              <Button
                color="red"
                variant="light"
                disabled={!deleteSupervisorId}
                loading={deleteSupervisorId ? deletingSupervisorId === deleteSupervisorId : false}
                onClick={() => {
                  const supervisor = (deck?.supervisors ?? []).find((item) => item.id === deleteSupervisorId);
                  if (supervisor) void removeSupervisorProjection(supervisor);
                }}
              >
                Delete selected supervisor
              </Button>
            </Group>
          </Stack>
        </Stack>
      </Modal>
      <FeatureQueueModal
        opened={queueSupervisor !== null}
        supervisor={queueSupervisor ? deck?.supervisors.find((item) => item.id === queueSupervisor.id) ?? queueSupervisor : null}
        onClose={() => setQueueSupervisor(null)}
        onApplied={refresh}
      />
      <SupervisorPlannerOptionsModal
        opened={plannerOptionsSupervisor !== null}
        supervisor={plannerOptionsSupervisor ? deck?.supervisors.find((item) => item.id === plannerOptionsSupervisor.id) ?? plannerOptionsSupervisor : null}
        onClose={() => setPlannerOptionsSupervisor(null)}
        onApplied={refresh}
        onError={setError}
      />
      <PlannerModal
        opened={activePlannerSupervisor !== null}
        repoRef={activePlannerSupervisor?.root_repo_path ?? ''}
        run={null}
        templates={templates}
        selectedPlannerId={activePlannerSupervisor?.selected_planner_id ?? null}
        selectedFeatureId={null}
        createFeatureOnOpen={plannerCreateFeatureOnOpen}
        selectionMode={plannerSelectFeatureOnOpen}
        onClose={() => {
          setPlannerSupervisor(null);
          setPlannerCreateFeatureOnOpen(false);
          setPlannerSelectFeatureOnOpen(false);
          setPlannerRefinementTemplateId(null);
          setCreatingRefineFeatureId(null);
        }}
        onSelectFeature={async (selection) => {
          if (!selection.feature?.id) return;
          if (plannerRefinementTemplateId) {
            await createRefineWorkflowForFeature(selection.feature.id);
          }
        }}
        onFeatureCreated={async (selection) => {
          if (!selection.feature?.id) return;
          if (plannerRefinementTemplateId) {
            await createRefineWorkflowForFeature(selection.feature.id);
          }
        }}
        onSaved={refresh}
        onError={setError}
      />
      </Stack>
    </Box>
  );
}
