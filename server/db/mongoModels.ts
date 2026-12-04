import mongoose, { Schema } from 'mongoose';

const UserSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, index: true },
    passwordHash: { type: String, default: null },
    role: { type: String, enum: ['admin', 'moderator', 'member'], default: 'member' },
    title: { type: String, default: 'Software Engineer' },
    avatarUrl: { type: String, default: null },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

const ConversationSchema = new Schema(
  {
    _id: { type: String, required: true },
    type: { type: String, enum: ['direct', 'group'], required: true },
    name: { type: String, required: true },
    topic: { type: String, default: '' },
    createdBy: { type: String, required: true },
    memberIds: { type: [String], required: true, index: true },
    lastSeq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

ConversationSchema.index({ memberIds: 1, updatedAt: -1 });

const AttachmentSchema = new Schema(
  {
    id: { type: String, required: true },
    filename: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    url: { type: String, required: true },
    storageProvider: { type: String, enum: ['local', 'gcs'], default: 'local' },
  },
  { _id: false },
);

const MessageSchema = new Schema(
  {
    _id: { type: String, required: true },
    clientMessageId: { type: String, required: true },
    conversationId: { type: String, required: true },
    senderId: { type: String, required: true },
    seq: { type: Number, required: true },
    content: { type: String, default: '' },
    attachments: { type: [AttachmentSchema], default: [] },
    status: {
      type: String,
      enum: ['pending', 'sent', 'delivered', 'read', 'failed'],
      default: 'sent',
    },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true },
);

MessageSchema.index({ conversationId: 1, seq: -1 });
MessageSchema.index({ conversationId: 1, clientMessageId: 1 }, { unique: true });

export const MongoUserModel =
  mongoose.models.User || mongoose.model('User', UserSchema);
export const MongoConversationModel =
  mongoose.models.Conversation || mongoose.model('Conversation', ConversationSchema);
export const MongoMessageModel =
  mongoose.models.Message || mongoose.model('Message', MessageSchema);
