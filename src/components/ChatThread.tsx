import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  CheckCheck,
  Clock,
  FileText,
  Hash,
  Menu,
  Paperclip,
  Phone,
  Send,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import type { Attachment, Conversation, Message, PublicUser } from '../shared/types';
import { formatBytes, validateAttachmentMeta } from '../utils/messageOrdering';
import { api } from '../services/api';
import { Avatar, Button } from './ui/Primitives';

export type DrawerMode = 'members' | 'ai' | 'call' | null;

export function ChatThread({
  conversation,
  currentUser,
  messages,
  loadingMessages,
  loadingOlder,
  hasMore,
  typingUsers,
  socketConnected,
  drawerMode,
  onOpenMobileMenu,
  onToggleDrawer,
  onLoadOlder,
  onSendMessage,
  onTypingChange,
}: {
  conversation: Conversation | null;
  currentUser: PublicUser;
  messages: Message[];
  loadingMessages: boolean;
  loadingOlder: boolean;
  hasMore: boolean;
  typingUsers: Array<{ userId: string; userName: string }>;
  socketConnected: boolean;
  drawerMode: DrawerMode;
  onOpenMobileMenu: () => void;
  onToggleDrawer: (mode: Exclude<DrawerMode, null>) => void;
  onLoadOlder: () => void;
  onSendMessage: (content: string, attachments: Attachment[]) => Promise<void>;
  onTypingChange: (isTyping: boolean) => void;
}) {
  const [draft, setDraft] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [smartReplies, setSmartReplies] = useState<string[]>([]);
  const [loadingReplies, setLoadingReplies] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevLengthRef = useRef(0);

  useEffect(() => {
    setSmartReplies([]);
    setComposerError(null);
    prevLengthRef.current = 0;
  }, [conversation?.id]);

  useEffect(() => {
    if (messages.length > prevLengthRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
    prevLengthRef.current = messages.length;
  }, [messages.length]);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    onTypingChange(val.trim().length > 0);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      onTypingChange(false);
    }, 1500);
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setComposerError(null);

    const check = validateAttachmentMeta(file.type || 'application/octet-stream', file.size);
    if (!check.valid) {
      setComposerError(check.reason);
      return;
    }

    setUploading(true);
    try {
      const attachment = await api.uploadAttachment(file);
      setPendingAttachments((prev) => [...prev, attachment]);
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!conversation) return;
    if (!draft.trim() && pendingAttachments.length === 0) return;

    const text = draft.trim();
    const files = pendingAttachments;
    setDraft('');
    setPendingAttachments([]);
    setSmartReplies([]);
    setComposerError(null);
    onTypingChange(false);
    setSending(true);

    try {
      await onSendMessage(text, files);
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleFetchSmartReplies = async () => {
    if (!conversation) return;
    setLoadingReplies(true);
    setComposerError(null);
    try {
      const suggestions = await api.getSmartReplies(conversation.id);
      setSmartReplies(suggestions);
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Smart reply unavailable');
    } finally {
      setLoadingReplies(false);
    }
  };

  if (!conversation) {
    return (
      <div className="flex-1 flex flex-col bg-white dark:bg-slate-950">
        <header className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3 md:hidden">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-semibold text-slate-900 dark:text-slate-100">
            CloudChat
          </span>
        </header>
        <div className="flex-1 flex items-center justify-center p-8 text-center">
          <div className="max-w-sm">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              Select a conversation
            </h2>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
              Choose a channel or direct message from the sidebar, or start a new conversation.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-slate-950">
      {/* Top Contextual Header */}
      <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="md:hidden p-2 -ml-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {conversation.type === 'group' && (
                <Hash className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <h1 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                {conversation.name}
              </h1>
              <span className="hidden sm:inline text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap">
                · {conversation.members.length} members
              </span>
            </div>
            {conversation.topic && (
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {conversation.topic}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant={drawerMode === 'ai' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onToggleDrawer('ai')}
            aria-label="Toggle AI summary panel"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">AI Summary</span>
          </Button>
          <Button
            variant={drawerMode === 'call' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onToggleDrawer('call')}
            aria-label="Toggle voice and video call panel"
          >
            <Phone className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Call</span>
          </Button>
          <Button
            variant={drawerMode === 'members' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onToggleDrawer('members')}
            aria-label="Toggle members panel"
          >
            <Users className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Members</span>
          </Button>
        </div>
      </header>

      {/* Reconnecting Warning Banner (only shown when disconnected) */}
      {!socketConnected && (
        <div
          role="status"
          className="px-6 py-2 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between"
        >
          <span>Connection interrupted. Messages sent now are queued and synced on reconnect.</span>
          <span className="font-mono">Offline Queue Active</span>
        </div>
      )}

      {/* Message Timeline */}
      <div
        data-testid="message-timeline"
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4"
      >
        {hasMore && (
          <div className="flex justify-center pb-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={onLoadOlder}
              disabled={loadingOlder}
            >
              <ArrowUp className="w-3.5 h-3.5" />
              <span>{loadingOlder ? 'Loading history...' : 'Load older messages'}</span>
            </Button>
          </div>
        )}

        {loadingMessages ? (
          <div className="space-y-4 py-2" aria-label="Loading messages">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="flex items-start gap-3 animate-pulse">
                <div className="w-9 h-9 rounded-lg bg-slate-200 dark:bg-slate-800 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-36 rounded bg-slate-200 dark:bg-slate-800" />
                  <div className="h-4 w-3/4 rounded bg-slate-100 dark:bg-slate-900" />
                </div>
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No messages in #{conversation.name} yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Send the first message below to start the conversation.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.senderId === currentUser.id;
            const timeLabel = new Date(msg.createdAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <article
                key={msg.clientMessageId || msg.id}
                data-message-seq={msg.seq}
                className="flex items-start gap-3 group"
              >
                <Avatar name={msg.senderName} src={msg.senderAvatarUrl} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {msg.senderName}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                      {timeLabel}
                    </span>
                    {msg.seq > 0 && (
                      <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                        · #{msg.seq}
                      </span>
                    )}
                    {isOwn && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
                        <span aria-hidden="true">·</span>
                        {msg.status === 'pending' && (
                          <>
                            <Clock className="w-3 h-3" />
                            <span>Pending</span>
                          </>
                        )}
                        {msg.status === 'sent' && (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Sent</span>
                          </>
                        )}
                        {(msg.status === 'delivered' || msg.status === 'read') && (
                          <>
                            <CheckCheck className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                            <span className="capitalize">{msg.status}</span>
                          </>
                        )}
                        {msg.status === 'failed' && (
                          <span className="text-red-600 dark:text-red-400">Failed</span>
                        )}
                      </span>
                    )}
                  </div>

                  {msg.content && (
                    <p className="mt-1 text-[15px] leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                      {msg.content}
                    </p>
                  )}

                  {msg.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {msg.attachments.map((att) => (
                        <a
                          key={att.id}
                          href={att.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs hover:border-blue-400 dark:hover:border-blue-600 transition-colors"
                        >
                          <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[200px]">
                            {att.filename}
                          </span>
                          <span className="font-mono text-slate-400">
                            {formatBytes(att.sizeBytes)}
                          </span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer Footer */}
      <div className="px-4 sm:px-6 pb-4 pt-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        {typingUsers.length > 0 && (
          <div className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">
            {typingUsers.map((u) => u.userName).join(', ')}{' '}
            {typingUsers.length === 1 ? 'is' : 'are'} typing...
          </div>
        )}

        {smartReplies.length > 0 && (
          <div className="mb-2 flex items-center gap-2 flex-wrap">
            <span className="text-xs text-slate-500 dark:text-slate-400">Suggestions:</span>
            {smartReplies.map((reply, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setDraft(reply);
                  setSmartReplies([]);
                }}
                className="text-xs px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors cursor-pointer"
              >
                {reply}
              </button>
            ))}
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {pendingAttachments.map((att) => (
              <div
                key={att.id}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs"
              >
                <FileText className="w-3.5 h-3.5 text-blue-600" />
                <span className="max-w-[160px] truncate text-slate-800 dark:text-slate-200">
                  {att.filename}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${att.filename}`}
                  onClick={() =>
                    setPendingAttachments((prev) => prev.filter((a) => a.id !== att.id))
                  }
                  className="text-slate-400 hover:text-red-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {composerError && (
          <div
            role="alert"
            className="mb-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {composerError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            aria-label="Upload attachment"
            onChange={handleFileSelect}
          />
          <Button
            variant="secondary"
            size="md"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            aria-label="Attach file"
            title="Attach file (PNG, JPG, PDF, TXT, CSV, JSON)"
          >
            <Paperclip className="w-4 h-4" />
          </Button>

          <Button
            variant="secondary"
            size="md"
            onClick={handleFetchSmartReplies}
            disabled={loadingReplies || messages.length === 0}
            aria-label="Suggest replies with Gemini"
            title="Suggest replies"
          >
            <Sparkles className="w-4 h-4" />
          </Button>

          <input
            type="text"
            aria-label="Message input"
            placeholder={`Message ${conversation.type === 'group' ? '#' : ''}${conversation.name}`}
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value)}
            className="flex-1 min-w-0 h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />

          <Button
            type="submit"
            disabled={sending || (!draft.trim() && pendingAttachments.length === 0)}
            aria-label="Send message"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </form>
      </div>
    </div>
  );
}
