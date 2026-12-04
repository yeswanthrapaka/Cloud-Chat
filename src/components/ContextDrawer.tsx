import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  Sparkles,
  UserPlus,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type {
  AiSummaryResult,
  Conversation,
  PublicUser,
  WebRtcSignalPayload,
} from '../shared/types';
import { api } from '../services/api';
import type { CloudChatSocketManager } from '../services/socket';
import type { DrawerMode } from './ChatThread';
import { Avatar, Button } from './ui/Primitives';

export function ContextDrawer({
  mode,
  conversation,
  allUsers,
  currentUser,
  socketManager,
  incomingSignal,
  onClearIncomingSignal,
  onConversationUpdated,
  onClose,
}: {
  mode: Exclude<DrawerMode, null>;
  conversation: Conversation;
  allUsers: PublicUser[];
  currentUser: PublicUser;
  socketManager: CloudChatSocketManager;
  incomingSignal: WebRtcSignalPayload | null;
  onClearIncomingSignal: () => void;
  onConversationUpdated: (conv: Conversation) => void;
  onClose: () => void;
}) {
  const [selectedAddUserId, setSelectedAddUserId] = useState('');
  const [addingMember, setAddingMember] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);

  // AI Summary State
  const [aiResult, setAiResult] = useState<AiSummaryResult | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // WebRTC State
  const [callActive, setCallActive] = useState(false);
  const [callStatus, setCallStatus] = useState('Idle');
  const [micMuted, setMicMuted] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [webrtcError, setWebrtcError] = useState<string | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setAiResult(null);
    setAiError(null);
    setMemberError(null);
  }, [conversation.id]);

  // Clean up WebRTC on unmount
  useEffect(() => {
    return () => {
      cleanupMedia();
    };
  }, []);

  // Handle incoming WebRTC signaling events
  useEffect(() => {
    if (!incomingSignal || incomingSignal.conversationId !== conversation.id) return;
    if (incomingSignal.fromUserId === currentUser.id) return;

    const handleSignal = async () => {
      try {
        if (incomingSignal.type === 'hangup') {
          cleanupMedia();
          setCallActive(false);
          setCallStatus('Call ended by peer');
          onClearIncomingSignal();
          return;
        }

        if (incomingSignal.type === 'offer' && incomingSignal.sdp) {
          const pc = await ensurePeerConnection();
          await pc.setRemoteDescription({ type: 'offer', sdp: incomingSignal.sdp });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socketManager.emitWebRtcSignal({
            conversationId: conversation.id,
            type: 'answer',
            sdp: answer.sdp ?? '',
          });
          setCallActive(true);
          setCallStatus(`Connected with ${incomingSignal.fromUserName}`);
        } else if (incomingSignal.type === 'answer' && incomingSignal.sdp && pcRef.current) {
          await pcRef.current.setRemoteDescription({ type: 'answer', sdp: incomingSignal.sdp });
          setCallStatus(`Connected with ${incomingSignal.fromUserName}`);
        } else if (incomingSignal.type === 'ice' && incomingSignal.candidate && pcRef.current) {
          await pcRef.current.addIceCandidate(incomingSignal.candidate);
        }
      } catch (err) {
        setWebrtcError(err instanceof Error ? err.message : 'WebRTC signaling error');
      } finally {
        onClearIncomingSignal();
      }
    };

    void handleSignal();
  }, [incomingSignal, conversation.id, currentUser.id]);

  const cleanupMedia = () => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
  };

  const ensurePeerConnection = async (): Promise<RTCPeerConnection> => {
    if (pcRef.current) return pcRef.current;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    pcRef.current = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socketManager.emitWebRtcSignal({
          conversationId: conversation.id,
          type: 'ice',
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pc.ontrack = (event) => {
      if (remoteVideoRef.current && event.streams[0]) {
        remoteVideoRef.current.srcObject = event.streams[0];
      }
    };

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        localStreamRef.current = stream;
        if (localVideoRef.current) localVideoRef.current.srcObject = stream;
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      } catch {
        // Fallback to audio-only or data-channel negotiation when camera/mic hardware is absent
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          localStreamRef.current = audioStream;
          audioStream.getTracks().forEach((track) => pc.addTrack(track, audioStream));
          setVideoEnabled(false);
        } catch {
          pc.createDataChannel('cloudchat-call-control');
          setVideoEnabled(false);
          setWebrtcError('No camera or microphone detected; signaling session running in audio-muted mode.');
        }
      }
    }

    return pc;
  };

  const startCall = async () => {
    setWebrtcError(null);
    setCallStatus('Negotiating WebRTC offer...');
    setCallActive(true);
    try {
      const pc = await ensurePeerConnection();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socketManager.emitWebRtcSignal({
        conversationId: conversation.id,
        type: 'offer',
        sdp: offer.sdp ?? '',
      });
      setCallStatus('Calling channel participants...');
    } catch (err) {
      setWebrtcError(err instanceof Error ? err.message : 'Unable to start call');
      setCallActive(false);
      setCallStatus('Idle');
    }
  };

  const endCall = () => {
    socketManager.emitWebRtcSignal({
      conversationId: conversation.id,
      type: 'hangup',
    });
    cleanupMedia();
    setCallActive(false);
    setCallStatus('Idle');
  };

  const toggleMic = () => {
    const next = !micMuted;
    setMicMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
  };

  const toggleVideo = () => {
    const next = !videoEnabled;
    setVideoEnabled(next);
    localStreamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = next;
    });
  };

  const nonMembers = allUsers.filter((u) => !conversation.memberIds.includes(u.id));

  const handleAddMember = async () => {
    if (!selectedAddUserId) return;
    setAddingMember(true);
    setMemberError(null);
    try {
      const updated = await api.addConversationMember(conversation.id, selectedAddUserId);
      onConversationUpdated(updated);
      setSelectedAddUserId('');
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Could not add member');
    } finally {
      setAddingMember(false);
    }
  };

  const handleSummarize = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await api.summarizeConversation(conversation.id);
      setAiResult(res);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Summarization failed');
    } finally {
      setAiLoading(false);
    }
  };

  const titles: Record<Exclude<DrawerMode, null>, string> = {
    members: 'Channel Members',
    ai: 'AI Thread Summary',
    call: 'Voice & Video Call',
  };

  return (
    <aside
      aria-label={titles[mode]}
      className="w-full sm:w-84 shrink-0 h-full border-l border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-col"
    >
      <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          {titles[mode]}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close contextual panel"
          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {mode === 'members' && (
          <>
            {conversation.type === 'group' && nonMembers.length > 0 && (
              <div className="space-y-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                <label
                  htmlFor="add-member-select"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Invite workspace member
                </label>
                <div className="flex items-center gap-2">
                  <select
                    id="add-member-select"
                    value={selectedAddUserId}
                    onChange={(e) => setSelectedAddUserId(e.target.value)}
                    className="flex-1 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="">Select user...</option>
                    {nonMembers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    onClick={handleAddMember}
                    disabled={!selectedAddUserId || addingMember}
                    aria-label="Add member to channel"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                  </Button>
                </div>
                {memberError && (
                  <p className="text-xs text-red-600 dark:text-red-400">{memberError}</p>
                )}
              </div>
            )}

            <div className="space-y-2.5">
              {conversation.members.map((member) => (
                <div
                  key={member.id}
                  className="flex items-center justify-between gap-2.5 py-1"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar
                      name={member.name}
                      src={member.avatarUrl}
                      online={member.online}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {member.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate capitalize">
                        {member.role} · {member.online ? 'Online' : 'Offline'}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {mode === 'ai' && (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Generate an executive summary and action items from the recent messages in{' '}
              <span className="font-medium text-slate-900 dark:text-slate-100">
                #{conversation.name}
              </span>
              .
            </p>

            <Button onClick={handleSummarize} disabled={aiLoading} className="w-full">
              {aiLoading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Analyzing thread...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Summarize Conversation</span>
                </>
              )}
            </Button>

            {aiError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-700 dark:text-red-300"
              >
                {aiError}
              </div>
            )}

            {aiResult && (
              <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {aiResult.messageCount} messages · {aiResult.participantsCount} participants ·{' '}
                  {aiResult.model}
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1.5">
                    Summary
                  </h3>
                  <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                    {aiResult.summary}
                  </p>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1.5">
                    Action Items
                  </h3>
                  {aiResult.actionItems.length === 0 ? (
                    <p className="text-xs text-slate-500">No explicit action items detected.</p>
                  ) : (
                    <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-4">
                      {aiResult.actionItems.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {mode === 'call' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 aspect-video relative overflow-hidden flex items-center justify-center">
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className="w-full h-full object-cover"
              />
              {!callActive && (
                <span className="text-xs text-slate-400">Ready for WebRTC session</span>
              )}
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="w-24 h-16 rounded-md border border-white/20 object-cover absolute bottom-2 right-2 bg-slate-900"
              />
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center justify-between">
              <span>Status</span>
              <span className="font-mono text-slate-900 dark:text-slate-100">{callStatus}</span>
            </div>

            {webrtcError && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                {webrtcError}
              </div>
            )}

            <div className="flex items-center gap-2">
              {!callActive ? (
                <Button onClick={startCall} className="flex-1">
                  <PhoneCall className="w-4 h-4" />
                  <span>Start Call</span>
                </Button>
              ) : (
                <>
                  <Button
                    variant="secondary"
                    onClick={toggleMic}
                    aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={toggleVideo}
                    aria-label={videoEnabled ? 'Disable video' : 'Enable video'}
                  >
                    {videoEnabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                  </Button>
                  <Button variant="danger" onClick={endCall} className="flex-1">
                    <PhoneOff className="w-4 h-4" />
                    <span>Hang Up</span>
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
