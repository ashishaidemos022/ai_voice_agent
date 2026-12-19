import { supabase } from './supabase';
import { mcpApiClient } from './mcp-api-client';
import { normalizeMCPArguments, JSONSchema, resolveSchemaDefinition } from './mcp-normalizer';
import { triggerN8NWebhook } from './n8n-service';
import { buildN8NToolName, normalizeIdentifier } from './tool-utils';
import { normalizeUsage, recordUsageEvent } from './usage-tracker';
import { runRagAugmentation } from './rag-service';
import type { RagMode } from '../types/rag';
import { DEFAULT_ADAPTER_SYSTEM_PROMPT } from '../../shared/adapter-system-prompt';
import { estimateInklingSmallCostUsd } from './model-route-metrics';
import { applyEvalContext } from '../../shared/voice-eval/eval-context';
import { getActiveEvalContext } from './voice-eval/eval-context';
import { IRS_TOOL_DESCRIPTION, IRS_TOOL_NAME, IRS_TOOL_PARAMETERS, redactIrsCredentials } from '../../shared/irs-resolution';
import {
  HEALTHCARE_TOOL_DESCRIPTION,
  HEALTHCARE_TOOL_NAME,
  HEALTHCARE_TOOL_PARAMETERS
} from '../../shared/healthcare-demo';
import {
  ID_VERIFICATION_TOOL_DESCRIPTION,
  ID_VERIFICATION_TOOL_NAME,
  ID_VERIFICATION_TOOL_PARAMETERS,
  redactIdVerificationParams
} from '../../shared/id-verification';
import { BILL_DEMO_RPC, BILL_DEMO_TOOLS, BILL_DEMO_WORKFLOW, isBillDemoTool, redactBillDemoParams } from '../../shared/bill-demo';

/** Tools whose arguments carry credentials or personal data. */
export function isSensitiveTool(name: string): boolean {
  return name === IRS_TOOL_NAME || name === ID_VERIFICATION_TOOL_NAME || isBillDemoTool(name);
}

/** Arguments safe to log, store in va_tool_executions, or show in the on-screen tool feed. */
export function redactSensitiveToolParams<T>(name: string, params: T): T | Record<string, unknown> {
  if (name === IRS_TOOL_NAME) return redactIrsCredentials(params);
  if (name === ID_VERIFICATION_TOOL_NAME) return redactIdVerificationParams(params);
  if (isBillDemoTool(name)) return redactBillDemoParams(params);
  return params;
}

export interface Tool {
  name: string;
  description: string;
  parameters: JSONSchema;
  execute: (params: any) => Promise<any>;
  executionType: 'mcp' | 'webhook' | 'client';
  connectionId?: string;
  source?: 'mcp' | 'n8n' | 'client';
  metadata?: Record<string, any>;
}

export let mcpTools: Tool[] = [];
const runtimeClientTools = new Map<string, Tool>();
let selectedMcpToolNames: string[] | null = null;
let selectedWebhookToolNames: string[] | null = null;
let selectedClientToolNames: string[] | null = null;

export type SerializedToolDefinition = {
  name: string;
  description?: string | null;
  parameters?: JSONSchema | null;
  execution_type: 'mcp' | 'webhook' | 'client';
  connection_id?: string | null;
  metadata?: Record<string, any> | null;
  source?: 'mcp' | 'n8n' | null;
  owner_user_id?: string | null;
};

type WebhookParameterDefinition = {
  key: string;
  label?: string;
  description?: string;
  type?: 'string' | 'number' | 'integer' | 'boolean';
  required?: boolean;
  example?: string;
};

interface N8NSelectionInfo {
  integrationId: string;
  metadata?: Record<string, any>;
}

interface ToolSelectionState {
  mcpToolNames: string[] | null;
  n8nToolNames: string[] | null;
  n8nSelections: N8NSelectionInfo[];
  clientToolNames: string[] | null;
  clientSelections: { toolName: string; metadata?: Record<string, any> }[];
}

const WEB_SEARCH_TOOL_NAME = 'web_search';
const IT_POLICY_TOOL_NAME = 'search_it_policy';
const IT_ASSET_TOOL_NAME = 'lookup_it_assets';
const WEB_SEARCH_DEFAULTS = {
  max_results: 5,
  time_range: 'any',
  snippets_only: true,
  allowed_domains: [] as string[]
};

function mergeRuntimeClientTools(tools: Tool[]): Tool[] {
  const runtimeNames = new Set(runtimeClientTools.keys());
  return [
    ...tools.filter((tool) => !runtimeNames.has(tool.name)),
    ...runtimeClientTools.values()
  ];
}

function includeRuntimeClientToolSelections(): void {
  if (selectedClientToolNames === null) return;
  selectedClientToolNames = Array.from(new Set([
    ...selectedClientToolNames,
    ...runtimeClientTools.keys()
  ]));
}

function buildWebSearchQuery(query: string, allowedDomains: string[], timeRange?: string) {
  const trimmed = query.trim();
  if (!allowedDomains.length && (!timeRange || timeRange === 'any')) return trimmed;
  const domainClause = allowedDomains.length
    ? `(${allowedDomains.map((domain) => `site:${domain}`).join(' OR ')})`
    : '';
  const timeClause = timeRange && timeRange !== 'any' ? `past ${timeRange}` : '';
  return [trimmed, domainClause, timeClause].filter(Boolean).join(' ');
}

async function executeWebSearch(params: any, defaults?: Record<string, any>) {
  const mergedDefaults = { ...WEB_SEARCH_DEFAULTS, ...(defaults || {}) };
  const query = typeof params?.query === 'string' ? params.query : '';
  if (!query.trim()) {
    throw new Error('Missing query for web search');
  }

  const allowedDomains = Array.isArray(params?.allowed_domains)
    ? params.allowed_domains.filter((domain: any) => typeof domain === 'string' && domain.trim())
    : mergedDefaults.allowed_domains;
  const maxResults = Number.isFinite(params?.max_results) ? Number(params.max_results) : mergedDefaults.max_results;
  const timeRange = typeof params?.time_range === 'string' ? params.time_range : mergedDefaults.time_range;
  const snippetsOnly = typeof params?.snippets_only === 'boolean' ? params.snippets_only : mergedDefaults.snippets_only;

  const searchQuery = buildWebSearchQuery(query, allowedDomains, timeRange);

  const { data, error } = await supabase.functions.invoke('openai-web-search', {
    body: {
      query: `Search the web for: ${searchQuery}\nReturn the top ${maxResults} results with title, URL, and snippet.`
    }
  });
  if (error) throw new Error(error.message || 'Web search failed');
  const usage = normalizeUsage(data?.usage);
  if (usage) {
    const { data: vaUser } = await supabase.from('va_users').select('id').maybeSingle();
    await recordUsageEvent({
      userId: vaUser?.id,
      source: 'web_search',
      model: data?.model || 'gpt-5.6-luna',
      usage,
      metadata: {
        tool_name: WEB_SEARCH_TOOL_NAME,
        max_results: maxResults,
        time_range: timeRange,
        snippets_only: snippetsOnly,
        allowed_domains: allowedDomains
      }
    });
  }
  return {
    query: searchQuery,
    allowed_domains: allowedDomains,
    max_results: maxResults,
    time_range: timeRange,
    snippets_only: snippetsOnly,
    response: data
  };
}

function enterpriseITSupportTools(selection: ToolSelectionState | null): Tool[] {
  const selected = new Set(selection?.clientToolNames || []);
  const tools: Tool[] = [];
  if (selected.has(IT_POLICY_TOOL_NAME)) {
    tools.push({
      name: IT_POLICY_TOOL_NAME,
      description: 'Retrieve approved enterprise IT policy passages. Use this for security, access, identity, lost-device, and hardware procedures before recommending action.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'A short policy search such as "lost stolen corporate device".' } },
        required: ['query'],
        additionalProperties: false
      },
      executionType: 'client',
      source: 'client',
      metadata: { source: 'Ashish_Retail.it_policy_articles', retrieval: 'full-text' },
      execute: async (params: any) => {
        const query = `${params?.query || ''}`.trim();
        if (!query) throw new Error('Policy search query is required');
        const { data, error } = await supabase.rpc('search_it_policy', { query });
        if (error) throw error;
        return data;
      }
    });
  }
  if (selected.has(IT_ASSET_TOOL_NAME)) {
    tools.push({
      name: IT_ASSET_TOOL_NAME,
      description: 'Look up the synthetic employee and currently assigned managed devices in the live IT asset registry. Use only an employee number or work email supplied by the user.',
      parameters: {
        type: 'object',
        properties: { employee_reference: { type: 'string', description: 'Employee number such as EMP-1042, or a work email.' } },
        required: ['employee_reference'],
        additionalProperties: false
      },
      executionType: 'client',
      source: 'client',
      metadata: { source: 'Ashish_Retail.it_employees + it_assets', synthetic: true },
      execute: async (params: any) => {
        const employeeReference = `${params?.employee_reference || ''}`.trim();
        if (!employeeReference) throw new Error('Employee reference is required');
        const { data, error } = await supabase.rpc('lookup_it_assets', { employee_reference: employeeReference });
        if (error) throw error;
        return data || { employee: null, assets: [], synthetic: true };
      }
    });
  }
  return tools;
}

function healthcarePatientAccessTools(selection: ToolSelectionState | null): Tool[] {
  const selected = new Set(selection?.clientToolNames || []);
  if (!selected.has(HEALTHCARE_TOOL_NAME)) return [];
  return [{
    name: HEALTHCARE_TOOL_NAME,
    description: HEALTHCARE_TOOL_DESCRIPTION,
    parameters: HEALTHCARE_TOOL_PARAMETERS as unknown as JSONSchema,
    executionType: 'client',
    source: 'client',
    metadata: {
      source: 'Ashish_EHR epic_* tables + TypeSafe Jev',
      workflow: 'identity-gated patient access'
    },
    execute: async (params: any) => {
      // Eval routing is applied here, after the LLM's params are logged, so the model never sees it.
      const { data, error } = await supabase.functions.invoke('healthcare-patient-access', {
        body: applyEvalContext(params, getActiveEvalContext())
      });
      if (error) throw new Error(error.message || 'Healthcare patient-access workflow failed');
      if (data?.error) throw new Error(data.error);
      return data;
    }
  }];
}

function idVerificationTools(selection: ToolSelectionState | null, configId: string): Tool[] {
  if (!selection?.clientToolNames?.includes(ID_VERIFICATION_TOOL_NAME)) return [];
  return [{
    name: ID_VERIFICATION_TOOL_NAME,
    description: ID_VERIFICATION_TOOL_DESCRIPTION,
    parameters: ID_VERIFICATION_TOOL_PARAMETERS as unknown as JSONSchema,
    executionType: 'client',
    source: 'client',
    metadata: { workflow: 'drivers-license-verification', source: 'va_dl_registry' },
    execute: async (params: Record<string, unknown>) => {
      // The database decides; it returns only an outcome and caller-safe wording.
      const flags = Array.isArray(params?.visual_flags) ? params.visual_flags.map(String) : [];
      const { data, error } = await supabase.rpc('verify_drivers_license', {
        license_number: String(params?.license_number ?? ''),
        issuing_state: String(params?.issuing_state ?? ''),
        first_name: String(params?.first_name ?? ''),
        last_name: String(params?.last_name ?? ''),
        date_of_birth: String(params?.date_of_birth ?? ''),
        expiration_date: String(params?.expiration_date ?? ''),
        issue_date: params?.issue_date ? String(params.issue_date) : null,
        document_discriminator: params?.document_discriminator ? String(params.document_discriminator) : null,
        read_confidence: String(params?.read_confidence ?? 'medium'),
        tilt_check_done: Boolean(params?.tilt_check_done),
        visual_flags: flags,
        config_id: configId
      });
      if (error) throw new Error(error.message || 'License verification failed');
      return data;
    }
  }];
}

/** Harbor Mobile bill demo: each tool is one database function that verifies and decides. */
function billDemoTools(selection: ToolSelectionState | null, configId: string): Tool[] {
  const selected = new Set(selection?.clientToolNames || []);
  return BILL_DEMO_TOOLS.filter((definition) => selected.has(definition.name)).map((definition) => ({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters as unknown as JSONSchema,
    executionType: 'client' as const,
    source: 'client' as const,
    metadata: { workflow: BILL_DEMO_WORKFLOW, rpc: BILL_DEMO_RPC[definition.name] },
    execute: async (params: Record<string, unknown>) => {
      const args: Record<string, unknown> = { config_id: configId };
      for (const key of Object.keys(definition.parameters.properties)) {
        if (params?.[key] !== undefined && params?.[key] !== null && params?.[key] !== '') args[key] = params[key];
      }
      if (typeof args.total_read === 'string') args.total_read = Number(String(args.total_read).replace(/[^0-9.]/g, '')) || null;
      const { data, error } = await supabase.rpc(BILL_DEMO_RPC[definition.name], args);
      if (error) throw new Error(error.message || 'Billing lookup failed');
      return data;
    }
  }));
}

function irsResolutionTools(selection: ToolSelectionState | null, configId: string): Tool[] {
  if (!selection?.clientToolNames?.includes(IRS_TOOL_NAME)) return [];
  return [{
    name: IRS_TOOL_NAME, description: IRS_TOOL_DESCRIPTION,
    parameters: IRS_TOOL_PARAMETERS as unknown as JSONSchema,
    executionType: 'client', source: 'client', metadata: { workflow: 'irs-resolution', decision_model: 'jev-latest' },
    execute: async (params: any) => {
      const { data, error } = await supabase.functions.invoke('irs-notice-resolution', { body: { ...params, config_id: configId } });
      if (error || data?.error) throw new Error(data?.error || error?.message || 'IRS workflow failed');
      return data;
    }
  }];
}

export interface ToolExecutionContext {
  sessionId?: string;
  chatSessionId?: string;
  messageId?: string;
  chatMessageId?: string;
}

function findToolSchemaBySlug(slug?: string): Tool | undefined {
  if (!slug) return undefined;
  const normalizedSlug = normalizeIdentifier(slug);
  return mcpTools.find(tool => normalizeIdentifier(tool.name) === normalizedSlug);
}

function getFallbackSchemaForSlug(slug: string): JSONSchema | undefined {
  const lower = slug.toLowerCase();
  const isEmailTool = lower.includes('email') || lower.includes('mail');
  const isSendLike = /send|compose|draft|reply|forward/.test(lower);
  const isFetchLike = /fetch|list|get/.test(lower);

  if (isEmailTool && isSendLike && !isFetchLike) {
    return {
      type: 'object',
      properties: {
        recipient_email: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        cc: { type: 'string' },
        bcc: { type: 'string' }
      },
      required: ['recipient_email', 'body']
    };
  }
  return undefined;
}

function getSchemaForChildTool(slug: string): JSONSchema | undefined {
  const matchingTool = findToolSchemaBySlug(slug);
  if (matchingTool) return matchingTool.parameters;
  const fallback = getFallbackSchemaForSlug(slug);
  if (fallback) {
    console.log('[MCP] Using fallback schema for nested tool', { slug });
  }
  return fallback;
}

function getChildToolArrayKey(params: Record<string, any>): { key: 'tools' | 'tool_calls'; list: any[] } | null {
  if (Array.isArray(params.tools)) {
    return { key: 'tools', list: params.tools };
  }
  if (Array.isArray(params.tool_calls)) {
    return { key: 'tool_calls', list: params.tool_calls };
  }
  return null;
}

function pickArgumentsPayload(toolCall: Record<string, any>): { key: string; value: any } | null {
  if (toolCall.parameters !== undefined) {
    return { key: 'parameters', value: toolCall.parameters };
  }
  if (toolCall.arguments !== undefined) {
    return { key: 'arguments', value: toolCall.arguments };
  }
  if (toolCall.args !== undefined) {
    return { key: 'args', value: toolCall.args };
  }
  return null;
}

function normalizeNestedToolCalls(
  parentToolName: string,
  params: Record<string, any>
): Record<string, any> {
  if (!params || typeof params !== 'object') return params;

  const toolArrayInfo = getChildToolArrayKey(params);
  if (!toolArrayInfo) return params;

  const normalizedTools = toolArrayInfo.list.map((toolCall: any, index: number) => {
    if (!toolCall || typeof toolCall !== 'object') return toolCall;
    const slug: string | undefined =
      toolCall.tool_slug || toolCall.toolName || toolCall.tool_name || toolCall.slug;
    const argsInfo = pickArgumentsPayload(toolCall);
    const rawArgs = argsInfo?.value;

    if (!slug || rawArgs === undefined || !argsInfo) {
      return toolCall;
    }

    const schema = getSchemaForChildTool(slug);

    if (!schema) {
      console.warn('[MCP] Nested tool schema not found', { parentTool: parentToolName, childTool: slug });
      return toolCall;
    }

    console.log('[MCP] Normalizing nested tool call', {
      parentTool: parentToolName,
      childTool: slug,
      index,
      schemaKeys: schema?.properties ? Object.keys(schema.properties) : []
    });

    const normalizedArgs = normalizeMCPArguments(slug, schema, rawArgs);

    const updatedCall: Record<string, any> = {
      ...toolCall,
      [argsInfo.key]: normalizedArgs
    };

    if (argsInfo.key !== 'parameters' && toolCall.parameters !== undefined) {
      updatedCall.parameters = normalizedArgs;
    }
    if (argsInfo.key !== 'arguments' && toolCall.arguments !== undefined) {
      updatedCall.arguments = normalizedArgs;
    }
    if (argsInfo.key !== 'args' && toolCall.args !== undefined) {
      updatedCall.args = normalizedArgs;
    }

    return updatedCall;
  });

  return { ...params, [toolArrayInfo.key]: normalizedTools };
}

export function getToolByName(name: string): Tool | undefined {
  const directMatch = mcpTools.find(tool => tool.name === name);
  if (directMatch) return directMatch;

  const normalizedName = normalizeIdentifier(name);
  return mcpTools.find(tool => normalizeIdentifier(tool.name) === normalizedName);
}

const TOOL_NAME_ALIASES: Record<string, string[]> = {
  run_query: ['execute_sql', 'query_database', 'query-database'],
  query_database: ['execute_sql', 'run_query', 'query-database'],
  execute_query: ['execute_sql', 'run_query', 'query_database']
};

function resolveToolWithAliases(name: string): Tool | undefined {
  const direct = getToolByName(name);
  if (direct) return direct;

  const normalized = normalizeIdentifier(name);
  const aliasCandidates = TOOL_NAME_ALIASES[normalized] || [];
  for (const alias of aliasCandidates) {
    const match = getToolByName(alias);
    if (match) return match;
  }

  if ((normalized.includes('query') || normalized.includes('sql')) && getToolByName('execute_sql')) {
    return getToolByName('execute_sql');
  }

  return undefined;
}

function filterToolsBySelection(tools: Tool[]): { tools: Tool[]; fellBack: boolean } {
  const filtered = tools.filter(tool => {
    if (tool.executionType === 'mcp') {
      if (selectedMcpToolNames === null) return true;
      return selectedMcpToolNames.includes(tool.name);
    }
    if (tool.executionType === 'webhook') {
      if (selectedWebhookToolNames === null) return true;
      return selectedWebhookToolNames.includes(tool.name);
    }
    if (tool.executionType === 'client') {
      if (selectedClientToolNames === null) return true;
      return selectedClientToolNames.includes(tool.name);
    }
    return true;
  });

  const hasMcpSelection = Array.isArray(selectedMcpToolNames) && (selectedMcpToolNames?.length ?? 0) > 0;
  const hasWebhookSelection = Array.isArray(selectedWebhookToolNames) && (selectedWebhookToolNames?.length ?? 0) > 0;
  const hasClientSelection = Array.isArray(selectedClientToolNames) && (selectedClientToolNames?.length ?? 0) > 0;
  const hasMcpMatch = filtered.some(tool => tool.executionType === 'mcp');
  const hasWebhookMatch = filtered.some(tool => tool.executionType === 'webhook');
  const hasClientMatch = filtered.some(tool => tool.executionType === 'client');

  const fellBack =
    (hasMcpSelection && !hasMcpMatch) ||
    (hasWebhookSelection && !hasWebhookMatch) ||
    (hasClientSelection && !hasClientMatch);
  return {
    tools: fellBack ? tools : filtered,
    fellBack
  };
}

export function getToolSchemas() {
  const { tools: filteredTools, fellBack } = filterToolsBySelection(mcpTools);

  if (fellBack) {
    console.warn('No matching tools for stored selection; defaulting to all available tools');
  }

  return filteredTools.map(tool => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters
  }));
}

export async function loadMCPTools(configId?: string, userId?: string): Promise<void> {
  try {
    let selectionState: ToolSelectionState | null = null;

    if (configId) {
      selectionState = await loadToolSelectionForConfig(configId, userId);
    } else {
      selectedMcpToolNames = null;
      selectedWebhookToolNames = null;
      selectedClientToolNames = null;
    }

    const { data: connections, error: connError } = await supabase
      .from('va_mcp_connections')
      .select('id')
      .eq('is_enabled', true)
      .eq('status', 'active');

    if (connError) {
      console.error('Failed to load MCP connections:', connError);
      return;
    }

    let registeredTools: Tool[] = [];

    if (connections && connections.length > 0) {
      const { data: tools, error: toolsError } = await supabase
        .from('va_mcp_tools')
        .select('*')
        .eq('is_enabled', true)
        .in('connection_id', connections.map(c => c.id));

      if (toolsError) {
        console.error('Failed to load MCP tools:', toolsError);
        return;
      }

      registeredTools = (tools || []).map((mcpTool: any) => ({
        name: mcpTool.tool_name,
        description: mcpTool.description,
        parameters: resolveSchemaDefinition(mcpTool.parameters_schema),
        executionType: 'mcp',
        connectionId: mcpTool.connection_id,
        source: 'client',
        execute: async (params: any) => {
          try {
            const result = await mcpApiClient.executeTool({
              connection_id: mcpTool.connection_id,
              tool_name: mcpTool.tool_name,
              parameters: params,
              user_id: mcpTool.user_id
            });

            if (!result.success) {
              throw new Error(result.error || 'MCP tool execution failed');
            }

            return result.data || result.result;
          } catch (error: any) {
            throw error;
          }
        }
      }));

      console.log(`✅ Loaded ${registeredTools.length} MCP tool(s) from ${connections.length} connection(s)`);
    } else {
      console.log('No active MCP connections found');
    }

    if (configId) {
      const n8nTools = await loadN8NWebhookTools(configId, selectionState);
      registeredTools = [...registeredTools, ...n8nTools];
      applyWebhookSelection(selectionState, n8nTools);
      registeredTools = [...registeredTools, ...enterpriseITSupportTools(selectionState)];
      registeredTools = [...registeredTools, ...healthcarePatientAccessTools(selectionState)];
      registeredTools = [...registeredTools, ...irsResolutionTools(selectionState, configId)];
      registeredTools = [...registeredTools, ...idVerificationTools(selectionState, configId)];
      registeredTools = [...registeredTools, ...billDemoTools(selectionState, configId)];
    } else {
      selectedWebhookToolNames = null;
    }

    const webSearchSelection = selectionState?.clientSelections?.find(
      (entry) => entry.toolName === WEB_SEARCH_TOOL_NAME
    );
    const webSearchDefaults = webSearchSelection?.metadata || WEB_SEARCH_DEFAULTS;
    registeredTools = [
      ...registeredTools,
      {
        name: WEB_SEARCH_TOOL_NAME,
        description: 'Search the web for grounded answers from specific websites.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query' },
            allowed_domains: {
              type: 'array',
              items: { type: 'string' },
              description: 'Restrict results to these domains'
            },
            max_results: { type: 'integer', description: 'Maximum number of results' },
            time_range: {
              type: 'string',
              enum: ['any', 'day', 'week', 'month', 'year'],
              description: 'Recency filter'
            },
            snippets_only: { type: 'boolean', description: 'Return snippets only' }
          },
          required: ['query']
        },
        executionType: 'client',
        source: 'mcp',
        metadata: webSearchDefaults,
        execute: async (params: any) => executeWebSearch(params, webSearchDefaults)
      }
    ];

    mcpTools = mergeRuntimeClientTools(registeredTools);
    includeRuntimeClientToolSelections();
  } catch (error) {
    console.error('Error loading MCP tools:', error);
    mcpTools = mergeRuntimeClientTools([]);
    selectedMcpToolNames = null;
    selectedWebhookToolNames = null;
    selectedClientToolNames = null;
  }
}

export function registerRagKnowledgeTool(config: {
  enabled: boolean;
  agentConfigId: string;
  ragMode: RagMode;
  spaceIds: string[];
  model?: string | null;
}): void {
  const toolName = 'search_knowledge_base';
  runtimeClientTools.delete(toolName);
  mcpTools = mcpTools.filter((tool) => tool.name !== toolName);
  if (!config.enabled || !config.spaceIds.length) return;
  const ragTool: Tool = {
    name: toolName,
    description: config.ragMode === 'guardrail'
      ? 'Search the approved knowledge base. Use this before answering questions that depend on company knowledge, and do not invent an answer when evidence is unavailable.'
      : 'Search the approved knowledge base for information relevant to the user request.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The question or lookup query' }
      },
      required: ['query'],
      additionalProperties: false
    },
    executionType: 'client',
    source: 'client',
    execute: async (params: any) => runRagAugmentation({
      agentConfigId: config.agentConfigId,
      query: `${params?.query || ''}`,
      ragMode: config.ragMode,
      spaceIds: config.spaceIds,
      model: config.model || undefined
    })
  };
  runtimeClientTools.set(toolName, ragTool);
  mcpTools.push(ragTool);
  if (selectedClientToolNames !== null && !selectedClientToolNames.includes(toolName)) {
    selectedClientToolNames = [...selectedClientToolNames, toolName];
  }
}

export function registerAdapterCheckpointTool(config: {
  enabled: boolean;
  jobId?: string | null;
  systemPrompt?: string | null;
  backend?: 'local' | 'tinker' | null;
}): void {
  const toolName = 'query_trained_checkpoint';
  runtimeClientTools.delete(toolName);
  mcpTools = mcpTools.filter((tool) => tool.name !== toolName);
  if (!config.enabled || !config.jobId) return;
  const jobId = config.jobId;
  const systemPrompt = config.systemPrompt?.trim() || DEFAULT_ADAPTER_SYSTEM_PROMPT;
  const adapterTool: Tool = {
    name: toolName,
    description: 'Ask the selected trained checkpoint for its specialized behavior or answer. Treat its output as trained model evidence, not as proof of live external facts or completed actions.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The complete user request' }
      },
      required: ['query'],
      additionalProperties: false
    },
    executionType: 'client',
    source: 'client',
    execute: async (params: any) => {
      const startedAt = performance.now();
      const query = `${params?.query || ''}`.trim();
      if (!query) throw new Error('Checkpoint query is required');
      const { data } = await supabase.auth.getSession();
      const accessToken = data.session?.access_token;
      if (!accessToken) throw new Error('Sign in again to invoke the trained checkpoint.');
      const response = await fetch(`/api/open-weight-training?jobId=${encodeURIComponent(jobId)}&action=completion`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: query }
          ],
          temperature: 0,
          max_tokens: 256
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Checkpoint request failed (${response.status})`);
      const answer = `${body.choices?.[0]?.message?.content || ''}`.trim();
      if (!answer) throw new Error('The trained checkpoint returned an empty answer.');
      const inputTokens = Number.isFinite(body.usage?.prompt_tokens) ? body.usage.prompt_tokens : null;
      const outputTokens = Number.isFinite(body.usage?.completion_tokens) ? body.usage.completion_tokens : null;
      const reportedCost = Number.isFinite(body.viaana?.cost_usd) ? body.viaana.cost_usd : null;
      const estimatedCost = config.backend === 'tinker'
        ? estimateInklingSmallCostUsd(inputTokens, outputTokens)
        : null;
      return {
        answer,
        model: body.model || null,
        checkpoint: jobId,
        _metrics: {
          latency_ms: Math.round(performance.now() - startedAt),
          provider_latency_ms: Number.isFinite(body.viaana?.latency_ms) ? body.viaana.latency_ms : null,
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cost_usd: reportedCost ?? estimatedCost,
          cost_kind: reportedCost != null ? 'reported' : estimatedCost != null ? 'estimated' : 'unavailable'
        }
      };
    }
  };
  runtimeClientTools.set(toolName, adapterTool);
  mcpTools.push(adapterTool);
  if (selectedClientToolNames !== null && !selectedClientToolNames.includes(toolName)) {
    selectedClientToolNames = [...selectedClientToolNames, toolName];
  }
}

export function registerToolsFromServer(serialized: SerializedToolDefinition[] | null | undefined) {
  if (!Array.isArray(serialized) || serialized.length === 0) {
    console.warn('[MCP] No serialized tools provided from server payload');
    mcpTools = [];
    selectedMcpToolNames = null;
    selectedWebhookToolNames = null;
    selectedClientToolNames = null;
    return;
  }

  const fallbackSchema: JSONSchema = {
    type: 'object',
    properties: {},
    additionalProperties: true
  };

  mcpTools = serialized.map((tool) => {
    const executionType = tool.execution_type;
    const resolvedSchema =
      tool.parameters && typeof tool.parameters === 'object'
        ? tool.parameters
        : fallbackSchema;
    const connectionId = tool.connection_id || undefined;
    const ownerUserId = tool.owner_user_id || undefined;
    const metadata = tool.metadata || undefined;
    return {
      name: tool.name,
      description: tool.description || '',
      parameters: resolvedSchema,
      executionType,
      connectionId,
      source: tool.source || undefined,
      metadata,
      execute:
        executionType === 'mcp'
          ? async (params: any) => {
              if (!connectionId) {
                throw new Error('MCP tool is missing connection information');
              }
              const userId = ownerUserId || (metadata as any)?.userId || (metadata as any)?.user_id || '';
              const result = await mcpApiClient.executeTool({
                connection_id: connectionId,
                tool_name: tool.name,
                parameters: params,
                user_id: userId
              });

              if (!result.success) {
                throw new Error(result.error || 'MCP tool execution failed');
              }

              return result.data || result.result;
            }
          : async () => {
              return {};
            }
    };
  });

  selectedMcpToolNames = mcpTools.filter((tool) => tool.executionType === 'mcp').map((tool) => tool.name);
  selectedWebhookToolNames = mcpTools
    .filter((tool) => tool.executionType === 'webhook')
    .map((tool) => tool.name);
  selectedClientToolNames = mcpTools
    .filter((tool) => tool.executionType === 'client')
    .map((tool) => tool.name);
}

const SELECTION_SENTINEL = '__none__';

export async function loadToolSelectionForConfig(
  configId: string,
  userId?: string
): Promise<ToolSelectionState | null> {
  try {
    const { data: selectedTools, error } = await supabase
      .from('va_agent_config_tools')
      .select('tool_name, tool_source, n8n_integration_id, metadata, user_id')
      .eq('config_id', configId);

    if (error) {
      console.error('Failed to load tool selection:', error);
      selectedMcpToolNames = null;
      selectedWebhookToolNames = null;
      selectedClientToolNames = null;
      return null;
    }

    const ownedTools =
      userId && selectedTools.some(tool => tool.user_id === userId)
        ? selectedTools.filter(tool => tool.user_id === userId)
        : selectedTools;

    console.log('[tools] Loaded tool selections', {
      configId,
      requestedUserId: userId,
      rowCount: selectedTools.length,
      ownedCount: ownedTools.length
    });

    const nonSentinel = ownedTools.filter(tool => tool.tool_name !== SELECTION_SENTINEL);
    const hasSentinel = ownedTools.some(tool => tool.tool_name === SELECTION_SENTINEL);

    if (nonSentinel.length === 0) {
      selectedMcpToolNames = [];
      selectedWebhookToolNames = [];
      selectedClientToolNames = [];
      console.log('🔧 Tool selection explicitly cleared; no tools enabled', {
        configId,
        sentinel: hasSentinel
      });
      return {
        mcpToolNames: [],
        n8nToolNames: [],
        n8nSelections: [],
        clientToolNames: [],
        clientSelections: []
      };
    }

    const mcpRows = nonSentinel.filter(tool => tool.tool_source === 'mcp');
    const n8nRows = nonSentinel.filter(tool => tool.tool_source === 'n8n');
    const clientRows = nonSentinel.filter(tool => tool.tool_source === 'client');

    selectedMcpToolNames = mcpRows.map(tool => tool.tool_name);
    selectedWebhookToolNames = n8nRows.map(tool => tool.tool_name);
    selectedClientToolNames = clientRows.map(tool => tool.tool_name);

    console.log('🔧 Loaded tool selections', {
      mcp: selectedMcpToolNames.length,
      n8n: selectedWebhookToolNames.length,
      client: selectedClientToolNames.length
    });

    return {
      mcpToolNames: selectedMcpToolNames,
      n8nToolNames: selectedWebhookToolNames,
      n8nSelections: n8nRows
        .filter(tool => !!tool.n8n_integration_id)
        .map(tool => ({
          integrationId: tool.n8n_integration_id as string,
          metadata: tool.metadata || {}
        })),
      clientToolNames: selectedClientToolNames,
      clientSelections: clientRows.map(tool => ({
        toolName: tool.tool_name,
        metadata: tool.metadata || {}
      }))
    };
  } catch (error) {
    console.error('Error loading tool selection:', error);
    selectedMcpToolNames = null;
    selectedWebhookToolNames = null;
    selectedClientToolNames = null;
    return null;
  }
}

export async function executeTool(
  toolName: string,
  params: any,
  context: ToolExecutionContext
): Promise<any> {
  if (!context.sessionId && !context.chatSessionId) {
    throw new Error('Tool execution requires a voice session or chat session context');
  }
  const tool = resolveToolWithAliases(toolName);
  if (!tool) {
    throw new Error(`Tool not found: ${toolName}`);
  }

  const startTime = Date.now();
  let result: any;
  let status: 'success' | 'error' = 'success';
  let errorMessage: string | undefined;
  let normalizedParams: Record<string, any> = {};

  try {
    // Enforce execute_sql shape: always { query: string }
    if (tool.name === 'execute_sql') {
      const raw = typeof params === 'string' ? params : (params?.query ?? params?.statement ?? params?.sql ?? '');
      params = { query: String(raw || '') };
    }

    console.log('[MCP] Normalizing tool arguments', {
      tool: tool.name,
      connectionId: tool.connectionId,
      rawParams: redactSensitiveToolParams(tool.name, params)
    });
    normalizedParams = normalizeMCPArguments(tool.name, tool.parameters, params, { redactLogs: isSensitiveTool(tool.name) });
    const nestedInfo = normalizedParams && typeof normalizedParams === 'object'
      ? getChildToolArrayKey(normalizedParams)
      : null;
    if (nestedInfo) {
      normalizedParams = normalizeNestedToolCalls(tool.name, normalizedParams);
    }
    console.log('[MCP] Normalized tool arguments', {
      tool: tool.name,
      normalizedParams: redactSensitiveToolParams(tool.name, normalizedParams)
    });
    if (tool.executionType === 'webhook') {
      const integrationId = tool.metadata?.integrationId;
      if (!integrationId) {
        throw new Error('Missing integration metadata for webhook tool');
      }
      result = await triggerN8NWebhook({
        integrationId,
        payload: normalizedParams.payload ?? normalizedParams,
        summary: normalizedParams.summary,
        severity: normalizedParams.severity,
        metadata: normalizedParams.metadata,
        sessionId: context.chatSessionId || context.sessionId || null
      });
    } else {
      result = await tool.execute(normalizedParams);
    }
  } catch (error: any) {
    status = 'error';
    errorMessage = error.message;
    result = { error: error.message };
  }

  const executionTimeMs = Date.now() - startTime;

  await supabase.from('va_tool_executions').insert({
    message_id: context.messageId || null,
    chat_message_id: context.chatMessageId || null,
    session_id: context.sessionId || null,
    chat_session_id: context.chatSessionId || null,
    tool_name: tool.name,
    input_params: redactSensitiveToolParams(tool.name, normalizedParams),
    output_result: result,
    execution_time_ms: executionTimeMs,
    status,
    error_message: errorMessage,
    execution_type: tool.executionType
  });

  return result;
}

export function getAllTools(): Tool[] {
  return filterToolsBySelection(mcpTools).tools;
}

function applyWebhookSelection(selection: ToolSelectionState | null, webhookTools: Tool[]) {
  if (!selection || !selection.n8nToolNames) {
    selectedWebhookToolNames = null;
    return;
  }

  const allowedIds = new Set(
    (selection.n8nSelections || [])
      .map(sel => sel.integrationId)
      .filter(Boolean)
  );

  if (!allowedIds.size) {
    selectedWebhookToolNames = null;
    return;
  }

  const matchingNames = webhookTools
    .filter(tool => tool.executionType === 'webhook' && tool.metadata?.integrationId)
    .filter(tool => allowedIds.has(tool.metadata!.integrationId as string))
    .map(tool => tool.name);

  if (matchingNames.length === 0) {
    console.warn('Stored n8n selection did not match any active integrations; defaulting to all webhook tools');
    selectedWebhookToolNames = null;
    return;
  }

  selectedWebhookToolNames = matchingNames;
}

async function loadN8NWebhookTools(configId: string, selection?: ToolSelectionState | null): Promise<Tool[]> {
  try {
    const { data, error } = await supabase
      .from('va_n8n_integrations')
      .select('id, name, description, enabled')
      .eq('config_id', configId)
      .eq('enabled', true);

    if (error) {
      console.error('Failed to load n8n integrations', error);
      return [];
    }

    const restrictToSelection = Boolean(selection?.n8nToolNames);
    const allowedIds = restrictToSelection
      ? new Set((selection?.n8nSelections || []).map(sel => sel.integrationId).filter(Boolean))
      : null;
    const metadataByIntegration = new Map(
      (selection?.n8nSelections || []).map(sel => [sel.integrationId, sel.metadata || {}])
    );

    let integrations = (data || []).filter((integration: any) => integration.enabled);

    if (restrictToSelection) {
      integrations = integrations.filter((integration: any) => allowedIds?.has(integration.id));
    }

    return integrations.map((integration: any) => {
      const toolName = buildN8NToolName(integration.name, integration.id);
      const selectionMetadata = metadataByIntegration.get(integration.id);
      const payloadParams = selectionMetadata?.payloadParameters as WebhookParameterDefinition[] | undefined;

      return {
        name: toolName,
        description: integration.description || `Trigger n8n workflow "${integration.name}" via webhook`,
        executionType: 'webhook',
        source: 'n8n',
        metadata: {
          integrationId: integration.id
        },
        parameters: buildWebhookSchema(payloadParams),
        execute: async () => {
          return {};
        }
      };
    });
  } catch (error) {
    console.error('Unexpected error fetching n8n integrations', error);
    return [];
  }
}

function buildWebhookSchema(customParams?: WebhookParameterDefinition[]): JSONSchema {
  const payloadSchema: JSONSchema = {
    type: 'object',
    properties: {},
    additionalProperties: true
  };

  if (Array.isArray(customParams) && customParams.length > 0) {
    const properties: Record<string, JSONSchema> = {};
    const requiredFields: string[] = [];

    customParams.forEach(param => {
      if (!param.key) return;
      properties[param.key] = {
        type: param.type || 'string',
        description: param.description || param.label,
        examples: param.example ? [param.example] : undefined
      };
      if (param.required) {
        requiredFields.push(param.key);
      }
    });

    payloadSchema.properties = properties;
    if (requiredFields.length > 0) {
      payloadSchema.required = requiredFields;
    }
  }

  return {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: 'Short description of what needs to happen so n8n can branch correctly'
      },
      severity: {
        type: 'string',
        enum: ['low', 'medium', 'high', 'critical'],
        description: 'How urgent or important the trigger is'
      },
      payload: payloadSchema,
      metadata: {
        type: 'object',
        description: 'Optional metadata such as related ticket IDs or human-friendly notes'
      }
    },
    required: ['payload']
  };
}
