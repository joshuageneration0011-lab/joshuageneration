import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Lock,
  Sparkles,
  Mail,
  User,
  Phone,
  AlertTriangle,
  ExternalLink,
  Copy,
  Check,
  Headphones,
  LogOut,
  Clock,
  ShieldCheck,
  BookOpen,
  PartyPopper
} from 'lucide-react';
import { api, resolveApiUrl } from '@/utils/api';
import { cn } from '@/utils/cn';
import type { SdOnboardingSession, SdOnboardingTrack, SdTrackProgress } from '@/types';

const STORAGE_TOKEN_KEY = 'jg_sd_onboarding_token';

interface SonsDaughtersOnboardingPageProps {
  onBack?: () => void;
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export default function SonsDaughtersOnboardingPage({ onBack }: SonsDaughtersOnboardingPageProps) {
  // Public info for visitors before signing in
  const [publicInfo, setPublicInfo] = useState<{
    title: string;
    subtitle: string;
    totalTeachings: number;
    totalTracks: number;
  }>({
    title: "Join Sons & Daughters of Faith",
    subtitle: "Welcome! Follow 3 very simple steps to join the Sons & Daughters of Faith under Apostle Joshua Iyemifokhae (Joshua's Generation).",
    totalTeachings: 8,
    totalTracks: 10
  });

  // Session state
  const [session, setSession] = useState<SdOnboardingSession | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [mode, setMode] = useState<'new' | 'resume'>('new');

  // Step 1: New Applicant Form State
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [hasSpiritualFather, setHasSpiritualFather] = useState<'' | 'no' | 'yes'>('');
  const [understanding, setUnderstanding] = useState('');
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Resume (Returning Applicant) State
  const [resumeEmail, setResumeEmail] = useState('');
  const [resumeCode, setResumeCode] = useState('');
  const [resumeStep, setResumeStep] = useState<'email' | 'code'>('email');
  const [resumeMessage, setResumeMessage] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);

  // Step 2: Audio Player State
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [isMuted, setIsMuted] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [playerNotice, setPlayerNotice] = useState<{ type: 'warn' | 'success' | 'info'; text: string } | null>(null);
  const [savingProgress, setSavingProgress] = useState(false);
  const [copiedWhatsapp, setCopiedWhatsapp] = useState(false);
  const [showReListenList, setShowReListenList] = useState(false);

  // Refs for anti-cheat heartbeat tracking (avoid stale closures in audio event listeners)
  const sessionRef = useRef<SdOnboardingSession | null>(null);
  const activeTrackIdRef = useRef<string | null>(null);
  const lastTickWallMsRef = useRef<number>(0);
  const accumulatedPlaySecRef = useRef<number>(0);
  const maxVerifiedSecRef = useRef<number>(0);
  const heartbeatInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    activeTrackIdRef.current = activeTrackId;
  }, [activeTrackId]);

  // Helper to pick the first unfinished track for a loaded session
  const pickInitialTrack = useCallback((sess: SdOnboardingSession) => {
    const unfinished = sess.tracks.find(t => !sess.progress[t.trackId]?.completed);
    const chosen = unfinished || sess.tracks[0] || null;
    if (chosen) {
      setActiveTrackId(chosen.trackId);
      const saved = sess.progress[chosen.trackId];
      maxVerifiedSecRef.current = saved?.completed
        ? (saved.durationSeconds || chosen.durationSeconds || 0)
        : (saved?.listenedSeconds || 0);
      setCurrentTime(saved?.lastPositionSeconds || 0);
      setAudioDuration(saved?.durationSeconds || chosen.durationSeconds || 0);
    }
  }, []);

  // Load public metadata + auto-restore session from ?token= or localStorage
  useEffect(() => {
    document.title = "Join Sons & Daughters of Faith - Joshua's Generation";
    let cancelled = false;

    async function init() {
      try {
        const pub = await api.getSdOnboardingPublic();
        if (!cancelled && pub) {
          setPublicInfo({
            title: pub.title || "Join Sons & Daughters of Faith",
            subtitle: pub.subtitle || "",
            totalTeachings: pub.totalTeachings || 8,
            totalTracks: pub.totalTracks || 10
          });
        }
      } catch {
        // Keep friendly defaults
      }

      const params = new URLSearchParams(window.location.search);
      const urlToken = (params.get('token') || '').trim();
      const savedToken = (localStorage.getItem(STORAGE_TOKEN_KEY) || '').trim();
      const tokenToTry = urlToken || savedToken;

      if (tokenToTry) {
        try {
          const sess = await api.getSdOnboardingSession(tokenToTry);
          if (!cancelled && sess && sess.token) {
            localStorage.setItem(STORAGE_TOKEN_KEY, sess.token);
            setSession(sess);
            pickInitialTrack(sess);
            // Clean ?token= from address bar once stored so it looks tidy
            if (urlToken) {
              try {
                window.history.replaceState({}, '', window.location.pathname);
              } catch {}
            }
          }
        } catch {
          if (savedToken && !urlToken) {
            localStorage.removeItem(STORAGE_TOKEN_KEY);
          }
        }
      }

      if (!cancelled) setInitializing(false);
    }

    init();
    return () => {
      cancelled = true;
    };
  }, [pickInitialTrack]);

  const activeTrack: SdOnboardingTrack | null = session
    ? (session.tracks.find(t => t.trackId === activeTrackId) || session.tracks[0] || null)
    : null;

  const activeProgress: SdTrackProgress | undefined = session && activeTrack
    ? session.progress[activeTrack.trackId]
    : undefined;

  // Send verified listening heartbeat to backend
  const flushHeartbeat = useCallback(async (force = false) => {
    const sess = sessionRef.current;
    const trackId = activeTrackIdRef.current;
    const audio = audioRef.current;
    if (!sess || !trackId || !audio) return;
    if (heartbeatInFlightRef.current && !force) return;

    const delta = Math.floor(accumulatedPlaySecRef.current);
    if (!force && delta < 12) return;

    const currentPos = Math.floor(audio.currentTime || 0);
    const dur = Math.floor(audio.duration || 0);
    const playingNow = !audio.paused && !audio.ended;
    const mutedNow = audio.muted || audio.volume === 0;

    // Reset accumulator right before sending so we don't double-count
    accumulatedPlaySecRef.current = 0;
    heartbeatInFlightRef.current = true;
    setSavingProgress(true);

    try {
      const res = await api.sendSdListeningHeartbeat({
        token: sess.token,
        trackId,
        currentTime: currentPos,
        durationSeconds: dur,
        deltaSeconds: delta,
        isPlaying: playingNow || delta > 0,
        playbackRate: audio.playbackRate || 1,
        muted: mutedNow
      });

      if (res && res.success) {
        maxVerifiedSecRef.current = res.completed
          ? (res.durationSeconds || dur)
          : Math.max(maxVerifiedSecRef.current, res.listenedSeconds);

        setSession(prev => {
          if (!prev) return prev;
          const updatedProgress: Record<string, SdTrackProgress> = {
            ...prev.progress,
            [res.trackId]: {
              listenedSeconds: res.listenedSeconds,
              lastPositionSeconds: res.lastPositionSeconds,
              durationSeconds: res.durationSeconds,
              completed: res.completed
            }
          };
          return {
            ...prev,
            progress: updatedProgress,
            completedCount: res.completedCount,
            totalTracks: res.totalTracks,
            completedAll: res.completedAll,
            whatsappUrl: res.whatsappUrl || prev.whatsappUrl,
            applicant: {
              ...prev.applicant,
              status: res.completedAll ? 'completed' : prev.applicant.status
            }
          };
        });

        if (res.justCompletedAll) {
          setPlayerNotice({
            type: 'success',
            text: 'Congratulations! You finished ALL teachings! Your WhatsApp Group link is now unlocked!'
          });
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (res.justCompletedTrack) {
          setPlayerNotice({
            type: 'success',
            text: 'Well done! This teaching is now marked COMPLETED. You can move to the next teaching!'
          });
        }
      }
    } catch {
      // Restore delta so next beat retries smoothly on flaky mobile networks
      accumulatedPlaySecRef.current += delta;
    } finally {
      heartbeatInFlightRef.current = false;
      setSavingProgress(false);
    }
  }, []);

  // Periodic 15-second heartbeat loop while playing
  useEffect(() => {
    if (!isPlaying || !session) return;
    lastTickWallMsRef.current = Date.now();

    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio || audio.paused || audio.ended) return;

      // Enforce allowed playback speed (1x, 1.5x, or 2x max)
      const allowedRate = playbackRate === 2 ? 2 : playbackRate === 1.5 ? 1.5 : 1;
      if (Math.abs(audio.playbackRate - allowedRate) > 0.05) {
        audio.playbackRate = allowedRate;
      }

      // Enforce unmuted listening
      if (audio.muted || audio.volume === 0) {
        setIsMuted(true);
        setPlayerNotice({
          type: 'warn',
          text: 'Your sound is muted! Please turn on your sound so your listening counts.'
        });
        lastTickWallMsRef.current = Date.now();
        return;
      }

      const now = Date.now();
      const elapsedWallSec = Math.min(3, (now - lastTickWallMsRef.current) / 1000);
      lastTickWallMsRef.current = now;

      if (elapsedWallSec > 0) {
        const audioSecondsEarned = elapsedWallSec * allowedRate;
        accumulatedPlaySecRef.current += audioSecondsEarned;
        // Optimistically keep frontier smoothly aligned with real playback
        if (audio.currentTime <= maxVerifiedSecRef.current + Math.ceil(6 * allowedRate)) {
          maxVerifiedSecRef.current = Math.max(maxVerifiedSecRef.current, Math.floor(audio.currentTime));
        }
      }

      if (accumulatedPlaySecRef.current >= 15) {
        flushHeartbeat(false);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isPlaying, session, playbackRate, flushHeartbeat]);

  // Save progress when user leaves/hides tab
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && accumulatedPlaySecRef.current >= 3) {
        flushHeartbeat(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [flushHeartbeat]);

  // When switching to another track, load its audio and restore saved position
  const handleSelectTrack = async (track: SdOnboardingTrack) => {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      await flushHeartbeat(true);
    }
    setIsPlaying(false);
    setPlayerNotice(null);
    setActiveTrackId(track.trackId);
    const saved = session?.progress[track.trackId];
    const startSec = saved?.completed ? 0 : (saved?.lastPositionSeconds || 0);
    maxVerifiedSecRef.current = saved?.completed
      ? (saved.durationSeconds || track.durationSeconds || 0)
      : (saved?.listenedSeconds || 0);
    accumulatedPlaySecRef.current = 0;
    setCurrentTime(startSec);
    setAudioDuration(saved?.durationSeconds || track.durationSeconds || 0);
    setAudioLoading(true);
    window.scrollTo({ top: 180, behavior: 'smooth' });
  };

  // Sync audio element source when activeTrack changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeTrack) return;
    const saved = sessionRef.current?.progress[activeTrack.trackId];
    const resumeAt = saved?.completed ? 0 : (saved?.lastPositionSeconds || 0);
    maxVerifiedSecRef.current = saved?.completed
      ? (saved.durationSeconds || activeTrack.durationSeconds || 0)
      : (saved?.listenedSeconds || 0);

    const resolvedSrc = resolveApiUrl(activeTrack.audioUrl);
    if (audio.getAttribute('data-track-id') !== activeTrack.trackId) {
      audio.setAttribute('data-track-id', activeTrack.trackId);
      audio.src = resolvedSrc;
      audio.load();
      const onLoaded = () => {
        setAudioLoading(false);
        const dur = Math.floor(audio.duration || activeTrack.durationSeconds || 0);
        if (dur > 0) setAudioDuration(dur);
        if (resumeAt > 2 && resumeAt < dur - 5) {
          audio.currentTime = resumeAt;
          setCurrentTime(resumeAt);
        }
      };
      audio.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
  }, [activeTrack]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !activeTrack) return;
    setPlayerNotice(null);

    if (audio.paused) {
      try {
        audio.playbackRate = playbackRate;
        if (audio.muted) audio.muted = false;
        setIsMuted(false);
        await audio.play();
        setIsPlaying(true);
        lastTickWallMsRef.current = Date.now();
      } catch {
        setPlayerNotice({
          type: 'warn',
          text: 'Could not start audio automatically. Please tap Play again.'
        });
      }
    } else {
      audio.pause();
      setIsPlaying(false);
      flushHeartbeat(true);
    }
  };

  const handleSpeedChange = (newSpeed: 1 | 1.5 | 2) => {
    setPlaybackRate(newSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = newSpeed;
    }
  };

  const handleRewind15 = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const target = Math.max(0, audio.currentTime - 15);
    audio.currentTime = target;
    setCurrentTime(target);
  };

  // Custom seek bar — allows rewinding anywhere, BLOCKS skipping ahead past verified listening frontier
  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || !activeTrack) return;
    const dur = audio.duration || audioDuration || activeTrack.durationSeconds || 0;
    if (dur <= 0) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const targetSec = Math.floor(ratio * dur);

    const isDone = !!activeProgress?.completed;
    const maxAllowed = isDone ? dur : Math.max(maxVerifiedSecRef.current, Math.floor(audio.currentTime));

    if (!isDone && targetSec > maxAllowed + 3) {
      setPlayerNotice({
        type: 'warn',
        text: 'You cannot fast-forward ahead. Please listen through without skipping so this teaching is marked completed.'
      });
      return;
    }

    audio.currentTime = targetSec;
    setCurrentTime(targetSec);
    setPlayerNotice(null);
  };

  // Guard against browser-level seeking forward (keyboard shortcuts / media keys / console)
  const handleAudioSeeking = () => {
    const audio = audioRef.current;
    if (!audio || !activeTrack) return;
    const isDone = !!activeProgress?.completed;
    if (isDone) return;
    if (audio.currentTime > maxVerifiedSecRef.current + 8) {
      audio.currentTime = maxVerifiedSecRef.current;
      setCurrentTime(maxVerifiedSecRef.current);
      setPlayerNotice({
        type: 'warn',
        text: 'Please listen through without skipping ahead so your progress can be confirmed.'
      });
    }
  };

  const handleAudioEnded = async () => {
    setIsPlaying(false);
    // Flush final seconds
    accumulatedPlaySecRef.current = Math.max(accumulatedPlaySecRef.current, 5);
    await flushHeartbeat(true);
  };

  // Step 1 Form Submit
  const handleApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (hasSpiritualFather === 'yes') {
      setFormError('Because you currently have a spiritual father you are officially submitted to, you are not eligible to join Sons & Daughters of Faith here.');
      return;
    }
    if (hasSpiritualFather !== 'no') {
      setFormError('Please answer whether you currently have a spiritual father.');
      return;
    }
    if (!fullName.trim() || !phone.trim() || !email.trim() || !understanding.trim()) {
      setFormError('Please fill in all fields before continuing.');
      return;
    }

    setFormSubmitting(true);
    try {
      const res = await api.applySdOnboarding({
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        understanding: understanding.trim(),
        hasSpiritualFather: false
      });

      if (res.alreadyRegistered) {
        setMode('resume');
        setResumeEmail(res.email || email.trim());
        setResumeStep('code');
        setResumeMessage(res.message || 'You have already filled this form before! Check your email for your 6-digit code or tap the green Continue button in your email.');
        setResumeError(null);
        return;
      }

      if (res.token) {
        localStorage.setItem(STORAGE_TOKEN_KEY, res.token);
        setSession(res);
        pickInitialTrack(res);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err: any) {
      setFormError(err.message || 'Could not submit your form. Please try again.');
    } finally {
      setFormSubmitting(false);
    }
  };

  // Returning Applicant: Request 6-digit code
  const handleRequestResume = async (e: React.FormEvent) => {
    e.preventDefault();
    setResumeError(null);
    setResumeMessage(null);
    if (!resumeEmail.trim()) {
      setResumeError('Please type your email address.');
      return;
    }
    setResumeBusy(true);
    try {
      const res = await api.requestSdResumeCode(resumeEmail.trim());
      setResumeMessage(res.message || 'We sent a 6-digit code to your email!');
      setResumeStep('code');
    } catch (err: any) {
      setResumeError(err.message || 'Could not find that email address.');
    } finally {
      setResumeBusy(false);
    }
  };

  // Returning Applicant: Verify 6-digit code
  const handleVerifyResume = async (e: React.FormEvent) => {
    e.preventDefault();
    setResumeError(null);
    if (!resumeCode.trim()) {
      setResumeError('Please type the 6-digit code from your email.');
      return;
    }
    setResumeBusy(true);
    try {
      const sess = await api.verifySdResumeCode(resumeEmail.trim(), resumeCode.trim());
      localStorage.setItem(STORAGE_TOKEN_KEY, sess.token);
      setSession(sess);
      pickInitialTrack(sess);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setResumeError(err.message || 'Code not valid. Please check your email and try again.');
    } finally {
      setResumeBusy(false);
    }
  };

  const handleSignOut = () => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    setSession(null);
    setIsPlaying(false);
    setActiveTrackId(null);
    setMode('resume');
    setResumeStep('email');
    setResumeCode('');
    setResumeMessage(null);
    setResumeError(null);
  };

  const handleCopyWhatsapp = async () => {
    if (!session?.whatsappUrl) return;
    try {
      await navigator.clipboard.writeText(session.whatsappUrl);
      setCopiedWhatsapp(true);
      setTimeout(() => setCopiedWhatsapp(false), 2500);
    } catch {}
  };

  // Determine current visual step (1 = Form, 2 = Listening, 3 = Completed/WhatsApp)
  const currentStep: 1 | 2 | 3 = !session ? 1 : session.completedAll ? 3 : 2;
  const overallPercent = session && session.totalTracks > 0
    ? Math.round((session.completedCount / session.totalTracks) * 100)
    : 0;

  if (initializing) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center py-20 px-4">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 rounded-full border-4 border-[#0b1329] border-t-transparent animate-spin mx-auto" />
          <p className="text-gray-700 text-base font-semibold">Loading Sons &amp; Daughters of Faith...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 pb-20">
      {/* Warm Light Hero Header */}
      <div className="bg-white border-b border-gray-200/90 relative overflow-hidden">
        <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[650px] h-[350px] bg-gradient-to-b from-amber-100/60 via-blue-50/40 to-transparent rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-8 pb-8 relative z-10">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold transition-colors mb-5 cursor-pointer border-none"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </button>
          )}

          <div className="text-center max-w-2xl mx-auto space-y-3">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-xs font-extrabold uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              Joshua's Generation • Apostle Joshua Iyemifokhae
            </div>
            <h1 className="text-3xl sm:text-4xl font-extrabold text-[#0b1329] tracking-tight font-cormorant">
              {session?.config?.title || publicInfo.title}
            </h1>
            <p className="text-base text-gray-600 leading-relaxed">
              {session?.config?.subtitle || publicInfo.subtitle}
            </p>
          </div>

          {/* Super Clear 3-Step Visual Progress Bar */}
          <div className="mt-7 grid grid-cols-3 gap-2.5 sm:gap-4 max-w-3xl mx-auto">
            {[
              { num: 1, title: 'Fill Your Form', sub: '2 minutes' },
              { num: 2, title: `Listen to All ${publicInfo.totalTeachings}`, sub: 'Saves as you listen' },
              { num: 3, title: 'Join WhatsApp', sub: 'Unlocks automatically' }
            ].map((st) => {
              const isDone = currentStep > st.num || (st.num === 3 && currentStep === 3);
              const isActive = currentStep === st.num;
              return (
                <div
                  key={st.num}
                  className={cn(
                    "p-3 sm:p-4 rounded-2xl border-2 transition-all text-center sm:text-left flex flex-col sm:flex-row items-center gap-2 sm:gap-3",
                    isDone
                      ? "bg-emerald-50 border-emerald-300"
                      : isActive
                        ? "bg-white border-[#0b1329] shadow-md"
                        : "bg-gray-50 border-gray-200 opacity-75"
                  )}
                >
                  <div
                    className={cn(
                      "w-9 h-9 rounded-xl font-extrabold text-base flex items-center justify-center flex-shrink-0",
                      isDone
                        ? "bg-emerald-600 text-white"
                        : isActive
                          ? "bg-[#0b1329] text-white"
                          : "bg-gray-200 text-gray-600"
                    )}
                  >
                    {isDone ? <Check className="w-5 h-5" /> : st.num}
                  </div>
                  <div>
                    <div className="text-xs sm:text-sm font-extrabold text-gray-900 leading-tight">{st.title}</div>
                    <div className="text-[11px] text-gray-500 hidden sm:block">{st.sub}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-8 space-y-6">
        {/* ============================================================ */}
        {/* STEP 1: NEW APPLICANT FORM OR CONTINUE LISTENING             */}
        {/* ============================================================ */}
        {!session && (
          <div className="space-y-6">
            {/* Big Clear Switcher: New Applicant vs Already Started */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-white p-2 rounded-2xl border border-gray-200 shadow-sm">
              <button
                type="button"
                onClick={() => {
                  setMode('new');
                  setFormError(null);
                }}
                className={cn(
                  "py-3.5 px-4 rounded-xl text-sm sm:text-base font-extrabold transition-all cursor-pointer border-none flex items-center justify-center gap-2",
                  mode === 'new'
                    ? "bg-[#0b1329] text-white shadow-md"
                    : "bg-transparent text-gray-700 hover:bg-gray-100"
                )}
              >
                <User className="w-4 h-4" />
                I Am New (Fill Form)
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('resume');
                  setResumeError(null);
                }}
                className={cn(
                  "py-3.5 px-4 rounded-xl text-sm sm:text-base font-extrabold transition-all cursor-pointer border-none flex items-center justify-center gap-2",
                  mode === 'resume'
                    ? "bg-emerald-600 text-white shadow-md"
                    : "bg-transparent text-gray-700 hover:bg-gray-100"
                )}
              >
                <Headphones className="w-4 h-4" />
                Already Started? Continue Here
              </button>
            </div>

            {mode === 'new' ? (
              <form
                onSubmit={handleApplySubmit}
                className="bg-white rounded-3xl border border-gray-200 shadow-md p-6 sm:p-8 space-y-6"
              >
                <div className="space-y-1">
                  <span className="inline-block px-3 py-1 rounded-full bg-blue-50 text-blue-800 text-xs font-extrabold uppercase tracking-wider">
                    Step 1 of 3
                  </span>
                  <h2 className="text-2xl font-extrabold text-gray-900">Fill Your Simple Details</h2>
                  <p className="text-sm text-gray-600">
                    After filling this short form, your {publicInfo.totalTeachings} audio teachings will open right here on this page.
                  </p>
                </div>

                {/* Clear Reassurance: No need to finish all today */}
                <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 text-blue-950 text-xs sm:text-sm space-y-1">
                  <div className="font-extrabold flex items-center gap-1.5 text-blue-900">
                    <Clock className="w-4 h-4 text-blue-600 flex-shrink-0" />
                    You do NOT have to listen to all {publicInfo.totalTeachings} teachings in one day!
                  </div>
                  <p className="text-blue-900/90 leading-relaxed">
                    Listen at your own pace over days or weeks — your progress saves automatically. Whenever you want to come back later, just open this page on the same phone, tap the green button in your email, or tap <strong>"Already Started? Continue Here"</strong> above.
                  </p>
                </div>

                {formError && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-semibold flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                {/* 1. Full Name */}
                <div className="space-y-2">
                  <label className="block text-base font-bold text-gray-900">
                    1. Your Full Name <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Grace Okonkwo"
                      className="w-full pl-12 pr-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base focus:outline-none focus:bg-white focus:border-[#0b1329] transition-all"
                    />
                  </div>
                </div>

                {/* 2. Phone Number */}
                <div className="space-y-2">
                  <label className="block text-base font-bold text-gray-900">
                    2. Your Phone Number (WhatsApp) <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="e.g. +234 801 234 5678"
                      className="w-full pl-12 pr-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base focus:outline-none focus:bg-white focus:border-[#0b1329] transition-all"
                    />
                  </div>
                </div>

                {/* 3. Email Address */}
                <div className="space-y-2">
                  <label className="block text-base font-bold text-gray-900">
                    3. Your Email Address <span className="text-red-500">*</span>
                  </label>
                  <p className="text-xs sm:text-sm text-gray-500">
                    We will email your personal Continue button here so you can stop and continue listening anytime.
                  </p>
                  <div className="relative">
                    <Mail className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="e.g. yourname@gmail.com"
                      className="w-full pl-12 pr-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base focus:outline-none focus:bg-white focus:border-[#0b1329] transition-all"
                    />
                  </div>
                </div>

                {/* 4. Spiritual Father Eligibility Question */}
                <div className="space-y-2 pt-2 border-t border-gray-100">
                  <label className="block text-base font-bold text-gray-900">
                    4. Do you currently have a spiritual father (someone you have officially submitted to)? <span className="text-red-500">*</span>
                  </label>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Please answer honestly. You must NOT currently have a spiritual father you are submitted to.
                  </p>
                  <select
                    required
                    value={hasSpiritualFather}
                    onChange={(e) => {
                      setHasSpiritualFather(e.target.value as '' | 'no' | 'yes');
                      setFormError(null);
                    }}
                    className="w-full px-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base font-semibold focus:outline-none focus:bg-white focus:border-[#0b1329] transition-all cursor-pointer"
                  >
                    <option value="">-- Tap here to choose Yes or No --</option>
                    <option value="no">No — I do not currently have a spiritual father</option>
                    <option value="yes">Yes — I currently have a spiritual father</option>
                  </select>
                </div>

                {/* Disqualification Notice if YES is selected */}
                {hasSpiritualFather === 'yes' && (
                  <div className="p-6 rounded-2xl bg-red-50 border-2 border-red-200 text-red-900 space-y-2.5">
                    <div className="flex items-center gap-2.5 font-extrabold text-lg text-red-800">
                      <AlertTriangle className="w-6 h-6 text-red-600 flex-shrink-0" />
                      <span>Sorry — You Are Not Eligible to Apply Here</span>
                    </div>
                    <p className="text-sm sm:text-base leading-relaxed text-red-800/90">
                      The rule for joining <strong>Sons &amp; Daughters of Faith</strong> is that you must <strong>not</strong> currently have a spiritual father you are officially submitted to.
                    </p>
                    <p className="text-sm text-red-700">
                      We deeply honor spiritual order and your covering. You are still welcome to listen to all public sermons and join our general prayers on the website!
                    </p>
                  </div>
                )}

                {/* 5. Understanding of Spiritual Fatherhood (only shown when not disqualified) */}
                {hasSpiritualFather !== 'yes' && (
                  <>
                    <div className="space-y-2">
                      <label className="block text-base font-bold text-gray-900">
                        5. What do you understand about spiritual fatherhood? <span className="text-red-500">*</span>
                      </label>
                      <p className="text-xs sm:text-sm text-gray-500">
                        Write in your own simple words what spiritual fatherhood means to you.
                      </p>
                      <textarea
                        rows={4}
                        required
                        value={understanding}
                        onChange={(e) => setUnderstanding(e.target.value)}
                        placeholder="Type your answer here in simple words..."
                        className="w-full px-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base focus:outline-none focus:bg-white focus:border-[#0b1329] transition-all resize-y"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={formSubmitting}
                      className="w-full py-4.5 px-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-lg shadow-lg shadow-emerald-600/25 transition-all cursor-pointer border-none disabled:opacity-50 flex items-center justify-center gap-2.5"
                    >
                      {formSubmitting ? (
                        <>
                          <div className="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin" />
                          Saving Your Details...
                        </>
                      ) : (
                        <>
                          <span>Continue to the {publicInfo.totalTeachings} Teachings →</span>
                        </>
                      )}
                    </button>
                  </>
                )}
              </form>
            ) : (
              /* RETURNING APPLICANT: CONTINUE LISTENING CARD */
              <div className="bg-white rounded-3xl border border-gray-200 shadow-md p-6 sm:p-8 space-y-6">
                <div className="space-y-1">
                  <span className="inline-block px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 text-xs font-extrabold uppercase tracking-wider">
                    Welcome Back
                  </span>
                  <h2 className="text-2xl font-extrabold text-gray-900">Continue Where You Stopped</h2>
                  <p className="text-sm sm:text-base text-gray-600">
                    Type the email address you used before. We will email you a <strong>6-digit code</strong> and a <strong>big green Continue button</strong> so you can pick up from the exact second you stopped.
                  </p>
                </div>

                {resumeError && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-semibold flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <span>{resumeError}</span>
                  </div>
                )}

                {resumeMessage && (
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm font-semibold flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                    <span>{resumeMessage}</span>
                  </div>
                )}

                {resumeStep === 'email' ? (
                  <form onSubmit={handleRequestResume} className="space-y-4">
                    <div className="space-y-2">
                      <label className="block text-base font-bold text-gray-900">
                        Your Email Address
                      </label>
                      <div className="relative">
                        <Mail className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={resumeEmail}
                          onChange={(e) => setResumeEmail(e.target.value)}
                          placeholder="e.g. yourname@gmail.com"
                          className="w-full pl-12 pr-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-200 text-gray-900 text-base focus:outline-none focus:bg-white focus:border-emerald-600 transition-all"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={resumeBusy}
                      className="w-full py-4 px-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-lg shadow-lg shadow-emerald-600/20 transition-all cursor-pointer border-none disabled:opacity-50"
                    >
                      {resumeBusy ? 'Sending Code to Your Email...' : 'Send Me My 6-Digit Code →'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleVerifyResume} className="space-y-5">
                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-sm">
                      <strong>Tip:</strong> Open your email inbox for <strong>{resumeEmail}</strong>. You can tap the big green button in the email, OR type the 6 numbers here:
                    </div>

                    <div className="space-y-2">
                      <label className="block text-base font-bold text-gray-900">
                        Type the 6-Digit Code From Your Email
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        required
                        value={resumeCode}
                        onChange={(e) => setResumeCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                        placeholder="123456"
                        className="w-full px-4 py-4 rounded-2xl bg-gray-50 border-2 border-gray-300 text-center text-3xl font-extrabold tracking-[0.4em] text-[#0b1329] focus:outline-none focus:bg-white focus:border-emerald-600 transition-all"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={resumeBusy || resumeCode.length < 6}
                      className="w-full py-4 px-6 rounded-2xl bg-[#0b1329] hover:bg-[#152347] text-white font-extrabold text-lg shadow-lg transition-all cursor-pointer border-none disabled:opacity-50"
                    >
                      {resumeBusy ? 'Checking Code...' : 'Open My Teachings →'}
                    </button>

                    <div className="flex items-center justify-between pt-2 text-sm">
                      <button
                        type="button"
                        onClick={() => {
                          setResumeStep('email');
                          setResumeCode('');
                          setResumeError(null);
                        }}
                        className="text-gray-600 hover:text-gray-900 font-semibold bg-transparent border-none cursor-pointer underline"
                      >
                        Use a different email
                      </button>
                      <button
                        type="button"
                        disabled={resumeBusy}
                        onClick={handleRequestResume}
                        className="text-emerald-700 hover:text-emerald-800 font-bold bg-transparent border-none cursor-pointer underline"
                      >
                        Send a new code
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        )}

        {/* ============================================================ */}
        {/* STEP 3: CONGRATULATIONS + WHATSAPP GROUP UNLOCKED            */}
        {/* ============================================================ */}
        {session && session.completedAll && (
          <div className="bg-white rounded-3xl border-2 border-emerald-400 shadow-xl p-6 sm:p-10 text-center space-y-6">
            <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-emerald-500 to-green-600 text-white flex items-center justify-center mx-auto shadow-lg shadow-emerald-500/30">
              <PartyPopper className="w-10 h-10" />
            </div>

            <div className="space-y-2.5 max-w-xl mx-auto">
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-emerald-100 text-emerald-900 text-xs font-extrabold uppercase tracking-wider">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                All Teachings Completed &amp; Verified!
              </span>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-900">
                {session.config.congratsTitle || 'Congratulations! Welcome to Sons & Daughters of Faith'}
              </h2>
              <p className="text-base text-gray-700 leading-relaxed">
                Well done, <strong>{session.applicant.fullName}</strong>! {session.config.congratsMessage}
              </p>
              <p className="text-xs sm:text-sm text-gray-500">
                We also sent this WhatsApp link to your email (<strong>{session.applicant.email}</strong>) so you never lose it.
              </p>
            </div>

            {session.whatsappUrl && (
              <div className="space-y-3 max-w-md mx-auto pt-2">
                <a
                  href={session.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full inline-flex items-center justify-center gap-3 px-6 py-5 rounded-2xl bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-700 hover:to-green-700 text-white font-extrabold text-base sm:text-lg shadow-xl shadow-emerald-600/30 transition-all hover:scale-[1.01]"
                >
                  <svg className="w-6 h-6 fill-current flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M20.52 3.48A11.86 11.86 0 0 0 12.05 0C5.49 0 .16 5.33.16 11.89c0 2.09.55 4.14 1.59 5.95L0 24l6.33-1.66a11.85 11.85 0 0 0 5.71 1.46h.01c6.56 0 11.89-5.33 11.89-11.89 0-3.18-1.24-6.16-3.42-8.43zM12.05 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.84 9.84 0 0 1-1.51-5.27c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 0 1 2.9 6.99c0 5.46-4.44 9.91-9.88 9.91zm5.43-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51-.17-.01-.37-.01-.57-.01-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z" />
                  </svg>
                  <span>Join Sons &amp; Daughters WhatsApp Group</span>
                  <ExternalLink className="w-5 h-5 flex-shrink-0" />
                </a>

                <button
                  type="button"
                  onClick={handleCopyWhatsapp}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-bold transition-colors cursor-pointer border-none"
                >
                  {copiedWhatsapp ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600" />
                      <span className="text-emerald-700">WhatsApp Link Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4 text-gray-500" />
                      <span>Copy WhatsApp Group Link</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="pt-4 border-t border-gray-100 flex flex-wrap items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => setShowReListenList(v => !v)}
                className="text-sm font-bold text-[#0b1329] hover:underline bg-transparent border-none cursor-pointer"
              >
                {showReListenList ? 'Hide Teachings List' : 'Re-listen to Any Teaching'}
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-500 hover:text-gray-800 bg-transparent border-none cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Switch Person
              </button>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* STEP 2: LOCKED AUDIO LISTENING PORTAL                        */}
        {/* ============================================================ */}
        {session && (!session.completedAll || showReListenList) && (
          <div className="space-y-6">
            {/* Personal Progress Header Card */}
            <div className="bg-white rounded-3xl border border-gray-200 shadow-sm p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-700">
                    Signed in as {session.applicant.email}
                  </div>
                  <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 mt-0.5">
                    Welcome, {session.applicant.fullName.split(' ')[0]}!
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold transition-colors cursor-pointer border-none"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Switch Email
                </button>
              </div>

              {/* Overall Completion Progress Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm font-bold">
                  <span className="text-gray-800">
                    Your Progress: <strong className="text-emerald-700">{session.completedCount} of {session.totalTracks}</strong> completed
                  </span>
                  <span className="text-[#0b1329]">{overallPercent}%</span>
                </div>
                <div className="w-full h-4 bg-gray-100 rounded-full overflow-hidden border border-gray-200">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 to-green-600 transition-all duration-500 rounded-full"
                    style={{ width: `${overallPercent}%` }}
                  />
                </div>
              </div>

              {/* Clear Layman Guide: Take Your Time + How to Come Back Later */}
              <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 border-2 border-amber-200 text-amber-950 text-xs sm:text-sm space-y-2.5">
                <div className="font-extrabold text-sm sm:text-base text-amber-950 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-amber-700 flex-shrink-0" />
                  You do NOT have to finish all teachings immediately!
                </div>
                <p className="leading-relaxed text-amber-900">
                  Take your time — you can listen for 10 minutes today, pause, and continue tomorrow or any day you want. Your exact minute is saved automatically every 15 seconds.
                </p>
                <div className="bg-white/80 rounded-xl p-3.5 border border-amber-200/80 space-y-1.5">
                  <div className="font-extrabold text-amber-950 text-xs sm:text-sm">
                    How to come back and continue later:
                  </div>
                  <ul className="space-y-1 text-xs sm:text-sm text-gray-800 list-disc pl-5">
                    <li><strong>Same phone:</strong> Just open this link again — it will automatically take you right back to where you stopped!</li>
                    <li><strong>From your email:</strong> Open the email we sent to <strong>{session.applicant.email}</strong> and tap the big green <strong>"CONTINUE LISTENING"</strong> button.</li>
                    <li><strong>Different phone or browser:</strong> Tap <strong>"Already Started? Continue Here"</strong> at the top of this page, type your email (<strong>{session.applicant.email}</strong>), and enter the 6-digit code we email you.</li>
                  </ul>
                </div>
              </div>
            </div>

            {/* Active Locked Audio Player Card */}
            {activeTrack && (
              <div className="bg-[#0b1329] text-white rounded-3xl shadow-xl p-6 sm:p-8 space-y-6 relative overflow-hidden">
                {/* Hidden native audio element controlled by our locked UI */}
                <audio
                  ref={audioRef}
                  preload="metadata"
                  onTimeUpdate={() => {
                    const a = audioRef.current;
                    if (!a) return;
                    const isDone = !!activeProgress?.completed;
                    // Extra guard: if someone manually edits currentTime via DevTools
                    if (!isDone && a.currentTime > maxVerifiedSecRef.current + 12) {
                      a.currentTime = maxVerifiedSecRef.current;
                    }
                    setCurrentTime(Math.floor(a.currentTime || 0));
                  }}
                  onLoadedMetadata={() => {
                    const a = audioRef.current;
                    if (!a) return;
                    setAudioLoading(false);
                    if (a.duration && Number.isFinite(a.duration)) {
                      setAudioDuration(Math.floor(a.duration));
                    }
                  }}
                  onRateChange={() => {
                    const a = audioRef.current;
                    if (!a) return;
                    if (a.playbackRate > 2) {
                      a.playbackRate = 2;
                      setPlaybackRate(2);
                    }
                  }}
                  onSeeking={handleAudioSeeking}
                  onEnded={handleAudioEnded}
                  onPlay={() => {
                    const a = audioRef.current;
                    if (a) a.playbackRate = playbackRate;
                    setIsPlaying(true);
                    lastTickWallMsRef.current = Date.now();
                  }}
                  onPause={() => setIsPlaying(false)}
                  onWaiting={() => setAudioLoading(true)}
                  onCanPlay={() => setAudioLoading(false)}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400/20 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-wider">
                    <BookOpen className="w-3.5 h-3.5" />
                    Teaching #{activeTrack.teachingNumber} {activeTrack.partLabel ? `• ${activeTrack.partLabel}` : ''}
                  </span>

                  {activeProgress?.completed ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-emerald-300 text-xs font-extrabold">
                      <CheckCircle2 className="w-4 h-4" />
                      COMPLETED
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-200">
                      <Lock className="w-3.5 h-3.5 text-amber-300" />
                      {savingProgress ? 'Saving progress...' : 'Auto-saving as you listen'}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <h3 className="text-xl sm:text-2xl font-extrabold text-white leading-snug">
                    {activeTrack.title}
                  </h3>
                  <p className="text-sm text-blue-200/80">{activeTrack.speaker}</p>
                </div>

                {/* Friendly Player Notice */}
                {playerNotice && (
                  <div
                    className={cn(
                      "p-3.5 rounded-2xl text-sm font-semibold flex items-start gap-2.5",
                      playerNotice.type === 'warn'
                        ? "bg-amber-400/20 border border-amber-400/50 text-amber-100"
                        : "bg-emerald-500/20 border border-emerald-400/50 text-emerald-100"
                    )}
                  >
                    {playerNotice.type === 'warn' ? (
                      <AlertTriangle className="w-5 h-5 text-amber-300 flex-shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 text-emerald-300 flex-shrink-0 mt-0.5" />
                    )}
                    <span>{playerNotice.text}</span>
                  </div>
                )}

                {/* Locked Progress Bar (Rewind Allowed, Skip Ahead Blocked) */}
                {(() => {
                  const totalDur = audioDuration || activeTrack.durationSeconds || 1;
                  const listenedSec = activeProgress?.completed
                    ? totalDur
                    : Math.max(activeProgress?.listenedSeconds || 0, maxVerifiedSecRef.current);
                  const playPct = Math.min(100, (currentTime / totalDur) * 100);
                  const verifiedPct = Math.min(100, (listenedSec / totalDur) * 100);

                  return (
                    <div className="space-y-2">
                      <div
                        onClick={handleSeekBarClick}
                        className="w-full h-5 bg-white/15 rounded-full relative cursor-pointer overflow-hidden border border-white/10"
                        title="You can tap earlier parts to rewind, but cannot skip forward"
                      >
                        {/* Verified listened frontier */}
                        <div
                          className="absolute inset-y-0 left-0 bg-emerald-400/35 rounded-full transition-all duration-300"
                          style={{ width: `${verifiedPct}%` }}
                        />
                        {/* Current playback position */}
                        <div
                          className="absolute inset-y-0 left-0 bg-gradient-to-r from-amber-400 to-emerald-400 rounded-full transition-all duration-200"
                          style={{ width: `${playPct}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-xs sm:text-sm font-bold text-blue-100">
                        <span>{formatSeconds(currentTime)}</span>
                        <span className="text-emerald-300">
                          {Math.min(100, Math.round((listenedSec / totalDur) * 100))}% listened
                        </span>
                        <span>{formatSeconds(totalDur)}</span>
                      </div>
                    </div>
                  );
                })()}

                {/* HUGE, Layman-Friendly Controls */}
                <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4 pt-1">
                  <button
                    type="button"
                    onClick={handleRewind15}
                    className="px-4 py-3.5 rounded-2xl bg-white/10 hover:bg-white/20 text-white font-bold text-sm flex items-center gap-2 transition-all cursor-pointer border border-white/15"
                  >
                    <RotateCcw className="w-4 h-4" />
                    -15s
                  </button>

                  <button
                    type="button"
                    onClick={togglePlay}
                    className="px-8 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-[#0b1329] font-extrabold text-base sm:text-lg shadow-lg shadow-emerald-500/30 flex items-center gap-2.5 transition-all cursor-pointer border-none min-w-[200px] justify-center"
                  >
                    {audioLoading && isPlaying ? (
                      <>
                        <div className="w-5 h-5 rounded-full border-2 border-[#0b1329] border-t-transparent animate-spin" />
                        <span>Loading...</span>
                      </>
                    ) : isPlaying ? (
                      <>
                        <Pause className="w-6 h-6 fill-current" />
                        <span>TAP TO PAUSE</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-6 h-6 fill-current" />
                        <span>TAP TO PLAY</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const a = audioRef.current;
                      if (!a) return;
                      a.muted = !a.muted;
                      setIsMuted(a.muted);
                    }}
                    className="px-4 py-3.5 rounded-2xl bg-white/10 hover:bg-white/20 text-white font-bold text-sm flex items-center gap-2 transition-all cursor-pointer border border-white/15"
                    title={isMuted ? 'Unmute sound' : 'Sound on'}
                  >
                    {isMuted ? <VolumeX className="w-5 h-5 text-amber-300" /> : <Volume2 className="w-5 h-5 text-emerald-300" />}
                  </button>
                </div>

                {/* Playback Speed Selector (1x, 1.5x, 2x) */}
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <span className="text-xs font-bold text-blue-200/90 uppercase tracking-wider mr-1">
                    Audio Speed:
                  </span>
                  {([1, 1.5, 2] as const).map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => handleSpeedChange(spd)}
                      className={cn(
                        "px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer",
                        playbackRate === spd
                          ? "bg-amber-400 text-[#0b1329] shadow-md border border-amber-300"
                          : "bg-white/10 hover:bg-white/20 text-white border border-white/15"
                      )}
                    >
                      {spd === 1 ? '1x Normal' : `${spd}x`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Complete Checklist of All Teachings */}
            <div className="bg-white rounded-3xl border border-gray-200 shadow-sm p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg sm:text-xl font-extrabold text-gray-900">
                    All Required Teachings ({session.completedCount}/{session.totalTracks})
                  </h3>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Tap any teaching below to play it. Listen to every one until it turns green!
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {session.tracks.map((track, idx) => {
                  const prog = session.progress[track.trackId];
                  const isDone = !!prog?.completed;
                  const isCurrent = activeTrack?.trackId === track.trackId;
                  const dur = prog?.durationSeconds || track.durationSeconds || 1;
                  const pct = isDone ? 100 : Math.min(99, Math.round(((prog?.listenedSeconds || 0) / dur) * 100));

                  return (
                    <button
                      key={track.trackId}
                      type="button"
                      onClick={() => handleSelectTrack(track)}
                      className={cn(
                        "w-full text-left p-4 rounded-2xl border-2 transition-all cursor-pointer flex items-center gap-3.5",
                        isCurrent
                          ? "bg-blue-50/70 border-[#0b1329] shadow-sm"
                          : isDone
                            ? "bg-emerald-50/60 border-emerald-200 hover:border-emerald-300"
                            : "bg-gray-50/70 border-gray-200 hover:border-gray-300 hover:bg-white"
                      )}
                    >
                      {/* Number / Check Circle */}
                      <div
                        className={cn(
                          "w-11 h-11 rounded-xl flex items-center justify-center font-extrabold text-base flex-shrink-0",
                          isDone
                            ? "bg-emerald-600 text-white"
                            : isCurrent
                              ? "bg-[#0b1329] text-white"
                              : "bg-white border border-gray-300 text-gray-700"
                        )}
                      >
                        {isDone ? <Check className="w-6 h-6" /> : idx + 1}
                      </div>

                      {/* Title + Mini Progress */}
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="font-bold text-sm sm:text-base text-gray-900 leading-snug">
                          {track.title}
                        </div>
                        <div className="flex items-center gap-3 text-xs text-gray-500">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {track.duration || formatSeconds(track.durationSeconds)}
                          </span>
                          <span className={cn("font-bold", isDone ? "text-emerald-700" : "text-gray-600")}>
                            {isDone ? 'Completed' : pct > 0 ? `${pct}% listened` : 'Not started'}
                          </span>
                        </div>
                        {!isDone && pct > 0 && (
                          <div className="w-full max-w-xs h-1.5 bg-gray-200 rounded-full overflow-hidden">
                            <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </div>

                      {/* Right Pill */}
                      <div className="flex-shrink-0">
                        {isDone ? (
                          <span className="px-3 py-1.5 rounded-xl bg-emerald-100 text-emerald-800 text-xs font-extrabold">
                            DONE ✓
                          </span>
                        ) : isCurrent ? (
                          <span className="px-3 py-1.5 rounded-xl bg-[#0b1329] text-white text-xs font-extrabold">
                            {isPlaying ? 'PLAYING' : 'SELECTED'}
                          </span>
                        ) : (
                          <span className="px-3 py-1.5 rounded-xl bg-white border border-gray-300 text-gray-800 text-xs font-extrabold">
                            LISTEN
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Locked Step 3 Preview (Shows clearly what unlocks at the end) */}
            {!session.completedAll && (
              <div className="bg-white rounded-3xl border-2 border-dashed border-gray-300 p-6 text-center space-y-2.5">
                <div className="w-12 h-12 rounded-2xl bg-gray-100 text-gray-500 flex items-center justify-center mx-auto">
                  <Lock className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-extrabold text-gray-900">
                  Step 3: Sons &amp; Daughters WhatsApp Group (Locked)
                </h3>
                <p className="text-sm text-gray-600 max-w-md mx-auto">
                  Finish listening to the remaining <strong>{Math.max(0, session.totalTracks - session.completedCount)}</strong> part(s) above and the WhatsApp Group link will open right here automatically!
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
