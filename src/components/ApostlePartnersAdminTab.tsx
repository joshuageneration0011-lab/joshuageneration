import { useState, useEffect } from 'react';
import {
  Crown,
  Users,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Search,
  Copy,
  Check,
  ExternalLink,
  Download,
  RefreshCw,
  Mail,
  Phone,
  Send,
  Settings as SettingsIcon,
  PlusCircle,
  Trash2,
  ChevronDown,
  ChevronUp,
  Save,
  MessageCircle,
  Link2,
  Cake
} from 'lucide-react';
import { api } from '@/utils/api';
import type { ApostlePartnerAdminConfig, ApostlePartnerRecord, ApostlePartnerTier } from '@/types';

function cleanPhoneForWa(phone: string): string {
  return String(phone || '').replace(/[^0-9]/g, '');
}

export default function ApostlePartnersAdminTab() {
  const [subTab, setSubTab] = useState<'partners' | 'email' | 'settings'>('partners');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [config, setConfig] = useState<ApostlePartnerAdminConfig | null>(null);
  const [partners, setPartners] = useState<ApostlePartnerRecord[]>([]);
  const [stats, setStats] = useState({ total: 0, consistent: 0, dueSoon: 0, inconsistent: 0, newPending: 0, totalPayments: 0 });

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'consistent' | 'due_soon' | 'inconsistent' | 'new_pending' | 'monthly' | 'weekly'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Manual payment modal state
  const [payModalPartner, setPayModalPartner] = useState<ApostlePartnerRecord | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCurrency, setPayCurrency] = useState('USD');
  const [payNotes, setPayNotes] = useState('');
  const [paySaving, setPaySaving] = useState(false);

  // Email broadcast state
  const [emailSegment, setEmailSegment] = useState('all');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [testEmail, setTestEmail] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);

  // Copy states
  const [copiedPage, setCopiedPage] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const publicUrl = 'https://joshuasgeneration.com/partner-with-apostle';
  const webhookUrl = 'https://joshuasgeneration.com/api/partners-apostle/flutterwave-webhook';

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await api.getApostlePartnersAdminOverview();
      setConfig(data.config);
      setPartners(data.partners || []);
      setStats(data.stats || { total: 0, consistent: 0, dueSoon: 0, inconsistent: 0, newPending: 0, totalPayments: 0 });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to load partners data.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCopy = async (text: string, which: 'page' | 'webhook') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'page') {
        setCopiedPage(true);
        setTimeout(() => setCopiedPage(false), 2000);
      } else {
        setCopiedWebhook(true);
        setTimeout(() => setCopiedWebhook(false), 2000);
      }
    } catch {}
  };

  const handleExportCsv = () => {
    const headers = ['Full Name', 'WhatsApp Phone', 'Email', 'Country', 'Birthday', 'Frequency', 'Tier', 'Pledged Amount', 'Currency', 'Consistency Status', 'Payments Logged', 'Last Paid', 'Signed Up'];
    const rows = partners.map(p => [
      p.fullName,
      p.phone,
      p.email,
      p.country,
      p.birthday || '',
      p.frequency,
      p.tierName,
      String(p.pledgedAmount),
      p.currency,
      p.consistencyLabel,
      String(p.paymentCount),
      p.lastPaidAt ? new Date(p.lastPaidAt).toLocaleDateString() : 'Never',
      p.createdAt ? new Date(p.createdAt).toLocaleDateString() : ''
    ]);
    const csv = [headers, ...rows]
      .map(r => r.map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `apostle-joshua-partners-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openPayModal = (p: ApostlePartnerRecord) => {
    setPayModalPartner(p);
    setPayAmount(String(p.pledgedAmount || ''));
    setPayCurrency(p.currency || 'USD');
    setPayNotes('Partnership Seed');
  };

  const handleRecordPayment = async () => {
    if (!payModalPartner) return;
    setPaySaving(true);
    setStatusMsg(null);
    try {
      await api.recordApostlePartnerPayment(payModalPartner.id, {
        amount: Number(payAmount) || 0,
        currency: payCurrency || 'USD',
        notes: payNotes.trim() || 'Recorded by Admin'
      });
      setStatusMsg({ type: 'success', text: `Payment recorded for ${payModalPartner.fullName}! Consistency updated.` });
      setPayModalPartner(null);
      await loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to record payment.' });
    } finally {
      setPaySaving(false);
    }
  };

  const handleDeletePartner = async (p: ApostlePartnerRecord) => {
    if (!window.confirm(`Delete partner ${p.fullName} (${p.email}) and their payment history?`)) return;
    try {
      await api.deleteApostlePartner(p.id);
      setPartners(prev => prev.filter(x => x.id !== p.id));
      setStatusMsg({ type: 'success', text: `Deleted partner ${p.fullName}.` });
      await loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to delete partner.' });
    }
  };

  const handleSendBirthdayNow = async (p: ApostlePartnerRecord) => {
    if (!window.confirm(`Send Apostle Joshua's Birthday Prayer email to ${p.fullName} (${p.email}) now?`)) return;
    setStatusMsg(null);
    try {
      const res = await api.sendApostlePartnerBirthday(p.id);
      setStatusMsg({ type: 'success', text: res.message || `Birthday email sent to ${p.fullName}!` });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to send birthday email.' });
    }
  };

  const handleSaveConfig = async () => {
    if (!config) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const saved = await api.saveApostlePartnerConfig(config);
      setConfig(saved);
      setStatusMsg({ type: 'success', text: 'Partnership community settings & Flutterwave options saved!' });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateTier = (index: number, field: keyof ApostlePartnerTier, value: any) => {
    if (!config) return;
    const nextTiers = [...config.tiers];
    nextTiers[index] = { ...nextTiers[index], [field]: value };
    setConfig({ ...config, tiers: nextTiers });
  };

  const handleSendEmail = async (isTest: boolean) => {
    if (!emailSubject.trim() || !emailBody.trim()) {
      setStatusMsg({ type: 'error', text: 'Please enter both a subject and an email message.' });
      return;
    }
    if (isTest && !testEmail.trim()) {
      setStatusMsg({ type: 'error', text: 'Please type a test email address first.' });
      return;
    }
    if (!isTest && !window.confirm(`Send this email broadcast to "${emailSegment}" partners now?`)) {
      return;
    }
    setSendingEmail(true);
    setStatusMsg(null);
    try {
      const htmlBody = emailBody.includes('<') ? emailBody : emailBody.replace(/\n/g, '<br/>');
      const res = await api.sendApostlePartnersEmail({
        subject: emailSubject.trim(),
        htmlBody,
        segment: emailSegment,
        testEmail: isTest ? testEmail.trim() : undefined
      });
      setStatusMsg({ type: 'success', text: res.message || 'Email sent!' });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to send email.' });
    } finally {
      setSendingEmail(false);
    }
  };

  const loadMonthlyMeetingTemplate = () => {
    setEmailSubject("Invitation: Exclusive Monthly Partners’ Prayer Meeting with Apostle Joshua");
    setEmailBody(
      `<p>Dear {{name}},</p>\n<p>Grace and peace to you! Thank you for standing faithfully with Apostle Joshua Iyemifokhae in our Partnership Community.</p>\n<p>You are warmly invited to our upcoming <strong>Exclusive Monthly Partners’ Prayer Meeting</strong>:</p>\n<ul>\n  <li><strong>Date:</strong> [Insert Date]</li>\n  <li><strong>Time:</strong> [Insert Time, WAT]</li>\n  <li><strong>Zoom Meeting Link:</strong> <a href="https://zoom.us">Click Here to Join</a></li>\n</ul>\n<p>We look forward to fellowshipping, praying, and speaking fresh prophetic declarations over your month!</p>\n<p><strong>God has taken sides with you!</strong><br/>Apostle Joshua Iyemifokhae &amp; Partners Desk</p>`
    );
  };

  const filteredPartners = partners.filter(p => {
    if (filterMode === 'monthly' && p.frequency !== 'monthly') return false;
    if (filterMode === 'weekly' && p.frequency !== 'weekly') return false;
    if (['consistent', 'due_soon', 'inconsistent', 'new_pending'].includes(filterMode) && p.consistencyStatus !== filterMode) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      p.fullName.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q) ||
      p.phone.toLowerCase().includes(q) ||
      p.tierName.toLowerCase().includes(q) ||
      (p.birthday || '').toLowerCase().includes(q)
    );
  });

  if (loading && !config) {
    return (
      <div className="p-10 text-center text-gray-500">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-royal-blue-600" />
        Loading Apostle Joshua Partnership Community...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-gray-200 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xs">
        <div>
          <h2 className="text-xl font-extrabold text-gray-900 flex items-center gap-2">
            <Crown className="w-5 h-5 text-amber-500" />
            Apostle Joshua’s Partnership Community (Flutterwave)
          </h2>
          <p className="text-sm text-gray-500 mt-0.5">
            Track weekly &amp; monthly partner consistency, access all partner phone lines &amp; birthdays, manage tier benefits, and send Partners Meeting emails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleCopy(publicUrl, 'page')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold cursor-pointer border-none"
          >
            {copiedPage ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedPage ? 'Link Copied!' : 'Copy Partner Link'}
          </button>
          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold border border-amber-200"
          >
            Open Page <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer border-none"
          >
            <Download className="w-3.5 h-3.5" /> Export Lines &amp; CSV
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

      {/* Consistency Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-gray-200 p-4 flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center"><Users className="w-5 h-5" /></div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900">{stats.total}</div>
            <div className="text-xs font-semibold text-gray-500">Total Partners</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-emerald-200 p-4 flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center"><CheckCircle2 className="w-5 h-5" /></div>
          <div>
            <div className="text-2xl font-extrabold text-emerald-700">{stats.consistent}</div>
            <div className="text-xs font-semibold text-gray-500">Consistent</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-amber-200 p-4 flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center"><Clock className="w-5 h-5" /></div>
          <div>
            <div className="text-2xl font-extrabold text-amber-700">{stats.dueSoon}</div>
            <div className="text-xs font-semibold text-gray-500">Due Soon</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-red-200 p-4 flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-red-50 text-red-600 flex items-center justify-center"><AlertTriangle className="w-5 h-5" /></div>
          <div>
            <div className="text-2xl font-extrabold text-red-700">{stats.inconsistent}</div>
            <div className="text-xs font-semibold text-gray-500">Inconsistent / Lapsed</div>
          </div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 pb-3">
        <button
          type="button"
          onClick={() => setSubTab('partners')}
          className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border-none flex items-center gap-2 ${
            subTab === 'partners' ? 'bg-[#0b1329] text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          <Users className="w-4 h-4" />
          Partners &amp; Consistency ({stats.total})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('email')}
          className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border-none flex items-center gap-2 ${
            subTab === 'email' ? 'bg-[#0b1329] text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          <Send className="w-4 h-4" />
          Email Partners (Meetings)
        </button>
        <button
          type="button"
          onClick={() => setSubTab('settings')}
          className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border-none flex items-center gap-2 ${
            subTab === 'settings' ? 'bg-[#0b1329] text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          <SettingsIcon className="w-4 h-4" />
          Flutterwave Webhook &amp; Tiers
        </button>
      </div>

      {/* TAB 1: PARTNERS DIRECTORY & CONSISTENCY */}
      {subTab === 'partners' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, phone, email, tier, birthday..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:border-[#0b1329]"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {([
                ['all', 'All'],
                ['consistent', 'Consistent'],
                ['due_soon', 'Due Soon'],
                ['inconsistent', 'Inconsistent'],
                ['new_pending', 'New'],
                ['monthly', 'Monthly'],
                ['weekly', 'Weekly']
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilterMode(key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer border ${
                    filterMode === key
                      ? 'bg-[#0b1329] text-white border-[#0b1329]'
                      : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredPartners.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-200 p-10 text-center text-gray-500 text-sm">
              No partners match this filter yet. Share <strong className="text-gray-800">{publicUrl}</strong> to onboard partners!
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPartners.map((p) => {
                const isExp = expandedId === p.id;
                const waDigits = cleanPhoneForWa(p.phone);
                const badgeClass =
                  p.consistencyStatus === 'consistent'
                    ? 'bg-emerald-100 text-emerald-800'
                    : p.consistencyStatus === 'due_soon'
                      ? 'bg-amber-100 text-amber-800'
                      : p.consistencyStatus === 'inconsistent'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-blue-100 text-blue-800';

                return (
                  <div key={p.id} className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-xs">
                    <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-gray-900 text-base">{p.fullName}</span>
                          <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${badgeClass}`}>
                            {p.consistencyLabel}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold">
                            {p.tierName}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-700 text-[11px] font-bold uppercase">
                            {p.frequency} • {p.currency} {p.pledgedAmount.toLocaleString()}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
                          <span className="inline-flex items-center gap-1"><Mail className="w-3.5 h-3.5" /> {p.email}</span>
                          <span className="inline-flex items-center gap-1 font-semibold text-gray-800"><Phone className="w-3.5 h-3.5 text-emerald-600" /> {p.phone || 'No phone'}</span>
                          {p.birthday && (
                            <span className="inline-flex items-center gap-1 text-amber-800 font-semibold">
                              <Cake className="w-3.5 h-3.5 text-amber-600" /> {p.birthday}
                            </span>
                          )}
                          <span>Payments: <strong>{p.paymentCount}</strong></span>
                          {p.lastPaidAt && <span>Last paid: <strong>{new Date(p.lastPaidAt).toLocaleDateString()}</strong></span>}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {waDigits && (
                          <a
                            href={`https://wa.me/${waDigits}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold border border-emerald-200"
                          >
                            <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => openPayModal(p)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold cursor-pointer border border-blue-200"
                        >
                          <PlusCircle className="w-3.5 h-3.5" /> Log Payment
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendBirthdayNow(p)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold cursor-pointer border border-amber-200"
                          title="Send Apostle Joshua's Birthday Prayer email now"
                        >
                          <Cake className="w-3.5 h-3.5" /> Birthday Email
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExp ? null : p.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold cursor-pointer border-none"
                        >
                          History {isExp ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePartner(p)}
                          className="p-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 cursor-pointer border-none"
                          title="Delete partner"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {isExp && (
                      <div className="border-t border-gray-100 bg-gray-50/70 p-4 sm:p-5 space-y-4">
                        {p.prayerRequest && (
                          <div>
                            <div className="text-xs font-extrabold uppercase tracking-wider text-gray-500 mb-1">Prayer Request:</div>
                            <p className="text-sm text-gray-800 bg-white p-3 rounded-xl border border-gray-200">{p.prayerRequest}</p>
                          </div>
                        )}
                        <div>
                          <div className="text-xs font-extrabold uppercase tracking-wider text-gray-500 mb-2">
                            Verified Payment History ({p.payments.length}):
                          </div>
                          {p.payments.length === 0 ? (
                            <p className="text-xs text-gray-500 italic">No verified payments recorded yet.</p>
                          ) : (
                            <div className="space-y-1.5">
                              {p.payments.map(pay => (
                                <div key={pay.id} className="bg-white p-2.5 rounded-xl border border-gray-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="font-bold text-gray-900">
                                    {pay.currency} {pay.amount.toLocaleString()}
                                    <span className="ml-2 font-normal text-gray-500">({pay.source})</span>
                                  </span>
                                  <span className="text-gray-600">{pay.notes}</span>
                                  <span className="text-gray-500 font-semibold">{new Date(pay.paid_at).toLocaleString()}</span>
                                </div>
                              ))}
                            </div>
                          )}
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

      {/* TAB 2: SEND EMAIL TO PARTNERS (BY TIER OR CONSISTENCY) */}
      {subTab === 'email' && (
        <div className="bg-white rounded-2xl border border-gray-200 p-6 space-y-5 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-extrabold text-gray-900">Email Your Partners</h3>
              <p className="text-xs sm:text-sm text-gray-500">
                Send Monthly Partners Prayer Meeting invites, quarterly mentorship links, or prophetic declarations. Use <code className="bg-gray-100 px-1.5 py-0.5 rounded">{'{{name}}'}</code> to personalize!
              </p>
            </div>
            <button
              type="button"
              onClick={loadMonthlyMeetingTemplate}
              className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold cursor-pointer self-start"
            >
              Load Monthly Meeting Template
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Target Partner Group</label>
              <select
                value={emailSegment}
                onChange={(e) => setEmailSegment(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm font-semibold"
              >
                <option value="all">All Partners ({stats.total})</option>
                <option value="consistent">Consistent Partners Only ({stats.consistent})</option>
                <option value="tier:covenant">Covenant Partners ($25)</option>
                <option value="tier:kingdom partner">Kingdom Partners ($50)</option>
                <option value="tier:global impact">Global Impact Partners ($100)</option>
                <option value="tier:pillar">Kingdom Pillars ($250+)</option>
                <option value="monthly">All Monthly Partners</option>
                <option value="weekly">All Weekly Partners</option>
                <option value="due_soon">Due Soon Partners ({stats.dueSoon})</option>
                <option value="inconsistent">Inconsistent / Follow-Up ({stats.inconsistent})</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Test Email (Optional)</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                  placeholder="your@email.com"
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
                />
                <button
                  type="button"
                  disabled={sendingEmail}
                  onClick={() => handleSendEmail(true)}
                  className="px-4 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold cursor-pointer border-none whitespace-nowrap"
                >
                  Send Test
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Email Subject</label>
            <input
              type="text"
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              placeholder="e.g. Monthly Partners Prayer Meeting with Apostle Joshua"
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Message Body (Plain Text or HTML)</label>
            <textarea
              rows={8}
              value={emailBody}
              onChange={(e) => setEmailBody(e.target.value)}
              placeholder="Write your message to partners here..."
              className="w-full px-3.5 py-3 rounded-xl border border-gray-300 text-sm font-mono"
            />
          </div>

          <button
            type="button"
            disabled={sendingEmail}
            onClick={() => handleSendEmail(false)}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm cursor-pointer border-none disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {sendingEmail ? 'Sending...' : 'Send Broadcast to Selected Partners'}
          </button>
        </div>
      )}

      {/* TAB 3: FLUTTERWAVE WEBHOOK & TIERS */}
      {subTab === 'settings' && config && (
        <div className="space-y-6">
          {/* Flutterwave Webhook Box */}
          <div className="bg-blue-50 border border-blue-200 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 font-extrabold text-blue-950 text-base">
              <Link2 className="w-5 h-5 text-blue-700" />
              Automatic Monthly &amp; Weekly Renewal Tracking (Flutterwave Webhook URL)
            </div>
            <p className="text-xs sm:text-sm text-blue-900 leading-relaxed">
              Paste this URL in your <strong>Flutterwave Dashboard → Settings → Webhooks</strong>. Whenever Flutterwave automatically bills a partner's monthly or weekly renewal, your site automatically logs the payment, updates their consistency streak, and emails them a Thank-You receipt!
            </p>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                readOnly
                value={webhookUrl}
                className="flex-1 px-3.5 py-2.5 rounded-xl bg-white border border-blue-200 text-xs font-mono text-gray-800"
              />
              <button
                type="button"
                onClick={() => handleCopy(webhookUrl, 'webhook')}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0b1329] text-white text-xs font-bold cursor-pointer border-none whitespace-nowrap"
              >
                {copiedWebhook ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedWebhook ? 'Webhook Copied!' : 'Copy Webhook URL'}
              </button>
            </div>
          </div>

          {/* Core Settings */}
          <div className="bg-white rounded-2xl border border-gray-200 p-6 space-y-5 shadow-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Flutterwave Receiving Account</label>
                <select
                  value={config.flutterwaveAccount || 'prophetic'}
                  onChange={(e) => setConfig({ ...config, flutterwaveAccount: e.target.value as 'prophetic' | 'mission' })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm font-bold"
                >
                  <option value="prophetic">Prophetic / Personal Account (Apostle Joshua)</option>
                  <option value="mission">Mission / Outreach Account</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Flutterwave Secret Hash (Optional, must match Flutterwave Webhook Settings)</label>
                <input
                  type="password"
                  value={config.flutterwaveWebhookHash || ''}
                  onChange={(e) => setConfig({ ...config, flutterwaveWebhookHash: e.target.value })}
                  placeholder="Optional verif-hash from Flutterwave"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Direct WhatsApp Link to Apostle Joshua</label>
                <input
                  type="url"
                  value={config.whatsappDirectUrl}
                  onChange={(e) => setConfig({ ...config, whatsappDirectUrl: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">WhatsApp Prompt Text</label>
                <input
                  type="text"
                  value={config.whatsappPromptText}
                  onChange={(e) => setConfig({ ...config, whatsappPromptText: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
                />
              </div>
            </div>

            {/* Automatic Birthday Prayer Email Configuration */}
            <div className="space-y-4 pt-4 border-t border-gray-100">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h4 className="font-extrabold text-sm text-gray-900 flex items-center gap-2">
                    <Cake className="w-4 h-4 text-amber-600" />
                    Automatic Partner Birthday Prayer Email
                  </h4>
                  <p className="text-xs text-gray-500">
                    Automatically emails every partner with a saved birthday at 6:00 AM WAT on their birthday (once per year).
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer bg-amber-50 px-3 py-2 rounded-xl border border-amber-200">
                  <input
                    type="checkbox"
                    checked={config.birthdayEmailEnabled !== false}
                    onChange={(e) => setConfig({ ...config, birthdayEmailEnabled: e.target.checked })}
                    className="w-4 h-4 rounded"
                  />
                  Auto-Send on Birthdays
                </label>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Birthday Email Subject</label>
                <input
                  type="text"
                  value={config.birthdayEmailSubject || ''}
                  onChange={(e) => setConfig({ ...config, birthdayEmailSubject: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-gray-600">Default Birthday Message (use **text** for bold)</label>
                <textarea
                  rows={10}
                  value={config.birthdayEmailBody || ''}
                  onChange={(e) => setConfig({ ...config, birthdayEmailBody: e.target.value })}
                  className="w-full px-3.5 py-3 rounded-xl border border-gray-300 text-sm leading-relaxed"
                />
              </div>
            </div>

            {/* Editable Tiers & Benefits */}
            <div className="space-y-3 pt-3 border-t border-gray-100">
              <div>
                <h4 className="font-extrabold text-sm text-gray-900">Partnership Categories, Amounts &amp; Benefits</h4>
                <p className="text-xs text-gray-500">Edit any tier name, USD amount, or benefits (one benefit per line).</p>
              </div>
              <div className="space-y-3">
                {config.tiers.map((tier, idx) => (
                  <div key={tier.id} className="p-4 rounded-xl bg-gray-50 border border-gray-200 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                      <div className="sm:col-span-5">
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-gray-200 text-gray-700 mr-1.5">
                          {tier.frequency}
                        </span>
                        <input
                          type="text"
                          value={tier.label}
                          onChange={(e) => handleUpdateTier(idx, 'label', e.target.value)}
                          className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-gray-300 text-xs font-bold bg-white"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-[10px] font-bold text-gray-500">USD $</label>
                        <input
                          type="number"
                          value={tier.amountUsd}
                          onChange={(e) => handleUpdateTier(idx, 'amountUsd', Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 text-xs font-bold bg-white"
                        />
                      </div>
                      <div className="sm:col-span-5">
                        <label className="text-[10px] font-bold text-gray-500">Price Label</label>
                        <input
                          type="text"
                          value={tier.priceNote || ''}
                          onChange={(e) => handleUpdateTier(idx, 'priceNote', e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 text-xs bg-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-500">Benefits (one per line)</label>
                      <textarea
                        rows={3}
                        value={(tier.benefits || []).join('\n')}
                        onChange={(e) => handleUpdateTier(idx, 'benefits', e.target.value.split('\n').map(s => s.trim()).filter(Boolean))}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 text-xs bg-white"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveConfig}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm cursor-pointer border-none disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Partnership Settings'}
            </button>
          </div>
        </div>
      )}

      {/* Manual Payment Modal */}
      {payModalPartner && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-gray-200">
            <h3 className="text-lg font-extrabold text-gray-900">
              Record Payment for {payModalPartner.fullName}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-gray-600 mb-1">Amount</label>
                <input
                  type="number"
                  step="any"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-gray-300 text-sm font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-600 mb-1">Currency</label>
                <input
                  type="text"
                  value={payCurrency}
                  onChange={(e) => setPayCurrency(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 rounded-xl border border-gray-300 text-sm font-bold"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 mb-1">Note</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-gray-300 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayModalPartner(null)}
                className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 text-xs font-bold cursor-pointer border-none"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={paySaving}
                onClick={handleRecordPayment}
                className="px-5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer border-none disabled:opacity-50"
              >
                {paySaving ? 'Saving...' : 'Save Payment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
