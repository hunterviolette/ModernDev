import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Group, ScrollArea, Select, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core';
import {
  archiveInferenceSession,
  listInferenceSessions,
  listInferenceProviderModels,
  type InferenceConfigPanel,
  type InferenceConfigPanelSession,
  type RepositoryInferenceSession,
} from './api';

type InferenceSessionsPanelProps = {
  opened: boolean;
 globals?: Record<string, unknown> | null;
  value: Record<string, unknown>;
  stageTypes: string[];
  repoRef?: string | null;
  runId?: string | null;
  busy?: boolean;
  status?: string | null;
  onCancel: () => void;
  onSave: (inference: Record<string, unknown>) => Promise<void> | void;
};

function emptyPanel(): InferenceConfigPanel {
  return {
    sessions: [],
    stage_mappings: [],
  };
}

function withSessionEditorIds(panel: InferenceConfigPanel): InferenceConfigPanel {
  return {
    ...panel,
    sessions: panel.sessions.map((session) => ({
      ...session,
      editor_id: session.editor_id ?? crypto.randomUUID(),
    })),
  };
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function inferencePanelFromConfig(
  inference: Record<string, unknown>,
  stageTypes: string[],
): InferenceConfigPanel {
  const configuredSessions = recordValue(inference.sessions);
  const configuredStageSessions = recordValue(inference.stage_sessions);
  const sessionNames = new Set(Object.keys(configuredSessions));

  const sessions: InferenceConfigPanelSession[] = Object.entries(configuredSessions).map(([name, rawConfig]) => {
    const config = recordValue(rawConfig);
    const transport = config.transport === 'browser' ? 'browser' : 'api';
    const lifecycle = config.lifecycle === 'non_persistent' ? 'non_persistent' : 'persistent';
    const api = recordValue(config.api);
    const browser = recordValue(config.browser);
    const source = Object.values(configuredStageSessions)
      .map(recordValue)
      .find((binding) => binding.session === name);

    return {
      editor_id: crypto.randomUUID(),
      name,
      transport,
      lifecycle,
      provider: transport === 'api' ? stringValue(api.provider) : null,
      model: transport === 'api' ? stringValue(api.model) : null,
      endpoint: transport === 'api' ? stringValue(api.endpoint) : null,
      provider_options: transport === 'api' ? recordValue(api.provider_options) : {},
      browser_url: transport === 'browser' ? stringValue(browser.target_url) : null,
      is_default: false,
      source_mode: source?.mode === 'existing' ? 'existing' : 'new',
      repository_session_id: source?.mode === 'existing' ? stringValue(source.session_id) : null,
    };
  });

  const uniqueStageTypes = Array.from(new Set(stageTypes)).sort();
  const stage_mappings = uniqueStageTypes.map((stage_type) => {
    const binding = recordValue(configuredStageSessions[stage_type]);
    const session = stringValue(binding.session) ?? '';

    return {
      stage_type,
      session: sessionNames.has(session) ? session : '',
    };
  });

  return {
    sessions,
    stage_mappings,
  };
}

function inferenceConfigFromPanel(panel: InferenceConfigPanel): Record<string, unknown> {
  const sessions: Record<string, unknown> = {};
  const sessionSources = new Map<string, { mode: 'new' | 'existing'; sessionId: string | null }>();

  for (const session of panel.sessions) {
    const name = session.name.trim();
    if (!name) continue;

    const mode = session.source_mode === 'existing' ? 'existing' : 'new';
    const sessionId = session.repository_session_id?.trim() || null;
    sessionSources.set(name, { mode, sessionId });

    sessions[name] = session.transport === 'browser'
      ? {
          transport: 'browser',
          lifecycle: session.lifecycle,
          browser: {
            target_url: session.browser_url ?? '',
          },
        }
      : {
          transport: 'api',
          lifecycle: session.lifecycle,
          api: {
            provider: session.provider ?? 'openai',
            model: session.model ?? 'gpt-4.1',
            endpoint: session.endpoint ?? '',
            provider_options: session.provider_options ?? {},
          },
        };
  }

  const stage_sessions: Record<string, unknown> = {};
  for (const mapping of panel.stage_mappings) {
    if (!(mapping.session in sessions)) continue;

    const source = sessionSources.get(mapping.session) ?? {
      mode: 'new' as const,
      sessionId: null,
    };

    stage_sessions[mapping.stage_type] = {
      mode: source.mode,
      session: mapping.session,
      session_id: source.sessionId,
    };
  }

  return {
    sessions,
    stage_sessions,
  };
}

function formatSessionTokens(value: number | null | undefined): string {
  if (value == null) return 'Unavailable';
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function formatSessionCost(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount == null || !currency) return 'Unavailable';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(amount);
  } catch {
    return `${amount.toFixed(4)} ${currency}`;
  }
}

function RepositorySessionUsage({ session }: { session: RepositoryInferenceSession }) {
  const usage = session.usage;
  if (!usage) return null;

  const metrics = [
    { label: 'Inferences', value: usage.invocation_count.toLocaleString() },
    { label: 'Completed', value: usage.completed_count.toLocaleString() },
    { label: 'Failed', value: usage.failed_count.toLocaleString() },
    { label: 'Input tokens', value: formatSessionTokens(usage.input_tokens) },
    { label: 'Output tokens', value: formatSessionTokens(usage.output_tokens) },
    { label: 'Cached tokens', value: formatSessionTokens(usage.cached_input_tokens) },
    { label: 'Recorded cost', value: formatSessionCost(usage.cost_amount, usage.cost_currency) },
  ];

  return (
    <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }} spacing="xs" mt="xs">
      {metrics.map((metric) => (
        <Stack key={metric.label} gap={2}>
          <Text size="xs" c="dimmed">{metric.label}</Text>
          <Text size="sm" fw={600}>{metric.value}</Text>
        </Stack>
      ))}
    </SimpleGrid>
  );
}

function repositorySessionProvider(session: RepositoryInferenceSession) {
  const api = session.config.api;
  if (!api || typeof api !== 'object' || Array.isArray(api)) return null;
  const provider = (api as Record<string, unknown>).provider;
  return typeof provider === 'string' ? provider : null;
}

function repositorySessionModel(session: RepositoryInferenceSession) {
  const api = session.config.api;
  if (!api || typeof api !== 'object' || Array.isArray(api)) return null;
  const model = (api as Record<string, unknown>).model;
  return typeof model === 'string' ? model : null;
}

function repositorySessionEndpoint(session: RepositoryInferenceSession) {
  const api = session.config.api;
  if (!api || typeof api !== 'object' || Array.isArray(api)) return null;
  const endpoint = (api as Record<string, unknown>).endpoint;
  return typeof endpoint === 'string' ? endpoint : null;
}

function repositorySessionBrowserUrl(session: RepositoryInferenceSession) {
  const browser = session.config.browser;
  if (!browser || typeof browser !== 'object' || Array.isArray(browser)) return null;
  const targetUrl = (browser as Record<string, unknown>).target_url;
  return typeof targetUrl === 'string' ? targetUrl : null;
}

function reconcileRepositorySessions(
  panel: InferenceConfigPanel,
  repositorySessions: RepositoryInferenceSession[],
): InferenceConfigPanel {
  return {
    ...panel,
    sessions: panel.sessions.map((session) => {
      const matches = repositorySessions.filter((candidate) => {
        if (session.repository_session_id) {
          return candidate.id === session.repository_session_id;
        }

        const nameMatches = candidate.title === session.name
          || candidate.title.startsWith(`${session.name} · `);
        if (!nameMatches || candidate.transport !== session.transport || candidate.lifecycle !== session.lifecycle) {
          return false;
        }

        if (candidate.transport === 'browser') {
          return repositorySessionBrowserUrl(candidate) === session.browser_url;
        }

        return repositorySessionProvider(candidate) === session.provider
          && repositorySessionModel(candidate) === session.model
          && (repositorySessionEndpoint(candidate) ?? '') === (session.endpoint ?? '');
      });

      if (matches.length !== 1) return session;

      const repositorySession = matches[0];
      return {
        ...session,
        transport: repositorySession.transport,
        lifecycle: repositorySession.lifecycle,
        provider: repositorySessionProvider(repositorySession),
        model: repositorySessionModel(repositorySession),
        endpoint: repositorySessionEndpoint(repositorySession),
        browser_url: repositorySessionBrowserUrl(repositorySession),
        source_mode: 'existing',
        repository_session_id: repositorySession.id,
      };
    }),
  };
}

export function InferenceSessionsPanel(props: InferenceSessionsPanelProps) {
  const { opened, value, stageTypes, repoRef = null, runId = null, busy = false, status = null, onCancel, onSave } = props;
  const [panel, setPanel] = useState<InferenceConfigPanel>(() => emptyPanel());
  const structuralStagesLoading = stageTypes.length === 0 && Object.keys(recordValue(value.stage_sessions)).length > 0;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [repositorySessions, setRepositorySessions] = useState<RepositoryInferenceSession[]>([]);
  const [repositoryActionBusy, setRepositoryActionBusy] = useState<string | null>(null);
  const [providerModels, setProviderModels] = useState<Record<string, string[]>>({});
  const [providerModelsLoading, setProviderModelsLoading] = useState<Record<string, boolean>>({});
  const providerConfigs = Array.from(new Set(panel.sessions
    .filter((session) => session.source_mode === 'new' && session.transport === 'api')
    .map((session) => JSON.stringify([session.provider || 'openai', session.endpoint || '']))));
  const providerConfigsKey = providerConfigs.join('|');
  const newSessions = panel.sessions.filter((session) => session.source_mode === 'new' && !session.repository_session_id);
  const existingSessions = panel.sessions.filter((session) => session.source_mode === 'existing' || Boolean(session.repository_session_id));
  const hasIncompleteExistingBinding = existingSessions.some((session) => !session.repository_session_id?.trim());
  const hasDuplicateSessionNames = new Set(panel.sessions.map((session) => session.name.trim()).filter(Boolean)).size !== panel.sessions.filter((session) => session.name.trim()).length;
  const hasInvalidStageMapping = panel.stage_mappings.some((mapping) => !panel.sessions.some((session) => session.name.trim() && session.name === mapping.session));

  useEffect(() => {
    if (!opened || structuralStagesLoading) return;
    setLoadError(null);
    setPanel(withSessionEditorIds(inferencePanelFromConfig(value, stageTypes)));
  }, [opened, structuralStagesLoading]);

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    const configs = providerConfigsKey ? providerConfigsKey.split('|') : [];
    setProviderModelsLoading(Object.fromEntries(configs.map((key) => [key, true])));
    for (const key of configs) {
      const [provider, endpoint] = JSON.parse(key) as [string, string];
      void listInferenceProviderModels(provider, endpoint)
        .then((response) => {
          if (!cancelled) setProviderModels((current) => ({ ...current, [key]: response.models }));
        })
        .catch(() => {
          if (!cancelled) setProviderModels((current) => ({ ...current, [key]: [] }));
        })
        .finally(() => {
          if (!cancelled) setProviderModelsLoading((current) => ({ ...current, [key]: false }));
        });
    }
    return () => { cancelled = true; };
  }, [opened, providerConfigsKey]);

  useEffect(() => {
    if (!opened || !repoRef?.trim()) {
      setRepositorySessions([]);
      return;
    }

    let cancelled = false;
    void listInferenceSessions(repoRef.trim(), runId)
      .then((response) => {
        if (cancelled) return;
        setRepositorySessions(response.sessions);
        setPanel((prev) => reconcileRepositorySessions(prev, response.sessions));
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [opened, repoRef, runId]);

  function updateSession(name: string, patch: Partial<InferenceConfigPanelSession>) {
    setPanel((prev) => ({
      ...prev,
      sessions: prev.sessions.map((session) => session.name === name && session.source_mode === 'new'
        ? { ...session, ...patch }
        : session),
    }));
  }

  function addSession() {
    setPanel((prev) => {
      if (prev.sessions.some((session) => session.source_mode === 'new' && !session.name.trim())) {
        return prev;
      }

      const session: InferenceConfigPanelSession = {
        editor_id: crypto.randomUUID(),
        name: '',
        transport: 'api',
        lifecycle: 'persistent',
        provider: 'openai',
        model: null,
        endpoint: '',
        provider_options: {},
        is_default: false,
        source_mode: 'new',
        repository_session_id: null,
      };
      return { ...prev, sessions: [...prev.sessions, session] };
    });
  }

  function removeSession(name: string) {
    setPanel((prev) => {
      const target = prev.sessions.find((session) => session.name === name);
      if (!target || target.source_mode !== 'new' || target.repository_session_id) return prev;
      return {
        ...prev,
        sessions: prev.sessions.filter((session) => session.name !== name),
        stage_mappings: prev.stage_mappings.map((mapping) => mapping.session === name
          ? { ...mapping, session: '' }
          : mapping),
      };
    });
  }

  function changeTransport(sessionName: string, value: string | null) {
    const session = panel.sessions.find((item) => item.name === sessionName && item.source_mode === 'new');
    if (!session) return;

    if (value === 'browser') {
      updateSession(sessionName, {
        transport: 'browser',
        provider: null,
        model: null,
        endpoint: null,
        browser_url: session.browser_url ?? '',
      });
      return;
    }

    updateSession(sessionName, {
      transport: 'api',
      provider: session.provider || 'openai',
      model: session.model || 'gpt-4.1',
      endpoint: session.endpoint || '',
      browser_url: null,
    });
  }

  function useRepositorySession(repositorySession: RepositoryInferenceSession) {
    setPanel((prev) => {
      if (prev.sessions.some((session) => session.repository_session_id === repositorySession.id)) {
        return prev;
      }

      const reconciled = reconcileRepositorySessions(prev, [repositorySession]);
      if (reconciled.sessions.some((session) => session.repository_session_id === repositorySession.id)) {
        return reconciled;
      }

      const session: InferenceConfigPanelSession = {
        editor_id: crypto.randomUUID(),
        name: repositorySession.id,
        transport: repositorySession.transport,
        lifecycle: repositorySession.lifecycle,
        provider: repositorySessionProvider(repositorySession),
        model: repositorySessionModel(repositorySession),
        endpoint: repositorySessionEndpoint(repositorySession),
        provider_options: {},
        browser_url: repositorySessionBrowserUrl(repositorySession),
        is_default: prev.sessions.length === 0,
        source_mode: 'existing',
        repository_session_id: repositorySession.id,
      };

      return {
        ...prev,
        sessions: [...prev.sessions, session],
      };
    });
  }

  function removeRepositorySessionFromWorkflow(sessionId: string) {
    setPanel((prev) => {
      const removedNames = new Set(
        prev.sessions
          .filter((session) => session.repository_session_id === sessionId)
          .map((session) => session.name),
      );

      return {
        ...prev,
        sessions: prev.sessions.filter((session) => session.repository_session_id !== sessionId),
        stage_mappings: prev.stage_mappings.map((mapping) => removedNames.has(mapping.session)
          ? { ...mapping, session: '' }
          : mapping),
      };
    });
  }

  async function archiveRepositorySession(sessionId: string) {
    if (!runId?.trim()) return;
    setRepositoryActionBusy(sessionId);
    setLoadError(null);
    try {
      const response = await archiveInferenceSession(runId.trim(), sessionId);
      setRepositorySessions(response.sessions);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setRepositoryActionBusy(null);
    }
  }

  async function save() {
    const reconciled = reconcileRepositorySessions(panel, repositorySessions);
    if (new Set(reconciled.sessions.map((session) => session.name.trim())).size !== reconciled.sessions.length) {
      setLoadError('Session names must be unique.');
      return;
    }
    if (reconciled.stage_mappings.some((mapping) => !reconciled.sessions.some((session) => session.name === mapping.session))) {
      setLoadError('Every stage must reference an available session.');
      return;
    }
    await onSave(inferenceConfigFromPanel(reconciled));
  }

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap">
        <Stack gap={2}>
          <Title order={4}>Inference</Title>
          <Text size="sm" c="dimmed">Define the inference sessions this workflow uses, then bind stages to them.</Text>
        </Stack>
        <Group gap="xs">
          <Badge variant="light">{panel.stage_mappings.length} stages</Badge>
          <Badge color="blue" variant="light">{repositorySessions.length} existing</Badge>
        <Badge variant="light">{newSessions.length} new</Badge>
          <Button size="xs" variant="light" onClick={addSession}>Add session</Button>
        </Group>
      </Group>

      {loadError ? <Alert color="red">{loadError}</Alert> : null}

      <Card withBorder>
        <Stack gap="md">
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <Stack gap={2}>
              <Title order={5}>Repository sessions</Title>
              <Text size="xs" c="dimmed">Repository sessions are immutable. New configurations become repository sessions when their mapped stages execute.</Text>
            </Stack>
            <Badge variant="light">{repositorySessions.length} available</Badge>
          </Group>

          {!repoRef?.trim() ? (
            <Alert color="gray">Select a repository to view its inference sessions.</Alert>
          ) : repositorySessions.length === 0 ? (
            <Alert color="gray">No repository sessions have been created. Add a new definition and map a stage to create one on execution.</Alert>
          ) : (
            <ScrollArea.Autosize mah={360} type="auto" offsetScrollbars>
              <Stack gap="xs">
                {repositorySessions.map((repositorySession) => {
                const workflowSessions = panel.sessions.filter((session) => session.repository_session_id === repositorySession.id);
                const isUsed = panel.stage_mappings.some((mapping) => workflowSessions.some((session) => session.name === mapping.session));
                const lastUsed = repositorySession.last_used_at || repositorySession.updated_at;

                return (
                  <Card key={repositorySession.id} withBorder padding="sm">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Stack gap={3}>
                        <Group gap="xs">
                          <Text size="sm" fw={600}>{repositorySession.title}</Text>
                          <Badge variant="light">{repositorySession.transport === 'browser' ? 'Browser' : 'API'}</Badge>
                          <Badge color={repositorySession.lifecycle === 'non_persistent' ? 'orange' : 'gray'} variant="light">
                            {repositorySession.lifecycle === 'non_persistent' ? 'Non-persistent' : 'Persistent'}
                          </Badge>
                          {isUsed ? <Badge color="green" variant="light">Mapped to workflow</Badge> : null}
                        </Group>
                        <Text size="xs" c="dimmed">{repositorySession.id}</Text>
                        <Text size="xs" c="dimmed">Last used {lastUsed}</Text>
                        {repositorySession.transport === 'api' ? (
                          <Text size="xs" c="dimmed">
                            {[repositorySessionProvider(repositorySession), repositorySessionModel(repositorySession)].filter(Boolean).join(' · ')}
                          </Text>
                        ) : null}
                        <RepositorySessionUsage session={repositorySession} />
                        {isUsed ? (
                          <Text size="xs" c="dimmed">Workflow session: {workflowSessions.map((session) => session.name).join(', ')}</Text>
                        ) : null}
                      </Stack>

                      <Group gap="xs">
                        {isUsed ? (
                          <Button
                            size="xs"
                            variant="default"
                            onClick={() => removeRepositorySessionFromWorkflow(repositorySession.id)}
                          >
                            Remove from workflow
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="light"
                            onClick={() => useRepositorySession(repositorySession)}
                          >
                            Use in workflow
                          </Button>
                        )}
                        <Button
                          size="xs"
                          color="red"
                          variant="subtle"
                          onClick={() => void archiveRepositorySession(repositorySession.id)}
                          loading={repositoryActionBusy === repositorySession.id}
                          disabled={isUsed || !runId?.trim() || repositoryActionBusy !== null}
                        >
                          Archive
                        </Button>
                      </Group>
                    </Group>
                  </Card>
                );
                })}
              </Stack>
            </ScrollArea.Autosize>
          )}
        </Stack>
      </Card>

      {panel.sessions.length === 0 ? (
        <Alert color="gray">Add an inference session to configure this workflow.</Alert>
      ) : (
        <Stack gap="md">
          {newSessions.map((session, sessionIndex) => {
            const existingSessionId = session.repository_session_id ?? null;
            const isExisting = session.source_mode === 'existing' || Boolean(existingSessionId);
            const repositorySession = isExisting
              ? repositorySessions.find((candidate) => candidate.id === existingSessionId) ?? null
              : null;

            return (
              <Card key={session.editor_id} withBorder>
                <Stack gap="md">
                  <Group justify="space-between" align="flex-start" wrap="wrap">
                    <Stack gap={1}>
                      <Group gap="xs">
                        <Title order={5}>{session.name}</Title>
                        <Badge color={isExisting ? 'violet' : 'blue'} variant="light">
                          {isExisting ? 'Existing' : 'New'}
                        </Badge>
                      </Group>
                      <Text size="xs" c="dimmed">
                        {isExisting ? 'Existing repository session' : 'New session definition · created when the mapped stage executes'}
                      </Text>
                    </Stack>
                    {session.source_mode === 'new' && !session.repository_session_id ? (
                      <Button size="xs" color="red" variant="subtle" onClick={() => removeSession(session.name)}>Remove</Button>
                    ) : null}
                  </Group>


                  {isExisting ? (
                    <Stack gap="xs">
                      <Group gap="xs">
                        <Badge color="violet" variant="light">Existing repository session</Badge>
                        <Badge variant="light">{repositorySession?.transport === 'browser' ? 'Browser' : repositorySession?.transport === 'api' ? 'API' : session.transport === 'browser' ? 'Browser' : 'API'}</Badge>
                        <Badge variant="light">{(repositorySession?.lifecycle ?? session.lifecycle) === 'non_persistent' ? 'Non-persistent' : 'Persistent'}</Badge>
                      </Group>
                      <Text size="sm" fw={600}>{repositorySession?.title ?? session.name}</Text>
                      <Text size="xs" c="dimmed">{existingSessionId}</Text>
                      <Alert color="gray">Existing session configuration is read-only. Create a new session and change stage mappings to use different inference settings.</Alert>
                    </Stack>
                  ) : (
                    <Stack gap="md">
                      <TextInput
                        label="Session name"
                        value={session.name}
                        placeholder="Enter a session name"
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setPanel((prev) => ({
                            ...prev,
                            sessions: prev.sessions.map((candidate) => candidate === session
                              ? { ...candidate, name: value }
                              : candidate),
                            stage_mappings: prev.stage_mappings.map((mapping) => mapping.session === session.name
                              ? { ...mapping, session: value }
                              : mapping),
                          }));
                        }}
                      />

                      <SimpleGrid cols={{ base: 1, sm: 2 }}>
                        <Select
                          label="Transport"
                          value={session.transport === 'browser' ? 'browser' : 'api'}
                          onChange={(value) => changeTransport(session.name, value)}
                          data={[
                            { value: 'api', label: 'API' },
                            { value: 'browser', label: 'Browser' },
                          ]}
                          allowDeselect={false}
                        />
                        <Select
                          label="Lifecycle"
                          value={session.lifecycle === 'non_persistent' ? 'non_persistent' : 'persistent'}
                          onChange={(value) => updateSession(session.name, {
                            lifecycle: value === 'non_persistent' ? 'non_persistent' : 'persistent',
                          })}
                          data={[
                            { value: 'persistent', label: 'Persistent' },
                            { value: 'non_persistent', label: 'Non-persistent' },
                          ]}
                          allowDeselect={false}
                        />
                      </SimpleGrid>

                      {session.transport === 'browser' ? (
                        <TextInput
                          label="Browser URL"
                          value={session.browser_url ?? ''}
                          onChange={(event) => updateSession(session.name, { browser_url: event.currentTarget.value })}
                          placeholder="https://website.com/"
                        />
                      ) : (
                        <SimpleGrid cols={{ base: 1, sm: 2 }}>
                          <Select
                            label="Provider"
                            value={session.provider || 'openai'}
                            onChange={(value) => {
                              const provider = value || 'openai';
                              updateSession(session.name, {
                                provider,
                                model: null,
                                endpoint: provider === 'openai' ? null : session.endpoint,
                                provider_options: provider === 'truefoundry' ? { api: 'chat_completions' } : {},
                              });
                            }}
                            data={[
                              { value: 'openai', label: 'OpenAI' },
                              { value: 'anthropic', label: 'Anthropic' },
                              { value: 'truefoundry', label: 'TrueFoundry' },
                            ]}
                            allowDeselect={false}
                          />
                          {session.provider === 'truefoundry' ? (
                            <Select
                              label="API"
                              value={typeof session.provider_options?.api === 'string' ? session.provider_options.api : 'chat_completions'}
                              onChange={(value) => updateSession(session.name, {
                                provider_options: {
                                  ...session.provider_options,
                                  api: value || 'chat_completions',
                                },
                              })}
                              data={[
                                { value: 'chat_completions', label: 'Chat Completions' },
                                { value: 'responses', label: 'Responses' },
                              ]}
                              allowDeselect={false}
                            />
                          ) : null}
                          <Select
                            label="Model"
                            value={session.model ?? null}
                            onChange={(value) => updateSession(session.name, { model: value })}
                            data={Array.from(new Set([
                              ...(providerModels[JSON.stringify([session.provider || 'openai', session.endpoint || ''])] || []),
                              ...(session.model ? [session.model] : []),
                            ])).map((model) => ({ value: model, label: model }))}
                            searchable
                            disabled={providerModelsLoading[JSON.stringify([session.provider || 'openai', session.endpoint || ''])] === true}
                            nothingFoundMessage="No models found"
                            allowDeselect={false}
                          />
                          {session.provider !== 'openai' ? (
                            <TextInput
                              label="Endpoint"
                              value={session.endpoint ?? ''}
                              onChange={(event) => updateSession(session.name, { endpoint: event.currentTarget.value })}
                              placeholder={session.provider === 'truefoundry' ? 'https://gateway.truefoundry.ai' : 'Provider API base URL'}
                            />
                          ) : null}
                        </SimpleGrid>
                      )}
                    </Stack>
                  )}
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}

      <Card withBorder>
        <Stack gap="md">
          <Stack gap={2}>
            <Title order={5}>Stage mappings</Title>
            <Text size="xs" c="dimmed">Map each inference-enabled workflow stage to one of the sessions selected for this workflow.</Text>
          </Stack>

          {panel.stage_mappings.length === 0 ? (
            <Alert color="gray">No inference-enabled stages are present in this workflow.</Alert>
          ) : panel.sessions.length === 0 ? (
            <Alert color="yellow">Add or select a workflow inference session before mapping stages.</Alert>
          ) : (
            <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="sm">
              {panel.stage_mappings.map((mapping) => (
                <Select
                  key={mapping.stage_type}
                  label={mapping.stage_type.toUpperCase()}
                  value={mapping.session}
                  onChange={(value) => {
                    if (!value) return;
                    setPanel((prev) => ({
                      ...prev,
                      stage_mappings: prev.stage_mappings.map((candidate) => candidate.stage_type === mapping.stage_type
                        ? { ...candidate, session: value }
                        : candidate),
                    }));
                  }}
                  data={panel.sessions
                    .filter((session) => session.name.trim())
                    .map((session) => {
                      const repositorySession = session.repository_session_id
                        ? repositorySessions.find((candidate) => candidate.id === session.repository_session_id)
                        : null;
                      return {
                        value: session.name,
                        label: repositorySession
                          ? `${repositorySession.title} · existing`
                          : `${session.name} · new`,
                      };
                    })}
                  allowDeselect={false}
                />
              ))}
            </SimpleGrid>
          )}
        </Stack>
      </Card>

      {hasDuplicateSessionNames ? (
        <Alert color="red">Session names must be unique.</Alert>
      ) : null}

      {hasInvalidStageMapping ? (
        <Alert color="red">Every stage must reference an available session or new session definition.</Alert>
      ) : null}

      {hasIncompleteExistingBinding ? (
        <Alert color="yellow">Every existing session binding must reference a repository session.</Alert>
      ) : null}

      {status ? <Alert color={status.toLowerCase().includes('saved') ? 'green' : 'red'}>{status}</Alert> : null}

      <Group justify="flex-end">
        <Button size="xs" variant="default" onClick={onCancel}>Cancel</Button>
        <Button
          size="xs"
          onClick={() => void save()}
          loading={busy || structuralStagesLoading}
          disabled={
            structuralStagesLoading
            || hasIncompleteExistingBinding
            || hasDuplicateSessionNames
            || hasInvalidStageMapping
            || newSessions.some((session) => !session.name.trim())
            || panel.stage_mappings.some((mapping) => !mapping.session.trim())
          }
        >
          Save
        </Button>
      </Group>
    </Stack>
  );
}
