import type Sqlite from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { messageStatusValues, runStatusValues, turnStatusValues } from '../../../shared/types/run';
import { requestAttemptSchema,executionMetadataSchema } from '../../../shared/schemas/persistence';
import { timestampSchema } from '../../../shared/schemas/common';
import { providerModelSchema } from '../../../shared/schemas/provider';
import { runEventSchema } from '../../../shared/schemas/run';
import { requestUsageSchema } from '../../../shared/schemas/usage';
import { artifactContentSchemas, artifactIssueSchema, artifactKindSchema, artifactNothingKinds } from '../../../shared/schemas/artifact';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import { errorCodeSchema } from '../../../shared/schemas/error';
import { codeExportReasonSchema } from '../../../shared/schemas/codeExport';
import { candidatePathSchema } from '../../../shared/schemas/artifact';

export type DatabaseValidation = { schemaVersion: number; counts: { runs: number; turns: number; messages: number; events: number }; evidenceSha256: string };

export function validateDatabase(db: Sqlite.Database): DatabaseValidation {
  return db.transaction(() => {
    const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('SQLite integrity check failed');
    if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('SQLite foreign key check failed');

    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];
    for (const table of ['rooms', 'providers', 'agents', 'workflow_runs', 'turns', 'messages', 'run_events', 'key_records', 'schema_backups']) {
      if (!tables.includes(table)) throw new Error('Recovery schema is incomplete');
    }
    // An intact original schema may predate the ledger; report unknown version 0 without adding one.
    const versions = tables.includes('schema_migrations') ? db.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all() as number[] : [];
    if (versions.some((version, index) => version !== index + 1)) throw new Error('Invalid migration ledger');
    const modern = (versions.at(-1)??0)>=2;
    const version = versions.at(-1) ?? 0;
    // D133: migration 14 dropped the trial and cost tables. An older database about to be upgraded is still checked at
    // the SQL level (tables, triggers, identities); its rows are not parsed with schemas that no longer exist.
    const costTables = version < 14;
    const reconciliations = version >= 5 && costTables;
    if (version >= 4 && costTables) {
      if (!tables.includes('controlled_trials')) throw new Error('Recovery v4 schema is incomplete');
      const unresolvedIndex = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name='idx_controlled_trial_unresolved'").pluck().get() as string | undefined;
      if (unresolvedIndex?.replace(/\s+/gu, '').toLowerCase().replace(/;$/u, '') !== "createuniqueindexidx_controlled_trial_unresolvedoncontrolled_trials((1))wherestatein('reserved','unknown')" + (reconciliations ? "andreservation_released=0" : "")) throw new Error('Missing trial reservation uniqueness');
      const indexes = db.prepare("PRAGMA index_list('controlled_trials')").all() as Array<{ name: string; unique: number; partial: number }>;
      if (!indexes.some(index => index.unique === 1 && index.partial === 0 && JSON.stringify((db.prepare(`PRAGMA index_info("${index.name.replaceAll('"', '""')}")`).all() as Array<{ name: string }>).map(column => column.name)) === '["request_id"]')) throw new Error('Missing trial request identity uniqueness');
      const unresolved = db.prepare("SELECT COUNT(*) FROM controlled_trials WHERE state IN ('reserved','unknown')" + (reconciliations ? ' AND reservation_released=0' : '')).pluck().get() as number;
      if (unresolved > 1) throw new Error('Multiple unresolved trial reservations');
      assertNoRows(db, "SELECT 1 FROM controlled_trials WHERE json_extract(data_json,'$.id') IS NOT id OR json_extract(data_json,'$.requestId') IS NOT request_id OR json_extract(data_json,'$.providerId') IS NOT provider_id OR json_extract(data_json,'$.state') IS NOT state LIMIT 1", 'Trial reservation identity mismatch');
    }
    if (reconciliations) {
      if (!tables.includes('controlled_trial_reconciliations')) throw new Error('Recovery v5 schema is incomplete');
      for (const action of ['update', 'delete']) {
        const name = `prevent_trial_reconciliation_${action}`;
        const trigger = db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").pluck().get(name) as string | undefined;
        const expected = `CREATE TRIGGER ${name} BEFORE ${action.toUpperCase()} ON controlled_trial_reconciliations BEGIN SELECT RAISE(ABORT,'Reconciliation audits are append-only'); END`;
        if (trigger?.replace(/\s+/gu, '').toLowerCase().replace(/;$/u, '') !== expected.replace(/\s+/gu, '').toLowerCase()) throw new Error('Missing immutable reconciliation audit protection');
      }
      const releaseIndex = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name='idx_controlled_trial_release'").pluck().get() as string | undefined;
      if (releaseIndex?.replace(/\s+/gu, '').toLowerCase().replace(/;$/u, '') !== "createuniqueindexidx_controlled_trial_releaseoncontrolled_trial_reconciliations(trial_id)wheredecision='release_reservation'") throw new Error('Missing reconciliation release uniqueness');
      assertNoRows(db, "SELECT 1 FROM controlled_trials WHERE typeof(reservation_released)<>'integer' OR reservation_released NOT IN (0,1) OR (reservation_released=1 AND state<>'unknown') LIMIT 1", 'Invalid trial release marker');
      assertNoRows(db, `SELECT 1 FROM controlled_trial_reconciliations a LEFT JOIN controlled_trials t ON t.id=a.trial_id
        WHERE t.id IS NULL OR t.state<>'unknown' OR json_extract(a.data_json,'$.id') IS NOT a.id OR json_extract(a.data_json,'$.trialId') IS NOT a.trial_id
          OR json_extract(a.data_json,'$.decision') IS NOT a.decision OR json_extract(a.data_json,'$.reviewedAt') IS NOT a.reviewed_at
          OR json_extract(a.data_json,'$.requestId') IS NOT t.request_id OR json_extract(a.data_json,'$.providerId') IS NOT t.provider_id LIMIT 1`, 'Invalid reconciliation audit');
      assertNoRows(db, "SELECT 1 FROM controlled_trials t WHERE t.reservation_released <> EXISTS(SELECT 1 FROM controlled_trial_reconciliations a WHERE a.trial_id=t.id AND a.decision='release_reservation') LIMIT 1", 'Trial release is missing explicit reconciliation evidence');
    }
    if ((versions.at(-1) ?? 0) >= 3) {
      for (const [table, required] of Object.entries({ rooms: ['archived_at'], agents: ['archived_at','configuration_version'], providers: ['is_default','default_model_id','custom_models_json','key_revision'] })) {
        const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>).map(c => c.name));
        if (required.some(column => !columns.has(column))) throw new Error('Recovery v3 schema is incomplete');
      }
      assertNoRows(db, "SELECT 1 FROM agents WHERE enabled NOT IN (0,1) OR configuration_version NOT IN (0,1) LIMIT 1", 'Invalid Agent configuration');
      assertNoRows(db, "SELECT 1 FROM providers WHERE enabled NOT IN (0,1) OR is_default NOT IN (0,1) OR (is_default=1 AND enabled<>1) OR typeof(key_revision)<>'text' OR length(key_revision)=0 LIMIT 1", 'Invalid Provider configuration');
      assertNoRows(db, 'SELECT 1 WHERE (SELECT COUNT(*) FROM providers WHERE is_default=1)>1', 'Invalid default Provider');
      assertNoRows(db, "SELECT 1 FROM providers p JOIN key_records k ON k.id=p.api_key_reference WHERE k.provider_id<>p.id LIMIT 1", 'Invalid Provider Key ownership');
      for (const table of ['rooms','agents']) {
        for (const row of db.prepare(`SELECT archived_at FROM ${table} WHERE archived_at IS NOT NULL`).iterate() as Iterable<{archived_at:unknown}>) {
          if (!timestampSchema.safeParse(row.archived_at).success) throw new Error('Invalid archive timestamp');
        }
      }
      for (const row of db.prepare('SELECT custom_models_json FROM providers').iterate() as Iterable<{custom_models_json:string}>) {
        let models: unknown;
        try { models=JSON.parse(row.custom_models_json); } catch { throw new Error('Invalid Provider model JSON'); }
        if (!Array.isArray(models) || models.some(model => !providerModelSchema.safeParse(model).success) || new Set(models.map(model => (model as {id:string}).id)).size!==models.length) throw new Error('Invalid Provider models');
      }
    }

    if (modern && !tables.includes('request_attempts')) throw new Error('Recovery v2 schema is incomplete');

    for (const [table, statuses] of [['workflow_runs', runStatusValues], ['turns', turnStatusValues], ['messages', messageStatusValues]] as const) {
      if (db.prepare(`SELECT 1 FROM ${table} WHERE status NOT IN (${statuses.map(() => '?').join(',')}) LIMIT 1`).get(...statuses)) throw new Error('Invalid persisted status');
    }
    assertNoRows(db, "SELECT 1 FROM workflow_runs WHERE NOT json_valid(workflow_snapshot) LIMIT 1", 'Invalid workflow JSON');
    assertNoRows(db, "SELECT 1 FROM workflow_runs WHERE json_type(workflow_snapshot) <> 'object' LIMIT 1", 'Invalid workflow JSON');
    assertNoRows(db, 'SELECT 1 FROM run_events WHERE NOT json_valid(payload_json) LIMIT 1', 'Invalid event JSON');
    assertNoRows(db, `SELECT 1 FROM (
      SELECT sequence, ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY sequence) AS expected FROM run_events
    ) WHERE sequence <> expected LIMIT 1`, 'Invalid event sequence');

    assertNoRows(db, `SELECT 1 FROM turns t JOIN workflow_runs r ON r.id = t.run_id JOIN agents a ON a.id = t.agent_id
      WHERE a.room_id <> r.room_id LIMIT 1`, 'Invalid Turn identity');
    assertNoRows(db, `SELECT 1 FROM messages m LEFT JOIN workflow_runs r ON r.id = m.run_id LEFT JOIN turns t ON t.id = m.turn_id
      WHERE (m.run_id IS NOT NULL AND m.room_id <> r.room_id)
      OR (m.turn_id IS NOT NULL AND (m.run_id IS NULL OR t.run_id <> m.run_id)) LIMIT 1`, 'Invalid Message identity');
    assertNoRows(db, `SELECT 1 FROM workflow_runs r LEFT JOIN turns t ON t.id = r.current_turn_id LEFT JOIN agents a ON a.id = r.current_agent_id
      WHERE (r.current_turn_id IS NOT NULL AND (t.id IS NULL OR t.run_id <> r.id))
      OR (r.current_agent_id IS NOT NULL AND (a.id IS NULL OR a.room_id <> r.room_id)) LIMIT 1`, 'Invalid Run identity');
    // v0 stored Turn identity only in payload; validate it without rewriting history.
    assertNoRows(db, `SELECT 1 FROM run_events e LEFT JOIN turns t ON t.id = COALESCE(e.turn_id, json_extract(e.payload_json, '$.turnId'))
      LEFT JOIN messages m ON m.id = json_extract(e.payload_json, '$.messageId')
      WHERE ${modern?'e.protocol_version=0 AND':''} ((COALESCE(e.turn_id, json_extract(e.payload_json, '$.turnId')) IS NOT NULL AND (t.id IS NULL OR t.run_id <> e.run_id))
      OR (json_type(e.payload_json, '$.turnId') IS NOT NULL AND (t.id IS NULL OR json_extract(e.payload_json, '$.turnId') IS NOT t.id))
      OR (json_type(e.payload_json, '$.requestId') IS NOT NULL AND (t.id IS NULL OR json_extract(e.payload_json, '$.requestId') IS NOT t.request_id))
      OR (json_type(e.payload_json, '$.agentId') IS NOT NULL AND (t.id IS NULL OR json_extract(e.payload_json, '$.agentId') IS NOT t.agent_id))
      OR (json_type(e.payload_json, '$.messageId') IS NOT NULL AND (m.id IS NULL OR m.run_id IS NOT e.run_id OR m.turn_id IS NOT t.id))) LIMIT 1`, 'Invalid event identity');

    if (modern) {
      assertNoRows(db,"SELECT 1 FROM run_events WHERE typeof(protocol_version)<>'integer' OR protocol_version<0 OR protocol_version>9007199254740991 LIMIT 1",'Invalid event protocol');
      assertNoRows(db,`SELECT 1 FROM run_events e LEFT JOIN turns t ON t.id=e.turn_id LEFT JOIN request_attempts a ON a.request_id=e.request_id
        WHERE (e.turn_id IS NOT NULL AND (t.id IS NULL OR t.run_id<>e.run_id)) OR (e.request_id IS NOT NULL AND (a.request_id IS NULL OR a.run_id<>e.run_id OR (e.turn_id IS NOT NULL AND a.turn_id<>e.turn_id))) LIMIT 1`,'Invalid event record identity');
      assertNoRows(db,`SELECT 1 FROM request_attempts a JOIN turns t ON t.id=a.turn_id JOIN messages m ON m.id=a.message_id JOIN workflow_runs r ON r.id=a.run_id
        WHERE t.run_id<>a.run_id OR m.run_id<>a.run_id OR m.turn_id<>a.turn_id OR m.room_id<>r.room_id LIMIT 1`,'Invalid Attempt identity');
      const attempts = db.prepare(`SELECT request_id AS requestId,run_id AS runId,turn_id AS turnId,message_id AS messageId,attempt_index AS attemptIndex,status,input_snapshot AS inputSnapshot,
        provider_request_id AS providerRequestId,created_at AS createdAt,started_at AS startedAt,finished_at AS finishedAt,updated_at AS updatedAt FROM request_attempts`).iterate() as Iterable<Record<string,unknown>>;
      for (const row of attempts) {
        let input: unknown = null;
        try { if(row.inputSnapshot!==null) input=JSON.parse(row.inputSnapshot as string); } catch {throw new Error('Invalid Attempt JSON');}
        if(!requestAttemptSchema.safeParse({...row,inputSnapshot:input}).success) throw new Error('Invalid Attempt evidence');
      }
      const runs=db.prepare(`SELECT task,members_snapshot AS membersSnapshot,next_turn_index AS nextTurnIndex,elapsed_execution_ms AS elapsedExecutionMs,mode,max_turns AS maxTurns,
        max_duration_ms AS maxDurationMs,output_token_limit AS outputTokenLimit,current_turn_id AS currentTurnId,current_agent_id AS currentAgentId,started_at AS startedAt,finished_at AS finishedAt,
        created_at AS createdAt,updated_at AS updatedAt FROM workflow_runs`).iterate() as Iterable<Record<string,unknown>>;
      for(const row of runs) {
        let members:unknown=null;
        try {if(row.membersSnapshot!==null) members=JSON.parse(row.membersSnapshot as string);} catch {throw new Error('Invalid member JSON');}
        if(!executionMetadataSchema.safeParse({...row,membersSnapshot:members}).success) throw new Error('Invalid Run execution metadata');
      }
      assertNoRows(db,"SELECT 1 FROM messages WHERE sort_key IS NULL OR typeof(sort_key)<>'integer' OR sort_key<1 LIMIT 1",'Invalid Message order');
      assertNoRows(db,"SELECT 1 WHERE (SELECT value FROM persistence_counters WHERE name='message') IS NULL OR (SELECT value FROM persistence_counters WHERE name='message')<COALESCE((SELECT MAX(sort_key) FROM messages),0)",'Invalid Message counter');
      const events=db.prepare('SELECT run_id,turn_id,request_id,sequence,type,payload_json,timestamp FROM run_events WHERE protocol_version=1').iterate() as Iterable<{run_id:string;turn_id:string|null;request_id:string|null;sequence:number;type:string;payload_json:string;timestamp:string}>;
      for(const row of events) {
        const result=runEventSchema.safeParse({version:1,runId:row.run_id,turnId:row.turn_id??undefined,requestId:row.request_id??undefined,sequence:row.sequence,type:row.type,payload:JSON.parse(row.payload_json),timestamp:row.timestamp});
        if(!result.success) throw new Error('Invalid v1 event');
        const event=result.data;
        if(event.turnId) {
          const attempt=db.prepare('SELECT run_id AS runId,turn_id AS turnId,message_id AS messageId FROM request_attempts WHERE request_id=?').get(event.requestId) as {runId:string;turnId:string;messageId:string}|undefined;
          const turn=db.prepare('SELECT agent_id FROM turns WHERE id=?').get(event.turnId) as {agent_id:string}|undefined;
          if(!attempt || attempt.runId!==event.runId || attempt.turnId!==event.turnId || !turn || 'messageId' in event.payload && event.payload.messageId!==attempt.messageId || 'agentId' in event.payload && event.payload.agentId!==turn.agent_id) throw new Error('Invalid event Attempt identity');
          if('senderName' in event.payload && event.payload.senderName!==db.prepare('SELECT sender_name FROM messages WHERE id=?').pluck().get(attempt.messageId)) throw new Error('Invalid event sender identity');
        }
      }
    }

    const hash = createHash('sha256');
    const schema = db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name').raw().all();
    if ((versions.at(-1) ?? 0) >= 6) {
      for (const table of ['host_actions', 'host_instruction_revisions', 'message_versions', 'message_slots']) if (!tables.includes(table)) throw new Error('Recovery v6 schema is incomplete');
      for (const name of ['host_action_identity_immutable', 'host_action_status_order', 'host_action_no_delete', 'host_instruction_immutable', 'message_version_immutable']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing host/version history protection');
      }
      assertNoRows(db, "SELECT 1 FROM messages m WHERE m.run_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM message_versions v WHERE v.message_id=m.id AND v.run_id=m.run_id) LIMIT 1", 'Message without version record');
      assertNoRows(db, `SELECT 1 FROM message_versions v JOIN messages m ON m.id=v.message_id LEFT JOIN message_slots s ON s.slot_id=v.slot_id
        WHERE s.slot_id IS NULL OR s.run_id<>v.run_id OR (s.turn_id IS NOT m.turn_id) OR (m.turn_id IS NOT NULL AND v.slot_id<>m.turn_id)
          OR (m.parent_version_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM message_versions p WHERE p.message_id=m.parent_version_id AND p.slot_id=v.slot_id)) LIMIT 1`, 'Inconsistent message version chain');
      assertNoRows(db, "SELECT 1 FROM message_slots s WHERE NOT EXISTS(SELECT 1 FROM message_versions v WHERE v.message_id=s.active_message_id AND v.slot_id=s.slot_id) LIMIT 1", 'Invalid active message version');
      assertNoRows(db, `SELECT 1 FROM host_actions a WHERE (a.message_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.id=a.message_id AND m.run_id=a.run_id))
        OR (a.turn_id IS NOT NULL AND (a.kind<>'setOverride' OR a.status<>'consumed' OR NOT EXISTS(SELECT 1 FROM turns t WHERE t.id=a.turn_id AND t.run_id=a.run_id AND t.override_action_id=a.id))) LIMIT 1`, 'Invalid host action identity');
      // D111 (v10): a continuation answer references its continuation's interjection instead of a consumed Override.
      const continuation = (versions.at(-1) ?? 0) >= 10 ? ' AND NOT EXISTS(SELECT 1 FROM run_continuations c WHERE c.action_id=t.override_action_id AND c.run_id=t.run_id)' : '';
      assertNoRows(db, `SELECT 1 FROM turns t LEFT JOIN host_actions a ON a.id=t.override_action_id WHERE t.override_action_id IS NOT NULL${continuation} AND (a.id IS NULL OR a.run_id<>t.run_id OR a.turn_id IS NOT t.id OR a.agent_id<>t.agent_id) LIMIT 1`, 'Invalid override Turn');
      assertNoRows(db, "SELECT 1 FROM host_instruction_revisions r JOIN host_actions a ON a.id=r.action_id WHERE a.run_id<>r.run_id OR a.kind NOT IN ('setInstruction','clearInstruction') LIMIT 1", 'Invalid instruction revision');
    }
    if ((versions.at(-1) ?? 0) >= 8) {
      const columns = db.prepare("SELECT name FROM pragma_table_info('request_attempts')").pluck().all() as string[];
      if (!columns.includes('finish_reason') || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='request_attempt_finish_once'").get()) throw new Error('Recovery v8 schema is incomplete');
      assertNoRows(db, "SELECT 1 FROM request_attempts WHERE finish_reason IS NOT NULL AND (status<>'completed' OR finish_reason NOT IN ('stop','length')) LIMIT 1", 'Invalid attempt finish reason');
    }
    if (version >= 7 && costTables) {
      for (const table of ['run_budgets', 'request_charges']) if (!tables.includes(table)) throw new Error('Recovery v7 schema is incomplete');
      for (const name of ['run_budget_limit_immutable', 'run_budget_no_delete', 'request_charge_identity_insert', 'request_charge_identity_immutable',
        'request_charge_settle_once', 'request_charge_result_once', 'request_charge_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing budget ledger protection');
      }
      assertNoRows(db, 'SELECT 1 FROM workflow_runs r WHERE NOT EXISTS(SELECT 1 FROM run_budgets b WHERE b.run_id=r.id) LIMIT 1', 'Run without budget');
      assertNoRows(db, 'SELECT 1 FROM request_charges c LEFT JOIN request_attempts a ON a.request_id=c.request_id WHERE a.request_id IS NULL OR a.run_id<>c.run_id LIMIT 1', 'Invalid charge identity');
      assertNoRows(db, "SELECT 1 FROM run_budgets WHERE blocked_json IS NOT NULL AND NOT json_valid(blocked_json) LIMIT 1", 'Invalid budget block');
    }
    const artifacts = version >= 12;
    // R14: from migration 12 artifact requests are a third ledger table that pricing and write-offs may refer to.
    const artifactCharge = (alias: string, state: string, extra = '') => artifacts && costTables
      ? ` AND NOT EXISTS(SELECT 1 FROM artifact_charges c WHERE c.request_id=${alias}.request_id AND c.run_id=${alias}.run_id AND c.state='${state}'${extra})` : '';
    if ((versions.at(-1) ?? 0) >= 9) {
      for (const table of ['context_summaries', 'summary_requests', 'summary_confirmations', ...(costTables ? ['run_budget_topups', 'summary_charges', 'charge_pricing', 'charge_writeoffs'] : [])]) {
        if (!tables.includes(table)) throw new Error('Recovery v9 schema is incomplete');
      }
      for (const name of ['context_summary_immutable', 'context_summary_no_delete',
        'summary_request_insert', 'summary_request_identity_immutable', 'summary_request_finish_once', 'summary_request_no_delete', 'summary_confirmation_insert',
        'summary_confirmation_immutable', 'summary_confirmation_no_delete',
        ...(costTables ? ['run_budget_topup_insert', 'run_budget_topup_immutable', 'run_budget_topup_no_delete', 'summary_charge_identity_insert', 'summary_charge_identity_immutable', 'summary_charge_settle_once',
          'summary_charge_result_once', 'summary_charge_no_delete', 'charge_pricing_insert', 'charge_pricing_immutable', 'charge_pricing_no_delete',
          'charge_writeoff_insert', 'charge_writeoff_immutable', 'charge_writeoff_no_delete'] : [])]) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing R13B ledger protection');
      }
      assertNoRows(db, `SELECT 1 FROM context_summaries s LEFT JOIN message_slots m ON m.slot_id=s.id
        WHERE m.slot_id IS NULL OR m.run_id<>s.run_id OR m.turn_id IS NOT NULL LIMIT 1`, 'Summary without its timeline slot');
      assertNoRows(db, `SELECT 1 FROM summary_requests r JOIN messages m ON m.id=r.message_id JOIN message_versions v ON v.message_id=m.id
        WHERE m.sender_type<>'system' OR m.run_id<>r.run_id OR v.slot_id<>r.summary_id LIMIT 1`, 'Invalid summary request identity');
      if (costTables) {
        assertNoRows(db, "SELECT 1 FROM summary_charges c LEFT JOIN summary_requests r ON r.request_id=c.request_id WHERE r.request_id IS NULL OR r.run_id<>c.run_id LIMIT 1", 'Invalid summary charge identity');
        assertNoRows(db, `SELECT 1 FROM charge_pricing p WHERE NOT EXISTS(SELECT 1 FROM request_charges c WHERE c.request_id=p.request_id AND c.run_id=p.run_id AND c.state='settled')
        AND NOT EXISTS(SELECT 1 FROM summary_charges c WHERE c.request_id=p.request_id AND c.run_id=p.run_id AND c.state='settled')${artifactCharge('p', 'settled')} LIMIT 1`, 'Pricing without a settled charge');
        assertNoRows(db, `SELECT 1 FROM charge_writeoffs w WHERE NOT EXISTS(SELECT 1 FROM request_charges c WHERE c.request_id=w.request_id AND c.run_id=w.run_id AND c.state='unknown' AND w.amount_micro<=c.reserved_micro)
        AND NOT EXISTS(SELECT 1 FROM summary_charges c WHERE c.request_id=w.request_id AND c.run_id=w.run_id AND c.state='unknown' AND w.amount_micro<=c.reserved_micro)${artifactCharge('w', 'unknown', ' AND w.amount_micro<=c.reserved_micro')} LIMIT 1`, 'Write-off without an unknown charge');
        assertNoRows(db, `SELECT 1 FROM run_budgets b WHERE b.limit_micro + COALESCE((SELECT SUM(t.amount_micro) FROM run_budget_topups t WHERE t.run_id=b.run_id),0) > 1000000000 LIMIT 1`, 'Run budget above the limit');
      }
    }
    if ((versions.at(-1) ?? 0) >= 10) {
      if (!tables.includes('run_continuations')) throw new Error('Recovery v10 schema is incomplete');
      for (const name of ['run_continuation_insert', 'run_continuation_immutable', 'run_continuation_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing continuation protection');
      }
      assertNoRows(db, `SELECT 1 FROM run_continuations c LEFT JOIN host_actions a ON a.id=c.action_id
        WHERE a.id IS NULL OR a.run_id<>c.run_id OR a.kind<>'interject' LIMIT 1`, 'Invalid continuation identity');
      assertNoRows(db, `SELECT 1 FROM turns t JOIN run_continuations c ON c.action_id=t.override_action_id
        WHERE c.run_id<>t.run_id OR NOT EXISTS(SELECT 1 FROM json_each(c.agent_ids_json) j WHERE j.value=t.agent_id)
          OR (SELECT COUNT(*) FROM turns u WHERE u.override_action_id=c.action_id) > json_array_length(c.agent_ids_json) LIMIT 1`, 'Invalid continuation Turn');
    }
    if (version >= 11 && costTables) {
      if (!tables.includes('provider_target_approvals')) throw new Error('Recovery v11 schema is incomplete');
      // D113: an approval names an existing real Provider of the same kind; a stale Key revision is harmless (unused).
      assertNoRows(db, `SELECT 1 FROM provider_target_approvals a LEFT JOIN providers p ON p.id=a.provider_id
        WHERE p.id IS NULL OR p.type<>a.kind OR a.kind='mock' LIMIT 1`, 'Invalid target approval');
    }
    if (artifacts) {
      for (const table of ['artifacts', 'artifact_versions', 'artifact_sources', 'artifact_requests', 'artifact_exports', ...(costTables ? ['artifact_charges', 'artifact_adoptions'] : [])]) {
        if (!tables.includes(table)) throw new Error('Recovery v12 schema is incomplete');
      }
      for (const name of ['artifact_insert', 'artifact_immutable', 'artifact_no_delete', 'artifact_version_insert', 'artifact_version_identity_immutable', 'artifact_version_output_once',
        'artifact_version_no_delete', 'artifact_source_insert', 'artifact_source_immutable', 'artifact_source_no_delete', 'artifact_request_insert', 'artifact_request_identity_immutable',
        'artifact_request_finish_once', 'artifact_request_no_delete',
        ...(costTables ? ['artifact_charge_identity_insert', 'artifact_charge_identity_immutable', 'artifact_charge_settle_once', 'artifact_charge_result_once', 'artifact_charge_no_delete', 'artifact_adoption_insert', 'artifact_adoption_immutable', 'artifact_adoption_no_delete'] : []),
        'artifact_export_insert', 'artifact_export_immutable', 'artifact_export_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing R14 artifact protection');
      }
      // The recreated migration 9 cross-checks must also know artifact requests.
      if (costTables) for (const name of ['charge_pricing_insert', 'charge_writeoff_insert']) {
        const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").pluck().get(name) as string | undefined;
        if (!sql?.includes('FROM artifact_charges')) throw new Error('Missing R14 ledger protection');
      }
      assertNoRows(db, "SELECT 1 FROM artifacts a LEFT JOIN workflow_runs r ON r.id=a.run_id WHERE r.id IS NULL OR r.room_id<>a.room_id LIMIT 1", 'Invalid artifact identity');
      assertNoRows(db, `SELECT 1 FROM artifact_versions v LEFT JOIN artifacts a ON a.id=v.artifact_id LEFT JOIN artifact_versions p ON p.id=v.parent_version_id
        WHERE a.id IS NULL OR a.run_id<>v.run_id OR (v.parent_version_id IS NOT NULL AND (p.id IS NULL OR p.artifact_id<>v.artifact_id OR p.version_number>=v.version_number))
          OR v.version_number <> (SELECT COUNT(*) FROM artifact_versions u WHERE u.artifact_id=v.artifact_id AND u.version_number<=v.version_number) LIMIT 1`, 'Invalid artifact version');
      assertNoRows(db, `SELECT 1 FROM artifact_versions v WHERE v.origin<>'edit' AND NOT EXISTS(SELECT 1 FROM artifact_requests r WHERE r.version_id=v.id) LIMIT 1`, 'Generated artifact version without its request');
      assertNoRows(db, `SELECT 1 FROM artifact_versions v JOIN artifact_requests r ON r.version_id=v.id
        WHERE r.run_id<>v.run_id OR r.agent_id IS NOT v.agent_id OR v.origin='edit' OR (v.validation<>'pending' AND r.status<>'completed') LIMIT 1`, 'Invalid artifact request identity');
      assertNoRows(db, `SELECT 1 FROM artifact_sources s JOIN artifact_versions v ON v.id=s.version_id JOIN messages m ON m.id=s.message_id
        WHERE v.run_id<>s.run_id OR m.run_id<>s.run_id LIMIT 1`, 'Artifact source outside its Run');
      if (costTables) assertNoRows(db, "SELECT 1 FROM artifact_charges c LEFT JOIN artifact_requests r ON r.request_id=c.request_id WHERE r.request_id IS NULL OR r.run_id<>c.run_id LIMIT 1", 'Invalid artifact charge identity');
      if (costTables) assertNoRows(db, `SELECT 1 FROM artifact_adoptions d LEFT JOIN artifact_versions v ON v.id=d.version_id
        WHERE v.id IS NULL OR v.run_id<>d.run_id OR v.validation<>'valid' OR v.origin='edit' LIMIT 1`, 'Invalid artifact adoption');
      assertNoRows(db, `SELECT 1 FROM artifact_exports e LEFT JOIN artifact_versions v ON v.id=e.version_id LEFT JOIN artifacts a ON a.id=v.artifact_id
        WHERE v.id IS NULL OR v.run_id<>e.run_id OR v.validation<>'valid' OR (e.target='file' AND a.kind='code')${costTables ? " OR (v.origin<>'edit' AND NOT EXISTS(SELECT 1 FROM artifact_adoptions d WHERE d.version_id=v.id))" : ''} LIMIT 1`, 'Invalid artifact export');
      for (const row of db.prepare('SELECT a.kind,v.validation,v.content_json AS content,v.issues_json AS issues,v.empty_reason AS empty FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact_id')
        .iterate() as Iterable<{ kind: string; validation: string; content: string | null; issues: string | null; empty: string | null }>) {
        const kind = artifactKindSchema.parse(row.kind);
        // D124: only kinds a discussion may lack can be empty.
        if (row.empty !== null && !artifactNothingKinds.includes(kind)) throw new Error('Invalid empty artifact');
        if (row.content !== null && !artifactContentSchemas[kind].safeParse(JSON.parse(row.content)).success) throw new Error('Invalid artifact content');
        if (row.issues !== null && !(JSON.parse(row.issues) as unknown[]).every(issue => artifactIssueSchema.safeParse(issue).success)) throw new Error('Invalid artifact issues');
      }
      for (const row of db.prepare('SELECT request_id,input_snapshot,error_code FROM artifact_requests').iterate() as Iterable<{ request_id: string; input_snapshot: string; error_code: string | null }>) {
        if (row.error_code !== null && !errorCodeSchema.safeParse(row.error_code).success) throw new Error('Invalid artifact request error');
        const input = streamChatInputSchema.safeParse(JSON.parse(row.input_snapshot));
        if (!input.success || input.data.requestId !== row.request_id) throw new Error('Invalid artifact request input');
      }
    }
    if ((versions.at(-1) ?? 0) >= 13) {
      // R15: code writes are append-only records of an effective code version and what happened to each of its files.
      for (const table of ['code_exports', 'code_export_files']) if (!tables.includes(table)) throw new Error('Recovery v13 schema is incomplete');
      for (const name of ['code_export_insert', 'code_export_immutable', 'code_export_no_delete', 'code_export_file_immutable', 'code_export_file_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing R15 code export protection');
      }
      assertNoRows(db, `SELECT 1 FROM code_exports e LEFT JOIN artifact_versions v ON v.id=e.version_id LEFT JOIN artifacts a ON a.id=v.artifact_id
        WHERE v.id IS NULL OR v.run_id<>e.run_id OR a.kind<>'code' OR v.validation<>'valid'${costTables ? " OR (v.origin<>'edit' AND NOT EXISTS(SELECT 1 FROM artifact_adoptions d WHERE d.version_id=v.id))" : ''} LIMIT 1`, 'Invalid code export');
      assertNoRows(db, "SELECT 1 FROM code_exports e WHERE NOT EXISTS(SELECT 1 FROM code_export_files f WHERE f.export_id=e.id) LIMIT 1", 'Code export without files');
      assertNoRows(db, `SELECT 1 FROM code_export_files f WHERE f.position <> (SELECT COUNT(*) FROM code_export_files g WHERE g.export_id=f.export_id AND g.position<f.position)
        OR f.content_sha256 GLOB '*[^0-9a-f]*' LIMIT 1`, 'Invalid code export file');
      for (const row of db.prepare('SELECT path,reason FROM code_export_files').iterate() as Iterable<{ path: string; reason: string | null }>) {
        if (!candidatePathSchema.safeParse(row.path).success || (row.reason !== null && !codeExportReasonSchema.safeParse(row.reason).success)) throw new Error('Invalid code export file');
      }
    }
    if (!costTables) {
      // D133: token usage lives in one table; no trial or cost table may come back.
      if (!tables.includes('request_usage')) throw new Error('Recovery v14 schema is incomplete');
      for (const table of ['controlled_trials', 'controlled_trial_reconciliations', 'run_budgets', 'run_budget_topups', 'request_charges', 'summary_charges', 'artifact_charges', 'charge_pricing', 'charge_writeoffs', 'provider_target_approvals', 'artifact_adoptions']) {
        if (tables.includes(table)) throw new Error('Recovery v14 schema still holds a removed table');
      }
      if (!tables.includes('summary_use_events') || !tables.includes('provider_model_discovery')) throw new Error('Recovery v14 schema is incomplete');
      for (const name of ['summary_use_event_insert', 'summary_use_event_immutable', 'summary_use_event_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing summary use protection');
      }
      for (const name of ['request_usage_insert', 'request_usage_identity_immutable', 'request_usage_close_once', 'request_usage_result_once', 'request_usage_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing usage protection');
      }
      assertNoRows(db, `SELECT 1 FROM request_usage u
        LEFT JOIN request_attempts a ON u.kind='turn' AND a.request_id=u.request_id AND a.run_id=u.run_id
        LEFT JOIN summary_requests s ON u.kind='summary' AND s.request_id=u.request_id AND s.run_id=u.run_id
        LEFT JOIN artifact_requests r ON u.kind='artifact' AND r.request_id=u.request_id AND r.run_id=u.run_id
        ${version >= 16 ? "LEFT JOIN group_chat_schedule_requests g ON u.kind='schedule' AND g.request_id=u.request_id AND g.run_id=u.run_id" : ''}
        ${version >= 19 ? "LEFT JOIN memory_organizer_requests m ON u.kind='memory' AND m.request_id=u.request_id AND m.run_id=u.run_id AND m.agent_id=u.agent_id" : ''}
        WHERE a.request_id IS NULL AND s.request_id IS NULL AND r.request_id IS NULL${version >= 16 ? ' AND g.request_id IS NULL' : ''}${version >= 19 ? ' AND m.request_id IS NULL' : ''} LIMIT 1`, 'Invalid usage identity');
      for (const row of db.prepare(`SELECT request_id AS requestId,agent_id AS agentId,provider_id AS providerId,model_id AS modelId,kind,state,input_tokens AS inputTokens,
        output_tokens AS outputTokens,cache_hit_tokens AS cacheHitTokens,created_at AS createdAt,updated_at AS updatedAt FROM request_usage`).iterate() as Iterable<Record<string, unknown>>) {
        if (!requestUsageSchema.safeParse(row).success) throw new Error('Invalid usage evidence');
      }
    }
    if (version >= 15) {
      for (const table of ['attachments', 'message_attachments', 'run_task_attachments']) if (!tables.includes(table)) throw new Error('Recovery v15 schema is incomplete');
      for (const name of ['attachment_immutable', 'message_attachment_immutable', 'message_attachment_no_delete', 'run_task_attachment_immutable', 'run_task_attachment_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing attachment protection');
      }
      assertNoRows(db, "SELECT 1 FROM message_attachments l JOIN messages m ON m.id=l.message_id WHERE m.sender_type<>'user' LIMIT 1", 'Attachment on a message the host did not write');
    }
    if (version >= 16) {
      for (const table of ['group_chat_rounds', 'group_chat_speakers', 'group_chat_schedule_requests']) if (!tables.includes(table)) throw new Error('Recovery v16 schema is incomplete');
      for (const name of ['group_chat_round_state', 'group_chat_round_identity', 'group_chat_round_no_delete', 'group_chat_speaker_state', 'group_chat_speaker_no_delete',
        'group_chat_schedule_identity', 'group_chat_schedule_close_once', 'group_chat_schedule_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing group chat protection');
      }
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_group_chat_open_round'").get()) throw new Error('Missing group chat protection');
      assertNoRows(db, 'SELECT 1 FROM group_chat_speakers s JOIN group_chat_rounds r ON r.id=s.round_id JOIN turns t ON t.id=s.turn_id WHERE t.run_id<>r.run_id OR t.agent_id<>s.agent_id LIMIT 1', 'Group chat speaker does not match its Turn');
      assertNoRows(db, 'SELECT 1 FROM group_chat_schedule_requests q JOIN group_chat_rounds r ON r.id=q.round_id WHERE q.run_id<>r.run_id LIMIT 1', 'Schedule request does not match its round');
    }
    if (version >= 18) {
      for (const table of ['memory_settings', 'project_memory_settings', 'memories', 'discussion_artifact_refs']) {
        if (!tables.includes(table)) throw new Error('Recovery v18 schema is incomplete');
      }
      for (const name of ['project_memory_settings_project_only_insert', 'project_memory_settings_project_only_update', 'memories_source_insert',
        'memories_source_update', 'discussion_artifact_refs_insert', 'discussion_artifact_refs_update']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing memory and artifact protection');
      }
      const memorySetting = db.prepare('SELECT enabled FROM memory_settings WHERE id=1').pluck().get() as number | undefined;
      if (memorySetting !== 0 && memorySetting !== 1) throw new Error('Invalid memory setting');
      assertNoRows(db, "SELECT 1 FROM project_memory_settings s LEFT JOIN rooms r ON r.id=s.project_room_id WHERE r.kind<>'project' LIMIT 1", 'Project memory setting points outside a project');
      assertNoRows(db, `SELECT 1 FROM memories m
        LEFT JOIN messages source ON source.id=m.source_message_id
        LEFT JOIN workflow_runs source_run ON source_run.id=m.source_run_id
        WHERE (m.scope='global' AND m.project_room_id IS NOT NULL)
          OR (m.scope='project' AND m.project_room_id IS NULL)
          OR (m.source_type='message' AND (m.source_run_id IS NOT NULL OR source.id IS NULL OR source.room_id<>m.source_room_id))
          OR (m.source_type='message' AND m.scope='project' AND (m.project_room_id<>m.source_room_id OR COALESCE((SELECT kind FROM rooms WHERE id=m.source_room_id),'')<>'project'))
          OR (m.source_type='task' AND (m.source_message_id IS NOT NULL OR source_run.id IS NULL OR source_run.room_id<>m.source_room_id OR source_run.task IS NULL OR length(trim(source_run.task))=0))
          OR (m.source_type='task' AND m.scope='project' AND (m.project_room_id<>m.source_room_id OR COALESCE((SELECT kind FROM rooms WHERE id=m.source_room_id),'')<>'project'))
          OR (m.source_type='manual' AND (m.source_room_id IS NOT NULL OR m.source_run_id IS NOT NULL OR m.source_message_id IS NOT NULL)) LIMIT 1`, 'Invalid memory scope');
      assertNoRows(db, `SELECT 1 FROM discussion_artifact_refs ref
        LEFT JOIN workflow_runs target ON target.id=ref.run_id
        LEFT JOIN rooms project ON project.id=ref.project_room_id
        LEFT JOIN artifact_versions version ON version.id=ref.artifact_version_id
        LEFT JOIN artifacts artifact ON artifact.id=version.artifact_id
        WHERE target.room_id<>ref.project_room_id OR project.kind<>'project' OR version.validation<>'valid' OR artifact.room_id<>ref.project_room_id LIMIT 1`, 'Artifact reference points outside its project');
    }
    if (version >= 19) {
      if (!tables.includes('memory_organizer_requests')) throw new Error('Recovery v19 schema is incomplete');
      const ddl = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='memory_organizer_requests'").pluck().get() as string | undefined;
      if (!ddl?.includes("'interrupted'")) throw new Error('Recovery v19 schema is incomplete');
      for (const name of ['memory_organizer_request_identity', 'memory_organizer_request_close_once', 'memory_organizer_request_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(name)) throw new Error('Missing memory organizer protection');
      }
      assertNoRows(db, "SELECT 1 FROM memory_organizer_requests WHERE status NOT IN ('generating','completed','invalid','failed','aborted','interrupted') OR NOT json_valid(input_snapshot) LIMIT 1", 'Invalid memory organizer request');
    }
    if (version >= 20) {
      const runCols = (db.prepare('PRAGMA table_info(workflow_runs)').all() as Array<{ name: string }>).map(col => col.name);
      const msgCols = (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map(col => col.name);
      if (!runCols.includes('title') || !msgCols.includes('reasoning_text')) throw new Error('Recovery v20 schema is incomplete');
      assertNoRows(db, "SELECT 1 FROM workflow_runs WHERE title IS NOT NULL AND (length(trim(title)) = 0 OR length(title) > 80) LIMIT 1", 'Invalid run title');
    }
    if (version >= 21) {
      if (!tables.includes('messages_fts') || !tables.includes('artifacts_fts')) throw new Error('Recovery v21 schema is incomplete');
      for (const trigger of ['messages_fts_insert', 'messages_fts_update', 'messages_fts_delete', 'artifacts_fts_insert', 'artifacts_fts_update', 'artifacts_fts_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Missing full-text search index trigger');
      }
    }
    if (version >= 22) {
      for (const table of ['documents', 'run_task_documents', 'message_documents', 'project_documents', 'run_project_documents']) {
        if (!tables.includes(table)) throw new Error('Recovery v22 schema is incomplete');
      }
      for (const trigger of [
        'document_immutable',
        'run_task_document_immutable',
        'run_task_document_no_delete',
        'message_document_immutable',
        'message_document_no_delete',
        'project_documents_project_only_insert',
        'project_documents_project_only_update',
        'run_project_documents_project_only_insert',
        'run_project_document_immutable',
        'run_project_document_no_delete',
      ]) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Missing document attachment protection');
      }
      assertNoRows(db, `SELECT 1 FROM project_documents pd JOIN rooms r ON r.id=pd.project_room_id WHERE r.kind<>'project' LIMIT 1`, 'Project document belongs to a non-project room');
      assertNoRows(db, `SELECT 1 FROM run_project_documents rpd JOIN workflow_runs w ON w.id=rpd.run_id JOIN rooms r ON r.id=w.room_id WHERE r.kind<>'project' LIMIT 1`, 'Run project document belongs to a non-project run');
    }
    if (version >= 23) {
      const runCols = (db.prepare('PRAGMA table_info(workflow_runs)').all() as Array<{ name: string }>).map(col => col.name);
      if (!runCols.includes('forked_from_run_id') || !runCols.includes('forked_from_message_id') || !runCols.includes('forked_at_message_number')) {
        throw new Error('Recovery v23 schema is incomplete');
      }
      assertNoRows(db, 'SELECT 1 FROM workflow_runs WHERE forked_from_run_id = id LIMIT 1', 'Run cannot fork from itself');
      assertNoRows(db, 'SELECT 1 FROM workflow_runs WHERE forked_at_message_number IS NOT NULL AND forked_at_message_number < 1 LIMIT 1', 'Invalid fork message number');
    }
    if (version >= 24) {
      if (!tables.includes('group_chat_blind_batches')) throw new Error('Recovery v24 schema is incomplete');
      for (const trigger of ['blind_batch_identity', 'blind_batch_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Missing blind batch protection');
      }
      assertNoRows(db, `SELECT 1 FROM group_chat_blind_batches b JOIN group_chat_rounds r ON r.id=b.round_id WHERE b.run_id<>r.run_id LIMIT 1`, 'Blind batch round belongs to another run');
    }
    if (version >= 26) {
      const artifactSql = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='artifacts'").pluck().get() as string | undefined;
      if (!artifactSql || !artifactSql.includes("'adr'")) throw new Error('Recovery v26 schema is incomplete');
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_artifacts_run'").get()) throw new Error('Recovery v26 schema is incomplete');
      for (const trigger of ['artifact_insert', 'artifact_immutable', 'artifact_no_delete']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Missing artifact protection');
      }
    }
    hash.update(JSON.stringify(schema));
    for (const table of tables) {
      // D183: FTS5 internal shadow tables (e.g. *_config WITHOUT ROWID) are managed by SQLite; hash the virtual table itself instead.
      if (table.startsWith('messages_fts_') || table.startsWith('artifacts_fts_')) continue;
      hash.update(JSON.stringify(table));
      const identifier = '"' + table.replaceAll('"', '""') + '"';
      for (const row of db.prepare(`SELECT * FROM ${identifier} ORDER BY rowid`).safeIntegers().raw().iterate()) {
        hash.update(JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? { integer: value.toString() } : value) + '\n');
      }
    }
    return {
      schemaVersion: versions.at(-1) ?? 0,
      counts: { runs: count(db, 'workflow_runs'), turns: count(db, 'turns'), messages: count(db, 'messages'), events: count(db, 'run_events') },
      evidenceSha256: hash.digest('hex'),
    };
  })();
}

function assertNoRows(db: Sqlite.Database, sql: string, message: string): void {
  if (db.prepare(sql).get()) throw new Error(message);
}

function count(db: Sqlite.Database, table: string): number {
  return db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
}
