'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Users, Copy, Mic, MicOff, Send, PhoneOff, Loader2, LogIn, Plus, VolumeX, MessageSquare, X, ExternalLink, Trophy, Briefcase, MapPin, Flame } from 'lucide-react';
import LiveChatDrawer from '@/components/LiveChatDrawer';

// Live group discussion room with REAL friends:
// create a room -> share the code -> everyone joins -> P2P voice mesh + chat.
// Signaling is relayed through /api/gd-room with polling (no websocket server).

const POLL_MS = 1200;
const MAX_PARTICIPANTS = 8;

interface ChatMsg { id: string; name: string; text: string; at: string; }
interface Participant { id: string; name: string; micOn: boolean; isMe: boolean; avatar?: string; username?: string; }
interface PublicProfile {
  id: string; name: string; username: string; avatar: string; targetRole: string;
  linkedin: string; github: string; continent: string; xp: number; streak: number;
  memberSince: string; isMe: boolean;
}
interface ProfileStats { level: number; nextLevelXp: number; progress: number; badges: string[]; }
interface RoomState {
  code: string; status: string; isHost: boolean; topic: string | null;
  participants: Participant[]; messages: ChatMsg[];
}

export default function GDRoom() {
  const [view, setView] = useState<'lobby' | 'room'>('lobby');
  const [topic, setTopic] = useState('Should internships be mandatory for final-year students?');
  const [joinCode, setJoinCode] = useState('');
  const [room, setRoom] = useState<RoomState | null>(null);
  const [muted, setMuted] = useState(false);
  const [connectedPeers, setConnectedPeers] = useState<string[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<Participant | null>(null); // profile modal target
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [profileStats, setProfileStats] = useState<ProfileStats | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const codeRef = useRef('');
  const pollRef = useRef<any>(null);
  const sinceSignalRef = useRef(0);
  const sinceMsgRef = useRef(0);
  const localStreamRef = useRef<MediaStream | null>(null);
  const micTrackRef = useRef<MediaStreamTrack | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const chatEndRef = useRef<HTMLDivElement>(null);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/gd-room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Request failed');
    return d;
  };

  // ---------- Mesh WebRTC ----------
  const sendSignal = async (to: string, kind: string, payload: any) => {
    try {
      await post({ action: 'signal', code: codeRef.current, to, kind, payload });
    } catch { }
  };

  const createPeer = useCallback(async (peerId: string, makeOffer: boolean) => {
    if (peersRef.current.has(peerId)) return peersRef.current.get(peerId)!;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }],
    });
    peersRef.current.set(peerId, pc);

    // Share my mic
    if (!localStreamRef.current) {
      localStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    localStreamRef.current.getTracks().forEach((t) => pc.addTrack(t, localStreamRef.current!));
    micTrackRef.current = localStreamRef.current.getAudioTracks()[0] ?? null;
    if (micTrackRef.current) micTrackRef.current.enabled = !muted;

    // Play their audio
    pc.ontrack = (ev) => {
      let el = audioElsRef.current.get(peerId);
      if (!el) {
        el = document.createElement('audio');
        el.autoplay = true;
        document.body.appendChild(el);
        audioElsRef.current.set(peerId, el);
      }
      el.srcObject = ev.streams[0];
      el.play().catch(() => { });
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) sendSignal(peerId, 'ice', ev.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setConnectedPeers((prev) => (prev.includes(peerId) ? prev : [...prev, peerId]));
      }
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        setConnectedPeers((prev) => prev.filter((p) => p !== peerId));
      }
    };

    if (makeOffer) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(peerId, 'offer', { type: offer.type, sdp: offer.sdp });
    }
    return pc;
  }, [muted]);

  const handleSignals = useCallback(async (signals: any[]) => {
    for (const s of signals) {
      const from = s.by;
      try {
        if (s.kind === 'offer') {
          const pc = await createPeer(from, false);
          await pc.setRemoteDescription(new RTCSessionDescription(s.payload));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await sendSignal(from, 'answer', { type: answer.type, sdp: answer.sdp });
        } else if (s.kind === 'answer') {
          const pc = peersRef.current.get(from);
          if (pc && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(s.payload));
          }
        } else if (s.kind === 'ice' && s.payload) {
          const pc = peersRef.current.get(from);
          if (pc) { try { await pc.addIceCandidate(new RTCIceCandidate(s.payload)); } catch { } }
        } else if (s.kind === 'hangup') {
          // peer left — tear down their leg
          const pc = peersRef.current.get(from);
          try { pc?.close(); } catch { }
          peersRef.current.delete(from);
          const el = audioElsRef.current.get(from);
          if (el) { el.srcObject = null; el.remove(); audioElsRef.current.delete(from); }
          setConnectedPeers((prev) => prev.filter((p) => p !== from));
        }
      } catch { /* transient SDP/ICE races are safe to ignore */ }
    }
  }, [createPeer]);

  // ---------- Polling ----------
  const startPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/gd-room?code=${codeRef.current}&sinceSignal=${sinceSignalRef.current}&sinceMsg=${sinceMsgRef.current}`,
          { cache: 'no-store' },
        );
        if (!res.ok) return;
        const d = await res.json();
        const r = d.room;
        if (!r) return;
        setRoom(r);
        sinceSignalRef.current = r.signalCount ?? sinceSignalRef.current;
        if (r.signals?.length) await handleSignals(r.signals);

        // Mesh rule: connect to everyone who joined BEFORE me.
        // Each participant offers to participants earlier in the list.
        if (r.participants?.length) {
          const myIdx = r.participants.findIndex((p: Participant) => p.isMe);
          for (let i = 0; i < myIdx; i++) {
            const p = r.participants[i];
            if (!peersRef.current.has(p.id)) await createPeer(p.id, true);
          }
          // Tear down legs for people who left
          for (const pid of [...peersRef.current.keys()]) {
            if (!r.participants.some((p: Participant) => p.id === pid)) {
              try { peersRef.current.get(pid)?.close(); } catch { }
              peersRef.current.delete(pid);
              audioElsRef.current.get(pid)?.remove();
              audioElsRef.current.delete(pid);
              setConnectedPeers((prev) => prev.filter((x) => x !== pid));
            }
          }
        }
      } catch { }
    }, POLL_MS);
  }, [handleSignals, createPeer]);

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [room?.messages?.length]);

  // ---------- Profile viewing ----------
  const openProfile = async (p: Participant) => {
    setViewing(p);
    setProfile(null);
    setProfileStats(null);
    setProfileLoading(true);
    try {
      const res = await fetch(`/api/profile/view/${p.id}`, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Could not load profile');
      setProfile(d.profile);
      setProfileStats(d.stats ?? null);
    } catch { setProfile(null); }
    finally { setProfileLoading(false); }
  };

  const teardown = () => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    peersRef.current.forEach((pc) => { try { pc.close(); } catch { } });
    peersRef.current.clear();
    audioElsRef.current.forEach((el) => { el.srcObject = null; el.remove(); });
    audioElsRef.current.clear();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    sinceSignalRef.current = 0;
    sinceMsgRef.current = 0;
  };

  const createRoom = async () => {
    setErr(''); setBusy(true);
    try {
      const d = await post({ action: 'create', topic });
      codeRef.current = d.code;
      setJoinCode(d.code);
      startPolling();
      setView('room');
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const joinRoom = async () => {
    setErr(''); setBusy(true);
    try {
      await post({ action: 'join', code: joinCode.trim().toUpperCase() });
      codeRef.current = joinCode.trim().toUpperCase();
      startPolling();
      setView('room');
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const leaveRoom = async () => {
    const code = codeRef.current;
    // Tear down mic, WebRTC mesh, audio elements, and polling IMMEDIATELY
    teardown();
    setConnectedPeers([]);
    setMuted(false);
    setRoom(null);
    setView('lobby');
    codeRef.current = '';
    if (code) {
      try { await post({ action: 'leave', code }); } catch { }
    }
  };

  const toggleMute = () => {
    const track = micTrackRef.current;
    if (track) {
      track.enabled = !track.enabled;
      setMuted(!track.enabled);
      post({ action: 'mic', code: codeRef.current, micOn: track.enabled }).catch(() => { });
    }
  };

  const sendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    setChatInput('');
    try { await post({ action: 'chat', code: codeRef.current, text }); } catch { }
  };

  useEffect(() => () => teardown(), []);

  const liveChatContext = `Room Code: ${codeRef.current || 'lobby'}\nTopic: ${room?.topic || topic}\nParticipants: ${(room?.participants ?? []).map((p) => p.name).join(', ') || 'Setting up'}\nRecent Room Chat:\n${(room?.messages ?? []).slice(-8).map((m) => `${m.name}: ${m.text}`).join('\n')}`;

  // ---------- Lobby ----------
  if (view === 'lobby') {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="max-w-xl w-full glass rounded-2xl p-8 shadow-2xl relative z-10 animate-fade-up">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-fuchsia-500/10 text-fuchsia-400 rounded-xl ring-1 ring-fuchsia-500/30">
              <Users className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gradient">Live GD Room with Friends</h1>
              <p className="text-xs text-slate-400">Real voices, real room — create one and share the code.</p>
            </div>
          </div>

          <label className="text-xs font-medium text-slate-300 block mb-1.5">Discussion Topic</label>
          <textarea
            rows={2}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-sm text-slate-200 focus:outline-none focus:border-fuchsia-500 mb-5"
          />

          <button
            onClick={createRoom}
            disabled={busy}
            className="w-full bg-gradient-to-r from-fuchsia-600 to-violet-600 hover:from-fuchsia-500 hover:to-violet-500 text-white font-semibold py-3 rounded-xl transition shadow-lg shadow-fuchsia-500/30 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create Room
          </button>

          <div className="flex items-center gap-3 my-6">
            <div className="h-px bg-slate-800 flex-1" />
            <span className="text-[11px] text-slate-500 uppercase tracking-wider">or join</span>
            <div className="h-px bg-slate-800 flex-1" />
          </div>

          <form onSubmit={(e) => { e.preventDefault(); joinRoom(); }} className="flex gap-2">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="ROOM CODE"
              maxLength={8}
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm font-mono tracking-widest text-slate-200 uppercase focus:outline-none focus:border-fuchsia-500"
            />
            <button type="submit" disabled={busy || !joinCode.trim()}
              className="bg-fuchsia-500/15 border border-fuchsia-500/40 text-fuchsia-300 font-semibold px-5 rounded-xl hover:bg-fuchsia-500/25 transition flex items-center gap-2 disabled:opacity-40">
              <LogIn className="w-4 h-4" /> Join
            </button>
          </form>
          {err && <p className="text-xs text-rose-400 mt-3">{err}</p>}
          <p className="text-[10px] text-slate-500 mt-4">
            Up to {MAX_PARTICIPANTS} participants · peer-to-peer voice · text chat built in.
          </p>
        </div>
        <LiveChatDrawer mode="gd-room" context={liveChatContext} />
      </div>
    );
  }

  // ---------- Room ----------
  const participants = room?.participants ?? [];
  const messages = room?.messages ?? [];
  const myName = participants.find((p) => p.isMe)?.name;

  return (
    <div className="min-h-screen aurora text-slate-100 p-6 md:p-8 relative">
      <div className="relative z-10 flex items-center justify-between mb-6 pb-4 border-b border-slate-900 flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <div>
            <span className="text-xs font-semibold text-fuchsia-400 uppercase tracking-wider">Live Friends GD</span>
            <h1 className="text-xl font-bold text-gradient">{room?.topic || 'Group Discussion'}</h1>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigator.clipboard?.writeText(codeRef.current).catch(() => { })}
            className="flex items-center gap-2 glass px-4 py-2 rounded-xl text-xs text-slate-300 hover:bg-slate-800/60 transition"
            title="Copy room code to share"
          >
            <Copy className="w-3.5 h-3.5 text-fuchsia-400" />
            <span className="font-mono tracking-widest font-bold text-white">{codeRef.current}</span>
          </button>
          <button
            onClick={toggleMute}
            className={`flex items-center gap-2 text-xs px-3 py-2 rounded-xl border transition ${muted ? 'bg-amber-500/15 border-amber-500/40 text-amber-400' : 'glass text-slate-300 hover:bg-slate-800/60'}`}
            title={muted ? 'Unmute my mic' : 'Mute my mic'}
          >
            {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            {muted ? 'Muted' : 'Mic On'}
          </button>
          <button
            onClick={leaveRoom}
            className="flex items-center gap-2 text-xs bg-rose-500/15 border border-rose-500/40 text-rose-400 px-3 py-2 rounded-xl hover:bg-rose-500/25 transition"
          >
            <PhoneOff className="w-4 h-4" /> Leave
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Participants / voice grid */}
        <div className="lg:col-span-2 space-y-6">
          <div className="glass card-glow rounded-2xl p-6 animate-fade-up">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Users className="w-4 h-4 text-fuchsia-400" /> In the Room ({participants.length})
              </h3>
              <span className="text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">
                {connectedPeers.length > 0 ? 'Voice connected' : 'Waiting for voice…'}
              </span>
            </div>
            {participants.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">Share the room code with friends — it appears here when they join.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {participants.map((p) => {
                  const connected = p.isMe || connectedPeers.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      onClick={() => openProfile(p)}
                      title={`View ${p.name}'s profile`}
                      className={`relative rounded-xl border ${connected ? 'border-emerald-500/40' : 'border-slate-800'} bg-slate-950/60 p-4 flex flex-col items-center text-center hover:border-fuchsia-500/50 hover:bg-slate-900/60 transition cursor-pointer`}
                    >
                      {p.avatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.avatar}
                          alt={p.name}
                          className="w-14 h-14 rounded-full object-cover ring-2 ring-fuchsia-500/30 shadow-lg"
                        />
                      ) : (
                        <div className={`w-14 h-14 rounded-full bg-gradient-to-br ${p.isMe ? 'from-orange-500 to-rose-600' : 'from-fuchsia-500 to-violet-600'} flex items-center justify-center font-bold text-white text-lg shadow-lg`}>
                          {p.name.charAt(0).toUpperCase()}
                        </div>
                      )}
                      {connected && <span className="absolute -inset-1 rounded-xl border-2 border-emerald-400/40 animate-ping pointer-events-none" />}
                      <span className="mt-2 text-xs font-semibold text-slate-200 truncate max-w-full">{p.name}{p.isMe ? ' (you)' : ''}</span>
                      {p.username && <span className="text-[9px] text-emerald-400">@{p.username}</span>}
                      <span className="mt-1 flex items-center gap-1 text-[10px]">
                        {p.micOn ? (
                          <span className="text-emerald-400 flex items-center gap-1"><Mic className="w-3 h-3" /> live</span>
                        ) : (
                          <span className="text-amber-400 flex items-center gap-1"><VolumeX className="w-3 h-3" /> muted</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Chat */}
        <div className="glass rounded-2xl p-5 flex flex-col h-[520px]">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2 pb-3 border-b border-slate-800 mb-3">
            <MessageSquare className="w-4 h-4 text-fuchsia-400" /> Room Chat
          </h3>
          <div className="flex-1 overflow-y-auto space-y-2 pr-1">
            {messages.map((m, i) => (
              <div key={i} className="text-xs animate-fade-up">
                <span className={`font-semibold ${m.name === myName ? 'text-orange-400' : 'text-fuchsia-400'}`}>
                  {m.name}
                </span>
                <span className="text-slate-500 ml-2 text-[9px]">{new Date(m.at).toLocaleTimeString()}</span>
                <p className="text-slate-300 leading-relaxed">{m.text}</p>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
          <form onSubmit={sendChat} className="flex gap-2 pt-3 border-t border-slate-800 mt-3">
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Type to the room…"
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-fuchsia-500"
            />
            <button type="submit" className="p-2.5 rounded-xl bg-fuchsia-500/15 border border-fuchsia-500/40 text-fuchsia-300 hover:bg-fuchsia-500/25 transition">
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>

      {/* ---------- Profile viewer modal ---------- */}
      {viewing && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-6 animate-fade-up"
          onClick={() => setViewing(null)}
        >
          <div
            className="max-w-md w-full glass rounded-2xl p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-4">
                {profile?.avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={profile.avatar} alt={profile.name} className="w-16 h-16 rounded-full object-cover ring-2 ring-fuchsia-500/40 shadow-lg" />
                ) : (
                  <div className="w-16 h-16 rounded-full bg-gradient-to-br from-fuchsia-500 to-violet-600 flex items-center justify-center font-bold text-white text-2xl shadow-lg">
                    {viewing.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <h2 className="text-lg font-bold text-white">{viewing.name}</h2>
                  {profile?.username && <p className="text-xs text-emerald-400">@{profile.username}</p>}
                </div>
              </div>
              <button
                onClick={() => setViewing(null)}
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60 transition"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {profileLoading ? (
              <div className="py-10 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading profile…
              </div>
            ) : profile ? (
              <div className="space-y-3">
                {profile.targetRole && (
                  <p className="text-xs text-slate-300 flex items-center gap-2">
                    <Briefcase className="w-3.5 h-3.5 text-orange-400" /> {profile.targetRole}
                  </p>
                )}
                {profile.continent && (
                  <p className="text-xs text-slate-300 flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-emerald-400" /> {profile.continent}
                  </p>
                )}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                    <div className="text-lg font-bold text-orange-400">{profileStats?.level ?? 1}</div>
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">Level</div>
                  </div>
                  <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                    <div className="text-lg font-bold text-emerald-400 flex items-center justify-center gap-1">
                      <Trophy className="w-3.5 h-3.5" /> {profile.xp}
                    </div>
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">XP</div>
                  </div>
                  <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                    <div className="text-lg font-bold text-rose-400 flex items-center justify-center gap-1">
                      <Flame className="w-3.5 h-3.5" /> {profile.streak}
                    </div>
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">Streak</div>
                  </div>
                </div>
                {profileStats?.badges?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {profileStats.badges.map((b) => (
                      <span key={b} className="text-[10px] bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 px-2 py-0.5 rounded-full">{b}</span>
                    ))}
                  </div>
                ) : null}
                {(profile.linkedin || profile.github) && (
                  <div className="flex gap-2 pt-1">
                    {profile.linkedin && (
                      <a href={profile.linkedin} target="_blank" rel="noreferrer" className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-blue-500/10 border border-blue-500/30 text-blue-300 px-3 py-2 rounded-xl hover:bg-blue-500/20 transition">
                        <ExternalLink className="w-3.5 h-3.5" /> LinkedIn
                      </a>
                    )}
                    {profile.github && (
                      <a href={profile.github} target="_blank" rel="noreferrer" className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-slate-800/60 border border-slate-700 text-slate-300 px-3 py-2 rounded-xl hover:bg-slate-700/60 transition">
                        <ExternalLink className="w-3.5 h-3.5" /> GitHub
                      </a>
                    )}
                  </div>
                )}
                <p className="text-[10px] text-slate-500 pt-1">
                  Member since {new Date(profile.memberSince).toLocaleDateString()}
                </p>
              </div>
            ) : (
              <p className="text-xs text-rose-400 py-6 text-center">Could not load this profile.</p>
            )}
          </div>
        </div>
      )}
      <LiveChatDrawer mode="gd-room" context={liveChatContext} />
    </div>
  );
}
