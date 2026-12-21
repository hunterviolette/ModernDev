import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Alert, Button, Checkbox, Group, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { executeDevelopmentTool, type SapSearchObject } from '../../api';
import type { SapWorkflowConfig } from '../DevelopmentIntegrations';

export type SapBrowserProps = {
  objects: SapSearchObject[];
  visibleObjects: SapSearchObject[];
  groupedObjects: Array<{ group: string; items: SapSearchObject[] }>;
  checkedUris: Set<string>;
  objectFilter: string;
  onObjectFilterChange: (value: string) => void;
  onClearFilter: () => void;
  onToggleUri: (uri: string, checked: boolean) => void;
  onToggleGroup: (items: SapSearchObject[], checked: boolean) => void;
};

export type SapContextSelection = { system_id: string; uris: string[] };

type Props = {
  runId: string;
  config: SapWorkflowConfig;
  selected: string[];
  onSelected: (uris: string[]) => void;
  Browser: ComponentType<SapBrowserProps>;
  onError: () => void;
};

export function SapContext({ runId, config, selected, onSelected, Browser, onError }: Props) {
  const [packageName, setPackageName] = useState('');
  const [recursive, setRecursive] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [objects, setObjects] = useState<SapSearchObject[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectionRef = useRef(selected);
  selectionRef.current = selected;
  const requestGeneration = useRef(0);
  useEffect(() => {
    return () => { requestGeneration.current += 1; };
  }, []);
  useEffect(() => {
    requestGeneration.current += 1;
    setPackageName('');
    setObjects([]);
    setBusy(false);
    setError(null);
  }, [config.system_id]);
  const visible = useMemo(() => objects.filter(object => !object.object_type.startsWith('DEVC/') && `${object.name} ${object.object_type} ${object.package_name ?? ''} ${object.uri}`.toLowerCase().includes(filter.trim().toLowerCase())), [objects, filter]);
  const grouped = useMemo(() => {
    const groups = new Map<string, SapSearchObject[]>();
    for (const object of visible) {
      const key = `${object.package_name ?? 'Unknown package'} / ${object.object_type.split('/')[0] || 'Unknown'}`;
      const bucket = groups.get(key) ?? [];
      bucket.push(object);
      groups.set(key, bucket);
    }
    return Array.from(groups, ([group, items]) => ({ group, items: items.sort((a, b) => a.name.localeCompare(b.name)) })).sort((a, b) => a.group.localeCompare(b.group));
  }, [visible]);
  const checked = useMemo(() => new Set(selected), [selected]);
  function toggle(uris: string[], value: boolean) {
    const next = new Set(selectionRef.current);
    for (const uri of uris) { if (value) next.add(uri); else next.delete(uri); }
    const values = Array.from(next).sort();
    selectionRef.current = values;
    onSelected(values);
  }
  async function load(search: boolean, selectPackage = false) {
    if (busy || (search ? !query.trim() : !packageName)) return;
    const generation = ++requestGeneration.current;
    setBusy(true);
    setError(null);
    try {
      const result = await executeDevelopmentTool(runId, 'sap', search ? 'search_objects' : 'list_objects', search ? { query: query.trim() } : { package: packageName.trim().toUpperCase(), recursive });
      if (generation !== requestGeneration.current) return;
      if (result.ok !== true) throw new Error(String(result.error ?? result.summary ?? 'SAP repository request failed'));
      const next = Array.isArray(result.objects) ? result.objects as SapSearchObject[] : [];
      setObjects(next);
      setFilter('');
      if (selectPackage) toggle(next.filter(object => !object.object_type.startsWith('DEVC/')).map(object => object.uri), true);
    } catch (reason) {
      if (generation === requestGeneration.current) { setError(String(reason)); onError(); }
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }
  return <Group h="100%" align="stretch" wrap="nowrap" gap="lg" className="mdev-context-export-layout">
    <ScrollArea className="mdev-context-export-settings" style={{ flex: '0 0 350px', minWidth: 0 }} offsetScrollbars>
      <Stack gap="sm" pr="sm">
        <Text fw={600}>SAP context selection</Text>
        <TextInput label="Development package" placeholder="Enter SAP package name" value={packageName} onChange={event => setPackageName(event.currentTarget.value.toUpperCase())} onKeyDown={event => { if (event.key === 'Enter' && !busy) void load(false); }} disabled={busy} />
        <Checkbox label="Include subpackages" checked={recursive} onChange={event => setRecursive(event.currentTarget.checked)} disabled={busy} />
        <Group gap="xs"><Button size="xs" variant="light" loading={busy} disabled={!packageName} onClick={() => void load(false)}>Browse package</Button>{config.context.allow_package_import && <Button size="xs" variant="default" disabled={busy || !packageName} onClick={() => void load(false, true)}>Select package</Button>}</Group>
        <TextInput label="Search objects" value={query} onChange={event => setQuery(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter' && !busy) void load(true); }} disabled={busy} />
        <Button size="xs" variant="light" disabled={busy || !query.trim()} onClick={() => void load(true)}>Search repository</Button>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="space-between"><Text fw={600} size="sm">Selected objects ({selected.length})</Text><Button size="compact-xs" variant="subtle" disabled={!selected.length} onClick={() => onSelected([])}>Clear</Button></Group>
        {selected.length > config.context.max_import_objects && <Alert color="yellow">Selection exceeds the workflow import limit of {config.context.max_import_objects} objects.</Alert>}
        {selected.map(uri => <Group key={uri} wrap="nowrap" justify="space-between"><Text size="xs" style={{ overflowWrap: 'anywhere', flex: 1 }}>{objects.find(object => object.uri === uri)?.name ?? uri.split('/').filter(Boolean).pop()}</Text><Button size="compact-xs" variant="subtle" color="red" onClick={() => toggle([uri], false)}>Remove</Button></Group>)}
        <Text size="xs" c="dimmed">Objects are materialized during context acquisition, not while editing this selection.</Text>
      </Stack>
    </ScrollArea>
    <Stack style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <Browser objects={objects} visibleObjects={visible} groupedObjects={grouped} checkedUris={checked} objectFilter={filter} onObjectFilterChange={setFilter} onClearFilter={() => setFilter('')} onToggleUri={(uri, value) => toggle([uri], value)} onToggleGroup={(items, value) => toggle(items.map(item => item.uri), value)} />
    </Stack>
  </Group>;
}
