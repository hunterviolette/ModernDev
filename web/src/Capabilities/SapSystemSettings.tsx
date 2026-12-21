import { useState, useSyncExternalStore } from 'react';
import { Alert, Badge, Button, Card, Group, Modal, Stack, Text, TextInput, Title } from '@mantine/core';
import { connectSapSystem, disconnectSapSystem, getSapSystems, saveSapSystems, type SapConnectionStatus, type SapSystemDefinition, type SapSystemRegistry } from '../api';

export function SapConnectionBadge({ status }: { status: SapConnectionStatus }) {
  const labels: Record<SapConnectionStatus, string> = {
    disconnected: 'Not connected', connecting: 'Authenticating', connected: 'Connected', temporarily_unavailable: 'Temporarily unavailable', expired: 'Reconnect required', failed: 'Authentication failed', unavailable: 'Unavailable'
  };
  const color = status === 'connected' ? 'green' : status === 'connecting' ? 'blue' : status === 'temporarily_unavailable' ? 'yellow' : status === 'expired' || status === 'failed' ? 'red' : 'gray';
  return <Badge variant="light" color={color}>{labels[status]}</Badge>;
}

type RegistrySnapshot = { registry: SapSystemRegistry | null; error: string | null };

let snapshot: RegistrySnapshot = { registry: null, error: null };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let pending: Promise<SapSystemRegistry> | null = null;
let generation = 0;

function publish(next: RegistrySnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function getSnapshot() {
  return snapshot;
}

function refreshSapSystems(): Promise<SapSystemRegistry> {
  if (pending) return pending;
  const requestGeneration = generation;
  const request = getSapSystems().then(result => {
    if (requestGeneration === generation) publish({ registry: result, error: null });
    return result;
  }).catch(reason => {
    if (requestGeneration === generation) publish({ registry: null, error: String(reason) });
    throw reason;
  }).finally(() => {
    if (pending === request) pending = null;
  });
  pending = request;
  return request;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshSapSystems().catch(() => undefined);
    timer = setInterval(() => void refreshSapSystems().catch(() => undefined), 3000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      generation += 1;
      pending = null;
      snapshot = { registry: null, error: null };
    }
  };
}

const inactiveSnapshot: RegistrySnapshot = { registry: null, error: null };

function subscribeInactive() {
  return () => undefined;
}

function getInactiveSnapshot() {
  return inactiveSnapshot;
}

export function useSapSystems(enabled = true) {
  const current = useSyncExternalStore(
    enabled ? subscribe : subscribeInactive,
    enabled ? getSnapshot : getInactiveSnapshot
  );
  return { ...current, refresh: refreshSapSystems };
}

function definition(system: SapSystemDefinition): SapSystemDefinition {
  return { id: system.id, name: system.name, base_url: system.base_url, client: system.client };
}

export function SapSystemSettings() {
  const { registry, error: loadError, refresh } = useSapSystems();
  const [draft, setDraft] = useState<SapSystemDefinition | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  async function perform(id: string, operation: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try { await operation(); await refresh(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(null); }
  }
  async function save() {
    if (!draft) return;
    await perform('save', async () => {
      const latest = await getSapSystems();
      const systems = latest.systems.filter(system => system.id !== draft.id).map(definition);
      await saveSapSystems([...systems, draft]);
      setDraft(null);
    });
  }
  return <Stack gap="sm">
    <Group justify="space-between"><Title order={4}>SAP Systems</Title><Button size="xs" variant="light" disabled={!registry?.configuration_available || Boolean(busy)} onClick={() => setDraft({ id: crypto.randomUUID(), name: '', base_url: '', client: '100' })}>Add system</Button></Group>
    <Text size="sm" c="dimmed">System definitions are shared. SAP authentication belongs to the current application user.</Text>
    {(error || loadError) && <Alert color="red">{error || loadError}</Alert>}
    {registry && !registry.authentication_available && <Alert color="yellow">User-delegated SAP authentication is not configured for this deployment.</Alert>}
    {registry?.systems.length === 0 && <Text size="sm" c="dimmed">No SAP systems configured.</Text>}
    {registry?.systems.map(system => <Card key={system.id} withBorder p="sm"><Stack gap="xs">
      <Group justify="space-between" align="flex-start">
        <Stack gap={3} style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs"><Text fw={600}>{system.name}</Text><SapConnectionBadge status={system.status} /></Group>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{system.base_url}</Text>
          <Text size="xs" c="dimmed">Client {system.client} · Browser SSO</Text>
        </Stack>
        <Group gap="xs">
          {system.status === 'connected' || system.status === 'temporarily_unavailable' ? <Button size="xs" variant="default" disabled={Boolean(busy)} onClick={() => void perform(system.id, () => disconnectSapSystem(system.id))}>Disconnect</Button> : <Button size="xs" loading={busy === system.id} disabled={!registry.authentication_available || Boolean(busy) || system.status === 'connecting'} onClick={() => void perform(system.id, () => connectSapSystem(system.id))}>{system.status === 'expired' || system.status === 'failed' ? 'Reconnect' : 'Connect'}</Button>}
          <Button size="xs" variant="subtle" disabled={!registry.configuration_available || Boolean(busy)} onClick={() => setDraft(definition(system))}>Edit</Button>
          <Button size="xs" color="red" variant="subtle" disabled={!registry.configuration_available || Boolean(busy)} onClick={() => setRemoveId(system.id)}>Remove</Button>
        </Group>
      </Group>
      {system.status === 'temporarily_unavailable' && <Text size="xs" c="dimmed">Your SAP authentication session has been retained. Connection verification will retry automatically.</Text>}
      {removeId === system.id && <Alert color="yellow"><Stack gap="xs"><Text size="sm">Removing this system invalidates its workflow references.</Text><Group justify="flex-end"><Button size="xs" variant="default" onClick={() => setRemoveId(null)}>Cancel</Button><Button size="xs" color="red" loading={busy === 'remove'} onClick={() => void perform('remove', async () => { const latest = await getSapSystems(); await saveSapSystems(latest.systems.filter(item => item.id !== system.id).map(definition)); setRemoveId(null); })}>Remove</Button></Group></Stack></Alert>}
    </Stack></Card>)}
    <Modal opened={Boolean(draft)} onClose={() => { if (!busy) setDraft(null); }} title="SAP system" centered>
      {draft && <Stack gap="sm">
        <TextInput label="System name" placeholder="DEV" value={draft.name} onChange={event => setDraft({ ...draft, name: event.currentTarget.value })} />
        <TextInput label="System URL" placeholder="https://sap-dev.example.com" value={draft.base_url} disabled={registry?.systems.some(system => system.id === draft.id)} onChange={event => setDraft({ ...draft, base_url: event.currentTarget.value })} />
        <TextInput label="SAP client" maxLength={3} value={draft.client} disabled={registry?.systems.some(system => system.id === draft.id)} onChange={event => setDraft({ ...draft, client: event.currentTarget.value })} />
        <Text size="xs" c="dimmed">System identifiers are bound to an endpoint and client. Add a new system to target another SAP environment.</Text>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" disabled={Boolean(busy)} onClick={() => setDraft(null)}>Cancel</Button><Button loading={busy === 'save'} disabled={!draft.name.trim() || !draft.base_url.trim() || !/^\d{3}$/.test(draft.client)} onClick={() => void save()}>Save</Button></Group>
      </Stack>}
    </Modal>
  </Stack>;
}
