import React, { useState, useEffect, useRef } from 'react';
import {
  Radio,
  MessageSquare,
  Send,
  Users,
  Calendar,
  Clock,
  ArrowLeft,
  Share2,
  Check,
  Sparkles,
  History,
  Play,
  Volume2,
  User,
  Pin,
  Trash2,
  Shield
} from 'lucide-react';
import { api } from '@/utils/api';
import { cn } from '@/utils/cn';
import type { RadioSession, RadioComment } from '@/types';

interface LiveRadioPageProps {
  mixlrUrl: string;
  isRadioActive: boolean;
  radioTitle?: string;
  radioDescription?: string;
  radioBannerUrl?: string;
  currentSessionId?: string;
  onBack?: () => void;
}

export default function LiveRadioPage({
  mixlrUrl: propMixlrUrl,
  isRadioActive: propIsRadioActive,
  radioTitle: propTitle,
  radioDescription: propDescription,
  radioBannerUrl: propBannerUrl,
  currentSessionId: propSessionId,
  onBack,
}: LiveRadioPageProps) {
  const isAdmin = api.isAuthenticated() && (api.getRole() === 'admin' || api.getRole() === 'superadmin');

  const [radioState, setRadioState] = useState({
    url: propMixlrUrl || 'https://mixlr.com/users/8375836/embed',
    active: propIsRadioActive,
    title: propTitle || '',
    description: propDescription || '',
    banner_url: propBannerUrl || '',
    current_session_id: propSessionId || '',
  });

  const [sessions, setSessions] = useState<RadioSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [comments, setComments] = useState<RadioComment[]>([]);
  const [isLoadingComments, setIsLoadingComments] = useState(false);
  const [listenerCount, setListenerCount] = useState<number>(1);

  // Comment Form State
  const [userName, setUserName] = useState(() => localStorage.getItem('jg_radio_username') || '');
  const [messageInput, setMessageInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const commentsEndRef = useRef<HTMLDivElement>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);

  // Sync props if they change
  useEffect(() => {
    setRadioState(prev => ({
      ...prev,
      url: propMixlrUrl || prev.url,
      active: propIsRadioActive,
      title: propTitle !== undefined ? propTitle : prev.title,
      description: propDescription !== undefined ? propDescription : prev.description,
      banner_url: propBannerUrl !== undefined ? propBannerUrl : prev.banner_url,
      current_session_id: propSessionId !== undefined ? propSessionId : prev.current_session_id,
    }));
  }, [propMixlrUrl, propIsRadioActive, propTitle, propDescription, propBannerUrl, propSessionId]);

  // Initial load of radio state, Mixlr metadata fallback, and past sessions
  useEffect(() => {
    const loadInitial = async () => {
      try {
        const [freshRadio, sessionList] = await Promise.all([
          api.getRadio(),
          api.getRadioSessions(),
        ]);

        let title = freshRadio.title || '';
        let description = freshRadio.description || '';
        let bannerUrl = freshRadio.banner_url || '';

        if (!title || !bannerUrl) {
          try {
            const meta = await api.syncMixlrMetadata(freshRadio.url);
            if (!title && meta.title) title = meta.title;
            if (!description && meta.description) description = meta.description;
            if (!bannerUrl && meta.banner_url) bannerUrl = meta.banner_url;
          } catch (e) {}
        }

        setRadioState({
          url: freshRadio.url,
          active: freshRadio.active,
          title: title || 'Joshua Generation Live Radio',
          description: description || 'Broadcasting Sermons, Prophetic Word & Worship Live',
          banner_url: bannerUrl || '',
          current_session_id: freshRadio.current_session_id || '',
        });

        setSessions(sessionList);

        const initialSessionId =
          freshRadio.current_session_id ||
          (sessionList.length > 0 ? sessionList[0].id : '');

        if (initialSessionId) {
          setSelectedSessionId(initialSessionId);
        }
      } catch (err) {
        console.error('Failed to load live radio data:', err);
      }
    };

    loadInitial();
  }, []);

  // Load comments whenever selectedSessionId changes
  useEffect(() => {
    const fetchComments = async () => {
      setIsLoadingComments(true);
      try {
        const res = await api.getRadioComments(selectedSessionId || undefined);
        if (!selectedSessionId && res.session_id) {
          setSelectedSessionId(res.session_id);
        }
        setComments(res.comments || []);
      } catch (err) {
        console.error('Failed to load radio comments:', err);
      } finally {
        setIsLoadingComments(false);
      }
    };

    fetchComments();
  }, [selectedSessionId]);

  // Auto-scroll chat container when new comments arrive on the active live session
  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [comments.length]);

  // Connect to SSE stream for real-time comments & radio state changes
  useEffect(() => {
    const streamUrl = api.getRadioStreamUrl();
    let eventSource: EventSource | null = null;

    try {
      eventSource = new EventSource(streamUrl);
      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'init' || data.type === 'listeners') {
            if (typeof data.listeners === 'number') {
              setListenerCount(Math.max(1, data.listeners));
            }
          } else if (data.type === 'comment' && data.comment) {
            const incoming: RadioComment = data.comment;
            setComments(prev => {
              // Add if viewing this session or if no session was selected yet
              if (!selectedSessionId || incoming.session_id === selectedSessionId) {
                if (prev.some(c => c.id === incoming.id)) return prev;
                return [...prev, incoming];
              }
              return prev;
            });
            setSessions(prev =>
              prev.map(s =>
                s.id === incoming.session_id
                  ? { ...s, comment_count: (s.comment_count || 0) + 1 }
                  : s
              )
            );
          } else if (data.type === 'comment_deleted' && data.id) {
            setComments(prev => prev.filter(c => c.id !== data.id));
          } else if (data.type === 'comment_pinned' && data.id) {
            setComments(prev =>
              prev.map(c => {
                if (c.id === data.id) {
                  return { ...c, is_pinned: Boolean(data.is_pinned) };
                }
                if (data.is_pinned && (!data.session_id || c.session_id === data.session_id)) {
                  return { ...c, is_pinned: false };
                }
                return c;
              })
            );
          } else if (data.type === 'radio_state' && data.radio) {
            setRadioState(prev => ({
              ...prev,
              ...data.radio,
            }));
            if (data.radio.current_session_id) {
              setSelectedSessionId(data.radio.current_session_id);
              api.getRadioSessions().then(setSessions).catch(() => {});
            }
          }
        } catch (err) {}
      };
    } catch (e) {
      console.warn('SSE connection failed:', e);
    }

    return () => {
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [selectedSessionId]);

  // Format Mixlr embed URL
  let embedUrl = radioState.url;
  if (embedUrl && embedUrl.includes('mixlr.com') && !embedUrl.includes('/embed')) {
    const subMatch = embedUrl.match(/^https?:\/\/([^.]+)\.mixlr\.com/i);
    if (subMatch && subMatch[1] && subMatch[1] !== 'www' && subMatch[1] !== 'api') {
      embedUrl = `${embedUrl.replace(/\/+$/, '')}/embed`;
    } else {
      const parts = embedUrl.split('/');
      const username = parts[parts.length - 1] || parts[parts.length - 2];
      if (username && username !== 'users') {
        embedUrl = `https://mixlr.com/users/${username}/embed?autoplay=false`;
      }
    }
  }

  const activeSession = sessions.find(s => s.id === selectedSessionId);
  const isViewingPastSession =
    activeSession &&
    radioState.current_session_id &&
    activeSession.id !== radioState.current_session_id &&
    !activeSession.is_live;

  const displayTitle = isViewingPastSession
    ? activeSession.title
    : radioState.title || activeSession?.title || 'Joshua Generation Live Radio';

  const displayDescription = isViewingPastSession
    ? activeSession.description || 'Recorded Live Radio Broadcast & Comment Replay'
    : radioState.description || activeSession?.description || 'Broadcasting Sermons, Prophetic Word & Worship Live';

  const displayBanner = isViewingPastSession
    ? activeSession.banner_url || radioState.banner_url
    : radioState.banner_url || activeSession?.banner_url;

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!userName.trim() || !messageInput.trim() || isSubmitting) return;

    const cleanName = userName.trim();
    const cleanMsg = messageInput.trim();

    const normalizedName = cleanName.toLowerCase().replace(/['’`]/g, '');
    const isReservedName =
      normalizedName === 'admin' ||
      normalizedName === 'administrator' ||
      normalizedName === 'superadmin' ||
      normalizedName.includes('admin') ||
      normalizedName.includes('joshua generation') ||
      normalizedName.includes('joshuas generation') ||
      normalizedName.includes('joshuasgeneration') ||
      normalizedName.includes('apostle joshua');

    if (isReservedName && !isAdmin) {
      setErrorMsg("The name 'Admin' or 'Joshua's Generation' is reserved for logged-in administrators. Please use another name.");
      return;
    }

    localStorage.setItem('jg_radio_username', cleanName);

    setIsSubmitting(true);
    try {
      const saved = await api.postRadioComment(
        cleanName,
        cleanMsg,
        selectedSessionId || radioState.current_session_id || undefined
      );
      setMessageInput('');
      if (!selectedSessionId && saved.session_id) {
        setSelectedSessionId(saved.session_id);
      }
      setComments(prev => (prev.some(c => c.id === saved.id) ? prev : [...prev, saved]));
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to post comment');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTogglePinComment = async (comment: RadioComment) => {
    if (!isAdmin) return;
    const nextPinned = !comment.is_pinned;
    try {
      await api.pinRadioComment(comment.id, comment.session_id, nextPinned);
      setComments(prev =>
        prev.map(c => {
          if (c.id === comment.id) return { ...c, is_pinned: nextPinned };
          if (nextPinned && c.session_id === comment.session_id) return { ...c, is_pinned: false };
          return c;
        })
      );
    } catch (err: any) {
      alert(err.message || 'Failed to pin/unpin comment');
    }
  };

  const handleDeleteCommentLive = async (commentId: string) => {
    if (!isAdmin) return;
    if (!window.confirm('Delete this comment?')) return;
    try {
      await api.deleteRadioComment(commentId);
      setComments(prev => prev.filter(c => c.id !== commentId));
    } catch (err: any) {
      alert(err.message || 'Failed to delete comment');
    }
  };

  const renderMessageWithLinks = (text: string) => {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const parts = text.split(urlRegex);
    return parts.map((part, idx) => {
      if (part.match(urlRegex)) {
        return (
          <a
            key={idx}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="text-amber-400 hover:text-amber-300 underline font-semibold break-all"
          >
            {part}
          </a>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  const pinnedComment = comments.find(c => c.is_pinned);

  const handleShare = () => {
    const url = window.location.href;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    }
  };

  const formatTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const formatDate = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return '';
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white pt-20 pb-16">
      {/* Ambient Background Glow */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute -top-40 -left-40 w-96 h-96 bg-royal-blue-600/20 rounded-full blur-[120px]" />
        <div className="absolute top-1/3 -right-40 w-96 h-96 bg-amber-500/10 rounded-full blur-[130px]" />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
        {/* Top Bar Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            {onBack && (
              <button
                onClick={onBack}
                className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-white text-xs font-semibold transition-all cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
            )}
            <div className="flex items-center gap-2.5">
              <div className={cn(
                "flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider border",
                radioState.active
                  ? "bg-red-500/20 text-red-400 border-red-500/30"
                  : "bg-white/5 text-gray-400 border-white/10"
              )}>
                <span className={cn(
                  "w-2 h-2 rounded-full",
                  radioState.active ? "bg-red-500 animate-ping" : "bg-gray-500"
                )} />
                {radioState.active ? 'Live On Air' : 'Broadcast Standby'}
              </div>
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs text-gray-300 font-medium">
                <Users className="w-3.5 h-3.5 text-amber-400" />
                <span>{listenerCount} tuning in</span>
              </div>
            </div>
          </div>

          <button
            onClick={handleShare}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-gray-200 transition-all cursor-pointer"
          >
            {copiedLink ? (
              <>
                <Check className="w-4 h-4 text-emerald-400" />
                <span className="text-emerald-400">Link Copied!</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4 text-amber-400" />
                <span>Share Live Radio</span>
              </>
            )}
          </button>
        </div>

        {/* Main YouTube-Live Style Grid: Left = Banner + Mixlr Stream + Archive, Right = Live Chat/Comments */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (7 cols): Broadcast Banner, Mixlr Audio Player & Details */}
          <div className="lg:col-span-7 space-y-6">
            {/* Hero Broadcast Card */}
            <div className="rounded-3xl overflow-hidden bg-slate-900/90 border border-white/10 shadow-2xl">
              {/* Ongoing Live Mixlr Banner */}
              <div className="relative aspect-[16/9] max-h-[360px] w-full bg-gradient-to-br from-royal-blue-950 via-slate-900 to-slate-950 overflow-hidden flex items-center justify-center">
                {displayBanner ? (
                  <>
                    <img
                      src={displayBanner}
                      alt={displayTitle}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/40 to-transparent" />
                  </>
                ) : (
                  <div className="relative flex flex-col items-center justify-center text-center p-8">
                    <div className="w-24 h-24 rounded-full bg-gradient-to-tr from-royal-blue-600 to-amber-500 p-0.5 shadow-2xl mb-4">
                      <div className="w-full h-full rounded-full bg-slate-950 flex items-center justify-center">
                        <Radio className={cn("w-10 h-10 text-amber-400", radioState.active && "animate-pulse")} />
                      </div>
                    </div>
                    <span className="text-xs uppercase tracking-[0.25em] text-amber-400/90 font-semibold">
                      Joshua Generation Ministries
                    </span>
                    <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
                      {displayTitle}
                    </h2>
                  </div>
                )}

                {/* Floating Status Badge over Banner */}
                <div className="absolute top-4 left-4 flex items-center gap-2">
                  {isViewingPastSession ? (
                    <span className="px-3 py-1.5 rounded-xl bg-amber-500/90 backdrop-blur-md text-slate-950 text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 shadow-lg">
                      <History className="w-3.5 h-3.5" /> Past Broadcast Replay
                    </span>
                  ) : radioState.active ? (
                    <span className="px-3 py-1.5 rounded-xl bg-red-600/95 backdrop-blur-md text-white text-xs font-extrabold uppercase tracking-wider flex items-center gap-2 shadow-lg">
                      <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                      Mixlr Live Stream
                    </span>
                  ) : (
                    <span className="px-3 py-1.5 rounded-xl bg-slate-900/85 backdrop-blur-md text-gray-300 border border-white/10 text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-gray-400" /> Off-Air
                    </span>
                  )}
                </div>

                {/* Equalizer Bars Animation when Live */}
                {radioState.active && !isViewingPastSession && (
                  <div className="absolute bottom-4 right-4 flex items-end gap-1 bg-slate-950/80 backdrop-blur-md px-3 py-2 rounded-xl border border-white/10">
                    <Volume2 className="w-4 h-4 text-amber-400 mr-1" />
                    <span className="w-1 h-3 bg-amber-400 rounded-full animate-[pulse_0.8s_infinite]" />
                    <span className="w-1 h-5 bg-amber-400 rounded-full animate-[pulse_1.1s_infinite]" />
                    <span className="w-1 h-2.5 bg-amber-400 rounded-full animate-[pulse_0.6s_infinite]" />
                    <span className="w-1 h-4 bg-amber-400 rounded-full animate-[pulse_0.9s_infinite]" />
                  </div>
                )}
              </div>

              {/* Mixlr Embedded Audio Player Section */}
              <div className="p-6 space-y-5">
                <div className="rounded-2xl overflow-hidden bg-slate-950 border border-white/10 shadow-inner">
                  <div className="px-4 py-2 bg-white/5 border-b border-white/5 flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5" /> Official Mixlr Audio Player
                    </span>
                    <a
                      href={radioState.url.replace('/embed', '')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-gray-400 hover:text-white transition-colors"
                    >
                      Open on Mixlr ↗
                    </a>
                  </div>
                  <div className="h-[130px] w-full bg-slate-950">
                    <iframe
                      src={embedUrl}
                      width="100%"
                      height="100%"
                      scrolling="no"
                      frameBorder="no"
                      marginHeight={0}
                      marginWidth={0}
                      title="Mixlr Live Radio Stream"
                      className="w-full h-full"
                    />
                  </div>
                </div>

                {/* Ongoing Broadcast Details */}
                <div className="space-y-2 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                      {displayTitle}
                    </h1>
                    {activeSession?.started_at && (
                      <span className="text-xs text-gray-400 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-amber-400" />
                        {formatDate(activeSession.started_at)}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-gray-300 leading-relaxed whitespace-pre-line">
                    {displayDescription}
                  </p>
                </div>
              </div>
            </div>

            {/* Past Broadcasts / Archive Selector (Read Comments Like YouTube) */}
            {sessions.length > 0 && (
              <div className="rounded-3xl bg-slate-900/80 border border-white/10 p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-base font-bold text-white flex items-center gap-2">
                      <History className="w-4 h-4 text-amber-400" />
                      Broadcasts & Comment Archives
                    </h3>
                    <p className="text-xs text-gray-400 mt-0.5">
                      Select any broadcast session to read all comments from that stream
                    </p>
                  </div>
                  {isViewingPastSession && radioState.current_session_id && (
                    <button
                      onClick={() => setSelectedSessionId(radioState.current_session_id)}
                      className="px-3 py-1.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/30 text-xs font-bold transition-all cursor-pointer"
                    >
                      Return to Current Live
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
                  {sessions.map((session) => {
                    const isSelected = session.id === selectedSessionId;
                    return (
                      <button
                        key={session.id}
                        onClick={() => setSelectedSessionId(session.id)}
                        className={cn(
                          "flex items-center gap-3 p-3 rounded-2xl border text-left transition-all cursor-pointer",
                          isSelected
                            ? "bg-royal-blue-600/25 border-royal-blue-500/60 shadow-md"
                            : "bg-white/5 hover:bg-white/10 border-white/10"
                        )}
                      >
                        <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-800 flex-shrink-0 flex items-center justify-center border border-white/10">
                          {session.banner_url ? (
                            <img
                              src={session.banner_url}
                              alt={session.title}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Play className="w-5 h-5 text-amber-400" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {session.is_live && (
                              <span className="px-1.5 py-0.5 rounded bg-red-500 text-[9px] font-bold uppercase text-white">
                                Live
                              </span>
                            )}
                            <p className="text-xs font-bold text-white truncate">
                              {session.title}
                            </p>
                          </div>
                          <div className="flex items-center gap-3 mt-1 text-[11px] text-gray-400">
                            <span>{formatDate(session.started_at)}</span>
                            <span className="flex items-center gap-1 text-amber-400">
                              <MessageSquare className="w-3 h-3" />
                              {session.comment_count || 0} comments
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right Column (5 cols): YouTube-Style Live Comments & Replay Feed */}
          <div className="lg:col-span-5">
            <div className="rounded-3xl bg-slate-900/90 border border-white/10 shadow-2xl flex flex-col h-[700px] overflow-hidden">
              {/* Comments Header */}
              <div className="px-5 py-4 border-b border-white/10 bg-white/[0.02] flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
                    <MessageSquare className="w-4 h-4 text-amber-400" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      {isViewingPastSession ? 'Broadcast Comments Replay' : 'Live Radio Comments'}
                      <span className="px-2 py-0.5 rounded-full bg-white/10 text-[11px] font-semibold text-gray-300">
                        {comments.length}
                      </span>
                    </h2>
                    <p className="text-[11px] text-gray-400 truncate max-w-[220px]">
                      {displayTitle}
                    </p>
                  </div>
                </div>
                {!isViewingPastSession && radioState.active && (
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
                    <Sparkles className="w-3 h-3" /> Real-time
                  </span>
                )}
              </div>

              {/* Pinned Comment Banner (e.g., Giving Link / Announcement) */}
              {pinnedComment && (
                <div className="px-4 py-3 bg-gradient-to-r from-amber-500/20 via-amber-500/10 to-transparent border-b border-amber-500/30 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-6 h-6 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center flex-shrink-0 mt-0.5">
                      <Pin className="w-3.5 h-3.5 text-amber-400" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400">
                          Pinned by {pinnedComment.user_name}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-white mt-0.5 break-words whitespace-pre-line leading-relaxed">
                        {renderMessageWithLinks(pinnedComment.message)}
                      </p>
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => handleTogglePinComment(pinnedComment)}
                      className="p-1 rounded-lg hover:bg-white/10 text-amber-300 hover:text-white text-[10px] font-semibold flex-shrink-0 cursor-pointer"
                      title="Unpin comment"
                    >
                      Unpin
                    </button>
                  )}
                </div>
              )}

              {/* Comments Feed */}
              <div
                ref={chatContainerRef}
                className="flex-1 overflow-y-auto p-5 space-y-4 scroll-smooth"
              >
                {isLoadingComments ? (
                  <div className="h-full flex flex-col items-center justify-center text-gray-400 gap-2">
                    <div className="w-7 h-7 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
                    <p className="text-xs">Loading broadcast comments...</p>
                  </div>
                ) : comments.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center px-6">
                    <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mb-3">
                      <MessageSquare className="w-6 h-6 text-gray-500" />
                    </div>
                    <p className="text-sm font-semibold text-gray-300">
                      No comments yet for this broadcast
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                      Be the first to share your testimony, prayer point, or comment below!
                    </p>
                  </div>
                ) : (
                  comments.map((c) => {
                    return (
                      <div
                        key={c.id}
                        className={cn(
                          "group flex items-start gap-3 p-3 rounded-2xl border transition-colors",
                          c.is_pinned
                            ? "bg-amber-500/10 border-amber-500/30"
                            : "bg-white/[0.03] hover:bg-white/[0.06] border-white/5"
                        )}
                      >
                        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-royal-blue-600 to-indigo-700 flex items-center justify-center text-xs font-bold text-white flex-shrink-0 shadow-sm">
                          {c.user_name.charAt(0).toUpperCase()}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-xs font-bold text-amber-400 truncate">
                                {c.user_name}
                              </span>
                              {c.is_pinned && (
                                <span className="px-1.5 py-0.5 rounded bg-white/10 text-amber-300 text-[9px] font-semibold flex items-center gap-0.5 flex-shrink-0">
                                  <Pin className="w-2.5 h-2.5" /> Pinned
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {isAdmin && (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleTogglePinComment(c)}
                                    className={cn(
                                      "p-1 rounded-lg transition-colors cursor-pointer",
                                      c.is_pinned
                                        ? "bg-amber-500/20 text-amber-400 hover:bg-amber-500/30"
                                        : "text-gray-400 hover:text-amber-400 hover:bg-white/10"
                                    )}
                                    title={c.is_pinned ? "Unpin comment" : "Pin comment to top"}
                                  >
                                    <Pin className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteCommentLive(c.id)}
                                    className="p-1 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                                    title="Delete comment"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                              <span className="text-[10px] text-gray-500 flex items-center gap-1">
                                <Clock className="w-2.5 h-2.5" />
                                {formatTime(c.created_at)}
                              </span>
                            </div>
                          </div>
                          <p className="text-xs sm:text-sm text-gray-200 mt-1 break-words whitespace-pre-line leading-relaxed">
                            {renderMessageWithLinks(c.message)}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={commentsEndRef} />
              </div>

              {/* Comment Input Form */}
              <form
                onSubmit={handlePostComment}
                className="p-4 border-t border-white/10 bg-slate-950/80 space-y-3"
              >
                {errorMsg && (
                  <div className="px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs font-medium">
                    {errorMsg}
                  </div>
                )}

                {isAdmin && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-amber-400/90 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Shield className="w-3.5 h-3.5" /> Logged in as Admin (Pin & Delete enabled)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setUserName("Joshua's Generation")}
                        className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        Use "Joshua's Generation"
                      </button>
                      <button
                        type="button"
                        onClick={() => setUserName("Admin")}
                        className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        Use "Admin"
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <User className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={userName}
                      onChange={(e) => {
                        setUserName(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                      }}
                      placeholder="Your Name"
                      required
                      className="w-full pl-8 pr-3 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs sm:text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-amber-400/60"
                    />
                  </div>
                </div>

                <div className="space-y-2.5">
                  <textarea
                    rows={4}
                    value={messageInput}
                    onChange={(e) => setMessageInput(e.target.value)}
                    placeholder={
                      isViewingPastSession
                        ? "Add a comment to this broadcast..."
                        : "Say Amen, share a comment, testimony, or prayer point..."
                    }
                    required
                    className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 text-xs sm:text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-amber-400/60 resize-y min-h-[96px] leading-relaxed"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={isSubmitting || !userName.trim() || !messageInput.trim()}
                      className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:opacity-40 text-slate-950 font-bold text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer shadow-lg"
                    >
                      <Send className="w-4 h-4" />
                      <span>{isSubmitting ? 'Sending...' : 'Send Comment'}</span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

