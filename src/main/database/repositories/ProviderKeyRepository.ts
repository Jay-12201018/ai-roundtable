import { randomUUID } from 'node:crypto';
import type { ProviderConfiguration, ProviderInput, ProviderSummary } from '../../../shared/contracts/configuration';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema, looksLikeApiKey, modelIdSchema } from '../../../shared/schemas/common';
import { providerConfigurationSchema, providerInputSchema, providerSummarySchema } from '../../../shared/schemas/configuration';
import type { ModelDiscovery } from '../types';
import { configurationInput, configurationOutput, now, type RepositoryContext } from './context';

/** Persists provider configurations, encrypted key records, and model discovery results. */
export class ProviderKeyRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  storeKeyRecord(record: { id: string; providerId: string; encryptedValue: string; backend: string }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        'INSERT OR REPLACE INTO key_records(id, provider_id, encrypted_value, backend, created_at, updated_at) VALUES (?, ?, ?, ?, COALESCE((SELECT created_at FROM key_records WHERE id = ?), ?), ?)',
      )
      .run(record.id, record.providerId, record.encryptedValue, record.backend, record.id, timestamp, timestamp);
  }

  rawKeyRecord(id: string): { id: string; providerId: string; encryptedValue: string; backend: string } | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT id, provider_id, encrypted_value, backend FROM key_records WHERE id = ?').get(id) as
      | { id: string; provider_id: string; encrypted_value: string; backend: string }
      | undefined;
    return row ? { id: row.id, providerId: row.provider_id, encryptedValue: row.encrypted_value, backend: row.backend } : undefined;
  }

  deleteKeyRecord(id: string): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('DELETE FROM key_records WHERE id = ?').run(id);
  }

  createProvider(input: ProviderInput): ProviderConfiguration {
    return this.writeProvider(input, false);
  }

  updateProvider(input: ProviderInput): ProviderConfiguration {
    return this.writeProvider(input, true);
  }

  private writeProvider(input: ProviderInput, update: boolean): ProviderConfiguration {
    const provider = configurationInput(providerInputSchema, input);
    if (provider.kind === 'mock' && (provider.defaultModelId !== null && provider.defaultModelId !== 'mock' || provider.customModels.some(m => m.id !== 'mock'))) {
      throw new ContractError('invalid_input');
    }
    return this.ctx.transaction(() => {
      const exists = !!this.ctx.db.prepare('SELECT 1 FROM providers WHERE id=?').get(provider.id);
      if (update && !exists) throw new ContractError('not_found');
      if (!update && exists) throw new ContractError('invalid_state');
      if (update) this.assertProviderMutable(provider.id);
      if (provider.isDefault) this.ctx.db.prepare('UPDATE providers SET is_default=0 WHERE is_default=1').run();
      const timestamp = now();
      const previous = update ? (this.ctx.db.prepare('SELECT type,base_url FROM providers WHERE id=?').get(provider.id) as { type: string; base_url: string | null }) : undefined;
      const targetChanged = !!previous && (previous.type !== provider.kind || previous.base_url !== provider.baseUrl);
      if (update) {
        this.ctx.db
          .prepare('UPDATE providers SET name=?,type=?,base_url=?,enabled=?,is_default=?,default_model_id=?,custom_models_json=?,updated_at=? WHERE id=?')
          .run(provider.name, provider.kind, provider.baseUrl, Number(provider.enabled), Number(provider.isDefault), provider.defaultModelId, JSON.stringify(provider.customModels), timestamp, provider.id);
      } else {
        this.ctx.db
          .prepare('INSERT INTO providers(id,name,type,base_url,enabled,is_default,default_model_id,custom_models_json,created_at,updated_at,key_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(provider.id, provider.name, provider.kind, provider.baseUrl, Number(provider.enabled), Number(provider.isDefault), provider.defaultModelId, JSON.stringify(provider.customModels), timestamp, timestamp, randomUUID());
      }
      if (targetChanged) {
        this.ctx.db.prepare('UPDATE providers SET api_key_reference=NULL,key_revision=? WHERE id=?').run(randomUUID(), provider.id);
        this.ctx.db.prepare('DELETE FROM key_records WHERE provider_id=?').run(provider.id);
      }
      return this.getProviderConfiguration(provider.id)!;
    });
  }

  getProviderConfiguration(id: string): ProviderConfiguration | undefined {
    this.ctx.assertInitialized();
    configurationInput(idSchema, id);
    const row = this.ctx.db
      .prepare('SELECT id,name,type AS kind,base_url AS baseUrl,enabled,is_default AS isDefault,default_model_id AS defaultModelId,custom_models_json AS customModels,api_key_reference AS keyReference,created_at AS createdAt,updated_at AS updatedAt FROM providers WHERE id=?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return;
    let models: unknown;
    try {
      models = JSON.parse(row.customModels as string);
    } catch {
      throw new ContractError('invalid_state');
    }
    // D096: model IDs that look like an API key stay in the row until the next save, but are never returned or used.
    const withheldDefault = typeof row.defaultModelId === 'string' && looksLikeApiKey(row.defaultModelId);
    const kept = Array.isArray(models) ? models.filter((model: { id?: unknown } | null) => !(typeof model?.id === 'string' && looksLikeApiKey(model.id))) : models;
    const withheld = withheldDefault || (Array.isArray(models) && (kept as unknown[]).length !== models.length);
    return configurationOutput(providerConfigurationSchema, {
      ...row,
      enabled: row.enabled === 1,
      isDefault: row.isDefault === 1,
      customModels: kept,
      keyReference: row.keyReference === null ? null : { id: row.keyReference },
      ...(withheldDefault ? { defaultModelId: null } : {}),
      ...(withheld ? { withheldModelIds: true } : {}),
    });
  }

  listProviderSummaries(): ProviderSummary[] {
    this.ctx.assertInitialized();
    const rows = this.ctx.db.prepare('SELECT id,name,type,enabled,is_default,default_model_id,api_key_reference FROM providers ORDER BY created_at,id').all() as Array<{
      id: string;
      name: string;
      type: string;
      enabled: number;
      is_default: number;
      default_model_id: string | null;
      api_key_reference: string | null;
    }>;
    return rows.map(row => {
      let configuration: ProviderConfiguration | undefined;
      try {
        configuration = this.getProviderConfiguration(row.id);
      } catch {
        /* Preserve invalid legacy rows; never echo their URL or raw configuration. */
      }
      const record = row.api_key_reference ? this.rawKeyRecord(row.api_key_reference) : undefined;
      return configurationOutput(providerSummarySchema, {
        id: row.id,
        name: row.name,
        kind: configuration?.kind ?? null,
        enabled: row.enabled === 1,
        isDefault: row.is_default === 1,
        defaultModelId: configuration?.defaultModelId ?? null,
        customModels: configuration?.customModels ?? [],
        configurationValid: !!configuration,
        hasStoredKey: record?.providerId === row.id,
      });
    });
  }

  validateModelSelection(providerId: string, modelId: string): ProviderConfiguration {
    configurationInput(idSchema, providerId);
    configurationInput(modelIdSchema, modelId);
    const provider = this.getProviderConfiguration(providerId);
    if (!provider) throw new ContractError('not_found');
    if (!provider.enabled) throw new ContractError('invalid_state');
    if (provider.kind === 'mock' && modelId !== 'mock') throw new ContractError('invalid_input');
    return provider;
  }

  assertProviderMutable(id: string): void {
    this.ctx.assertInitialized();
    configurationInput(idSchema, id);
    if (!this.ctx.db.prepare('SELECT 1 FROM providers WHERE id=?').get(id)) throw new ContractError('not_found');
    const used = this.ctx.db
      .prepare(
        `SELECT 1 FROM workflow_runs r WHERE r.status IN ('running','pausing','paused','cancelling') AND (
      EXISTS(SELECT 1 FROM json_each(r.members_snapshot) m WHERE json_extract(m.value,'$.providerId')=?)
      OR (r.members_snapshot IS NULL AND EXISTS(SELECT 1 FROM agents a WHERE a.room_id=r.room_id AND a.provider_id=?))) LIMIT 1`,
      )
      .get(id, id);
    if (used) throw new ContractError('invalid_state');
  }

  deleteProvider(id: string): void {
    configurationInput(idSchema, id);
    this.ctx.transaction(() => {
      this.assertProviderMutable(id);
      if (
        this.ctx.db.prepare('SELECT 1 FROM agents WHERE provider_id=? LIMIT 1').get(id) ||
        this.ctx.db.prepare("SELECT 1 FROM workflow_runs r WHERE EXISTS(SELECT 1 FROM json_each(r.members_snapshot) m WHERE json_extract(m.value,'$.providerId')=?) LIMIT 1").get(id)
      ) {
        throw new ContractError('invalid_state');
      }
      this.ctx.db.prepare('DELETE FROM key_records WHERE provider_id=?').run(id);
      this.ctx.db.prepare('DELETE FROM providers WHERE id=?').run(id);
    });
  }

  /** D143: what the service's own model list said last, if it was ever asked. */
  getModelDiscovery(providerId: string): ModelDiscovery | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT model_ids_json AS ids, outcome, checked_at AS checkedAt, listed_at AS listedAt FROM provider_model_discovery WHERE provider_id=?').get(providerId) as
      | { ids: string; outcome: ModelDiscovery['outcome']; checkedAt: string; listedAt: string | null }
      | undefined;
    if (!row) return undefined;
    let ids: unknown;
    try {
      ids = JSON.parse(row.ids);
    } catch {
      ids = [];
    }
    return { modelIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [], outcome: row.outcome, checkedAt: row.checkedAt, listedAt: row.listedAt };
  }

  /** A list that could not be read keeps the one before it. */
  saveModelDiscovery(providerId: string, outcome: ModelDiscovery['outcome'], modelIds?: readonly string[]): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        `INSERT INTO provider_model_discovery(provider_id,model_ids_json,outcome,checked_at,listed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(provider_id) DO UPDATE SET model_ids_json=coalesce(?,model_ids_json), outcome=excluded.outcome, checked_at=excluded.checked_at, listed_at=coalesce(excluded.listed_at,listed_at)`,
      )
      .run(providerId, JSON.stringify(modelIds ?? []), outcome, timestamp, modelIds ? timestamp : null, modelIds ? JSON.stringify(modelIds) : null);
  }

  clearModelDiscovery(providerId: string): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('DELETE FROM provider_model_discovery WHERE provider_id=?').run(providerId);
  }

  getProviderKeyRevision(providerId: string): string {
    this.ctx.assertInitialized();
    configurationInput(idSchema, providerId);
    const revision = this.ctx.db.prepare('SELECT key_revision FROM providers WHERE id=?').pluck().get(providerId) as string | undefined;
    if (!revision) throw new ContractError('not_found');
    return revision;
  }

  replaceProviderKey(providerId: string, record: { id: string; providerId: string; encryptedValue: string; backend: string } | null, expectedRevision: string): void {
    this.ctx.transaction(() => {
      this.assertProviderMutable(providerId);
      if (this.getProviderKeyRevision(providerId) !== expectedRevision) throw new ContractError('invalid_state');
      if (record && (record.providerId !== providerId || this.rawKeyRecord(record.id))) throw new ContractError('invalid_state');
      if (record) this.storeKeyRecord(record);
      this.ctx.db.prepare('UPDATE providers SET api_key_reference=?,updated_at=?,key_revision=? WHERE id=?').run(record?.id ?? null, now(), randomUUID(), providerId);
      this.ctx.db.prepare('DELETE FROM key_records WHERE provider_id=? AND id<>?').run(providerId, record?.id ?? '');
      // D113: a confirmation names one Key revision; replacing or deleting the Key withdraws it at once.
    });
  }

  /**
   * D096: clears stored model IDs that look like an API key (a key pasted into a model field) and returns how many
   * places were cleared. When anything changed, freed pages are zeroed (secure_delete + VACUUM) and the WAL is
   * truncated, so the plaintext does not linger in the file. Never returns or logs the values themselves.
   */
  purgeKeyLikeModelIds(): number {
    this.ctx.assertInitialized();
    const cleared = this.ctx.db.transaction(() => {
      let count = 0;
      const providers = this.ctx.db.prepare('SELECT id,default_model_id,custom_models_json FROM providers').all() as Array<{ id: string; default_model_id: string | null; custom_models_json: string }>;
      for (const row of providers) {
        const clearDefault = row.default_model_id !== null && looksLikeApiKey(row.default_model_id);
        let models: unknown;
        try {
          models = JSON.parse(row.custom_models_json);
        } catch {
          models = undefined;
        }
        const kept = Array.isArray(models) ? models.filter((model: { id?: unknown } | null) => !(typeof model?.id === 'string' && looksLikeApiKey(model.id))) : models;
        const removed = Array.isArray(models) ? models.length - (kept as unknown[]).length : 0;
        if (!clearDefault && !removed) continue;
        count += Number(clearDefault) + removed;
        this.ctx.db.prepare('UPDATE providers SET default_model_id=?,custom_models_json=? WHERE id=?').run(clearDefault ? null : row.default_model_id, removed ? JSON.stringify(kept) : row.custom_models_json, row.id);
      }
      const agents = this.ctx.db.prepare('SELECT id,model_id FROM agents WHERE model_id IS NOT NULL').all() as Array<{ id: string; model_id: string }>;
      for (const row of agents.filter(agent => looksLikeApiKey(agent.model_id))) {
        this.ctx.db.prepare('UPDATE agents SET model_id=NULL WHERE id=?').run(row.id);
        count++;
      }
      return count;
    })();
    if (cleared && this.ctx.filename !== ':memory:') {
      const previous = this.ctx.db.pragma('secure_delete', { simple: true });
      this.ctx.db.pragma('secure_delete = ON');
      this.ctx.db.exec('VACUUM');
      this.ctx.db.pragma('wal_checkpoint(TRUNCATE)');
      this.ctx.db.pragma(`secure_delete = ${Number(previous) ? 'ON' : 'OFF'}`);
    }
    return cleared;
  }
}
