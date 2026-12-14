import { useState, useEffect } from 'react';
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
  BookOpen
} from 'lucide-react';
import { api } from '@/utils/api';
import type { SdOnboardingAdminApplicant, SdOnboardingAdminConfig, SdOnboardingTrack } from '@/types';

function formatMins(sec: number): string {
  const m = Math.round((sec || 0) / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return `${h}h ${rem}m`;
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
  const [filterStatus, setFilterStatus] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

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

  const filteredApplicants = applicants.filter(a => {
    if (filterStatus === 'completed' && a.status !== 'completed') return false;
    if (filterStatus === 'in_progress' && a.status === 'completed') return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      a.fullName.toLowerCase().includes(q) ||
      a.email.toLowerCase().includes(q) ||
      a.phone.toLowerCase().includes(q)
    );
  });

  const totalCount = applicants.length;
  const completedCount = applicants.filter(a => a.status === 'completed').length;
  const inProgressCount = totalCount - completedCount;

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
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-gray-200 p-5 flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{totalCount}</div>
            <div className="text-xs font-semibold text-gray-500">Total Applicants</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 p-5 flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
            <Clock className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{inProgressCount}</div>
            <div className="text-xs font-semibold text-gray-500">Currently Listening</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 p-5 flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{completedCount}</div>
            <div className="text-xs font-semibold text-gray-500">Completed &amp; Unlocked WhatsApp</div>
          </div>
        </div>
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
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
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

            <div className="inline-flex bg-white border border-gray-200 rounded-xl p-1 gap-1 self-start">
              {(['all', 'in_progress', 'completed'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilterStatus(f)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer border-none ${
                    filterStatus === f ? 'bg-[#0b1329] text-white' : 'bg-transparent text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'in_progress' ? 'In Progress' : 'Completed'}
                </button>
              ))}
            </div>
          </div>

          {filteredApplicants.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-200 p-10 text-center text-gray-500 text-sm">
              No applicants found yet. Share <strong className="text-gray-800">{publicPageUrl}</strong> to get started!
            </div>
          ) : (
            <div className="space-y-3">
              {filteredApplicants.map(app => {
                const isExpanded = expandedId === app.id;
                const pct = app.totalTracks > 0 ? Math.round((app.completedCount / app.totalTracks) * 100) : 0;

                return (
                  <div key={app.id} className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-xs">
                    <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-gray-900 text-base">{app.fullName}</span>
                          {app.status === 'completed' ? (
                            <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
                              {app.adminApproved ? 'Admin Approved ✓' : 'Completed ✓'}
                            </span>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-extrabold">
                              Listening ({app.completedCount}/{app.totalTracks})
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
                          <span className="inline-flex items-center gap-1"><Mail className="w-3.5 h-3.5" /> {app.email}</span>
                          <span className="inline-flex items-center gap-1"><Phone className="w-3.5 h-3.5" /> {app.phone}</span>
                          <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" /> {formatMins(app.totalListenedSeconds)} listened</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="w-28 hidden sm:block">
                          <div className="text-[11px] font-bold text-gray-600 text-right mb-1">{pct}%</div>
                          <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${pct}%` }} />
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
                            Per-Teaching Listening Breakdown:
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {tracks.map((t, idx) => {
                              const p = app.progress[t.trackId];
                              const dur = p?.durationSeconds || t.durationSeconds || 1;
                              const tPct = p?.completed ? 100 : Math.min(99, Math.round(((p?.listenedSeconds || 0) / dur) * 100));
                              return (
                                <div key={t.trackId} className="bg-white p-2.5 rounded-xl border border-gray-200 flex items-center justify-between gap-2 text-xs">
                                  <span className="truncate font-semibold text-gray-800">{idx + 1}. {t.title}</span>
                                  <span className={`font-extrabold flex-shrink-0 ${p?.completed ? 'text-emerald-700' : 'text-gray-500'}`}>
                                    {p?.completed ? 'DONE ✓' : `${tPct}%`}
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
          )}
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
