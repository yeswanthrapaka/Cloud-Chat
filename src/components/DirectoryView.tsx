import React, { useState } from 'react';
import { Menu, MessageSquare, Search } from 'lucide-react';
import type { PublicUser, UserRole } from '../shared/types';
import { api } from '../services/api';
import { Avatar, Button } from './ui/Primitives';

export function DirectoryView({
  users,
  currentUser,
  onOpenMobileMenu,
  onStartDirectMessage,
  onUserUpdated,
}: {
  users: PublicUser[];
  currentUser: PublicUser;
  onOpenMobileMenu: () => void;
  onStartDirectMessage: (user: PublicUser) => void;
  onUserUpdated: (user: PublicUser) => void;
}) {
  const [search, setSearch] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filtered = users.filter((u) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.title.toLowerCase().includes(q)
    );
  });

  const handleRoleChange = async (userId: string, role: UserRole) => {
    setUpdatingId(userId);
    setError(null);
    try {
      const updated = await api.updateUserRole(userId, role);
      onUserUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed');
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-slate-950">
      <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="md:hidden p-2 -ml-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div>
            <h1 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Team Directory & RBAC
            </h1>
          </div>
        </div>

        <div className="relative w-56 sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="search"
            aria-label="Search directory"
            placeholder="Search people or roles..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 pl-8 pr-3 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Member</th>
                <th className="py-3 px-4">Title</th>
                <th className="py-3 px-4">Presence</th>
                <th className="py-3 px-4">Access Role</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {filtered.map((user) => (
                <tr
                  key={user.id}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50 transition-colors"
                >
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <Avatar
                        name={user.name}
                        src={user.avatarUrl}
                        online={user.online}
                        size="sm"
                      />
                      <div>
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {user.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {user.email}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{user.title}</td>
                  <td className="py-3 px-4">
                    <span
                      className={
                        user.online
                          ? 'text-xs font-medium text-emerald-700 dark:text-emerald-400'
                          : 'text-xs text-slate-500 dark:text-slate-400'
                      }
                    >
                      {user.online ? 'Online' : 'Offline'}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    {currentUser.role === 'admin' && user.id !== currentUser.id ? (
                      <select
                        aria-label={`Role for ${user.name}`}
                        value={user.role}
                        disabled={updatingId === user.id}
                        onChange={(e) => handleRoleChange(user.id, e.target.value as UserRole)}
                        className="h-8 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs text-slate-900 dark:text-slate-100 capitalize"
                      >
                        <option value="admin">Admin</option>
                        <option value="moderator">Moderator</option>
                        <option value="member">Member</option>
                      </select>
                    ) : (
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300 capitalize">
                        {user.role}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {user.id !== currentUser.id ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onStartDirectMessage(user)}
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>Message</span>
                      </Button>
                    ) : (
                      <span className="text-xs text-slate-400">You</span>
                    )}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-sm text-slate-500">
                    No members match your search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
