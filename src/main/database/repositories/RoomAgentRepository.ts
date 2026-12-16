import { z } from 'zod';
import type { AgentConfiguration, AgentInput, CreateStandaloneInput, RoomConfiguration, RoomInput } from '../../../shared/contracts/configuration';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema, looksLikeApiKey } from '../../../shared/schemas/common';
import {
  agentConfigurationSchema,
  agentInputSchema,
  createStandaloneInputSchema,
  listRoomsInputSchema,
  reorderAgentsInputSchema,
  roomConfigurationSchema,
  roomInputSchema,
} from '../../../shared/schemas/configuration';
import { LINEUP_ROOM_ID, STANDALONE_ROOM_NAME, type RoomRecord } from '../types';
import { configurationInput, configurationOutput, now, type RepositoryContext } from './context';
import type { ProviderKeyRepository } from './ProviderKeyRepository';

type RawRoom = RoomRecord & { created_at: string; updated_at: string };

/** Persists rooms (project/lineup/standalone) and room agents. */
export class RoomAgentRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly providerKeys: ProviderKeyRepository,
  ) {}

  insertRoom(room: RoomRecord): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db.prepare('INSERT INTO rooms(id, name, objective, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(room.id, room.name, room.objective, timestamp, timestamp);
  }

  getRoom(id: string): RoomRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT id, name, objective, created_at, updated_at FROM rooms WHERE id = ?').get(id) as RawRoom | undefined;
    return row ? { id: row.id, name: row.name, objective: row.objective } : undefined;
  }

  insertAgent(agent: { id: string; roomId: string; displayName: string; roleTemplateId: string; displayOrder: number }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare('INSERT INTO agents(id, room_id, display_name, role_template_id, display_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(agent.id, agent.roomId, agent.displayName, agent.roleTemplateId, agent.displayOrder, timestamp, timestamp);
  }

  listAgents(
    roomId: string,
    validateRealSelection?: (providerId: string, modelId: string) => void,
  ): Array<{ id: string; roomId: string; displayName: string; roleTemplateId: string; displayOrder: number; systemPrompt: string; providerId: string | null; modelId: string | null }> {
    this.ctx.assertInitialized();
    const room = this.getRoomConfiguration(roomId);
    // D167: the 常用阵容 only lends its members to new discussions; nothing is ever discussed in it.
    if (room?.archivedAt || room?.kind === 'lineup') throw new ContractError('invalid_state');
    const rows = this.ctx.db
      .prepare('SELECT id, room_id, display_name, role_template_id, display_order,system_prompt,provider_id,model_id,configuration_version FROM agents WHERE room_id = ? AND enabled=1 AND archived_at IS NULL ORDER BY display_order,id')
      .all(roomId) as Array<{
      id: string;
      room_id: string;
      display_name: string;
      role_template_id: string;
      display_order: number;
      system_prompt: string;
      provider_id: string | null;
      model_id: string | null;
      configuration_version: number;
    }>;
    for (const row of rows) {
      // Only untouched pre-configuration Demo rows retain the legacy null-to-Mock path.
      if (row.configuration_version === 0 && row.provider_id === null && row.model_id === null) continue;
      if (row.provider_id === null || row.model_id === null) throw new ContractError('invalid_state');
      // D143: the registry speaks first, so a member outside the catalog hears that rather than that its service is stopped.
      if (validateRealSelection && this.providerKeys.getProviderConfiguration(row.provider_id)?.kind !== 'mock') validateRealSelection(row.provider_id, row.model_id);
      if (this.providerKeys.validateModelSelection(row.provider_id, row.model_id).kind !== 'mock' && !validateRealSelection) throw new ContractError('unsupported');
    }
    return rows.map(row => ({
      id: row.id,
      roomId: row.room_id,
      displayName: row.display_name,
      roleTemplateId: row.role_template_id,
      displayOrder: row.display_order,
      systemPrompt: row.system_prompt,
      providerId: row.provider_id,
      modelId: row.model_id,
    }));
  }

  createRoom(input: RoomInput): RoomConfiguration {
    const room = configurationInput(roomInputSchema, input);
    return this.ctx.transaction(() => {
      this.insertRoom(room);
      if (room.brief || room.defaultMode) this.ctx.db.prepare('UPDATE rooms SET brief=?,default_mode=? WHERE id=?').run(room.brief ?? '', room.defaultMode ?? 'group-chat', room.id);
      return this.getRoomConfiguration(room.id)!;
    });
  }

  updateRoom(input: RoomInput): RoomConfiguration {
    const room = configurationInput(roomInputSchema, input);
    return this.ctx.transaction(() => {
      const previous = this.getRoomConfiguration(room.id);
      if (!previous) throw new ContractError('not_found');
      if (previous.kind === 'lineup') throw new ContractError('invalid_state');
      this.ctx.db
        .prepare('UPDATE rooms SET name=?,objective=?,brief=?,default_mode=?,updated_at=? WHERE id=?')
        .run(room.name, room.objective, room.brief ?? previous.brief, room.defaultMode ?? previous.defaultMode, now(), room.id);
      return this.getRoomConfiguration(room.id)!;
    });
  }

  getRoomConfiguration(id: string): RoomConfiguration | undefined {
    this.ctx.assertInitialized();
    configurationInput(idSchema, id);
    const row = this.ctx.db.prepare('SELECT id,name,objective,kind,brief,default_mode AS defaultMode,archived_at AS archivedAt,created_at AS createdAt,updated_at AS updatedAt FROM rooms WHERE id=?').get(id);
    return row ? configurationOutput(roomConfigurationSchema, row) : undefined;
  }

  listRooms(input: { includeArchived?: boolean } = {}): RoomConfiguration[] {
    this.ctx.assertInitialized();
    const { includeArchived } = configurationInput(listRoomsInputSchema, input);
    // D167: the rooms a host makes and names are the projects; 独立讨论 and the 常用阵容 have their own reads below.
    const ids = this.ctx.db.prepare(`SELECT id FROM rooms WHERE kind='project' ${includeArchived ? '' : 'AND archived_at IS NULL'} ORDER BY created_at,id`).pluck().all() as string[];
    return ids.map(id => this.getRoomConfiguration(id)!);
  }

  /** D167: the 常用阵容. Migration 17 made it; it is never archived, renamed or deleted. */
  getLineup(): RoomConfiguration {
    const room = this.getRoomConfiguration(LINEUP_ROOM_ID);
    if (!room || room.kind !== 'lineup') throw new ContractError('not_found');
    return room;
  }

  /**
   * D167: a new 独立讨论: a room of its own with a copy of the 常用阵容 (or of another 独立讨论, to carry on with the same people). The
   * copy is what the discussion runs on, so changing members before it starts never changes the 常用阵容. A 独立讨论 that never
   * started holds nothing worth keeping and is removed here, so going back and forth leaves no empty rooms behind.
   */
  createStandalone(input: CreateStandaloneInput, newId: () => string): RoomConfiguration {
    const { fromRoomId, fallbackModel, defaultMode, members: presetMembers } = configurationInput(createStandaloneInputSchema, input);
    return this.ctx.transaction(() => {
      const source = fromRoomId ? this.getRoomConfiguration(fromRoomId) : this.getLineup();
      if (!source) throw new ContractError('not_found');
      if (source.kind === 'project') throw new ContractError('invalid_input');
      if (fallbackModel) this.assertModelChoice(fallbackModel.providerId, fallbackModel.modelId);
      const sourceMembers = presetMembers ? undefined : this.listAgentConfigurations(source.id);
      const unused = this.ctx.db
        .prepare(
          `SELECT id FROM rooms m WHERE m.kind='standalone' AND NOT EXISTS(SELECT 1 FROM workflow_runs r WHERE r.room_id=m.id)
        AND NOT EXISTS(SELECT 1 FROM messages g WHERE g.room_id=m.id)`,
        )
        .pluck()
        .all() as string[];
      for (const id of unused) this.deleteRoom(id);
      const id = newId();
      const timestamp = now();
      const mode = defaultMode ?? (source.kind === 'standalone' ? source.defaultMode : 'group-chat');
      this.ctx.db.prepare("INSERT INTO rooms(id,name,objective,kind,default_mode,created_at,updated_at) VALUES(?,?,'','standalone',?,?,?)").run(id, STANDALONE_ROOM_NAME, mode, timestamp, timestamp);
      if (presetMembers) {
        presetMembers.forEach((member, index) => {
          this.createAgent({
            id: newId(),
            roomId: id,
            displayName: member.displayName,
            roleTemplateId: member.roleTemplateId,
            systemPrompt: member.systemPrompt,
            providerId: fallbackModel?.providerId ?? null,
            modelId: fallbackModel?.modelId ?? null,
            enabled: true,
            displayOrder: index,
          });
        });
      } else {
        sourceMembers!.forEach((member, index) => {
          // A service removed since, or a withheld model name, leaves the member without a model rather than failing the whole copy.
          const own = member.providerId !== null && member.modelId !== null && this.providerKeys.getProviderConfiguration(member.providerId) ? { providerId: member.providerId, modelId: member.modelId } : undefined;
          const model = own ?? fallbackModel;
          this.createAgent({
            id: newId(),
            roomId: id,
            displayName: member.displayName,
            roleTemplateId: member.roleTemplateId,
            systemPrompt: member.systemPrompt,
            providerId: model?.providerId ?? null,
            modelId: model?.modelId ?? null,
            enabled: member.enabled,
            displayOrder: index,
          });
        });
      }
      return this.getRoomConfiguration(id)!;
    });
  }

  private assertModelChoice(providerId: string, modelId: string): void {
    const provider = this.providerKeys.getProviderConfiguration(providerId);
    if (!provider) throw new ContractError('not_found');
    if (provider.kind === 'mock' && modelId !== 'mock') throw new ContractError('invalid_input');
  }

  archiveRoom(id: string, archived = true): RoomConfiguration {
    configurationInput(idSchema, id);
    configurationInput(z.boolean(), archived);
    return this.ctx.transaction(() => {
      if (!this.getRoom(id)) throw new ContractError('not_found');
      if (id === LINEUP_ROOM_ID) throw new ContractError('invalid_state');
      if (archived && this.ctx.db.prepare("SELECT 1 FROM workflow_runs WHERE room_id=? AND status IN ('running','pausing','paused','cancelling') LIMIT 1").get(id)) throw new ContractError('invalid_state');
      this.ctx.db.prepare('UPDATE rooms SET archived_at=?,updated_at=? WHERE id=?').run(archived ? now() : null, now(), id);
      return this.getRoomConfiguration(id)!;
    });
  }

  deleteRoom(id: string): void {
    configurationInput(idSchema, id);
    this.ctx.transaction(() => {
      if (!this.getRoom(id)) throw new ContractError('not_found');
      if (id === LINEUP_ROOM_ID) throw new ContractError('invalid_state');
      if (this.ctx.db.prepare('SELECT 1 FROM workflow_runs WHERE room_id=? LIMIT 1').get(id) || this.ctx.db.prepare('SELECT 1 FROM messages WHERE room_id=? LIMIT 1').get(id)) {
        throw new ContractError('invalid_state');
      }
      for (const agent of this.listAgentConfigurations(id, true)) this.assertAgentUnreferenced(agent.id);
      this.ctx.db.prepare('DELETE FROM rooms WHERE id=?').run(id);
    });
  }

  createAgent(input: AgentInput): AgentConfiguration {
    const agent = configurationInput(agentInputSchema, input);
    return this.ctx.transaction(() => {
      this.assertAgentConfiguration(agent);
      if (this.ctx.db.prepare('SELECT 1 FROM agents WHERE id=?').get(agent.id)) throw new ContractError('invalid_state');
      const timestamp = now();
      this.ctx.db
        .prepare('INSERT INTO agents(id,room_id,display_name,role_template_id,provider_id,model_id,system_prompt,enabled,display_order,created_at,updated_at,configuration_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,1)')
        .run(agent.id, agent.roomId, agent.displayName, agent.roleTemplateId, agent.providerId, agent.modelId, agent.systemPrompt, Number(agent.enabled), agent.displayOrder, timestamp, timestamp);
      return this.getAgentConfiguration(agent.id)!;
    });
  }

  updateAgent(input: AgentInput): AgentConfiguration {
    const agent = configurationInput(agentInputSchema, input);
    return this.ctx.transaction(() => {
      const previous = this.getAgentConfiguration(agent.id);
      if (!previous) throw new ContractError('not_found');
      if (previous.roomId !== agent.roomId) throw new ContractError('invalid_input');
      this.assertAgentConfiguration(agent);
      this.ctx.db
        .prepare('UPDATE agents SET display_name=?,role_template_id=?,provider_id=?,model_id=?,system_prompt=?,enabled=?,display_order=?,updated_at=?,configuration_version=1 WHERE id=?')
        .run(agent.displayName, agent.roleTemplateId, agent.providerId, agent.modelId, agent.systemPrompt, Number(agent.enabled), agent.displayOrder, now(), agent.id);
      return this.getAgentConfiguration(agent.id)!;
    });
  }

  private assertAgentConfiguration(agent: z.output<typeof agentInputSchema>): void {
    const room = this.getRoomConfiguration(agent.roomId);
    if (!room) throw new ContractError('not_found');
    if (room.archivedAt) throw new ContractError('invalid_state');
    if (agent.providerId !== null) {
      const provider = this.providerKeys.getProviderConfiguration(agent.providerId);
      if (!provider) throw new ContractError('not_found');
      if (provider.kind === 'mock' && agent.modelId !== 'mock') throw new ContractError('invalid_input');
    }
  }

  getAgentConfiguration(id: string): AgentConfiguration | undefined {
    this.ctx.assertInitialized();
    configurationInput(idSchema, id);
    const row = this.ctx.db
      .prepare('SELECT id,room_id AS roomId,display_name AS displayName,role_template_id AS roleTemplateId,provider_id AS providerId,model_id AS modelId,system_prompt AS systemPrompt,enabled,display_order AS displayOrder,archived_at AS archivedAt,configuration_version AS configurationVersion,created_at AS createdAt,updated_at AS updatedAt FROM agents WHERE id=?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return;
    // D096: a stored model ID that looks like an API key is withheld, never returned to the Renderer or used.
    const withheld = typeof row.modelId === 'string' && looksLikeApiKey(row.modelId);
    const { configurationVersion, ...agent } = row;
    // Never configured: listAgents lets it run on the built-in demo, and the page should say so rather than ask for a model.
    const builtInDemo = configurationVersion === 0 && agent.providerId === null && agent.modelId === null;
    return configurationOutput(agentConfigurationSchema, { ...agent, enabled: row.enabled === 1, ...(withheld ? { modelId: null, withheldModelId: true } : {}), ...(builtInDemo ? { builtInDemo: true } : {}) });
  }

  listAgentConfigurations(roomId: string, includeArchived = false): AgentConfiguration[] {
    this.ctx.assertInitialized();
    configurationInput(idSchema, roomId);
    configurationInput(z.boolean(), includeArchived);
    if (!this.getRoom(roomId)) throw new ContractError('not_found');
    const ids = this.ctx.db.prepare(`SELECT id FROM agents WHERE room_id=? ${includeArchived ? '' : 'AND archived_at IS NULL'} ORDER BY display_order,id`).pluck().all(roomId) as string[];
    return ids.map(id => this.getAgentConfiguration(id)!);
  }

  reorderAgents(roomId: string, agentIds: string[]): AgentConfiguration[] {
    configurationInput(reorderAgentsInputSchema, { roomId, agentIds });
    return this.ctx.transaction(() => {
      const agents = this.listAgentConfigurations(roomId);
      if (new Set(agentIds).size !== agentIds.length || agents.length !== agentIds.length || agents.some(a => !agentIds.includes(a.id))) throw new ContractError('invalid_input');
      const update = this.ctx.db.prepare('UPDATE agents SET display_order=?,updated_at=? WHERE id=? AND room_id=?');
      agentIds.forEach((id, order) => update.run(order, now(), id, roomId));
      return this.listAgentConfigurations(roomId);
    });
  }

  archiveAgent(id: string, archived = true): AgentConfiguration {
    configurationInput(idSchema, id);
    configurationInput(z.boolean(), archived);
    return this.ctx.transaction(() => {
      if (!this.getAgentConfiguration(id)) throw new ContractError('not_found');
      this.ctx.db.prepare('UPDATE agents SET archived_at=?,updated_at=? WHERE id=?').run(archived ? now() : null, now(), id);
      return this.getAgentConfiguration(id)!;
    });
  }

  private assertAgentUnreferenced(id: string): void {
    if (
      this.ctx.db.prepare('SELECT 1 FROM turns WHERE agent_id=? LIMIT 1').get(id) ||
      this.ctx.db.prepare("SELECT 1 FROM workflow_runs r WHERE r.current_agent_id=? OR EXISTS(SELECT 1 FROM json_each(r.members_snapshot) m WHERE json_extract(m.value,'$.agentId')=?) LIMIT 1").get(id, id)
    ) {
      throw new ContractError('invalid_state');
    }
  }

  deleteAgent(id: string): void {
    configurationInput(idSchema, id);
    this.ctx.transaction(() => {
      if (!this.getAgentConfiguration(id)) throw new ContractError('not_found');
      this.assertAgentUnreferenced(id);
      this.ctx.db.prepare('DELETE FROM agents WHERE id=?').run(id);
    });
  }
}
