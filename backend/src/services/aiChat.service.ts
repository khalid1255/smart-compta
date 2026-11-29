import fs from 'node:fs';
import { getDb } from '../database/connection.ts';
import type { AuthIdentity } from './auth.service.ts';
import { recordAuditLog } from './audit.service.ts';
import {
  DocumentServiceError,
  getDocumentForDownload,
  listAdminDocuments,
  listClientDocuments,
  validateAndInspectUpload,
  type DocumentDto,
} from './documents.service.ts';
import {
  AiServiceError,
  generateAssistantReply,
  getAiConfigurationStatus,
  type AiAttachmentInput,
  type GroundingSource,
} from './ai.service.ts';

export class AiChatServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'AI_CHAT_ERROR') {
    super(message);
    this.name = 'AiChatServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AiSettingsDto {
  clientAccessEnabled: boolean;
  maxMessagesPerUser: number;
  maxMessageLength: number;
  dailyUsageLimit: number;
  enableWebSearch: boolean;
  updatedAt: string;
}

export interface AiUsageSummaryDto {
  usedToday: number;
  dailyLimit: number;
  usedTotal: number;
  maxMessagesPerUser: number;
  maxMessageLength: number;
  todayDate: string;
}

export interface AiUserStatusDto {
  enabledForUser: boolean;
  clientAccessEnabled: boolean;
  apiKeyConfigured: boolean;
  modelName: string;
  modelValid: boolean;
  enableWebSearch: boolean;
  usage: AiUsageSummaryDto;
}

export interface AiAdminUsageStatsDto {
  totalRequestsAllTime: number;
  totalRequestsToday: number;
  adminRequestsAllTime: number;
  clientRequestsAllTime: number;
  documentAnalysesAllTime: number;
  activeUsersToday: number;
}

export interface AiConversationDto {
  id: number;
  userRole: 'ADMIN' | 'CLIENT';
  companyId: number | null;
  title: string;
  modelUsed: string;
  messageCount: number;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessageDto {
  id: number;
  conversationId: number;
  role: 'user' | 'assistant';
  content: string;
  modelUsed: string | null;
  attachmentName: string | null;
  attachmentMimeType: string | null;
  sources: GroundingSource[];
  webSearchUsed: boolean;
  createdAt: string;
}

interface OwnerScope {
  userRole: 'ADMIN' | 'CLIENT';
  userId: number | null;
  userKey: string;
  companyId: number | null;
  actorLabel: string;
  companyContext: {
    companyName: string;
    legalForm: string;
    taxRegime: string | null;
  } | null;
}

function getCasablancaTodayIso(): string {
  return new Date().toLocaleDateString('en-CA', {
    timeZone: 'Africa/Casablanca',
  });
}

function resolveOwnerScope(auth: AuthIdentity): OwnerScope {
  if (auth.role === 'ADMIN') {
    const adminId = auth.admin.id ?? null;
    return {
      userRole: 'ADMIN',
      userId: adminId,
      userKey: `admin:${adminId ?? 'env'}`,
      companyId: null,
      actorLabel: auth.admin.email,
      companyContext: null,
    };
  }

  return {
    userRole: 'CLIENT',
    userId: auth.companyId,
    userKey: `client:${auth.companyId}`,
    companyId: auth.companyId,
    actorLabel: `${auth.client.companyName} (IF ${auth.client.ifNumber})`,
    companyContext: {
      companyName: auth.client.companyName,
      legalForm: auth.client.legalForm,
      taxRegime: auth.client.taxRegime,
    },
  };
}

export function getAiSettings(): AiSettingsDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT client_access_enabled, max_messages_per_user, max_message_length,
              daily_usage_limit, enable_web_search, updated_at
       FROM ai_settings
       WHERE id = 1`
    )
    .get() as
    | {
        client_access_enabled: number;
        max_messages_per_user: number;
        max_message_length: number;
        daily_usage_limit: number;
        enable_web_search: number;
        updated_at: string;
      }
    | undefined;

  return {
    clientAccessEnabled: row?.client_access_enabled === 1,
    maxMessagesPerUser: Number(row?.max_messages_per_user ?? 100),
    maxMessageLength: Number(row?.max_message_length ?? 4000),
    dailyUsageLimit: Number(row?.daily_usage_limit ?? 30),
    enableWebSearch: row ? row.enable_web_search === 1 : true,
    updatedAt: row?.updated_at || new Date().toISOString(),
  };
}

export function updateAiSettings(params: {
  clientAccessEnabled: boolean;
  maxMessagesPerUser: number;
  maxMessageLength: number;
  dailyUsageLimit: number;
  enableWebSearch: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): AiSettingsDto {
  const db = getDb();

  const maxMessagesPerUser = Math.floor(params.maxMessagesPerUser);
  const maxMessageLength = Math.floor(params.maxMessageLength);
  const dailyUsageLimit = Math.floor(params.dailyUsageLimit);

  if (
    !Number.isFinite(maxMessagesPerUser) ||
    maxMessagesPerUser < 1 ||
    maxMessagesPerUser > 100_000
  ) {
    throw new AiChatServiceError(
      'Le nombre maximal de messages par utilisateur doit être compris entre 1 et 100 000.',
      400
    );
  }

  if (
    !Number.isFinite(maxMessageLength) ||
    maxMessageLength < 100 ||
    maxMessageLength > 20_000
  ) {
    throw new AiChatServiceError(
      'La longueur maximale des messages doit être comprise entre 100 et 20 000 caractères.',
      400
    );
  }

  if (
    !Number.isFinite(dailyUsageLimit) ||
    dailyUsageLimit < 1 ||
    dailyUsageLimit > 10_000
  ) {
    throw new AiChatServiceError(
      'La limite quotidienne doit être comprise entre 1 et 10 000 messages.',
      400
    );
  }

  db.prepare(
    `UPDATE ai_settings
     SET client_access_enabled = ?,
         max_messages_per_user = ?,
         max_message_length = ?,
         daily_usage_limit = ?,
         enable_web_search = ?,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    params.clientAccessEnabled ? 1 : 0,
    maxMessagesPerUser,
    maxMessageLength,
    dailyUsageLimit,
    params.enableWebSearch ? 1 : 0
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'AI_SETTINGS_UPDATE',
    targetType: 'ai_settings',
    targetId: 1,
    details: {
      clientAccessEnabled: params.clientAccessEnabled,
      maxMessagesPerUser,
      maxMessageLength,
      dailyUsageLimit,
      enableWebSearch: params.enableWebSearch,
    },
    ipAddress: params.ipAddress,
  });

  return getAiSettings();
}

export function getUserAiUsageSummary(
  auth: AuthIdentity,
  settings = getAiSettings()
): AiUsageSummaryDto {
  const db = getDb();
  const scope = resolveOwnerScope(auth);
  const todayDate = getCasablancaTodayIso();

  const todayRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM ai_usage_events
       WHERE user_role = ? AND user_key = ? AND usage_date = ?`
    )
    .get(scope.userRole, scope.userKey, todayDate) as { total: number };

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM ai_usage_events
       WHERE user_role = ? AND user_key = ?`
    )
    .get(scope.userRole, scope.userKey) as { total: number };

  return {
    usedToday: todayRow.total ?? 0,
    dailyLimit: settings.dailyUsageLimit,
    usedTotal: totalRow.total ?? 0,
    maxMessagesPerUser: settings.maxMessagesPerUser,
    maxMessageLength: settings.maxMessageLength,
    todayDate,
  };
}

export function getUserAiStatus(auth: AuthIdentity): AiUserStatusDto {
  const settings = getAiSettings();
  const configStatus = getAiConfigurationStatus();
  const usage = getUserAiUsageSummary(auth, settings);
  const enabledForUser =
    auth.role === 'ADMIN' ? true : settings.clientAccessEnabled;

  return {
    enabledForUser,
    clientAccessEnabled: settings.clientAccessEnabled,
    apiKeyConfigured: configStatus.apiKeyConfigured,
    modelName: configStatus.modelName,
    modelValid: configStatus.modelValid,
    enableWebSearch: settings.enableWebSearch,
    usage,
  };
}

export function getAdminAiUsageStats(): AiAdminUsageStatsDto {
  const db = getDb();
  const todayDate = getCasablancaTodayIso();

  const row = db
    .prepare(
      `SELECT
        COUNT(*) as total_all,
        SUM(CASE WHEN usage_date = ? THEN 1 ELSE 0 END) as total_today,
        SUM(CASE WHEN user_role = 'ADMIN' THEN 1 ELSE 0 END) as admin_all,
        SUM(CASE WHEN user_role = 'CLIENT' THEN 1 ELSE 0 END) as client_all,
        SUM(CASE WHEN has_document = 1 THEN 1 ELSE 0 END) as doc_all,
        COUNT(DISTINCT CASE WHEN usage_date = ? THEN user_key ELSE NULL END) as active_today
       FROM ai_usage_events`
    )
    .get(todayDate, todayDate) as {
    total_all: number;
    total_today: number | null;
    admin_all: number | null;
    client_all: number | null;
    doc_all: number | null;
    active_today: number | null;
  };

  return {
    totalRequestsAllTime: row.total_all ?? 0,
    totalRequestsToday: row.total_today ?? 0,
    adminRequestsAllTime: row.admin_all ?? 0,
    clientRequestsAllTime: row.client_all ?? 0,
    documentAnalysesAllTime: row.doc_all ?? 0,
    activeUsersToday: row.active_today ?? 0,
  };
}

function assertAiAccessAllowed(auth: AuthIdentity): AiSettingsDto {
  const settings = getAiSettings();
  if (auth.role === 'CLIENT' && !settings.clientAccessEnabled) {
    throw new AiChatServiceError(
      "L'assistant comptable IA n'est pas activé pour les comptes entreprises. Contactez votre cabinet SMART COMPTA.",
      403,
      'AI_CLIENT_DISABLED'
    );
  }
  return settings;
}

function mapConversationRow(row: any): AiConversationDto {
  return {
    id: row.id,
    userRole: row.user_role,
    companyId: row.company_id ?? null,
    title: row.title,
    modelUsed: row.model_used,
    messageCount: Number(row.message_count ?? 0),
    lastMessagePreview: row.last_message_preview ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row: any): AiMessageDto {
  let sources: GroundingSource[] = [];
  if (row.grounding_sources_json) {
    try {
      const parsed = JSON.parse(row.grounding_sources_json);
      if (Array.isArray(parsed)) {
        sources = parsed;
      }
    } catch {
      sources = [];
    }
  }

  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    modelUsed: row.model_used ?? null,
    attachmentName: row.attachment_name ?? null,
    attachmentMimeType: row.attachment_mime_type ?? null,
    sources,
    webSearchUsed: row.web_search_used === 1,
    createdAt: row.created_at,
  };
}

function requireOwnedConversation(
  conversationId: number,
  auth: AuthIdentity
): AiConversationDto {
  const db = getDb();
  const scope = resolveOwnerScope(auth);

  const row = db
    .prepare(
      `SELECT c.id, c.user_role, c.user_key, c.company_id, c.title, c.model_used,
              c.created_at, c.updated_at,
              (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) as message_count,
              (SELECT substr(m.content, 1, 120) FROM ai_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message_preview
       FROM ai_conversations c
       WHERE c.id = ?`
    )
    .get(conversationId) as any;

  if (!row) {
    throw new AiChatServiceError('Conversation introuvable.', 404);
  }

  if (
    row.user_role !== scope.userRole ||
    row.user_key !== scope.userKey ||
    (scope.companyId !== null && row.company_id !== scope.companyId)
  ) {
    throw new AiChatServiceError(
      'Accès refusé : cette conversation appartient à un autre utilisateur.',
      403
    );
  }

  return mapConversationRow(row);
}

export function listConversations(
  auth: AuthIdentity,
  search?: string
): AiConversationDto[] {
  assertAiAccessAllowed(auth);
  const db = getDb();
  const scope = resolveOwnerScope(auth);

  const params: Array<string | number> = [scope.userRole, scope.userKey];
  let searchSql = '';
  const trimmed = search?.trim();
  if (trimmed) {
    const pattern = `%${trimmed}%`;
    searchSql = `AND (
      c.title LIKE ?
      OR EXISTS (
        SELECT 1 FROM ai_messages m2
        WHERE m2.conversation_id = c.id AND m2.content LIKE ?
      )
    )`;
    params.push(pattern, pattern);
  }

  const rows = db
    .prepare(
      `SELECT c.id, c.user_role, c.company_id, c.title, c.model_used,
              c.created_at, c.updated_at,
              (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) as message_count,
              (SELECT substr(m.content, 1, 120) FROM ai_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message_preview
       FROM ai_conversations c
       WHERE c.user_role = ? AND c.user_key = ?
       ${searchSql}
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT 100`
    )
    .all(...params) as Array<any>;

  return rows.map(mapConversationRow);
}

export function createConversation(
  auth: AuthIdentity,
  title?: string | null
): AiConversationDto {
  assertAiAccessAllowed(auth);
  const db = getDb();
  const scope = resolveOwnerScope(auth);
  const { modelName } = getAiConfigurationStatus();
  const cleanTitle =
    title && title.trim().length > 0
      ? title.trim().slice(0, 120)
      : 'Nouvelle conversation';

  const res = db
    .prepare(
      `INSERT INTO ai_conversations (user_id, user_key, user_role, company_id, title, model_used)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      scope.userId,
      scope.userKey,
      scope.userRole,
      scope.companyId,
      cleanTitle,
      modelName
    );

  const id = Number(res.lastInsertRowid);
  return requireOwnedConversation(id, auth);
}

export function getConversationWithMessages(
  auth: AuthIdentity,
  conversationId: number
): { conversation: AiConversationDto; messages: AiMessageDto[] } {
  assertAiAccessAllowed(auth);
  const conversation = requireOwnedConversation(conversationId, auth);
  const db = getDb();

  const messageRows = db
    .prepare(
      `SELECT id, conversation_id, role, content, model_used, attachment_name,
              attachment_mime_type, grounding_sources_json, web_search_used, created_at
       FROM ai_messages
       WHERE conversation_id = ?
       ORDER BY id ASC`
    )
    .all(conversation.id) as Array<any>;

  return {
    conversation,
    messages: messageRows.map(mapMessageRow),
  };
}

export function renameConversation(
  auth: AuthIdentity,
  conversationId: number,
  newTitle: string
): AiConversationDto {
  assertAiAccessAllowed(auth);
  requireOwnedConversation(conversationId, auth);

  const clean = newTitle.trim();
  if (clean.length < 1 || clean.length > 120) {
    throw new AiChatServiceError(
      'Le titre de la conversation doit contenir entre 1 et 120 caractères.',
      400
    );
  }

  const db = getDb();
  db.prepare(
    `UPDATE ai_conversations
     SET title = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(clean, conversationId);

  return requireOwnedConversation(conversationId, auth);
}

export function clearConversationMessages(
  auth: AuthIdentity,
  conversationId: number
): AiConversationDto {
  assertAiAccessAllowed(auth);
  requireOwnedConversation(conversationId, auth);

  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').run(
      conversationId
    );
    db.prepare(
      `UPDATE ai_conversations SET updated_at = datetime('now') WHERE id = ?`
    ).run(conversationId);
  })();

  return requireOwnedConversation(conversationId, auth);
}

export function deleteConversation(
  auth: AuthIdentity,
  conversationId: number
): void {
  assertAiAccessAllowed(auth);
  requireOwnedConversation(conversationId, auth);

  const db = getDb();
  db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(conversationId);
}

export function listSelectableDocumentsForAi(
  auth: AuthIdentity,
  companyIdFilter?: number
): DocumentDto[] {
  assertAiAccessAllowed(auth);
  if (auth.role === 'CLIENT') {
    return listClientDocuments(auth.companyId, { page: 1, pageSize: 50 }).items;
  }
  return listAdminDocuments({
    companyId:
      companyIdFilter && companyIdFilter > 0 ? companyIdFilter : undefined,
    page: 1,
    pageSize: 50,
  }).items;
}

function deriveAutoTitle(prompt: string, attachmentName: string | null): string {
  const source = prompt.trim() || (attachmentName ? `Analyse : ${attachmentName}` : '');
  const singleLine = source.replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'Nouvelle conversation';
  return singleLine.length > 58 ? `${singleLine.slice(0, 55)}...` : singleLine;
}

export async function sendMessageToConversation(params: {
  auth: AuthIdentity;
  conversationId: number;
  message: string;
  documentId?: number | null;
  uploadedFile?: {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
  } | null;
  externalAiConsent?: boolean;
  ipAddress: string | null;
}): Promise<{
  conversation: AiConversationDto;
  userMessage: AiMessageDto;
  assistantMessage: AiMessageDto;
  usage: AiUsageSummaryDto;
}> {
  const settings = assertAiAccessAllowed(params.auth);
  const conversation = requireOwnedConversation(
    params.conversationId,
    params.auth
  );
  const scope = resolveOwnerScope(params.auth);

  const trimmedMessage = (params.message || '').trim();
  const hasDocId =
    typeof params.documentId === 'number' && params.documentId > 0;
  const hasUploadedFile = Boolean(params.uploadedFile);

  if (hasDocId && hasUploadedFile) {
    throw new AiChatServiceError(
      'Veuillez joindre un seul document à la fois (fichier téléversé ou document du coffre).',
      400
    );
  }

  if (!trimmedMessage && !hasDocId && !hasUploadedFile) {
    throw new AiChatServiceError(
      'Veuillez saisir un message ou joindre un document à analyser.',
      400
    );
  }

  if (trimmedMessage.length > settings.maxMessageLength) {
    throw new AiChatServiceError(
      `Votre message dépasse la limite autorisée (${settings.maxMessageLength} caractères maximum).`,
      400,
      'MESSAGE_TOO_LONG'
    );
  }

  // Enforce configured daily & total message quotas
  const usageBefore = getUserAiUsageSummary(params.auth, settings);
  if (usageBefore.usedToday >= settings.dailyUsageLimit) {
    throw new AiChatServiceError(
      `Limite quotidienne atteinte (${settings.dailyUsageLimit} requêtes/jour). Réessayez demain ou contactez l'administrateur.`,
      429,
      'DAILY_LIMIT_EXCEEDED'
    );
  }

  if (usageBefore.usedTotal >= settings.maxMessagesPerUser) {
    throw new AiChatServiceError(
      `Quota maximal de messages atteint (${settings.maxMessagesPerUser} messages par utilisateur).`,
      429,
      'USER_QUOTA_EXCEEDED'
    );
  }

  // Prepare optional attachment with strict consent and company isolation
  let attachment: AiAttachmentInput | null = null;
  if (hasDocId || hasUploadedFile) {
    if (params.externalAiConsent !== true) {
      throw new AiChatServiceError(
        "Le consentement explicite pour l'envoi et le traitement du document par le fournisseur d'IA externe (Google Gemini) est requis.",
        400,
        'AI_CONSENT_REQUIRED'
      );
    }

    try {
      if (hasDocId && params.documentId) {
        const fileInfo = getDocumentForDownload({
          documentId: params.documentId,
          requiredCompanyId:
            params.auth.role === 'CLIENT' ? params.auth.companyId : undefined,
        });
        const fileBuffer = fs.readFileSync(fileInfo.filePath);
        attachment = {
          filename: fileInfo.originalFilename,
          mimeType: fileInfo.mimeType,
          buffer: fileBuffer,
        };
      } else if (params.uploadedFile) {
        const inspected = validateAndInspectUpload(params.uploadedFile);
        attachment = {
          filename: inspected.safeOriginalName,
          mimeType: inspected.canonicalMime,
          buffer: params.uploadedFile.buffer,
        };
      }
    } catch (err) {
      if (err instanceof DocumentServiceError) {
        throw new AiChatServiceError(
          err.message,
          err.statusCode,
          'DOCUMENT_ERROR'
        );
      }
      throw err;
    }
  }

  const effectivePrompt =
    trimmedMessage ||
    (attachment
      ? `Analyse ce document (${attachment.filename}) selon les règles comptables et fiscales marocaines : résume-le, extrais les dates, montants et identifiants visibles, et signale toute mention manquante ou illisible.`
      : '');

  const db = getDb();
  const previousRows = db
    .prepare(
      `SELECT role, content
       FROM ai_messages
       WHERE conversation_id = ?
       ORDER BY id ASC`
    )
    .all(conversation.id) as Array<{
    role: 'user' | 'assistant';
    content: string;
  }>;

  let replyResult;
  try {
    replyResult = await generateAssistantReply({
      history: previousRows,
      userMessage: effectivePrompt,
      attachment,
      enableWebSearch: settings.enableWebSearch,
      companyContext: scope.companyContext,
    });
  } catch (err) {
    if (err instanceof AiServiceError) {
      throw new AiChatServiceError(err.message, err.statusCode, err.code);
    }
    throw err;
  }

  const shouldAutoRename =
    conversation.title === 'Nouvelle conversation' && previousRows.length === 0;
  const nextTitle = shouldAutoRename
    ? deriveAutoTitle(trimmedMessage, attachment?.filename ?? null)
    : conversation.title;

  const todayDate = getCasablancaTodayIso();

  const savedIds = db.transaction(() => {
    const userMsgRes = db
      .prepare(
        `INSERT INTO ai_messages (
          conversation_id, role, content, model_used, attachment_name, attachment_mime_type
        ) VALUES (?, 'user', ?, ?, ?, ?)`
      )
      .run(
        conversation.id,
        effectivePrompt,
        replyResult.modelUsed,
        attachment?.filename ?? null,
        attachment?.mimeType ?? null
      );

    const assistantMsgRes = db
      .prepare(
        `INSERT INTO ai_messages (
          conversation_id, role, content, model_used, grounding_sources_json, web_search_used
        ) VALUES (?, 'assistant', ?, ?, ?, ?)`
      )
      .run(
        conversation.id,
        replyResult.reply,
        replyResult.modelUsed,
        replyResult.sources.length > 0
          ? JSON.stringify(replyResult.sources)
          : null,
        replyResult.webSearchUsed ? 1 : 0
      );

    db.prepare(
      `UPDATE ai_conversations
       SET title = ?, model_used = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextTitle, replyResult.modelUsed, conversation.id);

    db.prepare(
      `INSERT INTO ai_usage_events (
        user_role, user_id, user_key, company_id, usage_date, model_used, has_document, prompt_chars
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      scope.userRole,
      scope.userId,
      scope.userKey,
      scope.companyId,
      todayDate,
      replyResult.modelUsed,
      attachment ? 1 : 0,
      effectivePrompt.length
    );

    return {
      userMsgId: Number(userMsgRes.lastInsertRowid),
      assistantMsgId: Number(assistantMsgRes.lastInsertRowid),
    };
  })();

  if (attachment) {
    recordAuditLog({
      actorRole: scope.userRole,
      actorId: scope.userId,
      actorLabel: scope.actorLabel,
      action: 'AI_DOCUMENT_ANALYSIS',
      targetType: hasDocId ? 'document' : 'upload',
      targetId: hasDocId ? params.documentId! : null,
      details: {
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        modelUsed: replyResult.modelUsed,
      },
      ipAddress: params.ipAddress,
    });
  }

  const userMsgRow = db
    .prepare('SELECT * FROM ai_messages WHERE id = ?')
    .get(savedIds.userMsgId);
  const assistantMsgRow = db
    .prepare('SELECT * FROM ai_messages WHERE id = ?')
    .get(savedIds.assistantMsgId);

  return {
    conversation: requireOwnedConversation(conversation.id, params.auth),
    userMessage: mapMessageRow(userMsgRow),
    assistantMessage: mapMessageRow(assistantMsgRow),
    usage: getUserAiUsageSummary(params.auth, settings),
  };
}
