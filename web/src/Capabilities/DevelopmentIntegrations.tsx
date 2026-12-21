import { useEffect, useState } from 'react';
import { Alert, Button, Divider, Group, Loader, NumberInput, SegmentedControl, Select, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { getDevelopmentIntegrations, patchWorkflowGlobalState } from '../api';
import { SapConnectionBadge, useSapSystems } from './SapSystemSettings';

export type SapWorkflowConfig = {
  enabled: boolean;
  system_id: string;

  context: { mode: 'manual' | 'automatic'; max_iterations: number; max_import_objects: number; allow_package_import: boolean };
  validation: { enabled: boolean };
  transport: { mode: 'existing' | 'create' | 'existing_or_create'; request: string; description: string };
};

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}

export function normalizeSapConfig(value: unknown): SapWorkflowConfig {
  const config = record(value);
  const context = record(config.context);
  const validation = record(config.validation);
  const transport = record(config.transport);
  return {
    enabled: config.enabled === true,
    system_id: text(config.system_id),

    context: {
      mode: context.mode === 'automatic' ? 'automatic' : 'manual',
      max_iterations: number(context.max_iterations, 8, 1, 16),
      max_import_objects: number(context.max_import_objects, 100, 1, 500),
      allow_package_import: context.allow_package_import !== false
    },
    validation: { enabled: validation.enabled !== false },
    transport: {
      mode: transport.mode === 'create' || transport.mode === 'existing_or_create' ? transport.mode : 'existing',
      request: text(transport.request),
      description: text(transport.description, 'mdev development changes')
    }
  };
}

type DevelopmentIntegrationsProps = {
  runId: string;
  onSaved?: () => Promise<void>;
  onCancel?: () => void;
  onSavingChange?: (saving: boolean) => void;
};

export function DevelopmentIntegrations({ runId, onSaved, onCancel, onSavingChange }: DevelopmentIntegrationsProps) {
  const [config, setConfig] = useState<SapWorkflowConfig | null>(null);
  const { registry, error: registryError } = useSapSystems(config?.enabled === true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    setConfig(null);
    setSaved(false);
    setError(null);
    void getDevelopmentIntegrations(runId).then(result => {
      if (!active) return;
      const integration = result.integrations.find(item => item.id === 'sap');
      if (!integration) {
        setError('SAP development integration is unavailable on the backend');
        return;
      }
      const next = normalizeSapConfig(integration.config);
      setConfig(next);

    }).catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [runId]);
  function update(patch: Partial<SapWorkflowConfig>) {
    setSaved(false);
    setConfig(current => current ? { ...current, ...patch } : current);
  }
  async function save() {
    if (!config) return;
    if (config.enabled && !registry?.systems.some(system => system.id === config.system_id)) {
      setError('Select a target SAP system.');
      return;
    }
    setBusy(true);
    onSavingChange?.(true);
    setError(null);
    try {
      const next = { ...config };
      await patchWorkflowGlobalState(runId, { capabilities: { integrations: { sap: next } } });
      setConfig(next);
      setSaved(true);
      await onSaved?.();
    } catch (reason) { setError(String(reason)); }
    finally {
      setBusy(false);
      onSavingChange?.(false);
    }
  }
  const system = registry?.systems.find(system => system.id === config?.system_id);
  return <Stack gap="md">
    <Group justify="space-between" align="flex-start" wrap="nowrap">
      <Stack gap={4} style={{ flex: 1 }}>
        <Title order={5}>Workflow integration</Title>
        <Text size="sm" c="dimmed">Enable SAP development capabilities for this workflow only.</Text>
      </Stack>
      {config && <Switch label="Enabled" checked={config.enabled} disabled={busy} onChange={event => update({ enabled: event.currentTarget.checked })} />}
    </Group>
    {config && !config.enabled && <Alert color="gray" variant="light">SAP context acquisition, syntax validation and transport delivery are disabled for this workflow. Existing SAP system definitions and authenticated connections are unaffected.</Alert>}
    {error && <Alert color="red">{error}</Alert>}
    {!config && !error && <Loader size="sm" />}
    {config?.enabled && <>
      {registryError && <Alert color="red">Unable to load SAP system configuration: {registryError}</Alert>}
      {!registry && !registryError && <Loader size="sm" />}
      {registry && registry.systems.length === 0 && <Alert color="yellow">Configure a SAP system in Application Settings before enabling this integration.</Alert>}
      <Select label="Target system" data={(registry?.systems ?? []).map(system => ({ value: system.id, label: `${system.name} — Client ${system.client}` }))} value={config.system_id || null} onChange={value => update({ system_id: value ?? '' })} disabled={busy} />
      {system && <Group gap="xs"><SapConnectionBadge status={system.status} /><Text size="xs" c="dimmed">Manage your connection in Application Settings.</Text></Group>}

      <Divider label="Context acquisition" />
      <SegmentedControl value={config.context.mode} data={[{ value: 'manual', label: 'Manual' }, { value: 'automatic', label: 'Automatic' }]} onChange={value => update({ context: { ...config.context, mode: value === 'automatic' ? 'automatic' : 'manual' } })} disabled={busy} />
      <Switch label="Allow package import" checked={config.context.allow_package_import} onChange={event => update({ context: { ...config.context, allow_package_import: event.currentTarget.checked } })} disabled={busy} />
      {config.context.mode === 'automatic' && <NumberInput label="Maximum acquisition iterations" min={1} max={16} value={config.context.max_iterations} onChange={value => update({ context: { ...config.context, max_iterations: number(value, 8, 1, 16) } })} disabled={busy} />}
      <NumberInput label="Maximum objects per import" min={1} max={500} value={config.context.max_import_objects} onChange={value => update({ context: { ...config.context, max_import_objects: number(value, 100, 1, 500) } })} disabled={busy} />
      <Divider label="Validation" />
      <Switch label="SAP syntax validation" checked={config.validation.enabled} onChange={event => update({ validation: { enabled: event.currentTarget.checked } })} disabled={busy} />
      <Divider label="Transport assignment" />
      <Select label="Transport policy" value={config.transport.mode} data={[{ value: 'existing', label: 'Use existing transport' }, { value: 'create', label: 'Create transport' }, { value: 'existing_or_create', label: 'Use existing or create' }]} onChange={value => update({ transport: { ...config.transport, mode: value === 'create' || value === 'existing_or_create' ? value : 'existing' } })} disabled={busy} />
      {config.transport.mode !== 'create' && <TextInput label="Transport request" value={config.transport.request} onChange={event => update({ transport: { ...config.transport, request: event.currentTarget.value.toUpperCase() } })} disabled={busy} />}
      {config.transport.mode !== 'existing' && <TextInput label="Transport description" value={config.transport.description} onChange={event => update({ transport: { ...config.transport, description: event.currentTarget.value } })} disabled={busy} />}
    </>}
    <Group justify="flex-end">
      <Text size="xs" c="green">{saved ? 'Saved' : ''}</Text>
      {onCancel && <Button variant="default" disabled={busy} onClick={onCancel}>Cancel</Button>}
      <Button loading={busy} disabled={!config || Boolean(config.enabled && !registry)} onClick={() => void save()}>Save</Button>
    </Group>
  </Stack>;
}
