import { useState, useEffect, useMemo } from 'react';
import { 
  X, History, Mail, Search, RefreshCw, Send, 
  Trash2, Eye, RotateCcw, AlertTriangle, CheckCircle, Clock, ExternalLink
} from 'lucide-react';
import { cn } from '@/utils/cn';
import type { SubscriberEmailHistory } from '@/types';
import { api } from '@/utils/api';
import { renderEmailPreviewHtml } from './AdminDashboard';

interface SubscriberEmailHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialType?: 'all' | 'subscribers' | 'sa' | 'sd' | 'old' | 'midnight-prayer';
  onSelectToResend?: (email: { subject: string; body: string; recipientType?: string }) => void;
}

export function SubscriberEmailHistoryModal({
  isOpen,
  onClose,
  initialType = 'all',
  onSelectToResend
}: SubscriberEmailHistoryModalProps) {
  const [history, setHistory] = useState<SubscriberEmailHistory[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState<'all' | 'subscribers' | 'sa' | 'sd' | 'old' | 'midnight-prayer'>(initialType);
  const [searchQuery, setSearchQuery] = useState('');
  const [previewItem, setPreviewItem] = useState<SubscriberEmailHistory | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveFilter(initialType);
      fetchHistory();
    }
  }, [isOpen, initialType]);

  const fetchHistory = async () => {
    try {
      setLoading(true);
      const data = await api.admin.getEmailHistory();
      setHistory(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('Failed to load email history:', err);
    } finally {
      setLoading(false);
    }
  };

  const getRecipientLabel = (type: string) => {
    switch (type) {
      case 'sa':
        return 'South Africa List';
      case 'sd':
        return 'Sons & Daughters';
      case 'old':
        return 'Old Website List';
      case 'midnight-prayer':
        return 'Global Midnight Prayer';
      default:
        return 'Newsletter Subscribers';
    }
  };

  const getRecipientBadgeColor = (type: string) => {
    switch (type) {
      case 'sa':
        return 'bg-amber-100 text-amber-800 border-amber-200';
      case 'sd':
        return 'bg-purple-100 text-purple-800 border-purple-200';
      case 'old':
        return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'midnight-prayer':
        return 'bg-indigo-100 text-indigo-800 border-indigo-200';
      default:
        return 'bg-royal-blue-100 text-royal-blue-800 border-royal-blue-200';
    }
  };

  const filteredHistory = useMemo(() => {
    return history.filter(item => {
      // Type filter
      if (activeFilter !== 'all' && item.recipient_type !== activeFilter) {
        return false;
      }
      // Search filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchSubject = (item.subject || '').toLowerCase().includes(q);
        const matchBody = (item.html_body || '').toLowerCase().includes(q);
        const matchEmail = (item.test_email || '').toLowerCase().includes(q);
        return matchSubject || matchBody || matchEmail;
      }
      return true;
    });
  }, [history, activeFilter, searchQuery]);

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm('Are you sure you want to delete this email record from history? This action cannot be undone.')) {
      return;
    }
    try {
      const res = await api.admin.deleteEmailHistory(id);
      if (res.success) {
        setHistory(prev => prev.filter(h => h.id !== id));
        if (previewItem?.id === id) {
          setPreviewItem(null);
        }
      }
    } catch (err: any) {
      alert(err.message || 'Failed to delete record');
    }
  };

  const handleQuickResend = async (item: SubscriberEmailHistory, e: React.MouseEvent) => {
    e.stopPropagation();
    const audience = getRecipientLabel(item.recipient_type);
    const modeDesc = item.send_mode === 'test' 
      ? `as a test email to ${item.test_email}` 
      : `to all active subscribers in ${audience}`;
    
    if (!window.confirm(`Are you sure you want to resend this email ${modeDesc}?\n\nSubject: "${item.subject}"`)) {
      return;
    }

    try {
      setResendingId(item.id);
      let res: { success: boolean; message: string; count?: number };
      const testEmail = item.send_mode === 'test' && item.test_email ? item.test_email : undefined;

      if (item.recipient_type === 'sa') {
        res = await api.admin.sendSABulkEmail(item.subject, item.html_body, testEmail);
      } else if (item.recipient_type === 'sd') {
        res = await api.admin.sendSDBulkEmail(item.subject, item.html_body, testEmail);
      } else if (item.recipient_type === 'old') {
        res = await api.admin.sendOldBulkEmail(item.subject, item.html_body, testEmail);
      } else if (item.recipient_type === 'midnight-prayer') {
        res = await api.admin.sendMidnightPrayerBulkEmail(item.subject, item.html_body, testEmail);
      } else {
        res = await api.admin.sendBulkEmail(item.subject, item.html_body, testEmail);
      }

      if (res.success) {
        setStatusMessage(`Email successfully queued to resend: "${item.subject}"`);
        setTimeout(() => setStatusMessage(null), 5000);
        // Refresh history to show the newly recorded send
        fetchHistory();
      } else {
        alert(res.message || 'Failed to resend email');
      }
    } catch (err: any) {
      alert(err.message || 'Error occurred while resending email');
    } finally {
      setResendingId(null);
    }
  };

  const handleLoadIntoComposer = (item: SubscriberEmailHistory) => {
    if (onSelectToResend) {
      onSelectToResend({
        subject: item.subject,
        body: item.html_body,
        recipientType: item.recipient_type
      });
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-3 sm:p-5 animate-fade-in">
      <div className="bg-white rounded-3xl w-full max-w-5xl shadow-2xl border border-gray-150 flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-gray-50 via-white to-gray-50 border-b border-gray-150 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-royal-blue-50 text-royal-blue-600 flex items-center justify-center shadow-inner">
              <History className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                Sent Emails History
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-royal-blue-100 text-royal-blue-700">
                  {history.length} {history.length === 1 ? 'record' : 'records'}
                </span>
              </h3>
              <p className="text-xs text-gray-500 mt-0.5">
                Review previous broadcasts, inspect email contents, or choose to resend.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-150 rounded-xl transition-all cursor-pointer border-none bg-transparent text-gray-400 hover:text-gray-900"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Status banner */}
        {statusMessage && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-6 py-2.5 flex items-center justify-between text-xs font-medium text-emerald-800 animate-fade-in">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{statusMessage}</span>
            </div>
            <button 
              onClick={() => setStatusMessage(null)} 
              className="text-emerald-700 hover:text-emerald-900 font-bold ml-4 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* Controls: Filter Pills & Search */}
        <div className="p-4 bg-gray-50/80 border-b border-gray-200 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          {/* Segment Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0 scrollbar-none text-xs">
            <button
              onClick={() => setActiveFilter('all')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'all'
                  ? "bg-royal-blue-600 text-white border-royal-blue-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              All Lists
            </button>
            <button
              onClick={() => setActiveFilter('subscribers')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'subscribers'
                  ? "bg-royal-blue-600 text-white border-royal-blue-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              Newsletter
            </button>
            <button
              onClick={() => setActiveFilter('sa')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'sa'
                  ? "bg-amber-600 text-white border-amber-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              South Africa
            </button>
            <button
              onClick={() => setActiveFilter('sd')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'sd'
                  ? "bg-purple-600 text-white border-purple-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              Sons & Daughters
            </button>
            <button
              onClick={() => setActiveFilter('old')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'old'
                  ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              Old Website List
            </button>
            <button
              onClick={() => setActiveFilter('midnight-prayer')}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold transition-all cursor-pointer whitespace-nowrap border",
                activeFilter === 'midnight-prayer'
                  ? "bg-indigo-600 text-white border-indigo-600 shadow-xs"
                  : "bg-white text-gray-600 border-gray-200 hover:bg-gray-100"
              )}
            >
              Midnight Prayer
            </button>
          </div>

          {/* Search Bar & Refresh */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 md:w-64">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Search subject or body..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-white border border-gray-250 rounded-xl text-xs placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-royal-blue-500/20 focus:border-royal-blue-500 text-gray-900 shadow-2xs"
              />
            </div>
            <button
              onClick={fetchHistory}
              disabled={loading}
              className="p-2 border border-gray-250 bg-white hover:bg-gray-100 rounded-xl transition-all cursor-pointer text-gray-600 disabled:opacity-50 shadow-2xs"
              title="Refresh History"
            >
              <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
            </button>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-gray-50/40">
          {loading ? (
            <div className="py-20 text-center">
              <RefreshCw className="w-8 h-8 text-royal-blue-500 animate-spin mx-auto mb-3" />
              <p className="text-xs text-gray-500 font-medium">Loading sent email history...</p>
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="py-20 text-center max-w-sm mx-auto">
              <div className="w-16 h-16 rounded-3xl bg-royal-blue-50 text-royal-blue-500 flex items-center justify-center mx-auto mb-4 shadow-inner">
                <Mail className="w-8 h-8 opacity-70" />
              </div>
              <h4 className="text-sm font-bold text-gray-800 mb-1">No email history found</h4>
              <p className="text-xs text-gray-500 leading-relaxed">
                {searchQuery || activeFilter !== 'all'
                  ? 'No sent emails match your current search or filter criteria.'
                  : 'Emails broadcast to your subscribers or sent as test copies will automatically appear here for easy resending and reference.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistory.map((item) => {
                const dateObj = new Date(item.sent_at);
                const formattedDate = !isNaN(dateObj.getTime())
                  ? dateObj.toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric'
                    }) + ' at ' + dateObj.toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit'
                    })
                  : item.sent_at;

                const isCurrentPreview = previewItem?.id === item.id;
                const isResending = resendingId === item.id;

                return (
                  <div
                    key={item.id}
                    className={cn(
                      "bg-white rounded-2xl border transition-all duration-200 overflow-hidden shadow-xs hover:shadow-md",
                      isCurrentPreview ? "border-royal-blue-500 ring-2 ring-royal-blue-500/10" : "border-gray-200 hover:border-gray-300"
                    )}
                  >
                    {/* Item Summary Bar */}
                    <div className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="space-y-1.5 flex-1 min-w-0">
                        {/* Meta Badges */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded-md border uppercase tracking-wider", getRecipientBadgeColor(item.recipient_type))}>
                            {getRecipientLabel(item.recipient_type)}
                          </span>

                          {item.send_mode === 'test' ? (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-orange-100 text-orange-800 border border-orange-200 flex items-center gap-1">
                              Test Copy: {item.test_email || 'Recipient'}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                              Broadcast ({item.recipient_count} {item.recipient_count === 1 ? 'recipient' : 'recipients'})
                            </span>
                          )}

                          <span className="text-[11px] text-gray-400 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {formattedDate}
                          </span>
                        </div>

                        {/* Subject Header */}
                        <h4 className="text-sm font-bold text-gray-900 truncate tracking-tight">
                          {item.subject}
                        </h4>

                        {/* Excerpt */}
                        <p className="text-xs text-gray-500 line-clamp-1">
                          {item.html_body.replace(/<[^>]*>?/gm, '').trim()}
                        </p>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-2 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-gray-100">
                        {/* Preview Toggle */}
                        <button
                          type="button"
                          onClick={() => setPreviewItem(isCurrentPreview ? null : item)}
                          className={cn(
                            "px-3 py-1.5 text-xs font-semibold rounded-xl border transition-all cursor-pointer flex items-center gap-1.5",
                            isCurrentPreview
                              ? "bg-royal-blue-50 text-royal-blue-700 border-royal-blue-200"
                              : "bg-white text-gray-700 border-gray-250 hover:bg-gray-50"
                          )}
                          title="Inspect Email"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {isCurrentPreview ? 'Hide Preview' : 'Preview'}
                        </button>

                        {/* Load into Composer to Edit & Resend */}
                        {onSelectToResend && (
                          <button
                            type="button"
                            onClick={() => handleLoadIntoComposer(item)}
                            className="px-3 py-1.5 text-xs font-semibold rounded-xl bg-white border border-gray-250 hover:bg-gray-50 text-gray-700 transition-all cursor-pointer flex items-center gap-1.5"
                            title="Load into Composer to review or edit before sending"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-royal-blue-600" />
                            Edit in Composer
                          </button>
                        )}

                        {/* Quick Direct Resend Button */}
                        <button
                          type="button"
                          disabled={isResending}
                          onClick={(e) => handleQuickResend(item, e)}
                          className="px-3 py-1.5 text-xs font-bold rounded-xl bg-royal-blue-600 hover:bg-royal-blue-700 text-white transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs disabled:opacity-50 border-none"
                          title="Broadcast again directly"
                        >
                          {isResending ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Resending...
                            </>
                          ) : (
                            <>
                              <Send className="w-3.5 h-3.5" /> Resend
                            </>
                          )}
                        </button>

                        {/* Delete from History */}
                        <button
                          type="button"
                          onClick={(e) => handleDelete(item.id, e)}
                          className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all cursor-pointer border-none bg-transparent"
                          title="Delete from history"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Expandable Preview Section */}
                    {isCurrentPreview && (
                      <div className="border-t border-gray-150 p-5 bg-gray-50/60 animate-fade-in">
                        <div className="flex items-center justify-between mb-3">
                          <span className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5 text-royal-blue-600" /> Formatted Email Preview
                          </span>
                          <span className="text-[11px] text-gray-500 font-medium">
                            Sent to: {getRecipientLabel(item.recipient_type)} ({item.recipient_count} recipients)
                          </span>
                        </div>

                        {/* Email Branded Container */}
                        <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xs max-w-2xl mx-auto">
                          {/* Email Logo Header */}
                          <div className="bg-slate-900 p-4 text-center">
                            <img 
                              src="https://joshuasgeneration.com/favicon.png" 
                              alt="Logo" 
                              className="w-6 h-6 mx-auto mb-1 opacity-90 inline-block rounded-full" 
                            />
                            <div className="text-white text-sm font-extrabold tracking-wider leading-none">
                              Joshuas<span className="text-amber-500">Generation</span>
                            </div>
                          </div>

                          {/* Email Subject & Content */}
                          <div className="p-6">
                            <h2 className="text-base font-bold text-gray-900 mt-0 mb-4 pb-2 border-b border-gray-100">
                              {item.subject}
                            </h2>
                            <div
                              className="text-xs text-gray-700 leading-relaxed font-sans break-words"
                              dangerouslySetInnerHTML={{
                                __html: renderEmailPreviewHtml(item.html_body)
                              }}
                            />
                          </div>

                          {/* Email Footer Note */}
                          <div className="bg-gray-50 px-6 py-3 border-t border-gray-100 text-center text-[10px] text-gray-400">
                            Joshua Generation Digital Ministry Platform • Sent via ZeptoMail
                          </div>
                        </div>

                        {/* Actions below preview */}
                        <div className="flex justify-end gap-2 mt-4 max-w-2xl mx-auto">
                          {onSelectToResend && (
                            <button
                              type="button"
                              onClick={() => handleLoadIntoComposer(item)}
                              className="px-4 py-2 text-xs font-semibold rounded-xl bg-white border border-gray-250 hover:bg-gray-50 text-gray-700 transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-royal-blue-600" />
                              Edit / Resend in Composer
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isResending}
                            onClick={(e) => handleQuickResend(item, e)}
                            className="px-4 py-2 text-xs font-bold rounded-xl bg-royal-blue-600 hover:bg-royal-blue-700 text-white transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs disabled:opacity-50 border-none"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Resend to {getRecipientLabel(item.recipient_type)}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-gray-50 border-t border-gray-250 flex items-center justify-between text-xs text-gray-500">
          <div>
            Showing {filteredHistory.length} of {history.length} total sent emails
          </div>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl border border-gray-250 hover:bg-gray-100 text-gray-700 font-semibold cursor-pointer bg-white shadow-2xs"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
