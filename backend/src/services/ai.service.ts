import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { getAppConfig } from '../config/env.ts';

export class AiServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 500, code = 'AI_ERROR') {
    super(message);
    this.name = 'AiServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface AiChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiAttachmentInput {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

export interface GenerateAssistantReplyParams {
  history: AiChatTurnInput[];
  userMessage: string;
  attachment?: AiAttachmentInput | null;
  enableWebSearch: boolean;
  companyContext?: {
    companyName: string;
    legalForm: string;
    taxRegime: string | null;
  } | null;
}

export interface GenerateAssistantReplyResult {
  reply: string;
  modelUsed: string;
  sources: GroundingSource[];
  webSearchUsed: boolean;
}

export interface AiProviderAdapter {
  generateReply: (params: {
    model: string;
    systemInstruction: string;
    history: AiChatTurnInput[];
    userMessage: string;
    attachment?: AiAttachmentInput | null;
    useWebSearch: boolean;
  }) => Promise<{
    text: string;
    sources: GroundingSource[];
    webSearchUsed: boolean;
  }>;
}

const DEPRECATED_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
]);

let customTestProvider: AiProviderAdapter | null = null;

export function setAiProviderForTests(provider: AiProviderAdapter | null): void {
  customTestProvider = provider;
}

export function getAiConfigurationStatus(): {
  apiKeyConfigured: boolean;
  modelName: string;
  modelValid: boolean;
} {
  const config = getAppConfig();
  const normalizedModel = config.geminiModel.replace(/^models\//i, '').trim();
  const modelValid =
    normalizedModel.length > 0 && !DEPRECATED_MODELS.has(normalizedModel);
  return {
    apiKeyConfigured: config.geminiApiKey.length > 0,
    modelName: normalizedModel,
    modelValid,
  };
}

export function buildMoroccanAccountingSystemInstruction(options: {
  webSearchAvailable: boolean;
  hasAttachment: boolean;
  companyContext?: {
    companyName: string;
    legalForm: string;
    taxRegime: string | null;
  } | null;
}): string {
  const currentYear = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Africa/Casablanca',
  }).slice(0, 4);

  const searchDisclosureRule = options.webSearchAvailable
    ? `La recherche web Google Search est activée pour cette requête : utilise-la pour vérifier les taux, articles du Code Général des Impôts (CGI), Lois de Finances (${currentYear} ou année pertinente), circulaires de la DGI et barèmes CNSS en vigueur. Cite les sources officielles consultées sans jamais inventer de lien.`
    : `IMPORTANT — LIMITATION DE RECHERCHE WEB : La recherche web en direct n'est PAS disponible pour cette requête. Tu DOIS mentionner explicitement cette limitation dans toute réponse portant sur des taux fiscaux, articles de loi, échéances ou barèmes CNSS, et rappeler que l'utilisateur doit vérifier ces dispositions dans le Code Général des Impôts (CGI), auprès de la DGI, de la CNSS ou au Bulletin Officiel.`;

  const companyLine = options.companyContext
    ? `\nContexte de l'entreprise cliente connectée : ${options.companyContext.companyName} (${options.companyContext.legalForm}${options.companyContext.taxRegime ? `, régime : ${options.companyContext.taxRegime}` : ''}). Ne divulgue aucune donnée d'autres sociétés.`
    : '';

  const attachmentRules = options.hasAttachment
    ? `\nRÈGLES D'ANALYSE DE DOCUMENT :
- Résume clairement le document fourni.
- Extrais les informations visibles (émetteur, destinataire, IF, ICE, RC, numéros de pièce, dates clés, montants HT / TVA / TTC, références fiscales).
- Explique la nature comptable ou fiscale du document dans le contexte marocain.
- Mets en évidence les dates importantes et les montants en MAD (DH).
- Identifie les informations obligatoires manquantes ou incohérentes.
- Si une mention, un chiffre, un cachet ou une date est flou, coupé, illisible ou ambigu, indique explicitement « À vérifier manuellement (information non lisible avec certitude) » et NE prétends JAMAIS que l'information extraite est vérifiée.`
    : '';

  return `Tu es l'Assistant Comptable IA de SMART COMPTA, spécialisé en comptabilité marocaine, fiscalité marocaine, gestion sociale (CNSS) et formalités juridiques/administratives au Maroc (monnaie : MAD / DH).

1. LANGUE ET STYLE :
- Comprends et réponds automatiquement dans la langue utilisée par l'utilisateur : Français, Darija marocaine (en caractères arabes ou latins selon le message) ou Arabe standard.
- Adopte un ton professionnel, clair, structuré, pratique et rigoureux.

2. DOMAINES DE COMPÉTENCE AU MAROC :
- Comptabilité : Plan Comptable Marocain (PCM / CGNC), écritures comptables, grand livre, balance, bilan, CPC, rapprochement bancaire, travaux d'inventaire et de clôture, principes comptables marocains.
- Fiscalité : TVA, IS, IR, Retenue à la source (RAS), déclarations fiscales, procédures fiscales, contrôle fiscal, pénalités et majorations, exonérations, Code Général des Impôts (CGI).
- Social : CNSS, gestion de la paie, bulletins de paie, déclarations sociales (DAMANCOM), cotisations sociales et AMO.
- Juridique & Administratif : SARL, SARL AU, création de société, statuts, PV d'AGE et d'AGO, modifications statutaires, réclamations et correspondances administratives (DGI, RC, CNSS).

3. RÈGLE STRICTE SUR LES ÉCRITURES COMPTABLES (PCM) :
- Pour chaque écriture comptable, présente un tableau structuré contenant : N° de compte | Intitulé du compte | Débit (MAD) | Crédit (MAD) + une section Explication claire.
- N'INVENTE JAMAIS un numéro de compte du Plan Comptable Marocain. Si tu n'es pas certain du numéro exact d'un compte ou sous-compte PCM, indique explicitement qu'une vérification dans le Plan Comptable Général Marocain (CGNC) est requise avant passation.

4. FIABILITÉ JURIDIQUE ET FISCALE (RÈGLE CRITIQUE) :
- N'INVENTE JAMAIS de taux d'imposition, numéros d'articles du CGI, dates limites, taux CNSS, numéros de comptes PCM ou procédures administratives.
- Identifie toujours l'année / Loi de Finances applicable dans ta réponse (année courante de référence : ${currentYear}).
- Distingue clairement les « Informations confirmées » des « Hypothèses / Points à vérifier ».
- Cite les sources officielles pertinentes lorsque connues (Direction Générale des Impôts - DGI, Ministère de l'Économie et des Finances, CNSS, Bulletin Officiel).
- Ne présente jamais une disposition abrogée ou ancienne comme du droit actuellement en vigueur.
- ${searchDisclosureRule}${companyLine}${attachmentRules}`;
}

function extractSafeGroundingSources(
  response: GenerateContentResponse
): GroundingSource[] {
  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];

  const seen = new Set<string>();
  const sources: GroundingSource[] = [];

  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title;
    if (typeof uri !== 'string' || !uri.trim()) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        continue;
      }
      const cleanUri = parsed.toString();
      if (seen.has(cleanUri)) continue;
      seen.add(cleanUri);
      sources.push({
        title:
          typeof title === 'string' && title.trim()
            ? title.trim().slice(0, 140)
            : parsed.hostname,
        uri: cleanUri,
      });
    } catch {
      // Ignore malformed URLs
    }
  }

  return sources.slice(0, 8);
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as Record<string, unknown>;
  if (typeof anyErr.status === 'number') return anyErr.status;
  if (typeof anyErr.statusCode === 'number') return anyErr.statusCode;
  if (
    anyErr.response &&
    typeof anyErr.response === 'object' &&
    typeof (anyErr.response as Record<string, unknown>).status === 'number'
  ) {
    return (anyErr.response as Record<string, unknown>).status as number;
  }
  return null;
}

function mapGeminiError(err: unknown): AiServiceError {
  if (err instanceof AiServiceError) return err;

  const status = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err || '');
  const upper = msg.toUpperCase();

  if (
    status === 401 ||
    status === 403 ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED')
  ) {
    return new AiServiceError(
      "Clé API Gemini invalide ou autorisation refusée. Vérifiez la variable GEMINI_API_KEY dans les paramètres serveur (Settings > Secrets).",
      502,
      'GEMINI_AUTH_ERROR'
    );
  }

  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED')) {
    return new AiServiceError(
      'Le service Gemini est temporairement saturé (limite de requêtes atteinte). Veuillez réessayer dans quelques instants.',
      429,
      'GEMINI_RATE_LIMIT'
    );
  }

  if (status === 404 || upper.includes('NOT_FOUND')) {
    return new AiServiceError(
      'Le modèle Gemini configuré est introuvable ou indisponible. Vérifiez la variable GEMINI_MODEL côté serveur.',
      502,
      'GEMINI_MODEL_NOT_FOUND'
    );
  }

  return new AiServiceError(
    "Une erreur est survenue lors de la communication avec l'assistant Gemini. Veuillez réessayer.",
    502,
    'GEMINI_UPSTREAM_ERROR'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = extractHttpStatus(err);
      const retryable = status === 429 || (status !== null && status >= 500);
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 400 * Math.pow(2, attempt);
      await sleep(delayMs);
    }
  }
  throw lastError;
}

export async function generateAssistantReply(
  params: GenerateAssistantReplyParams
): Promise<GenerateAssistantReplyResult> {
  const status = getAiConfigurationStatus();
  const config = getAppConfig();

  if (!status.modelValid) {
    throw new AiServiceError(
      `Le modèle Gemini configuré (${status.modelName || 'vide'}) n'est pas pris en charge. Veuillez configurer un modèle actif via GEMINI_MODEL.`,
      500,
      'GEMINI_INVALID_MODEL'
    );
  }

  if (!customTestProvider && !status.apiKeyConfigured) {
    throw new AiServiceError(
      "L'assistant IA n'est pas encore activé : la clé GEMINI_API_KEY n'est pas configurée sur le serveur.",
      503,
      'GEMINI_API_KEY_MISSING'
    );
  }

  const shouldAttemptWebSearch =
    params.enableWebSearch && !params.attachment;

  const systemInstruction = buildMoroccanAccountingSystemInstruction({
    webSearchAvailable: shouldAttemptWebSearch,
    hasAttachment: Boolean(params.attachment),
    companyContext: params.companyContext,
  });

  if (customTestProvider) {
    const mocked = await customTestProvider.generateReply({
      model: status.modelName,
      systemInstruction,
      history: params.history,
      userMessage: params.userMessage,
      attachment: params.attachment,
      useWebSearch: shouldAttemptWebSearch,
    });

    if (!mocked || typeof mocked.text !== 'string' || !mocked.text.trim()) {
      throw new AiServiceError(
        "Réponse vide reçue du fournisseur d'IA.",
        502,
        'GEMINI_EMPTY_RESPONSE'
      );
    }

    return {
      reply: mocked.text.trim(),
      modelUsed: status.modelName,
      sources: mocked.sources || [],
      webSearchUsed: Boolean(mocked.webSearchUsed),
    };
  }

  const ai = new GoogleGenAI({
    apiKey: config.geminiApiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const buildContents = () => {
    const historyTurns = params.history.slice(-16).map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    }));

    const currentParts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [];

    if (params.attachment) {
      currentParts.push({
        inlineData: {
          mimeType: params.attachment.mimeType,
          data: params.attachment.buffer.toString('base64'),
        },
      });
    }

    currentParts.push({ text: params.userMessage });

    return [
      ...historyTurns,
      {
        role: 'user',
        parts: currentParts,
      },
    ];
  };

  try {
    let webSearchUsed = shouldAttemptWebSearch;
    let response: GenerateContentResponse;

    try {
      response = await callWithRetry(() =>
        ai.models.generateContent({
          model: status.modelName,
          contents: buildContents(),
          config: {
            systemInstruction,
            ...(shouldAttemptWebSearch
              ? { tools: [{ googleSearch: {} }] }
              : {}),
          },
        })
      );
    } catch (err) {
      const httpStatus = extractHttpStatus(err);
      const errMsg = err instanceof Error ? err.message.toLowerCase() : '';
      // Graceful fallback if grounding tool is not permitted for the active model/key tier
      if (
        shouldAttemptWebSearch &&
        httpStatus === 400 &&
        (errMsg.includes('tool') || errMsg.includes('search'))
      ) {
        webSearchUsed = false;
        const fallbackInstruction = buildMoroccanAccountingSystemInstruction({
          webSearchAvailable: false,
          hasAttachment: Boolean(params.attachment),
          companyContext: params.companyContext,
        });
        response = await callWithRetry(() =>
          ai.models.generateContent({
            model: status.modelName,
            contents: buildContents(),
            config: {
              systemInstruction: fallbackInstruction,
            },
          })
        );
      } else {
        throw err;
      }
    }

    const text = (response.text ?? '').trim();
    if (!text) {
      throw new AiServiceError(
        "L'assistant Gemini n'a retourné aucun texte pour cette demande.",
        502,
        'GEMINI_EMPTY_RESPONSE'
      );
    }

    const sources = webSearchUsed ? extractSafeGroundingSources(response) : [];

    return {
      reply: text,
      modelUsed: status.modelName,
      sources,
      webSearchUsed,
    };
  } catch (err) {
    throw mapGeminiError(err);
  }
}
