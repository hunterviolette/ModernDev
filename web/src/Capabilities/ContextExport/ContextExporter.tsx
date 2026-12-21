import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Alert, Box, Button, Group, Stack, Text, Tooltip } from '@mantine/core';
import { connectSapSystem, getDevelopmentIntegrations } from '../../api';
import { normalizeSapConfig, record, stringArray, type SapWorkflowConfig } from '../DevelopmentIntegrations';
import { SapConnectionBadge, useSapSystems } from '../SapSystemSettings';
import { SapContext, type SapBrowserProps, type SapContextSelection } from './SapContext';

type Props = {
  runId: string | null;
  stepId: string | null;
  initialSelection: unknown;
  gitRef: string;
  disabled: boolean;
  children: ReactNode;
  Browser: ComponentType<SapBrowserProps>;
  onCancel: () => void;
  onSave: (selection?: SapContextSelection) => Promise<void>;
};

export function ContextExporter({ runId, stepId, initialSelection, gitRef, disabled, children, Browser, onCancel, onSave }: Props) {
  const [active, setActive] = useState<'filesystem' | 'sap'>('filesystem');
  const [config, setConfig] = useState<SapWorkflowConfig | null>(null);
  const { registry, refresh } = useSapSystems(Boolean(runId && config?.enabled));
  const [selection, setSelection] = useState<SapContextSelection>(() => ({ system_id: typeof record(initialSelection).system_id === 'string' ? String(record(initialSelection).system_id) : '', uris: stringArray(record(initialSelection).uris) }));
  const [dirty, setDirty] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    if (!runId) { setConfig(null); return; }
    async function poll() {
      try {
        const result = await getDevelopmentIntegrations(runId!);
        if (!disposed) setConfig(normalizeSapConfig(result.integrations.find(item => item.id === 'sap')?.config));
      } catch (reason) {
        if (!disposed) { setConfig(null); setError(String(reason)); }
      } finally {
        if (!disposed) timer = setTimeout(() => void poll(), 3000);
      }
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [runId]);
  const system = registry?.systems.find(system => system.id === config?.system_id);
  const available = Boolean(runId && stepId && config?.enabled && system?.status === 'connected');
  const activeView = available ? active : 'filesystem';
  const selected = selection.system_id === config?.system_id ? selection.uris : [];
  const selectionMismatch = Boolean(selection.uris.length && selection.system_id !== config?.system_id);
  const invalid = Boolean(
    config?.enabled && dirty && selection.uris.length > 0 && (
      !available ||
      selection.system_id !== config?.system_id ||
      selection.uris.length > (config?.context.max_import_objects ?? 0) ||
      (gitRef.trim() || 'WORKTREE') !== 'WORKTREE'
    )
  );
  const incompatibleRef = Boolean(config?.enabled && selection.uris.length > 0 && (gitRef.trim() || 'WORKTREE') !== 'WORKTREE');
  useEffect(() => { if (!available) setActive('filesystem'); }, [available]);
  async function connect() {
    if (!system || connecting) return;
    setConnecting(true);
    setError(null);
    try { await connectSapSystem(system.id); await refresh(); }
    catch (reason) { setError(String(reason)); }
    finally { setConnecting(false); }
  }
  async function save() {
    setSaving(true);
    setError(null);
    try { await onSave(dirty && (config?.enabled || selection.uris.length === 0) ? selection : undefined); }
    catch (reason) { setError(String(reason)); }
    finally { setSaving(false); }
  }
  const tooltip = !runId || !stepId ? 'Select a workflow stage' : !config?.enabled ? 'Enable SAP in workflow capabilities' : !system ? 'Select a target SAP system' : system.status === 'temporarily_unavailable' ? 'SAP is temporarily unavailable. Retrying the existing connection.' : 'Connect to the target SAP system';
  return <Stack gap="sm" h="100%" style={{ minHeight: 0 }}>
    <Group justify="space-between" wrap="wrap" gap="xs">
      <Group gap={4}>
        <Button size="sm" variant={activeView === 'filesystem' ? 'filled' : 'default'} onClick={() => setActive('filesystem')}>File system</Button>
        <Tooltip label={tooltip} disabled={available}><span><Button size="sm" variant={activeView === 'sap' ? 'filled' : 'default'} disabled={!available} onClick={() => setActive('sap')}>SAP ADT</Button></span></Tooltip>
      </Group>
      {config?.enabled && system && <Group gap="xs">
        <Text size="sm" fw={500}>{system.name} · Client {system.client}</Text>
        <SapConnectionBadge status={connecting ? 'connecting' : system.status} />
        {system.status !== 'connected' && system.status !== 'temporarily_unavailable' && <Button size="xs" variant="light" disabled={!registry?.authentication_available || system.status === 'connecting'} loading={connecting} onClick={() => void connect()}>{system.status === 'expired' || system.status === 'failed' ? 'Reconnect to SAP' : 'Connect to SAP'}</Button>}
      </Group>}
    </Group>
    {connecting && <Text size="xs" c="dimmed">Complete SAP sign-in in the browser opened by MDEV.</Text>}
    {config?.enabled && system?.status === 'temporarily_unavailable' && <Alert color="yellow">SAP is temporarily unavailable. Your authentication and context selection have been retained. The SAP view will become available when connection verification succeeds.</Alert>}
    {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
    {selectionMismatch && config?.enabled && <Alert color="yellow">The saved SAP selection targets a different system. Select objects in the current system or clear the existing selection.</Alert>}
    {incompatibleRef && <Alert color="yellow">SAP object acquisition requires the WORKTREE Git reference.</Alert>}
    {selection.uris.length > 0 && (!available || selectionMismatch || incompatibleRef) && <Group justify="space-between"><Text size="sm" c="dimmed">{selection.uris.length} SAP objects in the saved context selection</Text><Button size="xs" color="red" variant="subtle" disabled={saving || disabled} onClick={() => { setSelection({ system_id: config?.system_id ?? selection.system_id, uris: [] }); setDirty(true); }}>Clear SAP selection</Button></Group>}
    <Box style={{ display: activeView === 'filesystem' ? 'block' : 'none', flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</Box>
    {available && config && system && runId && <Box style={{ display: activeView === 'sap' ? 'block' : 'none', flex: 1, minHeight: 0, overflow: 'hidden' }}><SapContext key={`${runId}:${system.id}`} runId={runId} config={config} selected={selected} onSelected={uris => { setSelection({ system_id: system.id, uris }); setDirty(true); }} Browser={Browser} onError={() => void refresh().catch(() => undefined)} /></Box>}
    <Group justify="flex-end"><Button size="xs" variant="default" disabled={saving} onClick={onCancel}>Cancel</Button><Button size="xs" loading={saving} disabled={disabled || invalid || incompatibleRef || Boolean(config?.enabled && selectionMismatch)} onClick={() => void save()}>Save</Button></Group>
  </Stack>;
}
