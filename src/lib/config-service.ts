import { supabase } from './supabase';
import { RealtimeConfig } from '../types/voice-agent';
import type { RagMode, RagSpace } from '../types/rag';
import { normalizeOpenAIVoiceModel } from '../../shared/openai-models';
import { normalizeXAIVoice, normalizeXAIVoiceModel } from '../../shared/xai-voice-models';
import { GEMINI_LIVE_MODELS, normalizeGeminiVoice } from '../../shared/gemini-live';

const RAG_RELATION_SELECT = `
  *,
  knowledge_spaces:va_rag_agent_spaces (
    id,
    agent_config_id,
    space_id,
    created_at,
    rag_space:va_rag_spaces (
      id,
      name,
      description,
      vector_store_id,
      status,
      created_at,
      updated_at
    )
  )
`;

async function selectPresetRows<T>(
  buildQuery: (withRelations: boolean) => Promise<{ data: T | null; error: any | null }>
): Promise<T | null> {
  let { data, error } = await buildQuery(true);

  if (error) {
    console.warn('[config-service] Preset query with RAG relations failed, retrying without joins', error);
    ({ data, error } = await buildQuery(false));
  }

  if (error) {
    throw error;
  }

  return data;
}

export interface SelectedTool {
  tool_name: string;
  tool_source: 'mcp' | 'n8n' | 'client';
  tool_id?: string;
  connection_id?: string;
  n8n_integration_id?: string;
  metadata?: Record<string, any>;
}

export interface AgentConfigPreset {
  id: string;
  user_id: string;
  name: string;
  instructions: string;
  summary?: string | null;
  tags?: string[] | null;
  agent_avatar_url?: string | null;
  chat_model?: string | null;
  chat_theme?: Record<string, any> | null;
  a2ui_enabled?: boolean;
  voice: string;
  voice_provider?: 'openai_realtime' | 'xai_realtime' | 'gemini_live' | 'personaplex' | 'elevenlabs_tts' | 'elevenlabs_agent' | null;
  voice_provider_key_id?: string | null;
  voice_provider_config?: Record<string, any> | null;
  voice_persona_prompt?: string | null;
  voice_id?: string | null;
  voice_sample_rate_hz?: number | null;
  temperature: number;
  model: string;
  max_response_output_tokens: number;
  turn_detection_enabled: boolean;
  turn_detection_config: any;
  is_default: boolean;
  provider_key_id: string | null;
  selected_tools?: SelectedTool[];
  rag_enabled: boolean;
  rag_mode: RagMode;
  rag_default_model?: string | null;
  knowledge_spaces?: AgentKnowledgeSpaceBinding[];
  created_at: string;
  updated_at: string;
}

export interface AgentKnowledgeSpaceBinding {
  id: string;
  agent_config_id: string;
  space_id: string;
  created_at: string;
  rag_space?: RagSpace | null;
}

export interface AgentTemplate {
  id: string;
  name: string;
  description: string | null;
  instructions: string;
  voice: string;
  temperature: number;
  model: string;
  turn_detection_config: any;
}

export function configPresetToRealtimeConfig(preset: AgentConfigPreset): RealtimeConfig {
  const normalizedModel = preset.voice_provider === 'xai_realtime'
    ? normalizeXAIVoiceModel(preset.model)
    : preset.voice_provider === 'gemini_live'
      ? GEMINI_LIVE_MODELS.live
      : normalizeOpenAIVoiceModel(preset.model);
  const vectorStoreIds = (preset.knowledge_spaces || [])
    .map((binding) => binding.rag_space?.vector_store_id)
    .filter((id): id is string => Boolean(id));
  const knowledgeSpaceIds = (preset.knowledge_spaces || [])
    .map((binding) => binding.space_id)
    .filter((id): id is string => Boolean(id));
  return {
    model: normalizedModel,
    voice: preset.voice_provider === 'xai_realtime'
      ? normalizeXAIVoice(preset.voice)
      : preset.voice_provider === 'gemini_live'
        ? normalizeGeminiVoice(preset.voice)
        : preset.voice,
    instructions: preset.instructions,
    temperature: preset.temperature,
    max_response_output_tokens: preset.max_response_output_tokens,
    a2ui_enabled: preset.a2ui_enabled ?? false,
    voice_provider: preset.voice_provider ?? 'openai_realtime',
    voice_provider_key_id: preset.voice_provider_key_id ?? null,
    voice_provider_config: preset.voice_provider_config ?? {},
    voice_persona_prompt: preset.voice_persona_prompt ?? null,
    voice_id: preset.voice_id ?? null,
    voice_sample_rate_hz: preset.voice_sample_rate_hz ?? null,
    turn_detection: preset.turn_detection_enabled ? preset.turn_detection_config : null,
    rag_mode: preset.rag_mode,
    rag_enabled: preset.rag_enabled,
    knowledge_vector_store_ids: vectorStoreIds,
    knowledge_space_ids: knowledgeSpaceIds,
    rag_default_model: preset.rag_default_model || preset.chat_model || preset.model
  };
}

export function realtimeConfigToPreset(config: RealtimeConfig, name: string): Partial<AgentConfigPreset> {
  const provider = config.voice_provider ?? 'openai_realtime';
  return {
    name,
    instructions: config.instructions,
    a2ui_enabled: config.a2ui_enabled ?? false,
    voice: config.voice,
    voice_provider: provider,
    voice_provider_key_id: provider === 'elevenlabs_tts' || provider === 'elevenlabs_agent' || provider === 'xai_realtime' || provider === 'gemini_live'
      ? (config.voice_provider_key_id ?? null)
      : null,
    voice_provider_config: config.voice_provider_config ?? {},
    voice_persona_prompt: config.voice_persona_prompt ?? null,
    voice_id: config.voice_id ?? null,
    voice_sample_rate_hz: config.voice_sample_rate_hz ?? null,
    temperature: config.temperature,
    model: config.model,
    max_response_output_tokens: config.max_response_output_tokens,
    turn_detection_enabled: config.turn_detection !== null,
    turn_detection_config: config.turn_detection || {
      type: 'server_vad',
      threshold: 0.75,
      prefix_padding_ms: 150,
      silence_duration_ms: 700
    }
  };
}

export async function getAllConfigPresets(): Promise<AgentConfigPreset[]> {
  try {
    const data = await selectPresetRows<any[]>(async (withRelations) => {
      const select: string = withRelations ? RAG_RELATION_SELECT : '*';
      return await supabase
        .from('va_agent_configs')
        .select(select)
        .order('created_at', { ascending: false });
    });

    return (data || []).map(transformPresetRow);
  } catch (error) {
    console.error('Failed to fetch config presets:', error);
    throw error;
  }
}

export async function getDefaultConfigPreset(): Promise<AgentConfigPreset | null> {
  try {
    const data = await selectPresetRows<any>(async (withRelations) => {
      const select: string = withRelations ? RAG_RELATION_SELECT : '*';
      return await supabase
        .from('va_agent_configs')
        .select(select)
        .eq('is_default', true)
        .maybeSingle();
    });

    return data ? transformPresetRow(data) : null;
  } catch (error) {
    console.error('Failed to fetch default config preset:', error);
    throw error;
  }
}

export async function getConfigPresetById(id: string): Promise<AgentConfigPreset | null> {
  try {
    const data = await selectPresetRows<any>(async (withRelations) => {
      const select: string = withRelations ? RAG_RELATION_SELECT : '*';
      return await supabase
        .from('va_agent_configs')
        .select(select)
        .eq('id', id)
        .maybeSingle();
    });

    return data ? transformPresetRow(data) : null;
  } catch (error) {
    console.error('Failed to fetch config preset:', error);
    throw error;
  }
}

export async function saveConfigPreset(
  preset: Partial<AgentConfigPreset>,
  userId: string,
  providerKeyId?: string
): Promise<AgentConfigPreset> {
  const { data, error } = await supabase
    .from('va_agent_configs')
    .insert({
      ...preset,
      user_id: userId,
      provider_key_id: providerKeyId ?? preset.provider_key_id ?? null,
      updated_at: new Date().toISOString()
    })
    .select()
    .single();

  if (error) {
    console.error('Failed to save config preset:', error);
    throw error;
  }

  return data;
}

export async function updateConfigPreset(
  id: string,
  updates: Partial<AgentConfigPreset>
): Promise<AgentConfigPreset> {
  const { data, error } = await supabase
    .from('va_agent_configs')
    .update({
      ...updates,
      updated_at: new Date().toISOString()
    })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    console.error('Failed to update config preset:', error);
    throw error;
  }

  return data;
}

export async function deleteConfigPreset(id: string): Promise<void> {
  const { error } = await supabase
    .from('va_agent_configs')
    .delete()
    .eq('id', id);

  if (error) {
    console.error('Failed to delete config preset:', error);
    throw error;
  }
}

export async function setDefaultConfigPreset(id: string, userId: string): Promise<void> {
  await supabase
    .from('va_agent_configs')
    .update({ is_default: false })
    .eq('user_id', userId)
    .neq('id', id);

  const { error } = await supabase
    .from('va_agent_configs')
    .update({ is_default: true })
    .eq('id', id)
    .eq('user_id', userId);

  if (error) {
    console.error('Failed to set default config preset:', error);
    throw error;
  }
}

export async function getAgentTemplates(): Promise<AgentTemplate[]> {
  const { data, error } = await supabase
    .from('va_agent_presets')
    .select('*')
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Failed to load presets:', error);
    throw error;
  }

  return (data || []) as AgentTemplate[];
}

export async function cloneTemplateToAgent(
  templateId: string,
  userId: string,
  providerKeyId: string,
  overrides?: Partial<AgentConfigPreset>
): Promise<AgentConfigPreset> {
  const { data: template, error: templateError } = await supabase
    .from('va_agent_presets')
    .select('*')
    .eq('id', templateId)
    .maybeSingle();

  if (templateError) {
    throw templateError;
  }
  if (!template) {
    throw new Error('Preset not found');
  }

  const payload = {
    user_id: userId,
    provider_key_id: providerKeyId,
    name: overrides?.name || template.name,
    instructions: overrides?.instructions || template.instructions,
    voice: overrides?.voice || template.voice,
    temperature: overrides?.temperature ?? template.temperature,
    model: overrides?.model || template.model,
    max_response_output_tokens: overrides?.max_response_output_tokens ?? 4096,
    turn_detection_enabled: overrides?.turn_detection_enabled ?? true,
    turn_detection_config: overrides?.turn_detection_config || template.turn_detection_config,
    is_default: overrides?.is_default ?? false
  };

  const { data, error } = await supabase
    .from('va_agent_configs')
    .insert(payload)
    .select()
    .single();

  if (error) {
    console.error('Failed to clone template:', error);
    throw error;
  }

  return data;
}

export async function getConfigTools(configId: string): Promise<SelectedTool[]> {
  const { data, error } = await supabase
    .from('va_agent_config_tools')
    .select('tool_name, tool_source, tool_id, connection_id, n8n_integration_id, metadata')
    .eq('config_id', configId);

  if (error) {
    console.error('Failed to fetch config tools:', error);
    throw error;
  }

  return data || [];
}

export async function updateConfigTools(
  configId: string,
  tools: SelectedTool[],
  userId?: string
): Promise<void> {
  const { error: deleteError } = await supabase
    .from('va_agent_config_tools')
    .delete()
    .eq('config_id', configId);

  if (deleteError) {
    console.error('Failed to clear existing config tools:', deleteError);
    throw deleteError;
  }

  if (tools.length > 0) {
    const toolsToInsert = tools.map(tool => ({
      config_id: configId,
      tool_name: tool.tool_name,
      tool_source: tool.tool_source,
      tool_id: tool.tool_id || null,
      connection_id: tool.connection_id || null,
      n8n_integration_id: tool.n8n_integration_id || null,
      metadata: tool.metadata ?? {},
      user_id: userId || null
    }));

    const { error } = await supabase
      .from('va_agent_config_tools')
      .insert(toolsToInsert);

    if (error) {
      console.error('Failed to update config tools:', error);
      throw error;
    }
    console.log('[config-service] Saved tool selection', {
      configId,
      toolCount: toolsToInsert.length,
      userId: userId || 'null'
    });
  } else {
    console.log('[config-service] Cleared tool selection (no tools provided)', { configId });
    const { error: sentinelError } = await supabase
      .from('va_agent_config_tools')
      .insert({
        config_id: configId,
        tool_name: '__none__',
        tool_source: 'client',
        tool_id: null,
        connection_id: null,
        n8n_integration_id: null,
        metadata: { selectionCleared: true },
        user_id: userId || null
      });
    if (sentinelError) {
      console.error('Failed to write selection sentinel:', sentinelError);
      throw sentinelError;
    }
  }

  // Emit current DB state for debugging
  const { data: afterRows, error: afterError } = await supabase
    .from('va_agent_config_tools')
    .select('tool_name, tool_source, n8n_integration_id, connection_id, user_id')
    .eq('config_id', configId);
  if (afterError) {
    console.error('[config-service] Failed to read back selection after save', afterError);
  } else {
    console.log('[config-service] Post-save rows', afterRows);
  }
}

export async function getConfigPresetWithTools(id: string): Promise<AgentConfigPreset | null> {
  const preset = await getConfigPresetById(id);
  if (!preset) return null;

  const tools = await getConfigTools(id);
  return {
    ...preset,
    selected_tools: tools
  };
}

function transformPresetRow(row: any): AgentConfigPreset {
  return {
    ...row,
    a2ui_enabled: row.a2ui_enabled ?? false,
    rag_enabled: row.rag_enabled ?? false,
    rag_mode: (row.rag_mode as RagMode) || 'assist',
    rag_default_model: row.rag_default_model || row.chat_model || row.model,
    knowledge_spaces: (row.knowledge_spaces || []).map((binding: any) => ({
      id: binding.id,
      agent_config_id: binding.agent_config_id,
      space_id: binding.space_id,
      created_at: binding.created_at,
      rag_space: binding.rag_space || null
    }))
  } as AgentConfigPreset;
}
