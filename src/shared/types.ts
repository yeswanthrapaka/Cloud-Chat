export type UserRole = 'admin' | 'moderator' | 'member';

export type ConversationType = 'direct' | 'group';

export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  title: string;
  avatarUrl: string | null;
  online: boolean;
  lastSeenAt: string;
  createdAt: string;
}

export interface Attachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  storageProvider: 'local' | 'gcs';
}

export interface Message {
  id: string;
  clientMessageId: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  senderAvatarUrl: string | null;
  seq: number;
  content: string;
  attachments: Attachment[];
  status: MessageStatus;
  createdAt: string;
  deliveredAt?: string | null;
}

export interface Conversation {
  id: string;
  type: ConversationType;
  name: string;
  topic: string;
  createdBy: string;
  memberIds: string[];
  members: PublicUser[];
  lastMessage: Message | null;
  lastSeq: number;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedMessagesResponse {
  messages: Message[];
  nextCursor: number | null;
  hasMore: boolean;
  latestSeq: number;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface ObservabilitySnapshot {
  instanceId: string;
  uptimeSeconds: number;
  database: {
    driver: 'mongodb' | 'sqlite';
    healthy: boolean;
    pingMs: number;
  };
  redis: {
    mode: 'redis-cluster' | 'in-process-pubsub';
    healthy: boolean;
    cacheHits: number;
    cacheMisses: number;
    hitRatePercent: number;
  };
  sockets: {
    activeConnections: number;
    onlineUsers: number;
    totalEventsProcessed: number;
    rateLimitRejections: number;
  };
  latencyMs: {
    sampleCount: number;
    p50: number;
    p95: number;
    p99: number;
    avg: number;
  };
  errors: {
    totalApiErrors: number;
    lastErrorAt: string | null;
  };
  recentLogs: LogEntry[];
  cloudMonitoringEnabled: boolean;
}

export interface AiSummaryResult {
  summary: string;
  actionItems: string[];
  participantsCount: number;
  messageCount: number;
  model: string;
}

export interface WebRtcSignalPayload {
  conversationId: string;
  fromUserId: string;
  fromUserName: string;
  targetUserId?: string;
  type: 'offer' | 'answer' | 'ice' | 'hangup' | 'call-invite';
  sdp?: string;
  candidate?: {
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
  };
}
