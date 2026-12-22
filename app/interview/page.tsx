'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Sparkles, Mic, MicOff, Send, Volume2, VolumeX, SkipForward, FileText, Briefcase, UserRound, GraduationCap, Gauge, Signal, ClipboardCheck, CheckCircle2, TrendingUp, Target, HeartHandshake, History, Phone, MessageSquare, Loader2 } from 'lucide-react';
import { speak, stopSpeaking, loadVoices, preloadKokoro, kokoroReady, unlockSpeech } from '@/lib/speech';
import { SpeechRecognizer, mergeSpokenText } from '@/lib/asr';
import LiveCallStage from '@/components/LiveCallStage';
import SessionGuard from '@/components/SessionGuard';
import { computeMetricsFromUserText } from '@/lib/metrics';

const ROLE_PRESETS: { label: string; jd: string }[] = [
  {
    label: 'General / Any Background',
    jd: 'General / Open Interview — adapt completely to the candidate’s actual background (tech OR non-tech: fresher, business, arts, commerce, science, HR, marketing, finance, etc.). Do NOT assume React, Next.js, or coding unless they bring it up.',
  },
  {
    label: 'Business / HR / Mgmt',
    jd: 'Business, HR, or Management — communication, teamwork, leadership, problem solving, stakeholder management, conflict resolution, and real-life scenarios.',
  },
  {
    label: 'Marketing / Sales',
    jd: 'Marketing & Sales — customer understanding, communication, persuasion, campaigns, targets, brand positioning, and handling objections.',
  },
  {
    label: 'Finance / Accounting',
    jd: 'Finance & Accounting — financial fundamentals, budgeting, analysis, accuracy, business judgment, Excel/reporting, and ethics.',
  },
  {
    label: 'Operations / Support',
    jd: 'Operations & Customer Support — prioritization, handling pressure, process improvement, customer empathy, communication, and execution.',
  },
  {
    label: 'Frontend Engineer',
    jd: 'Frontend Engineer — React, Next.js, TypeScript, performance optimization, accessibility, component architecture.',
  },
  {
    label: 'Backend Engineer',
    jd: 'Backend Engineer — Node.js/Python, REST & GraphQL APIs, databases (SQL/NoSQL), system design, scalability, caching.',
  },
  {
    label: 'Full-Stack Engineer',
    jd: 'Full-Stack Engineer — end-to-end product delivery, React + Node.js, databases, auth, deployment, CI/CD.',
  },
  {
    label: 'Data Scientist',
    jd: 'Data Scientist — Python, pandas, ML model building, statistics, experimentation, communicating insights.',
  },
  {
    label: 'Product Manager',
    jd: 'Product Manager — product strategy, roadmaps, prioritization, working with cross-functional teams, metrics-driven decisions.',
  },
];

export default function InterviewRoomPage() {
  const [step, setStep] = useState<'setup' | 'interview'>('setup');
  const [resume, setResume] = useState('');
  const [jd, setJd] = useState('');
  const [skills, setSkills] = useState('');
  const [mode, setMode] = useState<'role' | 'profile' | 'manual'>('role');
  const [selectedRole, setSelectedRole] = useState(ROLE_PRESETS[0].label);
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [currentLevel, setCurrentLevel] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profile, setProfile] = useState<{ targetRole?: string; resumeText?: string; jdText?: string } | null>(null);
  const askedRef = React.useRef<string[]>([]);
  const questionIndexRef = React.useRef(0);
  const [report, setReport] = useState<any>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [style, setStyle] = useState<'friendly' | 'real'>('real');
  const [pastSessions, setPastSessions] = useState<{ overall: number; technical: number; communication: number; confidence: number; weakness?: string; date: string }[]>([]);

  const MAX_QUESTIONS = 7;

  const [messages, setMessages] = useState<{ role: string; text: string }[]>([]);
  const [input, setInput] = useState('');
  const [interim, setInterim] = useState(''); // live partial text while speaking
  const [isRecording, setIsRecording] = useState(false);
  const [asrError, setAsrError] = useState('');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false); // mute interviewer voice
  const voiceMutedRef = React.useRef(false);
  const [loading, setLoading] = useState(false);
  const [sessionView, setSessionView] = useState<'call' | 'text'>('call');
  const [ending, setEnding] = useState(false);
  const endingRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const messagesRef = React.useRef<{ role: string; text: string }[]>([]);
  messagesRef.current = messages;

  // Improved speech recognizer (continuous, auto-restart, interim results,
  // pauses while the interviewer speaks so TTS is not transcribed back)
  const recognizerRef = React.useRef<SpeechRecognizer | null>(null);
  const getRecognizer = () => {
    if (!recognizerRef.current) {
      recognizerRef.current = new SpeechRecognizer({
        onFinal: (chunk) => {
          setInterim('');
          setInput((prev: string) => mergeSpokenText(prev, chunk));
        },
        onInterim: (partial) => setInterim(partial),
        onStateChange: (listening) => setIsRecording(listening),
        onError: (msg) => setAsrError(msg),
      });
    }
    return recognizerRef.current;
  };

  const stopAllMedia = React.useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    recognizerRef.current?.stop();
    stopSpeaking();
    setIsSpeaking(false);
    setIsRecording(false);
    setInterim('');
    if (awayTimerRef.current) {
      clearTimeout(awayTimerRef.current);
      awayTimerRef.current = null;
    }
    wasAwayRef.current = false;
  }, []);

  // Pre-load browser voices + the Kokoro neural TTS model (background download)
  React.useEffect(() => {
    loadVoices();
    unlockSpeech(); // prime the speech engine so the first question isn't swallowed
    preloadKokoro();
    // Stop the mic + any playing audio when leaving the page
    return () => {
      stopAllMedia();
    };
  }, [stopAllMedia]);

  // Load previous interview sessions so the AI can use them as context (scores & growth)
  React.useEffect(() => {
    fetch('/api/sessions', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const logs = (data?.sessions || []).filter((s: any) => s.sessionType === 'interview').slice(0, 10);
        const mapped = logs.map((s: any) => ({
          overall: s.metrics?.overallScore ?? Math.round(((s.metrics?.technicalScore ?? 0) + (s.metrics?.communicationScore ?? 0) + (s.metrics?.confidenceScore ?? 0)) / 3),
          technical: s.metrics?.technicalScore ?? 0,
          communication: s.metrics?.communicationScore ?? 0,
          confidence: s.metrics?.confidenceScore ?? 0,
          weakness: s.report?.improvements || '',
          date: new Date(s.createdAt).toLocaleDateString(),
        }));
        setPastSessions(mapped.reverse()); // oldest first so the AI sees the arc
      })
      .catch(() => { });
  }, []);

  const speakText = (text: string) => {
    // Respect the mute toggle — skip TTS entirely when muted
    if (voiceMutedRef.current || !text) return;
    // Pause the mic while the interviewer talks so TTS isn't transcribed back
    const wasListening = recognizerRef.current?.isListening ?? false;
    if (wasListening) recognizerRef.current?.pauseForSpeech();
    // Kokoro interviewer voice (falls back to browser voice while loading)
    speak(text, {
      gender: 'male',
      rate: 1.15,
      kokoroVoice: kokoroReady() ? 'am_michael' : undefined,
      onStart: () => setIsSpeaking(true),
      onEnd: () => {
        setIsSpeaking(false);
        if (wasListening) recognizerRef.current?.resumeAfterSpeech();
      },
    });
  };

  // React when the candidate wanders off mid-interview: after a couple of
  // seconds away, the interviewer calls them back out; when they return,
  // acknowledge it and steer straight back into the question.
  const awayTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasAwayRef = React.useRef(false);
  const awayNudges = [
    "Hello? Are you still with me? I'd like your full attention for this — it counts.",
    "Hey, don't wander off on me. Where were we — ah yes, my question still stands.",
    "I'll assume that was a connection blip. Eyes back on the prize, please.",
    "Still there? Interviewers notice when candidates disappear, you know.",
  ];
  const returnLines = [
    "There you are. Let's not lose the thread — pick up where you left off.",
    "Welcome back. Now, where were we in your answer?",
    "Good, you're back. No more detours — the question's still open.",
  ];
  React.useEffect(() => {
    // Only give strict "don't leave the tab" nudges in Real Interviewer mode.
    // Friendly Mode stays relaxed so users can communicate normally.
    if (step !== 'interview' || style === 'friendly') return;
    const wentAway = () => {
      if (awayTimerRef.current) clearTimeout(awayTimerRef.current);
      // Only nudge if they stay gone for 2s — quick alt-tabs shouldn't nag
      awayTimerRef.current = setTimeout(() => {
        awayTimerRef.current = null;
        if (document.hidden || document.visibilityState !== 'visible') {
          wasAwayRef.current = true;
          speakText(awayNudges[Math.floor(Math.random() * awayNudges.length)]);
        }
      }, 2000);
    };
    const cameBack = () => {
      if (awayTimerRef.current) {
        clearTimeout(awayTimerRef.current);
        awayTimerRef.current = null;
      }
      if (wasAwayRef.current) {
        wasAwayRef.current = false;
        setTimeout(() => speakText(returnLines[Math.floor(Math.random() * returnLines.length)]), 600);
      }
    };
    const onVis = () => (document.hidden ? wentAway() : cameBack());
    window.addEventListener('blur', wentAway);
    window.addEventListener('focus', cameBack);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('blur', wentAway);
      window.removeEventListener('focus', cameBack);
      document.removeEventListener('visibilitychange', onVis);
      if (awayTimerRef.current) clearTimeout(awayTimerRef.current);
    };
  }, [step, style]);

  const toggleVoiceMute = () => {
    setVoiceMuted((v) => {
      const next = !v;
      voiceMutedRef.current = next;
      if (next) {
        stopSpeaking(); // cut off the interviewer mid-sentence
        setIsSpeaking(false);
      }
      return next;
    });
  };

  // Mic stays on until the user clicks to stop it (continuous mode with auto-restart)
  const toggleListening = () => {
    setAsrError('');
    const rec = getRecognizer();
    if (rec.isListening) {
      rec.stop(); // fully stop — user turned mic off
      setInterim('');
    } else {
      rec.start();
    }
  };

  const loadProfile = async () => {
    setProfileLoading(true);
    setProfileError('');
    try {
      const res = await fetch('/api/profile');
      if (!res.ok) throw new Error('Please sign in and save your profile first (via the Profile page).');
      const data = await res.json();
      if (!data?.profile || (!data.profile.resumeText && !data.profile.jdText && !data.profile.targetRole)) {
        throw new Error('Your profile is empty — fill it in on the Profile page first.');
      }
      setProfile(data.profile);
    } catch (err: any) {
      setProfileError(err.message);
    } finally {
      setProfileLoading(false);
    }
  };

  // Resolve the effective resume/JD for the chosen mode
  const resolveContext = () => {
    if (mode === 'profile' && profile) {
      let profileJd = profile.jdText || profile.targetRole || 'General Software Engineer';
      if (skills.trim()) profileJd += `\n\nKey skills to focus interview questions on: ${skills.trim()}`;
      return { resume: profile.resumeText || 'Not provided', jd: profileJd };
    }
    if (mode === 'role') {
      const preset = ROLE_PRESETS.find((r) => r.label === selectedRole);
      let roleJd = preset?.jd || selectedRole;
      if (jd.trim()) roleJd += `\n\nPasted job description: ${jd.trim()}`;
      if (skills.trim()) roleJd += `\n\nKey skills to focus interview questions on: ${skills.trim()}`;
      return { resume: resume || 'Not provided yet — ask the candidate naturally about their background (never assume coding or any specific stack).', jd: roleJd };
    }
    const manualJd = skills.trim() ? `${jd.trim()}\n\nKey skills to focus interview questions on: ${skills.trim()}` : jd;
    return { resume, jd: manualJd };
  };

  const startInterview = async (e: React.FormEvent, viewOverride?: 'call' | 'text') => {
    e.preventDefault();
    if (viewOverride) setSessionView(viewOverride);
    unlockSpeech();
    setStep('interview');
    setLoading(true);
    setEnding(false);
    endingRef.current = false;
    setReport(null);
    setMessages([]);
    askedRef.current = [];
    questionIndexRef.current = 0;

    const ctx = resolveContext();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          resumeContext: ctx.resume,
          jdContext: ctx.jd,
          userResponse: "Hello, I am ready for the interview based on my resume and the job description.",
          conversationHistory: [],
          askedQuestions: [],
          questionIndex: 0,
          difficulty,
          style,
          skills,
          expressive: false,
          pastSessions: pastSessions.slice(-5)
        })
      });
      const data = await res.json();
      if (endingRef.current) return;
      const initialQ = data.nextQuestion || "To start, could you tell me a bit about yourself and your background?";
      setCurrentLevel(data.currentLevel || 'easy');
      askedRef.current = [initialQ];
      questionIndexRef.current = 1;
      setMessages([{ role: 'interviewer', text: initialQ }]);
      speakText(initialQ);
    } catch (err: any) {
      if (err?.name === 'AbortError' || endingRef.current) return;
      const fallbackQ = "Let's begin. Could you tell me about yourself and your background?";
      setCurrentLevel('easy');
      askedRef.current = [fallbackQ];
      questionIndexRef.current = 1;
      setMessages([{ role: 'interviewer', text: fallbackQ }]);
      speakText(fallbackQ);
    } finally {
      if (!endingRef.current) setLoading(false);
    }
  };

  const endInterview = async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setEnding(true);
    setLoading(true);
    stopAllMedia();

    const finalMessages = [...messagesRef.current];
    const ctx = resolveContext();
    let finalReport: any = null;

    try {
      const res = await fetch('/api/interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resumeContext: ctx.resume,
          jdContext: ctx.jd,
          userResponse: '[Candidate ended the call]',
          conversationHistory: finalMessages,
          askedQuestions: askedRef.current,
          questionIndex: questionIndexRef.current,
          difficulty,
          style,
          skills,
          expressive: false,
          pastSessions: pastSessions.slice(-5),
          forceReport: true,
        }),
      });
      const data = await res.json();
      if (data?.report) finalReport = data.report;
    } catch { }

    if (!finalReport) {
      const computed = computeMetricsFromUserText(
        finalMessages.filter((m) => m.role !== 'interviewer').map((m) => m.text),
        style === 'friendly' ? 'call' : 'interview',
      );
      finalReport = {
        overallScore: computed.overallScore,
        technicalScore: computed.technicalScore,
        communicationScore: computed.communicationScore,
        confidenceScore: computed.confidenceScore,
        summary: computed.summary,
        progress: pastSessions.length > 0 ? 'Calculated from your live conversation — keep climbing!' : 'First session logged — baseline calculated from your conversation!',
        strengths: computed.strengths,
        improvements: computed.improvements,
        questionFeedback: [],
      };
    }

    setReport(finalReport);
    setLoading(false);
    setEnding(false);
    endingRef.current = false;

    setSavingReport(true);
    try {
      await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionType: 'interview',
          transcript: finalMessages.map((m) => ({ sender: m.role === 'interviewer' ? 'Interviewer' : 'You', message: m.text })),
          metrics: {
            technicalScore: finalReport.technicalScore ?? 0,
            communicationScore: finalReport.communicationScore ?? 0,
            confidenceScore: finalReport.confidenceScore ?? 0,
          },
          report: {
            overallScore: finalReport.overallScore,
            summary: finalReport.summary,
            progress: finalReport.progress,
            strengths: finalReport.strengths,
            improvements: finalReport.improvements,
          },
        }),
      });
    } catch { }
    setSavingReport(false);
  };

  const handleSendMessage = async (userAnswer?: string, forceEnd = false) => {
    if (forceEnd) {
      await endInterview();
      return;
    }
    const msgToSend = userAnswer ?? input;
    if (!msgToSend.trim() || loading || endingRef.current) return;

    stopSpeaking(); // cut the interviewer off as soon as you answer
    setIsSpeaking(false);
    setInterim('');
    recognizerRef.current?.resetTranscript(); // start fresh for the next answer
    setInput('');
    const updatedMessages = [...messagesRef.current, { role: 'user', text: msgToSend }];
    messagesRef.current = updatedMessages;
    setMessages(updatedMessages);
    setLoading(true);

    // After the last (7th) answer in Real mode, automatically wrap up & generate report.
    // Friendly Mode is open-ended so users can chat as long as they like.
    if (style !== 'friendly' && questionIndexRef.current >= MAX_QUESTIONS) {
      messagesRef.current = updatedMessages;
      await endInterview();
      return;
    }

    const ctx = resolveContext();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          resumeContext: ctx.resume,
          jdContext: ctx.jd,
          userResponse: msgToSend,
          conversationHistory: updatedMessages,
          askedQuestions: askedRef.current,
          questionIndex: questionIndexRef.current,
          difficulty,
          style,
          skills,
          expressive: false,
          pastSessions: pastSessions.slice(-5),
        })
      });
      const data = await res.json();
      if (endingRef.current) return;

      if (data.finished && data.report) {
        stopAllMedia();
        setReport(data.report);
        return;
      }

      const nextQ = data.nextQuestion || "Can you explain your approach to handling scalability and edge cases?";
      setCurrentLevel(data.currentLevel || '');
      askedRef.current = [...askedRef.current, nextQ];
      questionIndexRef.current += 1;
      setMessages(prev => [...prev, { role: 'interviewer', text: nextQ }]);
      speakText(nextQ);
    } catch (err: any) {
      if (err?.name === 'AbortError' || endingRef.current) return;
      const fallbackNext = "Let's move on — how would you approach scaling that solution if usage jumped 10x?";
      setMessages(prev => [...prev, { role: 'interviewer', text: fallbackNext }]);
      speakText(fallbackNext);
    } finally {
      if (!endingRef.current) setLoading(false);
    }
  };

  if (step === 'setup') {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center font-sans relative">
        <div className="max-w-xl w-full glass rounded-2xl p-8 shadow-2xl relative z-10 animate-fade-up">
          <div className="absolute -top-20 -right-20 w-56 h-56 bg-orange-500/10 rounded-full blur-3xl"></div>
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-orange-500/10 text-orange-400 rounded-xl border border-orange-500/25">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gradient">Setup Your AI Mock Interview</h1>
              <p className="text-xs text-slate-400">Provide context so Gemini can tailor questions precisely to you.</p>
            </div>
          </div>

          {/* Mode selector */}
          <div className="grid grid-cols-3 gap-2 mb-5">
            {([
              { id: 'role', label: 'Pick a Role', icon: <Briefcase className="w-3.5 h-3.5" /> },
              { id: 'profile', label: 'My Profile', icon: <UserRound className="w-3.5 h-3.5" /> },
              { id: 'manual', label: 'Manual Entry', icon: <FileText className="w-3.5 h-3.5" /> },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => { setMode(m.id); if (m.id === 'profile' && !profile) loadProfile(); }}
                className={`flex items-center justify-center gap-1.5 text-xs font-medium py-2.5 rounded-xl border transition ${mode === m.id
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600'
                  }`}
              >
                {m.icon} {m.label}
              </button>
            ))}
          </div>

          {/* Style selector */}
          <div className="mb-4">
            <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
              <HeartHandshake className="w-4 h-4 text-orange-400" /> Interview Style
            </label>
            <div className="grid grid-cols-2 gap-2">
              {([
                { id: 'friendly', label: 'Friendly Coach', desc: 'Talk completely normally like a friend — casual chat, off-topic questions, hints, and zero question limit. End anytime for feedback.' },
                { id: 'real', label: 'Real Interviewer', desc: 'Strict, professional hiring-style interview. Off-topic questions get gently deflected.' },
              ] as const).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStyle(s.id)}
                  className={`text-left px-3 py-2.5 rounded-xl border transition ${style === s.id
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600'
                    }`}
                >
                  <span className="block text-xs font-semibold">{s.label}</span>
                  <span className="block text-[10px] text-slate-500 mt-0.5 leading-snug">{s.desc}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Past performance / profile-building card */}
          {pastSessions.length > 0 && (
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 mb-4 text-xs">
              <span className="text-[10px] uppercase tracking-wider text-orange-400 font-semibold flex items-center gap-1.5 mb-2">
                <History className="w-3.5 h-3.5" /> Your Interview Progress ({pastSessions.length} session{pastSessions.length > 1 ? 's' : ''})
              </span>
              <div className="flex items-end gap-1.5 h-14">
                {pastSessions.slice(-8).map((s, i) => (
                  <div key={i} className="flex-1 flex flex-col items-center gap-1" title={`Overall ${s.overall} · ${s.date}`}>
                    <div className="w-full bg-gradient-to-t from-orange-600 to-orange-400 rounded-t" style={{ height: `${Math.max(8, s.overall)}%` }} />
                    <span className="text-[9px] text-slate-500">{s.overall}</span>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 mt-2">Your score history is fed into every interview so the AI tracks your growth and targets your weak areas.</p>
            </div>
          )}

          {/* Difficulty selector */}
          <div className="mb-4">
            <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
              <Gauge className="w-4 h-4 text-orange-400" /> Difficulty Level
            </label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { id: 'easy', label: 'Easy', desc: 'Warm & foundational' },
                { id: 'medium', label: 'Medium', desc: 'Balanced & probing' },
                { id: 'hard', label: 'Hard', desc: 'Senior stress-test' },
              ] as const).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setDifficulty(d.id)}
                  className={`text-left px-3 py-2.5 rounded-xl border transition ${difficulty === d.id
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600'
                    }`}
                >
                  <span className="block text-xs font-semibold">{d.label}</span>
                  <span className="block text-[10px] text-slate-500 mt-0.5">{d.desc}</span>
                </button>
              ))}
            </div>
            <p className="text-[10px] text-slate-500 mt-2">The interview always starts with a natural warm-up and ramps up gradually — it never jumps straight to hard topics.</p>
          </div>

          <form onSubmit={startInterview} className="space-y-4">
            {mode === 'role' && (
              <div>
                <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
                  <GraduationCap className="w-4 h-4 text-orange-400" /> Target Role
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {ROLE_PRESETS.map((r) => (
                    <button
                      key={r.label}
                      type="button"
                      onClick={() => setSelectedRole(r.label)}
                      className={`text-xs text-left px-3 py-2.5 rounded-xl border transition ${selectedRole === r.label
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600'
                        }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-slate-500 mt-2">Questions will target the {selectedRole} track. Optionally paste a JD, add skills, or resume context below.</p>
                <textarea
                  rows={3}
                  value={jd}
                  onChange={(e) => setJd(e.target.value)}
                  placeholder="(Optional) Paste the job description for this role to tailor questions to it..."
                  className="w-full mt-2 bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                />
                <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5 mt-3">
                  <Sparkles className="w-4 h-4 text-orange-400" /> Key Skills to be asked about
                </label>
                <input
                  type="text"
                  value={skills}
                  onChange={(e) => setSkills(e.target.value)}
                  placeholder="e.g. communication, leadership, Excel, marketing, Python, React..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                />
                <textarea
                  rows={3}
                  value={resume}
                  onChange={(e) => setResume(e.target.value)}
                  placeholder="(Optional) Paste resume highlights for personalised questions..."
                  className="w-full mt-3 bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                />
              </div>
            )}

            {mode === 'profile' && (
              <div className="text-xs space-y-2">
                <div>
                  <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
                    <Sparkles className="w-4 h-4 text-orange-400" /> Key Skills to be asked about (optional)
                  </label>
                  <input
                    type="text"
                    value={skills}
                    onChange={(e) => setSkills(e.target.value)}
                    placeholder="e.g. communication, leadership, Excel, marketing, Python, React..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
                {profileLoading ? (
                  <div className="text-slate-400 py-6 text-center">Loading your profile…</div>
                ) : profileError ? (
                  <div className="text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3">{profileError}</div>
                ) : profile ? (
                  <div className="space-y-2">
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-[10px] uppercase tracking-wider text-orange-400 font-semibold">Role</span>
                      <p className="text-slate-300 mt-1">{profile.targetRole || 'Not set'}</p>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-[10px] uppercase tracking-wider text-orange-400 font-semibold">Resume</span>
                      <p className="text-slate-300 mt-1 line-clamp-3">{profile.resumeText || 'Not set'}</p>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-[10px] uppercase tracking-wider text-orange-400 font-semibold">JD</span>
                      <p className="text-slate-300 mt-1 line-clamp-3">{profile.jdText || 'Not set'}</p>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {mode === 'manual' && (
              <>
                <div>
                  <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
                    <Sparkles className="w-4 h-4 text-orange-400" /> Key Skills to be asked about
                  </label>
                  <input
                    type="text"
                    value={skills}
                    onChange={(e) => setSkills(e.target.value)}
                    placeholder="e.g. communication, leadership, Excel, marketing, Python, React..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
                    <Briefcase className="w-4 h-4 text-orange-400" /> Target Job Description / Role
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={jd}
                    onChange={(e) => setJd(e.target.value)}
                    placeholder="Paste job description or specify target role..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-medium text-slate-300 flex items-center gap-2 mb-1.5">
                    <FileText className="w-4 h-4 text-orange-400" /> Resume Summary / Key Experience
                  </label>
                  <textarea
                    rows={4}
                    required
                    value={resume}
                    onChange={(e) => setResume(e.target.value)}
                    placeholder="Paste your resume highlights, tech stack, and previous projects..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
              <button
                type="submit"
                onClick={() => setSessionView('call')}
                className="w-full bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 text-slate-950 font-semibold py-3 rounded-xl transition shadow-lg shadow-orange-500/30 text-sm flex items-center justify-center gap-2"
              >
                <Phone className="w-4 h-4" /> Start Live Voice Call
              </button>
              <button
                type="button"
                onClick={(e) => startInterview(e as any, 'text')}
                className="w-full glass hover:bg-slate-800/60 text-slate-100 font-semibold py-3 rounded-xl transition text-sm flex items-center justify-center gap-2 border border-slate-700"
              >
                <MessageSquare className="w-4 h-4 text-orange-400" /> Start Text / Hybrid
              </button>
            </div>
            <p className="text-[10px] text-slate-500 text-center">You can switch between Live Call and Text mode anytime during the interview.</p>
          </form>
        </div>
      </div>
    );
  }

  // ---- Ending / generating report overlay ----
  if (step === 'interview' && ending) {
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="text-center glass rounded-2xl px-10 py-10 relative z-10 animate-fade-up">
          <Loader2 className="w-10 h-10 animate-spin text-orange-400 mx-auto mb-4" />
          <h2 className="text-lg font-bold text-white">Call ended</h2>
          <p className="text-xs text-slate-400 mt-1">Preparing your personalized interview report…</p>
        </div>
      </div>
    );
  }

  // ---- Final evaluation report screen ----
  if (step === 'interview' && report) {
    const scoreRow = (label: string, v: number, icon: React.ReactNode) => (
      <div className="glass rounded-xl p-4 text-center">
        <div className="flex items-center justify-center gap-1.5 text-orange-400 mb-1">{icon}<span className="text-lg font-bold text-white">{v}</span></div>
        <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      </div>
    );
    return (
      <div className="min-h-screen aurora text-slate-100 p-8 flex items-center justify-center relative">
        <div className="max-w-2xl w-full glass rounded-2xl p-8 shadow-2xl relative z-10 animate-fade-up">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-emerald-500/10 text-emerald-400 rounded-xl ring-1 ring-emerald-500/30"><ClipboardCheck className="w-6 h-6" /></div>
            <div>
              <h1 className="text-xl font-bold text-gradient">Interview Report</h1>
              <p className="text-xs text-slate-400">{MAX_QUESTIONS} questions evaluated · saved to your history</p>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2 mb-5">
            {scoreRow('Overall', report.overallScore ?? 0, <Target className="w-3.5 h-3.5" />)}
            {scoreRow('Role / Depth', report.technicalScore ?? 0, <Signal className="w-3.5 h-3.5" />)}
            {scoreRow('Comms', report.communicationScore ?? 0, <Volume2 className="w-3.5 h-3.5" />)}
            {scoreRow('Confidence', report.confidenceScore ?? 0, <TrendingUp className="w-3.5 h-3.5" />)}
          </div>
          {report.summary && <p className="text-sm text-slate-300 leading-relaxed mb-4">{report.summary}</p>}
          {report.progress && (
            <div className="bg-cyan-500/10 border border-cyan-500/25 rounded-xl p-3 text-xs text-slate-300 mb-3">
              <span className="font-semibold text-cyan-400 flex items-center gap-1.5 mb-1"><History className="w-3.5 h-3.5" /> Progress vs Previous Sessions</span>{report.progress}
            </div>
          )}
          {report.strengths && (
            <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-3 text-xs text-slate-300 mb-3">
              <span className="font-semibold text-emerald-400 flex items-center gap-1.5 mb-1"><CheckCircle2 className="w-3.5 h-3.5" /> Strengths</span>{report.strengths}
            </div>
          )}
          {report.improvements && (
            <div className="bg-orange-500/10 border border-orange-500/25 rounded-xl p-3 text-xs text-slate-300 mb-3">
              <span className="font-semibold text-orange-400 flex items-center gap-1.5 mb-1"><TrendingUp className="w-3.5 h-3.5" /> Improvements</span>{report.improvements}
            </div>
          )}
          {Array.isArray(report.questionFeedback) && report.questionFeedback.length > 0 && (
            <div className="space-y-2 mb-5">
              <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Per-question feedback</span>
              {report.questionFeedback.map((q: any, i: number) => (
                <div key={i} className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 text-xs">
                  <span className="text-orange-400 font-semibold">Q{i + 1}.</span> <span className="text-slate-200">{q.question}</span>
                  <p className="text-slate-400 mt-1">{q.feedback}</p>
                </div>
              ))}
            </div>
          )}
          {savingReport && <p className="text-xs text-slate-500 mb-3">Saving session…</p>}
          <div className="flex gap-3">
            <button onClick={() => { setStep('setup'); setReport(null); setMessages([]); }} className="btn-hot flex-1 bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 text-slate-950 font-semibold py-3 rounded-xl transition shadow-lg shadow-orange-500/30">
              New Interview
            </button>
            <Link href="/dashboard" className="glass hover:bg-slate-800/60 text-slate-200 font-medium py-3 px-5 rounded-xl transition flex items-center">
              <ArrowLeft className="w-4 h-4 mr-2" /> Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ---- Hands-free Live Voice Call view ----
  if (step === 'interview' && sessionView === 'call') {
    const latestQ = messages.filter((m) => m.role === 'interviewer').slice(-1)[0]?.text || '';
    return (
      <div className="min-h-screen aurora text-slate-100 p-4 md:p-6 font-sans relative">
        <SessionGuard active={step === 'interview' && !report && !ending} onEndSession={endInterview} label="interview" />
        <LiveCallStage
          partnerName={style === 'friendly' ? 'Friendly Coach' : 'AI Interviewer'}
          subtitle={
            style === 'friendly'
              ? `Open friendly chat · Turn ${questionIndexRef.current}`
              : `${currentLevel ? currentLevel.toUpperCase() + ' · ' : ''}Q ${Math.min(questionIndexRef.current, MAX_QUESTIONS)} / ${MAX_QUESTIONS}`
          }
          latestAiText={latestQ}
          thinking={loading}
          speaking={isSpeaking}
          speakerMuted={voiceMuted}
          onToggleSpeakerMute={toggleVoiceMute}
          onInterrupt={() => {
            stopSpeaking();
            setIsSpeaking(false);
          }}
          onSendSpeech={(spoken) => handleSendMessage(spoken)}
          onSwitchToText={() => setSessionView('text')}
          onEndCall={endInterview}
          ending={ending}
          orbAccent="orange"
          transcript={messages.map((m, i) => ({
            id: i,
            label: m.role === 'interviewer' ? 'Interviewer' : 'You',
            text: m.text,
            isUser: m.role !== 'interviewer',
          }))}
          extraControl={
            <button
              type="button"
              onClick={() => handleSendMessage('[Skipped Question]')}
              disabled={loading}
              className="text-xs glass hover:bg-slate-800/60 text-slate-200 px-3 py-2 rounded-xl transition flex items-center gap-1.5 disabled:opacity-40"
              title="Skip to next question"
            >
              <SkipForward className="w-3.5 h-3.5 text-orange-400" />
              <span className="hidden sm:inline">Skip</span>
            </button>
          }
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen aurora text-slate-100 p-6 md:p-8 font-sans relative">
      <SessionGuard active={step === 'interview' && !report && !ending} onEndSession={endInterview} label="interview" />
      <div className="relative z-10 flex items-center justify-between mb-6 pb-4 border-b border-slate-900 flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <button type="button" onClick={() => window.history.back()} title="End or continue session" className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white transition">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <span className="text-xs font-semibold text-orange-400 uppercase tracking-wider">Mock Interview Session</span>
            <h1 className="text-xl font-bold text-gradient">AI Voice & Context Engine</h1>
          </div>
          {currentLevel && (
            <span className={`flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold px-2.5 py-1 rounded-full border ${currentLevel === 'hard'
              ? 'bg-rose-500/15 border-rose-500/40 text-rose-400'
              : currentLevel === 'medium'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                : 'bg-emerald-500/15 border-emerald-500/40 text-orange-400'
              }`}>
              <Signal className="w-3.5 h-3.5" /> {currentLevel}
            </span>
          )}
          <span className="text-[10px] uppercase tracking-wider font-semibold px-2.5 py-1 rounded-full border border-slate-700 text-slate-300">
            {style === 'friendly'
              ? `Friendly Chat · #${questionIndexRef.current}`
              : `Q ${Math.min(questionIndexRef.current, MAX_QUESTIONS)} / ${MAX_QUESTIONS}`}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => {
              recognizerRef.current?.stop();
              setSessionView('call');
            }}
            className="bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-emerald-300 px-3.5 py-2 rounded-xl text-xs flex items-center gap-1.5 transition font-semibold"
          >
            <Phone className="w-3.5 h-3.5" /> Live Call Mode
          </button>
          <button
            type="button"
            onClick={() => handleSendMessage('[Skipped Question]')}
            disabled={loading}
            className="bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-300 px-3.5 py-2 rounded-xl text-xs flex items-center gap-1.5 transition disabled:opacity-40"
          >
            <SkipForward className="w-4 h-4 text-orange-400" /> Skip
          </button>
          <button
            type="button"
            onClick={endInterview}
            disabled={ending}
            title="End call now and get your evaluation report"
            className="bg-gradient-to-r from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-400 text-white px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-rose-500/30 disabled:opacity-50 font-semibold"
          >
            <ClipboardCheck className="w-4 h-4" /> End Call & Report
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="glass card-glow rounded-2xl p-6 relative animate-fade-up">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
              <span className="text-xs bg-orange-950/60 text-orange-400 border border-orange-700/40 px-2.5 py-1 rounded-md font-medium flex items-center gap-2">
                Active Question
                {isSpeaking && (
                  <span className="flex items-end gap-0.5 h-3">
                    {[0, 1, 2].map((i) => (
                      <span key={i} className="eq-bar w-0.5 h-3 bg-emerald-400 rounded-full" style={{ animationDelay: `${i * 0.15}s` }} />
                    ))}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={toggleVoiceMute}
                  className={`text-xs flex items-center gap-1 px-2 py-1 rounded-lg border transition ${voiceMuted ? 'bg-amber-500/15 border-amber-500/40 text-amber-400' : 'border-slate-700 text-orange-400 hover:bg-slate-800/60'}`}
                  title={voiceMuted ? 'Unmute interviewer voice' : 'Mute interviewer voice (text still shown)'}
                >
                  {voiceMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  {voiceMuted ? 'Muted' : 'Voice'}
                </button>
                <button
                  type="button"
                  onClick={() => speakText(messages.filter(m => m.role === 'interviewer').slice(-1)[0]?.text || '')}
                  className="text-xs text-orange-400 hover:underline flex items-center gap-1"
                >
                  <Volume2 className="w-4 h-4" /> Replay
                </button>
              </div>
            </div>
            <h3 className="text-lg md:text-xl font-bold text-white leading-relaxed">
              {messages.filter(m => m.role === 'interviewer').slice(-1)[0]?.text || 'Loading question...'}
            </h3>
          </div>

          <div className="glass rounded-2xl p-6 space-y-4 animate-fade-up" style={{ animationDelay: '0.08s' }}>
            <div className="flex justify-between items-center text-xs text-slate-400">
              <span>Your Answer (Voice or Text)</span>
              <span className={isRecording ? 'text-red-400 flex items-center gap-1' : ''}>
                {isRecording && <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />}
                {isRecording ? 'Listening...' : 'Ready'}
              </span>
            </div>

            {/* Live partial transcription while you speak */}
            {interim && (
              <p className="text-xs text-orange-300/80 italic animate-fade-up">
                <span className="text-[10px] uppercase tracking-wider text-orange-400 mr-2">hearing</span>
                {interim}
              </p>
            )}
            {asrError && (
              <p className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                ⚠ {asrError}
              </p>
            )}

            <form onSubmit={(e) => { e.preventDefault(); handleSendMessage(); }} className="flex items-center gap-3">
              <button
                type="button"
                onClick={toggleListening}
                className={`p-3 rounded-xl border transition ${isRecording ? 'bg-red-500/20 border-red-500 text-red-400 animate-pulse-ring' : 'glass text-slate-300 hover:bg-slate-800/60'}`}
              >
                {isRecording ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
              </button>
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={loading ? "Analyzing response..." : questionIndexRef.current >= MAX_QUESTIONS ? "Final answer — the report follows this one…" : "Type your answer or use the microphone..."}
                disabled={loading}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-200 focus:outline-none focus:border-orange-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={loading}
                className="bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-400 hover:to-rose-400 text-slate-950 font-semibold p-3 rounded-xl transition flex items-center justify-center shadow-lg shadow-orange-500/30 disabled:opacity-50">
                <Send className="w-5 h-5" />
              </button>
            </form>
          </div>
        </div>

        <div className="glass rounded-2xl p-5 flex flex-col h-[500px]">
          <h4 className="text-sm font-semibold text-white mb-3 pb-2 border-b border-slate-800">Session Transcript</h4>
          <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-xs">
            {messages.map((m, i) => (
              <div key={i} className={`p-3 rounded-xl border animate-fade-up ${m.role === 'interviewer' ? 'bg-slate-950/60 border-slate-800 text-slate-300' : 'bg-orange-500/10 border-orange-500/30 text-slate-200 ml-4'}`}>
                <span className="font-semibold block mb-1 text-[10px] uppercase tracking-wider text-orange-400">
                  {m.role === 'interviewer' ? 'Interviewer' : 'You'}
                </span>
                <p className="leading-relaxed">{m.text}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}