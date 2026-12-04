import type {
  AiSummaryResult,
  Attachment,
  Conversation,
  ConversationType,
  Message,
  ObservabilitySnapshot,
  PaginatedMessagesResponse,
  PublicUser,
  UserRole,
} from '../shared/types';

// Keep JWT access token strictly in JS memory (never localStorage/sessionStorage)
let memoryAccessToken: string | null = null;

export function setMemoryAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getMemoryAccessToken(): string | null {
  return memoryAccessToken;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'CloudChat');
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  async restoreSession(): Promise<{ accessToken: string; user: PublicUser } | null> {
    try {
      const res = await apiFetch<{
        authenticated?: boolean;
        accessToken: string | null;
        user: PublicUser | null;
      }>('/api/auth/session');
      if (!res.authenticated || !res.accessToken || !res.user) {
        setMemoryAccessToken(null);
        return null;
      }
      setMemoryAccessToken(res.accessToken);
      return { accessToken: res.accessToken, user: res.user };
    } catch {
      setMemoryAccessToken(null);
      return null;
    }
  },

  async register(input: {
    name: string;
    email: string;
    password: string;
    title?: string;
  }): Promise<{ accessToken: string; user: PublicUser }> {
    const res = await apiFetch<{ accessToken: string; user: PublicUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setMemoryAccessToken(res.accessToken);
    return res;
  },

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ accessToken: string; user: PublicUser }> {
    const res = await apiFetch<{ accessToken: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setMemoryAccessToken(res.accessToken);
    return res;
  },

  async logout(): Promise<void> {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setMemoryAccessToken(null);
    }
  },

  async listUsers(): Promise<PublicUser[]> {
    const res = await apiFetch<{ users: PublicUser[] }>('/api/users');
    return res.users;
  },

  async updateUserRole(userId: string, role: UserRole): Promise<PublicUser> {
    const res = await apiFetch<{ user: PublicUser }>(`/api/users/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    return res.user;
  },

  async listConversations(): Promise<Conversation[]> {
    const res = await apiFetch<{ conversations: Conversation[] }>('/api/conversations');
    return res.conversations;
  },

  async createConversation(input: {
    type: ConversationType;
    name: string;
    topic?: string;
    memberIds: string[];
  }): Promise<Conversation> {
    const res = await apiFetch<{ conversation: Conversation }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.conversation;
  },

  async addConversationMember(conversationId: string, userId: string): Promise<Conversation> {
    const res = await apiFetch<{ conversation: Conversation }>(
      `/api/conversations/${conversationId}/members`,
      {
        method: 'POST',
        body: JSON.stringify({ userId }),
      },
    );
    return res.conversation;
  },

  async getMessages(
    conversationId: string,
    params: { beforeSeq?: number; afterSeq?: number; limit?: number } = {},
  ): Promise<PaginatedMessagesResponse> {
    const qs = new URLSearchParams();
    if (params.beforeSeq !== undefined) qs.set('beforeSeq', String(params.beforeSeq));
    if (params.afterSeq !== undefined) qs.set('afterSeq', String(params.afterSeq));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const query = qs.toString();
    return apiFetch<PaginatedMessagesResponse>(
      `/api/conversations/${conversationId}/messages${query ? `?${query}` : ''}`,
    );
  },

  async sendMessageHttp(
    conversationId: string,
    payload: { clientMessageId: string; content: string; attachments: Attachment[] },
  ): Promise<{ message: Message; deduplicated: boolean }> {
    return apiFetch(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async markRead(conversationId: string): Promise<{ ok: boolean; latestSeq: number }> {
    return apiFetch(`/api/conversations/${conversationId}/read`, { method: 'POST' });
  },

  async uploadAttachment(file: File): Promise<Attachment> {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch<{ attachment: Attachment }>('/api/uploads', {
      method: 'POST',
      body: form,
    });
    return res.attachment;
  },

  async summarizeConversation(conversationId: string): Promise<AiSummaryResult> {
    return apiFetch<AiSummaryResult>('/api/ai/summarize', {
      method: 'POST',
      body: JSON.stringify({ conversationId }),
    });
  },

  async getSmartReplies(conversationId: string): Promise<string[]> {
    const res = await apiFetch<{ suggestions: string[] }>('/api/ai/smart-reply', {
      method: 'POST',
      body: JSON.stringify({ conversationId }),
    });
    return res.suggestions;
  },

  async getObservabilityMetrics(): Promise<ObservabilitySnapshot> {
    return apiFetch<ObservabilitySnapshot>('/api/observability/metrics');
  },
};
