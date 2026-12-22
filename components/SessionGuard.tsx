'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ShieldAlert, PhoneOff, Play } from 'lucide-react';

interface SessionGuardProps {
  /** True while a session/call is actively running. */
  active: boolean;
  /** Called when the user explicitly confirms they want to end the session. */
  onEndSession: () => void;
  /** Optional custom label for the session type. */
  label?: string;
}

/**
 * Prevents accidentally leaving a live session:
 *  - Intercepts ALL internal link clicks (<Link> / <a>) in capture phase
 *  - Intercepts browser Back / Forward (popstate)
 *  - Warns before tab close or hard refresh (beforeunload)
 * Shows a clean Continue vs. End Session modal so no navigation happens silently.
 */
export default function SessionGuard({
  active,
  onEndSession,
  label = 'session',
}: SessionGuardProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const pendingHrefRef = useRef<string | null>(null);
  const pushedRef = useRef(false);
  const onEndRef = useRef(onEndSession);
  onEndRef.current = onEndSession;

  const openModal = useCallback((href?: string | null) => {
    pendingHrefRef.current = href ?? null;
    setPromptOpen(true);
  }, []);

  useEffect(() => {
    if (!active) {
      setPromptOpen(false);
      pendingHrefRef.current = null;
      pushedRef.current = false;
      return;
    }

    // Push a guard state onto history so pressing Back stays on this page
    if (!pushedRef.current) {
      try {
        window.history.pushState({ __prepGuard: true }, '', window.location.href);
        pushedRef.current = true;
      } catch {}
    }

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    const handlePopState = () => {
      // Immediately re-push guard state so the user stays in the session
      try {
        window.history.pushState({ __prepGuard: true }, '', window.location.href);
      } catch {}
      openModal(null);
    };

    // Intercept any <a> / <Link> navigation click in capture phase
    const handleClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return;
      if (anchor.target === '_blank') return;

      // Block navigation until user ends the session
      e.preventDefault();
      e.stopPropagation();
      openModal(anchor.href);
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);
    document.addEventListener('click', handleClick, true);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
      document.removeEventListener('click', handleClick, true);
    };
  }, [active, openModal]);

  const handleContinue = () => {
    pendingHrefRef.current = null;
    setPromptOpen(false);
  };

  const handleConfirmEnd = () => {
    pendingHrefRef.current = null;
    setPromptOpen(false);
    onEndRef.current();
  };

  if (!active || !promptOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-6 animate-fade-up"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-w-md w-full glass rounded-2xl p-6 shadow-2xl border border-amber-500/35">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2.5 bg-amber-500/15 text-amber-400 rounded-xl border border-amber-500/30">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Active {label} in progress</h2>
            <p className="text-xs text-slate-400">You cannot leave or switch pages until you end your {label}.</p>
          </div>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed mb-6">
          Do you want to keep going right where you left off, or end this {label} now and get your evaluation report?
        </p>

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={handleContinue}
            className="flex-1 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-semibold py-2.5 px-4 rounded-xl transition flex items-center justify-center gap-2 text-sm shadow-lg shadow-emerald-500/20"
          >
            <Play className="w-4 h-4" /> Continue {label}
          </button>
          <button
            type="button"
            onClick={handleConfirmEnd}
            className="flex-1 bg-rose-500 hover:bg-rose-400 text-white font-semibold py-2.5 px-4 rounded-xl transition flex items-center justify-center gap-2 text-sm shadow-lg shadow-rose-500/30"
          >
            <PhoneOff className="w-4 h-4" /> End {label}
          </button>
        </div>
      </div>
    </div>
  );
}
