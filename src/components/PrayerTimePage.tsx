import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Clock,
  Globe,
  Search,
  ChevronDown,
  AlarmClock,
  CalendarPlus,
  Share2,
  Copy,
  Check,
  MapPin,
  ArrowLeft,
  Moon,
  X,
  Compass
} from 'lucide-react';
import { WORLD_COUNTRIES, POPULAR_COUNTRY_CODES, type CountryTimezone, type TimezoneZone } from '@/data/worldTimezones';
import { cn } from '@/utils/cn';

interface PrayerTimePageProps {
  onBack?: () => void;
}

const WAT_IANA = 'Africa/Lagos'; // Always UTC+1, no DST

/**
 * Returns the next upcoming 3:00 AM WAT Date object (02:00:00 UTC).
 */
function getNext3AmWat(now: Date): Date {
  const candidateUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    2, // 02:00 UTC === 03:00 WAT (UTC+1)
    0,
    0,
    0
  );
  if (now.getTime() < candidateUtc) {
    return new Date(candidateUtc);
  }
  return new Date(candidateUtc + 24 * 60 * 60 * 1000);
}

/**
 * Computes the converted local time details for a given IANA timezone at targetDate (3:00 AM WAT).
 */
function convertWatToZone(targetDate: Date, iana: string) {
  try {
    const timeFormatted = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(targetDate);

    const time24h = new Intl.DateTimeFormat('en-GB', {
      timeZone: iana,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(targetDate);

    const tzAbbrParts = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      timeZoneName: 'short',
    }).formatToParts(targetDate);
    const tzAbbr = tzAbbrParts.find(p => p.type === 'timeZoneName')?.value || '';

    const localWeekday = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      weekday: 'long',
    }).format(targetDate);

    const watWeekday = new Intl.DateTimeFormat('en-US', {
      timeZone: WAT_IANA,
      weekday: 'long',
    }).format(targetDate);

    const localYmd = new Intl.DateTimeFormat('en-CA', {
      timeZone: iana,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(targetDate);

    const watYmd = new Intl.DateTimeFormat('en-CA', {
      timeZone: WAT_IANA,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(targetDate);

    let dayShift: 'previous' | 'same' | 'next' = 'same';
    if (localYmd < watYmd) dayShift = 'previous';
    else if (localYmd > watYmd) dayShift = 'next';

    // Calculate hour/minute offset relative to WAT (UTC+1)
    const localParts = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(targetDate);

    const getVal = (type: string) => Number(localParts.find(p => p.type === type)?.value || 0);
    const localAsUtcMs = Date.UTC(
      getVal('year'),
      getVal('month') - 1,
      getVal('day'),
      getVal('hour') === 24 ? 0 : getVal('hour'),
      getVal('minute')
    );
    const offsetMinutesFromUtc = Math.round((localAsUtcMs - targetDate.getTime()) / 60000);
    const diffMinutesFromWat = offsetMinutesFromUtc - 60; // WAT is UTC+60m

    let diffLabel = 'Same time as WAT';
    if (diffMinutesFromWat !== 0) {
      const absMins = Math.abs(diffMinutesFromWat);
      const hrs = Math.floor(absMins / 60);
      const mins = absMins % 60;
      const hrsText = hrs > 0 ? `${hrs} hr${hrs === 1 ? '' : 's'}` : '';
      const minsText = mins > 0 ? `${mins} min` : '';
      const combined = [hrsText, minsText].filter(Boolean).join(' ');
      diffLabel = diffMinutesFromWat > 0 ? `${combined} ahead of WAT` : `${combined} behind WAT`;
    }

    const sign = offsetMinutesFromUtc >= 0 ? '+' : '-';
    const absUtcMins = Math.abs(offsetMinutesFromUtc);
    const utcH = Math.floor(absUtcMins / 60);
    const utcM = absUtcMins % 60;
    const utcOffsetStr = `UTC${sign}${utcH}${utcM > 0 ? `:${String(utcM).padStart(2, '0')}` : ''}`;

    return {
      timeFormatted,
      time24h,
      tzAbbr,
      localWeekday,
      watWeekday,
      dayShift,
      diffLabel,
      utcOffsetStr,
    };
  } catch {
    return {
      timeFormatted: '3:00 AM',
      time24h: '03:00',
      tzAbbr: 'WAT',
      localWeekday: '',
      watWeekday: '',
      dayShift: 'same' as const,
      diffLabel: 'Same time as WAT',
      utcOffsetStr: 'UTC+1',
    };
  }
}

function formatCurrentTimeInZone(now: Date, iana: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(now);
  } catch {
    return '';
  }
}

function findCountryByIana(deviceIana: string): { country: CountryTimezone; zoneIndex: number } | null {
  if (!deviceIana) return null;
  for (const country of WORLD_COUNTRIES) {
    const idx = country.zones.findIndex(z => z.iana.toLowerCase() === deviceIana.toLowerCase());
    if (idx !== -1) {
      return { country, zoneIndex: idx };
    }
  }
  return null;
}

export default function PrayerTimePage({ onBack }: PrayerTimePageProps) {
  const [now, setNow] = useState<Date>(() => new Date());
  const deviceTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      return '';
    }
  }, []);

  const initialSelection = useMemo(() => {
    const matched = findCountryByIana(deviceTz);
    if (matched) return matched;
    const defaultNg = WORLD_COUNTRIES.find(c => c.code === 'NG') || WORLD_COUNTRIES[0];
    return { country: defaultNg, zoneIndex: 0 };
  }, [deviceTz]);

  const [selectedCountry, setSelectedCountry] = useState<CountryTimezone>(initialSelection.country);
  const [selectedZoneIdx, setSelectedZoneIdx] = useState<number>(initialSelection.zoneIndex);
  const [usingCustomDeviceTz, setUsingCustomDeviceTz] = useState<boolean>(false);

  // Searchable dropdown state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [copiedTime, setCopiedTime] = useState(false);
  const [copiedPageLink, setCopiedPageLink] = useState(false);

  // Live clock tick every second
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const nextPrayerDate = useMemo(() => getNext3AmWat(now), [now]);

  const activeZone: TimezoneZone = selectedCountry.zones[selectedZoneIdx] || selectedCountry.zones[0];
  const activeIana = usingCustomDeviceTz && deviceTz ? deviceTz : activeZone.iana;

  const converted = useMemo(() => convertWatToZone(nextPrayerDate, activeIana), [nextPrayerDate, activeIana]);
  const currentWatTime = formatCurrentTimeInZone(now, WAT_IANA);
  const currentLocalTime = formatCurrentTimeInZone(now, activeIana);

  // Sorted & filtered country list for dropdown
  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...WORLD_COUNTRIES].sort((a, b) => a.name.localeCompare(b.name));
    if (!q) return sorted;
    return sorted.filter(c => {
      if (c.name.toLowerCase().includes(q)) return true;
      if (c.code.toLowerCase() === q) return true;
      if (c.aliases?.some(a => a.toLowerCase().includes(q))) return true;
      if (c.zones.some(z => z.label.toLowerCase().includes(q) || z.cities.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [searchQuery]);

  const popularCountries = useMemo(() => {
    return POPULAR_COUNTRY_CODES
      .map(code => WORLD_COUNTRIES.find(c => c.code === code))
      .filter((c): c is CountryTimezone => Boolean(c));
  }, []);

  const handleSelectCountry = (country: CountryTimezone, zoneIdx = 0) => {
    setSelectedCountry(country);
    setSelectedZoneIdx(zoneIdx);
    setUsingCustomDeviceTz(false);
    setSearchQuery('');
    setIsDropdownOpen(false);
  };

  const handleDetectMyLocation = () => {
    if (!deviceTz) return;
    const matched = findCountryByIana(deviceTz);
    if (matched) {
      setSelectedCountry(matched.country);
      setSelectedZoneIdx(matched.zoneIndex);
      setUsingCustomDeviceTz(false);
    } else {
      setUsingCustomDeviceTz(true);
    }
    setSearchQuery('');
    setIsDropdownOpen(false);
  };

  const handleCopyResult = () => {
    const locationLabel = usingCustomDeviceTz
      ? deviceTz
      : `${selectedCountry.name}${selectedCountry.zones.length > 1 ? ` (${activeZone.label})` : ''}`;
    const dayNote = converted.dayShift === 'previous' ? ' (Night Before)' : '';
    const text = `🌙 3:00 AM WAT Global Midnight Prayer is ${converted.timeFormatted} ${converted.tzAbbr}${dayNote} in ${locationLabel}.\nJoin live on YouTube: https://www.youtube.com/@JoshuaGeneration1\nCheck your country time here: https://joshuasgeneration.com/prayer-time`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedTime(true);
      setTimeout(() => setCopiedTime(false), 2500);
    }
  };

  const handleSharePage = () => {
    const shareUrl = 'https://joshuasgeneration.com/prayer-time';
    if (navigator.share) {
      navigator.share({
        title: '3:00 AM WAT Global Midnight Prayer Time Converter',
        text: 'Find the exact time 3:00 AM WAT Global Midnight Prayer starts in your country so you can set your alarm!',
        url: shareUrl,
      }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl);
      setCopiedPageLink(true);
      setTimeout(() => setCopiedPageLink(false), 2500);
    }
  };

  const handleDownloadAlarmIcs = () => {
    const d = nextPrayerDate;
    const pad = (n: number) => String(n).padStart(2, '0');
    const dtStart = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T020000Z`;
    const dtEnd = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T030000Z`;
    const dtStamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Joshua Generation Ministry//Global Midnight Prayer//EN',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:jg-midnight-prayer-3am-wat-${Date.now()}@joshuasgeneration.com`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      'RRULE:FREQ=DAILY',
      'SUMMARY:Global Midnight Prayer (3:00 AM WAT) - Joshua Generation',
      'LOCATION:https://www.youtube.com/@JoshuaGeneration1',
      'DESCRIPTION:Daily Global Midnight Prayer Meeting at 3:00 AM WAT. Join live on YouTube: https://www.youtube.com/@JoshuaGeneration1',
      'URL:https://www.youtube.com/@JoshuaGeneration1',
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'ACTION:DISPLAY',
      'DESCRIPTION:Global Midnight Prayer starts in 15 minutes on YouTube: https://www.youtube.com/@JoshuaGeneration1',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'Global_Midnight_Prayer_3AM_WAT_Alarm.ics');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-[#020818] text-white relative overflow-x-hidden pt-24 pb-20">
      {/* Deep Site-Matched Layered Background */}
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_#0f1f6e_0%,_#07103d_45%,_#020818_100%)]" />
        <div className="absolute inset-0 bg-grid opacity-20" />
        <div
          className="absolute top-20 left-[8%] w-[360px] h-[360px] rounded-full opacity-[0.12]"
          style={{
            background: 'radial-gradient(circle, #3b5bdb 0%, #1e3a8a 50%, transparent 80%)',
            filter: 'blur(70px)',
          }}
        />
        <div
          className="absolute bottom-20 right-[8%] w-[300px] h-[300px] rounded-full opacity-[0.10]"
          style={{
            background: 'radial-gradient(circle, #d4af37 0%, #b8942f 50%, transparent 80%)',
            filter: 'blur(65px)',
          }}
        />
      </div>

      <div className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
          {onBack ? (
            <button
              onClick={onBack}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-white text-xs font-semibold transition-all cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </button>
          ) : (
            <div />
          )}

          <button
            onClick={handleSharePage}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gold-500/10 hover:bg-gold-500/20 border border-gold-500/30 text-gold-300 hover:text-gold-200 text-xs font-semibold transition-all cursor-pointer"
          >
            {copiedPageLink ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-300">Link Copied!</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5" />
                <span>Share Time Converter</span>
              </>
            )}
          </button>
        </div>

        {/* Hero Heading */}
        <div className="text-center max-w-3xl mx-auto mb-10">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-gold-500/30 bg-gold-500/10 backdrop-blur-sm mb-4">
            <Moon className="w-3.5 h-3.5 text-gold-400" />
            <span className="text-gold-400 text-[11px] font-bold tracking-widest uppercase">
              Global Midnight Prayer • 3:00 AM WAT
            </span>
          </div>

          <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight text-white leading-tight mb-4">
            Find Your Local{' '}
            <span
              style={{
                background: 'linear-gradient(135deg, #e4c34a 0%, #d4af37 45%, #f9efc5 75%, #d4af37 100%)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text',
              }}
            >
              Prayer Time
            </span>
          </h1>
          <p className="text-sm sm:text-base text-gray-300 leading-relaxed max-w-2xl mx-auto">
            Our Global Midnight Prayer holds at <strong className="text-gold-300">3:00 AM WAT (West Africa Time)</strong>.
            Search or select your country below to see the exact time in your location so you can set your alarm accurately.
          </p>
        </div>

        {/* Main Converter Card */}
        <div className="rounded-3xl bg-white/[0.05] border border-white/15 backdrop-blur-2xl shadow-2xl p-5 sm:p-8 mb-10">
          {/* Step 1: Country Searchable Dropdown */}
          <div className="mb-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <label className="text-xs font-bold uppercase tracking-wider text-gold-400 flex items-center gap-1.5">
                <Globe className="w-4 h-4" />
                Select or Search Your Country
              </label>

              {deviceTz && (
                <button
                  type="button"
                  onClick={handleDetectMyLocation}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-royal-blue-600/30 hover:bg-royal-blue-600/50 border border-royal-blue-400/30 text-[11px] font-semibold text-royal-blue-100 transition-all cursor-pointer"
                >
                  <Compass className="w-3.5 h-3.5 text-gold-400" />
                  Auto-Detect My Time ({deviceTz.split('/').pop()?.replace(/_/g, ' ')})
                </button>
              )}
            </div>

            {/* Searchable Combobox */}
            <div ref={dropdownRef} className="relative">
              <div
                onClick={() => {
                  setIsDropdownOpen(true);
                  setTimeout(() => searchInputRef.current?.focus(), 0);
                }}
                className={cn(
                  "flex items-center gap-3 w-full px-4 py-3.5 rounded-2xl bg-[#07103d]/90 border transition-all cursor-text",
                  isDropdownOpen
                    ? "border-gold-400 ring-2 ring-gold-500/25"
                    : "border-white/15 hover:border-white/30"
                )}
              >
                <Search className="w-5 h-5 text-gold-400 flex-shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={isDropdownOpen ? searchQuery : `${selectedCountry.flag}  ${selectedCountry.name}`}
                  onFocus={() => setIsDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!isDropdownOpen) setIsDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsDropdownOpen(false);
                    } else if (e.key === 'Enter' && filteredCountries.length > 0) {
                      e.preventDefault();
                      handleSelectCountry(filteredCountries[0], 0);
                    }
                  }}
                  placeholder="Type your country or city (e.g. United Kingdom, USA, South Africa, London, Canada)..."
                  className="flex-1 bg-transparent text-white text-sm sm:text-base font-medium placeholder:text-gray-400 focus:outline-none"
                />
                {searchQuery && isDropdownOpen && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="p-1 text-gray-400 hover:text-white cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsDropdownOpen(prev => !prev);
                  }}
                  className="p-1 text-gray-400 hover:text-gold-400 transition-colors cursor-pointer"
                  aria-label="Toggle country list"
                >
                  <ChevronDown className={cn("w-5 h-5 transition-transform", isDropdownOpen && "rotate-180")} />
                </button>
              </div>

              {/* Dropdown Menu */}
              {isDropdownOpen && (
                <div className="absolute left-0 right-0 mt-2 rounded-2xl bg-[#091445] border border-white/15 shadow-2xl overflow-hidden z-50">
                  <div className="px-4 py-2 bg-white/[0.04] border-b border-white/10 flex items-center justify-between text-[11px] text-gray-400">
                    <span>
                      {searchQuery
                        ? `${filteredCountries.length} ${filteredCountries.length === 1 ? 'country' : 'countries'} found`
                        : `All ${WORLD_COUNTRIES.length} countries (type to filter)`}
                    </span>
                    <span className="text-gold-400/90">Click any country to convert</span>
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-white/5">
                    {filteredCountries.length === 0 ? (
                      <div className="p-6 text-center text-sm text-gray-400">
                        No country matched "{searchQuery}". Try typing the country name or major city.
                      </div>
                    ) : (
                      filteredCountries.map((country) => {
                        const isSelected = !usingCustomDeviceTz && country.code === selectedCountry.code;
                        const preview = convertWatToZone(nextPrayerDate, country.zones[0].iana);
                        return (
                          <button
                            key={country.code}
                            type="button"
                            onClick={() => handleSelectCountry(country, 0)}
                            className={cn(
                              "w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer",
                              isSelected
                                ? "bg-royal-blue-600/40 text-white"
                                : "hover:bg-white/[0.07] text-gray-200"
                            )}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="text-xl flex-shrink-0">{country.flag}</span>
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-white truncate flex items-center gap-2">
                                  {country.name}
                                  {country.zones.length > 1 && (
                                    <span className="px-1.5 py-0.5 rounded bg-gold-500/15 border border-gold-500/30 text-gold-300 text-[10px] font-semibold">
                                      {country.zones.length} zones
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-gray-400 truncate">
                                  {country.zones[0].cities}
                                </div>
                              </div>
                            </div>
                            <div className="text-right flex-shrink-0">
                              <div className="text-xs font-bold text-gold-400">
                                {preview.timeFormatted}
                              </div>
                              <div className="text-[10px] text-gray-400">
                                {preview.tzAbbr}
                              </div>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Multi-Timezone Selector (e.g., USA, Canada, Australia, Brazil, etc.) */}
          {!usingCustomDeviceTz && selectedCountry.zones.length > 1 && (
            <div className="mb-6 p-4 rounded-2xl bg-white/[0.03] border border-white/10">
              <p className="text-xs font-bold uppercase tracking-wider text-gold-300 mb-3 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5" />
                {selectedCountry.name} has {selectedCountry.zones.length} Time Zones — Choose Your Region:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {selectedCountry.zones.map((zone, idx) => {
                  const zoneConv = convertWatToZone(nextPrayerDate, zone.iana);
                  const active = idx === selectedZoneIdx;
                  return (
                    <button
                      key={zone.iana}
                      type="button"
                      onClick={() => setSelectedZoneIdx(idx)}
                      className={cn(
                        "p-3 rounded-xl border text-left transition-all cursor-pointer",
                        active
                          ? "bg-royal-blue-600/35 border-gold-400/70 shadow-lg"
                          : "bg-white/[0.03] hover:bg-white/[0.08] border-white/10"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white truncate">{zone.label}</span>
                        <span className="text-xs font-extrabold text-gold-400 flex-shrink-0">
                          {zoneConv.timeFormatted}
                        </span>
                      </div>
                      <p className="text-[11px] text-gray-400 truncate mt-1">{zone.cities}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Main Result Showcase */}
          <div className="rounded-3xl bg-gradient-to-br from-royal-blue-800/60 via-[#0b1852]/80 to-[#050d2e]/90 border border-gold-500/30 p-6 sm:p-8 shadow-xl relative overflow-hidden">
            <div className="absolute -top-16 -right-16 w-48 h-48 bg-gold-500/10 rounded-full blur-3xl pointer-events-none" />

            <div className="relative z-10 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
              {/* Left: WAT Reference */}
              <div className="md:col-span-4 text-center md:text-left border-b md:border-b-0 md:border-r border-white/10 pb-5 md:pb-0 md:pr-6">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 text-[10px] font-bold uppercase tracking-wider text-gray-300 mb-2">
                  🇳🇬 Ministry Base Time
                </span>
                <div className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
                  3:00 AM
                </div>
                <div className="text-xs font-bold text-gold-400 mt-1">
                  WAT (West Africa Time • UTC+1)
                </div>
                <p className="text-[11px] text-gray-400 mt-2">
                  Current time in WAT: <span className="text-gray-200 font-semibold">{currentWatTime}</span>
                </p>
              </div>

              {/* Right: Local Equivalent Result */}
              <div className="md:col-span-8 text-center md:text-left">
                <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 mb-2">
                  <span className="text-xl">{usingCustomDeviceTz ? '🌍' : selectedCountry.flag}</span>
                  <span className="text-sm sm:text-base font-bold text-white">
                    {usingCustomDeviceTz
                      ? `Your Local Timezone (${deviceTz})`
                      : selectedCountry.name}
                  </span>
                  {!usingCustomDeviceTz && selectedCountry.zones.length > 1 && (
                    <span className="px-2 py-0.5 rounded-md bg-white/10 text-[11px] font-semibold text-gold-300">
                      {activeZone.label}
                    </span>
                  )}
                </div>

                {/* Big Alarm Time Display */}
                <div className="flex flex-wrap items-baseline justify-center md:justify-start gap-3 my-2">
                  <div
                    className="text-5xl sm:text-6xl font-black tracking-tight leading-none"
                    style={{
                      background: 'linear-gradient(135deg, #ffffff 0%, #f9efc5 50%, #d4af37 100%)',
                      WebkitBackgroundClip: 'text',
                      WebkitTextFillColor: 'transparent',
                      backgroundClip: 'text',
                    }}
                  >
                    {converted.timeFormatted}
                  </div>
                  <span className="text-lg sm:text-xl font-bold text-gold-400">
                    {converted.tzAbbr}
                  </span>
                </div>

                {/* Day Shift Callout (Critical for USA/Canada/Americas!) */}
                <div className="mt-3 flex flex-wrap items-center justify-center md:justify-start gap-2">
                  {converted.dayShift === 'previous' ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-bold">
                      <AlarmClock className="w-4 h-4 text-amber-400" />
                      Night Before ({converted.localWeekday} evening when WAT is {converted.watWeekday} 3:00 AM)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 text-xs font-bold">
                      <AlarmClock className="w-4 h-4 text-emerald-400" />
                      Same Day ({converted.localWeekday}) • Set your alarm for {converted.timeFormatted}
                    </span>
                  )}
                </div>

                {/* Meta Details Row */}
                <div className="mt-4 pt-4 border-t border-white/10 flex flex-wrap items-center justify-center md:justify-start gap-x-5 gap-y-2 text-xs text-gray-300">
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-gold-400" />
                    Current local time: <strong className="text-white">{currentLocalTime}</strong>
                  </span>
                  <span className="text-white/25 hidden sm:inline">•</span>
                  <span>
                    {converted.diffLabel} ({converted.utcOffsetStr})
                  </span>
                  {!usingCustomDeviceTz && (
                    <>
                      <span className="text-white/25 hidden sm:inline">•</span>
                      <span className="text-gray-400">{activeZone.cities}</span>
                    </>
                  )}
                </div>

                {/* Action Buttons: Calendar Alarm & Copy */}
                <div className="mt-5 flex flex-wrap items-center justify-center md:justify-start gap-3">
                  <button
                    type="button"
                    onClick={handleDownloadAlarmIcs}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-400 hover:to-gold-500 text-slate-950 font-bold text-xs sm:text-sm shadow-lg transition-all cursor-pointer border-none"
                  >
                    <CalendarPlus className="w-4 h-4" />
                    Add Daily Alarm to Calendar
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyResult}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold text-xs sm:text-sm transition-all cursor-pointer"
                  >
                    {copiedTime ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-400" />
                        <span className="text-emerald-300">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4 text-gold-400" />
                        <span>Copy My Time</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Reference Grid: Popular Countries */}
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
                <Globe className="w-5 h-5 text-gold-400" />
                Quick Reference — Popular Countries
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                Click any country card below to view full details, regions, and alarm reminders
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {popularCountries.map((country) => {
              const info = convertWatToZone(nextPrayerDate, country.zones[0].iana);
              const isSelected = !usingCustomDeviceTz && selectedCountry.code === country.code;
              return (
                <button
                  key={country.code}
                  type="button"
                  onClick={() => {
                    handleSelectCountry(country, 0);
                    window.scrollTo({ top: 180, behavior: 'smooth' });
                  }}
                  className={cn(
                    "p-4 rounded-2xl border text-left transition-all cursor-pointer group",
                    isSelected
                      ? "bg-royal-blue-700/45 border-gold-400/70 shadow-lg"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 hover:border-white/20"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xl flex-shrink-0">{country.flag}</span>
                      <span className="text-xs font-bold text-white truncate">{country.name}</span>
                    </div>
                    <span className="text-[10px] font-semibold text-gray-400 flex-shrink-0">
                      {info.tzAbbr}
                    </span>
                  </div>

                  <div className="text-xl font-extrabold text-gold-400 group-hover:text-gold-300 transition-colors">
                    {info.timeFormatted}
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-1 text-[11px] text-gray-400">
                    <span className="truncate">
                      {info.dayShift === 'previous' ? 'Night Before' : 'Same Day'}
                    </span>
                    {country.zones.length > 1 && (
                      <span className="text-gold-400/80 text-[10px] flex-shrink-0">
                        +{country.zones.length - 1} more
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

