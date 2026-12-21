import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Anchor,
  AppShell,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Code,
  Divider,
  Grid,
  Group,
  JsonInput,
  Loader,
  Modal,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip
} from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconPlayerPause, IconPlayerPlay, IconRefresh, IconTrash } from '@tabler/icons-react';
import { WorkflowTopology, normalizeWorkflowTopologyState, type WorkflowTopologyStage } from './WorkflowTopology';

import {
  createRun,
  applyWorkflowChangeset,
  executeWorkflowCapability,
  createTemplate,
  buildTemplateExport,
  importTemplates,
  parseTemplateBundle,
  deleteRun,
  deleteTemplate,
  getWorkflowChangeset,
  getChangesetSchema,
  getWorkflowContextExportSummary,
  getRun,
  getRuntimeProjection,
  getRuntimeSnapshot,
  openWorkflowRun,
  getStageExecutionChain,
  getWorkflowBuilderCatalog,
  listWorkflowRepoTree,
  listRunEvents,
  validateRepoRef,
  listRuns,
  listWorkflowChangesets,
  listTemplates,
  patchWorkflowGlobalState,
  patchWorkflowStageState,
  sendRunAction,
  patchWorkflowStageUserInput,
  pauseWorkflowRun,
  prepareWorkflowStage,
  forceWaitWorkflowRun,
  resumeWorkflowRun,
  resolveWorkflowDispositionReview as resolveWorkflowDispositionReviewRequest,
  sapScanExportCandidates,
  sapSearchObjects,
  runCurrentWorkflowStep,
  selectWorkflowStep,
  startWorkflowRun,
  type AutomationMode,
  type BrowserProbeResult,
  type ApplyChangesetResponse,
  type ChangesetAttemptSummary,
  type InferenceTransport,
  type EventChainSummaryResponse,
  type RuntimeEventEnvelope,
  type RuntimeSnapshotResponse,
  type RuntimeProjectionResponse,
  type RepoTreeResponse,
  type SharedDependenciesConfig,
  type SapExportScanItem,
  type SapSearchObject,
  type StageExecutionChain,
  type StageExecutionEvent,
  type WorkflowBuilderCatalog,
  type WorkflowAutomationControlDescriptor,
  type WorkflowEvent,
  type WorkflowRun,
  type WorkflowRunStatus,
  type WorkflowStageDescriptor,
  type WorkflowStageField,
  type WorkflowStepDefinition,
  type WorkflowTemplate,
  type WorkflowTemplateBundle,
  type TemplateConflictStrategy,
  type WorkflowTemplateDefinition,
  type WorkflowTransition
} from './api';
import { StageInputAttachments, getStageInputAttachments, clearStageInputAttachments, serializeStageInputAttachments } from './StageInputAttachments';
import { GlobalCapabilitiesPanel } from './GlobalCapabilitiesPanel';
import { InferenceSessionsPanel } from './InferenceSessionsPanel';
import { ModelHistoryTranscript } from './ModelHistoryTranscript';
import { RepoTree, type RepoTreeEntry } from './RepoTree';
import { ContextExportTree, resolveContextExport } from './Capabilities/ContextExport';
import { ContextExporter } from './Capabilities/ContextExport/ContextExporter';
import type { SapContextSelection } from './Capabilities/ContextExport/SapContext';
import type { DiffPanelState } from './DiffPanel';
import { PlannerModal } from './PlannerModal';
import { getPlanner, getPlannerFeature } from './planner_api';
import { WorkflowBuilderEditor } from './WorkflowBuilderEditor';
import { DeployQA, deployQACapabilityFromValues, deployQAValuesFromCapability, type DeployQAValues } from './Capabilities/DeployQA';
import { DeployQARuntime } from './Capabilities/DeployQARuntime';
import { RuntimeAdmin } from './Capabilities/RuntimeAdmin';
import { SharedDependencies } from './Capabilities/SharedDependencies';
import { Automation, type AutomationProfile } from './Capabilities/Automation';
import { SupervisorPanel } from './SupervisorPanel';
import { AppHeader, AppHeaderAction, AppSurface } from './AppHeader';
import { defaultGlobals, descriptorMap, flattenStageFields } from './workflow_builder';
import {
  emptyRuntimeEventStore,
  executionPresentation,
  executionStatusFromPayload,
  reduceRuntimeEvent,
  reduceRuntimeSnapshot,
  runtimeEventExecutionStatus,
  subscribeRuntimeEventBus,
  type RuntimeEventStore
} from './runtime_events';

const DiffPanel = lazy(async () => {
  const mod = await import('./DiffPanel');
  return { default: mod.DiffPanel };
});

const CommitSummaryPanel = lazy(async () => {
  const mod = await import('./CommitSummaryPanel');
  return { default: mod.CommitSummaryPanel };
});

const ImpactPanel = lazy(async () => ({ default: (await import('./ImpactPanel')).ImpactPanel }));

const RepoMonacoFileEditorPanel = lazy(async () => {
  const mod = await import('./RepoMonacoFileEditorPanel');
  return { default: mod.RepoMonacoFileEditorPanel };
});

function openBuilderCapabilityConfig(
  capabilityKey: string,
  handlers: {
    openRepo: () => void;
    openInference: () => void;
    openSchema: () => void;
    openApplyChangeset: () => void;
    openGitPatchPayload: () => void;
  }
) {
  const normalized = capabilityKey.trim().toLowerCase();

  switch (normalized) {
    case 'context_export':
      handlers.openRepo();
      return;
    case 'inference':
      handlers.openInference();
      return;
    case 'changeset_schema':
      handlers.openSchema();
      return;
    case 'gateway_model/changeset':
    case 'changeset_apply':
    case 'changeset apply':
      handlers.openApplyChangeset();
      return;
    case 'git_patch_payload':
    case 'git patch payload':
    case 'git_patch':
      handlers.openGitPatchPayload();
      return;
    case 'compile_commands':
      return;
    default:
      return;
  }
}


type BuilderMode = 'builder' | 'json';
type ShellView = 'builder' | 'monitor';
type MonitorView = 'workflow_list' | 'workflow_detail';
type MonitorHomeView = 'workflows' | 'supervisor' | 'templates' | 'runtime' | 'settings';
type WorkspaceTabKey = 'workflows' | 'diff' | 'commits' | 'files' | 'capabilities' | 'impact';

const workflowShortcutModifier = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent) ? '⌥' : 'Alt+';

function workflowShortcutLabel(number: number): string {
  return `${workflowShortcutModifier}${number}`;
}
type EventTone = { color: string; label: string };

type InferenceConnectionStatus = { color: string; label: string };

type EventStreamStatus = { color: string; label: string };

type StageModifierAction = {
  key: string;
  label: string;
  status?: string;
  lifecycle?: string;
  color?: string;
  buttonLabel: string;
  onOpen?: () => void;
  toggleLabel?: string;
  onToggle?: () => void;
  toggleColor?: string;
  helperText?: string;
};


type LiveCapabilityTrail = {
  key: string;
  capabilityId: string;
  name: string;
  status: string;
  message: string;
  startedAtText: string;
  startedAtRaw: string | null;
  durationText: string;
  durationMs: number | null;
  latestCreatedAt: string;
  isActive: boolean;
  isNew: boolean;
  eventCount: number;
  latestLevel: string;
  latestKind: string;
  latestPayload: unknown;
  inputPayload: unknown;
  outputPayload: unknown;
};

type LiveStageTrail = {
  key: string;
  stepId: string;
  label: string;
  stageExecutionId: string;
  status: string;
  latestCreatedAt: string;
  durationMs: number | null;
  isActive: boolean;
  isCurrent: boolean;
  capabilities: LiveCapabilityTrail[];
};

type LiveExecutionChainState = {
  loading: boolean;
  error: string | null;
  chain: StageExecutionChain | null;
  latestCreatedAt: string | null;
};

function collectLoadedFilePaths(parentPath: string, childrenByParent: Record<string, RepoTreeEntry[]>): string[] {
  const children = childrenByParent[parentPath] ?? [];
  const out: string[] = [];
  for (const child of children) {
    if (child.kind === 'file') {
      out.push(child.path);
    } else {
      out.push(...collectLoadedFilePaths(child.path, childrenByParent));
    }
  }
  return out;
}

function getLiveExecutionDefaultExpanded(trail: LiveStageTrail): boolean {
  return trail.isActive || trail.isCurrent;
}

function extractInferenceTextFromPayload(payload: unknown): string {
  const objectPayload = (payload ?? {}) as Record<string, unknown>;
  const result = objectPayload.result as Record<string, unknown> | undefined;
  const nestedResult = result?.result as Record<string, unknown> | undefined;
  const directText = typeof nestedResult?.text === 'string' ? nestedResult.text : undefined;
  if (directText && directText.trim()) return directText;

  const capabilityResults = Array.isArray(objectPayload.capability_results)
    ? (objectPayload.capability_results as Array<Record<string, unknown>>)
    : [];

  for (let i = capabilityResults.length - 1; i >= 0; i -= 1) {
    const entry = capabilityResults[i];
    const entryResult = entry?.result as Record<string, unknown> | undefined;
    const entryNestedResult = entryResult?.result as Record<string, unknown> | undefined;
    const text = typeof entryNestedResult?.text === 'string' ? entryNestedResult.text : undefined;
    if (text && text.trim()) return text;
  }

  return '';
}

function extractCompileResultsFromPayload(payload: unknown): Array<Record<string, unknown>> {
  const objectPayload = (payload ?? {}) as Record<string, unknown>;
  const directResult = objectPayload.result as Record<string, unknown> | undefined;
  const directRows = Array.isArray(directResult?.results)
    ? (directResult?.results as Array<Record<string, unknown>>)
    : null;
  if (directRows && directRows.length > 0) return directRows;

  const capabilityResults = Array.isArray(objectPayload.capability_results)
    ? (objectPayload.capability_results as Array<Record<string, unknown>>)
    : [];

  for (let i = capabilityResults.length - 1; i >= 0; i -= 1) {
    const entry = capabilityResults[i];
    const entryKey = typeof entry?.key === 'string' ? entry.key : '';
    const entryResult = entry?.result as Record<string, unknown> | undefined;
    const rows = Array.isArray(entryResult?.results)
      ? (entryResult?.results as Array<Record<string, unknown>>)
      : [];
    if (entryKey === 'compile_commands' && rows.length > 0) {
      return rows;
    }
  }

  return [];
}


type ModelIoDirection = 'input' | 'output' | 'error';

type ModelIoContentBlock = {
  index: number;
  label: string;
  capabilityKey: string;
  contentFormat: string;
  content: string;
  role: string;
  source: string;
  enabled: boolean;
  defaultCollapsed: boolean;
  charCount: number;
};

type ModelIoTurn = {
  id: string;
  sequenceNo: number;
  createdAt: string;
  direction: ModelIoDirection;
  role: string;
  content: string;
  provider: string;
  model: string;
  transport: string;
  source: string;
  stepId: string;
  stageType: string;
  blockLabel: string;
  blocks: ModelIoContentBlock[];
};

type ModelIoSourceEvent = {
  id: string;
  kind: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
  sequence_no?: number;
  step_id?: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringFrom(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function formatModelIoContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return '';
  if (/^```[\s\S]*```$/m.test(trimmed)) return trimmed;
  return trimmed;
}

function findStructuredPayloadStart(content: string): number {
  const lines = content.split('\n');
  let offset = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '{' || trimmed === '[' || trimmed.startsWith('{"') || trimmed.startsWith('[{"')) {
      return offset;
    }
    offset += line.length + 1;
  }

  return -1;
}

function tryPrettyJson(content: string): string {
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content.trim();
  }
}

function summarizeStructuredPayload(content: string): string {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const feature = asRecord(record.feature);
      const title = stringFrom(feature?.title) || stringFrom(record.title) || stringFrom(record.name);
      const keys = Object.keys(record).slice(0, 8).join(', ');
      if (title && keys) return `${title} · keys: ${keys}`;
      if (title) return title;
      if (keys) return `keys: ${keys}`;
    }
    if (Array.isArray(parsed)) return `${parsed.length} items`;
  } catch {
  }

  const firstLine = content.trim().split('\n').find((line) => line.trim().length > 0) ?? '';
  return firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;
}

function formatCollapsibleStructuredPayload(content: string, label: string): string {
  const summary = summarizeStructuredPayload(content);
  const pretty = tryPrettyJson(content);
  return `${label}${summary ? ` — ${summary}` : ''}\n\n\`\`\`json\n${pretty}\n\`\`\``;
}

function formatReadableModelIoContent(content: string, direction: ModelIoDirection): string {
  const trimmed = formatModelIoContent(content);
  if (!trimmed) return '';

  const structuredStart = findStructuredPayloadStart(trimmed);
  if (structuredStart > 0) {
    return trimmed;
  }

  if (structuredStart === 0 && trimmed.length > 1200) {
    return trimmed;
  }

  if (trimmed.length > 6000) {
    return `Large ${direction} payload — ${trimmed.length.toLocaleString()} chars\n\n\`\`\`text\n${trimmed}\n\`\`\``;
  }

  return trimmed;
}

function readModelIoContentBlocks(meta: Record<string, unknown>, direction: ModelIoDirection): ModelIoContentBlock[] {
  const candidates = [
    meta.blocks,
    direction === 'input' ? meta.input_blocks : meta.output_blocks,
    direction === 'input' ? meta.prompt_blocks : meta.response_blocks,
    meta.content_blocks
  ];

  const rawBlocks = candidates.find((candidate) => Array.isArray(candidate)) as Array<Record<string, unknown>> | undefined;
  if (!rawBlocks) return [];

  return rawBlocks.map((block, index) => {
    const capabilityKey = stringFrom(block.capability_key) || stringFrom(block.capability) || stringFrom(block.key);
    const label = stringFrom(block.label) || stringFrom(block.title) || labelFromCapabilityKey(capabilityKey) || `Block ${index + 1}`;
    const role = stringFrom(block.role);
    const charCount = typeof block.char_count === 'number' ? block.char_count : stringFrom(block.content).length;
    return {
      index,
      label,
      capabilityKey,
      contentFormat: stringFrom(block.content_format) || stringFrom(block.format),
      content: stringFrom(block.content),
      role,
      source: stringFrom(block.source),
      enabled: block.enabled !== false,
      defaultCollapsed: typeof block.default_collapsed === 'boolean' ? block.default_collapsed : role !== 'user',
      charCount
    };
  });
}

function blockLabelForCodeFence(turnBlocks: ModelIoContentBlock[], fenceIndex: number, fallback: string): string {
  const block = turnBlocks[fenceIndex];
  if (!block) return fallback;
  return block.label;
}

function labelFromCapabilityKey(key: string): string {
  const normalized = key.trim();
  if (!normalized) return '';
  return normalized
    .replace(/[\/_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function modelIoBlockLabelFromMeta(meta: Record<string, unknown>, direction: ModelIoDirection, fallbackLanguage = ''): string {
  const explicitLabel = stringFrom(meta.block_label) || stringFrom(meta.label) || stringFrom(meta.title);
  if (explicitLabel) return explicitLabel;

  const capabilityKey = stringFrom(meta.capability_key) || stringFrom(meta.capability) || stringFrom(meta.source_capability) || stringFrom(meta.key);
  const capabilityLabel = labelFromCapabilityKey(capabilityKey);
  if (capabilityLabel) return `${capabilityLabel} ${direction === 'input' ? 'input' : direction === 'error' ? 'error' : 'output'}`;

  const source = asRecord(meta.source);
  const sourceCapability = source ? labelFromCapabilityKey(stringFrom(source.capability) || stringFrom(source.key)) : '';
  if (sourceCapability) return `${sourceCapability} ${direction === 'input' ? 'input' : direction === 'error' ? 'error' : 'output'}`;

  const language = fallbackLanguage.trim();
  if (language) return `${language} block`;

  return direction === 'input' ? 'Model input block' : direction === 'error' ? 'Model error block' : 'Model output block';
}

function pushModelIoTurn(
  turns: ModelIoTurn[],
  seen: Set<string>,
  event: ModelIoSourceEvent,
  direction: ModelIoDirection,
  role: string,
  content: string,
  meta: Record<string, unknown>,
  ordinal: number
) {
  const normalizedContent = formatReadableModelIoContent(content, direction);
  if (!normalizedContent) return;

  const key = [
    direction,
    role,
    event.created_at,
    stringFrom(meta.provider),
    stringFrom(meta.model),
    stringFrom(meta.transport),
    stringFrom(meta.step_id) || event.step_id || '',
    normalizedContent.slice(0, 512)
  ].join('|');

  if (seen.has(key)) return;
  seen.add(key);

  turns.push({
    id: `${event.id}:${direction}:${ordinal}`,
    sequenceNo: event.sequence_no ?? ordinal,
    createdAt: event.created_at,
    direction,
    role,
    content: normalizedContent,
    provider: stringFrom(meta.provider),
    model: stringFrom(meta.model),
    transport: stringFrom(meta.transport),
    source: event.kind || event.message || 'model',
    stepId: stringFrom(meta.step_id) || event.step_id || '',
    stageType: stringFrom(meta.stage_type),
    blockLabel: modelIoBlockLabelFromMeta(meta, direction),
    blocks: readModelIoContentBlocks(meta, direction)
  });
}

function pushInferencePayloadTurns(
  turns: ModelIoTurn[],
  seen: Set<string>,
  event: ModelIoSourceEvent,
  inferencePayload: Record<string, unknown>,
  ordinalBase: number
) {
  const modelIo = asRecord(inferencePayload.model_io);
  if (modelIo) {
    pushModelIoTurn(turns, seen, event, 'input', 'user', stringFrom(modelIo.input), modelIo, ordinalBase);
    pushModelIoTurn(turns, seen, event, stringFrom(modelIo.status) === 'failed' ? 'error' : 'output', 'assistant', stringFrom(modelIo.output), modelIo, ordinalBase + 1);
    return;
  }

  const result = asRecord(inferencePayload.result);
  const prompt = stringFrom(inferencePayload.prompt);
  const output = stringFrom(result?.text);
  const meta = {
    provider: stringFrom(inferencePayload.provider),
    model: stringFrom(inferencePayload.model),
    transport: stringFrom(result?.transport),
    capability_key: 'inference'
  };

  pushModelIoTurn(turns, seen, event, 'input', 'user', prompt, meta, ordinalBase);
  pushModelIoTurn(turns, seen, event, stringFrom(result?.message) ? 'error' : 'output', 'assistant', output, meta, ordinalBase + 1);
}

function collectModelIoTurns(events: ModelIoSourceEvent[]): ModelIoTurn[] {
  const turns: ModelIoTurn[] = [];
  const seen = new Set<string>();

  events.forEach((event, eventIndex) => {
    const payload = asRecord(event.payload) ?? {};
    const directModelIo = asRecord(payload.model_io);

    if (directModelIo && stringFrom(directModelIo.content)) {
      const direction = stringFrom(directModelIo.direction) as ModelIoDirection;
      pushModelIoTurn(
        turns,
        seen,
        event,
        direction === 'input' || direction === 'error' ? direction : 'output',
        stringFrom(directModelIo.role) || (direction === 'input' ? 'user' : 'assistant'),
        stringFrom(directModelIo.content),
        directModelIo,
        eventIndex * 10
      );
    }

    if (payload.capability === 'inference') {
      const resultPayload = asRecord(payload.result);
      if (resultPayload) {
        pushInferencePayloadTurns(turns, seen, event, resultPayload, eventIndex * 10 + 1);
      }
    }

    const capabilityResults = Array.isArray(payload.capability_results)
      ? payload.capability_results as Array<Record<string, unknown>>
      : [];

    capabilityResults.forEach((entry, entryIndex) => {
      if (stringFrom(entry.key) !== 'inference') return;
      const resultPayload = asRecord(entry.result);
      if (resultPayload) {
        pushInferencePayloadTurns(turns, seen, event, resultPayload, eventIndex * 10 + entryIndex + 1);
      }
    });
  });

  return turns
    .filter((turn, index, allTurns) => {
      const key = [
        turn.direction,
        turn.role,
        turn.stageType,
        turn.stepId,
        turn.provider,
        turn.model,
        turn.transport,
        normalizeModelHistoryContentForDedupe(turn.content)
      ].join('|');

      return allTurns.findIndex((candidate) => [
        candidate.direction,
        candidate.role,
        candidate.stageType,
        candidate.stepId,
        candidate.provider,
        candidate.model,
        candidate.transport,
        normalizeModelHistoryContentForDedupe(candidate.content)
      ].join('|') === key) === index;
    })
    .sort((a, b) => a.sequenceNo - b.sequenceNo || a.id.localeCompare(b.id));
}

function formatModelIoTranscript(turns: ModelIoTurn[], fallbackInput: string, fallbackOutput: string): string {
  if (turns.length > 0) return `${turns.length.toLocaleString()} model history turns`;

  const fallbackCount = [fallbackInput, fallbackOutput].filter((item) => item.trim()).length;
  if (fallbackCount > 0) return `${fallbackCount.toLocaleString()} fallback model history turns`;

  return '';
}

type ModelIoExchange = {
  id: string;
  sequenceNo: number;
  createdAt: string;
  stageType: string;
  stepId: string;
  provider: string;
  model: string;
  transport: string;
  input?: ModelIoTurn;
  output?: ModelIoTurn;
  error?: ModelIoTurn;
};

function normalizeModelHistoryContentForDedupe(value: string | undefined): string {
  return (value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

function groupModelIoExchanges(turns: ModelIoTurn[]): ModelIoExchange[] {
  const exchanges: ModelIoExchange[] = [];
  let current: ModelIoExchange | null = null;
  const seenExchanges = new Set<string>();

  turns.forEach((turn) => {
    if (turn.direction === 'input' || !current) {
      current = {
        id: turn.id,
        sequenceNo: turn.sequenceNo,
        createdAt: turn.createdAt,
        stageType: turn.stageType,
        stepId: turn.stepId,
        provider: turn.provider,
        model: turn.model,
        transport: turn.transport,
        input: turn.direction === 'input' ? turn : undefined,
        output: turn.direction === 'output' ? turn : undefined,
        error: turn.direction === 'error' ? turn : undefined
      };
      exchanges.push(current);
      return;
    }

    if (turn.direction === 'output') {
      current.output = turn;
      return;
    }

    if (turn.direction === 'error') {
      current.error = turn;
    }
  });

  return exchanges.filter((exchange) => {
    const key = [
      exchange.stageType,
      exchange.stepId,
      exchange.provider,
      exchange.model,
      exchange.transport,
      normalizeModelHistoryContentForDedupe(exchange.input?.content),
      normalizeModelHistoryContentForDedupe(exchange.output?.content),
      normalizeModelHistoryContentForDedupe(exchange.error?.content)
    ].join('|');

    if (seenExchanges.has(key)) return false;
    seenExchanges.add(key);
    return true;
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCodeBlockContent(language: string, code: string): string {
  const normalizedLanguage = language.trim().toLowerCase();
  const trimmedCode = code.trim();

  if (normalizedLanguage === 'json') {
    try {
      return JSON.stringify(JSON.parse(trimmedCode), null, 2);
    } catch {
      return trimmedCode;
    }
  }

  return trimmedCode;
}

function summarizeModelHistoryCodeBlock(label: string, language: string, code: string): string {
  const normalizedLanguage = language.trim().toLowerCase() || 'text';
  const trimmed = code.trim();
  const blockKind = label || `${normalizedLanguage} block`;

  if (!trimmed) return blockKind;

  if (normalizedLanguage === 'json') {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return `${blockKind} · ${parsed.length.toLocaleString()} items`;
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 6).join(', ');
        if (keys) return `${blockKind} · keys: ${keys}`;
      }
    } catch {
    }
  }

  const lineCount = trimmed.split('\n').length;
  return `${blockKind} · ${lineCount.toLocaleString()} line${lineCount === 1 ? '' : 's'} · ${trimmed.length.toLocaleString()} chars`;
}

function shouldCollapseModelHistoryCodeBlock(language: string, code: string): boolean {
  const normalizedLanguage = language.trim().toLowerCase() || 'text';
  const trimmed = code.trim();
  if (!trimmed) return false;
  if (trimmed.length > 500) return true;
  if (trimmed.split('\n').length > 12) return true;
  return normalizedLanguage === 'json' || normalizedLanguage === 'rust' || normalizedLanguage === 'rs' || normalizedLanguage === 'typescript' || normalizedLanguage === 'ts' || normalizedLanguage === 'javascript' || normalizedLanguage === 'js' || normalizedLanguage === 'text';
}

function capabilityBlockLanguage(block: ModelIoContentBlock): string {
  const format = block.contentFormat.trim().toLowerCase();
  if (format === 'json' || format === 'application/json') return 'json';
  if (format === 'rust' || format === 'rs') return 'rust';
  if (format === 'typescript' || format === 'ts') return 'typescript';
  if (format === 'javascript' || format === 'js') return 'javascript';
  if (format === 'markdown' || format === 'md') return 'markdown';
  return 'text';
}

function CapabilityContentBlock(props: { block: ModelIoContentBlock }) {
  const language = capabilityBlockLanguage(props.block);
  const code = formatCodeBlockContent(language, props.block.content);
  const summary = summarizeModelHistoryCodeBlock(props.block.label, language, code);

  if (props.block.role === 'user') {
    return (
      <Box p="sm">
        <Code
          block
          style={{
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          {code}
        </Code>
      </Box>
    );
  }

  return (
    <Box p="sm">
      <details open={!props.block.defaultCollapsed} style={{ border: '1px solid rgba(139,148,158,0.24)', borderRadius: 8, background: 'rgba(0,0,0,0.16)', padding: 10 }}>
        <summary style={{ cursor: 'pointer' }}>
          <Group component="span" gap="xs" wrap="wrap" align="center">
            <Text component="span" size="xs" fw={700} tt="uppercase" style={{ letterSpacing: '0.06em' }}>
              {props.block.label}
            </Text>
            {props.block.role ? <Badge size="xs" variant="outline">{props.block.role}</Badge> : null}
            {props.block.source ? <Badge size="xs" variant="outline">{props.block.source}</Badge> : null}
            <Badge size="xs" variant="outline">{(props.block.charCount || code.length).toLocaleString()} chars</Badge>
            <Text component="span" size="xs" c="dimmed" style={{ minWidth: 160, flex: '1 1 280px' }}>
              {summary}
            </Text>
          </Group>
        </summary>
        <Box mt="xs">
          <Code
            block
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
              fontSize: 12,
              lineHeight: 1.55,
            }}
          >
            {code}
          </Code>
        </Box>
      </details>
    </Box>
  );
}

function renderCapabilityBlocks(blocks: ModelIoContentBlock[]): JSX.Element[] {
  return blocks
    .filter((block) => block.content.trim())
    .map((block) => <CapabilityContentBlock key={`${block.index}:${block.capabilityKey}:${block.label}`} block={block} />);
}

function describeJsonValue(value: unknown): string {
  if (Array.isArray(value)) return `${value.length.toLocaleString()} item${value.length === 1 ? '' : 's'}`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    return `${keys.length.toLocaleString()} key${keys.length === 1 ? '' : 's'}${keys.length > 0 ? `: ${keys.slice(0, 6).join(', ')}` : ''}`;
  }
  if (typeof value === 'string') return `${value.length.toLocaleString()} chars`;
  if (value === null) return 'null';
  return typeof value;
}

function jsonBlockTitle(key: string, value: unknown, fallback: string): string {
  const normalizedKey = key.trim();
  if (normalizedKey) return labelFromCapabilityKey(normalizedKey);
  if (Array.isArray(value)) return `${fallback} array`;
  if (value && typeof value === 'object') return `${fallback} object`;
  return fallback;
}

function renderJsonModelHistoryContent(content: string, fallbackLabel: string): JSX.Element[] | null {
  const trimmed = content.trim();
  if (!trimmed || !(trimmed.startsWith('{') || trimmed.startsWith('['))) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const entries = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.entries(parsed as Record<string, unknown>)
    : [['', parsed]] as Array<[string, unknown]>;

  return entries.map(([key, value], index) => {
    const pretty = JSON.stringify(value, null, 2);
    const title = jsonBlockTitle(key, value, fallbackLabel || 'JSON response');
    const summary = describeJsonValue(value);

    return (
      <Box key={`json-response-${index}-${key || 'root'}`} p="sm">
        <details style={{ border: '1px solid rgba(139,148,158,0.24)', borderRadius: 8, background: 'rgba(0,0,0,0.16)', padding: 10 }}>
          <summary style={{ cursor: 'pointer' }}>
            <Group component="span" gap="xs" wrap="wrap" align="center">
              <Text component="span" size="xs" fw={700} tt="uppercase" style={{ letterSpacing: '0.06em' }}>
                {title}
              </Text>
              <Badge size="xs" variant="outline">json</Badge>
              <Badge size="xs" variant="outline">{pretty.length.toLocaleString()} chars</Badge>
              <Text component="span" size="xs" c="dimmed" style={{ minWidth: 160, flex: '1 1 280px' }}>
                {summary}
              </Text>
            </Group>
          </summary>
          <Box mt="xs">
            <Code
              block
              style={{
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                wordBreak: 'break-word',
                fontSize: 12,
                lineHeight: 1.55,
              }}
            >
              {pretty}
            </Code>
          </Box>
        </details>
      </Box>
    );
  });
}

function ModelHistoryMarkdownContent(props: { content: string; direction: ModelIoDirection; blockLabel: string; blocks: ModelIoContentBlock[] }) {
  const nodes: JSX.Element[] = [];
  const explicitCapabilityBlocks = renderCapabilityBlocks(props.blocks);
  const structuredJsonNodes = explicitCapabilityBlocks.length === 0
    ? renderJsonModelHistoryContent(props.content, props.blockLabel || modelIoBlockLabelFromMeta({}, props.direction, 'json'))
    : null;
  if (structuredJsonNodes) return <Stack gap={0}>{structuredJsonNodes}</Stack>;

  const fencePattern = /```([^\n`]*)\n([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = fencePattern.exec(props.content)) !== null) {
    const before = props.content.slice(cursor, match.index);
    const language = (match[1] || 'text').trim() || 'text';
    const code = formatCodeBlockContent(language, match[2] || '');

    if (before.trim()) {
      nodes.push(
        <Text
          key={`text-${index}`}
          component="div"
          size="sm"
          p="sm"
          style={{
            whiteSpace: 'pre-wrap',
            lineHeight: 1.65,
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
          }}
        >
          {before.trim()}
        </Text>
      );
    }

    const blockLabel = blockLabelForCodeFence(props.blocks, index, modelIoBlockLabelFromMeta({}, props.direction, language));
    const collapseCode = shouldCollapseModelHistoryCodeBlock(language, code);
    const codeSummary = summarizeModelHistoryCodeBlock(blockLabel, language, code);

    nodes.push(
      <Box key={`code-${index}`} p="sm">
        {collapseCode ? (
          <details style={{ border: '1px solid rgba(139,148,158,0.24)', borderRadius: 8, background: 'rgba(0,0,0,0.16)', padding: 10 }}>
            <summary style={{ cursor: 'pointer' }}>
              <Group component="span" gap="xs" wrap="nowrap">
                <Badge size="xs" variant="light">{blockLabel}</Badge>
                <Text component="span" size="xs" c="dimmed" truncate>
                  {codeSummary}
                </Text>
              </Group>
            </summary>
            <Box mt="xs">
              <Code
                block
                style={{
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  wordBreak: 'break-word',
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                {code}
              </Code>
            </Box>
          </details>
        ) : (
          <>
            <Group justify="space-between" mb={6}>
              <Badge size="xs" variant="light">{blockLabel}</Badge>
              <Badge size="xs" variant="outline">{code.length.toLocaleString()} chars</Badge>
            </Group>
            <Code
              block
              style={{
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                wordBreak: 'break-word',
                fontSize: 12,
                lineHeight: 1.55,
              }}
            >
              {code}
            </Code>
          </>
        )}
      </Box>
    );

    cursor = match.index + match[0].length;
    index += 1;
  }

  const after = props.content.slice(cursor);
  if (after.trim()) {
    nodes.push(
      <Text
        key={`text-${index}`}
        component="div"
        size="sm"
        p="sm"
        style={{
          whiteSpace: 'pre-wrap',
          lineHeight: 1.65,
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        }}
      >
        {after.trim()}
      </Text>
    );
  }

  return <Stack gap={0}>{explicitCapabilityBlocks.length > 0 ? explicitCapabilityBlocks : nodes}</Stack>;
}

function ModelTurnCard(props: { label: string; turn?: ModelIoTurn; tone: 'input' | 'output' | 'error' }) {
  if (!props.turn) return null;

  const toneStyles = props.tone === 'input'
    ? { border: 'rgba(88,166,255,0.45)', background: 'rgba(56,139,253,0.08)', badge: 'blue' }
    : props.tone === 'error'
      ? { border: 'rgba(248,81,73,0.55)', background: 'rgba(248,81,73,0.08)', badge: 'red' }
      : { border: 'rgba(63,185,80,0.45)', background: 'rgba(46,160,67,0.08)', badge: 'green' };

  return (
    <Box
      p="md"
      mt="sm"
      style={{
        border: `1px solid ${toneStyles.border}`,
        background: toneStyles.background,
        borderRadius: 12,
        minWidth: 0,
      }}
    >
      <Group justify="space-between" align="center" mb="xs">
        <Group gap="xs">
          <Text size="xs" fw={800} tt="uppercase" style={{ letterSpacing: '0.08em' }}>
            {props.label}
          </Text>
          <Badge size="xs" variant="outline">
            {props.turn.content.length.toLocaleString()} chars
          </Badge>
        </Group>
        <Badge size="xs" color={toneStyles.badge} variant="light">
          {props.turn.role}
        </Badge>
      </Group>
      <Box
        style={{
          border: '1px solid rgba(139,148,158,0.18)',
          borderRadius: 8,
          background: 'rgba(0,0,0,0.14)',
          overflow: 'hidden',
        }}
      >
        <ModelHistoryMarkdownContent content={props.turn.content} direction={props.turn.direction} blockLabel={props.turn.blockLabel} blocks={props.turn.blocks} />
      </Box>
    </Box>
  );
}

function modelHistoryCopyText(turns: ModelIoTurn[]): string {
  const exchanges = groupModelIoExchanges(turns);
  return exchanges
    .map((exchange, index) => {
      const lines = [
        `Exchange ${index + 1}`,
        [
          exchange.createdAt ? `Time: ${formatTimestamp(exchange.createdAt)}` : '',
          exchange.stageType ? `Stage: ${exchange.stageType}` : '',
          exchange.stepId ? `Step: ${exchange.stepId}` : '',
          exchange.model ? `Model: ${exchange.model}` : '',
          exchange.provider ? `Provider: ${exchange.provider}` : '',
          exchange.transport ? `Transport: ${exchange.transport}` : ''
        ].filter(Boolean).join(' · '),
        exchange.input ? `\nPROMPT SENT TO MODEL\n${exchange.input.content}` : '',
        exchange.output ? `\nMODEL RESPONSE\n${exchange.output.content}` : '',
        exchange.error ? `\nMODEL ERROR\n${exchange.error.content}` : ''
      ];
      return lines.filter(Boolean).join('\n');
    })
    .join('\n\n---\n\n');
}

function ModelHistoryContent(props: { turns: ModelIoTurn[]; fallbackInput: string; fallbackOutput: string; emptyText: string }) {
  let turns = props.turns;

  if (turns.length === 0) {
    const fallbackTurns: ModelIoTurn[] = [];
    if (props.fallbackInput.trim()) {
      fallbackTurns.push({
        id: 'fallback:input',
        sequenceNo: 0,
        createdAt: '',
        direction: 'input',
        role: 'user',
        content: formatReadableModelIoContent(props.fallbackInput, 'input'),
        provider: '',
        model: '',
        transport: '',
        source: 'fallback',
        stepId: '',
        stageType: '',
        blockLabel: 'Fallback model input',
        blocks: []
      });
    }
    if (props.fallbackOutput.trim()) {
      fallbackTurns.push({
        id: 'fallback:output',
        sequenceNo: 1,
        createdAt: '',
        direction: 'output',
        role: 'assistant',
        content: formatReadableModelIoContent(props.fallbackOutput, 'output'),
        provider: '',
        model: '',
        transport: '',
        source: 'fallback',
        stepId: '',
        stageType: '',
        blockLabel: 'Fallback model output',
        blocks: []
      });
    }
    turns = fallbackTurns;
  }

  const exchanges = groupModelIoExchanges(turns);
  const [selectedExchangeIndex, setSelectedExchangeIndex] = useState<number | null>(null);
  const [showTimeline, setShowTimeline] = useState(false);

  useEffect(() => {
    setSelectedExchangeIndex((previous) => {
      if (previous === null) return null;
      return Math.min(previous, Math.max(0, exchanges.length - 1));
    });
  }, [exchanges.length]);

  if (exchanges.length === 0) {
    return <Text size="sm" c="dimmed">{props.emptyText}</Text>;
  }

  const activeExchangeIndex = selectedExchangeIndex ?? exchanges.length - 1;
  const exchange = exchanges[activeExchangeIndex] ?? exchanges[exchanges.length - 1];
  const status = exchange.error ? 'failed' : exchange.output ? 'completed' : 'pending';
  const statusColor = exchange.error ? 'red' : exchange.output ? 'green' : 'yellow';
  const meta = [
    exchange.createdAt ? formatTimestamp(exchange.createdAt) : '',
    exchange.stageType ? `Stage: ${exchange.stageType}` : '',
    exchange.stepId ? `Step: ${exchange.stepId}` : '',
    exchange.model ? `Model: ${exchange.model}` : '',
    exchange.provider ? `Provider: ${exchange.provider}` : '',
    exchange.transport ? `Transport: ${exchange.transport}` : ''
  ].filter(Boolean);

  return (
    <Stack gap="md">
      <Card
        withBorder
        radius="md"
        p="sm"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 3,
          background: 'rgba(31,31,31,0.96)',
          borderColor: 'rgba(139,148,158,0.32)',
          backdropFilter: 'blur(8px)'
        }}
      >
        <Stack gap="xs">
          <Group justify="space-between" align="center">
            <Group gap="xs">
              <Badge variant="light">{exchanges.length.toLocaleString()} exchanges</Badge>
              <Badge color={statusColor} variant="light">Viewing {activeExchangeIndex + 1}</Badge>
              <Text size="xs" c="dimmed">
                {exchange.createdAt ? formatTimestamp(exchange.createdAt) : 'Latest exchange'}
              </Text>
            </Group>
            <Group gap="xs">
              <Button size="compact-xs" variant="subtle" onClick={() => setSelectedExchangeIndex(0)} disabled={activeExchangeIndex === 0}>
                First
              </Button>
              <Button size="compact-xs" variant="subtle" onClick={() => setSelectedExchangeIndex(Math.max(0, activeExchangeIndex - 1))} disabled={activeExchangeIndex === 0}>
                Previous
              </Button>
              <Button size="compact-xs" variant="subtle" onClick={() => setSelectedExchangeIndex(Math.min(exchanges.length - 1, activeExchangeIndex + 1))} disabled={activeExchangeIndex >= exchanges.length - 1}>
                Next
              </Button>
              <Button size="compact-xs" variant="subtle" onClick={() => setSelectedExchangeIndex(null)} disabled={activeExchangeIndex >= exchanges.length - 1 && selectedExchangeIndex === null}>
                Latest
              </Button>
              <Button size="compact-xs" variant="light" onClick={() => setShowTimeline((value) => !value)}>
                {showTimeline ? 'Hide history' : 'Show history'}
              </Button>
            </Group>
          </Group>
          {showTimeline ? (
            <Group gap={6} wrap="wrap">
              {exchanges.map((item, index) => (
                <Button
                  key={`jump-${item.id}`}
                  size="compact-xs"
                  variant={index === activeExchangeIndex ? 'filled' : 'light'}
                  color={item.error ? 'red' : item.output ? 'green' : 'yellow'}
                  onClick={() => setSelectedExchangeIndex(index)}
                >
                  {index + 1}{item.createdAt ? ` · ${formatTimestamp(item.createdAt)}` : ''}
                </Button>
              ))}
            </Group>
          ) : null}
        </Stack>
      </Card>

      <Card
        id={`model-exchange-${activeExchangeIndex + 1}`}
        key={exchange.id}
        withBorder
        radius="lg"
        p="md"
        style={{
          scrollMarginTop: 96,
          background: 'linear-gradient(180deg, rgba(255,255,255,0.055), rgba(255,255,255,0.025))',
          borderColor: 'rgba(139,148,158,0.32)',
          minWidth: 0,
          maxHeight: 'calc(100vh - 280px)',
          overflow: 'hidden',
        }}
      >
        <Stack gap="sm">
          <Group justify="space-between" align="flex-start" gap="md">
            <Stack gap={4} style={{ minWidth: 0 }}>
              <Text fw={800}>Exchange {activeExchangeIndex + 1}</Text>
              <Text size="xs" c="dimmed" style={{ lineHeight: 1.45 }}>
                {meta.join(' · ')}
              </Text>
            </Stack>
            <Badge color={statusColor} variant="light">
              {status}
            </Badge>
          </Group>
          <Divider />
          <ScrollArea.Autosize
            mah="calc(100vh - 420px)"
            type="auto"
            offsetScrollbars
            style={{ minHeight: 0 }}
          >
            <Stack gap="sm" pr="xs">
              <ModelTurnCard label="Prompt sent to model" turn={exchange.input} tone="input" />
              <ModelTurnCard label="Model response" turn={exchange.output} tone="output" />
              <ModelTurnCard label="Model error" turn={exchange.error} tone="error" />
            </Stack>
          </ScrollArea.Autosize>
        </Stack>
      </Card>
    </Stack>
  );
}

function formatCompileStageStream(commandResults: Array<Record<string, unknown>>): string {
  const parts: string[] = ['### COMPILE RESULTS'];

  for (const row of commandResults) {
    const label = typeof row.label === 'string' && row.label.trim()
      ? row.label.trim()
      : (typeof row.command === 'string' ? row.command.trim() : 'compile command');
    const command = typeof row.command === 'string' ? row.command : '';
    const status = typeof row.status === 'number' ? row.status : Number(row.status ?? -1);
    const stdout = typeof row.stdout === 'string' ? row.stdout.trim() : '';
    const stderr = typeof row.stderr === 'string' ? row.stderr.trim() : '';

    parts.push(`#### ${label}`);
    if (command) parts.push(`COMMAND: ${command}`);
    parts.push(`STATUS: ${Number.isFinite(status) ? status : -1}`);
    parts.push(`STDOUT:\n${stdout || '(empty)'}`);
    parts.push(`STDERR:\n${stderr || '(empty)'}`);
  }

  return parts.join('\n\n');
}


function formatTimestamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function statusColor(status: WorkflowRunStatus) {
  switch (status) {
    case 'success': return 'green';
    case 'error': return 'red';
    case 'running': return 'blue';
    case 'queued': return 'yellow';
    case 'waiting': return 'grape';
    case 'paused': return 'orange';
    case 'cancelled':
    case 'archived': return 'gray';
    default: return 'dark';
  }
}

function stepUsesCapability(step: WorkflowStepDefinition | null | undefined, capabilityKey: string): boolean {
  if (!step) return false;
  return (step.execution_plan ?? []).some((node) => node.kind === 'capability' && node.enabled !== false && node.key === capabilityKey);
}

function readNestedValue(root: unknown, path: string, fallback: unknown = ''): unknown {
  const parts = path.split('.').filter(Boolean);
  let current: unknown = root;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in (current as Record<string, unknown>))) {
      return fallback;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current ?? fallback;
}

function readStringValue(root: unknown, path: string, fallback = ''): string {
  const value = readNestedValue(root, path, fallback);
  return typeof value === 'string' ? value : String(value ?? fallback);
}

function readBooleanValue(root: unknown, path: string, fallback = false): boolean {
  return Boolean(readNestedValue(root, path, fallback));
}


const StageModifierActions = memo(function StageModifierActions(props: {
  actions: StageModifierAction[];
}) {
  const { actions } = props;
  if (actions.length === 0) return null;

  return (
    <Stack gap="xs">
      <Text fw={600} size="sm">Stage tools</Text>
      {actions.map((action) => (
        <Group key={action.key} justify="space-between" wrap="nowrap" align="flex-start" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 8, padding: 10 }}>
          <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
            <Group gap="xs" wrap="nowrap">
              <Text size="sm" fw={500}>{action.label}</Text>
              {action.status ? (
                <Badge variant="light" color={action.color ?? 'blue'}>{action.status}</Badge>
              ) : null}
              {action.lifecycle ? (
                <Badge variant="light" color={action.lifecycle === 'Non-persistent' ? 'orange' : 'gray'}>{action.lifecycle}</Badge>
              ) : null}
            </Group>
            {action.helperText ? <Text size="xs" c="dimmed">{action.helperText}</Text> : null}
          </Stack>
          <Group gap="xs" wrap="nowrap">
            {action.onToggle ? (
              <Button size="xs" variant="light" color={action.toggleColor ?? 'blue'} onClick={action.onToggle}>
                {action.toggleLabel ?? 'Toggle'}
              </Button>
            ) : null}
            {action.onOpen ? (
              <Button size="xs" variant="light" onClick={action.onOpen}>{action.buttonLabel}</Button>
            ) : null}
          </Group>
        </Group>
      ))}
    </Stack>
  );
});

const StageInferenceSettingsPanel = memo(function StageInferenceSettingsPanel(props: {
  fields: WorkflowStageField[];
  step: WorkflowStepDefinition;
  runtimeSettings: Record<string, unknown> | undefined;
  disabled: boolean;
  onSave: (settings: Record<string, unknown>) => Promise<void>;
}) {
  const { fields, step, runtimeSettings, disabled, onSave } = props;
  const fieldKey = (field: WorkflowStageField) => field.bind_to.split('.').slice(-1)[0]!;
  const templateValue = (field: WorkflowStageField) => readNestedValue(step, field.bind_to, field.default);
  const persisted = Object.fromEntries(fields.map((field) => [
    fieldKey(field),
    runtimeSettings?.[fieldKey(field)] ?? templateValue(field),
  ]));
  const persistedKey = JSON.stringify(persisted);
  const [draft, setDraft] = useState<Record<string, unknown>>(persisted);
  const [defaultPromptExpanded, setDefaultPromptExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(JSON.parse(persistedKey) as Record<string, unknown>);
    setError(null);
  }, [persistedKey]);

  const valid = fields.every((field) => {
    const value = draft[fieldKey(field)];
    if (field.type === 'integer') {
      const number = Number(value);
      return String(value ?? '').trim().length > 0 && Number.isInteger(number) && number >= 1 && number <= 86400;
    }
    return typeof value === 'string';
  });

  const settings = Object.fromEntries(fields.map((field) => [
    fieldKey(field),
    field.type === 'integer' ? Number(draft[fieldKey(field)]) : draft[fieldKey(field)],
  ]));
  const dirty = JSON.stringify(settings) !== persistedKey;

  function update(field: WorkflowStageField, value: unknown) {
    setDraft((current) => ({ ...current, [fieldKey(field)]: value }));
    setError(null);
  }

  async function save() {
    if (!valid || !dirty || saving || disabled) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack gap="xs">
      {fields.map((field) => field.type === 'integer' ? (
        <TextInput
          key={field.key}
          type="number"
          label={field.label}
          size="sm"
          min={1}
          max={86400}
          step={1}
          value={String(draft[fieldKey(field)] ?? '')}
          onChange={(event) => update(field, event.currentTarget.value)}
          disabled={disabled || saving}
        />
      ) : (
        <Stack key={field.key} gap={4}>
          <Group justify="space-between" wrap="nowrap">
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              leftSection={defaultPromptExpanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
              aria-expanded={defaultPromptExpanded}
              onClick={() => setDefaultPromptExpanded((current) => !current)}
              styles={{ root: { paddingLeft: 0 } }}
            >
              {field.label}
            </Button>
            <Text size="xs" c="dimmed">
              {String(draft[fieldKey(field)] ?? '').trim() ? 'Custom' : 'Inherited'}
            </Text>
          </Group>
          {defaultPromptExpanded ? (
            <Textarea
              aria-label={field.label}
              placeholder={field.ui?.placeholder || 'Leave blank to inherit the stage default'}
              value={String(draft[fieldKey(field)] ?? '')}
              onChange={(event) => update(field, event.currentTarget.value)}
              minRows={field.ui?.min_rows || 3}
              maxRows={10}
              autosize
              disabled={disabled || saving}
            />
          ) : null}
        </Stack>
      ))}
      {error ? <Alert color="red">{error}</Alert> : null}
      <Group justify="flex-end">
        <Button
          size="xs"
          variant="subtle"
          disabled={disabled || saving}
          onClick={() => setDraft(Object.fromEntries(fields.map((field) => [fieldKey(field), templateValue(field)])))}
        >
          Restore template
        </Button>
        <Button
          size="xs"
          loading={saving}
          disabled={disabled || !valid || !dirty}
          onClick={() => void save()}
        >
          Save
        </Button>
      </Group>
    </Stack>
  );
});

const BackendDrivenStageInputsPanel = memo(function BackendDrivenStageInputsPanel(props: {
  descriptor: WorkflowStageDescriptor | null;
  selectedWorkflowStep: WorkflowStepDefinition | null;
  selectedRunId: string | null;
  runtimeInferenceSettings: Record<string, unknown> | undefined;
  onSaveInferenceSettings: (settings: Record<string, unknown>) => Promise<void>;
  repoFragmentSummary: string | null;
  stageApplyError: string;
  stageCompileError: string;
  stageCompileCommandsText: string;
  stageUserInput: string;
  onStageUserInputDraftChange: (value: string) => void;
  inferenceConnectionStatus: InferenceConnectionStatus;
  inferenceTransport: InferenceTransport;
  sharedInferenceState: Record<string, unknown> | null;
  sharedPlannerFragmentState: Record<string, unknown> | null;
  plannerFeatureLabel: string | null;
  plannerAvailableForRepo: boolean;
  stageIncludeRepoContext: boolean;
  stageIncludeChangesetSchema: boolean;
  disabled: boolean;
  onToggleSharedRepoContext: () => void;
  onToggleSharedChangesetSchema: () => void;
  onOpenPlanner: () => void;
  onPatchSelectedStepConfig: (key: string, value: unknown) => void;
  onOpenInferenceConfig: () => void;
  onOpenDeployQA: () => void;
  onOpenRepoConfig: () => void;
  onOpenSchemaConfig: () => void;
  onOpenApplyErrorConfig: () => void;
  onOpenCompileErrorConfig: () => void;
  onOpenChanges: () => void;
}) {
  const {
    descriptor,
    selectedWorkflowStep,
    selectedRunId,
    runtimeInferenceSettings,
    onSaveInferenceSettings,
    repoFragmentSummary,
    stageApplyError,
    stageCompileError,
    stageCompileCommandsText,
    stageUserInput,
    onStageUserInputDraftChange,
    inferenceConnectionStatus,
    inferenceTransport,
    sharedInferenceState,
    sharedPlannerFragmentState,
    plannerFeatureLabel,
    plannerAvailableForRepo,
    stageIncludeRepoContext,
    stageIncludeChangesetSchema,
    disabled,
    onToggleSharedRepoContext,
    onToggleSharedChangesetSchema,
    onOpenPlanner,
    onPatchSelectedStepConfig,
    onOpenInferenceConfig,
    onOpenDeployQA,
    onOpenRepoConfig,
    onOpenSchemaConfig,
    onOpenApplyErrorConfig,
    onOpenCompileErrorConfig,
    onOpenChanges
  } = props;

  const fields = useMemo(() => descriptor ? flattenStageFields(descriptor) : [], [descriptor]);
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, unknown>>({});
  const userInputIdentity = `${selectedRunId ?? ''}:${selectedWorkflowStep?.id ?? ''}`;
  const [userInputDraft, setUserInputDraftState] = useState(stageUserInput);
  const inferenceSettingsFields = useMemo(() =>
    descriptor?.editable_fields.find((group) => group.key === 'inference_settings')?.fields ?? [],
    [descriptor]
  );

  const setUserInputDraft = useCallback((value: string) => {
    setUserInputDraftState(value);
    onStageUserInputDraftChange(value);
  }, [onStageUserInputDraftChange]);

  useEffect(() => {
    setUserInputDraftState(stageUserInput);
  }, [userInputIdentity, stageUserInput]);
  const usesInference = stepUsesCapability(selectedWorkflowStep, 'inference');
  const inferenceSettingsEditor = selectedWorkflowStep && inferenceSettingsFields.length > 0 ? (
    <StageInferenceSettingsPanel
      key={userInputIdentity}
      fields={inferenceSettingsFields}
      step={selectedWorkflowStep}
      runtimeSettings={runtimeInferenceSettings}
      disabled={disabled}
      onSave={onSaveInferenceSettings}
    />
  ) : null;
  const usesRepoContext = !!selectedWorkflowStep && (
    usesInference
    || selectedWorkflowStep.step_type === 'design'
    || selectedWorkflowStep.step_type === 'code'
    || !!selectedWorkflowStep.prompt?.include_repo_context
    || stepUsesCapability(selectedWorkflowStep, 'context_export')
  );
  const usesChangesetSchema = !!selectedWorkflowStep && (
    selectedWorkflowStep.step_type === 'code'
    || !!selectedWorkflowStep.prompt?.include_changeset_schema
  );
  const usesCompileCommands = stepUsesCapability(selectedWorkflowStep, 'compile_commands');
  const designModeDraftValue = fieldDrafts['config.design_mode'];
  const designMode = typeof designModeDraftValue === 'string'
    ? designModeDraftValue
    : readStringValue(selectedWorkflowStep, 'config.design_mode', 'v1');
  const plannerCapabilityState = (sharedPlannerFragmentState ?? {}) as Record<string, unknown>;
  const [plannerFragmentArmedDraft, setPlannerFragmentArmedDraft] = useState<boolean | null>(null);
  const [plannerSchemaArmedDraft, setPlannerSchemaArmedDraft] = useState<boolean | null>(null);
  const [plannerAutoApplyDraft, setPlannerAutoApplyDraft] = useState<boolean | null>(null);
  const selectedPlannerFeatureId = typeof plannerCapabilityState.feature_id === 'string' && plannerCapabilityState.feature_id.trim()
    ? plannerCapabilityState.feature_id
    : null;
  const planningFragmentArmed = plannerFragmentArmedDraft ?? Boolean(plannerCapabilityState.fragment_armed && selectedPlannerFeatureId);
  const fineFeatureFormatArmed = plannerSchemaArmedDraft ?? Boolean(plannerCapabilityState.schema_armed && selectedPlannerFeatureId);
  const autoNormalizeAndApplyToPlanner = plannerAutoApplyDraft ?? Boolean(plannerCapabilityState.auto_apply_armed && selectedPlannerFeatureId);
  const hasBackendPlanningFragment = Boolean(sharedPlannerFragmentState);
  const plannerSupportedStep = selectedWorkflowStep?.step_type === 'design' || selectedWorkflowStep?.step_type === 'code' || selectedWorkflowStep?.step_type === 'review';
  const showPlannerControls = Boolean(
    plannerSupportedStep
      && (
        hasBackendPlanningFragment
        || planningFragmentArmed
        || selectedPlannerFeatureId
        || plannerAvailableForRepo
      )
  );

  useEffect(() => {
    setPlannerFragmentArmedDraft(null);
    setPlannerSchemaArmedDraft(null);
    setPlannerAutoApplyDraft(null);
  }, [
    selectedWorkflowStep?.id,
    plannerCapabilityState.fragment_armed,
    plannerCapabilityState.schema_armed,
    plannerCapabilityState.auto_apply_armed
  ]);

  const modifierActions = useMemo<StageModifierAction[]>(() => {

    const actions: StageModifierAction[] = [];

    if (usesRepoContext) {
      const repoContextArmed = !!sharedInferenceState?.repo_context_armed;
      actions.push({
        key: 'repo_fragment',
        label: 'Context exporter',
        buttonLabel: 'Configure',
        onOpen: onOpenRepoConfig,
        toggleLabel: repoContextArmed ? 'Disarm' : 'Arm',
        toggleColor: repoContextArmed ? 'orange' : 'green',
        onToggle: onToggleSharedRepoContext,
        helperText: repoFragmentSummary ?? '0 files selected'
      });
    }

    if (usesChangesetSchema) {
      const changesetSchemaArmed = !!sharedInferenceState?.changeset_schema_armed;
      actions.push({
        key: 'changeset_schema',
        label: 'Schema',
        buttonLabel: 'Configure',
        onOpen: onOpenSchemaConfig,
        toggleLabel: changesetSchemaArmed ? 'Disarm' : 'Arm',
        toggleColor: changesetSchemaArmed ? 'orange' : 'green',
        onToggle: onToggleSharedChangesetSchema,
        helperText: 'Shared global capability surfaced in this stage.'
      });
    }

    if (showPlannerControls) {
      actions.push({
        key: 'planning_fragment',
        label: 'Planner fragment',
        buttonLabel: 'Open planner',
        onOpen: onOpenPlanner,
        toggleLabel: planningFragmentArmed ? 'Disarm' : 'Arm',
        toggleColor: planningFragmentArmed ? 'orange' : 'green',
        onToggle: () => {
          const next = !planningFragmentArmed;
          setPlannerFragmentArmedDraft(next);
          onPatchSelectedStepConfig('capabilities.planner.fragment_armed', next);
        },
        helperText: plannerFeatureLabel
          ? `Selected feature: ${plannerFeatureLabel}`
          : selectedPlannerFeatureId
            ? 'Selected feature is loading.'
            : 'No planner feature selected.'
      });
    }

    if (showPlannerControls && selectedWorkflowStep?.step_type === 'design') {
      actions.push({
        key: 'planner_schema',
        label: 'Planner schema',
        buttonLabel: '',
        toggleLabel: fineFeatureFormatArmed ? 'Disarm' : 'Arm',
        toggleColor: fineFeatureFormatArmed ? 'orange' : 'green',
        onToggle: () => {
          const next = !fineFeatureFormatArmed;
          setPlannerSchemaArmedDraft(next);
          onPatchSelectedStepConfig('capabilities.planner.schema_armed', next);
        },
        helperText: 'Inject planner schema into the next prompt.'
      });

      actions.push({
        key: 'planner_auto_apply',
        label: 'Planner apply',
        buttonLabel: '',
        toggleLabel: autoNormalizeAndApplyToPlanner ? 'Disarm' : 'Arm',
        toggleColor: autoNormalizeAndApplyToPlanner ? 'orange' : 'green',
        onToggle: () => {
          const next = !autoNormalizeAndApplyToPlanner;
          setPlannerAutoApplyDraft(next);
          onPatchSelectedStepConfig('capabilities.planner.auto_apply_armed', next);
        },
        helperText: 'Apply valid design-stage planner output back to the selected planner feature.'
      });
    }

    if (usesInference) {
      const sessions = (sharedInferenceState?.sessions ?? {}) as Record<string, Record<string, unknown>>;
      const stageSessions = (sharedInferenceState?.stage_sessions ?? {}) as Record<string, { session?: string }>;
      const stageType = selectedWorkflowStep?.step_type ?? '';
      const sessionName = stageSessions[stageType]?.session;
      const session = sessionName ? sessions[sessionName] : null;
      const transport = session?.transport;
      const lifecycle = session?.lifecycle;

      actions.push({
        key: 'inference',
        label: 'Inference',
        status: transport === 'browser' ? 'Browser' : transport === 'api' ? 'API' : 'Unmapped',
        lifecycle: lifecycle === 'non_persistent' ? 'Non-persistent' : lifecycle === 'persistent' ? 'Persistent' : undefined,
        color: transport === 'browser' ? 'violet' : transport === 'api' ? 'blue' : 'gray',
        buttonLabel: 'Configure',
        onOpen: onOpenInferenceConfig
      });
    }

    if (selectedWorkflowStep?.step_type === 'qa') {
      actions.push({
        key: 'deploy_qa',
        label: 'DeployQA',
        status: 'Configured',
        color: 'blue',
        buttonLabel: 'Configure',
        onOpen: onOpenDeployQA,
        helperText: 'Configure the QA command, shared dependencies, readiness, ports, and routing.'
      });
    }

    if (stageApplyError.trim()) {
      actions.push({
        key: 'apply_error',
        label: 'Apply error',
        status: 'Available',
        color: 'orange',
        buttonLabel: 'View',
        onOpen: onOpenApplyErrorConfig
      });
    }

    if (stageCompileError.trim()) {
      actions.push({
        key: 'compile_error',
        label: 'Compile error',
        status: 'Available',
        color: 'yellow',
        buttonLabel: 'View',
        onOpen: onOpenCompileErrorConfig
      });
    }

    return actions;
  }, [
    usesRepoContext,
    repoFragmentSummary,
    sharedInferenceState,
    onOpenRepoConfig,
    onToggleSharedRepoContext,
    usesChangesetSchema,
    onOpenSchemaConfig,
    onToggleSharedChangesetSchema,
    hasBackendPlanningFragment,
    plannerAvailableForRepo,
    showPlannerControls,
    planningFragmentArmed,
    onPatchSelectedStepConfig,
    onOpenPlanner,
    selectedPlannerFeatureId,
    usesInference,
    designMode,
    fineFeatureFormatArmed,
    autoNormalizeAndApplyToPlanner,
    selectedWorkflowStep,
    onOpenInferenceConfig,
    onOpenDeployQA,
    stageApplyError,
    onOpenApplyErrorConfig,
    stageCompileError,
    onOpenCompileErrorConfig
  ]);

  function valueForField(field: WorkflowStageField): unknown {
    if (field.bind_to === 'prompt.user_input') {
      return userInputDraft;
    }

    if (field.bind_to === 'execution.compile_checks.commands_text') {
      return stageCompileCommandsText;
    }

    const parts = field.bind_to.split('.');
    let current: unknown = selectedWorkflowStep ?? {};
    for (const part of parts) {
      if (!current || typeof current !== 'object' || !(part in (current as Record<string, unknown>))) {
        return field.default;
      }
      current = (current as Record<string, unknown>)[part];
    }
    return current ?? field.default;
  }

  useEffect(() => {
    setFieldDrafts(
      Object.fromEntries(
        fields.map((field) => [field.key, valueForField(field)])
      )
    );
  }, [fields, selectedWorkflowStep?.id, stageCompileCommandsText, stageUserInput]);

  function updateField(field: WorkflowStageField, value: unknown) {
    setFieldDrafts((prev) => ({
      ...prev,
      [field.key]: value
    }));

    if (field.bind_to === 'prompt.user_input') {
      setUserInputDraft(typeof value === 'string' ? value : String(value ?? ''));
      return;
    }

    onPatchSelectedStepConfig(field.bind_to, value);
  }

  function valueAtPath(root: unknown, path: string): unknown {
    return path.split('.').filter(Boolean).reduce<unknown>((cursor, part) => {
      if (cursor && typeof cursor === 'object' && part in cursor) {
        return (cursor as Record<string, unknown>)[part];
      }
      return undefined;
    }, root);
  }

  function fieldVisible(field: WorkflowStageField) {
    return (field.visible_when ?? []).every((condition) => {
      const value = condition.path in fieldDrafts
        ? fieldDrafts[condition.path]
        : valueAtPath(selectedWorkflowStep, condition.path);
      return value === condition.equals;
    });
  }

  function renderField(field: WorkflowStageField) {
    const value = field.key in fieldDrafts ? fieldDrafts[field.key] : valueForField(field);

    if (field.type === 'boolean') {
      return (
        <Switch
          key={field.key}
          label={field.label}
          checked={typeof value === 'boolean' ? value : Boolean(field.default)}
          onChange={(event) => updateField(field, event.currentTarget.checked)}
          disabled={disabled}
        />
      );
    }

    if (field.type === 'integer') {
      return (
        <TextInput
          key={field.key}
          label={field.label}
          value={String(typeof value === 'number' ? value : Number(value ?? field.default ?? 0) || 0)}
          onChange={(event) => updateField(field, Number(event.currentTarget.value || '0'))}
          disabled={disabled}
        />
      );
    }

    if (field.ui?.control === 'select') {
      return (
        <Select
          key={field.key}
          label={field.label}
          description={field.description}
          data={(field.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
          value={typeof value === 'string' ? value : String(field.default ?? '')}
          onChange={(nextValue) => updateField(field, nextValue ?? field.default ?? '')}
          disabled={disabled}
          clearable={!field.required}
        />
      );
    }

    if (field.bind_to === 'prompt.user_input') {
      return (
        <StageInputAttachments
          key={`${userInputIdentity}:${field.key}`}
          runId={selectedRunId}
          stepId={selectedWorkflowStep?.id ?? null}
          label={field.label}
          description={field.description}
          value={userInputDraft}
          onChange={setUserInputDraft}
          disabled={disabled}
          minRows={4}
        />
      );
    }

    if (field.type === 'multiline_text') {
      return (
        <Textarea
          key={field.key}
          label={field.label}
          description={field.description}
          value={typeof value === 'string' ? value : String(value ?? field.default ?? '')}
          onChange={(event) => updateField(field, event.currentTarget.value)}
          minRows={4}
          autosize
          disabled={disabled}
        />
      );
    }

    return (
      <TextInput
        key={field.key}
        label={field.label}
        description={field.description}
        value={typeof value === 'string' ? value : String(value ?? field.default ?? '')}
        onChange={(event) => updateField(field, event.currentTarget.value)}
        disabled={disabled}
      />
    );
  }

  return (
    <Stack>
      <Title order={6}>
        {selectedWorkflowStep?.step_type === 'qa'
          ? 'DeployQA'
          : `${descriptor?.label ?? selectedWorkflowStep?.name ?? 'Stage'} inputs`}
      </Title>
      {!descriptor ? (
        <StageInputAttachments
          key={userInputIdentity}
          runId={selectedRunId}
          stepId={selectedWorkflowStep?.id ?? null}
          value={userInputDraft}
          onChange={setUserInputDraft}
          disabled={disabled}
          minRows={2}
        />
      ) : null}
      {selectedWorkflowStep?.step_type !== 'qa'
        ? descriptor?.editable_fields.filter((group) => group.key !== 'inference_settings').map((group) => (
            <Stack key={group.key} gap="xs">
              {descriptor.editable_fields.filter((candidate) => candidate.key !== 'inference_settings' && candidate.fields.some((field) => fieldVisible(field))).length > 1 ? (
                <Text fw={500} size="xs" c="dimmed">{group.label}</Text>
              ) : null}
              {group.fields
                .filter((field) => fieldVisible(field))
                .map((field) => renderField(field))}
            </Stack>
          ))
        : null}

      {inferenceSettingsEditor}
      {selectedWorkflowStep?.step_type === 'review' ? (
        <Group>
          <Button variant="light" onClick={onOpenChanges} disabled={disabled}>
            Open changes
          </Button>
        </Group>
      ) : null}
      {selectedWorkflowStep?.step_type === 'qa' ? (
        <DeployQARuntime
          runId={selectedRunId}
          step={selectedWorkflowStep}
          disabled={disabled}
        />
      ) : null}

      <StageModifierActions actions={modifierActions} />
    </Stack>
  );
});

const SapImportStageControlsPanel = memo(function SapImportStageControlsPanel(props: {
  status: string | null;
  packageName: string;
  includeSubpackages: boolean;
  includeXmlArtifacts: boolean;
  searchBusy: boolean;
  checkedCount: number;
  onLoad: () => void;
  onApplySelection: () => void;
  onPackageNameChange: (value: string) => void;
  onIncludeSubpackagesChange: (value: boolean) => void;
  onIncludeXmlArtifactsChange: (value: boolean) => void;
}) {
  const {
    status,
    packageName,
    includeSubpackages,
    includeXmlArtifacts,
    searchBusy,
    checkedCount,
    onLoad,
    onApplySelection,
    onPackageNameChange,
    onIncludeSubpackagesChange,
    onIncludeXmlArtifactsChange
  } = props;

  return (
    <Stack>
      <Title order={6}>SAP Import inputs</Title>
      {status ? <Alert color="blue">{status}</Alert> : null}
      <Stack gap="md" style={{ minWidth: 0 }}>
        <Group align="end" wrap="wrap">
          <Button size="xs" variant="default" onClick={onLoad} loading={searchBusy}>
            Load
          </Button>
          <Button size="xs" variant="light" onClick={onApplySelection} disabled={checkedCount === 0}>
            Import selected
          </Button>
        </Group>

        <TextInput
          label="Package"
          value={packageName}
          onChange={(event) => onPackageNameChange(event.currentTarget.value)}
        />

        <Stack gap="xs">
          <Switch
            label="Include subpackages"
            checked={includeSubpackages}
            onChange={(event) => onIncludeSubpackagesChange(event.currentTarget.checked)}
          />
          <Switch
            label="Include XML artifacts"
            checked={includeXmlArtifacts}
            onChange={(event) => onIncludeXmlArtifactsChange(event.currentTarget.checked)}
          />
        </Stack>
      </Stack>
    </Stack>
  );
});

const SapImportObjectBrowserPanel = memo(function SapImportObjectBrowserPanel(props: {
  objects: SapSearchObject[];
  visibleObjects: SapSearchObject[];
  groupedObjects: Array<{ group: string; items: SapSearchObject[] }>;
  checkedUris: Set<string>;
  objectFilter: string;
  onObjectFilterChange: (value: string) => void;
  onClearFilter: () => void;
  onToggleUri: (uri: string, checked: boolean) => void;
  onToggleGroup: (items: SapSearchObject[], checked: boolean) => void;
}) {
  const {
    objects,
    visibleObjects,
    groupedObjects,
    checkedUris,
    objectFilter,
    onObjectFilterChange,
    onClearFilter,
    onToggleUri,
    onToggleGroup
  } = props;

  return (
    <Stack h="100%" gap="sm">
      <Group justify="space-between" align="center" wrap="wrap">
        <Text fw={600}>Package objects</Text>
        <Group gap="xs">
          <Text size="sm" c="dimmed">
            {visibleObjects.length} objects / {groupedObjects.length} groups
          </Text>
          <Button size="compact-xs" variant="subtle" onClick={onClearFilter} disabled={!objectFilter.trim()}>
            Clear filter
          </Button>
        </Group>
      </Group>

      <TextInput
        label="Filter loaded objects"
        placeholder="type, name, URI, package..."
        value={objectFilter}
        onChange={(event) => onObjectFilterChange(event.currentTarget.value)}
      />

      {objects.length === 0 ? (
        <Text c="dimmed" size="sm">No SAP objects loaded yet.</Text>
      ) : groupedObjects.length === 0 ? (
        <Text c="dimmed" size="sm">No selectable SAP objects match the current filter.</Text>
      ) : (
        <ScrollArea h="100%" type="auto">
          <Stack gap="xs" style={{ minWidth: 0, width: '100%' }}>
            {groupedObjects.map(({ group, items }) => {
              const selectedCount = items.filter((item) => checkedUris.has(item.uri)).length;
              const allSelected = items.length > 0 && selectedCount === items.length;
              return (
                <Box key={group} style={{ width: '100%', border: '1px solid var(--mantine-color-dark-4)', borderRadius: 8, padding: 10 }}>
                  <Stack gap="xs">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="xs">
                        <Text fw={600}>{group}</Text>
                        <Badge variant="light">{items.length}</Badge>
                        {selectedCount > 0 ? <Text size="sm" c="dimmed">{selectedCount} selected</Text> : null}
                      </Group>
                      <Group gap="xs">
                        <Button size="compact-xs" variant="subtle" onClick={() => onToggleGroup(items, true)} disabled={allSelected}>
                          Select all
                        </Button>
                        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onToggleGroup(items, false)} disabled={selectedCount === 0}>
                          Clear
                        </Button>
                      </Group>
                    </Group>

                    <Stack gap={2}>
                      {items.map((item) => {
                        const effectiveUri = item.uri;
                        const displayName = sapObjectDisplayName(item);
                        return (
                          <Group key={effectiveUri} align="flex-start" wrap="nowrap" style={{ borderTop: '1px solid var(--mantine-color-dark-4)', paddingTop: 6, minWidth: 0 }}>
                            <Checkbox
                              mt={2}
                              checked={checkedUris.has(effectiveUri)}
                              onChange={(event) => onToggleUri(effectiveUri, event.currentTarget.checked)}
                            />
                            <Stack gap={1} style={{ flex: 1, minWidth: 0 }}>
                              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                                <Text fw={500} truncate style={{ flex: 1, minWidth: 0 }}>{displayName}</Text>
                                <Code>{item.object_type}</Code>
                              </Group>
                              <Text size="xs" c="dimmed" truncate>
                                {effectiveUri}
                              </Text>
                            </Stack>
                          </Group>
                        );
                      })}
                    </Stack>
                  </Stack>
                </Box>
              );
            })}
          </Stack>
        </ScrollArea>
      )}
    </Stack>
  );
});

function sapObjectGroupKey(objectType: string): string {
  const value = objectType.trim().toUpperCase();
  if (!value) return 'UNKNOWN';
  const slash = value.indexOf('/');
  return slash >= 0 ? value.slice(0, slash) : value;
}

function sapObjectDisplayName(item: SapSearchObject): string {
  const raw = item.name.trim();
  if (raw && !/^=+$/.test(raw)) return raw;
  const fallback = (item.source_uri || item.uri).split('/').filter(Boolean).pop()?.trim();
  return fallback && fallback.length > 0 ? fallback : '(unnamed object)';
}

function sapObjectGroupLabel(objectType: string): string {
  const key = sapObjectGroupKey(objectType);
  return key === 'UNKNOWN' ? 'Unknown' : key;
}

function isStructuralSapObject(item: SapSearchObject): boolean {
  const type = item.object_type.trim().toUpperCase();
  const display = sapObjectDisplayName(item);
  if (type === 'DEVC/P' || type === 'DEVC/K') return true;
  if (!item.source_uri && type.startsWith('DEVC/')) return true;
  if (display === '(unnamed object)') return true;
  if (/^=+$/.test(item.name.trim())) return true;
  return false;
}

const SapExportStageInputsPanel = memo(function SapExportStageInputsPanel(props: {
  selectedWorkflowStep: WorkflowStepDefinition | null;
  runId: string | null;
  onPatchSelectedStepConfig: (key: string, value: unknown) => void;
}) {
  const { selectedWorkflowStep, runId, onPatchSelectedStepConfig } = props;
  const [manifestPathsText, setManifestPathsText] = useState('');
  const [autoActivate, setAutoActivate] = useState(true);

  const selectedManifestPaths = useMemo(
    () => new Set(manifestPathsText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)),
    [manifestPathsText]
  );

  const [scanBusy, setScanBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [manifests, setManifests] = useState<SapExportScanItem[]>([]);
  const [checkedManifestPaths, setCheckedManifestPaths] = useState<Set<string>>(new Set());

  useEffect(() => {
    const nextManifestPathsText = readStringValue(selectedWorkflowStep, 'config.sap_export.manifest_paths_text', '');
    setManifestPathsText(nextManifestPathsText);
    setAutoActivate(readBooleanValue(selectedWorkflowStep, 'config.sap_export.auto_activate', true));
    setCheckedManifestPaths(new Set(nextManifestPathsText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)));
  }, [selectedWorkflowStep?.id]);

  async function handleScan() {
    try {
      setScanBusy(true);
      setStatus(null);
      if (!runId) throw new Error('Select a workflow before scanning development changes');
      const result = await sapScanExportCandidates(runId);
      setManifests(result.manifests);
      const nextChecked = new Set<string>(selectedManifestPaths);
      for (const item of result.manifests) {
        if (selectedManifestPaths.has(item.manifest_path)) {
          nextChecked.add(item.manifest_path);
        }
      }
      setCheckedManifestPaths(nextChecked);
      setStatus(`Found ${result.count} exportable SAP manifest(s).`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setScanBusy(false);
    }
  }

  function toggleManifest(path: string, checked: boolean) {
    setCheckedManifestPaths((prev) => {
      const next = new Set(prev);
      if (checked) next.add(path); else next.delete(path);
      return next;
    });
  }

  function applySelection() {
    const next = Array.from(checkedManifestPaths).join('\n');
    setManifestPathsText(next);
    onPatchSelectedStepConfig('config.sap_export.manifest_paths_text', next);
    setStatus(`Selected ${checkedManifestPaths.size} manifest(s) for export.`);
  }

  return (
    <Stack>
      <Title order={6}>SAP Export inputs</Title>
      <Group align="end" wrap="wrap">
        <Button
          size="xs"
          variant="default"
          onClick={() => void handleScan()}
          loading={scanBusy}
          disabled={!runId}
        >
          Scan local SAP manifests
        </Button>
        <Button size="xs" variant="light" onClick={applySelection} disabled={checkedManifestPaths.size === 0}>
          Export selected
        </Button>
      </Group>
      {status ? <Alert color="blue">{status}</Alert> : null}
      <Group>
        <Switch
          label="Auto activate"
          checked={autoActivate}
          onChange={(event) => {
            const next = event.currentTarget.checked;
            setAutoActivate(next);
            onPatchSelectedStepConfig('config.sap_export.auto_activate', next);
          }}
        />
      </Group>
      <Divider label="Local export candidates" />
      {manifests.length === 0 ? (
        <Text c="dimmed" size="sm">No export candidates scanned yet.</Text>
      ) : (
        <ScrollArea h={420} type="auto">
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th></Table.Th>
                <Table.Th>Object</Table.Th>
                <Table.Th>Type</Table.Th>
                <Table.Th>Package</Table.Th>
                <Table.Th>Manifest</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {manifests.map((item) => (
                <Table.Tr key={item.manifest_path}>
                  <Table.Td>
                    <Checkbox
                      checked={checkedManifestPaths.has(item.manifest_path)}
                      onChange={(event) => toggleManifest(item.manifest_path, event.currentTarget.checked)}
                    />
                  </Table.Td>
                  <Table.Td>{item.object_name}</Table.Td>
                  <Table.Td><Code>{item.object_type}</Code></Table.Td>
                  <Table.Td>{item.package_name ?? ''}</Table.Td>
                  <Table.Td>
                    <Text size="xs">{item.manifest_path}</Text>
                    <Text size="xs" c="dimmed">{item.candidate_count} resource(s)</Text>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
    </Stack>
  );
});

const StageStreamPanel = memo(function StageStreamPanel(props: {
  renderStageStreamPanel: (emptyText: string) => JSX.Element;
}) {
  return (
    <Box h="100%">
      {props.renderStageStreamPanel('No stage stream yet.')}
    </Box>
  );
});

const workflowLiveBarKeyframes = `
@keyframes workflow-live-bar {
  0% { background-position: 0 0; }
  100% { background-position: 34px 0; }
}
`;

let canonicalChangesetSchemaCache: string | null = null;
const hydratedWorkflowEventRunIds = new Set<string>();
const hydratedRuntimeProjectionRunIds = new Set<string>();
const workflowEventHydrationByRunId = new Map<string, Promise<void>>();
const runtimeProjectionHydrationByRunId = new Map<string, Promise<void>>();

let canonicalChangesetSchemaRequest: Promise<string> | null = null;

async function getCachedCanonicalChangesetSchema(runId?: string): Promise<string> {
  if (canonicalChangesetSchemaCache !== null) {
    return canonicalChangesetSchemaCache;
  }

  if (!canonicalChangesetSchemaRequest) {
    canonicalChangesetSchemaRequest = getChangesetSchema(runId)
      .then((response) => {
        canonicalChangesetSchemaCache = response.schema;
        return response.schema;
      })
      .finally(() => {
        canonicalChangesetSchemaRequest = null;
      });
  }

  return canonicalChangesetSchemaRequest;
}

import { ApplicationSettings } from './ApplicationSettings';

export function WorkflowShell(props: {
  route?: {
    path: string;
    workflowRunId: string | null;
    workflowView?: 'workflow' | 'changes' | 'commits' | 'repository' | 'capabilities' | 'impact' | null;
    supervisorRunId: string | null;
    supervisorView?: 'planner' | null;
  };
  navigate?: (path: string) => void;
}) {
  const [view, setView] = useState<ShellView>('monitor');
  const [builderMode, setBuilderMode] = useState<BuilderMode>('builder');
  const [monitorView, setMonitorView] = useState<MonitorView>('workflow_list');
  const [monitorHomeView, setMonitorHomeView] = useState<MonitorHomeView>('workflows');
  const [activeWorkspaceTab, setActiveWorkspaceTab] = useState<WorkspaceTabKey>('workflows');
  const [workspaceTabMounts, setWorkspaceTabMounts] = useState<{
    runId: string | null;
    tabs: WorkspaceTabKey[];
  }>({ runId: null, tabs: ['workflows'] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overlayPlanner, setOverlayPlanner] = useState<{ supervisorId: string; title: string; rootRepoPath: string } | null>(null);

  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [templateExportOpen, setTemplateExportOpen] = useState(false);
  const [templateImportOpen, setTemplateImportOpen] = useState(false);
  const [templateExportSelection, setTemplateExportSelection] = useState<string[]>([]);
  const [templateImportBundle, setTemplateImportBundle] = useState<WorkflowTemplateBundle | null>(null);
  const [templateImportSelection, setTemplateImportSelection] = useState<number[]>([]);
  const [templateImportStrategy, setTemplateImportStrategy] = useState<TemplateConflictStrategy>('skip');
  const [templateTransferBusy, setTemplateTransferBusy] = useState(false);
  const [templateTransferMessage, setTemplateTransferMessage] = useState<string | null>(null);
  const templateImportFileRef = useRef<HTMLInputElement | null>(null);

  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const [allWorkflowEvents, setAllWorkflowEvents] = useState<Record<string, WorkflowEvent[]>>({});
  const [recentEventIds, setRecentEventIds] = useState<Set<string>>(new Set());
  const [eventStreamConnected, setEventStreamConnected] = useState(false);
  const [eventStreamStatusText, setEventStreamStatusText] = useState('Disconnected');
  const [eventWindow, setEventWindow] = useState(20);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [workflowBuilderCatalog, setWorkflowBuilderCatalog] = useState<WorkflowBuilderCatalog | null>(null);
  const [runtimeEvents, setRuntimeEvents] = useState<RuntimeEventStore>(emptyRuntimeEventStore);
  const [runtimeProjectionsByRunId, setRuntimeProjectionsByRunId] = useState<Record<string, EventChainSummaryResponse>>({});

  const selectedRunIdRef = useRef<string | null>(null);
  const receivedWorkflowEventIdsRef = useRef<Set<string>>(new Set());
  const allWorkflowEventsRef = useRef<Record<string, WorkflowEvent[]>>({});
  const hydratedWorkflowEventRunsRef = useRef<Set<string>>(new Set());
  const hydratedRuntimeProjectionRunsRef = useRef<Set<string>>(new Set());
  const runRefreshTimersRef = useRef<Record<string, number>>({});
  const runtimeProjectionInflightRef = useRef<Set<string>>(new Set());
  const runtimeProjectionLastRequestedAtRef = useRef<Record<string, number>>({});
  const workflowDetailContentRef = useRef<HTMLDivElement | null>(null);
  const [workflowDetailPanelHeight, setWorkflowDetailPanelHeight] = useState<number | null>(null);
  const [workflowMobileView, setWorkflowMobileView] = useState<'controls' | 'sessions' | 'events'>('sessions');


  function patchRuntimeDeployQAField<K extends keyof DeployQAValues>(
    key: K,
    value: DeployQAValues[K]
  ) {
    if (!selectedRunId || !runtimeDeployQAValues) return;

    const nextValues: DeployQAValues = {
      ...runtimeDeployQAValues,
      [key]: value,
    };
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const currentGlobalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const currentCapabilities = (currentGlobalState.capabilities ?? {}) as Record<string, unknown>;

    void patchWorkflowGlobalState(selectedRunId, {
      ...currentGlobalState,
      capabilities: {
        ...currentCapabilities,
        qa_environment: deployQACapabilityFromValues(
          nextValues,
          currentCapabilities.qa_environment
        ),
      },
    })
      .then(() => refreshRunDetails(selectedRunId))
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }

  async function saveSelectedStageInferenceSettings(settings: Record<string, unknown>) {
    if (!selectedRunId || !selectedWorkflowStep || isBackendRunLocked) {
      throw new Error('Workflow stage is unavailable or locked');
    }
    const runId = selectedRunId;
    const stepId = selectedWorkflowStep.id;
    await patchWorkflowStageState(runId, stepId, {
      execution_logic: {
        automation: settings,
      },
    });
    await refreshRunDetails(runId);
  }

  function patchSelectedStepDescriptorField(bindTo: string, value: unknown) {
    if (!selectedRunId || !selectedWorkflowStep) return;

    if (bindTo === 'prompt.user_input') {
      setStageUserInputDraft(typeof value === 'string' ? value : String(value ?? ''));
      return;
    } else if (bindTo === 'execution.compile_checks.commands_text') {
      setStageCompileCommandsText(typeof value === 'string' ? value : String(value ?? ''));
      return;
    } else if (
      bindTo === 'capabilities.planner.fragment_armed'
      || bindTo === 'capabilities.planner.schema_armed'
      || bindTo === 'capabilities.planner.auto_apply_armed'
    ) {
      const plannerKey = bindTo === 'capabilities.planner.fragment_armed'
        ? 'fragment_armed'
        : bindTo === 'capabilities.planner.schema_armed'
          ? 'schema_armed'
          : 'auto_apply_armed';
      void patchPlannerCapabilityState({
        [plannerKey]: Boolean(value)
      });
      return;
    } else if (bindTo === 'execution_logic.automation.inject_context') {
      setStageIncludeRepoContext(Boolean(value));
    } else if (bindTo === 'execution_logic.automation.inject_changeset_schema') {
      setStageIncludeChangesetSchema(Boolean(value));
    } else if (bindTo === 'execution_logic.automation.include_apply_error') {
      setStageIncludeApplyError(Boolean(value));
    } else if (bindTo === 'execution_logic.automation.include_compile_error') {
      setStageIncludeCompileError(Boolean(value));
    } else if (bindTo === 'execution_logic.automation.auto_apply_changeset') {
      setStageAutoApplyChangeset(Boolean(value));
    } else if (bindTo === 'review.notes') {
      setStageReviewNotes(typeof value === 'string' ? value : String(value ?? ''));
      return;
    } else if (bindTo === 'review.approved') {
      const checked = Boolean(value);
      setStageApproved(checked);
      if (checked) {
        setStageRejected(false);
      }
    } else if (bindTo === 'review.rejected') {
      const checked = Boolean(value);
      setStageRejected(checked);
      if (checked) {
        setStageApproved(false);
      }
    }

    const payload: Record<string, unknown> = {};
    const parts = bindTo.split('.').filter(Boolean);
    let cursor: Record<string, unknown> = payload;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      if (index === parts.length - 1) {
        cursor[part] = value;
      } else {
        const next: Record<string, unknown> = {};
        cursor[part] = next;
        cursor = next;
      }
    }
    void patchWorkflowStageState(selectedRunId, selectedWorkflowStep.id, payload)
      .then(() => refreshRunDetails(selectedRunId))
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await getWorkflowBuilderCatalog();
        if (!cancelled) {
          setWorkflowBuilderCatalog(next);
        }
      } catch {
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const [workflowName, setWorkflowName] = useState('Default workflow');
  const [workflowDescription, setWorkflowDescription] = useState('Design, code, and review workflow');
  const [repoRef, setRepoRef] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [compiledBuilderDefinition, setCompiledBuilderDefinition] = useState<WorkflowTemplateDefinition | null>(null);
  const compiledBuilderDefinitionRef = useRef<WorkflowTemplateDefinition | null>(null);

  function updateCompiledBuilderDefinition(definition: WorkflowTemplateDefinition | null) {
    const nextDefinition = definition ? structuredClone(definition) : null;
    compiledBuilderDefinitionRef.current = nextDefinition;
    setCompiledBuilderDefinition(nextDefinition);
  }
  const [loadedTemplateDefinition, setLoadedTemplateDefinition] = useState<WorkflowTemplateDefinition | null>(null);
  const [builderLoadRevision, setBuilderLoadRevision] = useState(0);
  const [builderGlobals, setBuilderGlobals] = useState<WorkflowTemplateDefinition['globals'] | null>(null);
  const [createRunAfterSave, setCreateRunAfterSave] = useState(true);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [loadTemplateOpen, setLoadTemplateOpen] = useState(false);
  const [globalCapabilitiesOpen, setGlobalCapabilitiesOpen] = useState(false);
  const [deployQAOpen, setDeployQAOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationSaving, setAutomationSaving] = useState(false);
  const [automationStatus, setAutomationStatus] = useState<string | null>(null);
  const [sharedDependenciesOpen, setSharedDependenciesOpen] = useState(false);
  const [sharedDependenciesDraft, setSharedDependenciesDraft] = useState<SharedDependenciesConfig>({
    enabled: false,
    providers: [],
  });

  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [pendingStageSelectionId, setPendingStageSelectionId] = useState<string | null>(null);
  const [pauseRequestBusy, setPauseRequestBusy] = useState(false);
  const [manualCapabilityStatus, setManualCapabilityStatus] = useState<string | null>(null);
  const [manualCapabilityBusy, setManualCapabilityBusy] = useState(false);
  const [manualCapabilityResponse, setManualCapabilityResponse] = useState('');

  const [inferenceTransport, setInferenceTransport] = useState<InferenceTransport>('api');
  const [browserProbe, setBrowserProbe] = useState<BrowserProbeResult | null>(null);
  const [inferenceBusy, setInferenceBusy] = useState(false);
  const [inferenceStatus, setInferenceStatus] = useState<string | null>(null);
  const [inferencePollBusy, setInferencePollBusy] = useState(false);
  const [inferenceConnected, setInferenceConnected] = useState(false);

  const [stageUserInput, setStageUserInputState] = useState('');
  const stageUserInputRef = useRef('');
  const stageUserInputDraftsRef = useRef<Map<string, string>>(new Map());
  const stageUserInputHydrationRef = useRef<string | null>(null);

  function setStageUserInput(value: string) {
    stageUserInputRef.current = value;
    setStageUserInputState(value);
  }

  const setStageUserInputDraft = useCallback((value: string) => {
    const draftKey = stageUserInputHydrationRef.current;
    if (draftKey) {
      stageUserInputDraftsRef.current.set(draftKey, value);
    }
    stageUserInputRef.current = value;
  }, []);
  const [stageIncludeRepoContext, setStageIncludeRepoContext] = useState(false);
  const [stageRepoContextGitRef, setStageRepoContextGitRef] = useState('WORKTREE');
  const [stageRepoContextExcludeDirectoriesText, setStageRepoContextExcludeDirectoriesText] = useState('');
  const [stageRepoContextExcludeFilesText, setStageRepoContextExcludeFilesText] = useState('');
  const [stageRepoContextExcludeRegexText, setStageRepoContextExcludeRegexText] = useState('');
  const [stageRepoContextIncludeOverrideRegexText, setStageRepoContextIncludeOverrideRegexText] = useState('');

  const [stageRepoContextSkipBinary, setStageRepoContextSkipBinary] = useState(true);
  const [stageRepoContextSkipGitignore, setStageRepoContextSkipGitignore] = useState(true);
  const [stageRepoContextIncludeStagedDiff, setStageRepoContextIncludeStagedDiff] = useState(false);
  const [stageRepoContextIncludeUnstagedDiff, setStageRepoContextIncludeUnstagedDiff] = useState(false);
  const [stageRepoContextInlinePrompt, setStageRepoContextInlinePrompt] = useState(false);
  const [stageIncludeChangesetSchema, setStageIncludeChangesetSchema] = useState(true);
  const [stageChangesetSchemaText, setStageChangesetSchemaText] = useState('');
  const [stageApplyError, setStageApplyError] = useState('');
  const [stageIncludeApplyError, setStageIncludeApplyError] = useState(true);
  const [stageReviewNotes, setStageReviewNotes] = useState('');
  const [stageCompileError, setStageCompileError] = useState('');
  const [stageIncludeCompileError, setStageIncludeCompileError] = useState(true);
  const [stageAutoApplyChangeset, setStageAutoApplyChangeset] = useState(true);
  const [stageCompileCommandsText, setStageCompileCommandsText] = useState('');
  const [stageApproved, setStageApproved] = useState(false);
  const [stageRejected, setStageRejected] = useState(false);

  const [repoContextConfigOpen, setRepoContextConfigOpen] = useState(false);
  const [globalInferenceConfigOpen, setGlobalInferenceConfigOpen] = useState(false);
  const [changesetSchemaBusy, setChangesetSchemaBusy] = useState(false);
  const [changesetSchemaConfigOpen, setChangesetSchemaConfigOpen] = useState(false);
  const [plannerFragmentConfigOpen, setPlannerFragmentConfigOpen] = useState(false);
  const [plannerSelectedFeatureIdDraft, setPlannerSelectedFeatureIdDraft] = useState<string | null>(null);
  const [plannerFeatureLabelsByKey, setPlannerFeatureLabelsByKey] = useState<Record<string, string>>({});
  const [applyErrorConfigOpen, setApplyErrorConfigOpen] = useState(false);
  const [globalApplyChangesetOpen, setGlobalApplyChangesetOpen] = useState(false);
  const [globalApplyChangesetText, setGlobalApplyChangesetText] = useState('');
  const [globalApplyChangesetResult, setGlobalApplyChangesetResult] = useState<ApplyChangesetResponse | null>(null);
  const [globalApplyChangesetPanelMode, setGlobalApplyChangesetPanelMode] = useState<'input' | 'output'>('input');
  const [globalApplyChangesetHistory, setGlobalApplyChangesetHistory] = useState<ChangesetAttemptSummary[]>([]);
  const [globalApplyChangesetHistoryBusy, setGlobalApplyChangesetHistoryBusy] = useState(false);
  const [gitPatchPayloadOpen, setGitPatchPayloadOpen] = useState(false);
  const [gitPatchPayloadMode, setGitPatchPayloadMode] = useState<'generate' | 'apply'>('generate');
  const [gitPatchPayloadScope, setGitPatchPayloadScope] = useState<'staged' | 'unstaged' | 'both'>('both');
  const [gitPatchPayloadText, setGitPatchPayloadText] = useState('');
  const [gitPatchPayloadReverse, setGitPatchPayloadReverse] = useState(false);
  const [gitPatchPayloadBusy, setGitPatchPayloadBusy] = useState(false);
  const [gitPatchPayloadStatus, setGitPatchPayloadStatus] = useState<string | null>(null);
  const [responseViewerOpen, setResponseViewerOpen] = useState(false);
  const [compileErrorConfigOpen, setCompileErrorConfigOpen] = useState(false);
  const [runContextOpen, setRunContextOpen] = useState(false);
  const [previewViewerMode, setPreviewViewerMode] = useState<'prompt' | 'response' | 'stream'>('stream');

  const [treeRootData, setTreeRootData] = useState<RepoTreeResponse | null>(null);
  const [treeChildrenByParent, setTreeChildrenByParent] = useState<Record<string, RepoTreeEntry[]>>({});
  const [loadingTreeDirs, setLoadingTreeDirs] = useState<Set<string>>(new Set());
  const [treeBusy, setTreeBusy] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selectedRepoPaths, setSelectedRepoPaths] = useState<string[]>([]);
  const [selectedRepoDirs, setSelectedRepoDirs] = useState<Set<string>>(new Set());
  const [repoFragmentFileCount, setRepoFragmentFileCount] = useState(0);

  const [expandedStageIds, setExpandedStageIds] = useState<Set<string>>(new Set());
  const [collapsedStageIds, setCollapsedStageIds] = useState<Set<string>>(new Set());
  const [manuallyExpandedLiveExecutionIds, setManuallyExpandedLiveExecutionIds] = useState<Set<string>>(new Set());
  const [manuallyCollapsedLiveExecutionIds, setManuallyCollapsedLiveExecutionIds] = useState<Set<string>>(new Set());
  const [expandedLiveEventIds, setExpandedLiveEventIds] = useState<Set<string>>(new Set());
  const [liveExecutionChains, setLiveExecutionChains] = useState<Record<string, LiveExecutionChainState>>({});
  const [liveExecutionTrails, setLiveExecutionTrails] = useState<LiveStageTrail[]>([]);
  const [stickyCompletedLiveExecutionId, setStickyCompletedLiveExecutionId] = useState<string | null>(null);
  const [liveNow, setLiveNow] = useState(() => Date.now());

  useEffect(() => {
    const styleId = 'workflow-live-bar-keyframes';
    if (document.getElementById(styleId)) return;
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = workflowLiveBarKeyframes;
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, []);

  const selectedRun = useMemo(() => runs.find((run) => run.id === selectedRunId) ?? null, [runs, selectedRunId]);

  useEffect(() => {
    if (monitorView !== 'workflow_detail') return;
    if (!selectedRun) return;
    const runTitle = selectedRun.title?.trim() || 'Untitled';
    const tabTitle = workflowTabTitle(activeWorkspaceTab);
    document.title = tabTitle === 'workflow'
      ? `Workflow · ${runTitle}`
      : `Workflow · ${tabTitle} · ${runTitle}`;
  }, [monitorView, selectedRun, activeWorkspaceTab]);
  const isArchivedRun = selectedRun?.status === 'archived';
  const isInteractiveMode = selectedRun?.status === 'paused'
    || selectedRun?.status === 'waiting'
    || selectedRun?.status === 'draft'
    || selectedRun?.status === 'success'
    || selectedRun?.status === 'complete'
    || selectedRun?.status === 'error'
    || selectedRun?.status === 'cancelled';
  const isManualMode = isInteractiveMode;
  const isBackendRunLocked = Boolean(
    busy
    || manualCapabilityBusy
    || selectedRun?.status === 'queued'
    || selectedRun?.status === 'running'
  );
  const canRequestRunPause = Boolean(
    selectedRunId
    && !pauseRequestBusy
    && (
      selectedRun?.status === 'queued'
      || selectedRun?.status === 'running'
      || selectedRun?.status === 'waiting'
      || busy
      || manualCapabilityBusy
    )
  );
  const selectedRunTemplate = selectedRun?.template_id ? templates.find((template) => template.id === selectedRun.template_id) ?? null : null;

  const selectedRunDefinition = useMemo<WorkflowTemplateDefinition | null>(() => {
    return selectedRun?.definition ?? null;
  }, [selectedRun?.definition]);

  const selectedRunAutomation = useMemo<Partial<AutomationProfile>>(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const runtimeAutomation = globalState.automation;

    if (runtimeAutomation && typeof runtimeAutomation === 'object' && !Array.isArray(runtimeAutomation)) {
      return runtimeAutomation as Partial<AutomationProfile>;
    }

    const definitionAutomation = selectedRunDefinition?.globals?.automation;
    if (definitionAutomation && typeof definitionAutomation === 'object' && !Array.isArray(definitionAutomation)) {
      return definitionAutomation as Partial<AutomationProfile>;
    }

    return {};
  }, [selectedRun?.context, selectedRunDefinition]);

  const selectedRunAutomationControls = useMemo<WorkflowAutomationControlDescriptor[]>(
    () => workflowBuilderCatalog?.automation_controls ?? [],
    [workflowBuilderCatalog]
  );

  const selectedRunInvokedCapabilities = useMemo(() => {
    const capabilities = new Set<string>();

    for (const step of selectedRunDefinition?.steps ?? []) {
      for (const node of step.execution_plan ?? []) {
        if (node.kind !== 'capability' || node.enabled === false) {
          continue;
        }

        const key = node.key.trim().toLowerCase();
        if (key === 'gateway_model/changeset' || key === 'changeset_apply') {
          capabilities.add('changeset');
        } else {
          capabilities.add(key);
        }
      }
    }

    return Array.from(capabilities);
  }, [selectedRunDefinition]);


  async function saveRuntimeAutomation(profile: AutomationProfile) {
    if (!selectedRunId) {
      return;
    }

    setAutomationSaving(true);
    setAutomationStatus(null);

    try {
      const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
      const currentGlobalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;

      await patchWorkflowGlobalState(selectedRunId, {
        ...currentGlobalState,
        automation: structuredClone(profile),
      });
      await refreshRunDetails(selectedRunId);
      setAutomationStatus('Saved');
      setAutomationOpen(false);
    } catch (err) {
      setAutomationStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setAutomationSaving(false);
    }
  }

  const selectedRunSharedDependencies = useMemo<SharedDependenciesConfig>(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const capabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    const runtimeValue = capabilities.shared_dependencies ?? globalState.shared_dependencies;

    if (runtimeValue && typeof runtimeValue === 'object' && !Array.isArray(runtimeValue)) {
      const value = runtimeValue as Record<string, unknown>;
      return {
        enabled: value.enabled === true,
        providers: Array.isArray(value.providers)
          ? value.providers as SharedDependenciesConfig['providers']
          : [],
      };
    }

    const definitionCapabilities = selectedRunDefinition?.globals?.capabilities ?? {};
    const definitionValue = definitionCapabilities.shared_dependencies
      ?? selectedRunDefinition?.globals?.shared_dependencies;

    if (definitionValue && typeof definitionValue === 'object' && !Array.isArray(definitionValue)) {
      return definitionValue as SharedDependenciesConfig;
    }

    return {
      enabled: false,
      providers: [],
    };
  }, [selectedRun?.context, selectedRunDefinition]);

  const selectedRunQAStage = useMemo(() => {
    return selectedRunDefinition?.steps.find((step) => step.step_type === 'qa') ?? null;
  }, [selectedRunDefinition]);

  function openSharedDependenciesFromCockpit() {
    setSharedDependenciesDraft(structuredClone(selectedRunSharedDependencies));
    setSharedDependenciesOpen(true);
  }

  function openDeployQAFromCockpit() {
    if (!selectedRunQAStage) {
      setError('This workflow does not contain a DeployQA stage.');
      return;
    }

    setSelectedStepId(selectedRunQAStage.id);
    setDeployQAOpen(true);
  }

  async function saveRuntimeSharedDependencies(next: SharedDependenciesConfig) {
    setSharedDependenciesDraft(next);
    if (!selectedRunId) return;

    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const currentGlobalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;

    const currentCapabilities = (currentGlobalState.capabilities ?? {}) as Record<string, unknown>;
    const nextGlobalState: Record<string, unknown> = {
      ...currentGlobalState,
      capabilities: {
        ...currentCapabilities,
        shared_dependencies: next,
      },
    };

    delete nextGlobalState.shared_dependencies;

    await patchWorkflowGlobalState(selectedRunId, nextGlobalState);

    await refreshRunDetails(selectedRunId);
  }

  function normalizeCheckpointDisposition(disposition: string) {
    if (
      disposition === 'continue_auto'
      || disposition === 'auto'
      || disposition === 'autonomous'
      || disposition === 'move_next'
      || disposition === 'continue'
    ) return 'continue_auto';
    if (
      disposition === 'select_stage'
      || disposition === 'select'
      || disposition === 'continue_manual'
      || disposition === 'manual'
    ) return 'select_stage';
    if (disposition === 'pause_error' || disposition === 'pause' || disposition === 'paused') return 'pause_error';
    return disposition;
  }

  function checkpointDispositionLabel(disposition: string) {
    switch (normalizeCheckpointDisposition(disposition)) {
      case 'continue_auto':
        return 'Continue';
      case 'select_stage':
        return 'Select stage';
      case 'pause_error':
        return 'Pause';
      default:
        return disposition.replace(/_/g, ' ');
    }
  }

  function checkpointDispositionColor(disposition: string) {
    switch (normalizeCheckpointDisposition(disposition)) {
      case 'continue_auto':
        return 'green';
      case 'select_stage':
        return 'blue';
      case 'pause_error':
        return 'yellow';
      default:
        return undefined;
    }
  }

  const pendingDispositionReview = useMemo(() => {
    const workflowEngine = ((selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine ?? undefined) as Record<string, unknown> | undefined;
    const runState = (workflowEngine?.run_state ?? {}) as Record<string, unknown>;
    const blockedOn = (runState.blocked_on ?? null) as Record<string, unknown> | null;

    if (!blockedOn) return null;

    const kind = typeof blockedOn.kind === 'string' ? blockedOn.kind : '';
    if (kind !== 'capability_user_input' && kind !== 'operator_checkpoint') return null;

    const availableDispositions = Array.isArray(blockedOn.available_dispositions)
      ? blockedOn.available_dispositions.filter(
          (value): value is string => typeof value === 'string' && value.trim().length > 0
        )
      : [];

    return {
      stageId: typeof blockedOn.stage_id === 'string' ? blockedOn.stage_id : '',
      stageType: typeof blockedOn.stage_type === 'string' ? blockedOn.stage_type : '',
      stageExecutionId: typeof blockedOn.stage_execution_id === 'string' ? blockedOn.stage_execution_id : '',
      capabilityInvocationId: typeof blockedOn.capability_invocation_id === 'string' ? blockedOn.capability_invocation_id : '',
      recommendedDisposition: typeof blockedOn.recommended_disposition === 'string' ? blockedOn.recommended_disposition : '',
      nextStepId: typeof blockedOn.next_step_id === 'string' ? blockedOn.next_step_id : '',
      message: typeof blockedOn.message === 'string' ? blockedOn.message : '',
      availableDispositions
    };
  }, [selectedRun?.context]);

  const hasPendingDispositionReview = Boolean(pendingDispositionReview);

  async function resolveWorkflowDispositionReview(
    runId: string,
    disposition: string,
    selectedStepId?: string | null
  ) {
    if (!pendingDispositionReview) {
      throw new Error('The operator checkpoint is no longer active.');
    }

    if (
      !pendingDispositionReview.stageExecutionId
      || !pendingDispositionReview.capabilityInvocationId
    ) {
      throw new Error('The active operator checkpoint is missing its execution identity. Refresh the workflow and try again.');
    }

    return resolveWorkflowDispositionReviewRequest(
      runId,
      disposition,
      {
        stageExecutionId: pendingDispositionReview.stageExecutionId,
        capabilityInvocationId: pendingDispositionReview.capabilityInvocationId
      },
      selectedStepId
    );
  }

  async function handleDispositionReview(
    disposition: string,
    selectedStepId?: string | null
  ) {
    if (!selectedRunId || !pendingDispositionReview) return;

    const runId = selectedRunId;
    const normalizedDisposition = normalizeCheckpointDisposition(disposition);

    try {
      setBusy(true);
      setError(null);
      await resolveWorkflowDispositionReview(
        runId,
        normalizedDisposition,
        selectedStepId
      );
      await refreshRunDetails(runId);

      if (normalizedDisposition === 'select_stage' && selectedStepId) {
        setSelectedStepId(selectedStepId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await refreshRunDetails(runId).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const selectedRunStepId = selectedStepId ?? selectedRun?.current_step_id ?? selectedRunDefinition?.steps[0]?.id ?? null;

  const selectedWorkflowStep = useMemo(() => {
    return selectedRunDefinition?.steps.find((step) => step.id === selectedRunStepId) ?? null;
  }, [selectedRunDefinition, selectedRunStepId]);

  const runtimeDeployQAValues = useMemo(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const capabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    return deployQAValuesFromCapability(capabilities.qa_environment);
  }, [selectedRun?.context]);


  const [sapImportPackageName, setSapImportPackageName] = useState('');
  const [sapImportIncludeSubpackages, setSapImportIncludeSubpackages] = useState(true);
  const [sapImportIncludeXmlArtifacts, setSapImportIncludeXmlArtifacts] = useState(false);
  const [sapImportSelectedObjectUrisText, setSapImportSelectedObjectUrisText] = useState('');
  const [sapImportSearchBusy, setSapImportSearchBusy] = useState(false);
  const [sapImportApplyBusy, setSapImportApplyBusy] = useState(false);
  const [sapImportStatus, setSapImportStatus] = useState<string | null>(null);
  const [sapImportObjects, setSapImportObjects] = useState<SapSearchObject[]>([]);
  const [sapImportCheckedUris, setSapImportCheckedUris] = useState<Set<string>>(new Set());
  const [sapImportObjectFilter, setSapImportObjectFilter] = useState('');

  const sapImportSelectedObjectUris = useMemo(
    () => new Set(sapImportSelectedObjectUrisText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)),
    [sapImportSelectedObjectUrisText]
  );

  const sapImportVisibleObjects = useMemo(() => {
    const needle = sapImportObjectFilter.trim().toLowerCase();
    return sapImportObjects.filter((item) => {
      if (isStructuralSapObject(item)) return false;
      if (!needle) return true;
      const effectiveUri = (item.source_uri || item.uri).toLowerCase();
      const displayName = sapObjectDisplayName(item).toLowerCase();
      const objectType = item.object_type.toLowerCase();
      const packageNameValue = (item.package_name ?? '').toLowerCase();
      return displayName.includes(needle)
        || objectType.includes(needle)
        || packageNameValue.includes(needle)
        || effectiveUri.includes(needle);
    });
  }, [sapImportObjects, sapImportObjectFilter]);

  const sapImportGroupedObjects = useMemo(() => {
    const grouped = new Map<string, SapSearchObject[]>();
    for (const item of sapImportVisibleObjects) {
      const key = sapObjectGroupLabel(item.object_type);
      const bucket = grouped.get(key) ?? [];
      bucket.push(item);
      grouped.set(key, bucket);
    }
    return Array.from(grouped.entries())
      .map(([group, items]) => ({
        group,
        items: items.slice().sort((a, b) => {
          const typeCompare = a.object_type.localeCompare(b.object_type);
          if (typeCompare !== 0) return typeCompare;
          return sapObjectDisplayName(a).localeCompare(sapObjectDisplayName(b));
        })
      }))
      .sort((a, b) => a.group.localeCompare(b.group));
  }, [sapImportVisibleObjects]);

  useEffect(() => {
    if (selectedWorkflowStep?.step_type !== 'sap_import') {
      return;
    }
    setSapImportPackageName(readStringValue(selectedWorkflowStep, 'config.sap_import.package_name', ''));
    setSapImportIncludeSubpackages(readBooleanValue(selectedWorkflowStep, 'config.sap_import.include_subpackages', true));
    setSapImportIncludeXmlArtifacts(readBooleanValue(selectedWorkflowStep, 'config.sap_import.include_xml_artifacts', false));
    const nextUrisText = readStringValue(selectedWorkflowStep, 'config.sap_import.object_uris_text', '');
    setSapImportSelectedObjectUrisText(nextUrisText);
    setSapImportCheckedUris(new Set(nextUrisText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)));
    setSapImportObjectFilter('');
    setSapImportStatus(null);
  }, [selectedWorkflowStep?.id, selectedWorkflowStep?.step_type]);

  async function handleSapImportSearch() {
    const packageName = sapImportPackageName.trim();
    if (!packageName) {
      setSapImportStatus(null);
      return;
    }

    try {
      setSapImportSearchBusy(true);
      setSapImportStatus(null);
      if (!selectedRunId) throw new Error('Select a workflow before searching the development repository');
      const result = await sapSearchObjects(selectedRunId, packageName, sapImportIncludeSubpackages);
      setSapImportObjects(result.objects);
      const nextChecked = new Set<string>(sapImportSelectedObjectUris);
      for (const item of result.objects) {
        const effectiveUri = item.uri;
        if (sapImportSelectedObjectUris.has(effectiveUri)) {
          nextChecked.add(effectiveUri);
        }
      }
      setSapImportCheckedUris(nextChecked);
      const selectableCount = result.objects.filter((item) => !isStructuralSapObject(item)).length;
      const hiddenCount = result.count - selectableCount;
      setSapImportStatus(
        hiddenCount > 0
          ? `Loaded ${selectableCount} SAP object(s). Hid ${hiddenCount} structural package node(s).`
          : `Loaded ${selectableCount} SAP object(s).`
      );
    } catch (error) {
      setSapImportStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSapImportSearchBusy(false);
    }
  }

  function toggleSapImportUri(uri: string, checked: boolean) {
    setSapImportCheckedUris((prev) => {
      const next = new Set(prev);
      if (checked) next.add(uri); else next.delete(uri);
      return next;
    });
  }

  function toggleSapImportGroup(items: SapSearchObject[], checked: boolean) {
    setSapImportCheckedUris((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        const effectiveUri = item.uri;
        if (checked) next.add(effectiveUri); else next.delete(effectiveUri);
      }
      return next;
    });
  }

  async function applySapImportSelection() {
    const nextChecked = Array.from(sapImportCheckedUris);
    const selectedObjects = sapImportObjects
      .filter((item) => nextChecked.includes(item.uri))
      .map((item) => ({
        object_uri: item.uri,
        object_name: item.name,
        object_type: item.object_type,
        package_name: item.package_name ?? null,
        source_uri: item.source_uri ?? null
      }));
    const next = selectedObjects.map((item) => item.object_uri).join('\n');

    setSapImportSelectedObjectUrisText(next);
    patchSelectedStepDescriptorField('config.sap_import.object_uris_text', next);
    patchSelectedStepDescriptorField('config.sap_import.selected_objects', selectedObjects);
    patchSelectedStepDescriptorField('config.sap_import.package_name', sapImportPackageName);
    patchSelectedStepDescriptorField('config.sap_import.include_xml_artifacts', sapImportIncludeXmlArtifacts);

    if (selectedObjects.length === 0) {
      setSapImportStatus('Select at least one SAP object to import.');
      return;
    }

    try {
      setSapImportApplyBusy(true);
      setSapImportStatus(null);
      setSapImportStatus(`Prepared ${selectedObjects.length} SAP object(s) for workflow import.`);
    } catch (error) {
      setSapImportStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSapImportApplyBusy(false);
    }
  }

  const workflowStageDescriptors = useMemo(
    () => workflowBuilderCatalog ? descriptorMap(workflowBuilderCatalog) : {},
    [workflowBuilderCatalog]
  );

  const selectedStageDescriptor = useMemo(() => {
    if (!selectedWorkflowStep) return null;
    const stepType = selectedWorkflowStep.step_type;
    return workflowStageDescriptors[stepType] ?? workflowStageDescriptors[stepType.trim().toLowerCase()] ?? null;
  }, [selectedWorkflowStep, workflowStageDescriptors]);

  const inferenceRequiredForSelectedStep = useMemo(
    () => stepUsesCapability(selectedWorkflowStep, 'inference'),
    [selectedWorkflowStep]
  );

  const pendingStageSelection = pendingStageSelectionId
    ? selectedRunDefinition?.steps.find((step) => step.id === pendingStageSelectionId) ?? null
    : null;
  const sharedInferenceState = useMemo(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const capabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    return (capabilities.inference ?? null) as Record<string, unknown> | null;
  }, [selectedRun?.context]);
  const sharedPlannerFragmentState = useMemo(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const capabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    return (capabilities.planner ?? null) as Record<string, unknown> | null;
  }, [selectedRun?.context]);
  const supervisorContext = useMemo(() => {
    return ((selectedRun?.context as Record<string, unknown> | undefined)?.supervisor ?? null) as Record<string, unknown> | null;
  }, [selectedRun?.context]);

  const selectedPlannerFeatureId = plannerSelectedFeatureIdDraft
    ?? (typeof sharedPlannerFragmentState?.feature_id === 'string' && sharedPlannerFragmentState.feature_id.trim() ? sharedPlannerFragmentState.feature_id : null);

  const selectedPlannerWorkspaceId = typeof sharedPlannerFragmentState?.planner_id === 'string' && sharedPlannerFragmentState.planner_id.trim()
    ? sharedPlannerFragmentState.planner_id
    : null;
  const selectedPlannerFeatureLabelKey = selectedPlannerFeatureId
    ? `${selectedPlannerWorkspaceId ?? 'canonical'}:${selectedPlannerFeatureId}`
    : null;
  const selectedPlannerFeatureLabel = selectedPlannerFeatureLabelKey
    ? plannerFeatureLabelsByKey[selectedPlannerFeatureLabelKey] ?? null
    : null;

  useEffect(() => {
    if (!selectedPlannerFeatureId || !selectedPlannerFeatureLabelKey) return;
    if (plannerFeatureLabelsByKey[selectedPlannerFeatureLabelKey]) return;

    let cancelled = false;
    const loadFeature = selectedPlannerWorkspaceId
      ? getPlanner(selectedPlannerWorkspaceId).then((planner) => planner.features.find((item) => item.id === selectedPlannerFeatureId) ?? null)
      : getPlannerFeature(selectedPlannerFeatureId);

    void loadFeature
      .then((feature) => {
        if (cancelled) return;
        const title = feature?.title?.trim() ?? '';
        if (!title) return;
        setPlannerFeatureLabelsByKey((prev) => ({
          ...prev,
          [selectedPlannerFeatureLabelKey]: title
        }));
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [selectedPlannerWorkspaceId, selectedPlannerFeatureId, selectedPlannerFeatureLabelKey, plannerFeatureLabelsByKey]);

  const selectedStageState = useMemo(() => {
    const workflowEngine = (selectedRun?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const stageOverrides = (workflowEngine?.stage_overrides ?? {}) as Record<string, unknown>;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const capabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    const globalRepoContext = (capabilities.context_export ?? null) as Record<string, unknown> | null;
    const stepId = selectedStepId ?? selectedRun?.current_step_id ?? '';
    const localStageOverride = (stageOverrides[stepId] ?? null) as Record<string, unknown> | null;
    if (!localStageOverride && !globalRepoContext && !sharedInferenceState) {
      return null;
    }
    return {
      ...(globalRepoContext ? { repo_context: globalRepoContext } : {}),
      ...(sharedInferenceState ? { inference: sharedInferenceState } : {}),
      ...(localStageOverride ?? {})
    } as Record<string, unknown>;
  }, [selectedRun?.context, selectedRun?.current_step_id, selectedStepId, sharedInferenceState]);

  const persistedDiffPanelState = useMemo<DiffPanelState>(() => {
    const review = (selectedStageState?.review ?? {}) as Record<string, unknown>;
    const sourceControl = (review.source_control ?? {}) as Record<string, unknown>;
    return {
      selected_scope: sourceControl.selected_scope === 'staged' ? 'staged' : 'unstaged',
      selected_path: typeof sourceControl.selected_path === 'string' && sourceControl.selected_path.trim()
        ? sourceControl.selected_path
        : null,
      diff_style: sourceControl.diff_style === 'split' ? 'split' : 'unified',
      only_changes: Boolean(sourceControl.whole_file) ? false : sourceControl.only_changes !== false,
      context_lines: typeof sourceControl.context_lines === 'number' ? sourceControl.context_lines : 4,
      whole_file: Boolean(sourceControl.whole_file)
    };
  }, [selectedStageState]);
  const [localReviewSourceControlState, setLocalReviewSourceControlState] = useState<DiffPanelState>({
    selected_scope: 'unstaged',
    selected_path: null,
    diff_style: 'unified',
    only_changes: true,
    context_lines: 4,
    whole_file: false
  });
  useEffect(() => {
    if (selectedWorkflowStep?.step_type === 'review') {
      setLocalReviewSourceControlState(persistedDiffPanelState);
    }
  }, [persistedDiffPanelState, selectedWorkflowStep?.step_type]);
  const reviewSourceControlState = localReviewSourceControlState;

  const rootTreeEntries = useMemo(() => treeChildrenByParent[''] ?? [], [treeChildrenByParent]);
  const selectedRepoPathSet = useMemo(() => new Set(selectedRepoPaths), [selectedRepoPaths]);
  const repoFragmentSummary = useMemo(() => {
    return `${repoFragmentFileCount} file${repoFragmentFileCount === 1 ? '' : 's'} selected`;
  }, [repoFragmentFileCount]);

  const contextExportSelectionKey = JSON.stringify({
    includeDirectories: Array.from(selectedRepoDirs).sort(),
    includeFiles: Array.from(new Set(selectedRepoPaths.map((value) => value.trim()).filter(Boolean))).sort(),
    excludeDirectories: stageRepoContextExcludeDirectoriesText
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean)
      .sort(),
    excludeFiles: stageRepoContextExcludeFilesText
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean)
      .sort(),
    excludeRegex: stageRepoContextExcludeRegexText
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean),
    includeOverrideRegex: stageRepoContextIncludeOverrideRegexText
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean),
    gitRef: stageRepoContextGitRef.trim() || 'WORKTREE',
    skipBinary: stageRepoContextSkipBinary,
    skipGitignore: stageRepoContextSkipGitignore
  });

  useEffect(() => {
    const selection = JSON.parse(contextExportSelectionKey) as {
      includeDirectories: string[];
      includeFiles: string[];
      excludeDirectories: string[];
      excludeFiles: string[];
      excludeRegex: string[];
      includeOverrideRegex: string[];
      gitRef: string;
      skipBinary: boolean;
      skipGitignore: boolean;
    };

    if (selection.includeDirectories.length === 0 && selection.includeFiles.length === 0) {
      setRepoFragmentFileCount(0);
      return;
    }

    let cancelled = false;

    if (view === 'builder') {
      setRepoFragmentFileCount(0);
      return;
    }

    const runId = selectedRun?.id ?? '';
    if (!runId) {
      setRepoFragmentFileCount(0);
      return;
    }

    void getWorkflowContextExportSummary(runId, {
        git_ref: selection.gitRef,
        include_files: selection.includeFiles,
        include_directories: selection.includeDirectories,
        exclude_files: selection.excludeFiles,
        exclude_directories: selection.excludeDirectories,
        exclude_regex: selection.excludeRegex,
        include_override_regex: selection.includeOverrideRegex,
        skip_binary: selection.skipBinary,
        skip_gitignore: selection.skipGitignore
    })
      .then((response) => {
        if (!cancelled) {
          setRepoFragmentFileCount(response.included_file_count);
        }
      })
      .catch(() => {
        if (!cancelled) setRepoFragmentFileCount(0);
      });

    return () => {
      cancelled = true;
    };
  }, [view, repoRef, selectedRun?.id, contextExportSelectionKey]);

  const selectedStageHydrationKey = `${selectedRun?.id ?? ''}:${selectedStepId ?? selectedRun?.current_step_id ?? ''}`;

  const definition = useMemo<WorkflowTemplateDefinition>(() => compiledBuilderDefinition ?? ({
    version: 1,
    globals: {
      resources: {
        repo: {
          repo_ref: '',
          git_ref: 'WORKTREE'
        }
      },
      capabilities: {
        inference: {},
        context_export: {},
        changeset_schema: {},
        'gateway_model/changeset': {},
        compile_commands: {},
        'sap/import': {},
        'sap/export': {}
      },
      automation: {
        guardrails: {
          changeset_context_inject_after_failures: 3,
          changeset_pause_after_failures: 6,
          compile_pause_after_failures: 5
        }
      }
    },
    steps: []
  }), [compiledBuilderDefinition]);



  const inferenceConnectionStatus = useMemo<InferenceConnectionStatus>(() => {
    if (inferenceTransport === 'api') {
      return {
        color: 'blue',
        label: 'API MODE'
      };
    }

    return {
      color: 'violet',
      label: 'BROWSER MODE'
    };
  }, [inferenceTransport]);

  const inferenceRequiresConnection = false;
  const inferenceReady = true;
  const showStageStream = true;

  const shouldPollBrowserInference = false;

  const inferenceSummaryText = inferenceConnectionStatus.label;

  useEffect(() => {
    setJsonDraft(JSON.stringify(definition, null, 2));
  }, [definition]);

  function applyLiveWorkflowEvent(event: StageExecutionEvent) {
    if (receivedWorkflowEventIdsRef.current.has(event.id)) return;
    receivedWorkflowEventIdsRef.current.add(event.id);

    const scope: RuntimeEventEnvelope['scope'] = event.capability_invocation_id
      ? 'capability_invocation'
      : event.stage_execution_id
        ? 'stage_execution'
        : 'workflow_run';

    const envelope: RuntimeEventEnvelope = {
      scope,
      node_key: `workflow_run:${event.run_id}`,
      run_id: event.run_id,
      event
    };

    setRuntimeEvents((prev) => reduceRuntimeEvent(prev, envelope));
    applyIncomingWorkflowEvent(event.run_id, event);
    setRuntimeProjectionsByRunId((prev) => {
      const projected = projectRuntimeLifecycleEvent(prev[event.run_id], event);
      if (!projected) return prev;
      return {
        ...prev,
        [event.run_id]: projected
      };
    });
  }

  useEffect(() => {
    selectedRunIdRef.current = selectedRunId;
  }, [selectedRunId]);

  useEffect(() => {
    setWorkspaceTabMounts((current) => {
      if (current.runId !== selectedRunId) {
        return { runId: selectedRunId, tabs: [activeWorkspaceTab] };
      }
      if (current.tabs.includes(activeWorkspaceTab)) return current;
      return {
        runId: selectedRunId,
        tabs: [...current.tabs, activeWorkspaceTab]
      };
    });
  }, [selectedRunId, activeWorkspaceTab]);

  const mountedWorkspaceTabs = workspaceTabMounts.runId === selectedRunId
    ? workspaceTabMounts.tabs.includes(activeWorkspaceTab)
      ? workspaceTabMounts.tabs
      : [...workspaceTabMounts.tabs, activeWorkspaceTab]
    : [activeWorkspaceTab];

  useEffect(() => {
    const contentElement = workflowDetailContentRef.current;
    if (!contentElement) return;

    function updatePanelHeight(element: HTMLDivElement) {
      if (window.matchMedia('(max-width: 1199px)').matches) {
        setWorkflowDetailPanelHeight(null);
        return;
      }

      const top = element.closest('.mdev-workflow-detail-grid')?.getBoundingClientRect().top ?? element.getBoundingClientRect().top;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const height = Math.max(320, Math.floor(viewportHeight - top - 16));
      setWorkflowDetailPanelHeight((previous) => previous === height ? previous : height);
    }

    const updateCurrentPanelHeight = () => updatePanelHeight(contentElement);

    updateCurrentPanelHeight();

    const observer = new ResizeObserver(updateCurrentPanelHeight);
    observer.observe(contentElement);
    window.addEventListener('resize', updateCurrentPanelHeight);
    window.visualViewport?.addEventListener('resize', updateCurrentPanelHeight);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateCurrentPanelHeight);
      window.visualViewport?.removeEventListener('resize', updateCurrentPanelHeight);
    };
  }, [selectedRunId, selectedRunStepId, activeWorkspaceTab]);


  useEffect(() => {
    const routedRunId = props.route?.workflowRunId ?? null;
    const routedSupervisorRunId = props.route?.supervisorRunId ?? null;
    const routedPath = props.route?.path ?? window.location.pathname;

    if (routedRunId) {
      const routedWorkflowTab = workspaceTabFromRouteView(props.route?.workflowView ?? null);
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_detail' ? value : 'workflow_detail');
      setActiveWorkspaceTab((value) => value === routedWorkflowTab ? value : routedWorkflowTab);
      if (routedRunId !== selectedRunIdRef.current) {
        setSelectedRunId(routedRunId);
      }
      return;
    }

    if (routedSupervisorRunId || routedPath === '/supervisors') {
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_list' ? value : 'workflow_list');
      setMonitorHomeView((value) => value === 'supervisor' ? value : 'supervisor');
      setActiveWorkspaceTab((value) => value === 'workflows' ? value : 'workflows');
      return;
    }

    if (routedPath === '/templates') {
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_list' ? value : 'workflow_list');
      setMonitorHomeView((value) => value === 'templates' ? value : 'templates');
      setActiveWorkspaceTab((value) => value === 'workflows' ? value : 'workflows');
      return;
    }

    if (routedPath === '/settings') {
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_list' ? value : 'workflow_list');
      setMonitorHomeView((value) => value === 'settings' ? value : 'settings');
      setActiveWorkspaceTab((value) => value === 'workflows' ? value : 'workflows');
      return;
    }

    if (routedPath === '/runtime') {
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_list' ? value : 'workflow_list');
      setMonitorHomeView((value) => value === 'runtime' ? value : 'runtime');
      setActiveWorkspaceTab((value) => value === 'workflows' ? value : 'workflows');
      return;
    }

    if (routedPath === '/workflows' || routedPath === '/') {
      setView((value) => value === 'monitor' ? value : 'monitor');
      setMonitorView((value) => value === 'workflow_list' ? value : 'workflow_list');
      setMonitorHomeView((value) => value === 'workflows' ? value : 'workflows');
      setActiveWorkspaceTab((value) => value === 'workflows' ? value : 'workflows');
    }
  }, [props.route?.path, props.route?.workflowRunId, props.route?.workflowView, props.route?.supervisorRunId, props.route?.supervisorView]);

  useEffect(() => {
    if (!selectedRunId) return;
    if (monitorView !== 'workflow_detail') return;
    if (props.route?.supervisorRunId) return;
    const nextPath = workflowTabRoute(selectedRunId, activeWorkspaceTab);
    if ((props.route?.path ?? window.location.pathname) === nextPath) return;
    props.navigate?.(nextPath);
  }, [selectedRunId, monitorView, activeWorkspaceTab, props.route?.workflowRunId, props.route?.workflowView, props.route?.supervisorRunId, props.navigate]);



  useEffect(() => {
    allWorkflowEventsRef.current = allWorkflowEvents;
  }, [allWorkflowEvents]);

  useEffect(() => {
    return () => {
      for (const timer of Object.values(runRefreshTimersRef.current)) {
        window.clearTimeout(timer);
      }
      runRefreshTimersRef.current = {};
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialGraph() {
      try {
        const snapshot = await getRuntimeSnapshot({ scope: 'all' });
        if (cancelled) return;
        setRuntimeEvents((prev) => reduceRuntimeSnapshot(prev, snapshot));
        hydrateRunsFromRuntimeSnapshot(snapshot.nodes);
      } catch {
      }
    }

    void loadInitialGraph();

    const unsubscribe = subscribeRuntimeEventBus({
      onOpen: () => {
        if (cancelled) return;
        setRuntimeEvents((prev) => ({ ...prev, connected: true }));
      },
      onClose: () => {
        if (cancelled) return;
        setRuntimeEvents((prev) => ({ ...prev, connected: false }));
      },
      onError: () => {
        if (cancelled) return;
        setRuntimeEvents((prev) => ({ ...prev, connected: false }));
      },
      onSnapshot: (snapshot) => {
        if (cancelled) return;
        setRuntimeEvents((prev) => reduceRuntimeSnapshot(prev, snapshot));
        hydrateRunsFromRuntimeSnapshot(snapshot.nodes ?? []);
      },
      onProjection: (projection) => {
        if (cancelled) return;
        setRuntimeProjectionsByRunId((prev) => {
          const existing = prev[projection.run_id];
          if (existing === projection) return prev;
          return {
            ...prev,
            [projection.run_id]: projection
          };
        });
      },
      onEvent: (incoming) => {
        if (cancelled) return;
        applyLiveWorkflowEvent(incoming.event);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [props.route?.workflowRunId]);

  useEffect(() => {
    const routedRunId = props.route?.workflowRunId?.trim() ?? '';

    if (!routedRunId) {
      void refreshRunsAndTemplates();
      return;
    }

    let cancelled = false;
    void Promise.all([
      getRun(routedRunId),
      listTemplates()
    ]).then(([run, templatesRes]) => {
      if (cancelled) return;
      setRuns((prev) => {
        const existing = prev.find((item) => item.id === run.id);
        if (!existing) return [run, ...prev];

        const existingUpdatedAt = Date.parse(existing.updated_at);
        const fetchedUpdatedAt = Date.parse(run.updated_at);
        const existingIsNewer = Number.isFinite(existingUpdatedAt)
          && Number.isFinite(fetchedUpdatedAt)
          && existingUpdatedAt > fetchedUpdatedAt;

        return [existingIsNewer ? existing : run, ...prev.filter(item => item.id !== run.id)];
      });
      setTemplates(templatesRes);
      setSelectedRunId(run.id);
      if (!selectedTemplateId && templatesRes[0]) {
        setSelectedTemplateId(templatesRes[0].id);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [props.route?.workflowRunId]);

  useEffect(() => {
    if (!selectedRunId) return;

    const runId = selectedRunId;

    async function hydrateSelectedWorkflowEvents() {
      const historyRequest = hydrateWorkflowEventsFromHistory(runId, eventWindow)
        .finally(() => {
          workflowEventHydrationByRunId.delete(runId);
        });
      workflowEventHydrationByRunId.set(runId, historyRequest);
      await historyRequest;

      if (!hydratedRuntimeProjectionRunIds.has(runId)) {
        let request = runtimeProjectionHydrationByRunId.get(runId);
        if (!request) {
          request = hydrateRuntimeProjection(runId, eventWindow)
            .finally(() => {
              runtimeProjectionHydrationByRunId.delete(runId);
            });
          runtimeProjectionHydrationByRunId.set(runId, request);
        }
        await request;
      }
    }

    void hydrateSelectedWorkflowEvents().catch(() => undefined);
  }, [selectedRunId, eventWindow]);

  useEffect(() => {
    if (!selectedRunId) {
      setEvents([]);
      setLiveExecutionTrails([]);
      return;
    }

    const storedEvents = runtimeEvents.workflowEventsByRunId[selectedRunId] ?? [];
    const workflowEvents = storedEvents as WorkflowEvent[];
    const projection = runtimeProjectionsByRunId[selectedRunId] ?? null;
    setEvents(workflowEvents);
    setAllWorkflowEvents((prev) => prev[selectedRunId] === workflowEvents ? prev : {
      ...prev,
      [selectedRunId]: workflowEvents
    });
    setLiveExecutionTrails(projection ? mapLiveExecutionTrailsFromProjection(projection) : []);

  }, [selectedRunId, runtimeEvents.workflowEventsByRunId, runtimeProjectionsByRunId]);

  useEffect(() => {
    setEventStreamConnected(runtimeEvents.connected);
    setEventStreamStatusText(runtimeEvents.connected ? 'Runtime stream connected' : 'Runtime stream disconnected');
  }, [runtimeEvents.connected]);


  useEffect(() => {
    setSelectedStepId(selectedRun?.current_step_id ?? null);
    setManualCapabilityStatus(null);
    setManualCapabilityResponse('');
  }, [selectedRun?.id, selectedRun?.current_step_id]);

  useEffect(() => {
    const inference = (sharedInferenceState ?? null) as Record<string, unknown> | null;
    if (!inference) {
      setInferenceTransport('api');
      setBrowserProbe(null);
      return;
    }

    const routes = ((inference.routes as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const defaultRouteName = typeof inference.default_route === 'string' ? inference.default_route : '';
    const defaultRoute = defaultRouteName ? ((routes[defaultRouteName] as Record<string, unknown> | undefined) ?? {}) : {};
    setInferenceTransport(defaultRoute.transport === 'browser' ? 'browser' : 'api');
    setBrowserProbe(null);
  }, [sharedInferenceState, selectedRun?.id]);

  useEffect(() => {
    if (!changesetSchemaConfigOpen) return;

    const currentGlobalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    const currentCapabilities = (currentGlobalState.capabilities as Record<string, unknown> | undefined) ?? {};
    const currentSchema = (currentCapabilities.changeset_schema as Record<string, unknown> | undefined) ?? {};
    const builderGlobals = ((compiledBuilderDefinition?.globals as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const builderCapabilities = (builderGlobals.capabilities as Record<string, unknown> | undefined) ?? {};
    const builderSchema = (builderCapabilities.changeset_schema as Record<string, unknown> | undefined) ?? {};
    const persistedSchema = view === 'builder' ? builderSchema.schema : currentSchema.schema;

    if (typeof persistedSchema === 'string' && persistedSchema.trim()) {
      setStageChangesetSchemaText(persistedSchema);
      return;
    }

    let cancelled = false;
    const runId = view === 'builder' ? undefined : selectedRun?.id;

    void getChangesetSchema(runId)
      .then(async ({ schema }) => {
        if (cancelled || !schema.trim()) return;

        if (view === 'builder') {
          saveBuilderCapability('changeset_schema', {
            ...builderSchema,
            schema
          });
        } else if (selectedRun?.id) {
          await patchGlobalCapabilityState({
            capabilities: {
              ...currentCapabilities,
              changeset_schema: {
                ...currentSchema,
                schema
              }
            }
          });
        } else {
          return;
        }

        if (!cancelled) {
          setStageChangesetSchemaText(schema);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [changesetSchemaConfigOpen, view, selectedRun?.id]);

  useEffect(() => {
    if (!globalApplyChangesetOpen) return;
    const currentGlobalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    const currentCapabilities = (currentGlobalState.capabilities as Record<string, unknown> | undefined) ?? {};
    const currentGatewayChangeset = (currentCapabilities['gateway_model/changeset'] as Record<string, unknown> | undefined) ?? {};
    setGlobalApplyChangesetText(typeof currentGatewayChangeset.draft === 'string' ? currentGatewayChangeset.draft : '');
    setGlobalApplyChangesetResult(null);
    void refreshChangesetHistory();
  }, [globalApplyChangesetOpen, selectedRun?.id, selectedRun?.repo_ref, selectedRun?.context]);

  useEffect(() => {
    const step = selectedWorkflowStep;
    if (!step) return;

    const globalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state ?? {}) as Record<string, unknown>;
    const globalCapabilities = (globalState.capabilities ?? {}) as Record<string, unknown>;
    const inferenceConfig = (globalCapabilities.inference ?? {}) as Record<string, unknown>;
    const promptFragments = ((inferenceConfig.prompt_fragments ?? {}) as Record<string, unknown>);
    const promptFragmentEnabled = ((inferenceConfig.prompt_fragment_enabled ?? {}) as Record<string, unknown>);
    const repoContext = (globalCapabilities.context_export ?? {}) as Record<string, unknown>;
    const globalCompileConfig = (globalCapabilities.compile_commands ?? {}) as Record<string, unknown>;
    const selectedExecution = (selectedStageState?.execution ?? {}) as Record<string, unknown>;
    const selectedCompileConfig = (selectedExecution.compile_checks ?? {}) as Record<string, unknown>;
    const stepCompileConfig = (step.execution?.compile_checks ?? {}) as Record<string, unknown>;
    const compileConfig = Array.isArray(selectedCompileConfig.commands) || typeof selectedCompileConfig.commands_text === 'string'
      ? selectedCompileConfig
      : Array.isArray(stepCompileConfig.commands) || typeof stepCompileConfig.commands_text === 'string'
        ? stepCompileConfig
        : globalCompileConfig;
    const review = (selectedStageState?.review ?? {}) as Record<string, unknown>;
    const includeFiles = Array.isArray(repoContext.include_files)
      ? repoContext.include_files.filter((value): value is string => typeof value === 'string')
      : [];
    const includeDirectories = Array.isArray(repoContext.include_directories)
      ? repoContext.include_directories.filter((value): value is string => typeof value === 'string')
      : [];
    const excludeFiles = Array.isArray(repoContext.exclude_files)
      ? repoContext.exclude_files.filter((value): value is string => typeof value === 'string')
      : [];
    const excludeDirectories = Array.isArray(repoContext.exclude_directories)
      ? repoContext.exclude_directories.filter((value): value is string => typeof value === 'string')
      : [];
    const includeOverrideRegex = Array.isArray(repoContext.include_override_regex)
      ? repoContext.include_override_regex.filter((value): value is string => typeof value === 'string')
      : [];

    const globalChangesetSchema = (globalCapabilities.changeset_schema ?? {}) as Record<string, unknown>;
    const selectedPrompt = ((selectedStageState?.prompt ?? {}) as Record<string, unknown>);
    const selectedExecutionLogic = (selectedStageState?.execution_logic ?? step.execution_logic ?? {}) as Record<string, unknown>;
    const selectedAutomation = (selectedExecutionLogic.automation ?? {}) as Record<string, unknown>;
    const hydratedUserInput = getString(selectedPrompt.user_input) ?? getString(promptFragments.user_input) ?? '';
    const hydratedSchemaText = getString(globalChangesetSchema.schema) ?? '';
    const hydratedInjectContext = getBoolean(sharedInferenceState?.repo_context_armed) ?? Boolean(step.prompt?.include_repo_context);
    const hydratedInjectChangesetSchema = getBoolean(sharedInferenceState?.changeset_schema_armed) ?? (step.prompt?.include_changeset_schema ?? step.step_type === 'code');
    const repoContextSharedStatus = stageIncludeRepoContext ? 'ARMED' : 'OFF';
    const changesetSchemaSharedStatus = stageIncludeChangesetSchema ? 'ARMED' : 'OFF';
    const canToggleSharedRepoContext = step.step_type === 'design' || step.step_type === 'code';
    const canToggleSharedChangesetSchema = step.step_type === 'code';


    if (hydratedSchemaText.trim()) {
      canonicalChangesetSchemaCache = hydratedSchemaText;
      setStageChangesetSchemaText(hydratedSchemaText);
    } else if (canonicalChangesetSchemaCache !== null) {
      setStageChangesetSchemaText(canonicalChangesetSchemaCache);
    } else if (step.step_type === 'code') {
      void getCachedCanonicalChangesetSchema(selectedRunId ?? undefined)
        .then((schema) => {
          const stageIdentity = `${selectedRunId ?? ''}:${selectedWorkflowStep?.id ?? ''}`;
          const hydratedStageIdentityRef = { current: stageIdentity };

          if (hydratedStageIdentityRef.current === stageIdentity) {
            setStageChangesetSchemaText(schema);
          }
        })
        .catch(() => {});
    }
    setStageApplyError(typeof promptFragments.apply_error === 'string' ? promptFragments.apply_error : '');
    setStageReviewNotes(typeof review.notes === 'string' ? review.notes : '');
    setStageCompileError(typeof promptFragments.compile_error === 'string' ? promptFragments.compile_error : '');
    const compileCommands = compileConfig.commands;
    setStageCompileCommandsText(
      Array.isArray(compileCommands)
        ? compileCommands
            .map((item) => {
              if (typeof item === 'string') return item;
              if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).command === 'string') {
                return String((item as Record<string, unknown>).command);
              }
              return '';
            })
            .filter(Boolean)
            .join('\n')
        : typeof compileConfig.commands_text === 'string'
          ? compileConfig.commands_text
          : ''
    );
    setStageApproved(Boolean(review.approved));
    setStageRejected(Boolean(review.rejected));
    setStageIncludeRepoContext(hydratedInjectContext);
    setStageIncludeChangesetSchema(hydratedInjectChangesetSchema);
    setStageIncludeApplyError(
      typeof selectedAutomation.include_apply_error === 'boolean'
        ? Boolean(selectedAutomation.include_apply_error)
        : step.step_type === 'code'
    );
    setStageIncludeCompileError(
      typeof selectedAutomation.include_compile_error === 'boolean'
        ? Boolean(selectedAutomation.include_compile_error)
        : step.step_type === 'code'
    );
    setStageAutoApplyChangeset(
      typeof selectedAutomation.auto_apply_changeset === 'boolean'
        ? Boolean(selectedAutomation.auto_apply_changeset)
        : Boolean((step.execution?.changeset_apply as Record<string, unknown> | undefined)?.enabled ?? step.step_type === 'code')
    );
    const inferenceRoutes = ((inferenceConfig.routes as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const inferenceRouteName = typeof inferenceConfig.default_route === 'string' ? inferenceConfig.default_route : '';
    const inferenceRoute = inferenceRouteName ? ((inferenceRoutes[inferenceRouteName] as Record<string, unknown> | undefined) ?? {}) : {};
    setInferenceTransport(inferenceRoute.transport === 'browser' ? 'browser' : 'api');
    setStageRepoContextGitRef(typeof repoContext.git_ref === 'string' && repoContext.git_ref.trim() ? repoContext.git_ref : 'WORKTREE');
    setSelectedRepoPaths(includeFiles);
    setSelectedRepoDirs(new Set(includeDirectories));
    setStageRepoContextExcludeDirectoriesText(excludeDirectories.join('\n'));
    setStageRepoContextExcludeFilesText(excludeFiles.join('\n'));
    setStageRepoContextExcludeRegexText(
      Array.isArray(repoContext.exclude_regex)
        ? repoContext.exclude_regex.filter((value): value is string => typeof value === 'string').join('\n')
        : ''
    );
    setStageRepoContextIncludeOverrideRegexText(includeOverrideRegex.join('\n'));
    setStageRepoContextSkipBinary(typeof repoContext.skip_binary === 'boolean' ? repoContext.skip_binary : true);
    setStageRepoContextSkipGitignore(typeof repoContext.skip_gitignore === 'boolean' ? repoContext.skip_gitignore : true);
    setStageRepoContextIncludeStagedDiff(Boolean(repoContext.include_staged_diff));
    setStageRepoContextIncludeUnstagedDiff(Boolean(repoContext.include_unstaged_diff));
    setStageRepoContextInlinePrompt(Boolean(repoContext.inline_repo_context_in_prompt));

    const drafts = stageUserInputDraftsRef.current;
    const previousStageKey = stageUserInputHydrationRef.current;
    const stageChanged = previousStageKey !== null && previousStageKey !== selectedStageHydrationKey;

    if (stageChanged) {
      drafts.clear();
    }

    const existingDraft = drafts.get(selectedStageHydrationKey);
    setStageUserInput(stageChanged ? '' : existingDraft ?? hydratedUserInput);
    stageUserInputHydrationRef.current = selectedStageHydrationKey;
  }, [selectedStageHydrationKey, selectedRun?.context, selectedStageState]);


  function buildInteractiveGlobalStatePayload() {
    const includeFiles = Array.from(new Set(selectedRepoPaths.map((value) => value.trim()).filter(Boolean)));
    const excludeRegex = stageRepoContextExcludeRegexText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const compileCommands = stageCompileCommandsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((command) => ({ command, label: command }));
    const promptFragments: Record<string, unknown> = {
      apply_error: stageApplyError,
      compile_error: stageCompileError
    };
    const promptFragmentEnabled: Record<string, unknown> = {
      apply_error: stageIncludeApplyError && Boolean(stageApplyError.trim()),
      compile_error: stageIncludeCompileError && Boolean(stageCompileError.trim())
    };
    const currentGlobalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    const currentResources = (currentGlobalState.resources as Record<string, unknown> | undefined) ?? {};
    const currentCapabilities = (currentGlobalState.capabilities as Record<string, unknown> | undefined) ?? {};
    const currentInference = (currentCapabilities.inference as Record<string, unknown> | undefined) ?? {};
    const currentInferenceBrowser = (currentInference.browser as Record<string, unknown> | undefined) ?? {};
    const currentContextExport = (currentCapabilities.context_export as Record<string, unknown> | undefined) ?? {};
    const currentCompileCommands = (currentCapabilities.compile_commands as Record<string, unknown> | undefined) ?? {};
    const currentChangesetSchema = (currentCapabilities.changeset_schema as Record<string, unknown> | undefined) ?? {};
    const currentGatewayChangeset = (currentCapabilities['gateway_model/changeset'] as Record<string, unknown> | undefined) ?? {};
    const currentPlanner = (currentCapabilities.planner as Record<string, unknown> | undefined) ?? {};

    return {
      ...currentGlobalState,
      resources: {
        ...currentResources,
        repo: {
          ...((currentResources.repo as Record<string, unknown> | undefined) ?? {}),
          git_ref: stageRepoContextGitRef || 'WORKTREE'
        }
      },
      capabilities: {
        ...currentCapabilities,
        inference: {
          ...currentInference,
          transport: inferenceTransport,
          prompt_fragments: {
            ...((currentInference.prompt_fragments as Record<string, unknown> | undefined) ?? {}),
            ...promptFragments
          },
          prompt_fragment_enabled: {
            ...((currentInference.prompt_fragment_enabled as Record<string, unknown> | undefined) ?? {}),
            ...promptFragmentEnabled
          },
          browser: {
            ...currentInferenceBrowser
          }
        },
        planner: {
          planner_id: typeof currentPlanner.planner_id === 'string' ? currentPlanner.planner_id : '',
          feature_id: typeof currentPlanner.feature_id === 'string' ? currentPlanner.feature_id : '',
          fragment_armed: Boolean(currentPlanner.fragment_armed && currentPlanner.planner_id && currentPlanner.feature_id),
          schema_armed: Boolean(currentPlanner.schema_armed && currentPlanner.planner_id && currentPlanner.feature_id),
          auto_apply_armed: Boolean(currentPlanner.auto_apply_armed && currentPlanner.planner_id && currentPlanner.feature_id)
        },
        context_export: {
          ...currentContextExport,
          enabled: stageIncludeRepoContext,
          git_ref: stageRepoContextGitRef || 'WORKTREE',
          include_files: includeFiles,
          include_directories: Array.from(selectedRepoDirs),
          exclude_regex: excludeRegex,
          skip_binary: stageRepoContextSkipBinary,
          skip_gitignore: stageRepoContextSkipGitignore,
          include_staged_diff: stageRepoContextIncludeStagedDiff,
          include_unstaged_diff: stageRepoContextIncludeUnstagedDiff,
          inline_repo_context_in_prompt: stageRepoContextInlinePrompt
        },
        changeset_schema: {
          ...currentChangesetSchema,
          enabled: stageIncludeChangesetSchema,
          schema: stageChangesetSchemaText
        },
        'gateway_model/changeset': {
          ...currentGatewayChangeset
        },

        compile_commands: {
          ...currentCompileCommands,
          commands: compileCommands
        }
      }
    } as Record<string, unknown>;
  }




  const repoTreeScopeKey = useMemo(() => [
    view,
    view === 'builder' ? repoRef.trim() : selectedRun?.id ?? '',
    stageRepoContextGitRef.trim() || 'WORKTREE',
    String(stageRepoContextSkipBinary),
    String(stageRepoContextSkipGitignore)
  ].join('|'), [
    view,
    repoRef,
    selectedRun?.id,
    stageRepoContextGitRef,
    stageRepoContextSkipBinary,
    stageRepoContextSkipGitignore
  ]);

  useEffect(() => {
    if (!repoContextConfigOpen) return;
    setTreeRootData(null);
    setTreeChildrenByParent({});
    void loadRepoTreeForActiveRef('', true);
  }, [repoContextConfigOpen, repoTreeScopeKey]);




  useEffect(() => {
    const validTrailKeys = new Set(liveExecutionTrails.map((trail) => trail.key));

    setManuallyExpandedLiveExecutionIds((prev) => {
      const next = new Set(Array.from(prev).filter((key) => validTrailKeys.has(key)));
      return next.size === prev.size ? prev : next;
    });

    setManuallyCollapsedLiveExecutionIds((prev) => {
      const next = new Set(Array.from(prev).filter((key) => validTrailKeys.has(key)));
      return next.size === prev.size ? prev : next;
    });

    setLiveExecutionChains((prev) => {
      const nextEntries = Object.entries(prev).filter(([key]) => validTrailKeys.has(key));
      if (nextEntries.length === Object.keys(prev).length) return prev;
      return Object.fromEntries(nextEntries);
    });
  }, [liveExecutionTrails]);

  useEffect(() => {
    const validEventIds = new Set(
      Object.values(liveExecutionChains)
        .flatMap((state) => state.chain?.items ?? [])
        .map((item) => item.id)
    );

    setExpandedLiveEventIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => validEventIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [liveExecutionChains]);

  useEffect(() => {
    const activeTrail = liveExecutionTrails.find((trail) => trail.isActive || trail.isCurrent);
    if (activeTrail) {
      setStickyCompletedLiveExecutionId(null);
      return;
    }

    const mostRecentCompletedTrail = liveExecutionTrails[0] ?? null;
    setStickyCompletedLiveExecutionId((prev) => {
      if (!mostRecentCompletedTrail) return null;
      if (manuallyCollapsedLiveExecutionIds.has(mostRecentCompletedTrail.key)) return prev;
      return mostRecentCompletedTrail.key;
    });
  }, [liveExecutionTrails, manuallyCollapsedLiveExecutionIds]);

  useEffect(() => {
    setLiveExecutionChains({});
    setExpandedLiveEventIds(new Set());
    setManuallyExpandedLiveExecutionIds(new Set());
    setManuallyCollapsedLiveExecutionIds(new Set());
    setStickyCompletedLiveExecutionId(null);
  }, [selectedRunId]);

  useEffect(() => {
    const hasActiveCapability = liveExecutionTrails.some((trail) =>
      trail.capabilities.some((capability) => capability.isActive)
    );
    if (!hasActiveCapability) return;
    const timer = window.setInterval(() => {
      setLiveNow(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [liveExecutionTrails]);


  async function refreshRunsAndTemplates(nextSelectedRunId?: string | null) {
    const explicitSelection = arguments.length > 0;
    const [runsRes, templatesRes] = await Promise.all([listRuns(), listTemplates()]);
    setRuns(runsRes);
    setTemplates(templatesRes);

    const routedRunId = props.route?.workflowRunId ?? null;
    const currentSelectedRunId = selectedRunIdRef.current;
    const resolvedRunId = explicitSelection
      ? nextSelectedRunId ?? null
      : routedRunId
        ?? currentSelectedRunId
        ?? (monitorView === 'workflow_detail' ? null : runsRes[0]?.id ?? null);

    if (resolvedRunId !== selectedRunIdRef.current) {
      setSelectedRunId(resolvedRunId);
    }
    if (!selectedTemplateId && templatesRes[0]) setSelectedTemplateId(templatesRes[0].id);
  }

  function isLiveExecutionExpanded(trail: LiveStageTrail): boolean {
    if (manuallyExpandedLiveExecutionIds.has(trail.key)) return true;
    if (manuallyCollapsedLiveExecutionIds.has(trail.key)) return false;
    if (stickyCompletedLiveExecutionId === trail.key) return true;
    return liveExecutionTrails.findIndex((item) => item.key === trail.key) < 8;
  }

  function toggleLiveExecutionExpanded(trail: LiveStageTrail) {
    const defaultExpanded = liveExecutionTrails.findIndex((item) => item.key === trail.key) < 8;
    const currentlyExpanded = isLiveExecutionExpanded(trail);

    if (currentlyExpanded) {
      setManuallyExpandedLiveExecutionIds((prev) => {
        const next = new Set(prev);
        next.delete(trail.key);
        return next;
      });
      setManuallyCollapsedLiveExecutionIds((prev) => {
        const next = new Set(prev);
        if (defaultExpanded) next.add(trail.key);
        else next.delete(trail.key);
        return next;
      });
      return;
    }

    setManuallyCollapsedLiveExecutionIds((prev) => {
      const next = new Set(prev);
      next.delete(trail.key);
      return next;
    });
    setManuallyExpandedLiveExecutionIds((prev) => {
      const next = new Set(prev);
      if (!defaultExpanded) next.add(trail.key);
      else next.delete(trail.key);
      return next;
    });
  }

  async function ensureLiveExecutionChainLoaded(trail: LiveStageTrail, force = false) {
    if (!selectedRunId) return;

    const shouldRefreshLiveTrail = trail.isActive || trail.isCurrent;
    const existing = liveExecutionChains[trail.key];
    const summaryAdvanced = existing?.latestCreatedAt !== trail.latestCreatedAt;
    if (existing?.loading) return;
    if (!force && existing?.chain && !shouldRefreshLiveTrail && !summaryAdvanced) return;

    setLiveExecutionChains((prev) => ({
      ...prev,
      [trail.key]: {
        loading: true,
        error: null,
        chain: prev[trail.key]?.chain ?? null,
        latestCreatedAt: prev[trail.key]?.latestCreatedAt ?? null
      }
    }));

    try {
      const chain = await getStageExecutionChain(selectedRunId, trail.stepId, trail.stageExecutionId);
      setLiveExecutionChains((prev) => ({
        ...prev,
        [trail.key]: {
          loading: false,
          error: null,
          chain,
          latestCreatedAt: trail.latestCreatedAt
        }
      }));
    } catch (err) {
      setLiveExecutionChains((prev) => ({
        ...prev,
        [trail.key]: {
          loading: false,
          error: err instanceof Error ? err.message : String(err),
          chain: prev[trail.key]?.chain ?? null,
          latestCreatedAt: prev[trail.key]?.latestCreatedAt ?? null
        }
      }));
    }
  }

  function toggleLiveEventExpanded(eventId: string) {
    setExpandedLiveEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  }

  const eventStreamStatus = useMemo<EventStreamStatus>(() => {
    if (eventStreamConnected) return { color: 'teal', label: 'Live' };
    if (selectedRunId) return { color: 'yellow', label: eventStreamStatusText || 'Reconnecting' };
    return { color: 'gray', label: 'Idle' };
  }, [eventStreamConnected, eventStreamStatusText, selectedRunId]);

  function livePulseStyle(active: boolean, recent: boolean): React.CSSProperties {
    return {
      position: 'relative',
      overflow: 'hidden',
      transition: 'box-shadow 160ms ease, transform 160ms ease, border-color 160ms ease',
      boxShadow: active
        ? '0 0 0 1px rgba(59,130,246,0.5), 0 0 22px rgba(59,130,246,0.22)'
        : recent
          ? '0 0 0 1px rgba(34,197,94,0.35), 0 0 18px rgba(34,197,94,0.16)'
          : undefined,
      transform: active ? 'translateY(-1px)' : undefined
    };
  }

  function liveProgressBar(active: boolean, tone: string): React.CSSProperties {
    if (!active) {
      return { display: 'none' };
    }
    const stripe = tone === 'red'
      ? 'rgba(250,82,82,0.22)'
      : tone === 'yellow'
        ? 'rgba(250,176,5,0.22)'
        : tone === 'green'
          ? 'rgba(64,192,87,0.22)'
          : 'rgba(34,139,230,0.24)';
    const highlight = tone === 'red'
      ? 'rgba(255,255,255,0.10)'
      : tone === 'yellow'
        ? 'rgba(255,255,255,0.12)'
        : tone === 'green'
          ? 'rgba(255,255,255,0.10)'
          : 'rgba(255,255,255,0.12)';
    return {
      position: 'absolute',
      inset: 0,
      borderRadius: 8,
      backgroundImage: `repeating-linear-gradient(-45deg, ${stripe} 0px, ${stripe} 12px, ${highlight} 12px, ${highlight} 24px)`,
      backgroundSize: '34px 34px',
      animation: 'workflow-live-bar 900ms linear infinite',
      pointerEvents: 'none',
      opacity: 0.55,
      zIndex: 0
    };
  }

  function capabilityIoPayload(capability: LiveCapabilityTrail): Record<string, unknown> {
    return {
      name: capability.name,
      status: capability.status,
      message: capability.message,
      input: deriveCapabilityPayload('input', capability.inputPayload),
      output: deriveCapabilityPayload('output', capability.outputPayload ?? capability.latestPayload)
    };
  }

  function deriveCapabilityPayload(role: 'input' | 'output', payload: unknown): unknown {
    const objectPayload = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
    if (!objectPayload) return payload ?? null;

    if (role === 'input') {
      const config = asRecord(objectPayload.config);
      if (objectPayload.capability === 'git_patch_payload' && config) {
        return {
          work_unit_id: config.work_unit_id ?? null,
          workspace_path: config.workspace_path ?? null,
          target_repo_ref: config.target_repo_ref ?? null
        };
      }
      return objectPayload.input ?? objectPayload.inputs ?? objectPayload.request ?? objectPayload.args ?? objectPayload.payload ?? objectPayload;
    }

    const output = objectPayload.output ?? objectPayload.result ?? objectPayload.response ?? objectPayload.error ?? objectPayload.payload ?? objectPayload;
    const outputRecord = output && typeof output === 'object' ? output as Record<string, unknown> : null;
    if (outputRecord?.mode === 'changeset_apply') {
      return {
        summary: typeof outputRecord.summary === 'string' ? outputRecord.summary : '',
        lines: Array.isArray(outputRecord.lines)
          ? outputRecord.lines.filter((line): line is string => typeof line === 'string')
          : []
      };
    }

    if (objectPayload.capability === 'git_patch_payload') {
      const result = asRecord(objectPayload.result) ?? outputRecord;
      if (result) {
        return {
          ok: result.ok ?? null,
          summary: result.summary ?? null,
          error_type: result.error_type ?? null,
          failed_files: Array.isArray(result.failed_files) ? result.failed_files : [],
          work_unit_id: result.work_unit_id ?? null,
          workspace_path: result.workspace_path ?? null,
          patch_id: result.patch_id ?? null,
          patch_bytes: result.patch_bytes ?? null,
          details: result.details ?? null
        };
      }
    }

    return output;
  }

  function capabilityDisplayMessageFromPayload(payload: unknown, fallback?: string | null): string {
    const record = asRecord(payload);
    if (!record) return fallback ?? '';

    const result = asRecord(record.result);
    const nestedPayload = asRecord(record.payload);
    const nestedOutput = asRecord(record.output);
    const nestedResponse = asRecord(record.response);
    const nestedError = asRecord(record.error);

    const candidates = [
      record.summary,
      result?.summary,
      nestedError?.summary,
      record.error_message,
      record.error,
      nestedError?.message,
      result?.error_message,
      result?.error,
      result?.message,
      result?.status,
      nestedOutput?.error_message,
      nestedOutput?.error,
      nestedOutput?.message,
      nestedOutput?.summary,
      nestedOutput?.status,
      nestedResponse?.error_message,
      nestedResponse?.error,
      nestedResponse?.message,
      nestedResponse?.summary,
      nestedResponse?.status,
      nestedPayload?.error_message,
      nestedPayload?.error,
      nestedPayload?.message,
      nestedPayload?.summary,
      nestedPayload?.status,
      record.message,
      record.summary,
      record.status
    ];

    for (const candidate of candidates) {
      const value = stringFrom(candidate);
      if (value) return value;
    }

    const lines = record.lines ?? result?.lines ?? nestedPayload?.lines ?? nestedOutput?.lines ?? nestedResponse?.lines;
    if (Array.isArray(lines)) {
      const value = lines
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, 3)
        .join('\n')
        .trim();
      if (value) return value;
    }

    return fallback ?? '';
  }

  function capabilityNameFromKind(kind: string): string {
    const value = kind
      .replace(/_started$/i, '')
      .replace(/_completed$/i, '')
      .replace(/_failed$/i, '');
    const prefixes = ['stage_execution_', 'capability_', 'workflow_'];
    for (const prefix of prefixes) {
      if (value.startsWith(prefix)) {
        return value.slice(prefix.length);
      }
    }
    return value;
  }

  function formatCapabilityLabel(value: string): string {
    return value
      .split(/[\/_-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('/');
  }

  function formatDuration(startedAt?: string | null, endedAt?: string | null): string {
    if (!startedAt) return 'elapsed —';
    const start = new Date(startedAt).getTime();
    const end = endedAt ? new Date(endedAt).getTime() : Date.now();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 'elapsed —';
    return formatDurationMs(end - start, startedAt, endedAt);
  }

  function stripRuntimeContextFromCapabilityPayload(payload: unknown): unknown {
    const record = asRecord(payload);
    if (!record) return payload ?? null;
    const runtimeKeys = new Set([
      'run_context',
      'final_context',
      'prepared_context',
      'workflow_engine',
      'global_state',
      'local_state',
      'stage_state',
      'capability_results',
      'available_transitions',
      'blocked_on',
      'next_step_id',
      'current_step_id'
    ]);
    const entries = Object.entries(record).filter(([key]) => !runtimeKeys.has(key));
    if (entries.length === 0) return null;
    return Object.fromEntries(entries);
  }

  function capabilitySpecificPayload(event: StageExecutionEvent | null | undefined): unknown {
    if (!event) return null;
    if (!event.capability_invocation_id && isStageResultEvent(event)) return null;
    return stripRuntimeContextFromCapabilityPayload(event.payload);
  }

  function capabilityResultSpecificPayload(result: Record<string, unknown>): unknown {
    return stripRuntimeContextFromCapabilityPayload(result.result ?? result);
  }

  function normalizeCapabilityOrderKey(value: string): string {
    return value.trim().toLowerCase().replace(/[\s\/_-]+/g, '');
  }

  function capabilityDefinitionOrderForStep(stepId: string): Map<string, number> {
    const step = selectedRunDefinition?.steps.find((item) => item.id === stepId);
    const order = new Map<string, number>();
    let index = 0;
    for (const node of step?.execution_plan ?? []) {
      if (node.kind !== 'capability' || node.enabled === false) continue;
      const rawKey = stringFrom((node as unknown as Record<string, unknown>).key);
      if (!rawKey) continue;
      order.set(normalizeCapabilityOrderKey(rawKey), index);
      order.set(normalizeCapabilityOrderKey(formatCapabilityLabel(rawKey)), index);
      index += 1;
    }
    return order;
  }

  function buildLiveCapabilitiesFromEvents(trail: LiveStageTrail, rawEvents: StageExecutionEvent[]): LiveCapabilityTrail[] {
    const eventsAsc = rawEvents.slice().sort((a, b) => a.sequence_no - b.sequence_no || a.created_at.localeCompare(b.created_at));
    const grouped = new Map<string, StageExecutionEvent[]>();

    for (const event of eventsAsc) {
      const eventPayload = asRecord(event.payload) ?? {};
      const capabilityKey = stringFrom(eventPayload.capability)
        || stringFrom(eventPayload.capability_key)
        || stringFrom(eventPayload.key)
        || stringFrom(eventPayload.name);
      const capabilityId = event.capability_invocation_id
        ?? (capabilityKey ? `${trail.stageExecutionId}:capability:${capabilityKey}` : null);
      if (!capabilityId) continue;
      const bucket = grouped.get(capabilityId) ?? [];
      bucket.push(event);
      grouped.set(capabilityId, bucket);
    }

    const mapped: LiveCapabilityTrail[] = [];

    const firstSequenceByCapabilityId = new Map<string, number>();
    for (const [capabilityId, capabilityEvents] of grouped.entries()) {
      const firstEvent = capabilityEvents[0] ?? null;
      if (firstEvent) {
        firstSequenceByCapabilityId.set(capabilityId, firstEvent.sequence_no);
      }
    }

    for (const [capabilityId, capabilityEvents] of grouped.entries()) {
      const firstEvent = capabilityEvents[0] ?? null;
      const lastEvent = capabilityEvents[capabilityEvents.length - 1] ?? null;
      const startedEvent = capabilityEvents.find((event) => event.kind.endsWith('_started')) ?? firstEvent;
      const completedEvent = capabilityEvents.slice().reverse().find((event) => event.kind.endsWith('_completed') || event.kind.endsWith('_failed')) ?? null;
      const statusEvent = completedEvent ?? lastEvent;
      const startedPayload = asRecord(startedEvent?.payload) ?? {};
      const lastPayload = asRecord(lastEvent?.payload) ?? {};
      const capabilityName = formatCapabilityLabel(
        stringFrom(startedPayload.capability)
        || stringFrom(startedPayload.capability_key)
        || stringFrom(startedPayload.key)
        || stringFrom(startedPayload.name)
        || stringFrom(lastPayload.capability)
        || stringFrom(lastPayload.capability_key)
        || stringFrom(lastPayload.key)
        || stringFrom(lastPayload.name)
        || capabilityNameFromKind(startedEvent?.kind ?? lastEvent?.kind ?? capabilityId)
      );
      mapped.push({
        key: capabilityId,
        capabilityId,
        name: capabilityName,
        status: runtimeEventExecutionStatus(statusEvent),
        message: capabilityDisplayMessageFromPayload(
          capabilitySpecificPayload(completedEvent) ?? capabilitySpecificPayload(statusEvent),
          statusEvent?.message ?? capabilityName
        ),
        startedAtText: startedEvent ? formatTimestamp(startedEvent.created_at) : '—',
        startedAtRaw: startedEvent?.created_at ?? null,
        durationText: formatDuration(startedEvent?.created_at ?? null, completedEvent?.created_at ?? null),
        durationMs: null,
        latestCreatedAt: statusEvent?.created_at ?? firstEvent?.created_at ?? '',
        isActive: completedEvent === null,
        isNew: capabilityEvents.some((event) => recentEventIds.has(event.id)),
        eventCount: capabilityEvents.length,
        latestLevel: statusEvent?.level ?? 'info',
        latestKind: statusEvent?.kind ?? '',
        latestPayload: capabilitySpecificPayload(statusEvent),
        inputPayload: capabilitySpecificPayload(startedEvent),
        outputPayload: capabilitySpecificPayload(completedEvent)
      });
    }

    const resultStageEvent = eventsAsc.slice().reverse().find((event) => isStageResultEvent(event)) ?? null;
    const resultStagePayload = asRecord(resultStageEvent?.payload) ?? {};
    const capabilityResults = Array.isArray(resultStagePayload.capability_results)
      ? resultStagePayload.capability_results as Array<Record<string, unknown>>
      : [];

    const resultOrderByCapabilityName = new Map<string, number>();
    capabilityResults.forEach((result, index) => {
      const resultKey = stringFrom(result.key) || stringFrom(result.capability) || stringFrom(result.name);
      if (resultKey) {
        resultOrderByCapabilityName.set(normalizeCapabilityOrderKey(resultKey), index);
        resultOrderByCapabilityName.set(normalizeCapabilityOrderKey(formatCapabilityLabel(resultKey)), index);
      }
    });

    for (const result of capabilityResults) {
      const resultKey = stringFrom(result.key) || stringFrom(result.capability) || stringFrom(result.name);
      if (!resultKey) continue;
      const resultLabel = formatCapabilityLabel(resultKey);
      const existing = mapped.find((capability) => capability.name.toLowerCase() === resultLabel.toLowerCase());
      const ok = result.ok !== false;
      const resultPayload = capabilityResultSpecificPayload(result);
      const resultStatus = executionStatusFromPayload(resultPayload, ok ? 'completed' : 'failed');
      const resultWaitingForUser = resultStatus === 'user_input';
      if (existing) {
        const resultClosesCapability = existing.outputPayload == null && !resultWaitingForUser;
        existing.status = resultStatus;
        existing.isActive = resultWaitingForUser;
        existing.outputPayload = resultWaitingForUser ? existing.outputPayload : existing.outputPayload ?? resultPayload;
        existing.latestPayload = resultPayload ?? existing.latestPayload;
        if (resultClosesCapability && resultStageEvent) {
          existing.latestCreatedAt = resultStageEvent.created_at;
          existing.latestKind = resultStageEvent.kind;
          existing.durationText = formatDuration(existing.startedAtRaw, resultStageEvent.created_at);
        }
        existing.latestLevel = ok ? 'info' : 'error';
        existing.message = capabilityDisplayMessageFromPayload(resultPayload, existing.message);
        continue;
      }

      const capabilityId = `${trail.stageExecutionId}:result:${resultKey}`;
      mapped.push({
        key: capabilityId,
        capabilityId,
        name: resultLabel,
        status: resultStatus,
        message: capabilityDisplayMessageFromPayload(resultPayload, resultLabel),
        startedAtText: resultStageEvent ? formatTimestamp(resultStageEvent.created_at) : '—',
        startedAtRaw: resultStageEvent?.created_at ?? null,
        durationText: 'elapsed —',
        durationMs: null,
        latestCreatedAt: resultStageEvent?.created_at ?? '',
        isActive: resultWaitingForUser,
        isNew: resultStageEvent ? recentEventIds.has(resultStageEvent.id) : false,
        eventCount: 1,
        latestLevel: ok ? 'info' : 'error',
        latestKind: resultStageEvent?.kind ?? 'capability_result',
        latestPayload: resultPayload,
        inputPayload: null,
        outputPayload: resultWaitingForUser ? null : resultPayload
      });
    }

    return mapped.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;

      const latestCreatedAtOrder = b.latestCreatedAt.localeCompare(a.latestCreatedAt);
      if (latestCreatedAtOrder !== 0) return latestCreatedAtOrder;

      const aFirstSequence = firstSequenceByCapabilityId.get(a.capabilityId) ?? Number.MAX_SAFE_INTEGER;
      const bFirstSequence = firstSequenceByCapabilityId.get(b.capabilityId) ?? Number.MAX_SAFE_INTEGER;
      if (aFirstSequence !== bFirstSequence) return bFirstSequence - aFirstSequence;

      const aNameKey = normalizeCapabilityOrderKey(a.name);
      const bNameKey = normalizeCapabilityOrderKey(b.name);
      const aResultOrder = resultOrderByCapabilityName.get(aNameKey) ?? Number.MAX_SAFE_INTEGER;
      const bResultOrder = resultOrderByCapabilityName.get(bNameKey) ?? Number.MAX_SAFE_INTEGER;
      if (aResultOrder !== bResultOrder) return bResultOrder - aResultOrder;

      return a.name.localeCompare(b.name);
    });
  }

  function isTerminalStageEvent(event: StageExecutionEvent): boolean {
    if (event.capability_invocation_id) return false;
    return event.kind === 'stage_execution_completed'
      || event.kind === 'stage_executed'
      || event.kind === 'capability_stage_completed'
      || event.kind === 'capability_stage_failed';
  }

  function isStageResultEvent(event: StageExecutionEvent): boolean {
    if (event.capability_invocation_id) return false;
    const payload = asRecord(event.payload) ?? {};
    const capabilityResults = payload.capability_results;
    return isTerminalStageEvent(event)
      || event.kind === 'stage_execution_state_changed'
      || (Array.isArray(capabilityResults) && capabilityResults.length > 0);
  }

  function runtimeEventCapabilityName(event: StageExecutionEvent): string {
    const payload = asRecord(event.payload) ?? {};
    const payloadCapability = stringFrom(payload.capability);
    if (payloadCapability) return payloadCapability;

    return event.kind
      .replace(/_(started|completed|failed)$/g, '')
      .replace(/_/g, ' ');
  }

  function runtimeEventDurationMs(startedAt: string | null | undefined, completedAt: string): number | null {
    if (!startedAt) return null;
    const start = Date.parse(startedAt);
    const end = Date.parse(completedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return Math.max(0, end - start);
  }

  function projectRuntimeLifecycleEvent(
    current: EventChainSummaryResponse | undefined,
    event: StageExecutionEvent
  ): EventChainSummaryResponse | undefined {
    const stepId = event.step_id;
    const stageExecutionId = event.stage_execution_id;
    if (!stepId || !stageExecutionId) return current;

    const projection: EventChainSummaryResponse = current
      ? {
          ...current,
          stages: current.stages.map((stage) => ({
            ...stage,
            capabilities: stage.capabilities.map((capability) => ({ ...capability }))
          }))
        }
      : {
          run_id: event.run_id,
          stages: []
        };

    let stage = projection.stages.find(
      (item) => item.stage_execution_id === stageExecutionId
    );

    if (!stage) {
      stage = {
        key: stageExecutionId,
        step_id: stepId,
        label: labelFromCapabilityKey(stepId) || stepId,
        stage_execution_id: stageExecutionId,
        status: 'running',
        latest_kind: event.kind,
        latest_message: event.message,
        latest_level: event.level,
        latest_created_at: event.created_at,
        is_current: true,
        is_active: true,
        event_count: 0,
        duration_ms: null,
        capabilities: []
      };
      projection.stages = [stage, ...projection.stages];
    }

    stage.latest_kind = event.kind;
    stage.latest_message = event.message;
    stage.latest_level = event.level;
    stage.latest_created_at = event.created_at;
    stage.event_count += 1;

    if (event.kind === 'stage_execution_started') {
      for (const item of projection.stages) {
        item.is_current = item.stage_execution_id === stageExecutionId;
      }
      stage.is_active = true;
      stage.is_current = true;
      stage.status = 'running';
      stage.duration_ms = null;
    }

    if (runtimeEventExecutionStatus(event) === 'user_input') {
      for (const item of projection.stages) {
        item.is_current = item.stage_execution_id === stageExecutionId;
      }
      stage.is_active = true;
      stage.is_current = true;
      stage.status = 'user_input';
      stage.duration_ms = null;
    }

    if (isTerminalStageEvent(event)) {
      const stageStart = runtimeEvents.workflowEventsByRunId[event.run_id]
        ?.find((item) => (
          item.stage_execution_id === stageExecutionId
          && item.kind === 'stage_execution_started'
        ));
      stage.is_active = false;
      stage.is_current = false;
      const terminalStatus = runtimeEventExecutionStatus(event);
      stage.status = terminalStatus === 'unknown' ? 'completed' : terminalStatus;
      stage.duration_ms = runtimeEventDurationMs(stageStart?.created_at, event.created_at);
    }

    const capabilityInvocationId = event.capability_invocation_id;
    if (capabilityInvocationId) {
      let capability = stage.capabilities.find(
        (item) => item.capability_id === capabilityInvocationId
      );
      const isStarted = event.kind.endsWith('_started');
      const isCompleted = event.kind.endsWith('_completed');
      const capabilityStatus = runtimeEventExecutionStatus(event);
      const isFailed = capabilityStatus === 'failed';
      const isWaitingForUser = capabilityStatus === 'user_input';
      const isTerminal = isCompleted || isFailed || capabilityStatus === 'paused';
      const eventPayload = asRecord(event.payload) ?? {};
      const eventResult = asRecord(eventPayload.result) ?? {};
      const capabilityMessage = stringFrom(eventPayload.message) || stringFrom(eventResult.message) || event.message;

      if (!capability) {
        capability = {
          key: capabilityInvocationId,
          capability_id: capabilityInvocationId,
          name: runtimeEventCapabilityName(event),
          status: capabilityStatus === 'unknown' ? 'running' : capabilityStatus,
          message: capabilityMessage,
          started_at: isStarted ? event.created_at : null,
          completed_at: isTerminal ? event.created_at : null,
          duration_ms: null,
          latest_created_at: event.created_at,
          latest_kind: event.kind,
          latest_level: event.level,
          is_active: isWaitingForUser || isStarted && !isTerminal,
          event_count: 0,
          start_event_id: isStarted ? event.id : null,
          end_event_id: isTerminal ? event.id : null,
          start_payload: isStarted ? event.payload : null,
          end_payload: isTerminal ? event.payload : null,
          latest_payload: event.payload
        };
        stage.capabilities = [capability, ...stage.capabilities];
      }

      capability.message = capabilityMessage;
      capability.latest_created_at = event.created_at;
      capability.latest_kind = event.kind;
      capability.latest_level = event.level;
      capability.latest_payload = event.payload;
      capability.event_count += 1;

      if (isStarted) {
        capability.started_at = event.created_at;
        capability.start_event_id = event.id;
        capability.start_payload = event.payload;
        capability.completed_at = null;
        capability.duration_ms = null;
        capability.is_active = true;
        capability.status = 'running';
      }

      if (isWaitingForUser) {
        capability.completed_at = null;
        capability.end_event_id = null;
        capability.end_payload = null;
        capability.duration_ms = null;
        capability.is_active = true;
        capability.status = 'user_input';
      }

      if (isCompleted || isFailed) {
        capability.completed_at = event.created_at;
        capability.end_event_id = event.id;
        capability.end_payload = event.payload;
        capability.duration_ms = runtimeEventDurationMs(
          capability.started_at,
          event.created_at
        );
        capability.is_active = false;
        capability.status = capabilityStatus === 'unknown' ? 'completed' : capabilityStatus;
      }
    }

    projection.stages.sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      return b.latest_created_at.localeCompare(a.latest_created_at);
    });

    return projection;
  }

  function replayStageStatus(stage: EventChainSummaryResponse['stages'][number]): string {
    if (stage.capabilities.length === 0) return stage.status;
    const sortedCapabilities = [...stage.capabilities].sort((a, b) => {
      const aTime = a.started_at || a.latest_created_at;
      const bTime = b.started_at || b.latest_created_at;
      return aTime.localeCompare(bTime) || a.latest_created_at.localeCompare(b.latest_created_at);
    });
    const terminalCapability = sortedCapabilities[sortedCapabilities.length - 1];
    if (!terminalCapability) return stage.status;
    const status = executionPresentation(terminalCapability.status).status;
    if (status === 'completed' || status === 'failed' || status === 'paused') return status;
    if (status === 'user_input') return 'waiting';
    if (!stage.is_active) {
      const stageStatus = executionPresentation(stage.status).status;
      if (stageStatus === 'completed' || stageStatus === 'failed' || stageStatus === 'paused') return stageStatus;
    }
    return 'running';
  }

  function mapLiveExecutionTrailsFromProjection(projection: EventChainSummaryResponse): LiveStageTrail[] {
    const stagesByExecutionId = new Map<string, EventChainSummaryResponse['stages'][number]>();
    for (const stage of projection.stages) {
      const executionId = stage.stage_execution_id || stage.key;
      const existing = stagesByExecutionId.get(executionId);
      if (!existing || stage.latest_created_at >= existing.latest_created_at) {
        stagesByExecutionId.set(executionId, stage);
      }
    }

    return Array.from(stagesByExecutionId.values()).map((stage) => ({
      key: stage.key,
      stepId: stage.step_id,
      label: stage.label,
      stageExecutionId: stage.stage_execution_id,
      status: replayStageStatus(stage),
      latestCreatedAt: stage.latest_created_at,
      durationMs: stage.duration_ms,
      isActive: stage.is_active,
      isCurrent: stage.is_current,
      capabilities: stage.capabilities.map((capability) => ({
        key: capability.key,
        capabilityId: capability.capability_id,
        name: capability.name,
        status: capability.status,
        message: stringFrom(asRecord(capability.latest_payload)?.message)
          || stringFrom(asRecord(capability.start_payload)?.message)
          || stringFrom(asRecord(asRecord(capability.start_payload)?.config)?.message)
          || capability.message,
        startedAtText: capability.started_at ? formatTimestamp(capability.started_at) : '—',
        startedAtRaw: capability.started_at ?? null,
        durationText: formatDurationMs(capability.duration_ms ?? null, capability.started_at ?? null, capability.completed_at ?? null),
        durationMs: capability.duration_ms ?? null,
        latestCreatedAt: capability.latest_created_at,
        isActive: capability.is_active,
        isNew: Boolean(capability.start_event_id && recentEventIds.has(capability.start_event_id))
          || Boolean(capability.end_event_id && recentEventIds.has(capability.end_event_id)),
        eventCount: capability.event_count,
        latestLevel: capability.latest_level ?? capability.status,
        latestKind: capability.latest_kind ?? '',
        latestPayload: capability.latest_payload ?? capability.end_payload ?? capability.start_payload ?? null,
        inputPayload: capability.start_payload ?? null,
        outputPayload: capability.end_payload ?? null
      }))
    }));
  }

  function mergeStageExecutionEvents(existing: StageExecutionEvent[], incoming: StageExecutionEvent[]): StageExecutionEvent[] {
    const byId = new Map<string, StageExecutionEvent>();
    for (const event of existing) {
      byId.set(event.id, event);
    }
    for (const event of incoming) {
      byId.set(event.id, event);
    }
    return Array.from(byId.values()).sort((a, b) => a.sequence_no - b.sequence_no || a.created_at.localeCompare(b.created_at));
  }

  function mergeWorkflowEventsIntoRuntimeStore(runId: string, incoming: Array<WorkflowEvent | StageExecutionEvent>) {
    const stageEvents = incoming.map((event) => event as StageExecutionEvent);
    setRuntimeEvents((prev) => {
      const merged = mergeStageExecutionEvents(prev.workflowEventsByRunId[runId] ?? [], stageEvents);
      const latestSequenceNo = merged.reduce((latest, event) => Math.max(latest, event.sequence_no), prev.latestSequenceNo);
      return {
        ...prev,
        workflowEventsByRunId: {
          ...prev.workflowEventsByRunId,
          [runId]: merged
        },
        latestSequenceNo
      };
    });
  }

  async function hydrateWorkflowEventsFromHistory(runId: string, limit = eventWindow) {
    const runEvents = await listRunEvents(runId, limit);
    setRuntimeEvents((prev) => ({
      ...prev,
      workflowEventsByRunId: {
        ...prev.workflowEventsByRunId,
        [runId]: runEvents
      }
    }));
    hydratedWorkflowEventRunIds.add(runId);
  }

  async function hydrateRuntimeProjection(runId: string, limit = eventWindow) {
    const trimmedRunId = runId.trim();
    if (!trimmedRunId) return;

    if (runtimeProjectionInflightRef.current.has(trimmedRunId)) {
      return;
    }

    const now = Date.now();
    const lastRequestedAt = runtimeProjectionLastRequestedAtRef.current[trimmedRunId] ?? 0;
    if (now - lastRequestedAt < 1000) {
      return;
    }

    runtimeProjectionLastRequestedAtRef.current[trimmedRunId] = now;
    runtimeProjectionInflightRef.current.add(trimmedRunId);

    try {
      const response: RuntimeProjectionResponse = await getRuntimeProjection({
        run_id: trimmedRunId,
        limit
      });
      const projection = response.runs.find((item) => item.run_id === trimmedRunId) ?? response.runs[0] ?? null;
      if (!projection) return;
      setRuntimeProjectionsByRunId((prev) => {
        const existing = prev[projection.run_id];
        if (existing === projection) return prev;
        return {
          ...prev,
          [projection.run_id]: projection
        };
      });
      hydratedRuntimeProjectionRunIds.add(trimmedRunId);
    } catch {
    } finally {
      runtimeProjectionInflightRef.current.delete(trimmedRunId);
    }
  }

  function mergeWorkflowEvents(existing: WorkflowEvent[], incoming: WorkflowEvent & { sequence_no?: number }): WorkflowEvent[] {
    const deduped = existing.filter((item) => item.id !== incoming.id);
    return [...deduped, incoming].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  function mergeWorkflowEngineRunState(context: Record<string, unknown>, runStatePatch: Record<string, unknown>): Record<string, unknown> {
    const workflowEngine = asRecord(context.workflow_engine) ?? {};
    const runState = asRecord(workflowEngine.run_state) ?? {};
    return {
      ...context,
      workflow_engine: {
        ...workflowEngine,
        run_state: {
          ...runState,
          ...runStatePatch
        }
      }
    };
  }

  function projectRunStateFromRuntimeEvent(run: WorkflowRun, incoming: StageExecutionEvent): WorkflowRun {
    const payload = asRecord(incoming.payload) ?? {};
    if (incoming.kind === 'run_status_changed') {
      const status = stringFrom(payload.status) as WorkflowRunStatus | null;
      const currentStepId = stringFrom(payload.current_step_id) || incoming.step_id || run.current_step_id;
      return {
        ...run,
        ...(status ? { status } : {}),
        current_step_id: currentStepId,
        updated_at: incoming.created_at
      };
    }

    if (isTerminalStageEvent(incoming)) {
      const workflowEngine = asRecord((run.context as Record<string, unknown>).workflow_engine) ?? {};
      const runState = asRecord(workflowEngine.run_state) ?? {};
      const blockedOn = asRecord(runState.blocked_on);
      if (blockedOn?.kind === 'operator_checkpoint' || blockedOn?.kind === 'disposition_review') return run;
      return {
        ...run,
        updated_at: incoming.created_at,
        context: mergeWorkflowEngineRunState(run.context as Record<string, unknown>, {
          blocked_on: null
        })
      };
    }

    return run;
  }

  function applyIncomingWorkflowEvent(runId: string, incoming: StageExecutionEvent) {
    setRecentEventIds((prev) => {
      const next = new Set(prev);
      next.add(incoming.id);
      return next;
    });
    window.setTimeout(() => {
      setRecentEventIds((prev) => {
        const next = new Set(prev);
        next.delete(incoming.id);
        return next;
      });
    }, 1800);

    setRuns((prev) => prev.map((run) => run.id === runId ? projectRunStateFromRuntimeEvent(run, incoming) : run));

    const payload = incoming.payload as Record<string, unknown>;
    const snapshotContext = payload.final_context ?? payload.run_context ?? payload.prepared_context;
    if (snapshotContext && typeof snapshotContext === 'object' && !Array.isArray(snapshotContext)) {
      const snapshotStatus = typeof payload.prepared_status === 'string'
        ? payload.prepared_status as WorkflowRunStatus
        : typeof payload.status === 'string'
          ? payload.status as WorkflowRunStatus
          : undefined;
      const snapshotStepId = typeof payload.current_step_id === 'string'
        ? payload.current_step_id
        : incoming.step_id;
      setRuns((prev) => prev.map((run) => {
        if (run.id !== runId) return run;
        const currentUpdatedAt = Date.parse(run.updated_at);
        const incomingUpdatedAt = Date.parse(incoming.created_at);
        if (Number.isFinite(currentUpdatedAt) && Number.isFinite(incomingUpdatedAt) && incomingUpdatedAt < currentUpdatedAt) return run;
        return {
          ...run,
          ...(snapshotStatus ? { status: snapshotStatus } : {}),
          current_step_id: snapshotStepId ?? run.current_step_id,
          context: snapshotContext as Record<string, unknown>,
          updated_at: incoming.created_at
        };
      }));
    }
  }

  function hydrateRunsFromRuntimeSnapshot(nodes: Array<{ key: string; node_type: string; id: string; status: string; title: string; repo_ref: string; workflow_key?: string | null; current_step_id?: string | null; updated_at: string }>) {
    const workflowNodes = nodes.filter((node) => node.node_type === 'workflow_run');
    if (workflowNodes.length === 0) return;

    setRuns((prev) => {
      const existingById = new Map(prev.map((run) => [run.id, run]));
      for (const node of workflowNodes) {
        const existing = existingById.get(node.id);
        if (!existing) continue;
        existingById.set(node.id, {
          ...existing,
          status: node.status as WorkflowRunStatus,
          title: node.title,
          repo_ref: node.repo_ref,
          workflow_key: node.workflow_key ?? existing.workflow_key,
          current_step_id: node.current_step_id ?? existing.current_step_id,
          updated_at: node.updated_at
        });
      }
      return Array.from(existingById.values()).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    });
  }

  function mergeAuthoritativeRun(prev: WorkflowRun[], incoming: WorkflowRun): WorkflowRun[] {
    const existing = prev.find((item) => item.id === incoming.id);
    const nextRun = existing && existing.updated_at.localeCompare(incoming.updated_at) > 0
      ? existing
      : incoming;
    return [nextRun, ...prev.filter((item) => item.id !== incoming.id)];
  }

  async function refreshRunDetails(runId: string) {
    const run = await getRun(runId);
    setRuns((prev) => mergeAuthoritativeRun(prev, run));
  }

  async function refreshRunDetailsOnOpen(runId: string) {
    const run = await openWorkflowRun(runId);
    setRuns((prev) => mergeAuthoritativeRun(prev, run));
    setSelectedRunId(run.id);
  }


  function workflowRoute(runId: string) {
    return `/workflows/${encodeURIComponent(runId)}`;
  }

  function workflowTabRoute(runId: string, tab: WorkspaceTabKey) {
    const base = workflowRoute(runId);
    switch (tab) {
      case 'diff':
        return `${base}/changes`;
      case 'commits':
        return `${base}/commits`;
      case 'files':
        return `${base}/repository`;
      case 'capabilities':
        return `${base}/capabilities`;
      case 'impact':
        return `${base}/impact`;
      default:
        return base;
    }
  }

  function workspaceTabFromRouteView(view: 'workflow' | 'changes' | 'commits' | 'repository' | 'capabilities' | 'impact' | null | undefined): WorkspaceTabKey {
    switch (view) {
      case 'changes':
        return 'diff';
      case 'commits':
        return 'commits';
      case 'repository':
        return 'files';
      case 'capabilities':
        return 'capabilities';
      case 'impact':
        return 'impact';
      default:
        return 'workflows';
    }
  }

  function workflowTabTitle(tab: WorkspaceTabKey): string {
    switch (tab) {
      case 'diff':
        return 'changes';
      case 'commits':
        return 'commits';
      case 'files':
        return 'repository';
      case 'capabilities':
        return 'capabilities';
      case 'impact':
        return 'impact';
      default:
        return 'workflow';
    }
  }

  function shouldUseBrowserNavigation(event: { defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) {
    return event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  }

  function handleWorkflowLinkClick(event: { defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }, runId: string) {
    if (shouldUseBrowserNavigation(event)) return;
    event.preventDefault();
    void openWorkflow(runId);
  }

  async function openWorkflow(runId: string) {
    setSelectedRunId(runId);
    setView('monitor');
    setMonitorView('workflow_detail');
    setActiveWorkspaceTab('workflows');
    props.navigate?.(workflowTabRoute(runId, 'workflows'));
  }

  async function openBuilder() {
    try {
      setBusy(true);
      setError(null);
      await refreshRunsAndTemplates();
      setView('builder');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function openNewTemplateBuilder() {
    try {
      setBusy(true);
      setError(null);
      await refreshRunsAndTemplates();
      setSelectedTemplateId(null);
      setWorkflowName('New workflow template');
      setWorkflowDescription('');
      setRepoRef('');
      updateCompiledBuilderDefinition(null);
      setLoadedTemplateDefinition(null);
      setBuilderGlobals(defaultGlobals());
      setJsonDraft('');
      setBuilderLoadRevision((previous) => previous + 1);
      setBuilderMode('builder');
      setCreateRunAfterSave(false);
      setView('builder');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function openTemplateBuilder(templateId: string) {
    handleLoadTemplateMetadata(templateId);
    setCreateRunAfterSave(false);
    setView('builder');
  }

  async function createWorkflowDirectlyFromTemplate(template: WorkflowTemplate) {
    try {
      setBusy(true);
      setError(null);
      const run = await createRun({
        template_id: template.id,
        title: template.name,
        repo_ref: template.repo_ref,
        definition: template.definition,
        context: {
          workflow_engine: {}
        }
      });
      await refreshRunsAndTemplates(run.id);
      setSelectedRunId(run.id);
      setView('monitor');
      setMonitorView('workflow_detail');
      setActiveWorkspaceTab('workflows');
      props.navigate?.(workflowTabRoute(run.id, 'workflows'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveTemplate() {
    try {
      setBusy(true);
      setError(null);
      const parsed = builderMode === 'json'
        ? (JSON.parse(jsonDraft) as WorkflowTemplateDefinition)
        : compiledBuilderDefinitionRef.current
          ? structuredClone(compiledBuilderDefinitionRef.current)
          : compiledBuilderDefinition
            ? structuredClone(compiledBuilderDefinition)
            : null;
      if (!parsed) {
        throw new Error('Builder has not produced a compiled workflow definition yet.');
      }
      const template = await createTemplate({ name: workflowName, description: workflowDescription, repo_ref: repoRef, definition: parsed });
      await refreshRunsAndTemplates();
      setSelectedTemplateId(template.id);
      setTemplateModalOpen(false);
      if (createRunAfterSave) {
        const run = await createRun({
          template_id: template.id,
          title: workflowName,
          repo_ref: repoRef,
          definition: parsed,
          context: {
            workflow_engine: {}
          }
        });
        await refreshRunsAndTemplates(run.id);
        setView('monitor');
        setMonitorView('workflow_detail');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRunFromTemplate(templateId?: string | null) {
    if (!templateId) {
      setError('Select a template first.');
      return;
    }
    try {
      setBusy(true);
      setError(null);
      const template = templates.find((item) => item.id === templateId);
      const run = await createRun({
        template_id: templateId,
        title: workflowName,
        repo_ref: repoRef,
        definition: template?.definition,
        context: {
          workflow_engine: {}
        }
      });
      await refreshRunsAndTemplates(run.id);
      setView('monitor');
      setMonitorView('workflow_detail');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWorkflow() {
    try {
      setBusy(true);
      setError(null);
      const parsed = builderMode === 'json'
        ? (JSON.parse(jsonDraft) as WorkflowTemplateDefinition)
        : compiledBuilderDefinition
          ? structuredClone(compiledBuilderDefinition)
          : null;
      if (!parsed) {
        throw new Error('Builder has not produced a compiled workflow definition yet.');
      }
      const template = await createTemplate({ name: workflowName, description: workflowDescription, repo_ref: repoRef, definition: parsed });
      const run = await createRun({
        template_id: template.id,
        title: workflowName,
        repo_ref: repoRef,
        definition: parsed,
        context: {
          workflow_engine: {}
        }
      });
      await refreshRunsAndTemplates(run.id);
      setSelectedTemplateId(template.id);
      setTemplateModalOpen(false);
      setView('monitor');
      setMonitorView('workflow_detail');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }


  function handleLoadTemplateMetadata(templateId?: string | null) {
    if (!templateId) {
      setError('Select a template first.');
      return;
    }
    const template = templates.find((item) => item.id === templateId);
    if (!template) {
      setError('Selected template was not found.');
      return;
    }
    setError(null);
    setSelectedTemplateId(template.id);
    setWorkflowName(template.name);
    setWorkflowDescription(template.description);
    setRepoRef(template.repo_ref);
    updateCompiledBuilderDefinition(template.definition);
    setLoadedTemplateDefinition(template.definition);
    setBuilderLoadRevision((prev) => prev + 1);
    setBuilderGlobals(normalizeBuilderGlobals(template.definition?.globals ?? null));
    setJsonDraft(JSON.stringify(template.definition, null, 2));
    setBuilderMode('builder');
    setLoadTemplateOpen(false);
  }

  function openTemplateExport() {
    setTemplateExportSelection(templates.map((template) => template.id));
    setTemplateTransferMessage(null);
    setTemplateExportOpen(true);
  }

  function openTemplateImport() {
    setTemplateImportBundle(null);
    setTemplateImportSelection([]);
    setTemplateImportStrategy('skip');
    setTemplateTransferMessage(null);
    if (templateImportFileRef.current) templateImportFileRef.current.value = '';
    setTemplateImportOpen(true);
  }

  async function handleTemplateImportFile(file: File | null) {
    if (!file) return;
    try {
      setTemplateTransferMessage(null);
      setTemplateImportBundle(null);
      setTemplateImportSelection([]);
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('Template file exceeds the 10 MB limit');
      }
      const bundle = parseTemplateBundle(JSON.parse(await file.text()));
      setTemplateImportBundle(bundle);
      setTemplateImportSelection(bundle.templates.map((_, index) => index));
    } catch (err) {
      setTemplateTransferMessage(err instanceof Error ? err.message : String(err));
    }
  }

  function handleTemplateExport() {
    try {
      const selected = templates.filter((template) => templateExportSelection.includes(template.id));
      if (!selected.length) throw new Error('Select at least one template');
      const bundle = buildTemplateExport(selected);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `mdev-workflow-templates-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setTemplateExportOpen(false);
    } catch (err) {
      setTemplateTransferMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleTemplateImport() {
    if (!templateImportBundle || !templateImportSelection.length) return;
    try {
      setTemplateTransferBusy(true);
      setTemplateTransferMessage(null);
      const result = await importTemplates(templateImportBundle, templateImportSelection, templateImportStrategy);
      await refreshRunsAndTemplates();
      setTemplateImportOpen(false);
      setTemplateImportBundle(null);
      setTemplateTransferMessage(`Imported ${result.imported}, updated ${result.updated}, renamed ${result.renamed}, skipped ${result.skipped} templates.`);
    } catch (err) {
      setTemplateTransferMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setTemplateTransferBusy(false);
    }
  }

  async function handleDeleteTemplate(templateId: string) {
    try {
      setBusy(true);
      setError(null);
      await deleteTemplate(templateId);
      const nextTemplateId = selectedTemplateId === templateId ? null : selectedTemplateId;
      await refreshRunsAndTemplates();
      setSelectedTemplateId(nextTemplateId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function clearStageUserInputAfterExecution(runId: string, stepId: string | null) {
    if (!stepId) return;
    const draftKey = `${runId}:${stepId}`;
    stageUserInputDraftsRef.current.set(draftKey, '');
    if (stageUserInputHydrationRef.current === draftKey) {
      setStageUserInput('');
    }
  }

  async function executeWorkflowStage(
    runId: string,
    stepId: string | null,
    userInput: string,
    mode: 'single' | 'autonomous'
  ) {
    const executionInput = userInput;
    const stagePayload = stepId ? structuredClone(buildInteractiveStagePayload()) : null;
    const attachmentFiles = stepId ? [...getStageInputAttachments(runId, stepId)] : [];

    if (stagePayload) {
      const prompt = asRecord(stagePayload.prompt);
      if (prompt && Object.prototype.hasOwnProperty.call(prompt, 'user_input')) {
        delete prompt.user_input;
        if (Object.keys(prompt).length === 0) {
          delete stagePayload.prompt;
        }
      }
    }

    if (stepId) {
      await patchWorkflowStageUserInput(runId, stepId, executionInput);

      if (attachmentFiles.length > 0) {
        const attachments = await serializeStageInputAttachments(attachmentFiles);
        await sendRunAction(runId, {
          action: 'publish_stage_attachments',
          step_id: stepId,
          payload: { attachments }
        });
        clearStageInputAttachments(runId, stepId);
      }

      if (stagePayload && Object.keys(stagePayload).length > 0) {
        await patchWorkflowStageState(runId, stepId, stagePayload);
      }
    }

    const prepared = await prepareWorkflowStage(runId, stepId);
    const preparedRun = prepared.run;

    if (preparedRun) {
      setRuns((prev) => [
        preparedRun,
        ...prev.filter((item) => item.id !== preparedRun.id)
      ]);
      setSelectedRunId(preparedRun.id);
    } else {
      await refreshRunDetails(runId);
    }

    if (mode === 'single') {
      return runCurrentWorkflowStep(runId, stepId);
    }

    return startWorkflowRun(runId, stepId);
  }

  async function handleStartRun() {
    if (!selectedRunId) return;

    const runId = selectedRunId;
    const stepId = selectedWorkflowStep?.id ?? selectedRun?.current_step_id ?? null;
    const draftKey = stepId ? `${runId}:${stepId}` : null;
    const latestUserInput = (draftKey ? stageUserInputDraftsRef.current.get(draftKey) : undefined)
      ?? (stageUserInputHydrationRef.current === draftKey ? stageUserInputRef.current : '');

    try {
      setBusy(true);
      setError(null);
      await executeWorkflowStage(runId, stepId, latestUserInput, 'autonomous');
      clearStageUserInputAfterExecution(runId, stepId);
      await refreshRunDetails(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const currentAutonomousStep = selectedRunDefinition?.steps.find((step) => step.id === selectedRun?.current_step_id)
    ?? selectedRunDefinition?.steps[0]
    ?? null;
  const canRunCurrentStageAutomatically = Boolean(
    currentAutonomousStep
      && ((((currentAutonomousStep.advancement as Record<string, unknown> | undefined)?.auto_run_on_enter) === true)
        || currentAutonomousStep.automation_mode === 'automatic')
  );

  async function handleResumeRun() {
    if (!selectedRunId) return;
    try {
      setBusy(true);
      setError(null);
      await resumeWorkflowRun(selectedRunId);
      await refreshRunDetails(selectedRunId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePauseRun() {
    if (!selectedRunId) return;
    if (hasPendingDispositionReview) {
      await handleDispositionReview('pause');
      return;
    }
    const runId = selectedRunId;
    try {
      setPauseRequestBusy(true);
      setError(null);
      await pauseWorkflowRun(runId);
      await refreshRunDetails(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPauseRequestBusy(false);
    }
  }

  async function handleForceWaitRun() {
    if (!selectedRunId) return;
    try {
      setBusy(true);
      setError(null);
      await forceWaitWorkflowRun(selectedRunId);
      await refreshRunDetails(selectedRunId);
      setManualCapabilityStatus('Workflow execution cancelled and returned to operator control.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function patchGlobalCapabilityState(fragment: Record<string, unknown>) {
    if (!selectedRun?.id) return;
    const currentGlobalState = ((selectedRun.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    await patchWorkflowGlobalState(selectedRun.id, {
      ...currentGlobalState,
      ...fragment
    });
    await refreshRunDetails(selectedRun.id);
  }

  async function patchPlannerCapabilityState(patch: Record<string, unknown>) {
    if (!selectedRun?.id) return;
    const currentPlanner = (sharedPlannerFragmentState ?? {}) as Record<string, unknown>;
    const nextPlannerId = Object.prototype.hasOwnProperty.call(patch, 'planner_id')
      ? patch.planner_id
      : currentPlanner.planner_id ?? selectedPlannerWorkspaceId ?? '';
    const normalizedPlannerId = typeof nextPlannerId === 'string' ? nextPlannerId.trim() : '';
    const nextSelectedFeatureId = Object.prototype.hasOwnProperty.call(patch, 'feature_id')
      ? patch.feature_id
      : currentPlanner.feature_id ?? selectedPlannerFeatureId ?? '';
    const normalizedSelectedFeatureId = typeof nextSelectedFeatureId === 'string'
      ? nextSelectedFeatureId.trim()
      : '';
    const hasPlannerBinding = Boolean(normalizedPlannerId && normalizedSelectedFeatureId);

    await patchGlobalCapabilityState({
      capabilities: {
        planner: {
          planner_id: normalizedPlannerId,
          feature_id: normalizedSelectedFeatureId,
          fragment_armed: Boolean((Object.prototype.hasOwnProperty.call(patch, 'fragment_armed') ? patch.fragment_armed : currentPlanner.fragment_armed) && hasPlannerBinding),
          schema_armed: Boolean((Object.prototype.hasOwnProperty.call(patch, 'schema_armed') ? patch.schema_armed : currentPlanner.schema_armed) && hasPlannerBinding),
          auto_apply_armed: Boolean((Object.prototype.hasOwnProperty.call(patch, 'auto_apply_armed') ? patch.auto_apply_armed : currentPlanner.auto_apply_armed) && hasPlannerBinding)
        }
      }
    });
  }

  function openRepoSupervisorPlanner() {
    const rootRepoPath = (selectedRun?.repo_ref ?? repoRef ?? '').trim();
    if (!rootRepoPath) {
      setError('Repo path is required before opening the planner.');
      return;
    }
    setPlannerFragmentConfigOpen(true);
  }

  function loadBuilderRepoContextConfig() {
    const globals = ((compiledBuilderDefinition?.globals as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const capabilities = ((globals.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const contextExport = ((capabilities.context_export as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;

    const includeDirectories = Array.isArray(contextExport.include_directories)
      ? contextExport.include_directories.filter((value): value is string => typeof value === 'string')
      : [];
    const includeFiles = Array.isArray(contextExport.include_files)
      ? contextExport.include_files.filter((value): value is string => typeof value === 'string')
      : [];
    const excludeDirectories = Array.isArray(contextExport.exclude_directories)
      ? contextExport.exclude_directories.filter((value): value is string => typeof value === 'string')
      : [];
    const excludeFiles = Array.isArray(contextExport.exclude_files)
      ? contextExport.exclude_files.filter((value): value is string => typeof value === 'string')
      : [];
    const excludeRegex = Array.isArray(contextExport.exclude_regex)
      ? contextExport.exclude_regex.filter((value): value is string => typeof value === 'string')
      : [];
    const includeOverrideRegex = Array.isArray(contextExport.include_override_regex)
      ? contextExport.include_override_regex.filter((value): value is string => typeof value === 'string')
      : [];

    setStageRepoContextGitRef(
      typeof contextExport.git_ref === 'string' && contextExport.git_ref.trim()
        ? contextExport.git_ref
        : 'WORKTREE'
    );
    setSelectedRepoPaths(Array.from(new Set(includeFiles.map((path) => path.trim()).filter(Boolean))).sort());
    setSelectedRepoDirs(new Set(includeDirectories));
    setStageRepoContextExcludeDirectoriesText(excludeDirectories.join('\n'));
    setStageRepoContextExcludeFilesText(excludeFiles.join('\n'));
    setStageRepoContextExcludeRegexText(excludeRegex.join('\n'));
    setStageRepoContextIncludeOverrideRegexText(includeOverrideRegex.join('\n'));
    setStageRepoContextSkipBinary(typeof contextExport.skip_binary === 'boolean' ? contextExport.skip_binary : true);
    setStageRepoContextSkipGitignore(typeof contextExport.skip_gitignore === 'boolean' ? contextExport.skip_gitignore : true);
    setStageRepoContextIncludeStagedDiff(Boolean(contextExport.include_staged_diff));
    setStageRepoContextIncludeUnstagedDiff(Boolean(contextExport.include_unstaged_diff));
    setStageRepoContextInlinePrompt(Boolean(contextExport.inline_repo_context_in_prompt));
  }

  function loadBuilderChangesetSchemaConfig() {
    const globals = ((compiledBuilderDefinition?.globals as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const capabilities = ((globals.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const changesetSchema = ((capabilities.changeset_schema as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    setStageChangesetSchemaText(typeof changesetSchema.schema === 'string' ? changesetSchema.schema : '');
  }

  function loadBuilderApplyChangesetConfig() {
    const globals = ((compiledBuilderDefinition?.globals as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const capabilities = ((globals.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const gatewayChangeset = ((capabilities['gateway_model/changeset'] as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    setGlobalApplyChangesetText(typeof gatewayChangeset.draft === 'string' ? gatewayChangeset.draft : '');
  }

  function loadBuilderGitPatchPayloadConfig() {
    const globals = ((compiledBuilderDefinition?.globals as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const capabilities = ((globals.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const gitPatchPayload = ((capabilities.git_patch_payload as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    setGitPatchPayloadMode(gitPatchPayload.mode === 'apply' ? 'apply' : 'generate');
    setGitPatchPayloadScope(gitPatchPayload.scope === 'staged' || gitPatchPayload.scope === 'unstaged' ? gitPatchPayload.scope : 'both');
    setGitPatchPayloadText(typeof gitPatchPayload.payload_text === 'string' ? gitPatchPayload.payload_text : '');
    setGitPatchPayloadReverse(Boolean(gitPatchPayload.reverse));
  }

  async function handleSaveGlobalChangesetSchema() {
    if (view === 'builder') {
      saveBuilderCapability('changeset_schema', {
        schema: stageChangesetSchemaText
      });
      setChangesetSchemaConfigOpen(false);
      return;
    }

    const currentGlobalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    const currentCapabilities = (currentGlobalState.capabilities as Record<string, unknown> | undefined) ?? {};
    const currentChangesetSchema = (currentCapabilities.changeset_schema as Record<string, unknown> | undefined) ?? {};
    await patchGlobalCapabilityState({
      capabilities: {
        ...currentCapabilities,
        changeset_schema: {
          ...currentChangesetSchema,
          schema: stageChangesetSchemaText
        }
      }
    });
    setChangesetSchemaConfigOpen(false);
  }

  async function handleSaveGlobalApplyChangeset() {
    if (view === 'builder') {
      saveBuilderCapability('gateway_model/changeset', {
        draft: globalApplyChangesetText
      });
      setGlobalApplyChangesetOpen(false);
      return;
    }

    const currentGlobalState = ((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? {};
    const currentCapabilities = (currentGlobalState.capabilities as Record<string, unknown> | undefined) ?? {};
    const currentGatewayChangeset = (currentCapabilities['gateway_model/changeset'] as Record<string, unknown> | undefined) ?? {};
    await patchGlobalCapabilityState({
      capabilities: {
        ...currentCapabilities,
        'gateway_model/changeset': {
          ...currentGatewayChangeset,
          draft: globalApplyChangesetText
        }
      }
    });
    setGlobalApplyChangesetOpen(false);
  }

  async function handleRunGitPatchPayload() {
    if (!selectedRun?.id) {
      setGitPatchPayloadStatus('Select or create a workflow run before using git patch payload.');
      return;
    }

    try {
      setGitPatchPayloadBusy(true);
      setGitPatchPayloadStatus(null);
      const input = gitPatchPayloadMode === 'apply'
        ? {
            mode: 'apply',
            scope: gitPatchPayloadScope,
            payload_text: gitPatchPayloadText,
            reverse: gitPatchPayloadReverse,
          }
        : {
            mode: 'generate',
            scope: gitPatchPayloadScope,
          };
      const json = await executeWorkflowCapability(selectedRun.id, 'git_patch_payload', input);
      const results = Array.isArray(json.results) ? json.results : [];
      const first = results[0] as Record<string, unknown> | undefined;
      const payload = first?.payload as Record<string, unknown> | undefined;

      if (gitPatchPayloadMode === 'generate') {
        const payloadText = typeof payload?.payload_text === 'string' ? payload.payload_text : '';
        if (!payloadText) {
          throw new Error('Git patch payload response did not include payload_text.');
        }
        setGitPatchPayloadText(payloadText);
        setGitPatchPayloadStatus('Git patch payload generated.');
      } else {
        setGitPatchPayloadStatus('Git patch payload applied.');
        await refreshRunDetails(selectedRun.id);
      }
    } catch (err) {
      setGitPatchPayloadStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setGitPatchPayloadBusy(false);
    }
  }

  async function refreshChangesetHistory() {
    if (!selectedRun?.id) {
      setGlobalApplyChangesetHistory([]);
      return;
    }
    try {
      setGlobalApplyChangesetHistoryBusy(true);
      const rows = await listWorkflowChangesets(selectedRun.workflow_key || selectedRun.id, 50);
      setGlobalApplyChangesetHistory(rows);
    } catch {
      setGlobalApplyChangesetHistory([]);
    } finally {
      setGlobalApplyChangesetHistoryBusy(false);
    }
  }

  async function handleLoadGlobalChangesetAttempt(item: ChangesetAttemptSummary, mode: 'input' | 'output') {
    const workflowKey = selectedRun?.workflow_key || selectedRun?.id;
    if (!workflowKey) return;
    try {
      setGlobalApplyChangesetHistoryBusy(true);
      const detail = await getWorkflowChangeset(workflowKey, item.id);
      setGlobalApplyChangesetText(detail.input || '');
      setGlobalApplyChangesetResult({
        summary: detail.output.summary,
        lines: detail.output.lines
      });
      setManualCapabilityResponse('');
      setGlobalApplyChangesetPanelMode(mode);
      setManualCapabilityStatus(mode === 'input' ? 'Loaded changeset input.' : 'Loaded changeset output.');
    } catch (err) {
      setManualCapabilityStatus(`Error loading changeset: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGlobalApplyChangesetHistoryBusy(false);
    }
  }

  async function handleApplyGlobalChangeset() {
    if (!selectedRun?.id) {
      setManualCapabilityStatus('Select or create a workflow run before applying a changeset.');
      return;
    }
    await runManualCapability(async () => {
      const json = await applyWorkflowChangeset(selectedRun.workflow_key || selectedRun.id, {
        git_ref: 'WORKTREE',
        payload_text: globalApplyChangesetText,
      });
      const cleanJson = changesetOutputWithoutPayload(json);
      setGlobalApplyChangesetResult(cleanJson);
      setGlobalApplyChangesetPanelMode('output');
      await refreshChangesetHistory();
      return cleanJson;
    }, 'Changeset applied.');
  }

  function globalApplyResultText() {
    if (!globalApplyChangesetResult) return '';
    return JSON.stringify(changesetOutputWithoutPayload(globalApplyChangesetResult), null, 2);
  }

  function changesetOutputWithoutPayload(value: unknown): ApplyChangesetResponse {
    const noisyKeys = new Set([
      'normalized_payload_json',
      'normalized_payload',
      'payload_text',
      'payload',
      'input',
      'changeset_payload'
    ]);
    const strip = (input: unknown): unknown => {
      if (Array.isArray(input)) return input.map(strip);
      if (!input || typeof input !== 'object') return input;
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .filter(([key]) => !noisyKeys.has(key))
          .map(([key, next]) => [key, strip(next)])
      );
    };
    const stripped = strip(value);
    return stripped && typeof stripped === 'object'
      ? stripped as ApplyChangesetResponse
      : { result: stripped } as ApplyChangesetResponse;
  }

  function compactRepoLabel(repoRef: string) {
    const normalized = (repoRef || '').replace(/\\/g, '/').replace(/\/+$/g, '');
    return normalized.split('/').filter(Boolean).pop() || repoRef || 'repo';
  }

  function changesetFileActionSummary(item: ChangesetAttemptSummary) {
    if (item.file_action_summaries?.length) {
      return item.file_action_summaries.map((file) => ({
        path: file.path,
        applied: file.applied || 0,
        failed: file.failed || 0,
        total: file.total || 0,
      }));
    }

    const successFiles = item.successful_files || [];
    const failedFiles = item.failed_files || [];
    const paths = Array.from(new Set([...successFiles, ...failedFiles]));
    const totalActions = Math.max(0, item.total_actions || 0);
    const appliedActions = Math.max(0, item.applied_actions || 0);
    const failedActions = Math.max(0, item.failed_actions || Math.max(0, totalActions - appliedActions));
    if (!paths.length) return [];
    if (paths.length === 1) return [{ path: paths[0], applied: appliedActions, failed: failedActions, total: totalActions }];
    return paths.map((path, index) => {
      const successful = successFiles.includes(path);
      const failed = failedFiles.includes(path);
      const baseTotal = Math.floor(totalActions / paths.length);
      const totalRemainder = totalActions % paths.length;
      const total = baseTotal + (index < totalRemainder ? 1 : 0);
      const applied = successful ? Math.max(1, Math.floor(appliedActions / Math.max(1, successFiles.length))) : 0;
      const failedCount = failed ? Math.max(1, Math.floor(failedActions / Math.max(1, failedFiles.length))) : Math.max(0, total - applied);
      return { path, applied: Math.min(applied, total), failed: Math.min(failedCount, total), total };
    });
  }

  async function copyTextToClipboard(text: string, label: string) {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setManualCapabilityStatus(`${label} copied.`);
  }

  function newGlobalChangeset() {
    setGlobalApplyChangesetText('');
    setGlobalApplyChangesetResult(null);
    setGlobalApplyChangesetPanelMode('input');
    setManualCapabilityStatus(null);
    setManualCapabilityResponse('');
  }

  function visibleGlobalChangesetPanelText() {
    return globalApplyChangesetPanelMode === 'output'
      ? (manualCapabilityResponse || globalApplyResultText())
      : globalApplyChangesetText;
  }

  function changesetStatusColor(status: string) {
    switch (status) {
      case 'applied':
        return 'green';
      case 'partial':
        return 'yellow';
      case 'failed':
        return 'red';
      default:
        return 'gray';
    }
  }

  async function handleDeleteRun(runId: string) {
    try {
      setBusy(true);
      setError(null);
      await deleteRun(runId);
      const nextId = selectedRunId === runId ? null : selectedRunId;
      await refreshRunsAndTemplates(nextId);
      if (selectedRunId === runId) {
        setEvents([]);
        setMonitorView('workflow_list');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function refreshSelectedRunArtifacts() {
    if (!selectedRunId) return;
    await refreshRunDetails(selectedRunId);
  }

  async function loadCanonicalChangesetSchema(forceOverride = true) {
    try {
      setChangesetSchemaBusy(true);
      const json = await getChangesetSchema(selectedRunId ?? undefined);
      if (forceOverride || !stageChangesetSchemaText.trim()) {
        setStageChangesetSchemaText(typeof json.schema === 'string' ? json.schema : '');
      }
    } finally {
      setChangesetSchemaBusy(false);
    }
  }

  function syncRepoSelectionState(nextPaths: string[]) {
    const normalized = Array.from(new Set(nextPaths.map((path) => path.trim()).filter(Boolean))).sort();
    setSelectedRepoPaths(normalized);
  }

  function resolveActiveRepoRef(): string {
    return view === 'builder' ? repoRef.trim() : '';
  }

  async function listRepoTreeForCurrentScope(basePath: string): Promise<RepoTreeResponse> {
    const gitRef = stageRepoContextGitRef.trim() || 'WORKTREE';
    const options = {
      basePath,
      recursive: true,
      skipBinary: stageRepoContextSkipBinary,
      skipGitignore: stageRepoContextSkipGitignore
    };

    if (view !== 'builder' && selectedRun?.id) {
      return listWorkflowRepoTree(selectedRun.id, gitRef, options);
    }

    const activeRepoRef = repoRef.trim();
    if (!activeRepoRef) {
      throw new Error('Set a repo path to browse files.');
    }

    const runId = selectedRun?.id ?? '';
    if (!runId) {
      return Promise.reject(new Error('Workflow run is required for repository access'));
    }
    return listWorkflowRepoTree(runId, gitRef, options);
  }

  async function loadRepoTreeForActiveRef(basePath: string, replaceRoot = false) {
    if (view !== 'builder' && !selectedRun?.id) {
      setTreeError('Select a workflow run to browse files.');
      return;
    }
    if (view === 'builder' && !repoRef.trim()) {
      setTreeError('Set a repo path to browse files.');
      return;
    }

    if (loadingTreeDirs.has(basePath)) return;

    setTreeError(null);
    if (replaceRoot) setTreeBusy(true);
    setLoadingTreeDirs((prev) => {
      const next = new Set(prev);
      next.add(basePath);
      return next;
    });

    try {
      const data = await listRepoTreeForCurrentScope(basePath);

      if (replaceRoot) {
        setTreeRootData(data);
        setTreeChildrenByParent({ '': data.entries });
      } else {
        setTreeChildrenByParent((prev) => ({ ...prev, [basePath]: data.entries }));
      }
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTreeDirs((prev) => {
        const next = new Set(prev);
        next.delete(basePath);
        return next;
      });
      if (replaceRoot) setTreeBusy(false);
    }
  }

  function setPaths(paths: string[], checked: boolean) {
    const next = new Set(selectedRepoPaths);
    for (const path of paths) {
      if (checked) next.add(path);
      else next.delete(path);
    }
    syncRepoSelectionState(Array.from(next));
  }

  function toggleFile(path: string) {
    setPaths([path], !selectedRepoPathSet.has(path));
  }

  function toggleContextExportDirectoryPath(path: string) {
    const next = new Set(selectedRepoDirs);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setSelectedRepoDirs(next);
  }

  async function toggleContextExportDirectory(entry: RepoTreeEntry, checked: boolean) {
    const next = new Set(selectedRepoDirs);
    if (checked) next.add(entry.path);
    else next.delete(entry.path);
    setSelectedRepoDirs(next);
  }

  const composedInferencePrompt = useMemo(() => {
    if (selectedWorkflowStep?.step_type === 'compile') {
      return stageCompileCommandsText.trim()
        ? `### COMPILE COMMANDS\n${stageCompileCommandsText.trim()}`
        : '';
    }

    const parts: string[] = [];
    if (stageIncludeRepoContext) parts.push('### REPO CONTEXT\nAttached repo context from backend export');
    if (selectedWorkflowStep?.step_type === 'code' && stageIncludeChangesetSchema) {
      parts.push(`### CHANGESET SCHEMA\n${stageChangesetSchemaText.trim() || 'Use ChangeSet JSON version 1. Return only the JSON payload.'}`);
    }
    if (selectedWorkflowStep?.step_type === 'code' && stageIncludeApplyError && stageApplyError.trim()) parts.push(`### APPLY ERROR\n${stageApplyError.trim()}`);
    if (selectedWorkflowStep?.step_type === 'code' && stageIncludeCompileError && stageCompileError.trim()) parts.push(`### COMPILE ERROR\n${stageCompileError.trim()}`);
    if (selectedWorkflowStep?.step_type === 'review' && stageReviewNotes.trim()) parts.push(`### REVIEW NOTES\n${stageReviewNotes.trim()}`);
    if (stageUserInput.trim()) parts.push(`### USER INPUT\n${stageUserInput.trim()}`);
    return parts.join('\n\n');
  }, [selectedWorkflowStep?.step_type, stageCompileCommandsText, stageIncludeRepoContext, stageIncludeChangesetSchema, stageChangesetSchemaText, stageIncludeApplyError, stageApplyError, stageIncludeCompileError, stageCompileError, stageReviewNotes, stageUserInput]);

  const selectedLiveStageTrail = useMemo(() => {
    const scopedTrails = selectedStepId
      ? liveExecutionTrails.filter((trail) => trail.stepId === selectedStepId)
      : liveExecutionTrails;

    if (scopedTrails.length === 0) return null;
    return scopedTrails.find((trail) => trail.isCurrent || trail.isActive) ?? scopedTrails[0];
  }, [liveExecutionTrails, selectedStepId]);

  const selectedLiveExecutionState = selectedLiveStageTrail ? (liveExecutionChains[selectedLiveStageTrail.key] ?? null) : null;

  const inferenceResponse = useMemo(() => {
    const executionItems = selectedLiveExecutionState?.chain?.items ?? [];
    for (let i = executionItems.length - 1; i >= 0; i -= 1) {
      const text = extractInferenceTextFromPayload(executionItems[i].payload);
      if (text.trim()) return text;
    }

    if (selectedLiveStageTrail) {
      if (selectedLiveExecutionState?.loading) {
        return 'Loading current execution output…';
      }
      if (selectedLiveExecutionState?.error) {
        return `Unable to load current execution chain: ${selectedLiveExecutionState.error}`;
      }
      return '';
    }

    const stageEvents = selectedStepId ? events.filter((event) => event.step_id === selectedStepId) : events;
    for (let i = stageEvents.length - 1; i >= 0; i -= 1) {
      const text = extractInferenceTextFromPayload(stageEvents[i].payload);
      if (text.trim()) return text;
    }
    return '';
  }, [events, selectedStepId, selectedLiveExecutionState, selectedLiveStageTrail]);

  const stageStreamContent = useMemo(() => {
    const executionItems = selectedLiveExecutionState?.chain?.items ?? [];
    const stageEvents = selectedStepId ? events.filter((event) => event.step_id === selectedStepId) : events;

    if (selectedWorkflowStep?.step_type === 'compile') {
      const parts: string[] = [];
      if (composedInferencePrompt.trim()) parts.push(`### INPUT\n${composedInferencePrompt}`);

      let compileResults: Array<Record<string, unknown>> = [];

      for (let i = executionItems.length - 1; i >= 0; i -= 1) {
        const rows = extractCompileResultsFromPayload(executionItems[i].payload);
        if (rows.length > 0) {
          compileResults = rows;
          break;
        }
      }

      if (compileResults.length === 0) {
        for (let i = stageEvents.length - 1; i >= 0; i -= 1) {
          const rows = extractCompileResultsFromPayload(stageEvents[i].payload);
          if (rows.length > 0) {
            compileResults = rows;
            break;
          }
        }
      }

      if (compileResults.length > 0) {
        parts.push(formatCompileStageStream(compileResults));
      } else if (selectedLiveExecutionState?.loading) {
        parts.push('### COMPILE RESULTS\nLoading current execution output…');
      } else if (selectedLiveExecutionState?.error) {
        parts.push(`### COMPILE RESULTS\nUnable to load current execution chain: ${selectedLiveExecutionState.error}`);
      }

      return parts.join('\n\n');
    }

    return '';
  }, [composedInferencePrompt, events, inferenceResponse, selectedLiveExecutionState, selectedStepId, selectedWorkflowStep?.step_type]);

  const previewViewerContent = previewViewerMode === 'stream'
    ? stageStreamContent
    : previewViewerMode === 'prompt'
      ? composedInferencePrompt
      : inferenceResponse;

  function getBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function getString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

type MarkdownSegment =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'paragraph'; text: string };

function parseLightMarkdown(input: string): MarkdownSegment[] {
  const lines = input.split(/\r?\n/);
  const segments: MarkdownSegment[] = [];

  let paragraph: string[] = [];
  let inCode = false;
  let codeLanguage = '';
  let codeLines: string[] = [];

  function flushParagraph() {
    const text = paragraph.join('\n').trim();
    if (text) {
      segments.push({ kind: 'paragraph', text });
    }
    paragraph = [];
  }

  for (const line of lines) {
    const fence = line.match(/^```([A-Za-z0-9_-]*)\s*$/);

    if (fence) {
      if (inCode) {
        segments.push({
          kind: 'code',
          language: codeLanguage,
          text: codeLines.join('\n'),
        });
        inCode = false;
        codeLanguage = '';
        codeLines = [];
      } else {
        flushParagraph();
        inCode = true;
        codeLanguage = fence[1] ?? '';
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      segments.push({
        kind: 'heading',
        level: heading[1].length,
        text: heading[2],
      });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    paragraph.push(line);
  }

  if (inCode) {
    segments.push({
      kind: 'code',
      language: codeLanguage,
      text: codeLines.join('\n'),
    });
  }

  flushParagraph();
  return segments;
}

function looksLikeChangesetPayload(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  const normalized = trimmed
    .replace(/^```(?:json|changeset)?\s*/i, '')
    .replace(/```$/i, '')
    .replace(/\\"/g, '"');

  return (
    normalized.includes('"version"') &&
    normalized.includes('"operations"') &&
    normalized.includes('"op"')
  );
}

function compactPreviewTitle(heading: string | null, text: string): string | null {
  const normalizedHeading = heading?.trim().toLowerCase() ?? '';

  if (normalizedHeading === 'changeset schema') {
    return 'Changeset schema';
  }

  if (normalizedHeading === 'output' && looksLikeChangesetPayload(text)) {
    return 'Changeset output';
  }

  if (!normalizedHeading && looksLikeChangesetPayload(text)) {
    return 'Changeset payload';
  }

  return null;
}

function normalizeCompactPreviewContent(content: string): string {
  const trimmed = content.trim();
  const withoutLanguagePrefix = trimmed.replace(/^(JSON|json|CHANGESET|changeset)\s*(?=\{)/, '');

  if (withoutLanguagePrefix.includes('\\n') && !withoutLanguagePrefix.includes('\n')) {
    return withoutLanguagePrefix
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '  ')
      .replace(/\\"/g, '"');
  }

  return withoutLanguagePrefix.replace(/\\"/g, '"');
}

function CompactPreviewBlock(props: { title: string; content: string; language?: string }) {
  const [opened, setOpened] = useState(false);
  const displayContent = normalizeCompactPreviewContent(props.content);
  const lineCount = displayContent ? displayContent.split(/\r?\n/).length : 0;

  return (
    <>
      <Box
        p="sm"
        style={{
          border: '1px solid var(--mantine-color-dark-4)',
          borderRadius: 12,
          background: 'rgba(255,255,255,0.03)',
        }}
      >
        <Group justify="space-between" align="center" gap="sm" wrap="nowrap">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Text fw={600} size="sm">{props.title}</Text>
            <Text size="xs" c="dimmed">
              Hidden by default · {lineCount.toLocaleString()} lines · {displayContent.length.toLocaleString()} chars
            </Text>
          </Stack>
          <Button size="xs" variant="light" onClick={() => setOpened(true)}>
            Open
          </Button>
        </Group>
      </Box>

      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        title={props.title}
        size="90vw"
        centered
        scrollAreaComponent={ScrollArea.Autosize}
        styles={{
          content: { height: '88vh' },
          body: { height: 'calc(88vh - 72px)' },
        }}
      >
        <Stack gap="xs" h="100%">
          <Group justify="space-between" align="center">
            <Text size="xs" c="dimmed">
              {lineCount.toLocaleString()} lines · {displayContent.length.toLocaleString()} chars
            </Text>
            <Button size="xs" variant="light" onClick={() => setOpened(false)}>
              Close
            </Button>
          </Group>

          <Box
            component="pre"
            p="md"
            style={{
              flex: 1,
              minHeight: 0,
              margin: 0,
              border: '1px solid var(--mantine-color-dark-4)',
              borderRadius: 12,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace',
              fontSize: 13,
              lineHeight: 1.55,
              background: 'rgba(0,0,0,0.22)',
            }}
          >
            {props.language ? (
              <Text component="div" size="xs" c="dimmed" mb="xs">
                {props.language}
              </Text>
            ) : null}
            <code>{displayContent}</code>
          </Box>
        </Stack>
      </Modal>
    </>
  );
}

function MarkdownPreviewContent(props: { content: string; emptyText: string }) {
  const text = props.content || props.emptyText;
  const segments = parseLightMarkdown(text);
  let activeHeading: string | null = null;
  const hiddenIndexes = new Set<number>();

  return (
    <Stack gap="sm">
      {segments.map((segment, index) => {
        if (hiddenIndexes.has(index)) {
          return null;
        }

        if (segment.kind === 'heading') {
          activeHeading = segment.text;
          const next = segments[index + 1];
          const nextText = next?.kind === 'paragraph' || next?.kind === 'code' ? next.text : '';
          const compactTitle = compactPreviewTitle(segment.text, nextText);

          if (compactTitle && next) {
            hiddenIndexes.add(index + 1);
            return (
              <CompactPreviewBlock
                key={index}
                title={compactTitle}
                content={nextText}
                language={next.kind === 'code' ? next.language : undefined}
              />
            );
          }

          return (
            <Title
              key={index}
              order={Math.min(Math.max(segment.level + 2, 4), 6) as 4 | 5 | 6}
              mt={index === 0 ? 0 : 'sm'}
            >
              {segment.text}
            </Title>
          );
        }

        if (segment.kind === 'code') {
          const compactTitle = compactPreviewTitle(activeHeading, segment.text);
          if (compactTitle) {
            return (
              <CompactPreviewBlock
                key={index}
                title={compactTitle}
                content={segment.text}
                language={segment.language}
              />
            );
          }

          return (
            <Box
              key={index}
              component="pre"
              p="md"
              style={{
                margin: 0,
                border: '1px solid var(--mantine-color-dark-4)',
                borderRadius: 12,
                overflowX: 'auto',
                whiteSpace: 'pre',
                fontFamily:
                  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace',
                fontSize: 13,
                lineHeight: 1.55,
                background: 'rgba(0,0,0,0.22)',
              }}
            >
              {segment.language ? (
                <Text component="div" size="xs" c="dimmed" mb="xs">
                  {segment.language}
                </Text>
              ) : null}
              <code>{segment.text}</code>
            </Box>
          );
        }

        const compactTitle = compactPreviewTitle(activeHeading, segment.text);
        if (compactTitle) {
          return (
            <CompactPreviewBlock
              key={index}
              title={compactTitle}
              content={segment.text}
            />
          );
        }

        return (
          <Text
            key={index}
            size="sm"
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
              lineHeight: 1.7,
            }}
          >
            {segment.text}
          </Text>
        );
      })}
    </Stack>
  );
}

function renderPreviewPanel(title: string, content: string, emptyText: string, mode: 'prompt' | 'response' | 'stream', body?: React.ReactNode) {
    return (
      <Stack gap="xs" h="100%">
        <Group justify="space-between" align="center">
          <Text fw={600}>{title}</Text>
          <Group gap="xs">
            <Badge variant="light">{content ? `${content.length.toLocaleString()} chars` : 'empty'}</Badge>
            <Button size="xs" variant="light" onClick={() => { setPreviewViewerMode(mode); setResponseViewerOpen(true); }}>
              Full screen
            </Button>
          </Group>
        </Group>
        <Box p="md" h="100%" style={{ flex: 1, border: '1px solid var(--mantine-color-dark-4)', borderRadius: 12, minHeight: 220, overflow: 'auto', background: 'linear-gradient(180deg, rgba(255,255,255,0.02), rgba(255,255,255,0.01))' }}>
          {body ?? <MarkdownPreviewContent content={content} emptyText={emptyText} />}
        </Box>
      </Stack>
    );
  }

  function resolveRepoRefForRun(run: WorkflowRun | null): string {
    const workflowEngine = (run?.context as Record<string, unknown> | undefined)?.workflow_engine as Record<string, unknown> | undefined;
    const globalState = (workflowEngine?.global_state ?? {}) as Record<string, unknown>;
    const resources = (globalState.resources ?? {}) as Record<string, unknown>;
    const repo = (resources.repo ?? {}) as Record<string, unknown>;

    if (typeof repo.repo_ref === 'string' && repo.repo_ref.trim()) {
      return String(repo.repo_ref);
    }
    if (typeof run?.repo_ref === 'string' && run.repo_ref.trim()) {
      return run.repo_ref;
    }
    return repoRef;
  }

  function renderStageStreamPanel(emptyText: string) {
    if (selectedWorkflowStep?.step_type === 'sap_import') {
      return (
        <SapImportObjectBrowserPanel
          objects={sapImportObjects}
          visibleObjects={sapImportVisibleObjects}
          groupedObjects={sapImportGroupedObjects}
          checkedUris={sapImportCheckedUris}
          objectFilter={sapImportObjectFilter}
          onObjectFilterChange={setSapImportObjectFilter}
          onClearFilter={() => setSapImportObjectFilter('')}
          onToggleUri={toggleSapImportUri}
          onToggleGroup={toggleSapImportGroup}
        />
      );
    }
    if (selectedWorkflowStep?.step_type === 'review') {
      return (
        <Tabs defaultValue="model_io" h="100%" style={{ display: 'flex', flexDirection: 'column' }}>
          <Tabs.List>
            <Tabs.Tab value="model_io">Model history</Tabs.Tab>
            <Tabs.Tab value="diff">Diff</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="model_io" pt="sm" style={{ flex: 1, minHeight: 0 }}>
            <ModelHistoryTranscript
              runId={selectedRunId}
              emptyText={emptyText}
              onFullScreen={() => { setPreviewViewerMode('stream'); setResponseViewerOpen(true); }}
            />
          </Tabs.Panel>
          <Tabs.Panel value="diff" pt="sm" style={{ flex: 1, minHeight: 0 }}>
            <Suspense fallback={
              <Stack gap="sm" p="md">
                <Group gap="xs">
                  <Loader size="sm" />
                  <Text size="sm" c="dimmed">Loading diff viewer…</Text>
                </Group>
              </Stack>
            }>
              <DiffPanel
                runId={selectedRunId}
                repoRef={resolveRepoRefForRun(selectedRun)}
                state={reviewSourceControlState}
                onPersistState={persistReviewSourceControlState}
              />
            </Suspense>
          </Tabs.Panel>
        </Tabs>
      );
    }
    if (selectedWorkflowStep?.step_type === 'sap_export') {
      return <></>;
    }
    return (
      <ModelHistoryTranscript
        runId={selectedRunId}
        emptyText={emptyText}
        onFullScreen={() => { setPreviewViewerMode('stream'); setResponseViewerOpen(true); }}
      />
    );
  }

  function buildInteractiveStagePayload() {
    const step = selectedWorkflowStep;
    const stepType = step?.step_type ?? null;

    if (stepType === 'compile') {
      const commands = stageCompileCommandsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((command) => ({ command, label: command }));

      return {
        execution: {
          compile_checks: {
            commands_text: stageCompileCommandsText,
            commands
          }
        },
        execution_logic: {
          kind: 'compile_stage_policy'
        }
      } as Record<string, unknown>;
    }

    if (stepType === 'review') {
      return {
        review: {
          approved: stageApproved,
          rejected: stageRejected,
          notes: stageReviewNotes,
          source_control: reviewSourceControlState
        }
      } as Record<string, unknown>;
    }

    const payload: Record<string, unknown> = {
      prompt: {
        user_input: stageUserInput
      }
    };

    if (stepType === 'design') {
      const designMode = readStringValue(step, 'config.design_mode', 'v1');
      payload.config = {
        design_mode: designMode
      };
      payload.execution_logic = {
        kind: 'design_stage_policy',
        mode: designMode,
        connection_bundles: ['design_code_inference_default'],
        connections: {
          inference: {
            repo_context: {}
          }
        },
        automation: {}
      };
    }

    if (stepType === 'code') {
      payload.execution_logic = {
        kind: 'code_stage_policy',
        connection_bundles: ['design_code_inference_default'],
        connections: {
          inference: {
            repo_context: {},
            changeset_schema: {}
          }
        },
        automation: {
          include_apply_error: stageIncludeApplyError,
          include_compile_error: stageIncludeCompileError,
          auto_apply_changeset: stageAutoApplyChangeset
        }
      };
    }

    return payload;
  }

  async function runManualCapability(action: () => Promise<Record<string, unknown>>, successMessage: string) {
    try {
      setManualCapabilityBusy(true);
      setManualCapabilityStatus(null);
      const json = await action();
      setManualCapabilityResponse(JSON.stringify(json, null, 2));
      setManualCapabilityStatus(successMessage);
      await refreshSelectedRunArtifacts();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setManualCapabilityStatus(message);
      setManualCapabilityResponse('');
    } finally {
      setManualCapabilityBusy(false);
    }
  }

  async function handleManualSelectStep(stepId: string | null) {
    if (!selectedRun || !stepId) return;
    const runId = selectedRun.id;
    try {
      setManualCapabilityBusy(true);
      setManualCapabilityStatus(null);
      const json = await selectWorkflowStep(runId, stepId);
      setManualCapabilityResponse(JSON.stringify(json, null, 2));
      setManualCapabilityStatus(`Selected stage ${stepId}.`);
      setSelectedStepId(stepId);
      setRuns((prev) => prev.map((run) => run.id === runId
        ? {
            ...run,
            current_step_id: stepId,
            status: 'waiting',
            updated_at: new Date().toISOString()
          }
        : run
      ));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setManualCapabilityStatus(message);
      setManualCapabilityResponse('');
    } finally {
      setManualCapabilityBusy(false);
    }
  }

  function handleStageCardClick(stepId: string) {
    if (!selectedRun || isBackendRunLocked) {
      return;
    }
    if (!isInteractiveMode || selectedRun.current_step_id === stepId) {
      return;
    }
    setPendingStageSelectionId(stepId);
  }

  async function confirmStageSelection() {
    if (!pendingStageSelectionId) return;
    const stepId = pendingStageSelectionId;
    await handleManualSelectStep(stepId);
    setPendingStageSelectionId(null);
  }

  async function syncInteractiveGlobalState() {
    if (!selectedRun) return;
    const globalPayload = buildInteractiveGlobalStatePayload();
    await patchWorkflowGlobalState(selectedRun.id, globalPayload);
    await refreshRunDetails(selectedRun.id);
  }

  async function patchInteractiveGlobalStateWithoutRefresh(runId: string) {
    const globalPayload = buildInteractiveGlobalStatePayload();
    await patchWorkflowGlobalState(runId, globalPayload);
  }

  async function onToggleSharedRepoContext() {
    if (!selectedRun?.id) return;
    const nextEnabled = !Boolean(sharedInferenceState?.repo_context_armed);
    await patchGlobalCapabilityState({
      capabilities: {
        inference: {
          repo_context_armed: nextEnabled
        }
      }
    });
  }

  async function onToggleSharedChangesetSchema() {
    if (!selectedRun?.id) return;
    const nextEnabled = !Boolean(sharedInferenceState?.changeset_schema_armed);
    await patchGlobalCapabilityState({
      capabilities: {
        inference: {
          changeset_schema_armed: nextEnabled
        }
      }
    });
  }

  async function onTogglePlanningFragment() {
    if (!selectedRun?.id) return;
    const nextEnabled = !Boolean(sharedPlannerFragmentState?.fragment_armed && selectedPlannerFeatureId);
    if (nextEnabled && !selectedPlannerFeatureId) {
      setPlannerFragmentConfigOpen(true);
      return;
    }
    await patchPlannerCapabilityState({
      fragment_armed: nextEnabled,
      selected_feature_id: selectedPlannerFeatureId ?? null,
      planner_workspace_id: sharedPlannerFragmentState?.planner_workspace_id ?? null,
      supervisor_run_id: sharedPlannerFragmentState?.supervisor_run_id ?? null
    });
  }

  async function savePlannerFragmentSelection(selection: { planner: { id: string } | null; feature: Record<string, unknown> | null }) {
    if (!selectedRun?.id) return;
    const featureId = typeof selection.feature?.id === 'string' ? selection.feature.id : null;
    setPlannerSelectedFeatureIdDraft(featureId);
    await patchPlannerCapabilityState({
      fragment_armed: Boolean(featureId),
      selected_feature_id: featureId,
      planner_workspace_id: selection.planner?.id ?? sharedPlannerFragmentState?.planner_workspace_id ?? null,
      supervisor_run_id: sharedPlannerFragmentState?.supervisor_run_id ?? null
    });
    setPlannerFragmentConfigOpen(false);
  }

  async function persistReviewSourceControlState(next: DiffPanelState) {
    setLocalReviewSourceControlState(next);
    if (!selectedRun || !selectedWorkflowStep) return;
    const review = (selectedStageState?.review ?? {}) as Record<string, unknown>;
    await patchWorkflowStageState(selectedRun.id, selectedWorkflowStep.id, {
      review: {
        approved: Boolean(review.approved),
        rejected: Boolean(review.rejected),
        notes: typeof review.notes === 'string' ? review.notes : '',
        source_control: next
      }
    });
    await refreshSelectedRunArtifacts();
  }

  async function handleManualPatchStageState() {
    if (!selectedRun || !selectedRunStepId) return;
    const stepId = selectedRunStepId;
    await runManualCapability(async () => {
      const payload = buildInteractiveStagePayload();
      const json = await patchWorkflowStageState(selectedRun.id, stepId, payload);
      return json as Record<string, unknown>;
    }, 'Patched stage state.');
  }

  async function handleManualRunWithPatchedState() {
    if (!selectedRun || !selectedRunStepId || isBackendRunLocked) return;

    const runId = selectedRun.id;
    const stepId = selectedRunStepId;
    const draftKey = `${runId}:${stepId}`;
    const latestUserInput = stageUserInputDraftsRef.current.get(draftKey)
      ?? (stageUserInputHydrationRef.current === draftKey ? stageUserInputRef.current : '');

    await runManualCapability(async () => {
      const json = await executeWorkflowStage(runId, stepId, latestUserInput, 'single');
      clearStageUserInputAfterExecution(runId, stepId);
      return json as Record<string, unknown>;
    }, 'Executed current stage through backend workflow engine.');
  }

  async function configureInference() {
    if (!selectedRun) return;
    try {
      setInferenceBusy(true);
      setInferenceStatus(null);
      await syncInteractiveGlobalState();
      setInferenceStatus('Global capability configuration saved.');
      await refreshSelectedRunArtifacts();
    } catch (err) {
      setInferenceStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setInferenceBusy(false);
    }
  }

  function openGlobalInferenceConfig() {
    setInferenceStatus(null);
    setGlobalInferenceConfigOpen(true);
  }

  function currentInferencePanelGlobals(): Record<string, unknown> | null {
    if (view === 'builder') {
      return (builderGlobals ?? compiledBuilderDefinition?.globals ?? loadedTemplateDefinition?.globals ?? null) as Record<string, unknown> | null;
    }
    return (((selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)?.global_state as Record<string, unknown> | undefined) ?? null) as Record<string, unknown> | null;
  }

  function currentInferencePanelDefinition(): WorkflowTemplateDefinition | null {
    if (view === 'builder') {
      return compiledBuilderDefinition ?? loadedTemplateDefinition ?? null;
    }
    return selectedRunDefinition;
  }

  function normalizeBuilderDefinition(definition?: WorkflowTemplateDefinition | null): WorkflowTemplateDefinition | null {
    if (!definition) {
      return null;
    }
    const globals = (definition.globals ?? {}) as Record<string, unknown>;
    const existingResources = ((globals.resources as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const existingCapabilities = ((globals.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const existingAutomation = ((globals.automation as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    return {
      ...definition,
      globals: {
        resources: existingResources,
        capabilities: existingCapabilities,
        automation: existingAutomation,
      },
    };
  }

  function normalizeBuilderGlobals(globals?: WorkflowTemplateDefinition['globals'] | null): WorkflowTemplateDefinition['globals'] {
    const fallback = defaultGlobals();
    if (!globals) {
      return fallback;
    }

    const value = globals as Record<string, unknown>;
    return {
      resources: {
        ...(fallback.resources ?? {}),
        ...(((value.resources as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>),
      },
      capabilities: {
        ...(fallback.capabilities ?? {}),
        ...(((value.capabilities as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>),
      },
      automation: {
        ...(fallback.automation ?? {}),
        ...(((value.automation as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>),
      },
    } as WorkflowTemplateDefinition['globals'];
  }

  function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function deepMergeRecords(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const next: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      const current = next[key];
      if (isPlainObject(current) && isPlainObject(value)) {
        next[key] = deepMergeRecords(current, value);
      } else {
        next[key] = value;
      }
    }
    return next;
  }

  function applyBuilderGlobalsToDefinition(
    definition: WorkflowTemplateDefinition | null | undefined,
    globals: WorkflowTemplateDefinition['globals'] | null | undefined
  ): WorkflowTemplateDefinition | null {
    const base = normalizeBuilderDefinition(definition);
    if (!base) {
      return null;
    }
    return {
      ...base,
      globals: normalizeBuilderGlobals(globals ?? base.globals ?? null),
    };
  }

  function patchBuilderGlobals(patch: Record<string, unknown>) {
    setBuilderGlobals((prev) => {
      const base = normalizeBuilderGlobals(prev ?? compiledBuilderDefinition?.globals ?? loadedTemplateDefinition?.globals ?? null);
      const next = deepMergeRecords(base as Record<string, unknown>, patch) as WorkflowTemplateDefinition['globals'];

      const nextDefinition = applyBuilderGlobalsToDefinition(
        compiledBuilderDefinitionRef.current ?? compiledBuilderDefinition,
        next
      );
      if (nextDefinition) {
        updateCompiledBuilderDefinition(nextDefinition);
      }
      setJsonDraft((currentDraft) => {
        try {
          if (!currentDraft.trim()) {
            return currentDraft;
          }
          const parsed = JSON.parse(currentDraft) as WorkflowTemplateDefinition;
          const withGlobals = applyBuilderGlobalsToDefinition(parsed, next);
          return withGlobals ? JSON.stringify(withGlobals, null, 2) : currentDraft;
        } catch {
          return currentDraft;
        }
      });

      return next;
    });
  }

  function patchBuilderCapability(capabilityKey: string, patch: Record<string, unknown>) {
    patchBuilderGlobals({
      capabilities: {
        [capabilityKey]: patch,
      },
    });
  }

  function syncBuilderRepoResource() {
    const trimmed = repoRef.trim();
    if (!trimmed) {
      return '';
    }
    patchBuilderGlobals({
      resources: {
        repo: {
          repo_ref: trimmed,
          git_ref: 'WORKTREE',
        },
      },
    });
    return trimmed;
  }

  function saveBuilderCapability(capabilityKey: string, patch: Record<string, unknown>) {
    syncBuilderRepoResource();
    patchBuilderCapability(capabilityKey, patch);
  }

  async function handleSaveBuilderRepoContext(sapSelection?: SapContextSelection) {
    const includeDirectories = Array.from(selectedRepoDirs).map((item) => item.trim()).filter(Boolean).sort();
    const includeFiles = Array.from(new Set(selectedRepoPaths.map((item) => item.trim()).filter(Boolean))).sort();
    const excludeDirectories = stageRepoContextExcludeDirectoriesText
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
    const excludeFiles = stageRepoContextExcludeFilesText
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
    const excludeRegex = stageRepoContextExcludeRegexText
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
    const includeOverrideRegex = stageRepoContextIncludeOverrideRegexText
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);

    if (view === 'builder') {
      saveBuilderCapability('context_export', {
        git_ref: stageRepoContextGitRef.trim() || 'WORKTREE',
        include_directories: includeDirectories,
        include_files: includeFiles,
        exclude_directories: excludeDirectories,
        exclude_files: excludeFiles,
        exclude_regex: excludeRegex,
        include_override_regex: includeOverrideRegex,
        skip_binary: stageRepoContextSkipBinary,
        skip_gitignore: stageRepoContextSkipGitignore,
        include_staged_diff: stageRepoContextIncludeStagedDiff,
        include_unstaged_diff: stageRepoContextIncludeUnstagedDiff,
        inline_repo_context_in_prompt: stageRepoContextInlinePrompt,
      });
      syncRepoSelectionState(includeFiles);
      setRepoContextConfigOpen(false);
      return;
    }

    if (!selectedRun) return;
    const payload = buildInteractiveGlobalStatePayload();
    if (sapSelection) {
      if (!selectedRunStepId) throw new Error('Select a workflow stage before saving SAP context');
      const capabilities = (payload.capabilities ?? {}) as Record<string, unknown>;
      const exporter = (capabilities.context_export ?? {}) as Record<string, unknown>;
      const selections = (exporter.provider_selections ?? {}) as Record<string, unknown>;
      const stageSelection = (selections[selectedRunStepId] ?? {}) as Record<string, unknown>;
      capabilities.context_export = { ...exporter, provider_selections: { ...selections, [selectedRunStepId]: { ...stageSelection, sap: sapSelection } } };
      payload.capabilities = capabilities;
    }
    await patchWorkflowGlobalState(selectedRun.id, payload);
    await refreshRunDetails(selectedRun.id);
    syncRepoSelectionState(includeFiles);
    setRepoContextConfigOpen(false);
  }

  async function handleSaveInferenceSessionsPanel(inferencePatch: Record<string, unknown>) {
    try {
      setInferenceBusy(true);
      setInferenceStatus(null);
      if (view === 'builder') {
        saveBuilderCapability('inference', inferencePatch);
        setInferenceStatus('Inference sessions saved.');
        setGlobalInferenceConfigOpen(false);
        return;
      }
      if (!selectedRun) return;
      const response = await patchWorkflowGlobalState(selectedRun.id, {
        capabilities: {
          inference: inferencePatch,
        },
      }) as { ok: boolean; global_state: Record<string, unknown> };
      if (!response.ok) throw new Error('Failed to save inference configuration');
      const runId = selectedRun.id;
      setRuns((prev) => prev.map((run) => {
        if (run.id !== runId) return run;
        const workflowEngine = (run.context?.workflow_engine as Record<string, unknown> | undefined) ?? {};
        return {
          ...run,
          context: {
            ...run.context,
            workflow_engine: {
              ...workflowEngine,
              global_state: response.global_state,
            },
          },
        };
      }));
      setInferenceStatus('Inference sessions saved.');
      setGlobalInferenceConfigOpen(false);
    } catch (err) {
      setInferenceStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setInferenceBusy(false);
    }
  }






  function eventTone(event: WorkflowEvent): EventTone {
    if (event.level === 'error') return { color: 'red', label: 'ERROR' };
    if (event.level === 'warn') return { color: 'yellow', label: 'WARN' };
    if (event.kind.includes('success') || event.kind.includes('completed')) return { color: 'green', label: 'SUCCESS' };
    if (event.kind.includes('running') || event.kind.includes('executed')) return { color: 'blue', label: 'RUNNING' };
    return { color: 'gray', label: 'INFO' };
  }

  function summarizeEvent(event: WorkflowEvent): string {
    if (event.kind === 'stage_executed') {
      const disposition = typeof event.payload?.disposition === 'string' ? event.payload.disposition : null;
      return disposition ? `Stage executed: ${disposition}` : 'Stage executed';
    }
    if (event.kind === 'capability_executed') {
      const node = typeof event.payload?.node === 'string' ? event.payload.node : null;
      return node ? `Capability ${node} executed` : 'Capability executed';
    }
    if (event.kind === 'run_paused') return 'Run paused';
    if (event.kind === 'run_created') return 'Run created';
    return event.message;
  }


  function formatDurationMs(durationMs: number | null, fallbackStartedAt?: string | null, fallbackCompletedAt?: string | null): string {
    if (typeof durationMs === 'number') {
      if (durationMs < 1000) return `${durationMs} ms`;
      const seconds = durationMs / 1000;
      if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
      const minutes = Math.floor(seconds / 60);
      const remainingSeconds = Math.round(seconds % 60);
      return `${minutes}m ${remainingSeconds}s`;
    }
    return formatDuration(fallbackStartedAt, fallbackCompletedAt);
  }

  function toggleExpandedSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  function toggleStageExpanded(stepId: string, isCurrent: boolean) {
    if (isCurrent) {
      toggleExpandedSet(setCollapsedStageIds, stepId);
      return;
    }
    toggleExpandedSet(setExpandedStageIds, stepId);
  }

  useEffect(() => {
    if (view === 'builder' || monitorView !== 'workflow_detail') {
      return;
    }

    const hasRepoRef = Boolean((selectedRun?.repo_ref ?? repoRef ?? '').trim());

    const handler = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      const key = /^Digit[1-6]$/.test(event.code) ? event.code.slice(-1) : event.key;
      if (!/^[1-6]$/.test(key)) {
        return;
      }

      event.preventDefault();

      if (key === '1') {
        setActiveWorkspaceTab('workflows');
        return;
      }

      if (key === '2') {
        if (hasRepoRef) {
          setActiveWorkspaceTab('diff');
        }
        return;
      }

      if (key === '3') {
        if (hasRepoRef) {
          setActiveWorkspaceTab('commits');
        }
        return;
      }

      if (key === '4') {
        if (hasRepoRef) {
          setActiveWorkspaceTab('files');
        }
        return;
      }

      if (key === '5') {
        setActiveWorkspaceTab('capabilities');
        return;
      }
      if (key === '6') {
        setActiveWorkspaceTab('impact');
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [view, monitorView, selectedRun?.repo_ref, repoRef]);


  return (
    <AppShell padding="md" className="mdev-responsive-shell">
      <AppShell.Main>
        <Stack>
          {error ? <Alert color="red">{error}</Alert> : null}

          {view !== 'builder' && monitorView === 'workflow_detail' ? (
            <>
              <AppHeader
                active="workflows"
                contextLabel={selectedRun?.status ?? 'Workflow'}
                onChange={(next) => {
                  setView('monitor');
                  setMonitorView('workflow_list');
                  setMonitorHomeView(next);
                  setActiveWorkspaceTab('workflows');

                  if (next === 'supervisor') {
                    props.navigate?.('/supervisors');
                  } else if (next === 'templates') {
                    props.navigate?.('/templates');
                  } else if (next === 'runtime') {
                    props.navigate?.('/runtime');
                  } else if (next === 'settings') {
                    props.navigate?.('/settings');
                  } else {
                    props.navigate?.('/workflows');
                  }
                }}
              >
                <Tabs
                  value={isArchivedRun ? 'impact' : activeWorkspaceTab}
                  onChange={(value) => { if (!isArchivedRun) setActiveWorkspaceTab((value as WorkspaceTabKey) ?? 'workflows'); }}
                  className="workspace-nav"
                >
                  <Tabs.List className="workspace-nav__list" aria-label="Workflow navigation">
                    {([
                      { value: 'workflows', label: 'Home', shortcut: 1, requiresRepo: false },
                      { value: 'diff', label: 'Changes', shortcut: 2, requiresRepo: true },
                      { value: 'commits', label: 'Commits', shortcut: 3, requiresRepo: true },
                      { value: 'files', label: 'Repository', shortcut: 4, requiresRepo: true },
                      { value: 'capabilities', label: 'Capabilities', shortcut: 5, requiresRepo: false },
                      { value: 'impact', label: 'Impact', shortcut: 6, requiresRepo: false },
                    ] as const).map((item) => (
                      <Tabs.Tab
                        key={item.value}
                        value={item.value}
                        className="workspace-nav__tab"
                        disabled={isArchivedRun ? item.value !== 'impact' : item.requiresRepo && !((selectedRun?.repo_ref ?? repoRef ?? '').trim())}
                        title={`${item.label} (${workflowShortcutLabel(item.shortcut)})`}
                      >
                        <span>{item.label}</span>
                        <span className="workspace-nav__shortcut" aria-hidden="true">{workflowShortcutLabel(item.shortcut)}</span>
                      </Tabs.Tab>
                    ))}
                  </Tabs.List>
                </Tabs>
              </AppHeader>
            </>
          ) : null}

          {view === 'builder' ? (
            <Modal
              opened={view === 'builder'}
              onClose={() => setView('monitor')}
              title="Workflow Builder"
              size="calc(100vw - 32px)"
              centered
              fullScreen
              padding="md"
              zIndex={200}
              classNames={{ body: 'mdev-builder-modal-body' }}
              styles={{
                body: { paddingTop: 0, height: 'calc(100dvh - 72px)' },
                content: { background: 'var(--mantine-color-body)' }
              }}
            >
              <Stack className="mdev-builder-modal-content" h="100%" gap="sm">
                <AppSurface p="sm">
                  <Stack gap="sm">
                    <Group justify="space-between" align="flex-start" wrap="wrap">
                      <Stack gap={2}>
                        <Title order={3}>Create workflow</Title>
                        <Text c="dimmed" size="sm">Build the workflow on the canvas, then load or save templates from this panel.</Text>
                      </Stack>
                      <Group>
                        <Button variant="default" onClick={() => setLoadTemplateOpen(true)} disabled={templates.length === 0}>Load template</Button>
                        <Button variant="light" onClick={() => setTemplateModalOpen(true)}>Save template</Button>
                        <Button variant="default" onClick={() => setView('monitor')}>Close</Button>
                      </Group>
                    </Group>

                    <Grid gutter="sm" align="end">
                      <Grid.Col span={{ base: 12, md: 3 }}>
                        <TextInput label="Workflow name" value={workflowName} onChange={(e) => setWorkflowName(e.currentTarget.value)} />
                      </Grid.Col>
                      <Grid.Col span={{ base: 12, md: 3 }}>
                        <TextInput label="Repo path" placeholder="C:/repo or /home/user/repo" value={repoRef} onChange={(e) => setRepoRef(e.currentTarget.value)} />
                      </Grid.Col>
                      <Grid.Col span={{ base: 12, md: 4 }}>
                        <TextInput label="Description" value={workflowDescription} onChange={(e) => setWorkflowDescription(e.currentTarget.value)} />
                      </Grid.Col>
                      <Grid.Col span={{ base: 12, md: 2 }}>
                        <Button fullWidth onClick={() => void handleCreateWorkflow()} loading={busy}>
                          Create workflow
                        </Button>
                      </Grid.Col>
                    </Grid>
                  </Stack>
                </AppSurface>

                <AppSurface className="mdev-builder-modal-workspace" p={0} style={{ overflow: 'hidden', flex: 1, minHeight: 0 }}>
                  <WorkflowBuilderEditor
                    key={`builder-load-${builderLoadRevision}`}
                    initialDefinition={loadedTemplateDefinition}
              loadRevision={builderLoadRevision}
                    builderGlobals={builderGlobals}
                    onCompiledDefinitionChange={(next) => {
                      const nextDefinition = structuredClone(next);
                      updateCompiledBuilderDefinition(nextDefinition);
                      setBuilderGlobals(normalizeBuilderGlobals(nextDefinition.globals ?? null));
                      setJsonDraft(JSON.stringify(nextDefinition, null, 2));
                    }}
                    onError={setError}
                    onOpenCapabilityConfig={(capabilityKey) => {
                      openBuilderCapabilityConfig(capabilityKey, {
                        openRepo: () => {
                          setError(null);
                          syncBuilderRepoResource();
                          loadBuilderRepoContextConfig();
                          setRepoContextConfigOpen(true);
                        },
                        openInference: () => {
                          setError(null);
                          syncBuilderRepoResource();
                          openGlobalInferenceConfig();
                        },
                        openSchema: () => {
                          setError(null);
                          syncBuilderRepoResource();
                          loadBuilderChangesetSchemaConfig();
                          setChangesetSchemaConfigOpen(true);
                        },
                        openApplyChangeset: () => {
                          setError(null);
                          syncBuilderRepoResource();
                          loadBuilderApplyChangesetConfig();
                          setGlobalApplyChangesetOpen(true);
                        },
                        openGitPatchPayload: () => {
                          setError(null);
                          syncBuilderRepoResource();
                          loadBuilderGitPatchPayloadConfig();
                          setGitPatchPayloadOpen(true);
                        },
                      });
                    }}
                  />
                </AppSurface>
              </Stack>
            </Modal>
          ) : (
            <>
              {(monitorView === 'workflow_detail'
                ? (isArchivedRun ? ['impact' as WorkspaceTabKey] : mountedWorkspaceTabs)
                : ['workflows' as WorkspaceTabKey]
              ).map((renderedTab) => (
                <div
                  key={`${selectedRunId ?? 'none'}:${renderedTab}`}
                  style={{
                    display: monitorView !== 'workflow_detail' || renderedTab === (isArchivedRun ? 'impact' : activeWorkspaceTab)
                      ? undefined
                      : 'none'
                  }}
                >
                  {renderedTab === 'diff' ? (
            <Suspense fallback={<Card withBorder p="lg"><Group gap="xs"><Loader size="sm" /><Text size="sm" c="dimmed">Loading changes view…</Text></Group></Card>}>
              <DiffPanel
                runId={selectedRunId}
                repoRef={(selectedRun?.repo_ref ?? repoRef ?? '').trim()}
                state={reviewSourceControlState}
                onPersistState={persistReviewSourceControlState}
                forceViewerOpen
              />
            </Suspense>
          ) : renderedTab === 'commits' ? (
            <Suspense fallback={<Card withBorder p="lg"><Group gap="xs"><Loader size="sm" /><Text size="sm" c="dimmed">Loading commit summary…</Text></Group></Card>}>
              <CommitSummaryPanel repoRef={(selectedRun?.repo_ref ?? repoRef ?? '').trim()} />
            </Suspense>
          ) : renderedTab === 'files' ? (
            <Suspense fallback={<Card withBorder p="lg"><Group gap="xs"><Loader size="sm" /><Text size="sm" c="dimmed">Loading repository view…</Text></Group></Card>}>
              <RepoMonacoFileEditorPanel runId={selectedRun?.id ?? ''} />
            </Suspense>
          ) : renderedTab === 'impact' ? (
            <Suspense fallback={<Card withBorder p="lg"><Loader size="sm" /></Card>}>
              <ImpactPanel runId={selectedRunId} />
            </Suspense>
          ) : renderedTab === 'capabilities' ? (
            <Card withBorder>
              <GlobalCapabilitiesPanel
                workflowRunId={selectedRun?.id ?? null}
                onSapSaved={refreshRunDetails}
                repoContextArmed={!!sharedInferenceState?.repo_context_armed}
                changesetSchemaArmed={!!sharedInferenceState?.changeset_schema_armed}
                plannerArmed={Boolean(sharedPlannerFragmentState?.fragment_armed || sharedPlannerFragmentState?.planner_id)}
                onOpenInference={() => {
                  openGlobalInferenceConfig();
                }}
                onOpenRepoFragment={() => {
                  setRepoContextConfigOpen(true);
                }}
                onOpenChangesetSchema={() => {
                  setChangesetSchemaConfigOpen(true);
                }}
                onOpenPlanner={() => {
                  void openRepoSupervisorPlanner();
                }}
                onOpenApplyChangeset={() => {
                  setGlobalApplyChangesetOpen(true);
                }}
                onOpenGitPatchPayload={() => {
                  setGitPatchPayloadOpen(true);
                }}
                onOpenSharedDependencies={openSharedDependenciesFromCockpit}
                onOpenDeployQA={openDeployQAFromCockpit}
                sharedDependenciesEnabled={selectedRunSharedDependencies.enabled}
                deployQAAvailable={Boolean(selectedRunQAStage)}
              />
            </Card>
          ) : monitorView === 'workflow_list' ? (
            <Stack>
              {monitorHomeView !== 'supervisor' ? (
                <AppHeader
                  active={monitorHomeView}
                  onChange={(next) => {
                    setMonitorHomeView((current) => current === next ? current : next);
                    if (next === 'runtime') {
                      props.navigate?.('/runtime');
                    } else if (next === 'settings') {
                      props.navigate?.('/settings');
                    } else if (next === 'supervisor') {
                      props.navigate?.('/supervisors');
                    } else if (next === 'templates') {
                      props.navigate?.('/templates');
                    } else {
                      props.navigate?.('/workflows');
                    }
                  }}
                  actions={monitorHomeView === 'workflows' ? (
                    <AppHeaderAction onClick={() => void openBuilder()} loading={busy}>
                      New workflow
                    </AppHeaderAction>
                  ) : monitorHomeView === 'templates' ? (
                    <AppHeaderAction onClick={() => void openNewTemplateBuilder()} loading={busy}>
                      New template
                    </AppHeaderAction>
                  ) : undefined}
                />
              ) : null}

              {monitorHomeView === 'settings' ? (
                <ApplicationSettings />
              ) : monitorHomeView === 'runtime' ? (
                <RuntimeAdmin />
              ) : monitorHomeView === 'supervisor' ? (
                <SupervisorPanel
                  navigate={props.navigate}
                />
              ) : monitorHomeView === 'templates' ? (
                <>
                <Modal opened={templateExportOpen} onClose={() => setTemplateExportOpen(false)} title="Export templates" size="lg" centered>
                  <Stack gap="md">
                    <Group justify="space-between">
                      <Text size="sm">{templateExportSelection.length} of {templates.length} selected</Text>
                      <Group gap="xs">
                        <Button size="xs" variant="subtle" onClick={() => setTemplateExportSelection(templates.map((template) => template.id))}>Select all</Button>
                        <Button size="xs" variant="subtle" onClick={() => setTemplateExportSelection([])}>Deselect all</Button>
                      </Group>
                    </Group>
                    <ScrollArea.Autosize mah={400}>
                      <Stack gap="xs">
                        {templates.map((template) => (
                          <Checkbox
                            key={template.id}
                            label={template.name}
                            description={template.description || undefined}
                            checked={templateExportSelection.includes(template.id)}
                            onChange={(event) => setTemplateExportSelection((current) => event.currentTarget.checked ? [...current, template.id] : current.filter((id) => id !== template.id))}
                          />
                        ))}
                      </Stack>
                    </ScrollArea.Autosize>
                    {templateTransferMessage && <Alert color="red">{templateTransferMessage}</Alert>}
                    <Group justify="flex-end">
                      <Button variant="default" onClick={() => setTemplateExportOpen(false)}>Cancel</Button>
                      <Button disabled={!templateExportSelection.length} onClick={handleTemplateExport}>Download JSON</Button>
                    </Group>
                  </Stack>
                </Modal>
                <Modal opened={templateImportOpen} onClose={() => !templateTransferBusy && setTemplateImportOpen(false)} title="Import templates" size="lg" centered closeOnClickOutside={!templateTransferBusy} closeOnEscape={!templateTransferBusy}>
                  <Stack gap="md">
                    <input
                      ref={templateImportFileRef}
                      type="file"
                      accept=".json,application/json"
                      aria-label="Choose template JSON file"
                      onChange={(event) => void handleTemplateImportFile(event.currentTarget.files?.[0] ?? null)}
                    />
                    {templateImportBundle && (
                      <>
                        <Group justify="space-between">
                          <Text size="sm">{templateImportSelection.length} of {templateImportBundle.templates.length} selected</Text>
                          <Group gap="xs">
                            <Button size="xs" variant="subtle" onClick={() => setTemplateImportSelection(templateImportBundle.templates.map((_, index) => index))}>Select all</Button>
                            <Button size="xs" variant="subtle" onClick={() => setTemplateImportSelection([])}>Deselect all</Button>
                          </Group>
                        </Group>
                        <ScrollArea.Autosize mah={350}>
                          <Stack gap="xs">
                            {templateImportBundle.templates.map((template, index) => {
                              const existing = templates.some((item) => item.name === template.name);
                              const protectedTemplate = template.name === 'Default refinement workflow';
                              return (
                                <Checkbox
                                  key={index}
                                  checked={templateImportSelection.includes(index)}
                                  disabled={protectedTemplate || templateTransferBusy}
                                  onChange={(event) => setTemplateImportSelection((current) => event.currentTarget.checked ? [...current, index] : current.filter((value) => value !== index))}
                                  label={template.name}
                                  description={`${protectedTemplate ? 'Protected system template' : existing ? 'Name already exists' : 'New template'}${template.repo_ref ? ` · Repo: ${template.repo_ref}` : ''}`}
                                />
                              );
                            })}
                          </Stack>
                        </ScrollArea.Autosize>
                        <Select
                          label="When a template name already exists"
                          value={templateImportStrategy}
                          onChange={(value) => setTemplateImportStrategy((value ?? 'skip') as TemplateConflictStrategy)}
                          data={[
                            { value: 'skip', label: 'Skip existing templates' },
                            { value: 'overwrite', label: 'Overwrite existing templates' },
                            { value: 'rename', label: 'Import with a new name' }
                          ]}
                          disabled={templateTransferBusy}
                        />
                        {templateImportBundle.templates.some((template) => template.repo_ref && (/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(template.repo_ref))) && (
                          <Alert color="yellow">Some templates contain absolute repository paths. Verify these paths after import.</Alert>
                        )}
                      </>
                    )}
                    {templateTransferMessage && <Alert color="red">{templateTransferMessage}</Alert>}
                    <Group justify="flex-end">
                      <Button variant="default" disabled={templateTransferBusy} onClick={() => setTemplateImportOpen(false)}>Cancel</Button>
                      <Button loading={templateTransferBusy} disabled={!templateImportBundle || !templateImportSelection.some((index) => templateImportBundle.templates[index]?.name !== 'Default refinement workflow')} onClick={() => void handleTemplateImport()}>Import selected</Button>
                    </Group>
                  </Stack>
                </Modal>
                <AppSurface p="md">
                  <Stack gap="sm">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="xs">
                        <Title order={4}>Templates</Title>
                        <Badge variant="light" color="gray">{templates.length}</Badge>
                      </Group>
                      <Group gap="xs">
                        <Button variant="default" size="xs" onClick={openTemplateImport} disabled={templateTransferBusy}>Import</Button>
                        <Button variant="default" size="xs" onClick={openTemplateExport} disabled={templates.length === 0 || templateTransferBusy}>Export</Button>
                      </Group>
                    </Group>
                    {templateTransferMessage && !templateImportOpen && !templateExportOpen ? (
                      <Alert color="blue" withCloseButton onClose={() => setTemplateTransferMessage(null)}>{templateTransferMessage}</Alert>
                    ) : null}

                    {templates.length === 0 ? (
                      <Text size="sm" c="dimmed">No saved templates yet.</Text>
                    ) : (
                      <Table striped highlightOnHover className="mdev-responsive-table mdev-templates-table">
                        <Table.Thead>
                          <Table.Tr>
                            <Table.Th>Template</Table.Th>
                            <Table.Th>Description</Table.Th>
                            <Table.Th>Repo</Table.Th>
                            <Table.Th>Actions</Table.Th>
                          </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                          {templates.map((template) => (
                            <Table.Tr key={template.id}>
                              <Table.Td data-label="Template" data-column="primary">
                                <Text fw={700}>{template.name}</Text>
                              </Table.Td>
                              <Table.Td data-label="Description" data-column="description">
                                <Text size="sm" c="dimmed" lineClamp={2}>
                                  {template.description || 'No description provided.'}
                                </Text>
                              </Table.Td>
                              <Table.Td data-label="Repository" data-column="repository">
                                <Code>{template.repo_ref || '—'}</Code>
                              </Table.Td>
                              <Table.Td data-label="Actions" data-column="actions">
                                <Group gap="xs" wrap="wrap">
                                  <Button
                                    size="compact-xs"
                                    variant="light"
                                    onClick={() => openTemplateBuilder(template.id)}
                                  >
                                    Edit
                                  </Button>
                                  <Button
                                    size="compact-xs"
                                    variant="light"
                                    onClick={() => void createWorkflowDirectlyFromTemplate(template)}
                                    loading={busy}
                                  >
                                    New workflow
                                  </Button>
                                  <ActionIcon
                                    color="red"
                                    variant="subtle"
                                    aria-label={`Delete ${template.name}`}
                                    onClick={() => void handleDeleteTemplate(template.id)}
                                  >
                                    <IconTrash size={16} />
                                  </ActionIcon>
                                </Group>
                              </Table.Td>
                            </Table.Tr>
                          ))}
                        </Table.Tbody>
                      </Table>
                    )}
                  </Stack>
                </AppSurface>
                </>
              ) : (
                <>
                  <AppSurface p="md">
                    <Stack gap="sm">
                      <Group justify="space-between" align="center" wrap="wrap">
                        <Group gap="xs">
                          <Title order={4}>Workflow list</Title>
                          <Badge variant="light" color="gray">{runs.length}</Badge>
                        </Group>
                      </Group>
                      <Table.ScrollContainer minWidth={0} className="mdev-workflow-list-region">
                        <Table striped highlightOnHover className="mdev-workflow-table">
                        <Table.Thead>
                          <Table.Tr>
                            <Table.Th>Workflow</Table.Th>
                            <Table.Th>Status</Table.Th>
                            <Table.Th>Current step</Table.Th>
                            <Table.Th>Repo</Table.Th>
                            <Table.Th>Updated</Table.Th>
                            <Table.Th>Actions</Table.Th>
                          </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                          {runs.map((run) => (
                            <Table.Tr key={run.id}>
                              <Table.Td data-label="Workflow" data-column="workflow">
                                <Anchor href={workflowRoute(run.id)} onClick={(event) => handleWorkflowLinkClick(event, run.id)}>
                                  {run.title}
                                </Anchor>
                              </Table.Td>
                              <Table.Td data-label="Status" data-column="status"><Badge color={statusColor(run.status)}>{run.status}</Badge></Table.Td>
                              <Table.Td data-label="Current step" data-column="step"><Code>{run.current_step_id ?? '—'}</Code></Table.Td>
                              <Table.Td data-label="Repository" data-column="repository"><Code>{run.repo_ref}</Code></Table.Td>
                              <Table.Td data-label="Updated" data-column="updated">{formatTimestamp(run.updated_at)}</Table.Td>
                              <Table.Td data-label="Actions" data-column="actions">
                                <Group gap="xs" wrap="wrap">
                                  <Anchor href={workflowRoute(run.id)} onClick={(event) => handleWorkflowLinkClick(event, run.id)} size="sm">
                                    Open
                                  </Anchor>
                                  <ActionIcon color="red" variant="subtle" onClick={(e) => { e.stopPropagation(); void handleDeleteRun(run.id); }}><IconTrash size={16} /></ActionIcon>
                                </Group>
                              </Table.Td>
                            </Table.Tr>
                          ))}
                        </Table.Tbody>
                        </Table>
                      </Table.ScrollContainer>
                    </Stack>
                  </AppSurface>

                  <Card withBorder>
                    <Stack>
                      <Group justify="space-between">
                        <Title order={4}>Global summary</Title>
                        <Button variant="light" size="xs" onClick={() => void refreshRunsAndTemplates()}>Refresh summary</Button>
                      </Group>
                      {Object.keys(allWorkflowEvents).length === 0 ? (
                        <Text c="dimmed">No active workflow summaries yet.</Text>
                      ) : (
                        <Stack>
                          {runs.filter((run) => allWorkflowEvents[run.id]?.length).map((run) => {
                            const latestEvent = allWorkflowEvents[run.id][allWorkflowEvents[run.id].length - 1] ?? null;
                            return (
                              <Card key={run.id} withBorder>
                                <Group justify="space-between" align="flex-start">
                                  <Stack gap={4}>
                                    <Text fw={600}>{run.title}</Text>
                                    <Text size="sm" c="dimmed">{run.repo_ref}</Text>
                                    <Group gap="xs">
                                      <Badge color={statusColor(run.status)}>{run.status}</Badge>
                                      <Code>{run.current_step_id ?? '-'}</Code>
                                    </Group>
                                  </Stack>
                                  <Stack gap={4} align="flex-end">
                                    <Text size="xs" c="dimmed">{latestEvent ? formatTimestamp(latestEvent.created_at) : '-'}</Text>
                                    <Text size="sm">{latestEvent ? summarizeEvent(latestEvent) : 'No events'}</Text>
                                  </Stack>
                                </Group>
                              </Card>
                            );
                          })}
                        </Stack>
                      )}
                    </Stack>
                  </Card>
                </>
              )}
            </Stack>
          ) : (
            <>
              <Group className="mdev-workflow-mobile-navigation" gap="xs" grow>
                <Button size="sm" variant={workflowMobileView === 'controls' ? 'filled' : 'light'} onClick={() => setWorkflowMobileView('controls')}>Controls</Button>
                <Button size="sm" variant={workflowMobileView === 'sessions' ? 'filled' : 'light'} onClick={() => setWorkflowMobileView('sessions')}>Sessions</Button>
                <Button size="sm" variant={workflowMobileView === 'events' ? 'filled' : 'light'} onClick={() => setWorkflowMobileView('events')}>Events</Button>
              </Group>
              <Grid align="start" className="mdev-workflow-detail-grid" data-mobile-view={workflowMobileView}>
              <Grid.Col span={{ base: 12, xl: 7 }} className="mdev-workflow-detail-left-column">
                <Stack
                  ref={workflowDetailContentRef}
                  className="mdev-workflow-detail-left"
                  style={{
                    width: '100%',
                    height: workflowDetailPanelHeight ?? undefined,
                    maxHeight: workflowDetailPanelHeight ?? undefined,
                    minHeight: 0
                  }}
                >
                  <AppSurface p="md" className="mdev-workflow-operations-surface">
                    {selectedRun ? (
                      <Stack>
                        <Group className="mdev-workflow-identity" gap="sm" wrap="nowrap" align="center">
                          <Title order={4} className="mdev-workflow-identity-title">{selectedRun.title}</Title>
                          {selectedRun.repo_ref ? (
                            <Tooltip
                              position="bottom-start"
                              withArrow
                              multiline
                              withinPortal
                              label={
                                <Stack gap={4} style={{ maxWidth: 'min(460px, calc(100vw - 48px))' }}>
                                  <Text size="xs" style={{ overflowWrap: 'anywhere' }}>{selectedRun.repo_ref}</Text>
                                  <Text size="xs" c="dimmed">Click to copy</Text>
                                </Stack>
                              }
                            >
                              <button
                                type="button"
                                className="mdev-workflow-repo-path"
                                aria-label={`Copy repository path: ${selectedRun.repo_ref}`}
                                onClick={() => void navigator.clipboard.writeText(selectedRun.repo_ref)}
                              >
                                <span className="mdev-workflow-repo-path-label">{selectedRun.repo_ref}</span>
                              </button>
                            </Tooltip>
                          ) : null}
                        </Group>
                        <Stack gap="sm" className="mdev-workflow-unified-controls">
                          <div className="mdev-workflow-unified-actions">
                            <Button className="mdev-workflow-action-auto" leftSection={<IconPlayerPlay size={16} />} onClick={() => void handleStartRun()} loading={busy} disabled={!selectedRunId || !['paused', 'waiting', 'error', 'success', 'complete'].includes(selectedRun?.status ?? '') || isBackendRunLocked}>Run autonomously</Button>
                            <Button className="mdev-workflow-action-run" variant="light" onClick={() => void handleManualRunWithPatchedState()} disabled={!isInteractiveMode || !selectedRunStepId || isBackendRunLocked || hasPendingDispositionReview} loading={manualCapabilityBusy}>Run stage</Button>
                            <Button className="mdev-workflow-action-pause" variant="default" leftSection={<IconPlayerPause size={16} />} onClick={() => void handlePauseRun()} loading={pauseRequestBusy} disabled={!canRequestRunPause}>{hasPendingDispositionReview ? 'Pause outcome' : 'Pause after stage'}</Button>
                            <Button className="mdev-workflow-action-context" variant="default" onClick={() => setRunContextOpen(true)} disabled={!selectedRun}>Run context</Button>
                            <Button className="mdev-workflow-action-cancel" color="red" variant="subtle" onClick={() => void handleForceWaitRun()} disabled={!selectedRunId || selectedRun?.status !== 'running'}>Cancel run</Button>
                          </div>
                          <Box className="mdev-workflow-control-topology">
                            {selectedRunDefinition ? (
                              <WorkflowTopology
                                rail
                                selectedId={selectedRunStepId}
                                onSelect={handleStageCardClick}
                                stages={selectedRunDefinition.steps.map((step, index): WorkflowTopologyStage => {
                                  const currentIndex = selectedRunDefinition.steps.findIndex((item) => item.id === selectedRun?.current_step_id);
                                  const trail = liveExecutionTrails.filter((item) => item.stepId === step.id).sort((a, b) => b.latestCreatedAt.localeCompare(a.latestCreatedAt))[0];
                                  const runStatus = (selectedRun?.status ?? '').toLowerCase();
                                  const trailStatus = (trail?.status ?? '').toLowerCase();
                                  const runComplete = runStatus === 'complete' || runStatus === 'success' || runStatus === 'completed';
                                  const current = selectedRun?.current_step_id === step.id;
                                  const failed = trailStatus.includes('fail') || trailStatus.includes('error') || (current && (runStatus === 'error' || runStatus === 'failed'));
                                  const complete = !failed && (trailStatus.includes('complet') || trailStatus.includes('success') || (runComplete && (currentIndex < 0 || index <= currentIndex)) || (currentIndex >= 0 && index < currentIndex));
                                  const running = !complete && !failed && (trail?.isActive || (current && runStatus === 'running'));
                                  const waiting = !complete && !failed && !running && current;
                                  return {
                                    id: step.id,
                                    label: step.name,
                                    state: normalizeWorkflowTopologyState(failed ? 'failed' : complete ? 'complete' : running ? 'active' : waiting ? 'waiting' : 'future')
                                  };
                                })}
                              />
                            ) : null}
                            {selectedRunDefinition ? (
                              <Box className="mdev-workflow-progress-source" aria-hidden="true" style={{ display: 'none' }}>
                                  {selectedRunDefinition.steps.map((step, index) => {
                                    const currentIndex = selectedRunDefinition.steps.findIndex((item) => item.id === selectedRun?.current_step_id);
                                    const trail = liveExecutionTrails.filter((item) => item.stepId === step.id).sort((a, b) => b.latestCreatedAt.localeCompare(a.latestCreatedAt))[0];
                                    const runStatus = (selectedRun?.status ?? '').toLowerCase();
                                    const trailStatus = (trail?.status ?? '').toLowerCase();
                                    const isRunComplete = runStatus === 'complete' || runStatus === 'success';
                                    const isCurrent = selectedRun?.current_step_id === step.id;
                                    const isFailed = trailStatus.includes('fail') || trailStatus.includes('error') || (isCurrent && runStatus === 'error');
                                    const isCompleted = !isFailed && (trailStatus.includes('complet') || trailStatus.includes('success') || (isRunComplete && (currentIndex < 0 || index <= currentIndex)) || (currentIndex >= 0 && index < currentIndex));
                                    const isRunning = !isCompleted && !isFailed && (trail?.isActive || (isCurrent && runStatus === 'running'));
                                    const isWaiting = !isCompleted && !isFailed && !isRunning && isCurrent;
                                    const statusLabel = isFailed ? 'FAILED' : isCompleted ? 'COMPLETE' : isRunning ? 'RUNNING' : isWaiting ? 'WAITING' : 'FUTURE';
                                    const color = isFailed ? 'red' : isCompleted ? 'green' : isRunning ? 'blue' : isWaiting ? 'yellow' : 'gray';
                                    const capabilities = trail?.capabilities ?? [];
                                    const terminalCapability = capabilities.filter((capability) => !capability.isActive && capability.message.trim()).sort((a, b) => b.latestCreatedAt.localeCompare(a.latestCreatedAt))[0];
                                    const capabilityMessage = terminalCapability?.message?.trim() ?? '';
                                    const isSelected = selectedRunStepId === step.id;
                                    return (
                                      <Box key={step.id} className="mdev-workflow-progress-item" data-selected={isSelected} data-status={statusLabel.toLowerCase()}>
                                        <Box
                                          p="sm"
                                          className="mdev-workflow-progress-card"
                                          onClick={() => handleStageCardClick(step.id)}
                                          style={{
                                            minWidth: 0,
                                            borderRadius: 10,
                                            border: `1px solid var(--mantine-color-${color}-6)`,
                                            background: isFailed
                                              ? 'rgba(250,82,82,0.09)'
                                              : isRunning
                                                ? 'rgba(34,139,230,0.12)'
                                                : isCompleted
                                                  ? 'rgba(64,192,87,0.08)'
                                                  : isWaiting
                                                    ? 'rgba(250,176,5,0.08)'
                                                    : 'rgba(255,255,255,0.02)',
                                            cursor: 'pointer'
                                          }}
                                        >
                                          <Stack gap={8}>
                                            <Group justify="space-between" align="center" wrap="nowrap">
                                              <Badge color={color} variant={isRunning ? 'filled' : 'light'} size="sm" circle>
                                                {index + 1}
                                              </Badge>
                                              <Badge color={color} variant="light" size="xs">
                                                {statusLabel}
                                              </Badge>
                                            </Group>
                                            <Box>
                                              <Text fw={600} size="sm" lineClamp={2}>{step.name}</Text>
                                              <Text size="xs" c="dimmed" lineClamp={1}>{step.automation_mode}</Text>
                                            </Box>
                                            {capabilityMessage ? (
                                              <Text size="xs" c={isFailed ? 'red' : 'dimmed'} lineClamp={2} className="mdev-stage-terminal-message" title={capabilityMessage}>
                                                {capabilityMessage}
                                              </Text>
                                            ) : null}
                                            {capabilities.length > 0 ? (
                                              <Group gap={4} justify="space-between" wrap="nowrap">
                                                <Text size="xs" c="dimmed">{capabilities.filter((capability) => !capability.isActive).length}/{capabilities.length} capabilities</Text>
                                                {trail?.durationMs != null ? <Text size="xs" c="dimmed">{trail.durationMs < 1000 ? `${Math.round(trail.durationMs)} ms` : `${(trail.durationMs / 1000).toFixed(1)} s`}</Text> : null}
                                              </Group>
                                            ) : null}
                                          </Stack>
                                        </Box>
                                      </Box>
                                    );
                                  })}
                                  {Boolean(selectedRun?.current_step_id) && selectedRunDefinition.steps.findIndex((item) => item.id === selectedRun.current_step_id) < 0 ? (
                                    <Alert color="yellow" title="Current stage not in displayed definition">
                                      Current step id: {selectedRun.current_step_id}
                                    </Alert>
                                  ) : null}
                                </Box>
                            ) : (
                              <Text c="dimmed">The selected run is not linked to a loaded template.</Text>
                            )}
                          </Box>
                        </Stack>
                      </Stack>
                    ) : (
                      <Text c="dimmed">No workflow selected.</Text>
                    )}
                  </AppSurface>

                  <AppSurface p="md" className="mdev-workflow-stage-surface mdev-workflow-integrated-inputs">
                    <Stack className="mdev-stage-workspace">
                      <Grid align="stretch" className="mdev-stage-workspace-grid">
                        <Grid.Col span={{ base: 12, xl: 4 }} className="mdev-stage-inputs-column">
                          <Stack className="mdev-workflow-stage-controls">
                            {pendingDispositionReview && pendingDispositionReview.stageId === selectedWorkflowStep?.id ? (
                              <>
                                <Card withBorder>
                                <Stack gap="sm">
                                  <Alert color="yellow" title="User input required">
                                    <Text size="sm">
                                      {pendingDispositionReview.message || 'Choose how the workflow should continue.'}
                                    </Text>
                                  </Alert>
                                  <Group justify="space-between" align="center" wrap="nowrap">
                                    <Group gap="xs" wrap="nowrap">
                                      {pendingDispositionReview.availableDispositions
                                        .filter((disposition) => normalizeCheckpointDisposition(disposition) !== 'select_stage')
                                        .map((disposition) => {
                                          const normalizedDisposition = normalizeCheckpointDisposition(disposition);
                                          return (
                                            <Button
                                              key={normalizedDisposition}
                                              variant={normalizedDisposition === 'continue_auto' ? 'filled' : 'light'}
                                              color={checkpointDispositionColor(normalizedDisposition)}
                                              loading={manualCapabilityBusy}
                                              disabled={busy || manualCapabilityBusy}
                                              onClick={() => void handleDispositionReview(normalizedDisposition)}
                                            >
                                              {checkpointDispositionLabel(normalizedDisposition)}
                                            </Button>
                                          );
                                        })}
                                    </Group>
                                    {pendingDispositionReview.availableDispositions.some(
                                      (disposition) => normalizeCheckpointDisposition(disposition) === 'select_stage'
                                    ) ? (
                                      <Select
                                        size="xs"
                                        placeholder="Select stage"
                                        data={(selectedRun?.definition?.steps ?? []).map((step, index) => ({
                                          value: step.id,
                                          label: `${index + 1}. ${step.name || step.id}`
                                        }))}
                                        disabled={busy || manualCapabilityBusy}
                                        onChange={(stepId) => {
                                          if (stepId) void handleDispositionReview('select_stage', stepId);
                                        }}
                                        w={165}
                                      />
                                    ) : null}
                                  </Group>
                                </Stack>
                              </Card>
                              {selectedWorkflowStep?.step_type === 'qa' ? (
                                <DeployQARuntime
                                  runId={selectedRunId}
                                  step={selectedWorkflowStep}
                                  disabled={isBackendRunLocked}
                                />
                              ) : null}
                            </>
                            ) : !inferenceRequiredForSelectedStep || !inferenceRequiresConnection || inferenceReady ? (
                              <>
                                {selectedWorkflowStep?.step_type === 'sap_import' ? (
                                  <SapImportStageControlsPanel
                                    status={sapImportStatus}
                                    packageName={sapImportPackageName}
                                    includeSubpackages={sapImportIncludeSubpackages}
                                    includeXmlArtifacts={sapImportIncludeXmlArtifacts}
                                    searchBusy={sapImportSearchBusy || sapImportApplyBusy}
                                    checkedCount={sapImportCheckedUris.size}
                                    onLoad={() => void handleSapImportSearch()}
                                    onApplySelection={() => void applySapImportSelection()}
                                    onPackageNameChange={(value) => {
                                      setSapImportPackageName(value);
                                      patchSelectedStepDescriptorField('config.sap_import.package_name', value);
                                    }}
                                    onIncludeSubpackagesChange={(value) => {
                                      setSapImportIncludeSubpackages(value);
                                      patchSelectedStepDescriptorField('config.sap_import.include_subpackages', value);
                                    }}
                                    onIncludeXmlArtifactsChange={(value) => {
                                      setSapImportIncludeXmlArtifacts(value);
                                      patchSelectedStepDescriptorField('config.sap_import.include_xml_artifacts', value);
                                    }}
                                  />
                                ) : selectedWorkflowStep?.step_type === 'sap_export' ? (
                                  <SapExportStageInputsPanel
                                    selectedWorkflowStep={selectedWorkflowStep ?? null}
                                    runId={selectedRunId}
                                    onPatchSelectedStepConfig={patchSelectedStepDescriptorField}
                                  />
                                ) : (
                                  <BackendDrivenStageInputsPanel
                                    descriptor={selectedStageDescriptor}
                                    selectedWorkflowStep={selectedWorkflowStep ?? null}
                                    selectedRunId={selectedRunId}
                                    runtimeInferenceSettings={(
                                      (selectedRun?.context?.workflow_engine as Record<string, unknown> | undefined)
                                        ?.stage_inference_settings as Record<string, Record<string, unknown>> | undefined
                                    )?.[selectedWorkflowStep?.id ?? '']}
                                    onSaveInferenceSettings={saveSelectedStageInferenceSettings}
                                    onOpenDeployQA={() => setDeployQAOpen(true)}
                                    repoFragmentSummary={repoFragmentSummary}
                                    stageApplyError={stageApplyError}
                                    stageCompileError={stageCompileError}
                                    stageCompileCommandsText={stageCompileCommandsText}
                                    stageUserInput={stageUserInput}
                                    onStageUserInputDraftChange={setStageUserInputDraft}
                                    inferenceConnectionStatus={inferenceConnectionStatus}
                                    inferenceTransport={inferenceTransport}
                                    sharedInferenceState={sharedInferenceState}
                                    sharedPlannerFragmentState={sharedPlannerFragmentState}
                                    plannerFeatureLabel={selectedPlannerFeatureLabel}
                  plannerAvailableForRepo={Boolean((selectedRun?.repo_ref ?? repoRef ?? '').trim())}
                                    stageIncludeRepoContext={stageIncludeRepoContext}
                                    stageIncludeChangesetSchema={stageIncludeChangesetSchema}
                                    disabled={isBackendRunLocked}
                                    onToggleSharedRepoContext={onToggleSharedRepoContext}
                                    onToggleSharedChangesetSchema={onToggleSharedChangesetSchema}
                                    onOpenPlanner={openRepoSupervisorPlanner}
                                    onPatchSelectedStepConfig={patchSelectedStepDescriptorField}
                                    onOpenInferenceConfig={openGlobalInferenceConfig}
                                    onOpenRepoConfig={() => setRepoContextConfigOpen(true)}
                                    onOpenSchemaConfig={() => setChangesetSchemaConfigOpen(true)}
                                    onOpenApplyErrorConfig={() => setApplyErrorConfigOpen(true)}
                                    onOpenCompileErrorConfig={() => setCompileErrorConfigOpen(true)}
                                    onOpenChanges={() => setActiveWorkspaceTab('diff')}
                                  />
                                )}

                              </>
                            ) : null}
                          </Stack>
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xl: 8 }} className="mdev-stage-history-column mdev-workflow-session-panel" style={{ display: 'flex' }}>
                          <Box className="mdev-stage-history-content" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
                            {showStageStream ? <StageStreamPanel renderStageStreamPanel={renderStageStreamPanel} /> : null}
                          </Box>
                        </Grid.Col>
                      </Grid>


                      {manualCapabilityStatus ? <Alert color={manualCapabilityStatus.toLowerCase().includes('error') ? 'red' : 'blue'}>{manualCapabilityStatus}</Alert> : null}
                    </Stack>
                  </AppSurface>
                  </Stack>
                </Grid.Col>

                <Grid.Col
                  span={{ base: 12, xl: 5 }}
                  className="mdev-workflow-events-panel"
                  style={{
                    height: workflowDetailPanelHeight ?? undefined,
                    minHeight: workflowDetailPanelHeight === null ? 0 : 240,
                    maxHeight: workflowDetailPanelHeight ?? undefined,
                    display: 'flex',
                    flexDirection: 'column',
                    alignSelf: 'start',
                    overflow: 'hidden',
                    minWidth: 0
                  }}
                >
                  <AppSurface
                    style={{
                      height: '100%',
                      width: '100%',
                      minHeight: 0,
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column'
                    }}
                  >
                    <Stack h="100%" gap="sm" style={{ minHeight: 0, flex: 1 }}>
                      <Box className="mdev-workflow-events-header mdev-replay-toolbar" style={{ flexShrink: 0 }}>
                        <Group gap="xs" wrap="wrap" className="mdev-replay-toolbar-title">
                          <Title order={5}>Event replay</Title>
                          <Badge color={eventStreamStatus.color} variant="light" size="sm">{eventStreamStatus.label}</Badge>
                        </Group>
                        <Group gap="xs" wrap="wrap" className="mdev-replay-toolbar-actions">
                          <Text size="xs" c="dimmed">Events</Text>
                          <Select
                            aria-label="Event window"
                            value={String(eventWindow)}
                            onChange={(value) => {
                              const next = Number(value);
                              if (Number.isFinite(next) && next > 0) setEventWindow(next);
                            }}
                            data={['20', '50', '100', '200']}
                            allowDeselect={false}
                            size="xs"
                            w={76}
                          />
                          <Tooltip label="Refresh workflow events">
                            <ActionIcon
                              aria-label="Refresh workflow events"
                              size="lg"
                              variant="light"
                              onClick={() => {
                                if (!selectedRunId) return;
                                void Promise.all([
                                  hydrateWorkflowEventsFromHistory(selectedRunId, eventWindow),
                                  hydrateRuntimeProjection(selectedRunId, eventWindow)
                                ]);
                              }}
                            >
                              <IconRefresh size={16} />
                            </ActionIcon>
                          </Tooltip>
                        </Group>
                      </Box>
                      <ScrollArea
                        type="auto"
                        offsetScrollbars
                        className="mdev-workflow-events-scroll"
                        style={{ flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
                      >
                        {liveExecutionTrails.length > 0 ? (
                          <Stack gap="xs" px="sm">
                            {liveExecutionTrails.map((trail, index) => {
                            const trailExpanded = isLiveExecutionExpanded(trail);
                            return (
                              <Box
                                key={trail.key}
                                p="sm"
                                className="mdev-workflow-event-card mdev-replay-stage"
                                data-replay-tone={executionPresentation(trail.status).tone}
                                style={{
                                  border: '1px solid var(--mantine-color-default-border)',
                                  borderLeft: `3px solid var(--mantine-color-${executionPresentation(trail.status).tone}-5)`,
                                  borderRadius: 8,
                                  background: 'var(--mantine-color-body)'
                                }}
                              >
                                <Group justify="space-between" align="center" wrap="wrap" className="mdev-live-execution-header mdev-replay-stage-header">
                                  <Group gap="xs" wrap="wrap" className="mdev-live-execution-identity" style={{ flex: '1 1 180px', minWidth: 0 }}>
                                    <Text fw={650} size="sm" className="mdev-replay-stage-title">
                                      {trail.stepId === '__ungrouped__'
                                        ? 'Workflow'
                                        : trail.stepId.replace(/-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())}
                                    </Text>
                                    <Badge color={executionPresentation(trail.status).tone} variant="filled" size="sm">
                                      {executionPresentation(trail.status).label}
                                    </Badge>
                                    <Text size="xs" c="dimmed">{trail.capabilities.length} capabilities</Text>
                                  </Group>
                                  <Group gap="sm" align="center" wrap="wrap" className="mdev-live-execution-meta">
                                    <Group gap="xs" wrap="wrap" className="mdev-live-execution-time">
                                      <Text size="xs" c="dimmed" className="mdev-replay-stage-time">{formatTimestamp(trail.latestCreatedAt)}</Text>
                                      {trail.durationMs !== null ? (
                                        <Text size="xs" c="dimmed">{formatDurationMs(trail.durationMs, null, null)}</Text>
                                      ) : null}
                                    </Group>
                                    <Tooltip label={trailExpanded ? 'Collapse stage' : 'Expand stage'}>
                                      <ActionIcon
                                        size="lg"
                                        variant="subtle"
                                        aria-label={trailExpanded ? 'Collapse stage' : 'Expand stage'}
                                        aria-expanded={trailExpanded}
                                        onClick={() => {
                                          toggleLiveExecutionExpanded(trail);
                                          if (!trailExpanded) void ensureLiveExecutionChainLoaded(trail);
                                        }}
                                      >
                                        {trailExpanded ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                                      </ActionIcon>
                                    </Tooltip>
                                  </Group>
                                </Group>
                                {trailExpanded ? (
                                  <Stack gap="xs" mt="sm">
                                    <Divider my={2} />

                                    {(() => {
                                      const capabilityCards = trail.capabilities;
                                      if (capabilityCards.length === 0) {
                                        return <Text size="sm" c="dimmed">No capability events in runtime store.</Text>;
                                      }
                                      return capabilityCards.map((capability) => {
                                        const eventExpanded = expandedLiveEventIds.has(capability.key);
                                        return (
                                          <Box
                                            key={capability.key}
                                            p="sm"
                                            className="mdev-workflow-event-card mdev-workflow-event-details mdev-replay-capability"
                                            data-replay-tone={executionPresentation(capability.status).tone}
                                            data-replay-running={capability.isActive && executionPresentation(capability.status).status === 'running' ? 'true' : 'false'}
                                            style={{
                                              position: 'relative',
                                              border: '1px solid var(--mantine-color-default-border)',
                                              borderRadius: 6,
                                              background: 'var(--mantine-color-default-hover)'
                                            }}
                                          >
                                            <Box style={{ position: 'absolute', insetInlineStart: 0, top: 0, bottom: 0, width: 2, background: `var(--mantine-color-${executionPresentation(capability.status).tone}-5)` }} />
                                            <Group justify="space-between" align="flex-start" wrap="wrap" className="mdev-live-capability-header" style={{ position: 'relative', zIndex: 1 }}>
                                              <Group align="flex-start" justify="space-between" wrap="wrap" className="mdev-live-capability-content" style={{ flex: '1 1 100%', minWidth: 0 }}>
                                                <Stack gap={4} className="mdev-live-capability-summary">
                                                  <Group gap="xs" wrap="wrap" className="mdev-live-capability-badges">
                                                    <Text size="sm" fw={600}>{capability.name}</Text>
                                                    <Badge color={executionPresentation(capability.status).tone} variant="filled" size="sm">{executionPresentation(capability.status).label}</Badge>
                                                    <Text size="xs" c="dimmed">{capability.eventCount} events</Text>
                                                  </Group>
                                                  <Text size="sm" className="mdev-live-capability-message">{capability.message}</Text>
                                                </Stack>
                                                <Group gap="xs" wrap="wrap" className="mdev-live-capability-time" style={{ minWidth: 0, flex: '0 1 auto', maxWidth: '100%' }}>
                                                  <Text size="xs" c="dimmed">{capability.startedAtText}</Text>
                                                  <Text size="xs" c="dimmed">{capability.isActive ? formatDuration(capability.startedAtRaw ?? capability.latestCreatedAt, new Date(liveNow).toISOString()) : capability.durationText}</Text>
                                                </Group>
                                              </Group>
                                              <Tooltip label={eventExpanded ? 'Collapse capability' : 'Expand capability'}>
                                                <ActionIcon
                                                  size="lg"
                                                  variant="subtle"
                                                  className="mdev-live-capability-action"
                                                  aria-label={eventExpanded ? 'Collapse capability' : 'Expand capability'}
                                                  aria-expanded={eventExpanded}
                                                  onClick={() => toggleLiveEventExpanded(capability.key)}
                                                >
                                                  {eventExpanded ? <IconChevronDown size={17} /> : <IconChevronRight size={17} />}
                                                </ActionIcon>
                                              </Tooltip>
                                            </Group>
                                            {eventExpanded ? (
                                              <Box className="mdev-replay-capability-details" mt="sm" pt="sm">
                                                <Text size="xs" fw={600} c="dimmed" mb="xs">Capability details</Text>
                                                <ScrollArea type="auto" offsetScrollbars>
                                                  <Code block>{JSON.stringify(capabilityIoPayload(capability), null, 2)}</Code>
                                                </ScrollArea>
                                              </Box>
                                            ) : null}
                                          </Box>
                                        );
                                      });
                                    })()}
                                  </Stack>
                                ) : null}
                              </Box>
                            );
                            })}
                          </Stack>
                        ) : null}
                        {liveExecutionTrails.length === 0 ? (
                          <Text c="dimmed" size="sm" ta="center" py="xl">No workflow events yet.</Text>
                        ) : null}
                      </ScrollArea>
                    </Stack>
                  </AppSurface>
                </Grid.Col>
              </Grid>
            </>
                  )}
                </div>
              ))}
            </>
          )}
          </Stack>

        <Modal
          opened={repoContextConfigOpen}
          onClose={() => setRepoContextConfigOpen(false)}
          title="Context exporter"
          size="min(1600px, calc(100vw - 16px))"
          centered
          padding="md"
          zIndex={300}
          withCloseButton
          classNames={{ body: 'mdev-context-export-body' }}
          styles={{
            body: { paddingTop: 0, height: 'calc(100dvh - 140px)' },
            content: { background: 'var(--mantine-color-body)', maxHeight: 'calc(100dvh - 16px)' }
          }}
        >
          {repoContextConfigOpen && <ContextExporter
            key={`${view}:${selectedRun?.id ?? ''}:${selectedRunStepId ?? ''}`}
            runId={view !== 'builder' ? selectedRun?.id ?? null : null}
            stepId={view !== 'builder' ? selectedRunStepId : null}
            initialSelection={(() => {
              const engine = (selectedRun?.context?.workflow_engine ?? {}) as Record<string, unknown>;
              const globals = (engine.global_state ?? {}) as Record<string, unknown>;
              const capabilities = (globals.capabilities ?? {}) as Record<string, unknown>;
              const exporter = (capabilities.context_export ?? {}) as Record<string, unknown>;
              const selections = (exporter.provider_selections ?? {}) as Record<string, unknown>;
              const stage = (selections[selectedRunStepId ?? ''] ?? {}) as Record<string, unknown>;
              return stage.sap;
            })()}
            gitRef={stageRepoContextGitRef}
            disabled={view !== 'builder' && isBackendRunLocked}
            Browser={SapImportObjectBrowserPanel}
            onCancel={() => setRepoContextConfigOpen(false)}
            onSave={handleSaveBuilderRepoContext}
          >
          <Group className="mdev-context-export-layout" h="100%" align="stretch" wrap="nowrap" gap="lg">
            <ScrollArea className="mdev-context-export-settings" style={{ flex: '0 0 430px', minWidth: 0 }} offsetScrollbars>
              <Stack gap="md" pr="sm" style={{ minWidth: 0 }}>
                <TextInput label="Git ref" value={stageRepoContextGitRef} onChange={(event) => setStageRepoContextGitRef(event.currentTarget.value)} placeholder="WORKTREE" />
                <SimpleGrid className="mdev-context-export-options" cols={{ base: 1, sm: 2 }}>
                  <Switch label="Skip binary" checked={stageRepoContextSkipBinary} onChange={(event) => setStageRepoContextSkipBinary(event.currentTarget.checked)} />
                  <Switch label="Skip .gitignore" checked={stageRepoContextSkipGitignore} onChange={(event) => setStageRepoContextSkipGitignore(event.currentTarget.checked)} />
                  <Switch label="Include staged diff" checked={stageRepoContextIncludeStagedDiff} onChange={(event) => setStageRepoContextIncludeStagedDiff(event.currentTarget.checked)} />
                  <Switch label="Include unstaged diff" checked={stageRepoContextIncludeUnstagedDiff} onChange={(event) => setStageRepoContextIncludeUnstagedDiff(event.currentTarget.checked)} />
                </SimpleGrid>
                <Switch label="Inline repo context in prompt instead of uploading attachment" checked={stageRepoContextInlinePrompt} onChange={(event) => setStageRepoContextInlinePrompt(event.currentTarget.checked)} />
                <Group className="mdev-context-export-actions" gap="xs" wrap="wrap">
                  <Button
                    size="xs"
                    variant="light"
                    onClick={() => {
                      const activeRepoRef = (view === 'builder' ? repoRef : (selectedRun?.repo_ref ?? repoRef)).trim();
                      if (activeRepoRef) void loadRepoTreeForActiveRef('', true);
                    }}
                    disabled={!(view === 'builder' ? repoRef : (selectedRun?.repo_ref ?? repoRef)).trim()}
                  >
                    Refresh tree
                  </Button>
                  <Button
                    size="xs"
                    variant="light"
                    onClick={() => {
                      setSelectedRepoPaths([]);
                      setSelectedRepoDirs(new Set());
                    }}
                  >
                    Clear selection
                  </Button>
                </Group>
                <Group gap="xs">
                  <Text size="sm">Directories: <Code>{selectedRepoDirs.size}</Code></Text>
                  <Text size="sm">Files: <Code>{selectedRepoPaths.length}</Code></Text>
                </Group>
                {treeError ? <Alert color="red">{treeError}</Alert> : null}
                {treeRootData ? <Text size="sm" c="dimmed">Refreshed {treeRootData.refreshed_at}</Text> : null}
                <Textarea label="Include directories" minRows={6} value={Array.from(selectedRepoDirs).sort().join('\n')} onChange={(event) => {
                  setSelectedRepoDirs(new Set(event.currentTarget.value.split('\n').map((item) => item.trim()).filter(Boolean)));
                }} placeholder={"api/src\nweb/src"} />
                <Textarea label="Include files" minRows={6} value={selectedRepoPaths.join('\n')} onChange={(event) => {
                  setSelectedRepoPaths(Array.from(new Set(event.currentTarget.value.split('\n').map((item) => item.trim()).filter(Boolean))).sort());
                }} placeholder={"README.md\nCargo.toml"} />
                <Textarea label="Exclude directories" minRows={6} value={stageRepoContextExcludeDirectoriesText} onChange={(event) => setStageRepoContextExcludeDirectoriesText(event.currentTarget.value)} placeholder={"generated\nfixtures"} />
                <Textarea label="Exclude files" minRows={6} value={stageRepoContextExcludeFilesText} onChange={(event) => setStageRepoContextExcludeFilesText(event.currentTarget.value)} placeholder={"api/Cargo.lock\nweb/package-lock.json"} />
                <Textarea label="Exclude regex" minRows={5} value={stageRepoContextExcludeRegexText} onChange={(event) => setStageRepoContextExcludeRegexText(event.currentTarget.value)} placeholder={"^generated/\n\\.snapshot$"} />
                <Textarea label="Include override regex" minRows={4} value={stageRepoContextIncludeOverrideRegexText} onChange={(event) => setStageRepoContextIncludeOverrideRegexText(event.currentTarget.value)} placeholder={"^api/Cargo\\.lock$"} />

              </Stack>
            </ScrollArea>
            <Stack className="mdev-context-export-tree-panel" gap="sm" style={{ flex: 1, minWidth: 0 }}>
              <Group justify="space-between" wrap="wrap" gap="xs">
                <Group gap="xs" wrap="wrap">
                  <Badge color="green" variant="light">Included</Badge>
                  <Badge color="red" variant="light">Excluded</Badge>
                  <Badge color="gray" variant="outline">Not selected</Badge>
                </Group>
                <Text size="sm" c="dimmed">Repository tree</Text>
              </Group>
              {treeBusy && !treeRootData ? (
                <Group><Loader size="sm" /><Text size="sm">Scanning repository…</Text></Group>
              ) : (
                <ContextExportTree
                  entries={(treeRootData?.entries ?? []).filter(entry => { const path = entry.path.replace(/\\/g, '/').replace(/^\.\//, ''); return path !== 'sap_adt' && !path.startsWith('sap_adt/'); })}
                  includeDirectories={Array.from(selectedRepoDirs)}
                  includeFiles={selectedRepoPaths}
                  excludeDirectories={stageRepoContextExcludeDirectoriesText.split('\n').map((item) => item.trim()).filter(Boolean)}
                  excludeFiles={stageRepoContextExcludeFilesText.split('\n').map((item) => item.trim()).filter(Boolean)}
                  excludeRegex={stageRepoContextExcludeRegexText.split('\n').map((item) => item.trim()).filter(Boolean)}
                  includeOverrideRegex={stageRepoContextIncludeOverrideRegexText.split('\n').map((item) => item.trim()).filter(Boolean)}
                  onToggleDirectory={toggleContextExportDirectoryPath}
                  onToggleFile={toggleFile}
                />
              )}
            </Stack>
          </Group>
          </ContextExporter>}
        </Modal>

        <PlannerModal
          opened={Boolean(overlayPlanner)}
          repoRef={overlayPlanner?.rootRepoPath ?? ''}
          onClose={() => setOverlayPlanner(null)}
          onSaved={() => props.navigate?.('/flight-deck')}
          onError={setError}
          onWorkflowRunCreated={(workflowRunId) => void openWorkflow(workflowRunId)}
        />

        <PlannerModal
          opened={plannerFragmentConfigOpen}
          repoRef={(selectedRun?.repo_ref ?? repoRef ?? '').trim()}
          selectedPlannerId={selectedPlannerWorkspaceId}
          selectedFeatureId={selectedPlannerFeatureId}
          selectionMode
          onClose={() => setPlannerFragmentConfigOpen(false)}
          onError={setError}
          onWorkflowRunCreated={(workflowRunId) => void openWorkflow(workflowRunId)}
          onSelectFeature={(selection) => void savePlannerFragmentSelection(selection)}
        />

        <Modal
          opened={globalInferenceConfigOpen}
          onClose={() => setGlobalInferenceConfigOpen(false)}
          title="Inference connector"
          size="min(1600px, calc(100vw - 64px))"
          centered
          padding="md"
          zIndex={300}
          withCloseButton
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 140px)' },
            content: { background: 'var(--mantine-color-body)', maxHeight: 'calc(100vh - 32px)' }
          }}
        >
          {workflowBuilderCatalog ? (
            <InferenceSessionsPanel
              opened={globalInferenceConfigOpen}
              globals={currentInferencePanelGlobals()}
              value={(((currentInferencePanelGlobals()?.capabilities as Record<string, unknown> | undefined)?.inference as Record<string, unknown> | undefined) ?? {})}
              stageTypes={Array.from(new Set(
                (currentInferencePanelDefinition()?.steps ?? [])
                  .filter((step) => (workflowBuilderCatalog.stage_capabilities?.[step.step_type] ?? []).includes('inference'))
                  .map((step) => step.step_type)
              )).sort()}
              repoRef={(selectedRun?.repo_ref ?? repoRef ?? '').trim()}
              runId={selectedRun?.id ?? null}
              busy={inferenceBusy}
              status={inferenceStatus}
              onCancel={() => setGlobalInferenceConfigOpen(false)}
              onSave={handleSaveInferenceSessionsPanel}
            />
          ) : (
            <Text size="sm" c="dimmed">Inference stage capabilities are unavailable. The connector cannot be edited until the workflow catalog loads.</Text>
          )}
        </Modal>

        <Modal
          opened={changesetSchemaConfigOpen}
          onClose={() => setChangesetSchemaConfigOpen(false)}
          title="Workflow changeset schema"
          size="min(1600px, calc(100vw - 64px))"
          centered
          padding="md"
          zIndex={300}
          withCloseButton
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 140px)' },
            content: { background: 'var(--mantine-color-body)', maxHeight: 'calc(100vh - 32px)' }
          }}
        >
          <Stack h="100%" gap="md">
            <Group justify="space-between">
              <Text size="sm" c="dimmed">Patch the workflow-global changeset schema capability state.</Text>
              <Button size="xs" variant="light" loading={changesetSchemaBusy} onClick={() => void loadCanonicalChangesetSchema(true)}>
                Reload from API
              </Button>
            </Group>
            <Textarea
              label="Changeset schema guidance"
              value={stageChangesetSchemaText}
              onChange={(e) => setStageChangesetSchemaText(e.currentTarget.value)}
              placeholder="Canonical backend changeset schema will populate here by default; you can override it."
              autosize={false}
              styles={{ root: { flex: 1 }, wrapper: { flex: 1 }, input: { height: '100%', minHeight: 'calc(100vh - 280px)' } }}
            />
            <Group justify="flex-end">
              <Button size="xs" variant="default" onClick={() => setChangesetSchemaConfigOpen(false)}>Cancel</Button>
              <Button size="xs" onClick={() => void handleSaveGlobalChangesetSchema()} loading={busy}>Save</Button>
            </Group>
          </Stack>
        </Modal>

        <Modal
          opened={gitPatchPayloadOpen}
          onClose={() => setGitPatchPayloadOpen(false)}
          title="Generate/apply git patch payload"
          size="min(1600px, calc(100vw - 64px))"
          centered
          padding="md"
          zIndex={300}
          withCloseButton
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 140px)' },
            content: { background: 'var(--mantine-color-body)', maxHeight: 'calc(100vh - 32px)' }
          }}
        >
          <Stack h="100%" gap="md">
            <Text size="sm" c="dimmed">Generate a portable git patch payload from this repo, or apply one generated from another repo.</Text>
            <Select
              label="Mode"
              value={gitPatchPayloadMode}
              onChange={(value) => {
                setGitPatchPayloadMode(value === 'apply' ? 'apply' : 'generate');
                setGitPatchPayloadStatus(null);
              }}
              data={[
                { label: 'Generate payload', value: 'generate' },
                { label: 'Apply payload', value: 'apply' }
              ]}
            />
            <Select
              label="Scope"
              value={gitPatchPayloadScope}
              onChange={(value) => setGitPatchPayloadScope(value === 'staged' || value === 'unstaged' ? value : 'both')}
              data={[
                { label: 'Staged', value: 'staged' },
                { label: 'Unstaged', value: 'unstaged' },
                { label: 'Both', value: 'both' }
              ]}
            />
            <Box style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              {gitPatchPayloadMode === 'generate' ? (
                <Textarea
                  label="Generated payload"
                  value={gitPatchPayloadText}
                  onChange={(event) => setGitPatchPayloadText(event.currentTarget.value)}
                  autosize={false}
                  styles={{ root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }, wrapper: { flex: 1, minHeight: 0, display: 'flex' }, input: { height: '100%', minHeight: 0, fontFamily: 'monospace', overflowY: 'auto', resize: 'none' } }}
                />
              ) : (
                <Stack h="100%" gap="xs" style={{ minHeight: 0 }}>
                  <Textarea
                    label="Payload to apply"
                    value={gitPatchPayloadText}
                    onChange={(event) => setGitPatchPayloadText(event.currentTarget.value)}
                    autosize={false}
                    styles={{ root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }, wrapper: { flex: 1, minHeight: 0, display: 'flex' }, input: { height: '100%', minHeight: 0, fontFamily: 'monospace', overflowY: 'auto', resize: 'none' } }}
                  />
                  <Checkbox
                    label="Reverse apply"
                    checked={gitPatchPayloadReverse}
                    onChange={(event) => setGitPatchPayloadReverse(event.currentTarget.checked)}
                  />
                </Stack>
              )}
            </Box>
            {gitPatchPayloadStatus ? <Alert color={gitPatchPayloadStatus.toLowerCase().includes('error') ? 'red' : 'blue'}>{gitPatchPayloadStatus}</Alert> : null}
            <Group justify="space-between">
              <Group gap="xs">
                {gitPatchPayloadText.trim() ? (
                  <Button size="xs" variant="default" onClick={() => void navigator.clipboard.writeText(gitPatchPayloadText)}>Copy payload</Button>
                ) : null}
              </Group>
              <Group gap="xs">
                <Button size="xs" variant="default" onClick={() => setGitPatchPayloadOpen(false)}>Close</Button>
                <Button size="xs" onClick={() => void handleRunGitPatchPayload()} loading={gitPatchPayloadBusy}>
                  {gitPatchPayloadMode === 'apply' ? 'Apply payload' : 'Generate payload'}
                </Button>
              </Group>
            </Group>
          </Stack>
        </Modal>

        <Modal
          opened={globalApplyChangesetOpen}
          onClose={() => setGlobalApplyChangesetOpen(false)}
          title="Manually apply changeset"
          size="min(1800px, calc(100vw - 32px))"
          centered
          padding="md"
          zIndex={300}
          withCloseButton
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 120px)' },
            content: { background: 'var(--mantine-color-body)', maxHeight: 'calc(100vh - 16px)' }
          }}
        >
          <Stack h="100%" gap="md">
            <Group justify="space-between" align="center">
              <Text size="sm" c="dimmed">Paste a changeset, apply it, then use the same box to review the result/error.</Text>
              <Group gap="xs">
                <Button size="xs" variant="default" onClick={() => setGlobalApplyChangesetPanelMode(globalApplyChangesetPanelMode === 'input' ? 'output' : 'input')} disabled={!globalApplyChangesetResult && globalApplyChangesetPanelMode === 'input'}>
                  {globalApplyChangesetPanelMode === 'input' ? 'Show output' : 'Show input'}
                </Button>
                <Button size="xs" variant="default" onClick={newGlobalChangeset}>Clear / new</Button>
                <Button size="xs" variant="light" onClick={() => void copyTextToClipboard(visibleGlobalChangesetPanelText(), 'Visible text')} disabled={!visibleGlobalChangesetPanelText().trim()}>Copy visible</Button>
                <Button size="xs" variant="light" onClick={() => void copyTextToClipboard(globalApplyChangesetText, 'Last changeset')} disabled={!globalApplyChangesetText.trim()}>Copy changeset</Button>
                <Button size="xs" variant="light" onClick={() => void refreshChangesetHistory()} loading={globalApplyChangesetHistoryBusy}>Refresh log</Button>
              </Group>
            </Group>

            {manualCapabilityStatus ? <Alert color={manualCapabilityStatus.toLowerCase().includes('error') || manualCapabilityStatus.toLowerCase().includes('failed') ? 'red' : 'blue'} variant="light">{manualCapabilityStatus}</Alert> : null}

            <Grid gutter="md" style={{ flex: 1, minHeight: 0, height: 'calc(100vh - 230px)', overflow: 'hidden' }}>
              <Grid.Col span={8} style={{ minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
                <Stack gap="xs" style={{ flex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
                  <Group justify="space-between" align="center">
                    <Text fw={600} size="sm">{globalApplyChangesetPanelMode === 'input' ? 'Changeset payload' : 'Apply result'}</Text>
                    <Badge variant="light">{globalApplyChangesetPanelMode === 'input' ? 'input' : 'output'}</Badge>
                  </Group>

                  {globalApplyChangesetPanelMode === 'input' ? (
                    <Box style={{ flex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
                      <Textarea
                        value={globalApplyChangesetText}
                        onChange={(e) => setGlobalApplyChangesetText(e.currentTarget.value)}
                        placeholder="Paste a version 1 changeset JSON payload."
                        autosize={false}
                        style={{ flex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}
                        styles={{ root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }, wrapper: { flex: 1, minHeight: 0, display: 'flex' }, input: { height: 'calc(100vh - 360px)', minHeight: 360, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace', overflowY: 'auto', resize: 'none' } }}
                      />
                    </Box>
                  ) : (
                    <Box
                      component="pre"
                      p="sm"
                      style={{
                        flex: 1,
                        minHeight: 0,
                        height: '100%',
                        margin: 0,
                        overflow: 'auto',
                        border: '1px solid var(--mantine-color-dark-4)',
                        borderRadius: 12,
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                        fontSize: 12,
                        lineHeight: 1.45,
                        background: 'rgba(0,0,0,0.20)'
                      }}
                    >
                      {manualCapabilityResponse || globalApplyResultText() || 'Apply output and errors will appear here.'}
                    </Box>
                  )}

                  <Group justify="flex-end" style={{ flex: '0 0 auto' }}>
                    <Button size="xs" variant="default" onClick={() => setGlobalApplyChangesetOpen(false)}>Close</Button>
                    <Button size="xs" variant="default" onClick={() => setGlobalApplyChangesetPanelMode(globalApplyChangesetPanelMode === 'input' ? 'output' : 'input')} disabled={!globalApplyChangesetResult && globalApplyChangesetPanelMode === 'input'}>
                      {globalApplyChangesetPanelMode === 'input' ? 'Output' : 'Input'}
                    </Button>
                    <Button size="xs" variant="light" onClick={() => void handleSaveGlobalApplyChangeset()} loading={busy} disabled={globalApplyChangesetPanelMode !== 'input'}>Save draft</Button>
                    <Button size="xs" onClick={() => void handleApplyGlobalChangeset()} loading={manualCapabilityBusy} disabled={!globalApplyChangesetText.trim() || globalApplyChangesetPanelMode !== 'input'}>Apply changeset</Button>
                  </Group>
                </Stack>
              </Grid.Col>

              <Grid.Col span={4} style={{ minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
                <Stack gap="xs" style={{ flex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
                  <Group justify="space-between" align="center">
                    <Text fw={600} size="sm">Changeset log</Text>
                    <Badge variant="light">{globalApplyChangesetHistory.length}</Badge>
                  </Group>
                  <ScrollArea h="100%" type="auto" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 12 }}>
                    <Stack gap="xs" p="xs">
                      {globalApplyChangesetHistory.length === 0 ? (
                        <Text size="sm" c="dimmed">No logged changesets yet.</Text>
                      ) : globalApplyChangesetHistory.map((item) => {
                        const fileSummaries = changesetFileActionSummary(item);
                        return (
                          <Card key={item.id} withBorder p="xs">
                            <Stack gap={6}>
                              <Group justify="space-between" gap="xs" wrap="nowrap">
                                <Group gap={6} wrap="nowrap">
                                  <Badge color={changesetStatusColor(item.status)} variant="light">{item.status}</Badge>
                                  <Badge variant="outline">{compactRepoLabel(item.repo_ref)}</Badge>
                                </Group>
                                <Text size="xs" c="dimmed">{new Date(item.created_at).toLocaleString()}</Text>
                              </Group>
                              <Text size="xs" lineClamp={2}>{item.display_summary || item.error_summary || 'No summary'}</Text>
                              {fileSummaries.length ? (
                                <details>
                                  <summary>{fileSummaries.length} modified files</summary>
                                  <Stack gap={4} mt={6}>
                                    {fileSummaries.map((file) => (
                                      <Group key={file.path} justify="space-between" gap="xs" wrap="nowrap">
                                        <Text size="xs" truncate>{file.path}</Text>
                                        <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{file.applied}/{file.total} applied{file.failed ? `, ${file.failed} failed` : ''}</Text>
                                      </Group>
                                    ))}
                                  </Stack>
                                </details>
                              ) : null}
                              <Group gap="xs">
                                <Button size="xs" variant="light" onClick={() => void handleLoadGlobalChangesetAttempt(item, 'input')}>View input</Button>
                                <Button size="xs" variant="light" onClick={() => void handleLoadGlobalChangesetAttempt(item, 'output')}>View output</Button>
                              </Group>
                            </Stack>
                          </Card>
                        );
                      })}
                    </Stack>
                  </ScrollArea>
                </Stack>
              </Grid.Col>
            </Grid>
          </Stack>
        </Modal>

        <Modal
          opened={applyErrorConfigOpen}
          onClose={() => setApplyErrorConfigOpen(false)}
          title="Apply error fragment"
          size="calc(100vw - 32px)"
          centered
          fullScreen
          padding="md"
          zIndex={300}
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 72px)' },
            content: { background: 'var(--mantine-color-body)' }
          }}
        >
          <Stack h="100%" gap="md">
            <Textarea label="Apply error" minRows={12} value={stageApplyError} onChange={(e) => setStageApplyError(e.currentTarget.value)} placeholder="Paste apply failures for the next retry prompt" />
            <Group justify="flex-end"><Button size="xs" onClick={() => setApplyErrorConfigOpen(false)}>Done</Button></Group>
          </Stack>
        </Modal>

        <Modal
          opened={compileErrorConfigOpen}
          onClose={() => setCompileErrorConfigOpen(false)}
          title="Compile error fragment"
          size="calc(100vw - 32px)"
          centered
          fullScreen
          padding="md"
          zIndex={300}
          styles={{
            body: { paddingTop: 0, height: 'calc(100vh - 72px)' },
            content: { background: 'var(--mantine-color-body)' }
          }}
        >
          <Stack h="100%" gap="md">
            <Textarea label="Compile error" minRows={12} value={stageCompileError} onChange={(e) => setStageCompileError(e.currentTarget.value)} placeholder="Compile failures persisted by the backend for the next code retry prompt" />
            <Group justify="flex-end"><Button size="xs" onClick={() => setCompileErrorConfigOpen(false)}>Done</Button></Group>
          </Stack>
        </Modal>


        <Modal opened={responseViewerOpen} onClose={() => setResponseViewerOpen(false)} title={previewViewerMode === 'stream' ? 'Stage stream' : previewViewerMode === 'prompt' ? 'Composed prompt preview' : 'Inference response'} size="min(1200px, 96vw)" centered>
          <Stack gap="md">
            <Group justify="space-between" align="center">
              <Group gap="xs">
                <Badge variant="light">{previewViewerMode === 'stream' ? 'Transcript' : previewViewerContent ? `${previewViewerContent.length.toLocaleString()} chars` : 'empty'}</Badge>
                <Text size="sm" c="dimmed">Wrapped and formatted for review</Text>
              </Group>
              <Button size="xs" variant="light" onClick={() => { void navigator.clipboard.writeText(previewViewerContent); }} disabled={previewViewerMode === 'stream' || !previewViewerContent.trim()}>
                {previewViewerMode === 'stream' ? 'Transcript' : previewViewerMode === 'prompt' ? 'Copy prompt' : 'Copy response'}
              </Button>
            </Group>
            <Box p="lg" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 12, background: 'linear-gradient(180deg, rgba(255,255,255,0.02), rgba(255,255,255,0.01))' }}>
              <ScrollArea h="82vh" offsetScrollbars>
                <Box maw={920} mx="auto">
                  {previewViewerMode === 'stream' ? (
                    <ModelHistoryTranscript
                      runId={selectedRunId}
                      emptyText="No recorded model invocations"
                      showHeader={false}
                    />
                  ) : (
                    <MarkdownPreviewContent
                      content={previewViewerContent}
                      emptyText={previewViewerMode === 'prompt' ? 'No prompt fragments enabled yet.' : 'No inference response yet.'}
                    />
                  )}
                </Box>
              </ScrollArea>
            </Box>
          </Stack>
        </Modal>

        <SharedDependencies
          opened={sharedDependenciesOpen}
          value={sharedDependenciesDraft}
          onClose={() => setSharedDependenciesOpen(false)}
          onChange={(next) => {
            void saveRuntimeSharedDependencies(next);
          }}
        />

        <DeployQA
        opened={deployQAOpen && selectedWorkflowStep?.step_type === 'qa'}
        onClose={() => setDeployQAOpen(false)}
        disabled={!selectedRunId || !selectedWorkflowStep}
        values={runtimeDeployQAValues}
        onChange={patchRuntimeDeployQAField}
      />
      <Modal opened={templateModalOpen} onClose={() => setTemplateModalOpen(false)} title="Save template" centered zIndex={300}>
          <Stack>
            <TextInput label="Template name" value={workflowName} onChange={(e) => setWorkflowName(e.currentTarget.value)} placeholder="My workflow template" />
            <Textarea label="Description" value={workflowDescription} onChange={(e) => setWorkflowDescription(e.currentTarget.value)} minRows={3} autosize />
            <Switch label="Create run after save" checked={createRunAfterSave} onChange={(e) => setCreateRunAfterSave(e.currentTarget.checked)} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setTemplateModalOpen(false)}>Cancel</Button>
              <Button onClick={() => void handleSaveTemplate()} loading={busy}>Save template</Button>
            </Group>
          </Stack>
        </Modal>

        <Modal opened={loadTemplateOpen} onClose={() => setLoadTemplateOpen(false)} title="Load template" size="lg" centered zIndex={300}>
          <Stack>
            {templates.length === 0 ? (
              <Text c="dimmed" size="sm">No saved templates yet.</Text>
            ) : (
              <ScrollArea.Autosize mah={420} offsetScrollbars>
                <Stack gap="sm" pr="xs">
                  {templates.map((template) => {
                    const selected = template.id === selectedTemplateId;
                    return (
                      <Card
                        key={template.id}
                        withBorder
                        padding="sm"
                        radius="md"
                        style={{
                          cursor: 'pointer',
                          borderColor: selected ? 'var(--mantine-color-blue-6)' : undefined,
                          background: selected ? 'rgba(34, 139, 230, 0.12)' : undefined,
                          boxShadow: selected ? '0 0 0 1px var(--mantine-color-blue-6) inset' : undefined
                        }}
                        onClick={() => setSelectedTemplateId(template.id)}
                      >
                        <Box
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(0, 1fr) auto',
                            gap: 12,
                            alignItems: 'start'
                          }}
                        >
                          <Stack gap={4} style={{ minWidth: 0 }}>
                            <Text fw={600} c={selected ? 'blue.3' : undefined}>{template.name}</Text>
                            <Text size="sm" c="dimmed">{template.description || 'No description provided.'}</Text>
                          </Stack>
                          <ActionIcon
                            color="red"
                            variant="subtle"
                            aria-label={`Delete ${template.name}`}
                            style={{ flexShrink: 0 }}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleDeleteTemplate(template.id);
                            }}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        </Box>
                      </Card>
                    );
                  })}
                </Stack>
              </ScrollArea.Autosize>
            )}
            {templates.length > 0 && !selectedTemplateId ? (
              <Text c="dimmed" size="sm">Select a template to load it into the builder.</Text>
            ) : null}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setLoadTemplateOpen(false)}>Close</Button>
              <Button variant="default" onClick={() => handleLoadTemplateMetadata(selectedTemplateId)} disabled={!selectedTemplateId}>Load template</Button>
            </Group>
          </Stack>
        </Modal>

        <Modal
          opened={!!pendingStageSelectionId}
          onClose={() => setPendingStageSelectionId(null)}
          title="Move to stage"
          centered
          withinPortal
          size="min(420px, calc(100dvw - 32px))"
          classNames={{ root: 'mdev-stage-selection-modal', inner: 'mdev-stage-selection-modal-inner', content: 'mdev-stage-selection-modal-content', body: 'mdev-stage-selection-modal-body' }}
          styles={{
            inner: {
              position: 'fixed',
              inset: 0,
              width: '100%',
              maxWidth: '100dvw',
              height: '100dvh',
              padding: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxSizing: 'border-box'
            },
            content: {
              width: 'min(420px, calc(100dvw - 32px))',
              maxWidth: '100%',
              minWidth: 0,
              margin: 0,
              boxSizing: 'border-box'
            }
          }}
        >
          <Stack gap="md" className="mdev-stage-selection-modal-layout">
            <Text className="mdev-stage-selection-modal-message">
              Move this run to {pendingStageSelection?.name ?? pendingStageSelectionId ?? 'the selected stage'}?
            </Text>
            <Group justify="flex-end" gap="sm" className="mdev-stage-selection-modal-actions">
              <Button variant="default" onClick={() => setPendingStageSelectionId(null)}>Cancel</Button>
              <Button onClick={() => void confirmStageSelection()} loading={manualCapabilityBusy} disabled={isBackendRunLocked}>Confirm</Button>
            </Group>
          </Stack>
        </Modal>


        <Modal opened={runContextOpen} onClose={() => setRunContextOpen(false)} title="Run context" size="min(1100px, 96vw)" centered>
          <Stack>
            <JsonInput value={JSON.stringify(selectedRun?.context ?? {}, null, 2)} readOnly autosize minRows={20} />
          </Stack>
        </Modal>

      </AppShell.Main>
    </AppShell>
  );
}