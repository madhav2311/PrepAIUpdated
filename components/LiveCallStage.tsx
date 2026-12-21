'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
  Send,
  MessageSquare,
  AudioWaveform,
  Loader2,
  X,
  Hand,
} from 'lucide-react';
import { SpeechRecognizer, mergeSpokenText } from '@/lib/asr';

export interface CallTranscriptItem {
  id?: string | number;
  label: string;
  text: string;
  isUser: boolean;
}

interface LiveCallStageProps {
  /** Partner display name (e.g. "AI Interviewer", "Riya", "Sara") */
  partnerName: string;
  /** Subtitle line (e.g. "Mock Interview · Medium") */
  subtitle: string;
  /** Most recent spoken line from the AI partner */
  latestAiText: string;
  /** True while waiting for Gemini to generate the next turn */
  thinking: boolean;
  /** True while TTS is actively speaking */
  speaking: boolean;
  /** True when user muted AI speaker output */
  speakerMuted: boolean;
  /** Called to toggle AI speaker mute */
  onToggleSpeakerMute: () => void;
  /** Called when the AI finishes being interrupted / user wants to speak immediately */
  onInterrupt: () => void;
  /** Called with finalized user speech (auto-sent after pause, or manual "Send now") */
  onSendSpeech: (text: string) => void;
  /** Called when user switches back to text/transcript mode */
  onSwitchToText: () => void;
  /** Called when user clicks the red End Call button */
  onEndCall: () => void;
  /** Full conversation transcript for optional drawer */
  transcript: CallTranscriptItem[];
  /** Optional status label override */
  ending?: boolean;
  /** Silence duration in ms before auto-sending spoken answer (default 2200ms) */
  autoSendDelayMs?: number;
  /** Accent gradient class for the orb when speaking */
  orbAccent?: 'orange' | 'fuchsia' | 'violet';
  /** Optional extra control button (e.g. Skip Question / Raise Hand) */
  extraControl?: React.ReactNode;
}

export default function LiveCallStage({
  partnerName,
  subtitle,
  latestAiText,
  thinking,
  speaking,
  speakerMuted,
  onToggleSpeakerMute,
  onInterrupt,
  onSendSpeech,
  onSwitchToText,
  onEndCall,
  transcript,
  ending = false,
  autoSendDelayMs = 1200,
  orbAccent = 'orange',
  extraControl,
}: LiveCallStageProps) {
  const [seconds, setSeconds] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [listening, setListening] = useState(false);
  const [buffer, setBuffer] = useState('');
  const [interim, setInterim] = useState('');
  const [asrError, setAsrError] = useState('');
  const [showTranscript, setShowTranscript] = useState(false);
  const [autoSendArmed, setAutoSendArmed] = useState(false);

  const recRef = useRef<SpeechRecognizer | null>(null);
  const bufferRef = useRef('');
  const interimRef = useRef('');
  const lastSentRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSendRef = useRef(onSendSpeech);
  const busyRef = useRef(thinking || speaking || ending);
  const micMutedRef = useRef(micMuted);
  const feedEndRef = useRef<HTMLDivElement>(null);

  onSendRef.current = onSendSpeech;
  busyRef.current = thinking || speaking || ending;
  micMutedRef.current = micMuted;

  // Call duration timer
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // Auto-scroll transcript drawer
  useEffect(() => {
    if (showTranscript) {
      feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [transcript.length, showTranscript]);

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    setAutoSendArmed(false);
  };

  const normalize = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();

  const flushAndSend = () => {
    clearSilenceTimer();
    const combined = mergeSpokenText(bufferRef.current, interimRef.current).trim();
    if (!combined || busyRef.current) return;
    const norm = normalize(combined);
    lastSentRef.current = { text: norm, at: Date.now() };
    bufferRef.current = '';
    interimRef.current = '';
    setBuffer('');
    setInterim('');
    recRef.current?.resetTranscript();
    onSendRef.current(combined);
  };

  const scheduleAutoSend = () => {
    clearSilenceTimer();
    if (busyRef.current || micMutedRef.current) return;
    const combined = mergeSpokenText(bufferRef.current, interimRef.current).trim();
    if (!combined) return;
    setAutoSendArmed(true);
    silenceTimerRef.current = setTimeout(() => {
      flushAndSend();
    }, autoSendDelayMs);
  };

  const isRecentEcho = (text: string) => {
    const norm = normalize(text);
    if (!norm) return true;
    const { text: last, at } = lastSentRef.current;
    return !!last && Date.now() - at < 2000 && (norm === last || last.endsWith(norm));
  };

  // Start hands-free continuous recognizer on mount
  useEffect(() => {
    if (!SpeechRecognizer.isSupported()) {
      setAsrError(
        'Voice recognition needs Chrome or Edge. You can switch to Text Mode anytime.',
      );
      return;
    }

    const rec = new SpeechRecognizer({
      onFinal: (chunk) => {
        if (busyRef.current || micMutedRef.current) return;
        if (isRecentEcho(chunk)) return;
        interimRef.current = '';
        setInterim('');
        bufferRef.current = mergeSpokenText(bufferRef.current, chunk);
        setBuffer(bufferRef.current);
        scheduleAutoSend();
      },
      onInterim: (partial) => {
        if (busyRef.current || micMutedRef.current) return;
        if (partial && isRecentEcho(partial)) return;
        interimRef.current = partial;
        setInterim(partial);
        if (partial) {
          scheduleAutoSend();
        }
      },
      onStateChange: (on) => setListening(on),
      onError: (msg) => setAsrError(msg),
    });
    recRef.current = rec;

    if (!micMutedRef.current && !speaking && !thinking && !ending) {
      rec.start();
    }

    return () => {
      clearSilenceTimer();
      rec.stop();
      recRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatically pause mic while AI is speaking/thinking (prevents echo)
  // and auto-resume when AI finishes so the call stays completely hands-free!
  useEffect(() => {
    const rec = recRef.current;
    if (!rec) return;
    if (ending || micMuted) {
      clearSilenceTimer();
      rec.stop();
      return;
    }
    if (speaking || thinking) {
      clearSilenceTimer();
      rec.pauseForSpeech();
    } else {
      rec.resumeAfterSpeech();
      if (!rec.isListening && SpeechRecognizer.isSupported()) {
        rec.start();
      }
    }
  }, [speaking, thinking, micMuted, ending]);

  const handleToggleMic = () => {
    setMicMuted((m) => {
      const next = !m;
      if (next) clearSilenceTimer();
      return next;
    });
  };

  const handleInterrupt = () => {
    clearSilenceTimer();
    onInterrupt();
    if (!micMuted && recRef.current) {
      recRef.current.resumeAfterSpeech();
      recRef.current.start();
    }
  };

  const handleEndClick = () => {
    clearSilenceTimer();
    recRef.current?.stop();
    onEndCall();
  };

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(
    seconds % 60,
  ).padStart(2, '0')}`;

  const spokenPreview = mergeSpokenText(buffer, interim).trim();

  const orbClasses =
    orbAccent === 'fuchsia'
      ? 'from-fuchsia-500 via-violet-500 to-pink-500 shadow-fuchsia-500/40'
      : orbAccent === 'violet'
        ? 'from-violet-500 via-indigo-500 to-cyan-500 shadow-violet-500/40'
        : 'from-orange-500 via-rose-500 to-amber-400 shadow-orange-500/40';

  const statusText = ending
    ? 'Ending call…'
    : thinking
      ? `${partnerName} is thinking…`
      : speaking
        ? `${partnerName} is speaking`
        : micMuted
          ? 'Mic muted'
          : spokenPreview
            ? autoSendArmed
              ? 'Pause detected — sending automatically…'
              : 'Listening…'
            : 'Listening — just speak naturally';

  return (
    <div className="relative flex flex-col min-h-[calc(100vh-4rem)] max-w-5xl mx-auto justify-between py-4 px-2 animate-fade-up">
      {/* Top call bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 glass px-3.5 py-2 rounded-full text-xs text-slate-200">
            <AudioWaveform className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-semibold text-white">Live Call</span>
            <span className="text-slate-500">·</span>
            <span className="font-mono text-emerald-400">{mmss}</span>
          </div>
          <span className="text-xs text-slate-400 hidden sm:inline truncate max-w-[260px]">
            {subtitle}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {extraControl}
          <button
            type="button"
            onClick={() => setShowTranscript((s) => !s)}
            className={`text-xs px-3 py-2 rounded-xl border transition flex items-center gap-1.5 ${
              showTranscript
                ? 'bg-fuchsia-500/15 border-fuchsia-500/40 text-fuchsia-300'
                : 'glass text-slate-300 hover:bg-slate-800/60'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Transcript</span>
          </button>
          <button
            type="button"
            onClick={onSwitchToText}
            className="text-xs glass hover:bg-slate-800/60 text-slate-200 px-3 py-2 rounded-xl transition flex items-center gap-1.5"
            title="Switch to typing / hybrid mode"
          >
            Switch to Text
          </button>
        </div>
      </div>

      {/* Main voice orb stage */}
      <div className="flex-1 flex flex-col items-center justify-center py-8 px-4 text-center relative">
        <div className="relative mb-8">
          {/* Outer pulse rings */}
          {speaking && (
            <>
              <span className="absolute -inset-6 rounded-full border-2 border-orange-400/35 animate-ping" />
              <span className="absolute -inset-12 rounded-full border border-rose-400/20 animate-ping [animation-delay:0.4s]" />
            </>
          )}
          {!speaking && !thinking && !micMuted && listening && (
            <span className="absolute -inset-5 rounded-full border-2 border-emerald-400/35 animate-pulse" />
          )}
          {thinking && (
            <span className="absolute -inset-5 rounded-full border-2 border-dashed border-fuchsia-400/50 animate-spin" />
          )}

          {/* Core orb */}
          <div
            className={`w-36 h-36 sm:w-44 sm:h-44 rounded-full bg-gradient-to-br flex items-center justify-center shadow-2xl transition-all duration-500 ${
              speaking
                ? `${orbClasses} scale-105`
                : thinking
                  ? 'from-violet-600 via-fuchsia-600 to-indigo-600 shadow-fuchsia-500/40 scale-95'
                  : micMuted
                    ? 'from-slate-700 to-slate-800 shadow-slate-900/50 opacity-75'
                    : 'from-emerald-500 via-teal-500 to-cyan-500 shadow-emerald-500/35'
            }`}
          >
            {thinking ? (
              <Loader2 className="w-12 h-12 text-white animate-spin" />
            ) : speaking ? (
              <div className="flex items-end gap-1.5 h-12">
                {[0.5, 0.9, 1, 0.75, 0.95, 0.6].map((h, i) => (
                  <span
                    key={i}
                    className="eq-bar w-2 rounded-full bg-white/95"
                    style={{ height: `${h * 100}%`, animationDelay: `${i * 0.1}s` }}
                  />
                ))}
              </div>
            ) : micMuted ? (
              <MicOff className="w-12 h-12 text-slate-300" />
            ) : (
              <Mic className="w-12 h-12 text-white" />
            )}
          </div>
        </div>

        <h2 className="text-2xl font-bold text-white">{partnerName}</h2>
        <p className="text-xs uppercase tracking-widest mt-1.5 font-semibold text-emerald-400">
          {statusText}
        </p>

        {/* Live AI caption */}
        {latestAiText && (
          <div className="mt-6 max-w-2xl glass rounded-2xl px-6 py-4 text-sm sm:text-base text-slate-100 leading-relaxed shadow-xl">
            {latestAiText}
          </div>
        )}

        {/* Live user caption + auto-send button */}
        {spokenPreview && (
          <div className="mt-4 max-w-2xl w-full bg-emerald-500/10 border border-emerald-500/30 rounded-2xl px-5 py-3 text-left flex items-center justify-between gap-3 animate-fade-up">
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-emerald-400 font-semibold block mb-0.5">
                You said
              </span>
              <p className="text-xs sm:text-sm text-slate-100">{spokenPreview}</p>
            </div>
            <button
              type="button"
              onClick={flushAndSend}
              className="shrink-0 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs px-3 py-2 rounded-xl flex items-center gap-1.5 transition"
              title="Send immediately without waiting"
            >
              <Send className="w-3.5 h-3.5" /> Send now
            </button>
          </div>
        )}

        {asrError && (
          <p className="mt-4 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-2 max-w-lg">
            {asrError}
          </p>
        )}
      </div>

      {/* Bottom phone-style controls */}
      <div className="flex items-center justify-center gap-4 pb-2 flex-wrap">
        <button
          type="button"
          onClick={handleToggleMic}
          disabled={ending}
          className={`w-14 h-14 rounded-full border flex items-center justify-center transition ${
            micMuted
              ? 'bg-amber-500 border-amber-400 text-slate-950 shadow-lg shadow-amber-500/30'
              : 'glass border-slate-700 text-slate-100 hover:bg-slate-800/70'
          }`}
          title={micMuted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
        </button>

        {speaking && (
          <button
            type="button"
            onClick={handleInterrupt}
            className="h-14 px-5 rounded-full bg-fuchsia-500/20 border border-fuchsia-500/50 text-fuchsia-200 hover:bg-fuchsia-500/30 font-semibold text-xs flex items-center gap-2 transition"
            title="Interrupt AI and speak now"
          >
            <Hand className="w-4 h-4" /> Interrupt
          </button>
        )}

        <button
          type="button"
          onClick={onToggleSpeakerMute}
          disabled={ending}
          className={`w-14 h-14 rounded-full border flex items-center justify-center transition ${
            speakerMuted
              ? 'bg-slate-700 border-slate-600 text-slate-300'
              : 'glass border-slate-700 text-slate-100 hover:bg-slate-800/70'
          }`}
          title={speakerMuted ? 'Unmute AI voice' : 'Mute AI voice'}
        >
          {speakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </button>

        <button
          type="button"
          onClick={handleEndClick}
          disabled={ending}
          className="h-14 px-7 rounded-full bg-rose-500 hover:bg-rose-400 text-white font-semibold text-sm flex items-center gap-2 shadow-xl shadow-rose-500/40 transition disabled:opacity-60"
          title="End call and get your report"
        >
          {ending ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <PhoneOff className="w-5 h-5" />
          )}
          {ending ? 'Finishing…' : 'End Call'}
        </button>
      </div>

      {/* Optional slide-over transcript */}
      {showTranscript && (
        <div className="fixed top-4 right-4 bottom-4 w-[min(92vw,360px)] z-[95] glass rounded-2xl border border-slate-700/70 shadow-2xl flex flex-col overflow-hidden animate-fade-up">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">
              Live Transcript
            </h4>
            <button
              type="button"
              onClick={() => setShowTranscript(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
            {transcript.length === 0 ? (
              <p className="text-slate-500 text-center py-8">Conversation transcript will appear here.</p>
            ) : (
              transcript.map((item, i) => (
                <div
                  key={item.id ?? i}
                  className={`p-3 rounded-xl border ${
                    item.isUser
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-slate-100 ml-4'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 mr-4'
                  }`}
                >
                  <span
                    className={`block text-[10px] font-semibold uppercase tracking-wider mb-1 ${
                      item.isUser ? 'text-emerald-400' : 'text-orange-400'
                    }`}
                  >
                    {item.label}
                  </span>
                  <p className="leading-relaxed">{item.text}</p>
                </div>
              ))
            )}
            <div ref={feedEndRef} />
          </div>
        </div>
      )}
    </div>
  );
}
