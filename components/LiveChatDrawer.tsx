'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Send,
  Mic,
  MicOff,
  Trash2,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Loader2,
} from 'lucide-react';
import { speak, stopSpeaking } from '@/lib/speech';
import { SpeechRecognizer } from '@/lib/asr';

export type LiveChatMode =
  | 'interview'
  | 'debate'
  | 'group-discussion'
  | 'gd-room'
  | 'friends'
  | 'general';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

interface LiveChatDrawerProps {
  mode: LiveChatMode;
  context?: string;
  title?: string;
  suggestions?: string[];
  className?: string;
}

const DEFAULT_SUGGESTIONS: Record<LiveChatMode, string[]> = {
  interview: [
    'Give me a quick hint for this question',
    'How do I structure this answer with STAR?',
    'Review my last answer honestly',
    'Explain this concept simply',
  ],
  debate: [
    'Give me a sharp counter-argument',
    'Spot a flaw in my opponent’s last point',
    'Suggest a real-world example',
    'How can I sound more persuasive?',
  ],
  'group-discussion': [
    'Give me a strong point to jump in with',
    'Poke a hole in the last speaker’s claim',
    'How do I summarize the room cleanly?',
    'Give me a crisp opening line',
  ],
  'gd-room': [
    'Suggest a diplomatic way to disagree',
    'Give me 2 fresh angles on this topic',
    'How do I wrap up the discussion?',
    'Quick fact-check or analogy',
  ],
  friends: [
    'Suggest a fun debate topic for us',
    'Give us a 5-min mock interview drill',
    'How should we score each other?',
  ],
  general: [
    'Quiz me on system design basics',
    'Help me craft my Tell me about yourself',
    'What should I practice today?',
    'Explain React hooks simply',
  ],
};

const MODE_LABELS: Record<LiveChatMode, string> = {
  interview: 'Interview Live AI',
  debate: 'Debate Live AI',
  'group-discussion': 'GD Live AI',
  'gd-room': 'Room AI Sidekick',
  friends: 'Practice AI',
  general: 'Gemini Coach',
};

function renderFormattedText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    const content = parts.map((p, idx) => {
      if (p.startsWith('**') && p.endsWith('**')) {
        return (
          <strong key={idx} className="font-semibold text-white">
            {p.slice(2, -2)}
          </strong>
        );
      }
      if (p.startsWith('`') && p.endsWith('`')) {
        return (
          <code
            key={idx}
            className="bg-slate-800/80 text-orange-300 px-1 py-0.5 rounded text-[11px] font-mono"
          >
            {p.slice(1, -1)}
          </code>
        );
      }
      return <React.Fragment key={idx}>{p}</React.Fragment>;
    });
    return (
      <React.Fragment key={i}>
        {content}
        {i < lines.length - 1 && <br />}
      </React.Fragment>
    );
  });
}

export default function LiveChatDrawer({
  mode,
  context,
  title,
  suggestions,
  className = '',
}: LiveChatDrawerProps) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [autoVoice, setAutoVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');

  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recRef = useRef<SpeechRecognizer | null>(null);

  const quickPrompts = suggestions ?? DEFAULT_SUGGESTIONS[mode];
  const label = title ?? MODE_LABELS[mode];

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming, open]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      recRef.current?.stop();
    };
  }, []);

  const toggleMic = () => {
    if (!recRef.current) {
      recRef.current = new SpeechRecognizer({
        onFinal: (chunk) => {
          setInterim('');
          setInput((prev) => (prev ? `${prev} ${chunk}` : chunk));
        },
        onInterim: (p) => setInterim(p),
        onStateChange: (on) => setListening(on),
        onError: (msg) => setError(msg),
      });
    }
    if (recRef.current.isListening) {
      recRef.current.stop();
      setInterim('');
    } else {
      setError('');
      recRef.current.start();
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const prompt = (textOverride ?? input).trim();
    if (!prompt || streaming) return;

    setError('');
    setInput('');
    setInterim('');
    recRef.current?.resetTranscript();

    const userMsg: ChatMessage = { role: 'user', text: prompt };
    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, { role: 'assistant', text: '' }]);
    setStreaming(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          context: context ?? '',
          messages: nextHistory,
        }),
        signal: controller.signal,
      });

      if (res.status === 401) {
        setError('Please sign in to chat with Gemini.');
        setMessages(nextHistory);
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error('Could not reach live chat right now.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        fullText += chunk;
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = { role: 'assistant', text: fullText };
          return updated;
        });
      }

      if (autoVoice && fullText.trim()) {
        speak(fullText, { gender: 'female', rate: 1.1 });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Connection interrupted.');
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && !last.text) {
          return prev.slice(0, -1);
        }
        return prev;
      });
    } finally {
      setStreaming(false);
    }
  };

  const clearChat = () => {
    abortRef.current?.abort();
    stopSpeaking();
    setMessages([]);
    setStreaming(false);
    setError('');
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`fixed bottom-5 right-5 z-[90] group flex items-center gap-2.5 bg-gradient-to-r from-violet-600 via-fuchsia-600 to-orange-500 hover:brightness-110 text-white font-semibold px-4 py-3 rounded-full shadow-2xl shadow-fuchsia-500/30 transition hover:scale-105 active:scale-95 ${className}`}
        title="Open Gemini Live Chat"
      >
        <Sparkles className="w-4 h-4 animate-pulse" />
        <span className="text-xs tracking-wide">Ask Gemini Live</span>
        {messages.length > 0 && (
          <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded-full">
            {messages.length}
          </span>
        )}
      </button>
    );
  }

  return (
    <div
      className={`fixed bottom-5 right-5 z-[90] glass rounded-2xl shadow-2xl border border-fuchsia-500/30 flex flex-col overflow-hidden animate-fade-up transition-all ${
        expanded
          ? 'w-[min(94vw,640px)] h-[min(86vh,720px)]'
          : 'w-[min(92vw,390px)] h-[min(78vh,540px)]'
      } ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/80 bg-slate-950/60">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-violet-500 via-fuchsia-500 to-orange-500 flex items-center justify-center shadow-md shrink-0">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-bold text-white truncate">{label}</p>
            <p className="text-[10px] text-emerald-400 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Streaming · Context-aware
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setAutoVoice((v) => {
                if (v) stopSpeaking();
                return !v;
              });
            }}
            className={`p-1.5 rounded-lg transition ${
              autoVoice
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
            title={autoVoice ? 'Mute auto voice replies' : 'Read replies aloud'}
          >
            {autoVoice ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={clearChat}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
            title="Clear chat"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60 transition hidden sm:flex"
            title={expanded ? 'Compact' : 'Expand'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60 transition"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center items-center text-center px-2">
            <div className="w-11 h-11 rounded-2xl bg-fuchsia-500/10 border border-fuchsia-500/30 flex items-center justify-center mb-3">
              <Sparkles className="w-5 h-5 text-fuchsia-400" />
            </div>
            <p className="text-sm font-semibold text-white">Hey! Ask me anything.</p>
            <p className="text-[11px] text-slate-400 mt-1 mb-4 max-w-[260px]">
              I can see your current {mode === 'general' ? 'PrepAI workspace' : mode.replace('-', ' ')} context and answer live, just like Gemini.
            </p>
            <div className="w-full space-y-1.5">
              {quickPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendMessage(q)}
                  className="w-full text-left px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 hover:border-fuchsia-500/40 text-slate-300 hover:text-white transition text-[11px]"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, i) => (
            <div
              key={i}
              className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-gradient-to-br from-orange-500/20 to-rose-500/20 border border-orange-500/30 text-slate-100 rounded-br-sm'
                    : 'bg-slate-950/75 border border-slate-800 text-slate-200 rounded-bl-sm'
                }`}
              >
                {m.role === 'assistant' && !m.text && streaming ? (
                  <span className="flex items-center gap-1.5 text-fuchsia-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Thinking…
                  </span>
                ) : (
                  renderFormattedText(m.text)
                )}
              </div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {/* Error + interim */}
      {(error || interim) && (
        <div className="px-4 pb-1.5 space-y-1">
          {interim && (
            <p className="text-[11px] italic text-fuchsia-300 truncate">
              Hearing: {interim}
            </p>
          )}
          {error && <p className="text-[11px] text-rose-400">{error}</p>}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-3 border-t border-slate-800/80 bg-slate-950/60 flex items-center gap-2"
      >
        <button
          type="button"
          onClick={toggleMic}
          className={`p-2 rounded-xl border transition shrink-0 ${
            listening
              ? 'bg-red-500/20 border-red-500 text-red-400 animate-pulse'
              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
          }`}
          title={listening ? 'Stop mic' : 'Voice input'}
        >
          {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Gemini anything live…"
          className="flex-1 bg-slate-900/90 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-fuchsia-500"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          className="p-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 hover:brightness-110 text-white transition disabled:opacity-40 shrink-0"
          title="Send"
        >
          {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </button>
      </form>
    </div>
  );
}
