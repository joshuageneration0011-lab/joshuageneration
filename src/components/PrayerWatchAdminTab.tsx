import React, { useState, useEffect } from 'react';
import {
  Clock,
  Upload,
  Check,
  ExternalLink,
  Trash2,
  Plus,
  RefreshCw,
  Video,
  Link2,
  Image as ImageIcon,
  Save
} from 'lucide-react';
import { api, resolveApiUrl } from '@/utils/api';
import type { PrayerWatchConfig, PrayerWatchItem } from '@/types';

function getPreviewVideoType(url: string): { type: 'youtube' | 'vimeo' | 'direct' | 'none'; src: string } {
  if (!url || !url.trim()) return { type: 'none', src: '' };
  const clean = url.trim();
  const ytMatch = clean.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    return { type: 'youtube', src: `https://www.youtube.com/embed/${ytMatch[1]}?rel=0` };
  }
  const vimeoMatch = clean.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch && vimeoMatch[1]) {
    return { type: 'vimeo', src: `https://player.vimeo.com/video/${vimeoMatch[1]}` };
  }
  return { type: 'direct', src: resolveApiUrl(clean) };
}

export default function PrayerWatchAdminTab() {
  const [config, setConfig] = useState<PrayerWatchConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Upload states
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [uploadingPoster, setUploadingPoster] = useState(false);

  useEffect(() => {
    loadConfig();
  }, []);

  const loadConfig = async () => {
    try {
      setLoading(true);
      const data = await api.getPrayerWatchConfig();
      setConfig(data);
    } catch (err) {
      console.error('Failed to load prayer watch config:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleVideoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !config) return;
    setUploadingVideo(true);
    setVideoProgress(0);
    try {
      const uploadedUrl = await api.uploadFile(file, (pct) => setVideoProgress(pct));
      setConfig(prev => prev ? { ...prev, videoUrl: uploadedUrl } : prev);
    } catch (err: any) {
      alert(err.message || 'Failed to upload tutorial video. Please try again.');
    } finally {
      setUploadingVideo(false);
      e.target.value = '';
    }
  };

  const handlePosterFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !config) return;
    setUploadingPoster(true);
    try {
      const uploadedUrl = await api.uploadFile(file);
      setConfig(prev => prev ? { ...prev, videoPosterUrl: uploadedUrl } : prev);
    } catch (err: any) {
      alert(err.message || 'Failed to upload thumbnail image.');
    } finally {
      setUploadingPoster(false);
      e.target.value = '';
    }
  };

  const handleUpdateWatch = (index: number, field: keyof PrayerWatchItem, value: string | number) => {
    setConfig(prev => {
      if (!prev) return prev;
      const updatedWatches = [...prev.watches];
      updatedWatches[index] = { ...updatedWatches[index], [field]: value };
      return { ...prev, watches: updatedWatches };
    });
  };

  const handleAddWatch = () => {
    setConfig(prev => {
      if (!prev) return prev;
      const nextNum = prev.watches.length + 1;
      return {
        ...prev,
        watches: [
          ...prev.watches,
          {
            id: `watch_${Date.now()}`,
            name: `Prayer Watch ${nextNum}`,
            timeSlot: '',
            startHourWat: ((nextNum - 1) * 2) % 24,
            whatsappUrl: ''
          }
        ]
      };
    });
  };

  const handleRemoveWatch = (index: number) => {
    if (!window.confirm('Remove this Prayer Watch from the list?')) return;
    setConfig(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        watches: prev.watches.filter((_, i) => i !== index)
      };
    });
  };

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const saved = await api.savePrayerWatchConfig(config);
      setConfig(saved);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3500);
    } catch (err: any) {
      alert(err.message || 'Failed to save Prayer Watch settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="p-12 text-center">
        <RefreshCw className="w-7 h-7 text-royal-blue-600 animate-spin mx-auto mb-2" />
        <p className="text-sm text-gray-500">Loading 24/7 Prayer Watch settings...</p>
      </div>
    );
  }

  const videoPreview = getPreviewVideoType(config.videoUrl);

  return (
    <div className="space-y-8 max-w-6xl">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            <Clock className="w-5 h-5 text-royal-blue-600" />
            24/7 Prayer Watch Manager
          </h2>
          <p className="text-sm text-gray-500 mt-0.5">
            Upload your featured tutorial video, update the main Telegram group link, and manage all 12 WhatsApp Prayer Watch links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href="/prayer-watch"
            target="_blank"
            rel="noopener noreferrer"
            className="px-4 py-2.5 rounded-xl bg-royal-blue-50 hover:bg-royal-blue-100 text-royal-blue-700 text-xs font-bold flex items-center gap-2 border border-royal-blue-200 transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            View Live Page (/prayer-watch)
          </a>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-royal-blue-600 to-royal-blue-700 hover:from-royal-blue-700 hover:to-royal-blue-800 text-white text-xs sm:text-sm font-bold flex items-center gap-2 shadow-md transition-all cursor-pointer border-none disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {savedNotice && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-semibold flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-600" />
          24/7 Prayer Watch settings saved and published live!
        </div>
      )}

      {/* ============================================================ */}
      {/* SECTION 1: FEATURED TUTORIAL VIDEO                           */}
      {/* ============================================================ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 p-6 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-5">
          <div className="flex items-center justify-between border-b border-gray-100 pb-3">
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Video className="w-5 h-5 text-gold-600" />
              Featured Tutorial Video
            </h3>
            {config.videoUrl && (
              <button
                type="button"
                onClick={() => setConfig(prev => prev ? { ...prev, videoUrl: '' } : prev)}
                className="text-xs font-semibold text-red-600 hover:text-red-700 hover:underline cursor-pointer bg-transparent border-none"
              >
                Remove Video
              </button>
            )}
          </div>

          {/* Direct Upload Video File */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Upload Tutorial Video File (MP4, MOV, WebM)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <label className="px-4 py-2.5 rounded-xl bg-royal-blue-600 hover:bg-royal-blue-700 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-2 shadow-sm transition-colors">
                <Upload className="w-4 h-4" />
                {uploadingVideo ? `Uploading (${videoProgress}%)...` : 'Upload Video From Device'}
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-m4v,video/*"
                  onChange={handleVideoFileUpload}
                  disabled={uploadingVideo}
                  className="hidden"
                />
              </label>
              <span className="text-xs text-gray-400">Supports large video files (up to 500MB)</span>
            </div>

            {uploadingVideo && (
              <div className="space-y-1 pt-1">
                <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-royal-blue-600 transition-all duration-200"
                    style={{ width: `${videoProgress}%` }}
                  />
                </div>
                <p className="text-[11px] text-royal-blue-700 font-semibold">
                  Uploading video... {videoProgress}% — please wait until complete, then click Save Changes.
                </p>
              </div>
            )}
          </div>

          {/* Or Paste Video URL */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Or Paste Video URL (Uploaded Link, YouTube, or Vimeo)
            </label>
            <input
              type="text"
              value={config.videoUrl}
              onChange={(e) => setConfig({ ...config, videoUrl: e.target.value })}
              placeholder="e.g. /api/uploads/tutorial.mp4 or https://youtube.com/watch?v=..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-royal-blue-500/20 focus:border-royal-blue-500"
            />
          </div>

          {/* Optional Video Poster Image */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Optional Video Cover / Thumbnail Image
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={config.videoPosterUrl || ''}
                onChange={(e) => setConfig({ ...config, videoPosterUrl: e.target.value })}
                placeholder="Optional thumbnail URL or click Upload"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-royal-blue-500"
              />
              <label className="px-3.5 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 flex-shrink-0">
                <ImageIcon className="w-3.5 h-3.5" />
                {uploadingPoster ? '...' : 'Upload'}
                <input
                  type="file"
                  accept="image/*"
                  onChange={handlePosterFileUpload}
                  disabled={uploadingPoster}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {/* Video Title & Layman Note */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Video Section Heading
            </label>
            <input
              type="text"
              value={config.videoTitle}
              onChange={(e) => setConfig({ ...config, videoTitle: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-royal-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Instructions / Emphasis Note Above Video
            </label>
            <textarea
              rows={3}
              value={config.videoDescription}
              onChange={(e) => setConfig({ ...config, videoDescription: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-royal-blue-500"
            />
          </div>
        </div>

        {/* Live Video Preview Column */}
        <div className="lg:col-span-5 p-6 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-4">
          <h3 className="text-sm font-bold text-gray-900">Featured Video Preview</h3>
          <div className="rounded-xl overflow-hidden bg-slate-900 border border-gray-200 aspect-video w-full flex items-center justify-center">
            {videoPreview.type === 'youtube' || videoPreview.type === 'vimeo' ? (
              <iframe
                src={videoPreview.src}
                title="Tutorial Video Preview"
                className="w-full h-full"
                allowFullScreen
              />
            ) : videoPreview.type === 'direct' ? (
              <video
                src={videoPreview.src}
                poster={config.videoPosterUrl ? resolveApiUrl(config.videoPosterUrl) : undefined}
                controls
                playsInline
                className="w-full h-full object-contain bg-black"
              />
            ) : (
              <div className="text-center p-6 text-gray-400">
                <Video className="w-9 h-9 mx-auto mb-2 opacity-40" />
                <p className="text-xs font-medium">No tutorial video uploaded yet</p>
                <p className="text-[11px] text-gray-500 mt-1">Upload an MP4/MOV file or paste a YouTube link to preview here</p>
              </div>
            )}
          </div>

          {/* Page Title & Subtitle Settings */}
          <div className="pt-2 border-t border-gray-100 space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
                Page Heading
              </label>
              <input
                type="text"
                value={config.title}
                onChange={(e) => setConfig({ ...config, title: e.target.value })}
                className="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-royal-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
                Page Subtitle
              </label>
              <textarea
                rows={2}
                value={config.subtitle}
                onChange={(e) => setConfig({ ...config, subtitle: e.target.value })}
                className="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-royal-blue-500"
              />
            </div>
          </div>
        </div>
      </div>

      {/* ============================================================ */}
      {/* SECTION 2: 12 PRAYER WATCH WHATSAPP LINKS                    */}
      {/* ============================================================ */}
      <div className="p-6 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
          <div>
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Clock className="w-5 h-5 text-emerald-600" />
              Step 2: Prayer Watch WhatsApp Links ({config.watches.length})
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Edit any Prayer Watch name, time slot, or WhatsApp invite link below, then click Save Changes.
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddWatch}
            className="px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add Watch
          </button>
        </div>

        <div className="space-y-3">
          {config.watches.map((watch, idx) => (
            <div
              key={watch.id || idx}
              className="p-4 rounded-xl bg-gray-50/80 border border-gray-200/80 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
              <div className="md:col-span-3 space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase block">Watch Name</label>
                <input
                  type="text"
                  value={watch.name}
                  onChange={(e) => handleUpdateWatch(idx, 'name', e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-gray-900 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="md:col-span-3 space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase block">Time Slot (WAT)</label>
                <input
                  type="text"
                  value={watch.timeSlot}
                  onChange={(e) => handleUpdateWatch(idx, 'timeSlot', e.target.value)}
                  placeholder="e.g. 12:00 AM – 2:00 AM (WAT)"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-gray-200 text-xs text-gray-900 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="md:col-span-5 space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase block">WhatsApp Group Invite Link</label>
                <input
                  type="url"
                  value={watch.whatsappUrl}
                  onChange={(e) => handleUpdateWatch(idx, 'whatsappUrl', e.target.value)}
                  placeholder="https://chat.whatsapp.com/..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-gray-200 text-xs font-mono text-gray-800 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="md:col-span-1 flex items-center justify-end gap-1">
                {watch.whatsappUrl && (
                  <a
                    href={watch.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 rounded-lg text-emerald-600 hover:bg-emerald-50 transition-colors"
                    title="Test WhatsApp Link"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => handleRemoveWatch(idx)}
                  className="p-2 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer bg-transparent border-none"
                  title="Remove Watch"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ============================================================ */}
      {/* SECTION 3: MAIN TELEGRAM GROUP LINK                          */}
      {/* ============================================================ */}
      <div className="p-6 rounded-2xl bg-white border border-gray-200 shadow-sm space-y-4">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <Link2 className="w-5 h-5 text-sky-600" />
            Step 3: Main Telegram Group Settings
          </h3>
          {config.telegramUrl && (
            <a
              href={config.telegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-sky-600 hover:underline flex items-center gap-1"
            >
              Test Telegram Link <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Main Telegram Group URL
            </label>
            <input
              type="url"
              value={config.telegramUrl}
              onChange={(e) => setConfig({ ...config, telegramUrl: e.target.value })}
              placeholder="https://t.me/..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 font-mono focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
              Telegram Section Title
            </label>
            <input
              type="text"
              value={config.telegramTitle}
              onChange={(e) => setConfig({ ...config, telegramTitle: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block">
            Telegram Group Description
          </label>
          <textarea
            rows={2}
            value={config.telegramDescription}
            onChange={(e) => setConfig({ ...config, telegramDescription: e.target.value })}
            className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-sky-500"
          />
        </div>

        {/* Bottom Save Button */}
        <div className="pt-4 border-t border-gray-100 flex items-center justify-end gap-3">
          {savedNotice && (
            <span className="text-xs font-semibold text-emerald-600 flex items-center gap-1">
              <Check className="w-4 h-4" /> Saved!
            </span>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-royal-blue-600 to-royal-blue-700 hover:from-royal-blue-700 hover:to-royal-blue-800 text-white text-sm font-bold flex items-center gap-2 shadow-md transition-all cursor-pointer border-none disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving...' : 'Save All Prayer Watch Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}
