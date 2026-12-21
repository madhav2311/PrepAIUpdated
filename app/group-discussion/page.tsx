'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, Users, Send, Mic, MicOff, Hand, Volume2, VolumeX, ArrowRight, Phone, PhoneOff, MessageSquare, Loader2, ClipboardCheck, CheckCircle2, TrendingUp, Target, Signal } from 'lucide-react';
import { speak, stopSpeaking, loadVoices, preloadKokoro, unlockSpeech } from '@/lib/speech';
import LiveChatDrawer from '@/components/LiveChatDrawer';
import LiveCallStage from '@/components/LiveCallStage';

interface Turn {
  speaker: string;
  statement: string;
  argumentStrength?: string;
  gender?: string;
}

const PANEL = [
  { name: 'Sara', role: "Devil's Advocate", color: 'bg-rose-600', text: 'text-rose-400' },
  { name: 'Nikhil', role: 'Data-Driven Analyst', color: 'bg-blue-600', text: 'text-violet-400' },
  { name: 'Ananya', role: 'Consensus Builder', color: 'bg-purple-600', text: 'text-purple-400' },
  { name: 'Rohan', role: 'Pragmatist', color: 'bg-amber-600', text: 'text-amber-400' },
  { name: 'Meera', role: 'Customer Advocate', color: 'bg-teal-600', text: 'text-teal-400' },
  { name: 'Moderator', role: 'Floor Control', color: 'bg-slate-600', text: 'text-slate-300' },
];
const STRENGTH_BADGE: Record<string, string> = {
  weak: 'bg-slate-500/15 text-slate-400',
  moderate: 'bg-amber-500/15 text-amber-400',
  strong: 'bg-rose-500/15 text-rose-400',
  intro: 'bg-emerald-500/15 text-orange-400',
};

export default function TurnBasedGDPage() {
  const [step, setStep] = useState<'setup' | 'live' | 'result'>('setup');
  const [sessionView, setSessionView] = useState<'call' | 'text'>('call');
  const [topic, setTopic] = useState('Should AI-generated content require mandatory labelling?');
  const [history, setHistory] = useState<Turn[]>([]);
  const [activeSpeaker, setActiveSpeaker] = useState<string>('');
  const [coachingTip, setCoachingTip] = useState('');
  const [strength, setStrength] = useState('intro');
  const [userTurn, setUserTurn] = useState(false);
  const [userInput, setUserInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [ending, setEnding] = useState(false);
  const [report, setReport] = useState<any>(null);
  const [saved, setSaved] = useState(false);
  const [jdContext, setJdContext] = useState('');
  const [resumeContext, setResumeContext] = useState('');
  const [participantCount, setParticipantCount] = useState(4); // total incl. you (2-6)
  const [voiceMuted, setVoiceMuted] = useState(false); // mute AI panelist voices
  const voiceMutedRef = React.useRef(false);
  const historyRef = React.useRef<Turn[]>([]);
  const endingRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);

  // Load profile context (DB-backed) with localStorage fallback
  useEffect(() => {
    fetch('/api/profile')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.profile) {
          setJdContext(d.profile.jdText || d.profile.targetRole || '');
          setResumeContext(d.profile.resumeText || '');
        }
      })
      .catch(() => { });
    setJdContext((prev) => prev || localStorage.getItem('prep_jd') || '');
    setResumeContext((prev) => prev || localStorage.getItem('prep_resume') || '');
  }, []);

  const pushHistory = (turn: Turn) => {
    historyRef.current = [...historyRef.current, turn];
    setHistory(historyRef.current);
  };

  const callOrchestrator = async (extra: { interrupted?: boolean; forceNextSpeaker?: boolean; historyOverride?: Turn[] } = {}) => {
    if (endingRef.current) return;
    setLoading(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch('/api/group-discussion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          topic,
          jdContext,
          resumeContext,
          participantCount,
          history: extra.historyOverride ?? historyRef.current,
          ...extra,
        }),
      });
      if (!res.ok) throw new Error('api error');
      const d = await res.json();
      if (endingRef.current) return;
      if (!d.activeSpeaker || !d.statement) throw new Error('bad response');
      setActiveSpeaker(d.activeSpeaker);
      setStrength(d.argumentStrength || 'moderate');
      setCoachingTip(d.coachingTip || '');
      setUserTurn(!!d.userTurnAllowed);
      if (d.activeSpeaker !== 'User') {
        pushHistory({
          speaker: d.activeSpeaker,
          statement: d.statement,
          argumentStrength: d.argumentStrength,
          gender: d.speakerGender,
        });
        speakText(d.statement, d.speakerGender, d.activeSpeaker);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || endingRef.current) return;
      setCoachingTip('Connection hiccup — try again.');
    } finally {
      if (!endingRef.current) setLoading(false);
    }
  };

  const speakText = (text: string, gender?: string, persona?: string) => {
    if (voiceMutedRef.current) return;
    speak(text, {
      gender,
      rate: 1.15,
      kokoroVoice: persona,
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false),
    });
  };

  const toggleVoiceMute = () => {
    setVoiceMuted((v) => {
      const next = !v;
      voiceMutedRef.current = next;
      if (next) {
        stopSpeaking();
        setIsSpeaking(false);
      }
      return next;
    });
  };

  const startDiscussion = (viewOverride?: 'call' | 'text') => {
    if (viewOverride) setSessionView(viewOverride);
    unlockSpeech();
    setStep('live');
    setEnding(false);
    endingRef.current = false;
    setReport(null);
    setSaved(false);
    historyRef.current = [];
    setHistory([]);
    callOrchestrator();
  };

  const submitUserPoint = (text: string) => {
    const clean = text.trim();
    if (!clean || loading || endingRef.current) return;
    stopSpeaking();
    setIsSpeaking(false);
    const userTurnData: Turn = { speaker: 'You', statement: clean, argumentStrength: 'user' };
    pushHistory(userTurnData);
    setUserTurn(false);
    callOrchestrator({ historyOverride: [...historyRef.current] });
  };

  const handleSubmitTurn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!userInput.trim() || loading) return;
    const text = userInput;
    setUserInput('');
    submitUserPoint(text);
  };

  const handleRaiseHand = () => {
    if (loading || endingRef.current) return;
    stopSpeaking();
    setIsSpeaking(false);
    setUserTurn(true);
    callOrchestrator({ interrupted: true });
  };

  const handleEndSession = async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setEnding(true);
    setLoading(true);
    abortRef.current?.abort();
    abortRef.current = null;
    stopSpeaking();
    setIsSpeaking(false);
    try { recognitionRef.current?.stop(); } catch { }
    recognitionRef.current = null;
    setIsRecording(false);

    const finalHistory = [...historyRef.current];
    let aiReport: any = null;
    try {
      const res = await fetch('/api/group-discussion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'report',
          topic,
          history: finalHistory,
        }),
      });
      const d = await res.json();
      if (d?.report) aiReport = d.report;
    } catch { }

    if (!aiReport) {
      aiReport = {
        overallScore: 68,
        technicalScore: 66,
        communicationScore: 70,
        confidenceScore: 68,
        summary: 'Group discussion ended cleanly! I could not pull the full AI scorecard just now.',
        strengths: 'You participated in a live multi-agent discussion.',
        improvements: 'Try responding directly to one panelist by name and backing your claim with a concrete example.',
      };
    }

    setReport(aiReport);
    setStep('result');
    setLoading(false);
    setEnding(false);
    endingRef.current = false;

    try {
      await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionType: 'group-discussion',
          transcript: finalHistory.map((t) => ({ sender: t.speaker, message: t.statement })),
          metrics: {
            technicalScore: aiReport.technicalScore ?? 66,
            communicationScore: aiReport.communicationScore ?? 70,
            confidenceScore: aiReport.confidenceScore ?? 68,
          },
          report: {
            overallScore: aiReport.overallScore,
            summary: aiReport.summary,
            strengths: aiReport.strengths,
            improvements: aiReport.improvements,
          },
        }),
      });
      setSaved(true);
    } catch { }
  };

  const recognitionRef = React.useRef<any>(null);

  // Pre-load browser voices + the Kokoro neural TTS model (background download)
  React.useEffect(() => {
    loadVoices();
    preloadKokoro();
    return () => {
      abortRef.current?.abort();
      stopSpeaking();
      try { recognitionRef.current?.stop(); } catch { }
    };
  }, []);

  // Mic stays on until the user clicks to stop it (continuous mode)
  const toggleListening = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return alert('Speech recognition requires Chrome or Edge.');

    // Currently listening -> user manually stops it
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch { }
      recognitionRef.current = null;
      setIsRecording(false);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;          // keep listening until stopped
    recognition.interimResults = false;
    recognition.lang = 'en-US';
    recognition.onstart = () => setIsRecording(true);
    recognition.onresult = (ev: any) => {
      // Append every finalized chunk while the mic stays open
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (ev.results[i].isFinal) {
          const t = ev.results[i][0].transcript;
          setUserInput((prev: string) => (prev ? `${prev} ${t}` : t));
        }
      }
    };
    recognition.onerror = () => { };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      setIsRecording(false);
    };
    recognitionRef.current = recognition;
    recognition.start();
  };

  const liveChatContext = `Topic: ${topic}\nPanelists: ${['Sara', 'Nikhil', 'Ananya', 'Rohan', 'Meera'].slice(0, participantCount - 1).join(', ')}\nRecent Discussion:\n${history.slice(-8).map((t) => `${t.speaker}: ${t.statement}`).join('\n')}`;

  if (step === 'setup') {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="max-w-xl w-full glass rounded-2xl p-8 shadow-2xl relative z-10 animate-fade-up">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-fuchsia-500/10 text-fuchsia-400 rounded-xl ring-1 ring-fuchsia-500/30">
              <Users className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gradient">Configure Group Discussion</h1>
              <p className="text-xs text-slate-400">Panel: {["Sara (Devil's Advocate)", 'Nikhil (Analyst)', 'Ananya (Consensus Builder)', 'Rohan (Pragmatist)', 'Meera (Customer Advocate)'].slice(0, participantCount - 1).join(' · ')}</p>
            </div>
          </div>
          <label className="text-xs font-medium text-slate-300 block mb-1.5">Discussion Topic</label>
          <textarea
            rows={3}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-sm text-slate-200 focus:outline-none focus:border-fuchsia-500 mb-4"
          />
          <label className="text-xs font-medium text-slate-300 block mb-1.5">Number of Participants (including you)</label>
          <div className="grid grid-cols-5 gap-2 mb-5">
            {[2, 3, 4, 5, 6].map((n) => (
              <button
                key={n}
                onClick={() => setParticipantCount(n)}
                className={`text-sm font-semibold py-2.5 rounded-xl border transition ${participantCount === n
                  ? 'bg-fuchsia-500/15 border-fuchsia-500/50 text-fuchsia-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600'
                  }`}
              >
                {n}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-slate-500 mb-4 -mt-3">
            You + {participantCount - 1} AI panelist{participantCount - 1 === 1 ? '' : 's'}: {['Sara', 'Nikhil', 'Ananya', 'Rohan', 'Meera'].slice(0, participantCount - 1).join(', ')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              onClick={() => startDiscussion('call')}
              className="w-full bg-gradient-to-r from-fuchsia-600 to-violet-600 hover:from-fuchsia-500 hover:to-violet-500 text-white font-semibold py-3 rounded-xl transition shadow-lg shadow-fuchsia-500/30 flex items-center justify-center gap-2 text-sm"
            >
              <Phone className="w-4 h-4" /> Join as Live Call
            </button>
            <button
              onClick={() => startDiscussion('text')}
              className="w-full glass hover:bg-slate-800/60 text-slate-100 font-semibold py-3 rounded-xl transition flex items-center justify-center gap-2 border border-slate-700 text-sm"
            >
              <MessageSquare className="w-4 h-4 text-fuchsia-400" /> Text / Hybrid Mode
            </button>
          </div>
          <p className="text-[10px] text-slate-500 text-center mt-3">Switch between Live Call and Text mode anytime inside the room.</p>
        </div>
        <LiveChatDrawer mode="group-discussion" context={liveChatContext} />
      </div>
    );
  }

  // ---- Ending overlay ----
  if (step === 'live' && ending) {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="text-center glass rounded-2xl px-10 py-10 relative z-10 animate-fade-up">
          <Loader2 className="w-10 h-10 animate-spin text-fuchsia-400 mx-auto mb-4" />
          <h2 className="text-lg font-bold text-white">Discussion ended</h2>
          <p className="text-xs text-slate-400 mt-1">Generating your group discussion scorecard…</p>
        </div>
      </div>
    );
  }

  // ---- Final evaluation report ----
  if (step === 'result' && report) {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="max-w-2xl w-full glass rounded-2xl p-8 shadow-2xl relative z-10 animate-fade-up">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-fuchsia-500/10 text-fuchsia-400 rounded-xl ring-1 ring-fuchsia-500/30"><ClipboardCheck className="w-6 h-6" /></div>
            <div>
              <h1 className="text-xl font-bold text-gradient">GD Scorecard</h1>
              <p className="text-xs text-slate-400">{topic}{saved ? ' · saved to your history' : ''}</p>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2 mb-5">
            {([
              ['Overall', report.overallScore ?? 0, <Target key="o" className="w-3.5 h-3.5" />],
              ['Depth', report.technicalScore ?? 0, <Signal key="t" className="w-3.5 h-3.5" />],
              ['Comms', report.communicationScore ?? 0, <Volume2 key="c" className="w-3.5 h-3.5" />],
              ['Confidence', report.confidenceScore ?? 0, <TrendingUp key="f" className="w-3.5 h-3.5" />],
            ] as [string, number, React.ReactNode][]).map(([label, v, icon]) => (
              <div key={label} className="glass rounded-xl p-4 text-center">
                <div className="flex items-center justify-center gap-1.5 text-fuchsia-400 mb-1">{icon}<span className="text-lg font-bold text-white">{v}</span></div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
              </div>
            ))}
          </div>
          {report.summary && <p className="text-sm text-slate-300 leading-relaxed mb-4">{report.summary}</p>}
          {report.strengths && (
            <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-3 text-xs text-slate-300 mb-3">
              <span className="font-semibold text-emerald-400 flex items-center gap-1.5 mb-1"><CheckCircle2 className="w-3.5 h-3.5" /> Strengths</span>{report.strengths}
            </div>
          )}
          {report.improvements && (
            <div className="bg-orange-500/10 border border-orange-500/25 rounded-xl p-3 text-xs text-slate-300 mb-5">
              <span className="font-semibold text-orange-400 flex items-center gap-1.5 mb-1"><TrendingUp className="w-3.5 h-3.5" /> Improvements</span>{report.improvements}
            </div>
          )}
          <div className="flex gap-3">
            <button onClick={() => { setStep('setup'); setReport(null); setHistory([]); }} className="btn-hot flex-1 bg-gradient-to-r from-fuchsia-600 to-violet-600 hover:from-fuchsia-500 hover:to-violet-500 text-white font-semibold py-3 rounded-xl transition shadow-lg shadow-fuchsia-500/30">
              New Discussion
            </button>
            <Link href="/dashboard" className="glass hover:bg-slate-800/60 text-slate-200 font-medium py-3 px-5 rounded-xl transition flex items-center">
              <ArrowLeft className="w-4 h-4 mr-2" /> Dashboard
            </Link>
          </div>
        </div>
        <LiveChatDrawer mode="group-discussion" context={liveChatContext} />
      </div>
    );
  }

  // ---- Hands-free Live Voice Call view ----
  if (step === 'live' && sessionView === 'call') {
    const latestAi = [...history].reverse().find((t) => t.speaker !== 'You');
    return (
      <div className="min-h-screen aurora text-slate-100 p-4 md:p-6 relative">
        <LiveCallStage
          partnerName={latestAi?.speaker || activeSpeaker || 'GD Panel'}
          subtitle={`${topic.slice(0, 44)}${topic.length > 44 ? '…' : ''}${coachingTip ? ` · Tip: ${coachingTip.slice(0, 48)}` : ''}`}
          latestAiText={latestAi?.statement || ''}
          thinking={loading}
          speaking={isSpeaking}
          speakerMuted={voiceMuted}
          onToggleSpeakerMute={toggleVoiceMute}
          onInterrupt={handleRaiseHand}
          onSendSpeech={(spoken) => submitUserPoint(spoken)}
          onSwitchToText={() => setSessionView('text')}
          onEndCall={handleEndSession}
          ending={ending}
          orbAccent="violet"
          transcript={history.map((t, i) => ({
            id: i,
            label: t.speaker,
            text: t.statement,
            isUser: t.speaker === 'You',
          }))}
          extraControl={
            <button
              type="button"
              onClick={() => callOrchestrator({ forceNextSpeaker: true })}
              disabled={loading}
              className="text-xs glass hover:bg-slate-800/60 text-fuchsia-300 px-3 py-2 rounded-xl flex items-center gap-1.5 transition disabled:opacity-40"
              title="Let the next panelist jump in"
            >
              <span className="hidden sm:inline">Next Speaker</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          }
        />
        <LiveChatDrawer mode="group-discussion" context={liveChatContext} />
      </div>
    );
  }

  return (
    <div className="min-h-screen aurora text-slate-100 p-6 md:p-8 relative">
      {/* Header */}
      <div className="relative z-10 flex items-center justify-between mb-6 pb-4 border-b border-slate-900 flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <Link href="/dashboard" onClick={() => { abortRef.current?.abort(); stopSpeaking(); try { recognitionRef.current?.stop(); } catch { } }} className="p-2 rounded-lg glass hover:bg-slate-800/60 text-slate-400 hover:text-white transition">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <span className="text-xs font-semibold text-orange-400 uppercase tracking-wider">Multi-Agent Round-Robin</span>
            <h1 className="text-xl font-bold text-gradient">Group Discussion Arena</h1>
          </div>
        </div>

        {/* Live Status */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-2 glass px-3.5 py-2 rounded-xl">
            <Users className="w-4 h-4 text-fuchsia-400 animate-pulse" />
            <span className="text-xs text-slate-300 font-medium">
              Floor: <span className="text-fuchsia-400 font-bold">{loading ? 'Thinking…' : activeSpeaker || '—'}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              try { recognitionRef.current?.stop(); } catch { }
              recognitionRef.current = null;
              setIsRecording(false);
              setSessionView('call');
            }}
            className="bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-emerald-300 px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition"
          >
            <Phone className="w-3.5 h-3.5" /> Live Call Mode
          </button>
          <button
            onClick={toggleVoiceMute}
            className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl border transition ${voiceMuted
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
              : 'glass text-slate-300 hover:bg-slate-800/60'
              }`}
            title={voiceMuted ? 'Unmute AI voices' : 'Mute AI voices (transcript keeps updating)'}
          >
            {voiceMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <button
            onClick={handleRaiseHand}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs bg-amber-500/15 border border-amber-500/30 text-amber-400 px-3 py-2 rounded-xl hover:bg-amber-500/25 transition disabled:opacity-40"
            title="Interrupt the current speaker and seize the floor"
          >
            <Hand className="w-4 h-4" /> Raise Hand
          </button>
          <button
            onClick={handleEndSession}
            disabled={ending}
            className="flex items-center gap-2 text-xs bg-rose-500 hover:bg-rose-400 text-white font-semibold px-4 py-2 rounded-xl shadow-lg shadow-rose-500/30 transition disabled:opacity-40"
          >
            <PhoneOff className="w-4 h-4" /> End Call & Report
          </button>
        </div>
      </div>

      {/* Coaching Tip Banner */}
      {coachingTip && (
        <div className="relative z-10 glass rounded-xl px-4 py-2.5 mb-6 text-xs text-slate-300 flex items-center gap-2 animate-fade-up">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          <span className="font-semibold text-orange-400">Coach:</span> {coachingTip}
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Left Column: Active Turn Instructions & Input */}
        <div className="lg:col-span-2 space-y-6">

          {/* Topic Card */}
          <div className="glass card-glow rounded-2xl p-6 animate-fade-up">
            <span className="text-xs bg-orange-950/60 text-orange-400 border border-orange-700/40 px-2.5 py-1 rounded-md font-medium">
              Current Topic
            </span>
            <h2 className="text-xl font-bold text-gradient mt-3 mb-2">{topic}</h2>
            <p className="text-slate-400 text-sm">
              {userTurn
                ? ' Your Turn: The floor is yours. Deliver your structured point now!'
                : loading
                  ? ' Panelists are formulating the next move...'
                  : ' Listen closely: panelists alternate between weak and strong arguments — spot the loopholes.'}
            </p>
          </div>

          {/* Action Box */}
          <div className="glass rounded-2xl p-6 animate-fade-up" style={{ animationDelay: '0.08s' }}>
            <form onSubmit={handleSubmitTurn} className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-sm font-semibold text-orange-400">
                  {userTurn ? 'Your Turn to Speak / Type' : 'Jump In Anytime'}
                </span>
                <button
                  type="button"
                  onClick={() => callOrchestrator({ forceNextSpeaker: true })}
                  disabled={loading}
                  className="text-xs glass hover:bg-slate-800/60 text-fuchsia-300 px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  Let next panelist speak <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <textarea
                rows={4}
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                placeholder="Share your point, push back on a panelist, or use the mic..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-4 text-sm text-slate-200 focus:outline-none focus:border-orange-500"
              />
              <div className="flex justify-between items-center">
                <button
                  type="button"
                  onClick={toggleListening}
                  className={`px-4 py-2 rounded-xl text-xs font-medium border flex items-center gap-2 transition ${isRecording ? 'bg-red-500/20 border-red-500 text-red-400 animate-pulse-ring' : 'glass text-slate-300'}`}
                >
                  {isRecording ? <MicOff className="w-4 h-4 animate-pulse" /> : <Mic className="w-4 h-4" />}
                  {isRecording ? 'Listening...' : 'Use Voice Input'}
                </button>
                <button
                  type="submit"
                  disabled={loading || !userInput.trim()}
                  className="bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 text-slate-950 font-semibold px-6 py-2.5 rounded-xl transition shadow-lg shadow-orange-500/30 flex items-center gap-2 text-sm disabled:opacity-50"
                >
                  <Send className="w-4 h-4" /> Submit Turn
                </button>
              </div>
            </form>
          </div>

        </div>

        {/* Right Column: Live Transcript Feed */}
        <div className="glass rounded-2xl p-5 flex flex-col h-[520px]">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
            <h3 className="text-sm font-semibold text-white">Debate Flow Feed</h3>
            <span className="text-[10px] text-orange-400 bg-orange-950/60 px-2 py-0.5 rounded border border-orange-700/40">Round-Robin</span>
          </div>
          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {history.map((t, idx) => {
              const panel = PANEL.find((p) => p.name === t.speaker);
              return (
                <div key={idx} className="p-3 bg-slate-950/60 border border-slate-800/60 rounded-xl text-xs animate-fade-up">
                  <div className="flex items-center justify-between mb-1">
                    <span className={`font-semibold ${t.speaker === 'You' ? 'text-orange-400' : panel?.text ?? 'text-slate-400'}`}>
                      {t.speaker}
                    </span>
                    {t.argumentStrength && t.argumentStrength !== 'user' && (
                      <span className={`text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded ${STRENGTH_BADGE[t.argumentStrength] ?? 'bg-slate-500/15 text-slate-400'}`}>
                        {t.argumentStrength}
                      </span>
                    )}
                  </div>
                  <p className="text-slate-300 leading-relaxed">{t.statement}</p>
                </div>
              );
            })}
            {loading && (
              <div className="p-3 rounded-xl text-xs text-slate-400 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-indigo-400 animate-bounce" />
                <span className="w-2 h-2 rounded-full bg-indigo-400 animate-bounce [animation-delay:0.15s]" />
                <span className="w-2 h-2 rounded-full bg-indigo-400 animate-bounce [animation-delay:0.3s]" />
                <span className="ml-1">Orchestrator is selecting the next speaker…</span>
              </div>
            )}
          </div>
        </div>

      </div>
      <LiveChatDrawer mode="group-discussion" context={liveChatContext} />
    </div>
  );
}