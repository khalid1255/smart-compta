import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Eraser,
  ExternalLink,
  FileText,
  FolderOpen,
  MessageSquarePlus,
  Paperclip,
  Pencil,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, apiRequest } from '../services/api';
import { formatDateTimeCasablanca, formatFileSize } from '../utils/format';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface AiUserStatusDto {
  enabledForUser: boolean;
  clientAccessEnabled: boolean;
  apiKeyConfigured: boolean;
  modelName: string;
  modelValid: boolean;
  enableWebSearch: boolean;
  usage: {
    usedToday: number;
    dailyLimit: number;
    usedTotal: number;
    maxMessagesPerUser: number;
    maxMessageLength: number;
    todayDate: string;
  };
}

interface AiConversationDto {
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

interface AiMessageDto {
  id: number;
  conversationId: number;
  role: 'user' | 'assistant';
  content: string;
  modelUsed: string | null;
  attachmentName: string | null;
  attachmentMimeType: string | null;
  sources: Array<{ title: string; uri: string }>;
  webSearchUsed: boolean;
  createdAt: string;
}

interface SelectableVaultDoc {
  id: number;
  companyId: number;
  companyName: string;
  title: string;
  category: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
}

const WELCOME_MESSAGE =
  'Bonjour ! Je suis votre assistant comptable SMART COMPTA. Je peux vous aider en comptabilité marocaine, fiscalité, CNSS et formalités administratives.';

const QUICK_PROMPTS = [
  'Explique-moi la TVA au Maroc.',
  'Donne-moi une écriture comptable.',
  'Explique-moi un compte du PCM.',
  'Aide-moi à préparer une déclaration fiscale.',
  'Rédige une réclamation à la DGI.',
];

export function AiChatWorkspace({
  role,
  onStatusLoaded,
}: {
  role: 'ADMIN' | 'CLIENT';
  onStatusLoaded?: (status: AiUserStatusDto) => void;
}) {
  const [status, setStatus] = useState<AiUserStatusDto | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [conversations, setConversations] = useState<AiConversationDto[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [activeConv, setActiveConv] = useState<AiConversationDto | null>(null);
  const [messages, setMessages] = useState<AiMessageDto[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  // Rename state
  const [renamingConv, setRenamingConv] = useState<AiConversationDto | null>(
    null
  );
  const [renameTitle, setRenameTitle] = useState('');

  // Confirm delete / clear modal state
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'delete'; conv: AiConversationDto }
    | { type: 'clear'; conv: AiConversationDto }
    | null
  >(null);

  // Document attachment & consent state
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedVaultDoc, setAttachedVaultDoc] =
    useState<SelectableVaultDoc | null>(null);
  const [externalAiConsent, setExternalAiConsent] = useState(false);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [vaultDocs, setVaultDocs] = useState<SelectableVaultDoc[]>([]);
  const [loadingVaultDocs, setLoadingVaultDocs] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const loadStatus = useCallback(async (): Promise<AiUserStatusDto | null> => {
    try {
      const res = await apiRequest<AiUserStatusDto>('/api/ai/status');
      setStatus(res);
      onStatusLoaded?.(res);
      return res;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible de vérifier l'état de l'assistant IA."
      );
      return null;
    } finally {
      setLoadingStatus(false);
    }
  }, [onStatusLoaded]);

  const loadConversations = useCallback(async (search?: string) => {
    setLoadingList(true);
    try {
      const qs = new URLSearchParams();
      if (search && search.trim()) {
        qs.set('search', search.trim());
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiRequest<{ conversations: AiConversationDto[] }>(
        `/api/ai/conversations${suffix}`
      );
      setConversations(res.conversations);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setConversations([]);
      } else {
        setError(
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger historique des conversations.'
        );
      }
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadConversationDetail = useCallback(async (convId: number) => {
    setLoadingMessages(true);
    setError(null);
    try {
      const res = await apiRequest<{
        conversation: AiConversationDto;
        messages: AiMessageDto[];
      }>(`/api/ai/conversations/${convId}`);
      setActiveConvId(res.conversation.id);
      setActiveConv(res.conversation);
      setMessages(res.messages);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger cette conversation.'
      );
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const st = await loadStatus();
      if (active && st?.enabledForUser) {
        await loadConversations();
      }
    })();
    return () => {
      active = false;
    };
  }, [loadStatus, loadConversations]);

  useEffect(() => {
    if (!status?.enabledForUser) return;
    const handle = setTimeout(() => {
      void loadConversations(searchQuery);
    }, 200);
    return () => clearTimeout(handle);
  }, [searchQuery, status?.enabledForUser, loadConversations]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleNewConversation = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ conversation: AiConversationDto }>(
        '/api/ai/conversations',
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      setConversations((prev) => [res.conversation, ...prev]);
      setActiveConvId(res.conversation.id);
      setActiveConv(res.conversation);
      setMessages([]);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de créer une nouvelle conversation.'
      );
    }
  };

  const handleConfirmRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamingConv) return;
    try {
      const res = await apiRequest<{ conversation: AiConversationDto }>(
        `/api/ai/conversations/${renamingConv.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ title: renameTitle.trim() }),
        }
      );
      setConversations((prev) =>
        prev.map((c) => (c.id === res.conversation.id ? res.conversation : c))
      );
      if (activeConv?.id === res.conversation.id) {
        setActiveConv(res.conversation);
      }
      setRenamingConv(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de renommer la conversation.'
      );
    }
  };

  const handleExecuteConfirmAction = async () => {
    if (!confirmAction) return;
    const { type, conv } = confirmAction;
    try {
      if (type === 'delete') {
        await apiRequest(`/api/ai/conversations/${conv.id}`, {
          method: 'DELETE',
        });
        setConversations((prev) => prev.filter((c) => c.id !== conv.id));
        if (activeConvId === conv.id) {
          setActiveConvId(null);
          setActiveConv(null);
          setMessages([]);
        }
      } else {
        const res = await apiRequest<{ conversation: AiConversationDto }>(
          `/api/ai/conversations/${conv.id}/clear`,
          { method: 'POST' }
        );
        setConversations((prev) =>
          prev.map((c) => (c.id === res.conversation.id ? res.conversation : c))
        );
        if (activeConvId === conv.id) {
          setActiveConv(res.conversation);
          setMessages([]);
        }
      }
      setConfirmAction(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible d'effectuer cette action."
      );
    }
  };

  const openVaultSelector = async () => {
    setVaultModalOpen(true);
    setLoadingVaultDocs(true);
    try {
      const res = await apiRequest<{ documents: SelectableVaultDoc[] }>(
        '/api/ai/documents'
      );
      setVaultDocs(res.documents);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les documents du coffre.'
      );
    } finally {
      setLoadingVaultDocs(false);
    }
  };

  const clearAttachment = () => {
    setAttachedFile(null);
    setAttachedVaultDoc(null);
    setExternalAiConsent(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const hasAttachment = Boolean(attachedFile || attachedVaultDoc);

  const handleSend = async (promptOverride?: string) => {
    const textToSend = (promptOverride ?? input).trim();
    if (!textToSend && !hasAttachment) return;

    if (hasAttachment && !externalAiConsent) {
      setError(
        "Veuillez confirmer votre consentement avant d'envoyer un document pour analyse."
      );
      return;
    }

    setError(null);
    setSending(true);

    try {
      let targetConvId = activeConvId;
      if (!targetConvId) {
        const created = await apiRequest<{ conversation: AiConversationDto }>(
          '/api/ai/conversations',
          {
            method: 'POST',
            body: JSON.stringify({}),
          }
        );
        targetConvId = created.conversation.id;
        setActiveConvId(targetConvId);
        setActiveConv(created.conversation);
      }

      let responseData: {
        conversation: AiConversationDto;
        userMessage: AiMessageDto;
        assistantMessage: AiMessageDto;
        usage: AiUserStatusDto['usage'];
      };

      if (attachedFile) {
        const formData = new FormData();
        formData.append('message', textToSend);
        formData.append('externalAiConsent', String(externalAiConsent));
        formData.append('file', attachedFile);

        responseData = await apiRequest(
          `/api/ai/conversations/${targetConvId}/messages`,
          {
            method: 'POST',
            body: formData,
          }
        );
      } else {
        responseData = await apiRequest(
          `/api/ai/conversations/${targetConvId}/messages`,
          {
            method: 'POST',
            body: JSON.stringify({
              message: textToSend,
              documentId: attachedVaultDoc?.id ?? null,
              externalAiConsent: hasAttachment ? externalAiConsent : false,
            }),
          }
        );
      }

      setActiveConv(responseData.conversation);
      setMessages((prev) => [
        ...prev,
        responseData.userMessage,
        responseData.assistantMessage,
      ]);
      setConversations((prev) => {
        const others = prev.filter(
          (c) => c.id !== responseData.conversation.id
        );
        return [responseData.conversation, ...others];
      });
      setStatus((prev) =>
        prev ? { ...prev, usage: responseData.usage } : prev
      );

      if (!promptOverride) {
        setInput('');
      }
      clearAttachment();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible d'obtenir une réponse de l'assistant IA."
      );
    } finally {
      setSending(false);
    }
  };

  const handleCopyMessage = async (msg: AiMessageDto) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  if (loadingStatus) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-xs text-slate-500">
        Initialisation de l'Assistant Comptable IA...
      </div>
    );
  }

  if (status && !status.enabledForUser) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center max-w-xl mx-auto space-y-3">
        <ShieldAlert
          className="h-8 w-8 text-slate-400 mx-auto"
          aria-hidden="true"
        />
        <h3 className="text-base font-semibold text-slate-900">
          Assistant Comptable IA désactivé
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          L'accès à l'assistant IA n'est actuellement pas activé pour les
          comptes entreprises. Veuillez contacter votre cabinet SMART COMPTA
          pour demander l'activation de ce service.
        </p>
      </div>
    );
  }

  const maxLen = status?.usage.maxMessageLength ?? 4000;
  const remainingToday = Math.max(
    0,
    (status?.usage.dailyLimit ?? 30) - (status?.usage.usedToday ?? 0)
  );

  return (
    <div className="space-y-4">
      {/* Missing API Key Warning Banner */}
      {status && !status.apiKeyConfigured && (
        <div
          role="alert"
          className="bg-amber-50 border border-amber-200 rounded-lg p-4 flex items-start gap-3 text-xs text-amber-900"
        >
          <AlertTriangle
            className="h-4 w-4 text-amber-700 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div>
            <p className="font-semibold">
              {role === 'ADMIN'
                ? 'Configuration serveur requise : clé Gemini non détectée'
                : 'Service temporairement indisponible'}
            </p>
            <p className="mt-0.5 text-amber-800">
              {role === 'ADMIN'
                ? "La variable d'environnement serveur GEMINI_API_KEY n'est pas encore configurée. Ajoutez votre clé dans le panneau Secrets / environnement serveur pour activer les réponses de l'assistant."
                : "L'assistant comptable IA est momentanément indisponible. Veuillez contacter votre cabinet comptable."}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-lg p-3.5 flex items-center justify-between gap-3 text-xs text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900 p-1"
            aria-label="Fermer l'alerte"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left Sidebar: Conversations History */}
        <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-lg flex flex-col min-h-0 max-h-[260px] lg:min-h-[540px] lg:max-h-[760px]">
          <div className="p-3.5 sm:p-4 border-b border-slate-200 space-y-3">
            <button
              type="button"
              onClick={handleNewConversation}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 transition-colors"
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              <span>Nouvelle conversation</span>
            </button>

            <div className="relative">
              <Search
                className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher une conversation..."
                aria-label="Rechercher dans l'historique des conversations"
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-navy-700"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {loadingList && conversations.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                Chargement de l'historique...
              </div>
            ) : conversations.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Aucune conversation enregistrée. Démarrez un nouvel échange.
              </div>
            ) : (
              conversations.map((conv) => {
                const isSelected = conv.id === activeConvId;
                return (
                  <div
                    key={conv.id}
                    className={`p-3.5 transition-colors ${
                      isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void loadConversationDetail(conv.id)}
                        className="text-left flex-1 min-w-0"
                      >
                        <p
                          className={`text-xs font-medium truncate ${
                            isSelected ? 'text-navy-900' : 'text-slate-800'
                          }`}
                        >
                          {conv.title}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                          {conv.messageCount} msg ·{' '}
                          {formatDateTimeCasablanca(conv.updatedAt)}
                        </p>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingConv(conv);
                            setRenameTitle(conv.title);
                          }}
                          title="Renommer"
                          aria-label={`Renommer ${conv.title}`}
                          className="p-1 text-slate-400 hover:text-navy-900 rounded"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({ type: 'delete', conv })
                          }
                          title="Supprimer"
                          aria-label={`Supprimer ${conv.title}`}
                          className="p-1 text-slate-400 hover:text-red-700 rounded"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {status && (
            <div className="p-3.5 border-t border-slate-200 bg-slate-50/70 text-[11px] text-slate-600 space-y-1">
              <div className="flex justify-between">
                <span>Quota du jour</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {status.usage.usedToday} / {status.usage.dailyLimit}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Total utilisé</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {status.usage.usedTotal} / {status.usage.maxMessagesPerUser}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Modèle actif</span>
                <span className="font-mono text-slate-800 truncate max-w-[140px]">
                  {status.modelName}
                </span>
              </div>
            </div>
          )}
        </aside>

        {/* Right Main Chat Area */}
        <section className="lg:col-span-8 xl:col-span-9 bg-white border border-slate-200 rounded-lg flex flex-col min-h-[460px] h-[68dvh] max-h-[700px] lg:h-auto lg:min-h-[540px] lg:max-h-[760px] min-w-0">
          {/* Chat Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900 truncate">
                {activeConv ? activeConv.title : 'Assistant Comptable IA'}
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Comptabilité PCM · Fiscalité marocaine (CGI) · CNSS · Juridique
                (Français, Darija, Arabe)
              </p>
            </div>

            {activeConv && messages.length > 0 && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setConfirmAction({ type: 'clear', conv: activeConv })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
                >
                  <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Effacer</span>
                </button>
              </div>
            )}
          </div>

          {/* Messages Viewport */}
          <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 sm:space-y-5 bg-slate-50/40">
            {loadingMessages ? (
              <div className="text-xs text-slate-500">
                Chargement des messages...
              </div>
            ) : messages.length === 0 ? (
              <div className="max-w-2xl mx-auto py-8 space-y-6">
                <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                  <p className="text-xs font-semibold text-navy-900">
                    Assistant Comptable IA · SMART COMPTA
                  </p>
                  <p className="text-sm text-slate-800 leading-relaxed">
                    {WELCOME_MESSAGE}
                  </p>
                  <p className="text-xs text-slate-500">
                    Vous pouvez poser vos questions en français, en darija
                    marocaine ou en arabe, ou joindre un justificatif (PDF, JPG,
                    PNG) pour analyse.
                  </p>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-slate-600">
                    Suggestions rapides
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {QUICK_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={sending}
                        onClick={() => void handleSend(prompt)}
                        className="px-3.5 py-2 rounded-md text-xs font-medium bg-white border border-slate-200 text-slate-800 hover:border-navy-700 hover:text-navy-900 transition-colors text-left"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[92%] sm:max-w-[85%] min-w-0 rounded-lg border p-3.5 sm:p-4 space-y-2 ${
                        isUser
                          ? 'bg-navy-900 text-white border-navy-800'
                          : 'bg-white text-slate-900 border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-4 text-[11px]">
                        <span
                          className={
                            isUser
                              ? 'font-medium text-gold-400'
                              : 'font-semibold text-navy-900'
                          }
                        >
                          {isUser ? 'Vous' : 'Assistant Comptable IA'}
                        </span>
                        <div className="flex items-center gap-3">
                          <span
                            className={`font-mono tabular-nums ${
                              isUser ? 'text-slate-300' : 'text-slate-400'
                            }`}
                          >
                            {formatDateTimeCasablanca(msg.createdAt)}
                          </span>
                          {!isUser && (
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg)}
                              className="inline-flex items-center gap-1 text-slate-500 hover:text-navy-900"
                              title="Copier la réponse"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check
                                    className="h-3.5 w-3.5 text-emerald-700"
                                    aria-hidden="true"
                                  />
                                  <span className="text-emerald-700">Copié</span>
                                </>
                              ) : (
                                <>
                                  <Copy
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  <span>Copier</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {msg.attachmentName && (
                        <div
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] border ${
                            isUser
                              ? 'bg-navy-800 border-navy-700 text-slate-200'
                              : 'bg-slate-50 border-slate-200 text-slate-700'
                          }`}
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{msg.attachmentName}</span>
                        </div>
                      )}

                      {isUser ? (
                        <p
                          dir="auto"
                          className="text-xs leading-relaxed whitespace-pre-wrap"
                        >
                          {msg.content}
                        </p>
                      ) : (
                        <MarkdownRenderer content={msg.content} />
                      )}

                      {!isUser && msg.sources.length > 0 && (
                        <div className="pt-2 border-t border-slate-100 space-y-1">
                          <p className="text-[11px] font-medium text-slate-500">
                            Sources consultées
                          </p>
                          <div className="flex flex-wrap gap-x-4 gap-y-1">
                            {msg.sources.map((src, sIdx) => (
                              <a
                                key={sIdx}
                                href={src.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-navy-700 hover:underline"
                              >
                                <ExternalLink
                                  className="h-3 w-3 shrink-0"
                                  aria-hidden="true"
                                />
                                <span className="truncate max-w-[190px] sm:max-w-[240px]">
                                  {src.title}
                                </span>
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {!isUser && !msg.webSearchUsed && (
                        <p className="text-[11px] text-slate-400 pt-1">
                          Réponse générée sans recherche web en direct ·
                          Vérifiez les dispositions réglementaires en vigueur
                          auprès de la DGI / CNSS.
                        </p>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {sending && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-600">
                  Analyse et rédaction de la réponse en cours...
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Composer & Document Attachment */}
          <div className="p-3.5 sm:p-4 border-t border-slate-200 bg-white space-y-3">
            {hasAttachment && (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText
                      className="h-4 w-4 text-navy-900 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-slate-900 truncate">
                      {attachedFile
                        ? `${attachedFile.name} (${formatFileSize(attachedFile.size)})`
                        : attachedVaultDoc
                          ? `${attachedVaultDoc.title} — ${attachedVaultDoc.originalFilename}`
                          : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={clearAttachment}
                    className="text-slate-500 hover:text-red-700 p-1"
                    aria-label="Retirer le document"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer text-[11px] text-slate-700 leading-relaxed">
                  <input
                    type="checkbox"
                    checked={externalAiConsent}
                    onChange={(e) => setExternalAiConsent(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <strong>Consentement requis :</strong> Je comprends que le
                    contenu de ce document sera transmis de manière sécurisée au
                    fournisseur d'IA externe (Google Gemini) pour analyse et
                    résumé comptable, et j'autorise cet envoi.
                  </span>
                </label>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="space-y-2.5"
            >
              <textarea
                rows={3}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                maxLength={maxLen}
                placeholder="Posez votre question en comptabilité marocaine, fiscalité, CNSS, droit des sociétés ou joignez un document..."
                aria-label="Message pour l'assistant comptable IA"
                className="w-full px-3.5 py-2.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-navy-700 resize-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      if (f) {
                        setAttachedVaultDoc(null);
                        setAttachedFile(f);
                        setExternalAiConsent(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
                  >
                    <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Joindre fichier (PDF/JPG/PNG)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openVaultSelector()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Document du coffre</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 w-full sm:w-auto">
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {input.length} / {maxLen} · {remainingToday} restant(s)
                    aujourd'hui
                  </span>
                  <button
                    type="submit"
                    disabled={
                      sending ||
                      (!input.trim() && !hasAttachment) ||
                      (hasAttachment && !externalAiConsent)
                    }
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-50 transition-colors"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{sending ? 'Envoi...' : 'Envoyer'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </section>
      </div>

      {/* Rename Conversation Modal */}
      {renamingConv && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleConfirmRename}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-4 sm:p-6 space-y-4"
          >
            <h3 className="text-sm font-semibold text-slate-900">
              Renommer la conversation
            </h3>
            <input
              type="text"
              required
              maxLength={120}
              value={renameTitle}
              onChange={(e) => setRenameTitle(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md"
              autoFocus
            />
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenamingConv(null)}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
              >
                Enregistrer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmation Modal (Delete or Clear) */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-4 sm:p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              {confirmAction.type === 'delete'
                ? 'Confirmer la suppression'
                : 'Effacer les messages'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {confirmAction.type === 'delete'
                ? `Voulez-vous supprimer définitivement la conversation « ${confirmAction.conv.title} » ?`
                : `Voulez-vous effacer tous les messages de la conversation « ${confirmAction.conv.title} » ?`}
            </p>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteConfirmAction()}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-red-700 text-white hover:bg-red-800"
              >
                Confirmer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Vault Document Selector Modal */}
      {vaultModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full max-h-[88dvh] sm:max-h-[80vh] flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Sélectionner un document sécurisé
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Formats compatibles : PDF, JPG, JPEG, PNG
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVaultModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {loadingVaultDocs ? (
                <div className="p-6 text-xs text-slate-500">
                  Chargement des documents...
                </div>
              ) : vaultDocs.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  Aucun document disponible dans votre coffre.
                </div>
              ) : (
                vaultDocs.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => {
                      setAttachedFile(null);
                      setAttachedVaultDoc(doc);
                      setExternalAiConsent(false);
                      setVaultModalOpen(false);
                    }}
                    className="w-full text-left px-4 sm:px-6 py-3.5 hover:bg-slate-50 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {doc.title}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {doc.companyName} · {doc.category} ·{' '}
                        {doc.originalFilename}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                      {formatFileSize(doc.fileSize)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
