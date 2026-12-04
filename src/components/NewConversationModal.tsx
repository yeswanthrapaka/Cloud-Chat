import React, { useState } from 'react';
import type { ConversationType, PublicUser } from '../shared/types';
import { api } from '../services/api';
import { Avatar, Button, Dialog, Input } from './ui/Primitives';

export function NewConversationModal({
  open,
  onClose,
  users,
  currentUser,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  users: PublicUser[];
  currentUser: PublicUser;
  onCreated: (conversationId: string) => void;
}) {
  const [type, setType] = useState<ConversationType>('group');
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const colleagues = users.filter((u) => u.id !== currentUser.id);

  const toggleUser = (id: string) => {
    if (type === 'direct') {
      setSelectedIds([id]);
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (selectedIds.length === 0) {
      setError('Select at least one team member.');
      return;
    }

    const resolvedName =
      type === 'direct'
        ? colleagues.find((u) => u.id === selectedIds[0])?.name ?? 'Direct Message'
        : name.trim().toLowerCase().replace(/\s+/g, '-');

    if (type === 'group' && !resolvedName) {
      setError('Enter a channel name.');
      return;
    }

    setSubmitting(true);
    try {
      const conv = await api.createConversation({
        type,
        name: resolvedName,
        topic: type === 'group' ? topic.trim() : '',
        memberIds: selectedIds,
      });
      setName('');
      setTopic('');
      setSelectedIds([]);
      onCreated(conv.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create conversation');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New Conversation"
      description="Start a 1:1 direct message or create a multi-member group channel."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => {
              setType('group');
              setSelectedIds([]);
              setError(null);
            }}
            className={`h-9 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              type === 'group'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Group Channel
          </button>
          <button
            type="button"
            onClick={() => {
              setType('direct');
              setSelectedIds([]);
              setError(null);
            }}
            className={`h-9 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              type === 'direct'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Direct Message
          </button>
        </div>

        {type === 'group' && (
          <>
            <div>
              <label
                htmlFor="conv-name"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Channel name
              </label>
              <Input
                id="conv-name"
                placeholder="release-coordination"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>

            <div>
              <label
                htmlFor="conv-topic"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Topic (optional)
              </label>
              <Input
                id="conv-topic"
                placeholder="Production rollout and verification checklist"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
              />
            </div>
          </>
        )}

        <div>
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            {type === 'direct' ? 'Select colleague' : 'Add members'}
          </span>
          <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
            {colleagues.map((user) => {
              const checked = selectedIds.includes(user.id);
              return (
                <label
                  key={user.id}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar name={user.name} src={user.avatarUrl} online={user.online} size="sm" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {user.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {user.title} · {user.role}
                      </div>
                    </div>
                  </div>
                  <input
                    type={type === 'direct' ? 'radio' : 'checkbox'}
                    name="member-pick"
                    checked={checked}
                    onChange={() => toggleUser(user.id)}
                    className="w-4 h-4 accent-blue-600"
                  />
                </label>
              );
            })}
            {colleagues.length === 0 && (
              <p className="p-3 text-xs text-slate-500">
                No other users registered yet.
              </p>
            )}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? 'Creating...'
              : type === 'direct'
                ? 'Open Direct Message'
                : 'Create Channel'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
