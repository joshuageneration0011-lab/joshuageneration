import { useState, useEffect, useRef } from 'react';
import {
  Users,
  CheckCircle2,
  Clock,
  Search,
  Save,
  Trash2,
  ExternalLink,
  Copy,
  Check,
  Download,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Mail,
  Phone,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Headphones,
  Flame,
  ArrowDownWideNarrow,
  PauseCircle
} from 'lucide-react';
import { api } from '@/utils/api';
import type { SdOnboardingAdminApplicant, SdOnboardingAdminConfig, SdOnboardingTrack } from '@/types';

function formatExactDuration(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function getListeningRatePct(app: SdOnboardingAdminApplicant, tracks: SdOnboardingTrack[]): number {
  if (app.status === 'completed') return 100;
  const totalListened = app.totalListenedSeconds || 0;
  if (tracks.length === 0) {
    return app.totalTracks > 0 ? Math.round((app.completedCount / app.totalTracks) * 100) : 0;
  }
  let fracSum = 0;
  for (const t of tracks) {
    const p = app.progress?.[t.trackId];
    if (p?.completed) {
      fracSum += 1;
    } else if (p && p.listenedSeconds > 0) {
      const dur = p.durationSeconds || t.durationSeconds || 3600;
      fracSum += Math.min(0.99, p.listenedSeconds / Math.max(1, dur));
    }
  }
  const pct = Math.round((fracSum / tracks.length) * 100);
  if (totalListened > 0 && pct === 0) return 1;
  return Math.min(99, pct);
}

type ListenerTier = 'completed' | 'serious' | 'started' | 'not_started';

function getListenerTier(app: SdOnboardingAdminApplicant): ListenerTier {
  if (app.status === 'completed') return 'completed';
  const secs = app.totalListenedSeconds || 0;
  if (secs >= 900 || (app.completedCount || 0) >= 1) return 'serious'; // 15+ mins or >=1 teaching completed
  if (secs > 0) return 'started';
  return 'not_started';
}

export default function SonsDaughtersAdminTab() {
  const [activeSubTab, setActiveSubTab] = useState<'applicants' | 'settings'>('applicants');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [config, setConfig] = useState<SdOnboardingAdminConfig | null>(null);
  const [tracks, setTracks] = useState<SdOnboardingTrack[]>([]);
  const [applicants, setApplicants] = useState<SdOnboardingAdminApplicant[]>([]);
  const [sermonIdsText, setSermonIdsText] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'listening' | 'not_started' | 'completed'>('all');
  const [sortBy, setSortBy] = useState<'most_listened' | 'highest_rate' | 'recently_active' | 'newest'>('most_listened');
  const [showSpotlight, setShowSpotlight] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const listTopRef = useRef<HTMLDivElement | null>(null);

  const publicPageUrl = 'https://joshuasgeneration.com/join-sons-and-daughters';

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await api.getSdOnboardingAdminOverview();
      setConfig(data.config);
      setTracks(data.tracks || []);
      setApplicants(data.applicants || []);
      setSermonIdsText((data.config?.sermonIds || []).join('\n'));
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to load onboarding data.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleSaveConfig = async () => {
    if (!config) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const parsedIds = sermonIdsText
        .split(/[\n,]+/)
        .map(s => {
          const trimmed = s.trim();
          // Also allow pasting full sermon URLs like https://joshuasgeneration.com/sermon/sermon_private_47467
          const m = trimmed.match(/\/sermon\/([^/?#]+)/i);
          return m ? m[1] : trimmed;
        })
        .filter(Boolean);

      const saved = await api.saveSdOnboardingConfig({
        ...config,
        sermonIds: parsedIds.length > 0 ? parsedIds : config.sermonIds
      });
      setConfig(saved);
      setSermonIdsText((saved.sermonIds || []).join('\n'));
      setStatusMsg({ type: 'success', text: 'Sons & Daughters onboarding settings saved!' });
      await loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleManualApprove = async (app: SdOnboardingAdminApplicant) => {
    if (!window.confirm(`Manually approve ${app.fullName} and email them the Sons & Daughters WhatsApp Group link?`)) {
      return;
    }
    try {
      await api.approveSdApplicant(app.id);
      setStatusMsg({ type: 'success', text: `${app.fullName} has been approved and emailed the WhatsApp group link.` });
      await loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to approve applicant.' });
    }
  };

  const handleDeleteApplicant = async (app: SdOnboardingAdminApplicant) => {
    if (!window.confirm(`Delete applicant ${app.fullName} (${app.email})? This cannot be undone.`)) {
      return;
    }
    try {
      await api.deleteSdApplicant(app.id);
      setApplicants(prev => prev.filter(a => a.id !== app.id));
      setStatusMsg({ type: 'success', text: `Deleted ${app.fullName}.` });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to delete applicant.' });
    }
  };

  const handleExportCsv = () => {
    const headers = ['Full Name', 'Email', 'Phone', 'Status', 'Completed Parts', 'Total Parts', 'Listened (mins)', 'Understanding of Spiritual Fatherhood', 'Applied Date'];
    const rows = applicants.map(a => [
      a.fullName,
      a.email,
      a.phone,
      a.status,
      String(a.completedCount),
      String(a.totalTracks),
      String(Math.round((a.totalListenedSeconds || 0) / 60)),
      a.understanding,
      a.createdAt ? new Date(a.createdAt).toLocaleString() : ''
    ]);
    const csv = [headers, ...rows]
      .map(r => r.map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sons-and-daughters-applicants-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyPublicLink = async () => {
    try {
      await navigator.clipboard.writeText(publicPageUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {}
  };

  const totalCount = applicants.length;
  const completedCount = applicants.filter(a => a.status === 'completed').length;
  const activelyListeningCount = applicants.filter(a => a.status !== 'completed' && (a.totalListenedSeconds || 0) > 0).length;
  const seriousListenersCount = applicants.filter(a => a.status !== 'completed' && getListenerTier(a) === 'serious').length;
  const notStartedCount = applicants.filter(a => a.status !== 'completed' && (a.totalListenedSeconds || 0) <= 0).length;

  // Top active listeners (started listening, ranked from MOST time listened to LEAST)
  const activeListenersRanked = [...applicants]
    .filter(a => (a.totalListenedSeconds || 0) > 0 || a.status === 'completed')
    .sort((a, b) => {
      const timeDiff = (b.totalListenedSeconds || 0) - (a.totalListenedSeconds || 0);
      if (timeDiff !== 0) return timeDiff;
      const compDiff = (b.completedCount || 0) - (a.completedCount || 0);
      if (compDiff !== 0) return compDiff;
      return getListeningRatePct(b, tracks) - getListeningRatePct(a, tracks);
    });

  const filteredApplicants = applicants
    .filter(a => {
      if (filterStatus === 'completed' && a.status !== 'completed') return false;
      if (filterStatus === 'listening' && (a.status === 'completed' || (a.totalListenedSeconds || 0) <= 0)) return false;
      if (filterStatus === 'not_started' && (a.status === 'completed' || (a.totalListenedSeconds || 0) > 0)) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        a.fullName.toLowerCase().includes(q) ||
        a.email.toLowerCase().includes(q) ||
        a.phone.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'most_listened') {
        const timeDiff = (b.totalListenedSeconds || 0) - (a.totalListenedSeconds || 0);
        if (timeDiff !== 0) return timeDiff;
        const compDiff = (b.completedCount || 0) - (a.completedCount || 0);
        if (compDiff !== 0) return compDiff;
        return getListeningRatePct(b, tracks) - getListeningRatePct(a, tracks);
      }
      if (sortBy === 'highest_rate') {
        const rateDiff = getListeningRatePct(b, tracks) - getListeningRatePct(a, tracks);
        if (rateDiff !== 0) return rateDiff;
        return (b.totalListenedSeconds || 0) - (a.totalListenedSeconds || 0);
      }
      if (sortBy === 'recently_active') {
        const tA = a.lastActiveAt ? new Date(a.lastActiveAt).getTime() : 0;
        const tB = b.lastActiveAt ? new Date(b.lastActiveAt).getTime() : 0;
        if (tB !== tA) return tB - tA;
        return (b.totalListenedSeconds || 0) - (a.totalListenedSeconds || 0);
      }
      const cA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const cB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return cB - cA;
    });

  // Reset to page 1 when search, filter, sort, or page size changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, filterStatus, sortBy, pageSize]);

  const totalFiltered = filteredApplicants.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalFiltered);
  const paginatedApplicants = filteredApplicants.slice(startIndex, endIndex);

  const goToPage = (page: number) => {
    const next = Math.max(1, Math.min(page, totalPages));
    setCurrentPage(next);
    setExpandedId(null);
    if (listTopRef.current) {
      listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Build compact numbered page buttons with ellipsis when many pages exist
  const getPageNumbers = (): (number | 'ellipsis')[] => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: (number | 'ellipsis')[] = [1];
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    if (start > 2) pages.push('ellipsis');
    for (let p = start; p <= end; p++) pages.push(p);
    if (end < totalPages - 1) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  };

  if (loading && !config) {
    return (
      <div className="p-10 text-center text-gray-500">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-royal-blue-600" />
        Loading Sons &amp; Daughters Onboarding...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-gray-200 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xs">
        <div>
          <h2 className="text-xl font-extrabold text-gray-900">Sons &amp; Daughters of Faith Onboarding</h2>
          <p className="text-sm text-gray-500 mt-0.5">
            Track applicants, verify sermon listening progress, and manage the WhatsApp invite link &amp; automated emails.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyPublicLink}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold cursor-pointer border-none"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedLink ? 'Link Copied!' : 'Copy Public Link'}
          </button>
          <a
            href={publicPageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-royal-blue-50 hover:bg-royal-blue-100 text-royal-blue-700 text-xs font-bold"
          >
            Open Page <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer border-none"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold cursor-pointer border-none"
            title="Refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Status Toast */}
      {statusMsg && (
        <div
          className={`p-4 rounded-2xl text-sm font-semibold border ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => { setActiveSubTab('applicants'); setFilterStatus('all'); }}
          className={`text-left bg-white rounded-2xl border p-5 flex items-center gap-4 cursor-pointer transition-colors ${
            filterStatus === 'all' && activeSubTab === 'applicants' ? 'border-[#0b1329] ring-1 ring-[#0b1329]/15' : 'border-gray-200 hover:border-gray-300'
          }`}
        >
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{totalCount}</div>
            <div className="text-xs font-semibold text-gray-500">Total Applicants</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setActiveSubTab('applicants'); setFilterStatus('listening'); setSortBy('most_listened'); }}
          className={`text-left bg-white rounded-2xl border p-5 flex items-center gap-4 cursor-pointer transition-colors ${
            filterStatus === 'listening' && activeSubTab === 'applicants' ? 'border-indigo-600 ring-1 ring-indigo-600/20' : 'border-gray-200 hover:border-indigo-300'
          }`}
        >
          <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center flex-shrink-0">
            <Headphones className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{activelyListeningCount}</div>
            <div className="text-xs font-semibold text-gray-500">
              Already Listening{seriousListenersCount > 0 ? ` (${seriousListenersCount} serious)` : ''}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setActiveSubTab('applicants'); setFilterStatus('not_started'); }}
          className={`text-left bg-white rounded-2xl border p-5 flex items-center gap-4 cursor-pointer transition-colors ${
            filterStatus === 'not_started' && activeSubTab === 'applicants' ? 'border-gray-500 ring-1 ring-gray-500/20' : 'border-gray-200 hover:border-gray-300'
          }`}
        >
          <div className="w-12 h-12 rounded-xl bg-gray-100 text-gray-500 flex items-center justify-center flex-shrink-0">
            <PauseCircle className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{notStartedCount}</div>
            <div className="text-xs font-semibold text-gray-500">Not Started (00:00)</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setActiveSubTab('applicants'); setFilterStatus('completed'); }}
          className={`text-left bg-white rounded-2xl border p-5 flex items-center gap-4 cursor-pointer transition-colors ${
            filterStatus === 'completed' && activeSubTab === 'applicants' ? 'border-emerald-600 ring-1 ring-emerald-600/20' : 'border-gray-200 hover:border-emerald-300'
          }`}
        >
          <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{completedCount}</div>
            <div className="text-xs font-semibold text-gray-500">Completed &amp; Unlocked WhatsApp</div>
          </div>
        </button>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex items-center gap-2 border-b border-gray-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveSubTab('applicants')}
          className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border-none flex items-center gap-2 ${
            activeSubTab === 'applicants'
              ? 'bg-[#0b1329] text-white'
              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          <Users className="w-4 h-4" />
          Applicants ({totalCount})
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('settings')}
          className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border-none flex items-center gap-2 ${
            activeSubTab === 'settings'
              ? 'bg-[#0b1329] text-white'
              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          <SettingsIcon className="w-4 h-4" />
          WhatsApp Link, Sermons &amp; Emails
        </button>
      </div>

      {/* APPLICANTS LIST */}
      {activeSubTab === 'applicants' && (
        <div className="space-y-5">
          {/* Dedicated Active / Serious Listeners Progress Section */}
          {activeListenersRanked.length > 0 && (
            <div className="bg-gradient-to-br from-indigo-50/80 via-white to-emerald-50/50 rounded-2xl border border-indigo-200/80 overflow-hidden shadow-xs">
              <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-indigo-100/80">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
                    <Flame className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-extrabold text-gray-900">
                      Serious &amp; Active Listeners (Ranked by Time Listened)
                    </h3>
                    <p className="text-xs text-gray-600 mt-0.5">
                      Showing applicants who have already started listening, ordered from highest listening time to lowest.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center">
                  {activelyListeningCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterStatus('listening');
                        setSortBy('most_listened');
                        if (listTopRef.current) {
                          listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer border-none"
                    >
                      View All Active ({activelyListeningCount})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowSpotlight(prev => !prev)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white hover:bg-gray-50 text-gray-700 text-xs font-bold cursor-pointer border border-gray-200"
                  >
                    {showSpotlight ? 'Hide' : 'Show'} {showSpotlight ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {showSpotlight && (
                <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
                  {activeListenersRanked.slice(0, 6).map((app, idx) => {
                    const ratePct = getListeningRatePct(app, tracks);
                    const tier = getListenerTier(app);
                    return (
                      <div
                        key={`top-${app.id}`}
                        className="bg-white rounded-xl border border-gray-200/90 p-3.5 flex items-center justify-between gap-3 shadow-2xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className={`inline-flex items-center justify-center w-6 h-6 rounded-lg text-[11px] font-extrabold flex-shrink-0 ${
                              idx === 0
                                ? 'bg-amber-100 text-amber-800'
                                : idx === 1
                                ? 'bg-slate-200 text-slate-800'
                                : idx === 2
                                ? 'bg-orange-100 text-orange-800'
                                : 'bg-indigo-50 text-indigo-700'
                            }`}>
                              #{idx + 1}
                            </span>
                            <span className="font-extrabold text-sm text-gray-900 truncate">{app.fullName}</span>
                            {tier === 'completed' ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold flex-shrink-0">
                                Completed ✓
                              </span>
                            ) : tier === 'serious' ? (
                              <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-extrabold flex-shrink-0">
                                Serious
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold flex-shrink-0">
                                Started
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex items-center gap-2.5">
                            <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${tier === 'completed' ? 'bg-emerald-500' : tier === 'serious' ? 'bg-indigo-600' : 'bg-amber-500'}`}
                                style={{ width: `${ratePct}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-bold text-gray-600 flex-shrink-0">
                              {ratePct}% ({app.completedCount}/{app.totalTracks})
                            </span>
                          </div>
                        </div>

                        <div className="text-right flex-shrink-0 pl-2 border-l border-gray-100">
                          <div className="font-mono text-sm font-extrabold text-indigo-700">
                            {formatExactDuration(app.totalListenedSeconds)}
                          </div>
                          <div className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">
                            listened
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div ref={listTopRef} className="space-y-4">
            <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by name, email, or phone..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:border-[#0b1329]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex flex-wrap bg-white border border-gray-200 rounded-xl p-1 gap-1">
                  {([
                    { id: 'all', label: `All (${totalCount})` },
                    { id: 'listening', label: `Already Listening (${activelyListeningCount})` },
                    { id: 'not_started', label: `Not Started (${notStartedCount})` },
                    { id: 'completed', label: `Completed (${completedCount})` }
                  ] as const).map(f => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFilterStatus(f.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer border-none ${
                        filterStatus === f.id ? 'bg-[#0b1329] text-white' : 'bg-transparent text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="inline-flex items-center gap-1.5 bg-white border border-gray-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-gray-600">
                  <ArrowDownWideNarrow className="w-3.5 h-3.5 text-indigo-600" />
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as any)}
                    className="bg-transparent font-bold text-gray-900 focus:outline-none cursor-pointer"
                    aria-label="Sort applicants"
                  >
                    <option value="most_listened">Most Time Listened → Least</option>
                    <option value="highest_rate">Highest Progress %</option>
                    <option value="recently_active">Recently Active</option>
                    <option value="newest">Newest Applicants</option>
                  </select>
                </div>

                <div className="inline-flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-gray-600">
                  <span>Show:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    className="bg-transparent font-bold text-gray-900 focus:outline-none cursor-pointer"
                    aria-label="Applicants per page"
                  >
                    <option value={10}>10</option>
                    <option value={20}>20</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                  <span>/ page</span>
                </div>
              </div>
            </div>

            {totalFiltered > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 px-1">
                <span>
                  Showing <strong className="text-gray-900">{startIndex + 1}–{endIndex}</strong> of{' '}
                  <strong className="text-gray-900">{totalFiltered}</strong>{' '}
                  {totalFiltered === 1 ? 'applicant' : 'applicants'}
                </span>
                <span>
                  Page <strong className="text-gray-900">{safePage}</strong> of{' '}
                  <strong className="text-gray-900">{totalPages}</strong>
                </span>
              </div>
            )}

            {filteredApplicants.length === 0 ? (
              <div className="bg-white rounded-2xl border border-gray-200 p-10 text-center text-gray-500 text-sm">
                No applicants match this filter yet.
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  {paginatedApplicants.map((app, rowIdx) => {
                    const isExpanded = expandedId === app.id;
                    const ratePct = getListeningRatePct(app, tracks);
                    const tier = getListenerTier(app);
                    const serialNo = startIndex + rowIdx + 1;
                    const exactTime = formatExactDuration(app.totalListenedSeconds);

                    const borderAccent =
                      tier === 'completed'
                        ? 'border-l-4 border-l-emerald-500'
                        : tier === 'serious'
                        ? 'border-l-4 border-l-indigo-600'
                        : tier === 'started'
                        ? 'border-l-4 border-l-amber-400'
                        : 'border-l-4 border-l-gray-200';

                    return (
                      <div key={app.id} className={`bg-white rounded-2xl border border-gray-200 ${borderAccent} overflow-hidden shadow-xs`}>
                        <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center justify-center min-w-[26px] h-6 px-1.5 rounded-lg bg-gray-100 text-gray-600 text-[11px] font-extrabold">
                                #{serialNo}
                              </span>
                              <span className="font-extrabold text-gray-900 text-base">{app.fullName}</span>
                              {tier === 'completed' ? (
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
                                  {app.adminApproved ? 'Admin Approved ✓' : 'Completed ✓'}
                                </span>
                              ) : tier === 'serious' ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[11px] font-extrabold">
                                  <Flame className="w-3 h-3" /> Serious Listener ({app.completedCount}/{app.totalTracks})
                                </span>
                              ) : tier === 'started' ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-extrabold">
                                  <Headphones className="w-3 h-3" /> Started Listening ({app.completedCount}/{app.totalTracks})
                                </span>
                              ) : (
                                <span className="px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[11px] font-bold">
                                  Not Started
                                </span>
                              )}

                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-mono text-[11px] font-extrabold ${
                                  (app.totalListenedSeconds || 0) > 0
                                    ? 'bg-slate-900 text-white'
                                    : 'bg-gray-100 text-gray-400'
                                }`}
                                title="Exact audio time listened (MM:SS or H:MM:SS)"
                              >
                                <Clock className="w-3 h-3" /> {exactTime}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
                              <span className="inline-flex items-center gap-1"><Mail className="w-3.5 h-3.5" /> {app.email}</span>
                              <span className="inline-flex items-center gap-1"><Phone className="w-3.5 h-3.5" /> {app.phone}</span>
                              <span className="inline-flex items-center gap-1 font-semibold text-gray-700">
                                {app.completedCount}/{app.totalTracks} teachings done
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <div className="w-32 hidden sm:block">
                              <div className="flex items-center justify-between text-[11px] font-bold text-gray-600 mb-1">
                                <span>Progress</span>
                                <span className={tier === 'serious' ? 'text-indigo-700' : tier === 'completed' ? 'text-emerald-700' : ''}>{ratePct}%</span>
                              </div>
                              <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    tier === 'completed'
                                      ? 'bg-emerald-500'
                                      : tier === 'serious'
                                      ? 'bg-indigo-600'
                                      : tier === 'started'
                                      ? 'bg-amber-500'
                                      : 'bg-gray-300'
                                  }`}
                                  style={{ width: `${ratePct}%` }}
                                />
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => setExpandedId(isExpanded ? null : app.id)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold cursor-pointer border-none"
                            >
                              Details {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            </button>

                            {app.status !== 'completed' && (
                              <button
                                type="button"
                                onClick={() => handleManualApprove(app)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold cursor-pointer border border-emerald-200"
                                title="Manually approve and email WhatsApp link"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" /> Approve
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleDeleteApplicant(app)}
                              className="p-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 cursor-pointer border-none"
                              title="Delete applicant"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="border-t border-gray-100 bg-gray-50/70 p-4 sm:p-5 space-y-4">
                            <div>
                              <div className="text-xs font-extrabold uppercase tracking-wider text-gray-500 mb-1">
                                Their Understanding of Spiritual Fatherhood:
                              </div>
                              <p className="text-sm text-gray-800 bg-white p-3.5 rounded-xl border border-gray-200 whitespace-pre-wrap">
                                {app.understanding}
                              </p>
                            </div>

                            <div>
                              <div className="text-xs font-extrabold uppercase tracking-wider text-gray-500 mb-2">
                                Per-Teaching Listening Breakdown (Exact Time &amp; %):
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {tracks.map((t, idx) => {
                                  const p = app.progress[t.trackId];
                                  const listenedSec = p?.listenedSeconds || 0;
                                  const dur = p?.durationSeconds || t.durationSeconds || 0;
                                  const tPct = p?.completed
                                    ? 100
                                    : dur > 0
                                    ? Math.min(99, Math.round((listenedSec / dur) * 100))
                                    : listenedSec > 0
                                    ? 1
                                    : 0;
                                  return (
                                    <div key={t.trackId} className="bg-white p-2.5 rounded-xl border border-gray-200 flex items-center justify-between gap-2 text-xs">
                                      <span className="truncate font-semibold text-gray-800">{idx + 1}. {t.title}</span>
                                      <span className={`font-mono font-extrabold flex-shrink-0 ${
                                        p?.completed
                                          ? 'text-emerald-700'
                                          : listenedSec > 0
                                          ? 'text-indigo-700'
                                          : 'text-gray-400'
                                      }`}>
                                        {p?.completed
                                          ? `DONE ✓ (${formatExactDuration(listenedSec || dur)})`
                                          : listenedSec > 0
                                          ? `${formatExactDuration(listenedSec)}${dur > 0 ? ` / ${formatExactDuration(dur)}` : ''} (${tPct}%)`
                                          : '00:00 (0%)'}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Pagination Controls */}
                {totalPages > 1 && (
                  <div className="bg-white rounded-2xl border border-gray-200 px-4 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
                    <div className="text-xs font-semibold text-gray-500">
                      Showing <strong className="text-gray-900">{startIndex + 1}–{endIndex}</strong> of{' '}
                      <strong className="text-gray-900">{totalFiltered}</strong> applicants
                    </div>

                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => goToPage(safePage - 1)}
                        disabled={safePage <= 1}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> Prev
                      </button>

                      {getPageNumbers().map((item, idx) =>
                        item === 'ellipsis' ? (
                          <span key={`el-${idx}`} className="px-2 text-xs font-bold text-gray-400">
                            ...
                          </span>
                        ) : (
                          <button
                            key={item}
                            type="button"
                            onClick={() => goToPage(item)}
                            className={`min-w-[34px] h-8 px-2.5 rounded-xl text-xs font-bold cursor-pointer border ${
                              safePage === item
                                ? 'bg-[#0b1329] text-white border-[#0b1329]'
                                : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                            }`}
                          >
                            {item}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        onClick={() => goToPage(safePage + 1)}
                        disabled={safePage >= totalPages}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Next <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* SETTINGS TAB */}
      {activeSubTab === 'settings' && config && (
        <div className="bg-white rounded-2xl border border-gray-200 p-6 space-y-6 shadow-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
                Page Title
              </label>
              <input
                type="text"
                value={config.title}
                onChange={(e) => setConfig({ ...config, title: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
                Official Sons &amp; Daughters WhatsApp Group Link
              </label>
              <input
                type="url"
                value={config.whatsappUrl}
                onChange={(e) => setConfig({ ...config, whatsappUrl: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm font-mono"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
              Page Subtitle
            </label>
            <textarea
              rows={2}
              value={config.subtitle}
              onChange={(e) => setConfig({ ...config, subtitle: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
                Congratulations Title
              </label>
              <input
                type="text"
                value={config.congratsTitle}
                onChange={(e) => setConfig({ ...config, congratsTitle: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
                Minimum Listening % Required (Default: 95%)
              </label>
              <input
                type="number"
                min={80}
                max={99}
                value={config.requiredPercent}
                onChange={(e) => setConfig({ ...config, requiredPercent: Number(e.target.value) || 95 })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">
              Congratulations Message
            </label>
            <textarea
              rows={3}
              value={config.congratsMessage}
              onChange={(e) => setConfig({ ...config, congratsMessage: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
            />
          </div>

          {/* Automatic Reminders Toggle */}
          <label className="flex items-center gap-3 p-4 rounded-2xl bg-gray-50 border border-gray-200 cursor-pointer">
            <input
              type="checkbox"
              checked={config.remindersEnabled}
              onChange={(e) => setConfig({ ...config, remindersEnabled: e.target.checked })}
              className="w-4 h-4 rounded"
            />
            <div>
              <div className="text-sm font-bold text-gray-900">Send Automatic Follow-Up Reminder Emails (Day 3 &amp; Day 7)</div>
              <div className="text-xs text-gray-500">
                Automatically nudges applicants who started listening but haven't finished yet, with a one-click Continue button.
              </div>
            </div>
          </label>

          {/* Required Sermons List */}
          <div className="space-y-2">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600 flex items-center gap-1.5">
              <BookOpen className="w-4 h-4 text-royal-blue-600" />
              Required Sermon IDs or Links (One per line)
            </label>
            <textarea
              rows={8}
              value={sermonIdsText}
              onChange={(e) => setSermonIdsText(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-xs font-mono"
            />
            <p className="text-xs text-gray-500">
              Currently resolved to <strong>{tracks.length} playable audio parts</strong> across <strong>{config.sermonIds.length} teachings</strong> (multi-part sermons like Excuses &amp; Procrastination Parts 1–3 are automatically split into sequential tracks).
            </p>
          </div>

          <div className="pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveConfig}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-sm cursor-pointer border-none disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
