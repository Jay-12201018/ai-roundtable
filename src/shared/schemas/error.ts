import { z } from 'zod';
import './common';

export const errorMessages = {
  invalid_input: 'Invalid request parameters',
  invalid_response: 'Invalid response; refresh the run snapshot',
  forbidden: 'Permission denied',
  unsupported: 'This operation is not supported yet',
  not_found: 'Requested resource was not found',
  invalid_state: 'Operation is not allowed in the current state',
  internal_error: 'Operation failed',
  transport_error: 'IPC connection failed',
  authentication_failed: 'Provider authentication failed',
  rate_limited: 'Provider rate limit reached',
  timeout: 'Provider request timed out',
  cancelled: 'Request cancelled',
  network_error: 'Provider connection failed',
  // D138: the address resolved to a private or reserved network, which is never connected to directly.
  target_rejected: 'The address resolves to a private or reserved network',
  // D143: not in the built-in catalog.
  service_unsupported: 'This service is not supported',
  model_unsupported: 'This model is not supported',
  // D147: bytes that are not a PNG, JPEG or WebP; a stored image that can no longer be read.
  image_unsupported: 'Only PNG, JPEG and WebP images are supported',
  attachment_missing: 'A stored image could not be read',
  // D184: local document & code file attachments.
  document_unsupported: 'This file type is not supported as a document attachment',
  document_unreadable: 'The document could not be read as UTF-8 or PDF text',
  document_empty: 'The document contains no readable text',
  // D133: nothing raises this any more; events of old Runs keep it and recovery still has to read them.
  budget_exceeded: 'Run budget is insufficient for the next request',
} as const;
export const errorCodeSchema = z.enum(Object.keys(errorMessages) as [keyof typeof errorMessages, ...(keyof typeof errorMessages)[]]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;
const retryableCodes: readonly ErrorCode[] = ['transport_error', 'rate_limited', 'timeout', 'network_error'];
const errorFieldSchema = z.enum(['arguments', 'roomId', 'runId', 'turnId', 'messageId', 'cursor', 'task', 'workflowSnapshot', 'mode', 'maxTurns', 'maxDurationMs', 'outputTokenLimit', 'decision',
  'clientRequestId', 'kind', 'agentId', 'instructionId', 'content',
  'requestId', 'throughSlotId', 'summaryId',
  // R14 artifacts.
  'artifactId', 'versionId', 'text', 'sources', 'format', 'target',
  // R15 code export.
  'rootId', 'previewId', 'files',
  // D147 images.
  'attachmentIds', 'bytes',
  // D180 discussion title.
  'title',
  // D184 document & project reference attachments.
  'documentIds', 'projectDocumentIds', 'projectDocumentId', 'documentId', 'name',
  // D186 parallel blind-answer synthesis.
  'batchId']);
export type ErrorField = z.infer<typeof errorFieldSchema>;

/** What the service said went wrong: its HTTP status and its own error code, when that looks like one. Never its words. */
export const upstreamErrorSchema = z.object({ status: z.number().int().min(100).max(599), code: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u).optional() }).strict();
export type UpstreamError = z.infer<typeof upstreamErrorSchema>;
export const upstreamText = (upstream: UpstreamError | undefined) => !upstream ? '' : upstream.code ? `服务商返回：${upstream.code}（HTTP ${upstream.status}）` : `服务商返回：HTTP ${upstream.status}，没有错误码`;

/** D155: where a connection failed. Only this word is kept: no address, no Key, nothing the other end said. */
export const networkPhaseSchema = z.enum(['dns', 'tcp', 'tls', 'request', 'response']);
export type NetworkPhase = z.infer<typeof networkPhaseSchema>;
/** Failing in one of these, nothing of the request has been written: no Key, no content, nothing to bill. */
export const failedBeforeWriting = (phase: NetworkPhase | undefined) => phase === 'dns' || phase === 'tcp' || phase === 'tls';
const networkPhaseLabels: Record<NetworkPhase, string> = { dns: '解析服务地址', tcp: '建立连接', tls: '加密握手', request: '发送请求', response: '接收回复' };
export const networkPhaseText = (phase: NetworkPhase | undefined) => phase ? `失败在“${networkPhaseLabels[phase]}”这一步${failedBeforeWriting(phase) ? '，请求没有发出' : ''}` : '';

export const apiErrorSchema = z.object({
  code: errorCodeSchema, message: z.string(), retryable: z.boolean(), field: errorFieldSchema.optional(), upstream: upstreamErrorSchema.optional(), phase: networkPhaseSchema.optional(),
}).strict().refine((error) => error.message === errorMessages[error.code] && error.retryable === retryableCodes.includes(error.code)
  && (error.field === undefined || error.code === 'invalid_input'), 'Invalid public error');
export type ApiError = z.infer<typeof apiErrorSchema>;

export function publicError(code: ErrorCode, field?: ErrorField, upstream?: UpstreamError, phase?: NetworkPhase): ApiError {
  return { code, message: errorMessages[code], retryable: retryableCodes.includes(code), ...(field === undefined ? {} : { field }), ...(upstream === undefined ? {} : { upstream }), ...(phase === undefined ? {} : { phase }) };
}

export function inputError(error: z.ZodError): ApiError {
  const field = errorFieldSchema.safeParse(error.issues[0]?.path[0]);
  return publicError('invalid_input', field.success ? field.data : 'arguments');
}
