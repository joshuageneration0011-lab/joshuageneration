import { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  PlayCircle,
  AlertCircle,
  Clock,
  ExternalLink,
  CheckCircle2,
  Share2,
  Check,
  Copy,
  Sun,
  Moon,
  Sunrise,
  Sunset,
  HelpCircle,
  Globe,
  ShieldCheck
} from 'lucide-react';
import { api, resolveApiUrl } from '@/utils/api';
import { cn } from '@/utils/cn';
import type { PrayerWatchConfig, PrayerWatchItem } from '@/types';

interface PrayerWatchPageProps {
  onBack?: () => void;
  onOpenTimeConverter?: () => void;
}

const FALLBACK_CONFIG: PrayerWatchConfig = {
  title: "Joshua's Generation 24/7 Prayer Watch",
  subtitle: "Join believers around the world in unbroken, round-the-clock intercession. Follow the 3 simple steps below to get started.",
  videoUrl: "",
  videoPosterUrl: "",
  videoTitle: "Step 1: Watch This Tutorial Video First (Very Important!)",
  videoDescription: "Please watch this short video before clicking any link below. It explains clearly how the 24/7 Prayer Watch works, how to pick the exact WhatsApp Watch group for your prayer time, and how to join the main Telegram group.",
  telegramUrl: "https://t.me/+sB23ERSL0dM2OTk0",
  telegramTitle: "Main 24/7 Prayer Watch Telegram Group",
  telegramDescription: "All prayer intercessors across every watch must join our main Telegram group for general updates, prayer points, audio sessions, and coordination.",
  watches: [
    { id: "watch_1", name: "Prayer Watch 1", timeSlot: "12:00 AM – 2:00 AM (WAT)", startHourWat: 0, whatsappUrl: "https://chat.whatsapp.com/CHWBg3bT5kX1WWoCBAterV" },
    { id: "watch_2", name: "Prayer Watch 2", timeSlot: "2:00 AM – 4:00 AM (WAT)", startHourWat: 2, whatsappUrl: "https://chat.whatsapp.com/FvhgdjDeSYX8kYLDr1RuhN?mode=gi_t" },
    { id: "watch_3", name: "Prayer Watch 3", timeSlot: "4:00 AM – 6:00 AM (WAT)", startHourWat: 4, whatsappUrl: "https://chat.whatsapp.com/K9PuepJPDj9Hw0SzuQZ5Dv?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_4", name: "Prayer Watch 4", timeSlot: "6:00 AM – 8:00 AM (WAT)", startHourWat: 6, whatsappUrl: "https://chat.whatsapp.com/D26Bf6Kl4NX5OTjG6XCDzS?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_5", name: "Prayer Watch 5", timeSlot: "8:00 AM – 10:00 AM (WAT)", startHourWat: 8, whatsappUrl: "https://chat.whatsapp.com/KyMgSIfW46y2N6gPCM0qBl?s=sh&p=i&mlu=0&ilr=0&amv=2" },
    { id: "watch_6", name: "Prayer Watch 6", timeSlot: "10:00 AM – 12:00 PM (WAT)", startHourWat: 10, whatsappUrl: "https://chat.whatsapp.com/KiX1Xu0k9xOFLJZf1nBYGl?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_7", name: "Prayer Watch 7", timeSlot: "12:00 PM – 2:00 PM (WAT)", startHourWat: 12, whatsappUrl: "https://chat.whatsapp.com/FoyRX9V6FqW5EjvppZbw4J?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_8", name: "Prayer Watch 8", timeSlot: "2:00 PM – 4:00 PM (WAT)", startHourWat: 14, whatsappUrl: "https://chat.whatsapp.com/DBAuFjn3cVP4Zx05qx8FEa?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_9", name: "Prayer Watch 9", timeSlot: "4:00 PM – 6:00 PM (WAT)", startHourWat: 16, whatsappUrl: "https://chat.whatsapp.com/DtBXZcqSKAt32YX16Q3Gao?s=cl&p=a&mlu=0&amv=3" },
    { id: "watch_10", name: "Prayer Watch 10", timeSlot: "6:00 PM – 8:00 PM (WAT)", startHourWat: 18, whatsappUrl: "https://chat.whatsapp.com/Gq4D7x2FCH96DTjkirkx1x" },
    { id: "watch_11", name: "Prayer Watch 11", timeSlot: "8:00 PM – 10:00 PM (WAT)", startHourWat: 20, whatsappUrl: "https://chat.whatsapp.com/CS1anVAkPH77az4CPKCx4w?s=cl&p=a&ilr=1&amv=3" },
    { id: "watch_12", name: "Prayer Watch 12", timeSlot: "10:00 PM – 12:00 AM (WAT)", startHourWat: 22, whatsappUrl: "https://chat.whatsapp.com/GdjjvLo7VEd1Znh2ieySPm?s=cl&p=a&mlu=0&amv=3" },
  ]
};

function getVideoEmbedInfo(url: string): { type: 'youtube' | 'vimeo' | 'direct' | 'none'; src: string } {
  if (!url || !url.trim()) return { type: 'none', src: '' };
  const clean = url.trim();

  // YouTube
  const ytMatch = clean.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    return { type: 'youtube', src: `https://www.youtube.com/embed/${ytMatch[1]}?rel=0` };
  }

  // Vimeo
  const vimeoMatch = clean.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch && vimeoMatch[1]) {
    return { type: 'vimeo', src: `https://player.vimeo.com/video/${vimeoMatch[1]}` };
  }

  // Direct uploaded video file or external MP4/WebM/MOV URL
  return { type: 'direct', src: resolveApiUrl(clean) };
}

function getLocalWatchEquivalent(startHourWat?: number): string | null {
  if (startHourWat === undefined || startHourWat === null || isNaN(startHourWat)) return null;
  try {
    const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!userTz) return null;

    const now = new Date();
    const startUtcHour = (startHourWat - 1 + 24) % 24;
    const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), startUtcHour, 0, 0));
    const endDate = new Date(startDate.getTime() + 2 * 60 * 60 * 1000);

    // Check if user is already at UTC+1 (same offset as WAT)
    const watStartStr = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true }).format(startDate);
    const localStartStr = new Intl.DateTimeFormat('en-US', { timeZone: userTz, hour: 'numeric', minute: '2-digit', hour12: true }).format(startDate);
    if (watStartStr === localStartStr) return null;

    const localEndStr = new Intl.DateTimeFormat('en-US', { timeZone: userTz, hour: 'numeric', minute: '2-digit', hour12: true }).format(endDate);
    const tzAbbr = new Intl.DateTimeFormat('en-US', { timeZone: userTz, timeZoneName: 'short' })
      .formatToParts(startDate)
      .find(p => p.type === 'timeZoneName')?.value || '';

    return `${localStartStr} – ${localEndStr}${tzAbbr ? ` (${tzAbbr})` : ''}`;
  } catch {
    return null;
  }
}

function getWatchPeriodIcon(hour?: number) {
  if (hour === undefined) return Clock;
  if (hour >= 0 && hour < 6) return Moon;
  if (hour >= 6 && hour < 12) return Sunrise;
  if (hour >= 12 && hour < 18) return Sun;
  return Sunset;
}

export default function PrayerWatchPage({ onBack, onOpenTimeConverter }: PrayerWatchPageProps) {
  const [config, setConfig] = useState<PrayerWatchConfig>(FALLBACK_CONFIG);
  const [loading, setLoading] = useState(true);
  const [periodFilter, setPeriodFilter] = useState<'all' | 'am' | 'pm'>('all');
  const [copiedPage, setCopiedPage] = useState(false);
  const [copiedTelegram, setCopiedTelegram] = useState(false);

  useEffect(() => {
    api.getPrayerWatchConfig()
      .then(data => {
        if (data) setConfig(data);
      })
      .catch(err => console.error('Failed to load prayer watch config:', err))
      .finally(() => setLoading(false));
  }, []);

  const videoInfo = useMemo(() => getVideoEmbedInfo(config.videoUrl), [config.videoUrl]);

  const filteredWatches = useMemo(() => {
    const list = config.watches || [];
    if (periodFilter === 'all') return list;
    return list.filter((w, idx) => {
      const hr = w.startHourWat !== undefined ? w.startHourWat : idx * 2;
      if (periodFilter === 'am') return hr < 12;
      return hr >= 12;
    });
  }, [config.watches, periodFilter]);

  const handleSharePage = () => {
    const url = 'https://joshuasgeneration.com/prayer-watch';
    if (navigator.share) {
      navigator.share({
        title: config.title,
        text: "Watch the tutorial video and join Joshua's Generation 24/7 Prayer Watch on Telegram & WhatsApp!",
        url,
      }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(url);
      setCopiedPage(true);
      setTimeout(() => setCopiedPage(false), 2500);
    }
  };

  const handleCopyTelegram = () => {
    if (!config.telegramUrl) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(config.telegramUrl);
      setCopiedTelegram(true);
      setTimeout(() => setCopiedTelegram(false), 2500);
    }
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 pt-24 pb-20 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl mx-auto">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
          {onBack ? (
            <button
              onClick={onBack}
              className="inline-flex items-center gap-2 text-gray-600 hover:text-royal-blue-600 transition-colors font-medium text-sm bg-white px-4 py-2.5 rounded-xl border border-gray-200 shadow-sm cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </button>
          ) : (
            <div />
          )}

          <button
            onClick={handleSharePage}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-royal-blue-50 text-royal-blue-700 border border-royal-blue-200 text-xs sm:text-sm font-semibold shadow-sm transition-colors cursor-pointer"
          >
            {copiedPage ? (
              <>
                <Check className="w-4 h-4 text-emerald-600" />
                <span className="text-emerald-700">Page Link Copied!</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4" />
                <span>Share This Guide</span>
              </>
            )}
          </button>
        </div>

        {/* Hero Heading (Site Light Theme) */}
        <div className="text-center max-w-3xl mx-auto mb-10 space-y-4">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 bg-royal-blue-50 text-royal-blue-700 rounded-full text-xs font-bold tracking-wider uppercase border border-royal-blue-200/80">
            <span className="w-2 h-2 rounded-full bg-gold-500 animate-pulse" />
            24/7 Unbroken Intercession
          </div>

          <h1 className="text-4xl sm:text-5xl font-extrabold text-gray-900 tracking-tight font-cormorant leading-tight">
            {config.title}
          </h1>

          <p className="text-gray-600 text-base sm:text-lg leading-relaxed max-w-2xl mx-auto">
            {config.subtitle}
          </p>

          <p className="text-gold-700 font-semibold text-sm italic font-cormorant tracking-wide">
            “The fire on the altar must be kept burning; it must not go out.” — Leviticus 6:12
          </p>
        </div>

        {/* Quick 3-Step Visual Roadmap for Laymen */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 mb-10">
          <button
            type="button"
            onClick={() => scrollToSection('step-1-video')}
            className="p-4 rounded-2xl bg-white border-2 border-gold-300 shadow-sm hover:shadow-md transition-all text-left flex items-center gap-3.5 cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-gold-100 text-gold-700 font-extrabold text-base flex items-center justify-center flex-shrink-0">
              1
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-gold-700">Start Here</div>
              <div className="text-sm font-bold text-gray-900">Watch Tutorial Video</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => scrollToSection('step-2-watches')}
            className="p-4 rounded-2xl bg-white border border-gray-200 hover:border-emerald-300 shadow-sm hover:shadow-md transition-all text-left flex items-center gap-3.5 cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 font-extrabold text-base flex items-center justify-center flex-shrink-0">
              2
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Your Time Slot</div>
              <div className="text-sm font-bold text-gray-900">Pick WhatsApp Watch</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => scrollToSection('step-3-telegram')}
            className="p-4 rounded-2xl bg-white border border-gray-200 hover:border-sky-300 shadow-sm hover:shadow-md transition-all text-left flex items-center gap-3.5 cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-700 font-extrabold text-base flex items-center justify-center flex-shrink-0">
              3
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-sky-700">Main Hub</div>
              <div className="text-sm font-bold text-gray-900">Join Telegram Group</div>
            </div>
          </button>
        </div>

        {/* ============================================================ */}
        {/* STEP 1: FEATURED TUTORIAL VIDEO (HIGH EMPHASIS)              */}
        {/* ============================================================ */}
        <section
          id="step-1-video"
          className="mb-10 rounded-3xl bg-white border-2 border-gold-300 shadow-md overflow-hidden scroll-mt-24"
        >
          {/* Prominent Important Banner */}
          <div className="bg-gradient-to-r from-amber-50 via-gold-50 to-amber-50 border-b border-gold-200 px-6 py-4 flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gold-500 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-gold-600 text-white text-[10px] font-extrabold uppercase tracking-wider">
                  Step 1 • Watch First
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
                  {config.videoTitle}
                </h2>
              </div>
              <p className="text-xs sm:text-sm text-gray-700 mt-1 leading-relaxed">
                {config.videoDescription}
              </p>
            </div>
          </div>

          {/* Video Player Area */}
          <div className="p-5 sm:p-7">
            <div className="rounded-2xl overflow-hidden bg-slate-900 border border-gray-200 shadow-inner aspect-video w-full flex items-center justify-center relative">
              {loading ? (
                <div className="flex flex-col items-center gap-2 text-gray-400">
                  <div className="w-8 h-8 rounded-full border-3 border-gold-500 border-t-transparent animate-spin" />
                  <span className="text-xs font-medium">Loading tutorial video...</span>
                </div>
              ) : videoInfo.type === 'youtube' || videoInfo.type === 'vimeo' ? (
                <iframe
                  src={videoInfo.src}
                  title="24/7 Prayer Watch Tutorial Video"
                  className="w-full h-full"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : videoInfo.type === 'direct' ? (
                <video
                  src={videoInfo.src}
                  poster={config.videoPosterUrl ? resolveApiUrl(config.videoPosterUrl) : undefined}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full h-full object-contain bg-black"
                >
                  Your browser does not support HTML5 video playback.
                </video>
              ) : (
                <div className="text-center px-6 py-10 max-w-md">
                  <div className="w-16 h-16 rounded-2xl bg-gold-500/15 border border-gold-400/30 flex items-center justify-center mx-auto mb-4">
                    <PlayCircle className="w-9 h-9 text-gold-400" />
                  </div>
                  <h3 className="text-base font-bold text-white">Tutorial Video Coming Right Up</h3>
                  <p className="text-xs sm:text-sm text-gray-400 mt-1.5 leading-relaxed">
                    The step-by-step video guide on how to join the 24/7 Prayer Watch is being uploaded. Once uploaded, press play right here to watch before joining your group.
                  </p>
                </div>
              )}
            </div>

            {/* Layman Reassurance Bar below Video */}
            <div className="mt-5 flex flex-col sm:flex-row items-center justify-between gap-4 bg-gray-50 rounded-2xl p-4 border border-gray-200/80">
              <div className="flex items-start sm:items-center gap-2.5 text-xs sm:text-sm text-gray-700">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5 sm:mt-0" />
                <span>
                  <strong>Done watching?</strong> Great! Now follow <strong>Step 2 (WhatsApp Watch)</strong> and <strong>Step 3 (Main Telegram Group)</strong> right below.
                </span>
              </div>
              <button
                type="button"
                onClick={() => scrollToSection('step-2-watches')}
                className="px-4 py-2 rounded-xl bg-royal-blue-600 hover:bg-royal-blue-700 text-white text-xs font-bold whitespace-nowrap transition-colors shadow-sm cursor-pointer border-none"
              >
                Continue to Step 2 ↓
              </button>
            </div>
          </div>
        </section>

        {/* ============================================================ */}
        {/* STEP 2: 12 PRAYER WATCHES (WHATSAPP GROUPS)                  */}
        {/* ============================================================ */}
        <section id="step-2-watches" className="mb-12 scroll-mt-24">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-extrabold uppercase tracking-wider">
                Step 2 • Choose Your Time Slot
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-900 font-cormorant">
                Select Your Prayer Watch (WhatsApp Groups)
              </h2>
              <p className="text-sm text-gray-600 max-w-2xl">
                Each Prayer Watch lasts <strong>2 hours</strong> in <strong>WAT (West Africa Time)</strong>.
                Find the time window you can commit to praying and click <strong>Join WhatsApp Watch</strong> on that watch.
              </p>
            </div>

            {/* Period Filter Pills */}
            <div className="inline-flex items-center bg-white border border-gray-200 rounded-xl p-1 shadow-xs self-start md:self-auto">
              <button
                type="button"
                onClick={() => setPeriodFilter('all')}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer border-none",
                  periodFilter === 'all'
                    ? "bg-royal-blue-600 text-white shadow-xs"
                    : "bg-transparent text-gray-600 hover:text-gray-900"
                )}
              >
                All ({config.watches.length})
              </button>
              <button
                type="button"
                onClick={() => setPeriodFilter('am')}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer border-none",
                  periodFilter === 'am'
                    ? "bg-royal-blue-600 text-white shadow-xs"
                    : "bg-transparent text-gray-600 hover:text-gray-900"
                )}
              >
                AM Watches
              </button>
              <button
                type="button"
                onClick={() => setPeriodFilter('pm')}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer border-none",
                  periodFilter === 'pm'
                    ? "bg-royal-blue-600 text-white shadow-xs"
                    : "bg-transparent text-gray-600 hover:text-gray-900"
                )}
              >
                PM Watches
              </button>
            </div>
          </div>

          {/* Watches Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredWatches.map((watch: PrayerWatchItem, index: number) => {
              const Icon = getWatchPeriodIcon(watch.startHourWat);
              const localEq = getLocalWatchEquivalent(watch.startHourWat);

              return (
                <div
                  key={watch.id || index}
                  className="bg-white rounded-2xl border border-gray-200/90 hover:border-emerald-400 hover:shadow-lg transition-all duration-200 p-5 flex flex-col justify-between gap-4 group"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-royal-blue-50 text-royal-blue-700 text-xs font-extrabold">
                        <Icon className="w-3.5 h-3.5 text-royal-blue-600" />
                        {watch.name}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                        2 Hours
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-base sm:text-lg font-extrabold text-gray-900">
                        <Clock className="w-4 h-4 text-gold-600 flex-shrink-0" />
                        <span>{watch.timeSlot}</span>
                      </div>

                      {localEq && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200/80 text-[11px] font-semibold text-amber-900">
                          <Globe className="w-3 h-3 text-amber-600 flex-shrink-0" />
                          <span>Your local time: {localEq}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <a
                    href={watch.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm shadow-sm hover:shadow-md transition-all"
                  >
                    {/* WhatsApp Chat Bubble SVG */}
                    <svg className="w-4 h-4 fill-current flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20.52 3.48A11.86 11.86 0 0 0 12.05 0C5.49 0 .16 5.33.16 11.89c0 2.09.55 4.14 1.59 5.95L0 24l6.33-1.66a11.85 11.85 0 0 0 5.71 1.46h.01c6.56 0 11.89-5.33 11.89-11.89 0-3.18-1.24-6.16-3.42-8.43zM12.05 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.84 9.84 0 0 1-1.51-5.27c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 0 1 2.9 6.99c0 5.46-4.44 9.91-9.88 9.91zm5.43-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51-.17-.01-.37-.01-.57-.01-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z" />
                    </svg>
                    <span>Join WhatsApp Watch</span>
                    <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                  </a>
                </div>
              );
            })}
          </div>
        </section>

        {/* ============================================================ */}
        {/* STEP 3: MAIN TELEGRAM GROUP                                  */}
        {/* ============================================================ */}
        <section
          id="step-3-telegram"
          className="mb-10 rounded-3xl bg-white border border-sky-200 shadow-sm hover:shadow-md transition-shadow overflow-hidden scroll-mt-24"
        >
          <div className="p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-500 to-blue-600 text-white flex items-center justify-center flex-shrink-0 shadow-md shadow-sky-500/20">
                {/* Official Telegram Paper Plane SVG */}
                <svg className="w-7 h-7 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
                </svg>
              </div>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-700 text-[10px] font-extrabold uppercase tracking-wider">
                  Step 3 • Required for Everyone
                </div>
                <h2 className="text-xl sm:text-2xl font-bold text-gray-900">
                  {config.telegramTitle}
                </h2>
                <p className="text-sm text-gray-600 leading-relaxed max-w-xl">
                  {config.telegramDescription}
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row md:flex-col gap-2.5 w-full md:w-auto flex-shrink-0">
              <a
                href={config.telegramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-600 hover:to-blue-700 text-white font-bold text-sm shadow-lg shadow-sky-500/20 transition-all whitespace-nowrap"
              >
                <span>Join Main Telegram Group</span>
                <ExternalLink className="w-4 h-4" />
              </a>

              <button
                type="button"
                onClick={handleCopyTelegram}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                {copiedTelegram ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Telegram Link Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-gray-500" />
                    <span>Copy Telegram Link</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* ============================================================ */}
        {/* LAYMAN QUICK HELP / FAQ SECTION                              */}
        {/* ============================================================ */}
        <section className="rounded-3xl bg-white border border-gray-200 p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-2.5 mb-5">
            <div className="w-9 h-9 rounded-xl bg-royal-blue-50 text-royal-blue-600 flex items-center justify-center">
              <HelpCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900">Quick Guide for First-Timers</h3>
              <p className="text-xs text-gray-500">Everything you need to know in plain, simple terms</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-sm">
            <div className="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-1.5">
              <div className="font-bold text-gray-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-royal-blue-600" />
                Do I join both WhatsApp & Telegram?
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                <strong>Yes!</strong> First join your chosen 2-hour <strong>WhatsApp Watch</strong> (Step 2), AND join the <strong>Main Telegram Group</strong> (Step 3) for general updates and live sessions.
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-1.5">
              <div className="font-bold text-gray-900 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-gold-600" />
                Which Watch should I pick?
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Pick the 2-hour watch that fits comfortably into your daily schedule. If you are unsure, watch the tutorial video in <strong>Step 1</strong> first — it walks you through choosing your watch.
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-1.5">
              <div className="font-bold text-gray-900 flex items-center gap-1.5">
                <Globe className="w-4 h-4 text-emerald-600" />
                Living outside West Africa (WAT)?
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Each Watch card automatically shows your local time when you are outside WAT. You can also check our{' '}
                {onOpenTimeConverter ? (
                  <button
                    type="button"
                    onClick={onOpenTimeConverter}
                    className="text-royal-blue-600 hover:underline font-semibold cursor-pointer bg-transparent border-none p-0 inline"
                  >
                    Global Time Converter
                  </button>
                ) : (
                  <a href="/prayer-time" className="text-royal-blue-600 hover:underline font-semibold">
                    Global Time Converter
                  </a>
                )}{' '}
                if you need to compare other countries.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
