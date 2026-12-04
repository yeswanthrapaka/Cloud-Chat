import React, { useMemo, useState } from 'react';
import {
  Activity,
  Hash,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import type { Conversation, PublicUser } from '../shared/types';
import { Avatar } from './ui/Primitives';

export type WorkspaceTab = 'messages' | 'directory' | 'observability';

export function Sidebar({
  currentUser,
  conversations,
  activeConversationId,
  activeTab,
  socketConnected,
  darkMode,
  mobileOpen,
  onCloseMobile,
  onSelectConversation,
  onSelectTab,
  onOpenNewConversation,
  onToggleTheme,
  onLogout,
}: {
  currentUser: PublicUser;
  conversations: Conversation[];
  activeConversationId: string | null;
  activeTab: WorkspaceTab;
  socketConnected: boolean;
  darkMode: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectConversation: (conversationId: string) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenNewConversation: () => void;
  onToggleTheme: () => void;
  onLogout: () => void;
}) {
  const [filterText, setFilterText] = useState('');

  const { channels, directMessages } = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? conversations.filter((c) => c.name.toLowerCase().includes(q))
      : conversations;
    return {
      channels: filtered.filter((c) => c.type === 'group'),
      directMessages: filtered.filter((c) => c.type === 'direct'),
    };
  }, [conversations, filterText]);

  const content = (
    <aside
      aria-label="Workspace navigation"
      className="w-[268px] shrink-0 h-full flex flex-col bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800"
    >
      {/* Brand Header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center">
            <MessageSquare className="w-4 h-4 text-white" />
          </div>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            CloudChat
          </span>
        </div>

        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="md:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Primary Workspace Views */}
      <nav aria-label="Workspace sections" className="p-2.5 space-y-1 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => {
            onSelectTab('messages');
            onCloseMobile();
          }}
          className={cn(
            'w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap',
            activeTab === 'messages'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/50 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100',
          )}
        >
          <MessageSquare className="w-4 h-4 shrink-0" />
          <span>Messages</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectTab('directory');
            onCloseMobile();
          }}
          className={cn(
            'w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap',
            activeTab === 'directory'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/50 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100',
          )}
        >
          <Users className="w-4 h-4 shrink-0" />
          <span>Team Directory</span>
        </button>

        {currentUser.role === 'admin' && (
          <button
            type="button"
            onClick={() => {
              onSelectTab('observability');
              onCloseMobile();
            }}
            className={cn(
              'w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap',
              activeTab === 'observability'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/50 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100',
            )}
          >
            <Activity className="w-4 h-4 shrink-0" />
            <span>Observability</span>
          </button>
        )}
      </nav>

      {/* Search + New Conversation */}
      <div className="px-3 pt-3 pb-2 space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="search"
            aria-label="Filter conversations"
            placeholder="Filter channels & DMs..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            className="w-full h-8.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-3 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>

        <button
          type="button"
          onClick={onOpenNewConversation}
          className="w-full h-8.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Conversation</span>
        </button>
      </div>

      {/* Scrollable Conversations List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5">
        {/* Group Channels */}
        <div>
          <div className="px-2 mb-1.5 flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Channels</span>
            <span className="font-mono tabular-nums text-[11px]">{channels.length}</span>
          </div>
          <div className="space-y-0.5">
            {channels.map((conv) => {
              const active = activeTab === 'messages' && conv.id === activeConversationId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    onSelectTab('messages');
                    onSelectConversation(conv.id);
                    onCloseMobile();
                  }}
                  className={cn(
                    'w-full h-9 px-2.5 rounded-lg flex items-center justify-between gap-2 text-sm transition-colors cursor-pointer',
                    active
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70',
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Hash className={cn('w-3.5 h-3.5 shrink-0', active ? 'text-blue-100' : 'text-slate-400')} />
                    <span className="truncate">{conv.name}</span>
                  </span>
                  {conv.unreadCount > 0 && (
                    <span
                      className={cn(
                        'font-mono text-xs tabular-nums shrink-0',
                        active ? 'text-white' : 'text-blue-600 dark:text-blue-400 font-semibold',
                      )}
                    >
                      {conv.unreadCount}
                    </span>
                  )}
                </button>
              );
            })}
            {channels.length === 0 && (
              <p className="px-2.5 py-1.5 text-xs text-slate-400">No channels match filter</p>
            )}
          </div>
        </div>

        {/* Direct Messages */}
        <div>
          <div className="px-2 mb-1.5 flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Direct Messages</span>
            <span className="font-mono tabular-nums text-[11px]">{directMessages.length}</span>
          </div>
          <div className="space-y-0.5">
            {directMessages.map((conv) => {
              const active = activeTab === 'messages' && conv.id === activeConversationId;
              const other = conv.members.find((m) => m.id !== currentUser.id);
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    onSelectTab('messages');
                    onSelectConversation(conv.id);
                    onCloseMobile();
                  }}
                  className={cn(
                    'w-full h-9 px-2.5 rounded-lg flex items-center justify-between gap-2 text-sm transition-colors cursor-pointer',
                    active
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70',
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'w-2 h-2 rounded-full shrink-0',
                        other?.online
                          ? active
                            ? 'bg-emerald-300'
                            : 'bg-emerald-600'
                          : active
                            ? 'bg-blue-300/60'
                            : 'bg-slate-300 dark:bg-slate-600',
                      )}
                    />
                    <span className="truncate">{conv.name}</span>
                  </span>
                  {conv.unreadCount > 0 && (
                    <span
                      className={cn(
                        'font-mono text-xs tabular-nums shrink-0',
                        active ? 'text-white' : 'text-blue-600 dark:text-blue-400 font-semibold',
                      )}
                    >
                      {conv.unreadCount}
                    </span>
                  )}
                </button>
              );
            })}
            {directMessages.length === 0 && (
              <p className="px-2.5 py-1.5 text-xs text-slate-400">No direct messages yet</p>
            )}
          </div>
        </div>
      </div>

      {/* User Footer */}
      <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Avatar
              name={currentUser.name}
              src={currentUser.avatarUrl}
              online={socketConnected}
              size="sm"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentUser.name}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate capitalize">
                {currentUser.role} · {socketConnected ? 'Connected' : 'Reconnecting'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block h-full">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
