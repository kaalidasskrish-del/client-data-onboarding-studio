import mongoose from 'mongoose';
import { ROLES, DEPARTMENTS } from './rbac.js';

const { Schema } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true, index: true });

export const WorkspaceSchema = new Schema({
  name: { type: String, required: true, trim: true },
  pinnedDecisions: [{ text: String, by: ref('User'), role: String, department: String, at: { type: Date, default: Date.now } }],
  settings: { requireApproval: { type: Boolean, default: true }, allowLlmMapping: { type: Boolean, default: true } },
}, { timestamps: true });

export const UserSchema = new Schema({
  workspaceId: ref('Workspace'),
  name: { type: String, trim: true, default: '' },
  email: { type: String, required: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, required: true },
  department: { type: String, enum: DEPARTMENTS, required: true },
  status: { type: String, enum: ['active', 'invited', 'disabled'], default: 'active' },
}, { timestamps: true });
UserSchema.index({ workspaceId: 1, email: 1 }, { unique: true });

export const InviteSchema = new Schema({
  workspaceId: ref('Workspace'),
  email: { type: String, required: true, lowercase: true, trim: true },
  role: { type: String, enum: ROLES, required: true },
  department: { type: String, enum: DEPARTMENTS, required: true },
  tokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  usedAt: Date,
  createdBy: ref('User'),
}, { timestamps: true });

export const ImportJobSchema = new Schema({
  workspaceId: ref('Workspace'),
  fileName: String,
  department: { type: String, enum: DEPARTMENTS, required: true },
  headers: [String],
  rows: { type: [[String]], default: [] },
  mapping: { type: Map, of: String, default: {} },
  mappingSource: String,
  status: { type: String, enum: ['draft', 'pending_approval', 'approved', 'rejected', 'completed'], default: 'draft', index: true },
  operatorId: ref('User'),
  approverId: { type: Schema.Types.ObjectId, ref: 'User' },
  reviewNote: String,
  checksum: String,
  counts: { total: Number, accepted: Number, rejected: Number, duplicates: Number },
  rejectedRows: [{ rowNumber: Number, raw: Schema.Types.Mixed, reasons: [String] }],
  versions: [{ what: String, by: ref('User'), at: { type: Date, default: Date.now } }],
}, { timestamps: true });

export const CustomerSchema = new Schema({
  workspaceId: ref('Workspace'),
  importId: ref('ImportJob'),
  name: String, email: { type: String, lowercase: true, trim: true }, phone: String, company: String, joinDate: Date,
}, { timestamps: true });
CustomerSchema.index({ workspaceId: 1, email: 1 }, { unique: true });

export const AuditLogSchema = new Schema({
  workspaceId: ref('Workspace'),
  actorId: { type: Schema.Types.ObjectId, ref: 'User' },
  actorEmail: String, role: String, department: String,
  action: { type: String, required: true }, detail: String, importId: { type: Schema.Types.ObjectId, ref: 'ImportJob' },
}, { timestamps: true });

export const ChatMessageSchema = new Schema({
  workspaceId: ref('Workspace'), importId: { type: Schema.Types.ObjectId, ref: 'ImportJob' },
  fromId: ref('User'), fromEmail: String, role: String, department: String,
  text: { type: String, required: true, maxlength: 2000 },
}, { timestamps: true });

export const InternalMailSchema = new Schema({
  workspaceId: ref('Workspace'),
  fromId: ref('User'), fromEmail: String, role: String, department: String,
  toUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  toRole: { type: String, enum: ROLES },
  subject: { type: String, required: true, maxlength: 200 },
  body: { type: String, required: true, maxlength: 5000 },
  readBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
}, { timestamps: true });

export const CommentSchema = new Schema({
  workspaceId: ref('Workspace'), importId: { type: Schema.Types.ObjectId, ref: 'ImportJob' },
  targetType: { type: String, enum: ['mapping', 'field', 'rejected-row'], required: true },
  targetRef: String,
  fromId: ref('User'), fromEmail: String, role: String, department: String,
  text: { type: String, required: true, maxlength: 2000 },
}, { timestamps: true });

// Singleton claim for the one-time first-Admin bootstrap. The fixed _id makes
// claiming atomic across serverless instances: only one request can create it.
export const BootstrapStateSchema = new Schema({
  _id: { type: String, required: true },
  claimedAt: { type: Date, default: Date.now },
});

export function getModels() {
  const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
  return {
    Workspace: m('Workspace', WorkspaceSchema), User: m('User', UserSchema), Invite: m('Invite', InviteSchema),
    BootstrapState: m('BootstrapState', BootstrapStateSchema),
    ImportJob: m('ImportJob', ImportJobSchema), Customer: m('Customer', CustomerSchema),
    AuditLog: m('AuditLog', AuditLogSchema), ChatMessage: m('ChatMessage', ChatMessageSchema),
    InternalMail: m('InternalMail', InternalMailSchema), Comment: m('Comment', CommentSchema),
  };
}
