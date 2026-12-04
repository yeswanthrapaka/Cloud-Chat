import { io, type Socket } from 'socket.io-client';
import type { Attachment, Message, WebRtcSignalPayload } from '../shared/types';
import { getMemoryAccessToken } from './api';

export interface OutboxMessagePayload {
  conversationId: string;
  clientMessageId: string;
  content: string;
  attachments: Attachment[];
}

export class CloudChatSocketManager {
  private socket: Socket | null = null;
  private readonly outbox: Array<{
    payload: OutboxMessagePayload;
    resolve: (res: { ok: boolean; message?: Message; error?: string }) => void;
  }> = [];

  connect(): Socket {
    if (this.socket) {
      return this.socket;
    }

    const token = getMemoryAccessToken();
    this.socket = io({
      auth: token ? { token } : undefined,
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 600,
      reconnectionDelayMax: 5000,
      transports: ['websocket', 'polling'],
    });

    this.socket.on('connect', () => {
      void this.flushOutbox();
    });

    return this.socket;
  }

  getInstance(): Socket | null {
    return this.socket;
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.outbox.length = 0;
  }

  async sendMessageReliable(
    payload: OutboxMessagePayload,
  ): Promise<{ ok: boolean; message?: Message; error?: string }> {
    if (!this.socket || !this.socket.connected) {
      return new Promise((resolve) => {
        this.outbox.push({ payload, resolve });
      });
    }

    return new Promise((resolve) => {
      this.socket!.timeout(6000).emit(
        'message:send',
        payload,
        (
          err: Error | null,
          res?: { ok: boolean; message?: Message; error?: string },
        ) => {
          if (err || !res) {
            resolve({ ok: false, error: err?.message ?? 'Ack timeout' });
            return;
          }
          resolve(res);
        },
      );
    });
  }

  async syncConversation(
    conversationId: string,
    afterSeq: number,
  ): Promise<{ ok: boolean; messages?: Message[]; latestSeq?: number }> {
    if (!this.socket || !this.socket.connected) {
      return { ok: false };
    }
    return new Promise((resolve) => {
      this.socket!.timeout(5000).emit(
        'conversation:sync',
        { conversationId, afterSeq },
        (
          err: Error | null,
          res?: { ok: boolean; messages?: Message[]; latestSeq?: number },
        ) => {
          if (err || !res) {
            resolve({ ok: false });
            return;
          }
          resolve(res);
        },
      );
    });
  }

  joinConversation(conversationId: string): void {
    this.socket?.emit('conversation:join', { conversationId });
  }

  emitTyping(conversationId: string, isTyping: boolean): void {
    if (!this.socket?.connected) return;
    this.socket.emit(isTyping ? 'typing:start' : 'typing:stop', { conversationId });
  }

  emitDelivered(conversationId: string, messageId: string): void {
    if (!this.socket?.connected) return;
    this.socket.emit('message:delivered', { conversationId, messageId });
  }

  emitWebRtcSignal(payload: Omit<WebRtcSignalPayload, 'fromUserId' | 'fromUserName'>): void {
    if (!this.socket?.connected) return;
    this.socket.emit('webrtc:signal', payload);
  }

  private async flushOutbox(): Promise<void> {
    if (!this.socket?.connected || this.outbox.length === 0) return;
    const pending = this.outbox.splice(0, this.outbox.length);
    for (const item of pending) {
      const res = await this.sendMessageReliable(item.payload);
      item.resolve(res);
    }
  }
}
