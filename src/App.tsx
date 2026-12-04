import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PhoneIncoming, X } from 'lucide-react';
import type {
  Attachment,
  Conversation,
  Message,
  PublicUser,
  WebRtcSignalPayload,
} from './shared/types';
import {
  generateClientMessageId,
  mergeAndDeduplicateMessages,
} from './utils/messageOrdering';
import { api } from './services/api';
import { CloudChatSocketManager } from './services/socket';
import { AuthView } from './components/AuthView';
import { ChatThread, type DrawerMode } from './components/ChatThread';
import { NewConversationModal } from './components/NewConversationModal';
import { Sidebar, type WorkspaceTab } from './components/Sidebar';
import { Button } from './components/ui/Primitives';

const ContextDrawer = React.lazy(() =>
  import('./components/ContextDrawer').then((m) => ({ default: m.ContextDrawer })),
);
const DirectoryView = React.lazy(() =>
  import('./components/DirectoryView').then((m) => ({ default: m.DirectoryView })),
);
const ObservabilityView = React.lazy(() =>
  import('./components/ObservabilityView').then((m) => ({ default: m.ObservabilityView })),
);

export default function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, Message[]>>({});
  const [cursorByConv, setCursorByConv] = useState<
    Record<string, { nextCursor: number | null; hasMore: boolean }>
  >({});
  const [loadingConvId, setLoadingConvId] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('messages');
  const [drawerMode, setDrawerMode] = useState<DrawerMode>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);

  const [typingByConv, setTypingByConv] = useState<
    Record<string, Array<{ userId: string; userName: string }>>
  >({});
  const [incomingSignal, setIncomingSignal] = useState<WebRtcSignalPayload | null>(null);

  const socketManagerRef = useRef<CloudChatSocketManager | null>(null);
  const activeConvIdRef = useRef<string | null>(null);
  const messagesByConvRef = useRef<Record<string, Message[]>>({});

  useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    messagesByConvRef.current = messagesByConv;
  }, [messagesByConv]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const loadWorkspaceData = useCallback(async () => {
    const [userList, convList] = await Promise.all([
      api.listUsers(),
      api.listConversations(),
    ]);
    setUsers(userList);
    setConversations(convList);
    setActiveConversationId((prev) => {
      if (prev && convList.some((c) => c.id === prev)) return prev;
      return convList[0]?.id ?? null;
    });
  }, []);

  const loadConversationMessages = useCallback(async (conversationId: string) => {
    setLoadingConvId(conversationId);
    try {
      const page = await api.getMessages(conversationId, { limit: 30 });
      setMessagesByConv((prev) => ({
        ...prev,
        [conversationId]: mergeAndDeduplicateMessages([], page.messages),
      }));
      setCursorByConv((prev) => ({
        ...prev,
        [conversationId]: { nextCursor: page.nextCursor, hasMore: page.hasMore },
      }));
      void api.markRead(conversationId);
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c)),
      );
    } finally {
      setLoadingConvId((curr) => (curr === conversationId ? null : curr));
    }
  }, []);

  // Restore session on mount via HttpOnly cookie if present
  useEffect(() => {
    let active = true;
    (async () => {
      const session = await api.restoreSession();
      if (!active) return;
      if (session) {
        setCurrentUser(session.user);
      }
      setBootstrapping(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Load workspace and attach Socket.IO when authenticated
  useEffect(() => {
    if (!currentUser) {
      socketManagerRef.current?.disconnect();
      socketManagerRef.current = null;
      setSocketConnected(false);
      return;
    }

    void loadWorkspaceData();

    const manager = new CloudChatSocketManager();
    socketManagerRef.current = manager;
    const socket = manager.connect();

    socket.on('connect', async () => {
      setSocketConnected(true);
      // Reconcile missed messages across active conversations on reconnect
      const currentMessages = messagesByConvRef.current;
      for (const [convId, msgs] of Object.entries(currentMessages)) {
        const maxSeq = msgs.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
        if (maxSeq > 0) {
          const syncRes = await manager.syncConversation(convId, maxSeq);
          if (syncRes.ok && syncRes.messages && syncRes.messages.length > 0) {
            setMessagesByConv((prev) => ({
              ...prev,
              [convId]: mergeAndDeduplicateMessages(prev[convId] ?? [], syncRes.messages!),
            }));
          }
        }
      }
    });

    socket.on('disconnect', () => {
      setSocketConnected(false);
    });

    socket.on('message:new', ({ message }: { message: Message }) => {
      setMessagesByConv((prev) => ({
        ...prev,
        [message.conversationId]: mergeAndDeduplicateMessages(
          prev[message.conversationId] ?? [],
          [message],
        ),
      }));

      if (message.senderId !== currentUser.id) {
        manager.emitDelivered(message.conversationId, message.id);
      }

      const isActive = activeConvIdRef.current === message.conversationId;
      if (isActive && message.senderId !== currentUser.id) {
        void api.markRead(message.conversationId);
      }

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== message.conversationId) return c;
          return {
            ...c,
            lastMessage: message,
            lastSeq: Math.max(c.lastSeq, message.seq),
            unreadCount:
              isActive || message.senderId === currentUser.id ? 0 : c.unreadCount + 1,
            updatedAt: message.createdAt,
          };
        }),
      );
    });

    socket.on(
      'message:status',
      ({
        messageId,
        conversationId,
        status,
      }: {
        messageId: string;
        conversationId: string;
        status: Message['status'];
      }) => {
        setMessagesByConv((prev) => ({
          ...prev,
          [conversationId]: (prev[conversationId] ?? []).map((m) =>
            m.id === messageId ? { ...m, status } : m,
          ),
        }));
      },
    );

    socket.on(
      'message:read',
      ({ conversationId, userId }: { conversationId: string; userId: string }) => {
        if (userId === currentUser.id) return;
        setMessagesByConv((prev) => ({
          ...prev,
          [conversationId]: (prev[conversationId] ?? []).map((m) =>
            m.senderId === currentUser.id ? { ...m, status: 'read' } : m,
          ),
        }));
      },
    );

    socket.on(
      'presence:update',
      ({
        userId,
        online,
        lastSeenAt,
      }: {
        userId: string;
        online: boolean;
        lastSeenAt: string;
      }) => {
        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, online, lastSeenAt } : u)),
        );
        setConversations((prev) =>
          prev.map((c) => ({
            ...c,
            members: c.members.map((m) =>
              m.id === userId ? { ...m, online, lastSeenAt } : m,
            ),
          })),
        );
      },
    );

    socket.on('directory:updated', () => {
      void api.listUsers().then(setUsers);
    });

    socket.on('conversation:created', ({ conversation }: { conversation: Conversation }) => {
      manager.joinConversation(conversation.id);
      setConversations((prev) => {
        if (prev.some((c) => c.id === conversation.id)) return prev;
        return [conversation, ...prev];
      });
    });

    socket.on('conversation:updated', ({ conversation }: { conversation: Conversation }) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === conversation.id ? conversation : c)),
      );
    });

    socket.on(
      'typing:update',
      ({
        conversationId,
        userId,
        userName,
        isTyping,
      }: {
        conversationId: string;
        userId: string;
        userName: string;
        isTyping: boolean;
      }) => {
        if (userId === currentUser.id) return;
        setTypingByConv((prev) => {
          const list = (prev[conversationId] ?? []).filter((t) => t.userId !== userId);
          if (isTyping) list.push({ userId, userName });
          return { ...prev, [conversationId]: list };
        });
      },
    );

    socket.on('webrtc:signal', (signal: WebRtcSignalPayload) => {
      if (signal.fromUserId === currentUser.id) return;
      setIncomingSignal(signal);
    });

    return () => {
      manager.disconnect();
      socketManagerRef.current = null;
    };
  }, [currentUser, loadWorkspaceData]);

  // Lazy load message history whenever active conversation changes
  useEffect(() => {
    if (!currentUser || !activeConversationId) return;
    if (!messagesByConv[activeConversationId]) {
      void loadConversationMessages(activeConversationId);
    } else {
      void api.markRead(activeConversationId);
      setConversations((prev) =>
        prev.map((c) => (c.id === activeConversationId ? { ...c, unreadCount: 0 } : c)),
      );
    }
  }, [currentUser, activeConversationId, loadConversationMessages]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  );

  const handleLoadOlder = async () => {
    if (!activeConversationId) return;
    const cursor = cursorByConv[activeConversationId];
    if (!cursor?.hasMore || !cursor.nextCursor) return;

    setLoadingOlder(true);
    try {
      const older = await api.getMessages(activeConversationId, {
        beforeSeq: cursor.nextCursor,
        limit: 30,
      });
      setMessagesByConv((prev) => ({
        ...prev,
        [activeConversationId]: mergeAndDeduplicateMessages(
          prev[activeConversationId] ?? [],
          older.messages,
        ),
      }));
      setCursorByConv((prev) => ({
        ...prev,
        [activeConversationId]: {
          nextCursor: older.nextCursor,
          hasMore: older.hasMore,
        },
      }));
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSendMessage = async (content: string, attachments: Attachment[]) => {
    if (!activeConversationId || !currentUser) return;
    const clientMessageId = generateClientMessageId();

    const optimistic: Message = {
      id: clientMessageId,
      clientMessageId,
      conversationId: activeConversationId,
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderRole: currentUser.role,
      senderAvatarUrl: currentUser.avatarUrl,
      seq: 0,
      content,
      attachments,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    setMessagesByConv((prev) => ({
      ...prev,
      [activeConversationId]: mergeAndDeduplicateMessages(
        prev[activeConversationId] ?? [],
        [optimistic],
      ),
    }));

    const manager = socketManagerRef.current;
    const ack = manager
      ? await manager.sendMessageReliable({
          conversationId: activeConversationId,
          clientMessageId,
          content,
          attachments,
        })
      : { ok: false, error: 'Socket unavailable' };

    if (ack.ok && ack.message) {
      setMessagesByConv((prev) => ({
        ...prev,
        [activeConversationId]: mergeAndDeduplicateMessages(
          prev[activeConversationId] ?? [],
          [ack.message!],
        ),
      }));
    } else {
      // Fallback to HTTP POST if socket ACK timed out
      try {
        const res = await api.sendMessageHttp(activeConversationId, {
          clientMessageId,
          content,
          attachments,
        });
        setMessagesByConv((prev) => ({
          ...prev,
          [activeConversationId]: mergeAndDeduplicateMessages(
            prev[activeConversationId] ?? [],
            [res.message],
          ),
        }));
      } catch {
        setMessagesByConv((prev) => ({
          ...prev,
          [activeConversationId]: (prev[activeConversationId] ?? []).map((m) =>
            m.clientMessageId === clientMessageId ? { ...m, status: 'failed' } : m,
          ),
        }));
      }
    }
  };

  const handleStartDirectMessage = async (colleague: PublicUser) => {
    const conv = await api.createConversation({
      type: 'direct',
      name: colleague.name,
      memberIds: [colleague.id],
    });
    setConversations((prev) => {
      if (prev.some((c) => c.id === conv.id)) return prev;
      return [conv, ...prev];
    });
    socketManagerRef.current?.joinConversation(conv.id);
    setActiveConversationId(conv.id);
    setActiveTab('messages');
  };

  const handleLogout = async () => {
    await api.logout();
    socketManagerRef.current?.disconnect();
    setCurrentUser(null);
    setConversations([]);
    setMessagesByConv({});
    setActiveConversationId(null);
    setDrawerMode(null);
  };

  if (bootstrapping) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center">
        <div className="text-sm text-slate-500 dark:text-slate-400">
          Restoring workspace session...
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return <AuthView onAuthenticated={(user) => setCurrentUser(user)} />;
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <Sidebar
        currentUser={currentUser}
        conversations={conversations}
        activeConversationId={activeConversationId}
        activeTab={activeTab}
        socketConnected={socketConnected}
        darkMode={darkMode}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectConversation={(id) => setActiveConversationId(id)}
        onSelectTab={(tab) => setActiveTab(tab)}
        onOpenNewConversation={() => setNewConvOpen(true)}
        onToggleTheme={() => setDarkMode((d) => !d)}
        onLogout={handleLogout}
      />

      <main className="flex-1 min-w-0 flex flex-col h-full relative">
        {/* Incoming WebRTC Call Notification */}
        {incomingSignal?.type === 'offer' && drawerMode !== 'call' && (
          <div
            role="alert"
            className="px-4 py-2.5 bg-blue-600 text-white flex items-center justify-between gap-4 text-xs"
          >
            <div className="flex items-center gap-2">
              <PhoneIncoming className="w-4 h-4 shrink-0" />
              <span>
                Incoming WebRTC call from <strong>{incomingSignal.fromUserName}</strong>
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setActiveConversationId(incomingSignal.conversationId);
                  setActiveTab('messages');
                  setDrawerMode('call');
                }}
              >
                Answer
              </Button>
              <button
                type="button"
                aria-label="Dismiss incoming call"
                onClick={() => setIncomingSignal(null)}
                className="p-1 rounded hover:bg-blue-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 flex">
          {activeTab === 'messages' && (
            <>
              <ChatThread
                conversation={activeConversation}
                currentUser={currentUser}
                messages={
                  activeConversationId ? messagesByConv[activeConversationId] ?? [] : []
                }
                loadingMessages={loadingConvId === activeConversationId}
                loadingOlder={loadingOlder}
                hasMore={
                  activeConversationId
                    ? Boolean(cursorByConv[activeConversationId]?.hasMore)
                    : false
                }
                typingUsers={
                  activeConversationId ? typingByConv[activeConversationId] ?? [] : []
                }
                socketConnected={socketConnected}
                drawerMode={drawerMode}
                onOpenMobileMenu={() => setMobileMenuOpen(true)}
                onToggleDrawer={(mode) =>
                  setDrawerMode((curr) => (curr === mode ? null : mode))
                }
                onLoadOlder={handleLoadOlder}
                onSendMessage={handleSendMessage}
                onTypingChange={(isTyping) => {
                  if (activeConversationId) {
                    socketManagerRef.current?.emitTyping(activeConversationId, isTyping);
                  }
                }}
              />

              {drawerMode && activeConversation && socketManagerRef.current && (
                <Suspense
                  fallback={
                    <div className="w-80 border-l border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-500">
                      Loading panel...
                    </div>
                  }
                >
                  <ContextDrawer
                    mode={drawerMode}
                    conversation={activeConversation}
                    allUsers={users}
                    currentUser={currentUser}
                    socketManager={socketManagerRef.current}
                    incomingSignal={incomingSignal}
                    onClearIncomingSignal={() => setIncomingSignal(null)}
                    onConversationUpdated={(updated) =>
                      setConversations((prev) =>
                        prev.map((c) => (c.id === updated.id ? updated : c)),
                      )
                    }
                    onClose={() => setDrawerMode(null)}
                  />
                </Suspense>
              )}
            </>
          )}

          {activeTab === 'directory' && (
            <Suspense
              fallback={
                <div className="flex-1 p-6 text-sm text-slate-500">Loading directory...</div>
              }
            >
              <DirectoryView
                users={users}
                currentUser={currentUser}
                onOpenMobileMenu={() => setMobileMenuOpen(true)}
                onStartDirectMessage={handleStartDirectMessage}
                onUserUpdated={(updated) =>
                  setUsers((prev) =>
                    prev.map((u) => (u.id === updated.id ? updated : u)),
                  )
                }
              />
            </Suspense>
          )}

          {activeTab === 'observability' && currentUser.role === 'admin' && (
            <Suspense
              fallback={
                <div className="flex-1 p-6 text-sm text-slate-500">
                  Loading observability metrics...
                </div>
              }
            >
              <ObservabilityView onOpenMobileMenu={() => setMobileMenuOpen(true)} />
            </Suspense>
          )}
        </div>
      </main>

      <NewConversationModal
        open={newConvOpen}
        onClose={() => setNewConvOpen(false)}
        users={users}
        currentUser={currentUser}
        onCreated={async (convId) => {
          await loadWorkspaceData();
          socketManagerRef.current?.joinConversation(convId);
          setActiveConversationId(convId);
          setActiveTab('messages');
        }}
      />
    </div>
  );
}
