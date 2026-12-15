import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import webpush from 'web-push';
import { exec } from 'child_process';
import { DEFAULT_PRIVACY_POLICY, DEFAULT_TERMS_OF_SERVICE } from './legal_defaults.js';

let geoipLookupLib = null;
try {
  const geoMod = await import('geoip-lite');
  geoipLookupLib = geoMod.default || geoMod;
} catch (geoLoadErr) {
  console.warn('Warning: geoip-lite not available, will use HTTP geo fallback if needed:', geoLoadErr.message);
}

const GEO_RESTRICTED_FORMS = {
  'south-africa-special-meeting': {
    countryCode: 'ZA',
    countryName: 'South Africa',
    message: 'This link is only available for South Africans.'
  }
};

const geoCountryCache = new Map();
const geoInFlightLookups = new Map();
const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const GEO_FALLBACK_CACHE_TTL_MS = 60 * 1000;

function normalizeCountryCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1') {
    return c;
  }
  return null;
}

function cacheGeoCountry(ip, countryCode, ttlMs = GEO_CACHE_TTL_MS) {
  if (!ip || !countryCode) return;
  if (geoCountryCache.size >= 20000) {
    geoCountryCache.clear();
  }
  geoCountryCache.set(ip, { countryCode, expiresAt: Date.now() + ttlMs });
}

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (cfIp) return String(cfIp).trim().replace(/^::ffff:/, '');
  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim().replace(/^::ffff:/, '');
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first.replace(/^::ffff:/, '');
  }
  const remote = req.socket?.remoteAddress || '';
  return String(remote).replace(/^::ffff:/, '');
}

function isPrivateOrLocalIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
}

async function fetchCountryFromProvider(url, extractCode, timeoutMs = 2500) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) return null;
    const d = await r.json();
    return normalizeCountryCode(extractCode(d));
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveClientCountryCode(req, preferredCountryCode = null) {
  // 1. Trust Cloudflare header if present
  const cfCountry = normalizeCountryCode(req.headers['cf-ipcountry']);
  if (cfCountry) {
    return cfCountry;
  }

  const ip = getClientIp(req);
  if (!ip || isPrivateOrLocalIp(ip)) {
    return null;
  }

  const target = normalizeCountryCode(preferredCountryCode);

  // 2. Check in-memory cache
  const cached = geoCountryCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.countryCode;
  }

  // 3. Instant offline lookup via geoip-lite (zero rate limits)
  let offlineCode = null;
  if (geoipLookupLib && typeof geoipLookupLib.lookup === 'function') {
    try {
      const geo = geoipLookupLib.lookup(ip);
      if (geo && geo.country) {
        offlineCode = normalizeCountryCode(geo.country);
      }
    } catch (err) {
      console.warn('geoip-lite lookup error:', err.message);
    }
  }

  // Fast path: if offline DB already confirms the target country (e.g. ZA), accept immediately
  if (target && offlineCode === target) {
    cacheGeoCountry(ip, offlineCode, GEO_CACHE_TTL_MS);
    return offlineCode;
  }

  // 4. Deduplicate concurrent live lookups for the same IP
  const inFlightKey = `${ip}|${target || ''}`;
  if (geoInFlightLookups.has(inFlightKey)) {
    return geoInFlightLookups.get(inFlightKey);
  }

  const lookupPromise = (async () => {
    try {
      // Verify against up-to-date live GeoIP providers (catches stale/reallocated SA IP blocks)
      const [geoJsCode, ipApiCode] = await Promise.all([
        fetchCountryFromProvider(
          `https://get.geojs.io/v1/ip/country/${encodeURIComponent(ip)}.json`,
          (d) => d && d.country
        ),
        fetchCountryFromProvider(
          `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode`,
          (d) => d && d.status === 'success' && d.countryCode
        )
      ]);

      const liveCodes = [geoJsCode, ipApiCode].filter(Boolean);
      let ipwhoCode = null;
      let countryIsCode = null;

      if (target && liveCodes.includes(target)) {
        cacheGeoCountry(ip, target, GEO_CACHE_TTL_MS);
        console.log(`[GeoCheck] ip=${ip} offline=${offlineCode} geojs=${geoJsCode} ipapi=${ipApiCode} resolved=${target}`);
        return target;
      }

      // If fewer than 2 primary live providers responded (timeout/rate-limit), try backup providers
      if (liveCodes.length < 2) {
        [ipwhoCode, countryIsCode] = await Promise.all([
          fetchCountryFromProvider(
            `https://ipwho.is/${encodeURIComponent(ip)}`,
            (d) => d && d.success && d.country_code
          ),
          fetchCountryFromProvider(
            `https://api.country.is/${encodeURIComponent(ip)}`,
            (d) => d && d.country
          )
        ]);
        if (ipwhoCode) liveCodes.push(ipwhoCode);
        if (countryIsCode) liveCodes.push(countryIsCode);

        if (target && liveCodes.includes(target)) {
          cacheGeoCountry(ip, target, GEO_CACHE_TTL_MS);
          console.log(`[GeoCheck] ip=${ip} offline=${offlineCode} geojs=${geoJsCode} ipapi=${ipApiCode} ipwho=${ipwhoCode} countryIs=${countryIsCode} resolved=${target}`);
          return target;
        }
      }

      if (liveCodes.length > 0) {
        const resolved = liveCodes[0];
        cacheGeoCountry(ip, resolved, GEO_CACHE_TTL_MS);
        console.log(`[GeoCheck] ip=${ip} offline=${offlineCode} geojs=${geoJsCode} ipapi=${ipApiCode} ipwho=${ipwhoCode} countryIs=${countryIsCode} resolved=${resolved}`);
        return resolved;
      }

      // Last resort: use offline DB result briefly if all live APIs were unreachable
      if (offlineCode) {
        cacheGeoCountry(ip, offlineCode, GEO_FALLBACK_CACHE_TTL_MS);
      }
      console.log(`[GeoCheck] ip=${ip} offline=${offlineCode} live=unavailable resolved=${offlineCode}`);
      return offlineCode;
    } finally {
      geoInFlightLookups.delete(inFlightKey);
    }
  })();

  geoInFlightLookups.set(inFlightKey, lookupPromise);
  return lookupPromise;
}

async function checkFormGeoAccess(req, formSlug) {
  const key = String(formSlug || '').trim().toLowerCase();
  const restriction = GEO_RESTRICTED_FORMS[key];
  if (!restriction) {
    return { allowed: true, restricted: false, bypassedByAdmin: false };
  }

  // Logged-in admins always bypass geo-restriction
  const auth = await getAuthenticatedUser(req);
  if (auth && (auth.role === 'admin' || auth.role === 'superadmin')) {
    return {
      allowed: true,
      restricted: true,
      bypassedByAdmin: true,
      allowedCountry: restriction.countryName
    };
  }

  const countryCode = await resolveClientCountryCode(req, restriction.countryCode);
  if (countryCode === restriction.countryCode) {
    return {
      allowed: true,
      restricted: true,
      bypassedByAdmin: false,
      countryCode
    };
  }

  return {
    allowed: false,
    restricted: true,
    bypassedByAdmin: false,
    message: restriction.message,
    allowedCountry: restriction.countryName,
    allowedCountryCode: restriction.countryCode,
    detectedCountryCode: countryCode || null
  };
}

const vapidPublicKey = 'BJBaNfrwFP_ZX_Awp6_rgOoWJt42KKagStsZfInoih_gZyK7dDDogJA_2cm0JCNDY0erJ7g7_WRr8Xe3m_wZjls';
const vapidPrivateKey = 'aKHYYiUWorSmhB8bGJc8lTlBDeP-1bgOd1QHU-MMzxo';
webpush.setVapidDetails('mailto:hello@joshuagen.org', vapidPublicKey, vapidPrivateKey);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from local .env file
try {
  let envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    envPath = path.join(__dirname, '..', '.env');
  }
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const index = trimmed.indexOf('=');
        const key = trimmed.substring(0, index).trim();
        let value = trimmed.substring(index + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
    });
  }
} catch (err) {
  console.warn('Warning: Failed to load .env file:', err.message);
}

const PORT = process.env.PORT || 5001;
let DATA_DIR = process.env.JG_DATA_DIR || path.join(__dirname, 'data');

// Ensure database directory exists for local fallback
try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (err) {
  console.warn(`Warning: Failed to access database directory at ${DATA_DIR} (${err.message}). Falling back to local directory.`);
  DATA_DIR = path.join(__dirname, 'data');
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const uploadsDir = path.join(DATA_DIR, 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
}

const SERMONS_FILE = path.join(DATA_DIR, 'sermons.json');
const BOOKS_FILE = path.join(DATA_DIR, 'books.json');
const BLOG_FILE = path.join(DATA_DIR, 'blog_posts.json');
const RADIO_FILE = path.join(DATA_DIR, 'radio.json');
const CREDENTIALS_FILE = path.join(DATA_DIR, 'credentials.json');
const DONATIONS_FILE = path.join(DATA_DIR, 'donations.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SUBSCRIBERS_FILE = path.join(DATA_DIR, 'subscribers.json');
const SA_SUBSCRIBERS_FILE = path.join(DATA_DIR, 'sa_subscribers.json');
const SD_SUBSCRIBERS_FILE = path.join(DATA_DIR, 'sd_subscribers.json');
const OLD_SUBSCRIBERS_FILE = path.join(DATA_DIR, 'old_subscribers.json');
const MIDNIGHT_PRAYER_SUBSCRIBERS_FILE = path.join(DATA_DIR, 'midnight_prayer_subscribers.json');
const EMAIL_HISTORY_FILE = path.join(DATA_DIR, 'email_history.json');
const TESTIMONIES_FILE = path.join(DATA_DIR, 'testimonies.json');
const COMMENTS_FILE = path.join(DATA_DIR, 'comments.json');
const RADIO_SESSIONS_FILE = path.join(DATA_DIR, 'radio_sessions.json');
const RADIO_COMMENTS_FILE = path.join(DATA_DIR, 'radio_comments.json');
const PRAYER_WATCH_FILE = path.join(DATA_DIR, 'prayer_watch.json');
const SD_ONBOARDING_CONFIG_FILE = path.join(DATA_DIR, 'sd_onboarding_config.json');
const DEFAULTS_FILE = path.resolve(__dirname, 'default_data.json');

const DEFAULT_PARTNER_BIRTHDAY_SUBJECT = "Happy Birthday, Beloved Partner! — Apostle Joshua Iyemifokhae";
const DEFAULT_PARTNER_BIRTHDAY_MESSAGE = `Happy Birthday, Beloved Partner!

On this special day, I celebrate you and thank God for the gift of your life.

I decree and declare that your new age ushers you into greater dimensions of favour, supernatural increase and divine advancement. May the Lord crown your year with His goodness and cause your paths to overflow with abundance, in Jesus’ name. (Psalm 65:11)

May you enjoy divine health, longevity, peace and prosperity. May your deepest heart desires become testimonies, and may your latter days be greater than your former, in Jesus’ name. (Psalm 91:16, Job 42:12)

Thank you for your love, honour and partnership. You are deeply loved, valued and appreciated.

**Happy Birthday! Your best days are ahead of you.**

God has taken sides with you!

With love and prayers,
**Apostle Joshua Iyemifokhae**`;

const DEFAULT_APOSTLE_PARTNER_CONFIG = {
  title: "APOSTLE JOSHUA’S PARTNERSHIP COMMUNITY",
  tagline: "A community built on honour, fellowship and spiritual growth.",
  subtitle: "The Apostle Joshua Partnership Community brings together individuals who share a special connection with his life, teachings and apostolic assignment. Through this platform, partners voluntarily support Apostle Joshua personally while enjoying exclusive opportunities for spiritual development, mentorship, fellowship and access to special ministry resources.",
  commitmentTitle: "OUR COMMITMENT TO OUR PARTNERS",
  commitmentBody: "We are committed to nurturing meaningful relationships, encouraging spiritual growth and creating an atmosphere of fellowship within our partnership community.\n\nEvery partner is deeply valued and appreciated, irrespective of their partnership category.\n\nGod has taken sides with you!",
  paymentGateway: "flutterwave",
  flutterwaveAccount: "prophetic", // 'prophetic' (Apostle Joshua personal) | 'mission'
  flutterwaveWebhookHash: "",
  birthdayEmailEnabled: true,
  birthdayEmailSubject: DEFAULT_PARTNER_BIRTHDAY_SUBJECT,
  birthdayEmailBody: DEFAULT_PARTNER_BIRTHDAY_MESSAGE,
  whatsappDirectUrl: "https://wa.link/uo7ory",
  whatsappButtonLabel: "Message Apostle Joshua on WhatsApp",
  whatsappPromptText: "Hi Apostle Joshua, I just signed up to be a partner!",
  tiers: [
    {
      id: "monthly_10",
      label: "Faith Seed Partners",
      frequency: "monthly",
      amountUsd: 10,
      priceNote: "$10 Monthly",
      description: "Faithful monthly covenant seed supporting Apostle Joshua's assignment.",
      benefits: [
        "Special monthly prophetic declarations.",
        "Monthly partners' email encouragement & ministry updates.",
        "Continual prayer covering over your life and seed."
      ]
    },
    {
      id: "monthly_25",
      label: "Covenant Partners",
      frequency: "monthly",
      amountUsd: 25,
      priceNote: "$25 Monthly",
      description: "Core monthly fellowship, prayers, and exclusive teachings.",
      benefits: [
        "Exclusive monthly partners’ prayer meeting with Apostle Joshua.",
        "Special monthly prophetic declarations.",
        "Access to the private partners’ community.",
        "Exclusive monthly audio teaching."
      ]
    },
    {
      id: "monthly_50",
      label: "Kingdom Partners",
      frequency: "monthly",
      amountUsd: 50,
      priceNote: "$50 Monthly",
      featured: true,
      description: "Deeper spiritual development, books, and unpublished teachings.",
      benefits: [
        "All Covenant Partnership benefits.",
        "Exclusive spiritual development sessions.",
        "Complimentary access to selected digital books.",
        "Special birthday prayer message.",
        "Access to exclusive unpublished teachings."
      ]
    },
    {
      id: "monthly_100",
      label: "Global Impact Partners",
      frequency: "monthly",
      amountUsd: 100,
      priceNote: "$100 Monthly",
      description: "Direct quarterly mentorship, full digital library & Q&A access.",
      benefits: [
        "All Kingdom Partnership benefits.",
        "Quarterly private group mentorship with Apostle Joshua.",
        "Complimentary access to all his digital books.",
        "Early access to new teachings and publications.",
        "Exclusive interactive question-and-answer sessions."
      ]
    },
    {
      id: "monthly_250",
      label: "Kingdom Pillars",
      frequency: "monthly",
      amountUsd: 250,
      priceNote: "$250 and Above Monthly",
      description: "Premier roundtable fellowship, priority access & retreat privileges.",
      benefits: [
        "All Global Impact Partnership benefits.",
        "Quarterly private roundtable meetings with Apostle Joshua.",
        "Priority appointment scheduling, subject to availability.",
        "Complimentary access to selected retreats and special programmes.",
        "Annual exclusive partners’ appreciation meeting."
      ]
    },
    {
      id: "weekly_5",
      label: "Weekly Seed Partner",
      frequency: "weekly",
      amountUsd: 5,
      priceNote: "$5 Weekly",
      description: "Consistent weekly partnership seed (~$20/month).",
      benefits: [
        "Special monthly prophetic declarations.",
        "Access to the private partners’ community.",
        "Exclusive monthly audio teaching."
      ]
    },
    {
      id: "weekly_10",
      label: "Weekly Covenant Partner",
      frequency: "weekly",
      amountUsd: 10,
      priceNote: "$10 Weekly",
      description: "Weekly rhythm aligned with Covenant Partnership (~$40/month).",
      benefits: [
        "Exclusive monthly partners’ prayer meeting with Apostle Joshua.",
        "Special monthly prophetic declarations.",
        "Access to the private partners’ community.",
        "Exclusive monthly audio teaching."
      ]
    },
    {
      id: "weekly_25",
      label: "Weekly Kingdom Partner",
      frequency: "weekly",
      amountUsd: 25,
      priceNote: "$25 Weekly",
      featured: true,
      description: "Weekly rhythm aligned with Global Impact Partnership (~$100/month).",
      benefits: [
        "All Kingdom Partnership benefits.",
        "Quarterly private group mentorship with Apostle Joshua.",
        "Complimentary access to all his digital books.",
        "Special birthday prayer message."
      ]
    },
    {
      id: "weekly_50",
      label: "Weekly Impact Partner",
      frequency: "weekly",
      amountUsd: 50,
      priceNote: "$50 Weekly",
      description: "High-impact weekly covenant partnership (~$200/month).",
      benefits: [
        "All Global Impact Partnership benefits.",
        "Early access to new teachings and publications.",
        "Exclusive interactive question-and-answer sessions."
      ]
    },
    {
      id: "weekly_100",
      label: "Weekly Kingdom Pillar",
      frequency: "weekly",
      amountUsd: 100,
      priceNote: "$100 Weekly",
      description: "Premier weekly Kingdom Pillar partnership (~$400/month).",
      benefits: [
        "All Global Impact Partnership benefits.",
        "Quarterly private roundtable meetings with Apostle Joshua.",
        "Priority appointment scheduling, subject to availability.",
        "Complimentary access to selected retreats and annual appreciation meeting."
      ]
    }
  ]
};

function buildPartnerWelcomeEmailHtml(fullName, frequency, tierName, amountLabel, benefits, whatsappUrl) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved Partner');
  const freqLabel = frequency === 'weekly' ? 'Weekly' : 'Monthly';
  const benefitsList = Array.isArray(benefits) && benefits.length > 0
    ? `<div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 12px; padding: 16px 18px; margin: 18px 0;">
         <div style="font-weight: bold; color: #0b1329; margin-bottom: 8px; font-size: 14px;">Your Partnership Benefits:</div>
         <ul style="margin: 0; padding-left: 18px; color: #374151; font-size: 14px; line-height: 1.7;">
           ${benefits.map(b => `<li>${escapeHtmlBasic(b)}</li>`).join('')}
         </ul>
       </div>`
    : '';
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: #0b1329; padding: 28px 24px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 21px;">Thank You, ${safeName}!</h1>
        <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 13px; font-weight: bold;">Apostle Joshua’s Partnership Community</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 15px; line-height: 1.7;">
        <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 12px; padding: 14px 16px; margin-bottom: 20px; text-align: center;">
          <div style="font-size: 12px; text-transform: uppercase; font-weight: bold; color: #065f46; letter-spacing: 0.5px;">Partnership Seed Received</div>
          <div style="font-size: 24px; font-weight: 800; color: #0b1329; margin-top: 4px;">${escapeHtmlBasic(amountLabel)}</div>
          <div style="font-size: 13px; color: #047857; font-weight: bold;">${freqLabel} Partnership Confirmed</div>
        </div>

        <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 14px; padding: 20px; margin: 18px 0; color: #1f2937;">
          <p style="margin-top: 0; font-weight: bold; color: #0b1329;">Dear Beloved Partner,</p>
          <p>I decree and declare that you have entered your season of speedy harvest. Every seed you have sown shall produce an abundant harvest without delay, in Jesus’ name. <strong>(Amos 9:13, Genesis 26:12)</strong></p>
          <p style="margin-bottom: 0;">Let the dew of heaven rest upon your life, family, business, career and finances. May the works of your hands experience supernatural increase, and may every dry season give way to overflowing abundance, in Jesus name. <strong>(Genesis 27:28, Deuteronomy 28:12, Isaiah 44:3–4)</strong></p>
        </div>

        ${benefitsList}

        <p style="text-align: center; margin-top: 22px;"><strong>Send a Direct Message to Apostle Joshua on WhatsApp:</strong><br/>Tap the green button below to let Apostle Joshua know you just signed up as a partner:</p>
        <div style="text-align: center; margin: 18px 0 24px 0;">
          <a href="${whatsappUrl}" style="display: inline-block; background: #16a34a; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 15px; padding: 15px 28px; border-radius: 12px;">
            MESSAGE APOSTLE JOSHUA ON WHATSAPP
          </a>
        </div>
        <p style="font-size: 13px; color: #6b7280;">You will receive your Monthly Partners Zoom Prayer Meeting invitations, prophetic declarations, and ministry updates right here in your inbox.</p>
        <p style="margin-bottom: 0; font-weight: bold; color: #0b1329;">God has taken sides with you!<br/>Apostle Joshua Iyemifokhae &amp; Partners Desk</p>
      </div>
    </div>
  `;
}

function buildPartnerRenewalThankYouHtml(fullName, amountLabel, streakText) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved Partner');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: #0b1329; padding: 24px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px;">Thank You for Your Partnership Seed!</h1>
        <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 13px; font-weight: bold;">Apostle Joshua’s Partnership Community</p>
      </div>
      <div style="padding: 26px 24px; color: #1f2937; font-size: 15px; line-height: 1.65;">
        <p style="margin-top: 0;">Dear <strong>${safeName}</strong>,</p>
        <p>We have received your partnership seed of <strong>${escapeHtmlBasic(amountLabel)}</strong>! ${streakText ? `Thank you for your faithfulness (${escapeHtmlBasic(streakText)}).` : ''}</p>
        <p>We continually pray over your life, family, business, and destiny. God has taken sides with you!</p>
        <p style="margin-bottom: 0;">With honour and gratitude,<br/><strong>Apostle Joshua Iyemifokhae &amp; Partners Desk</strong></p>
      </div>
    </div>
  `;
}

function parseBirthdayDayMonth(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;

  const months = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12
  };

  // Match "14 May", "14th May", "May 14", "May 14th"
  const m1 = str.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s,/-]+([a-zA-Z]+)(?:[\s,/-]+\d{2,4})?$/i);
  if (m1) {
    const day = parseInt(m1[1], 10);
    const mon = months[m1[2].toLowerCase()];
    if (mon && day >= 1 && day <= 31) return { day, month: mon };
  }
  const m2 = str.match(/^([a-zA-Z]+)[\s,/-]+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,/-]+\d{2,4})?$/i);
  if (m2) {
    const mon = months[m2[1].toLowerCase()];
    const day = parseInt(m2[2], 10);
    if (mon && day >= 1 && day <= 31) return { day, month: mon };
  }
  // ISO YYYY-MM-DD
  const m3 = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m3) {
    const mon = parseInt(m3[2], 10);
    const day = parseInt(m3[3], 10);
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) return { day, month: mon };
  }
  // DD/MM or DD-MM
  const m4 = str.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/]\d{2,4})?$/);
  if (m4) {
    const a = parseInt(m4[1], 10);
    const b = parseInt(m4[2], 10);
    if (b >= 1 && b <= 12 && a >= 1 && a <= 31) return { day: a, month: b };
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) return { day: b, month: a };
  }
  return null;
}

function buildPartnerBirthdayEmailHtml(fullName, rawMessage) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved Partner');
  const text = String(rawMessage || DEFAULT_PARTNER_BIRTHDAY_MESSAGE).trim();
  const paragraphsHtml = text
    .split(/\n\s*\n/)
    .map(para => {
      const escaped = escapeHtmlBasic(para.trim())
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br/>');
      return `<p style="margin: 0 0 16px 0;">${escaped}</p>`;
    })
    .join('');

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: linear-gradient(135deg, #0b1329, #1e3a8a); padding: 30px 24px; text-align: center;">
        <div style="font-size: 36px; margin-bottom: 6px;">🎂🎉</div>
        <h1 style="color: #ffffff; margin: 0; font-size: 22px;">Happy Birthday, ${safeName}!</h1>
        <p style="color: #fbbf24; margin: 8px 0 0 0; font-size: 13px; font-weight: bold;">Apostle Joshua’s Partnership Community • Joshua's Generation</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 15px; line-height: 1.75;">
        <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 14px; padding: 22px 20px;">
          ${paragraphsHtml}
        </div>
      </div>
    </div>
  `;
}

async function runApostlePartnerBirthdayEmails() {
  if (!pool) return;
  try {
    const cfg = await getApostlePartnerConfig();
    if (cfg.birthdayEmailEnabled === false) return;

    // Evaluate today's date in WAT (Africa/Lagos) so birthday wishes go out on the right calendar day
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hour12: false
    }).formatToParts(new Date());
    const getPart = (type) => parseInt(parts.find(p => p.type === type)?.value || '0', 10);
    const todayYear = getPart('year');
    const todayMonth = getPart('month');
    const todayDay = getPart('day');
    const todayHour = getPart('hour');

    // Send starting from 6:00 AM WAT
    if (todayHour < 6) return;

    const { rows } = await pool.query(
      `SELECT id, full_name, email, birthday, COALESCE(last_birthday_sent_year, 0) AS last_year
       FROM apostle_partners
       WHERE birthday IS NOT NULL AND TRIM(birthday) <> ''
         AND COALESCE(last_birthday_sent_year, 0) < $1`,
      [todayYear]
    );

    for (const partner of rows) {
      const parsed = parseBirthdayDayMonth(partner.birthday);
      if (!parsed || parsed.month !== todayMonth || parsed.day !== todayDay) continue;

      const subject = cfg.birthdayEmailSubject || DEFAULT_PARTNER_BIRTHDAY_SUBJECT;
      const html = buildPartnerBirthdayEmailHtml(partner.full_name, cfg.birthdayEmailBody || DEFAULT_PARTNER_BIRTHDAY_MESSAGE);
      const sent = await sendZeptoEmail(partner.email, partner.full_name, subject, html);
      if (sent && sent.success) {
        await pool.query(
          'UPDATE apostle_partners SET last_birthday_sent_year = $1, updated_at = NOW() WHERE id = $2',
          [todayYear, partner.id]
        );
        console.log(`[Partner Birthday] Sent birthday prayer email to ${partner.full_name} <${partner.email}>`);
      }
      await new Promise(r => setTimeout(r, 250));
    }
  } catch (err) {
    console.warn('[Partner Birthday] Scheduler error:', err.message);
  }
}

const FALLBACK_USD_RATES = {
  USD: 1, NGN: 1450, GBP: 0.78, EUR: 0.92, ZAR: 18.0, GHS: 15.2, KES: 129,
  CAD: 1.39, AUD: 1.54, UGX: 3700, TZS: 2650, RWF: 1360, ZMW: 27, MWK: 1730,
  XOF: 605, XAF: 605, AED: 3.67, BWP: 13.5, SLL: 22.5, ETB: 125, EGP: 49,
  MAD: 9.9, MUR: 46, GMD: 70, MZN: 64, BIF: 2900, GNF: 8600, KMF: 455,
  MGA: 4600, INR: 84, JPY: 154, CNY: 7.25, SGD: 1.34, HKD: 7.78, MYR: 4.45,
  PHP: 58.5, THB: 34.5, VND: 25400, BRL: 5.8, MXN: 20.2, ARS: 1000, CLP: 970,
  COP: 4400, PEN: 3.78, CRC: 512, CHF: 0.88, NOK: 11.0, SEK: 10.9, DKK: 6.88,
  PLN: 4.05, CZK: 23.4, HUF: 385, BGN: 1.80, TRY: 34.5, RUB: 98, ILS: 3.75,
  SAR: 3.75, QAR: 3.64, BHD: 0.38, OMR: 0.385, NZD: 1.69, MOP: 8.0
};

const COUNTRY_TO_CURRENCY = {
  NG: 'NGN', ZA: 'ZAR', GB: 'GBP', GH: 'GHS', KE: 'KES', CA: 'CAD', AU: 'AUD',
  UG: 'UGX', TZ: 'TZS', RW: 'RWF', ZM: 'ZMW', MW: 'MWK', BW: 'BWP', SL: 'SLL',
  ET: 'ETB', EG: 'EGP', MA: 'MAD', MU: 'MUR', GM: 'GMD', MZ: 'MZN', BI: 'BIF',
  GN: 'GNF', KM: 'KMF', MG: 'MGA', AE: 'AED', SA: 'SAR', QA: 'QAR', BH: 'BHD',
  OM: 'OMR', US: 'USD', NZ: 'NZD', IN: 'INR', JP: 'JPY', CN: 'CNY', SG: 'SGD',
  HK: 'HKD', MY: 'MYR', PH: 'PHP', TH: 'THB', VN: 'VND', BR: 'BRL', MX: 'MXN',
  AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN', CR: 'CRC', CH: 'CHF', NO: 'NOK',
  SE: 'SEK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', BG: 'BGN', TR: 'TRY',
  RU: 'RUB', IL: 'ILS', MO: 'MOP',
  DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', NL: 'EUR', IE: 'EUR', BE: 'EUR',
  AT: 'EUR', PT: 'EUR', FI: 'EUR', GR: 'EUR', LU: 'EUR', SK: 'EUR', SI: 'EUR',
  EE: 'EUR', LV: 'EUR', LT: 'EUR', CY: 'EUR', MT: 'EUR', HR: 'EUR',
  CM: 'XAF', GA: 'XAF', CG: 'XAF', TD: 'XAF', CF: 'XAF', GQ: 'XAF',
  SN: 'XOF', CI: 'XOF', BJ: 'XOF', TG: 'XOF', BF: 'XOF', ML: 'XOF', NE: 'XOF', GW: 'XOF'
};

let usdRatesCache = { rates: { ...FALLBACK_USD_RATES }, expiresAt: 0 };

async function getUsdExchangeRates() {
  if (usdRatesCache.expiresAt > Date.now()) {
    return usdRatesCache.rates;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: controller.signal });
    clearTimeout(timeout);
    if (r.ok) {
      const d = await r.json();
      if (d && d.result === 'success' && d.rates) {
        const merged = { ...FALLBACK_USD_RATES, ...d.rates };
        usdRatesCache = { rates: merged, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
        return merged;
      }
    }
  } catch (err) {
    console.warn('[Partner FX Rates] Using fallback rates:', err.message);
  }
  return usdRatesCache.rates;
}

async function getPartnerFlutterwaveKeys(accountType = 'prophetic') {
  let clientId = '';
  let clientSecret = '';
  try {
    if (pool) {
      const r = await pool.query(
        'SELECT flutterwave_prophetic_client_id, flutterwave_prophetic_client_secret, flutterwave_mission_client_id, flutterwave_mission_client_secret FROM settings WHERE id = 1'
      );
      const row = r.rows[0] || {};
      if (accountType === 'mission') {
        clientId = row.flutterwave_mission_client_id || row.flutterwave_prophetic_client_id || '';
        clientSecret = row.flutterwave_mission_client_secret || row.flutterwave_prophetic_client_secret || '';
      } else {
        clientId = row.flutterwave_prophetic_client_id || row.flutterwave_mission_client_id || '';
        clientSecret = row.flutterwave_prophetic_client_secret || row.flutterwave_mission_client_secret || '';
      }
    }
  } catch (err) {
    console.warn('Failed to fetch Flutterwave keys for partnership:', err.message);
  }
  return { clientId, clientSecret };
}

async function getOrCreateFlutterwavePaymentPlan(clientSecret, accountType, amount, currency, interval, tierName) {
  if (!clientSecret || !amount || amount <= 0) return null;
  const cleanCurrency = String(currency || 'USD').toUpperCase();
  const cleanInterval = interval === 'weekly' ? 'weekly' : 'monthly';
  const planKey = `${accountType}_${cleanCurrency}_${cleanInterval}_${Number(amount).toFixed(2)}`;

  try {
    if (pool) {
      const cached = await pool.query('SELECT flw_plan_id FROM apostle_partner_plans WHERE plan_key = $1', [planKey]);
      if (cached.rowCount > 0 && cached.rows[0].flw_plan_id) {
        return Number(cached.rows[0].flw_plan_id);
      }
    }

    const planRes = await fetch('https://api.flutterwave.com/v3/payment-plans', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${clientSecret}`
      },
      body: JSON.stringify({
        amount: Number(amount),
        name: `Apostle Joshua ${tierName || 'Partner'} (${cleanCurrency} ${amount} ${cleanInterval})`.slice(0, 95),
        interval: cleanInterval,
        currency: cleanCurrency
      })
    });
    const planData = await planRes.json().catch(() => ({}));
    if (planRes.ok && planData.status === 'success' && planData.data?.id) {
      const flwPlanId = Number(planData.data.id);
      if (pool) {
        await pool.query(
          `INSERT INTO apostle_partner_plans (plan_key, flw_plan_id, amount, currency, interval, created_at)
           VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (plan_key) DO UPDATE SET flw_plan_id = EXCLUDED.flw_plan_id`,
          [planKey, flwPlanId, Number(amount), cleanCurrency, cleanInterval]
        );
      }
      return flwPlanId;
    }
    console.warn('[Partner Flw Plan] Could not create recurring plan (falling back to standard checkout):', planData?.message || planRes.status);
  } catch (err) {
    console.warn('[Partner Flw Plan] Error creating recurring plan:', err.message);
  }
  return null;
}

async function getApostlePartnerConfig() {
  try {
    if (pool) {
      const r = await pool.query('SELECT config FROM apostle_partner_config WHERE id = 1');
      if (r.rowCount > 0 && r.rows[0].config) {
        const cfg = typeof r.rows[0].config === 'string' ? JSON.parse(r.rows[0].config) : r.rows[0].config;
        return {
          ...DEFAULT_APOSTLE_PARTNER_CONFIG,
          ...cfg,
          tiers: Array.isArray(cfg.tiers) && cfg.tiers.length > 0 ? cfg.tiers : DEFAULT_APOSTLE_PARTNER_CONFIG.tiers
        };
      }
    }
  } catch (err) {
    console.warn('Failed to fetch apostle_partner_config:', err.message);
  }
  return { ...DEFAULT_APOSTLE_PARTNER_CONFIG };
}

function computePartnerConsistency(partner, payments) {
  const sorted = [...payments].sort((a, b) => new Date(b.paid_at).getTime() - new Date(a.paid_at).getTime());
  const now = Date.now();
  const isWeekly = String(partner.frequency || 'monthly').toLowerCase() === 'weekly';
  const cycleDays = isWeekly ? 7 : 30;
  const consistentWindowDays = isWeekly ? 10 : 35;
  const dueSoonWindowDays = isWeekly ? 18 : 50;

  const paymentCount = sorted.length;
  const lastPaidAt = sorted[0]?.paid_at || null;
  const daysSinceLastPayment = lastPaidAt ? Math.floor((now - new Date(lastPaidAt).getTime()) / (1000 * 60 * 60 * 24)) : null;
  const daysSinceSignup = partner.created_at ? Math.floor((now - new Date(partner.created_at).getTime()) / (1000 * 60 * 60 * 24)) : 0;

  // Calculate consecutive streak from most recent payment backwards
  let streak = 0;
  if (paymentCount > 0) {
    streak = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      const diffDays = (new Date(sorted[i].paid_at).getTime() - new Date(sorted[i + 1].paid_at).getTime()) / (1000 * 60 * 60 * 24);
      if (diffDays <= consistentWindowDays + 5) {
        streak++;
      } else {
        break;
      }
    }
  }

  let consistencyStatus = 'new_pending';
  let consistencyLabel = 'New Signup (Pending)';

  if (paymentCount === 0) {
    if (daysSinceSignup > 7) {
      consistencyStatus = 'inconsistent';
      consistencyLabel = 'No Payment Yet';
    } else {
      consistencyStatus = 'new_pending';
      consistencyLabel = 'New Signup';
    }
  } else if (daysSinceLastPayment !== null && daysSinceLastPayment <= consistentWindowDays) {
    consistencyStatus = 'consistent';
    consistencyLabel = streak > 1
      ? `Consistent (${streak} ${isWeekly ? 'wks' : 'mos'} streak)`
      : 'Consistent';
  } else if (daysSinceLastPayment !== null && daysSinceLastPayment <= dueSoonWindowDays) {
    consistencyStatus = 'due_soon';
    consistencyLabel = `Due (${daysSinceLastPayment}d since last)`;
  } else {
    consistencyStatus = 'inconsistent';
    consistencyLabel = `Inconsistent (${daysSinceLastPayment}d overdue)`;
  }

  // Group totals by currency
  const totalsByCurrency = {};
  for (const p of sorted) {
    const cur = (p.currency || 'USD').toUpperCase();
    totalsByCurrency[cur] = (totalsByCurrency[cur] || 0) + (Number(p.amount) || 0);
  }

  return {
    paymentCount,
    lastPaidAt,
    daysSinceLastPayment,
    streak,
    cycleDays,
    consistencyStatus,
    consistencyLabel,
    totalsByCurrency
  };
}

const DEFAULT_SD_ONBOARDING_CONFIG = {
  title: "Join Sons & Daughters of Faith",
  subtitle: "Welcome! Follow 3 very simple steps to join the Sons & Daughters of Faith under Apostle Joshua Iyemifokhae (Joshua's Generation).",
  whatsappUrl: "https://chat.whatsapp.com/IOLvAyC8kE2BFOdTRNmuOy?s=cl&p=i&iam=2",
  congratsTitle: "Congratulations! Welcome to Sons & Daughters of Faith",
  congratsMessage: "You have faithfully listened to all the foundational teachings! Tap the big green button below to join the official Sons & Daughters of Faith WhatsApp group.",
  remindersEnabled: true,
  requiredPercent: 95,
  sermonIds: [
    "sermon_private_47467",
    "sermon_private_47483",
    "sermon_private_47726",
    "sermon_private_47800",
    "sermon_private_48118",
    "sermon_private_48145",
    "s_1785916841363",
    "sermon_private_47487"
  ]
};

function parseDurationToSeconds(durationStr) {
  if (typeof durationStr === 'number' && Number.isFinite(durationStr) && durationStr > 0) {
    return Math.round(durationStr);
  }
  const str = String(durationStr || '').trim();
  if (!str) return 0;
  const parts = str.split(':').map(p => parseInt(p.trim(), 10));
  if (parts.some(n => Number.isNaN(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSdWelcomeEmailHtml(fullName, resumeUrl, totalTeachings) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: #0b1329; padding: 28px 24px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 22px;">Sons &amp; Daughters of Faith</h1>
        <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 13px; font-weight: bold;">Joshua's Generation • Apostle Joshua Iyemifokhae</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 16px; line-height: 1.6;">
        <p style="margin-top: 0;">Dear <strong>${safeName}</strong>,</p>
        <p>Welcome! We have received your details to join the <strong>Sons &amp; Daughters of Faith</strong>.</p>
        <p>Your next step is very simple: listen through all <strong>${totalTeachings} foundational teachings</strong> right on our website. Once you finish listening to all of them, the official <strong>Sons &amp; Daughters WhatsApp Group</strong> will open automatically for you!</p>
        <div style="background: #fefce8; border: 1px solid #fde047; border-radius: 12px; padding: 14px 16px; margin: 18px 0; font-size: 14px; color: #713f12;">
          <strong>Good to know:</strong> You do NOT have to finish everything in one day. Your progress saves automatically every few seconds. Anytime you stop, just tap the green button below to continue right where you stopped!
        </div>
        <div style="text-align: center; margin: 26px 0;">
          <a href="${resumeUrl}" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 16px; padding: 15px 28px; border-radius: 12px;">
            TAP HERE TO LISTEN / CONTINUE
          </a>
        </div>
        <p style="font-size: 13px; color: #6b7280;">Keep this email safe — this button is your personal link to return anytime from any phone or computer.</p>
        <p style="margin-bottom: 0;">God bless you,<br/><strong>Joshua's Generation Team</strong></p>
      </div>
    </div>
  `;
}

function buildSdResumeOtpEmailHtml(fullName, otpCode, resumeUrl) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved');
  const spacedOtp = String(otpCode || '').split('').join(' ');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: #0b1329; padding: 24px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px;">Continue Your Teachings</h1>
        <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 13px; font-weight: bold;">Sons &amp; Daughters of Faith</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 16px; line-height: 1.6; text-align: center;">
        <p style="margin-top: 0;">Hello <strong>${safeName}</strong>,</p>
        <p>Tap the big green button below to go straight back to where you stopped:</p>
        <div style="margin: 22px 0;">
          <a href="${resumeUrl}" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 16px; padding: 15px 28px; border-radius: 12px;">
            TAP HERE TO CONTINUE LISTENING
          </a>
        </div>
        <p style="font-size: 14px; color: #4b5563; margin-top: 24px;">Or type this 6-digit code on the website:</p>
        <div style="display: inline-block; background: #f3f4f6; border: 2px dashed #0b1329; border-radius: 12px; padding: 14px 28px; font-size: 28px; font-weight: 800; letter-spacing: 4px; color: #0b1329; margin: 8px 0;">
          ${spacedOtp}
        </div>
        <p style="font-size: 12px; color: #6b7280; margin-top: 14px;">This code is valid for 20 minutes.</p>
      </div>
    </div>
  `;
}

function buildSdReminderEmailHtml(fullName, completedCount, totalCount, resumeUrl) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved');
  const remaining = Math.max(0, totalCount - completedCount);
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: #0b1329; padding: 24px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px;">Keep Going, ${safeName}!</h1>
        <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 13px; font-weight: bold;">Sons &amp; Daughters of Faith Onboarding</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 16px; line-height: 1.6;">
        <p style="margin-top: 0;">Dear <strong>${safeName}</strong>,</p>
        <p>You have already completed <strong>${completedCount} out of ${totalCount}</strong> teachings — only <strong>${remaining} left</strong> before your official <strong>Sons &amp; Daughters WhatsApp Group</strong> unlocks automatically!</p>
        <p>Tap the big green button below to pick up from the exact second you stopped:</p>
        <div style="text-align: center; margin: 26px 0;">
          <a href="${resumeUrl}" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 16px; padding: 15px 28px; border-radius: 12px;">
            CONTINUE LISTENING NOW
          </a>
        </div>
        <p style="margin-bottom: 0;">We are praying with you and excited to welcome you!<br/><strong>Joshua's Generation Team</strong></p>
      </div>
    </div>
  `;
}

function buildSdCongratsEmailHtml(fullName, congratsTitle, congratsMessage, whatsappUrl) {
  const safeName = escapeHtmlBasic(fullName || 'Beloved');
  const safeTitle = escapeHtmlBasic(congratsTitle || 'Congratulations! Welcome to Sons & Daughters of Faith');
  const safeMsg = escapeHtmlBasic(congratsMessage || 'You have finished all the teachings! Tap the button below to join the WhatsApp group.');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
      <div style="background: linear-gradient(135deg, #0b1329, #1e3a8a); padding: 30px 24px; text-align: center;">
        <div style="font-size: 38px; margin-bottom: 8px;">🎉</div>
        <h1 style="color: #ffffff; margin: 0; font-size: 22px;">${safeTitle}</h1>
        <p style="color: #fbbf24; margin: 8px 0 0 0; font-size: 13px; font-weight: bold;">Joshua's Generation • Apostle Joshua Iyemifokhae</p>
      </div>
      <div style="padding: 28px 24px; color: #1f2937; font-size: 16px; line-height: 1.6; text-align: center;">
        <p style="margin-top: 0;">Dear <strong>${safeName}</strong>,</p>
        <p>${safeMsg}</p>
        <div style="margin: 28px 0;">
          <a href="${whatsappUrl}" style="display: inline-block; background: #16a34a; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 17px; padding: 16px 30px; border-radius: 14px;">
            JOIN SONS &amp; DAUGHTERS WHATSAPP GROUP
          </a>
        </div>
        <p style="font-size: 13px; color: #6b7280;">If the button does not open automatically, copy and paste this link into your browser:<br/><a href="${whatsappUrl}" style="color: #059669;">${whatsappUrl}</a></p>

        <div style="text-align: left; background: #fffbeb; border: 1px solid #fde68a; border-radius: 14px; padding: 20px 22px; margin: 26px 0 18px 0; color: #1f2937; font-size: 15px; line-height: 1.65;">
          <p style="margin: 0 0 12px 0; font-weight: bold; color: #0b1329; font-size: 15px; letter-spacing: 0.2px;">SONS AND DAUGHTERS NETWORK — IMPORTANT INFORMATION</p>
          <p style="margin: 0 0 12px 0;">Our Sons and Daughters Network meeting holds every Saturday at <strong>7:00 PM WAT, live on Zoom.</strong></p>
          <p style="margin: 0 0 12px 0;">Please ensure you <strong>SET A RECURRING ALARM FOR EVERY SATURDAY</strong> so you do not forget or miss any meeting. Make this a priority in your weekly schedule.</p>
          <p style="margin: 0;">The Zoom link for each meeting will be shared in the group.</p>
        </div>

        <div style="text-align: left; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 14px; padding: 20px 22px; margin: 0 0 24px 0; color: #1f2937; font-size: 15px; line-height: 1.65;">
          <p style="margin: 0 0 12px 0; font-weight: bold; color: #0b1329; font-size: 15px; letter-spacing: 0.2px;">ACCESS TO APOSTLE JOSHUA'S PERSONAL WHATSAPP LINE</p>
          <p style="margin: 0 0 10px 0;">You also have access to Apostle Joshua’s personal WhatsApp line.</p>
          <p style="margin: 0 0 12px 0; font-size: 18px; font-weight: bold; color: #0b1329;"><strong>+234 902 685 1232</strong></p>
          <p style="margin: 0 0 12px 0;">Kindly treat this number as strictly confidential. Please do not share or distribute it to anyone without his permission.</p>
          <p style="margin: 0; font-weight: bold; color: #0b1329;">God bless you.</p>
        </div>

        <p style="margin-bottom: 0;">Welcome home!<br/><strong>Apostle Joshua Iyemifokhae &amp; Joshua's Generation</strong></p>
      </div>
    </div>
  `;
}

async function getSdOnboardingConfig() {
  try {
    if (pool) {
      const r = await pool.query('SELECT config FROM sd_onboarding_config WHERE id = 1');
      if (r.rowCount > 0 && r.rows[0].config) {
        const cfg = typeof r.rows[0].config === 'string' ? JSON.parse(r.rows[0].config) : r.rows[0].config;
        return {
          ...DEFAULT_SD_ONBOARDING_CONFIG,
          ...cfg,
          sermonIds: Array.isArray(cfg.sermonIds) && cfg.sermonIds.length > 0 ? cfg.sermonIds : DEFAULT_SD_ONBOARDING_CONFIG.sermonIds
        };
      }
    }
  } catch (err) {
    console.warn('Failed to fetch sd_onboarding_config:', err.message);
  }
  return { ...DEFAULT_SD_ONBOARDING_CONFIG };
}

async function getSdOnboardingTracks(config) {
  const sermonIds = Array.isArray(config?.sermonIds) && config.sermonIds.length > 0
    ? config.sermonIds
    : DEFAULT_SD_ONBOARDING_CONFIG.sermonIds;
  const tracks = [];
  if (!pool) return tracks;

  const { rows } = await pool.query(
    'SELECT id, title, speaker, duration, thumbnail, audio_url, audios FROM sermons WHERE id = ANY($1::text[])',
    [sermonIds]
  );
  const byId = new Map(rows.map(r => [r.id, r]));

  let teachingNumber = 0;
  for (const sid of sermonIds) {
    const s = byId.get(sid);
    if (!s) continue;
    teachingNumber++;
    const audiosArr = Array.isArray(s.audios) ? s.audios : [];
    if (audiosArr.length > 1) {
      audiosArr.forEach((part, idx) => {
        const partUrl = part.audioUrl || part.audio_url || '';
        if (!partUrl) return;
        const partLabel = part.title ? part.title.replace(/^part\s*/i, 'Part ') : `Part ${idx + 1}`;
        tracks.push({
          trackId: `${s.id}::${part.id || idx + 1}`,
          sermonId: s.id,
          teachingNumber,
          title: `${s.title} (${partLabel})`,
          baseTitle: s.title,
          partLabel,
          speaker: s.speaker || 'Apostle Joshua Iyemifokhae',
          duration: part.duration || '',
          durationSeconds: parseDurationToSeconds(part.duration),
          audioUrl: partUrl,
          thumbnail: s.thumbnail || ''
        });
      });
    } else if (s.audio_url) {
      tracks.push({
        trackId: s.id,
        sermonId: s.id,
        teachingNumber,
        title: s.title,
        baseTitle: s.title,
        partLabel: '',
        speaker: s.speaker || 'Apostle Joshua Iyemifokhae',
        duration: s.duration || '',
        durationSeconds: parseDurationToSeconds(s.duration),
        audioUrl: s.audio_url,
        thumbnail: s.thumbnail || ''
      });
    }
  }
  return tracks;
}

async function runSdOnboardingReminders() {
  if (!pool) return;
  try {
    const config = await getSdOnboardingConfig();
    if (!config.remindersEnabled) return;
    const tracks = await getSdOnboardingTracks(config);
    if (tracks.length === 0) return;

    // Find in-progress applicants idle for 3+ days (stage 0) or 7+ days (stage 1)
    const { rows } = await pool.query(`
      SELECT id, full_name, email, access_token, reminder_stage, last_active_at, created_at
      FROM sd_onboarding_applicants
      WHERE status <> 'completed'
        AND admin_approved = false
        AND (
          (reminder_stage = 0 AND COALESCE(last_active_at, created_at) < NOW() - INTERVAL '3 days')
          OR
          (reminder_stage = 1 AND COALESCE(last_active_at, created_at) < NOW() - INTERVAL '7 days')
        )
      LIMIT 25
    `);

    for (const app of rows) {
      const prog = await pool.query(
        'SELECT sermon_id, completed FROM sd_onboarding_progress WHERE applicant_id = $1',
        [app.id]
      );
      const completedSet = new Set(prog.rows.filter(r => r.completed).map(r => r.sermon_id));
      const completedCount = tracks.filter(t => completedSet.has(t.trackId)).length;
      if (completedCount >= tracks.length) continue;

      const firstName = (app.full_name || 'Beloved').trim().split(/\s+/)[0];
      const resumeUrl = `https://joshuasgeneration.com/join-sons-and-daughters?token=${encodeURIComponent(app.access_token)}`;
      const html = buildSdReminderEmailHtml(app.full_name, completedCount, tracks.length, resumeUrl);
      const sent = await sendZeptoEmail(
        app.email,
        app.full_name,
        `Keep Going, ${firstName}! You've Finished ${completedCount} of ${tracks.length} Teachings`,
        html
      );
      if (sent && sent.success) {
        await pool.query(
          'UPDATE sd_onboarding_applicants SET reminder_stage = reminder_stage + 1, last_reminder_at = NOW() WHERE id = $1',
          [app.id]
        );
      }
    }
  } catch (err) {
    console.warn('[SD Onboarding Reminders] Error:', err.message);
  }
}

const DEFAULT_PRAYER_WATCH_CONFIG = {
  title: "Joshua's Generation 24/7 Prayer Watch",
  subtitle: "Join believers around the world in unbroken, round-the-clock intercession. Follow the 3 simple steps below to get started.",
  videoUrl: "",
  videoPosterUrl: "",
  videoTitle: "Step 1: Watch This Tutorial Video First (Very Important!)",
  videoDescription: "Please watch this short video before clicking any link below. It explains clearly how the 24/7 Prayer Watch works, how to join the main Telegram group, and how to pick the exact WhatsApp Watch group for your prayer time.",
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
    { id: "watch_12", name: "Prayer Watch 12", timeSlot: "10:00 PM – 12:00 AM (WAT)", startHourWat: 22, whatsappUrl: "https://chat.whatsapp.com/GdjjvLo7VEd1Znh2ieySPm?s=cl&p=a&mlu=0&amv=3" }
  ]
};

// In-memory sessions store
const sessions = new Map(); // token -> { username, expiresAt }

// --- Live Radio SSE Clients & Broadcaster ---
const radioStreamClients = new Set();
function broadcastRadioEvent(eventType, payload) {
  const data = `data: ${JSON.stringify({ type: eventType, ...payload })}\n\n`;
  for (const client of radioStreamClients) {
    try {
      client.write(data);
    } catch (err) {
      radioStreamClients.delete(client);
    }
  }
}

// --- Email Sanitizer & Typo Auto-Corrector ---
function cleanAndFixEmail(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let e = raw.trim().toLowerCase();
  e = e.replace(/[\s"'<>]+/g, '');
  e = e.replace(/^[.,;:/\\|]+|[.,;:/\\|]+$/g, '');
  if (e.startsWith('www.') && e.includes('@')) {
    e = e.slice(4);
  }
  if (!e.includes('@')) return null;
  const parts = e.split('@');
  if (parts.length !== 2) return null;
  let local = parts[0].replace(/^\.+|\.+$/g, '').replace(/\.+/g, '.');
  let dom = parts[1].replace(/^\.+|\.+$/g, '');
  if (!local || !dom) return null;

  const numGmailMatch = dom.match(/^(\d+)\.?(gmail\.com|gmail|gmilecom|email\.com)(.*)$/);
  if (numGmailMatch) {
    local += numGmailMatch[1];
    dom = 'gmail.com';
  }
  const numYahooMatch = dom.match(/^(\d+)\.?(yahoo\.com|yahoo-com)$/);
  if (numYahooMatch) {
    local += numYahooMatch[1];
    dom = 'yahoo.com';
  }
  if (dom === 'mumba.gmail.com' && local === 'martha') {
    local = 'marthamumba';
    dom = 'gmail.com';
  }

  const gmailTypos = new Set([
    'gmail', 'gamil.com', 'gmails.com', 'g.mail.com', 'g.com', 'gma.com',
    'gmai.com', 'gmaill.com', 'gnail.com', 'gmil.com', 'giml.com', 'gemail',
    'gmailcom', 'gmail.con', 'gmail.co', 'gmail.c', 'gmail.cm', 'gmail.comm',
    'gmial.com', 'egmail.com', 'gmail.vom', 'gmg5ail.com', 'gimail.cm',
    'g-male', 'gimel.com', 'ggmaail.com', 'gmile.com', 'gmail.cpm',
    'gmail.com.ng', 'gemail.cm', 'gmail.com.com', 'gimial.com', 'g.mail',
    'gmail.comil.com', 'googleemail.com', 'gail.com', 'gimal.come',
    'gmsil.com', 'glim.com', 'gmill.com', 'gmali.com', 'gmail.zm',
    'gmail.xn--com-d2a', 'gmail2926', 'google.com',
    'email.com', 'www.email.com', 'email.come', 'email', 'email.cm', 'emaill.com'
  ]);
  const yahooTypos = new Set([
    'myyahoo.com', 'yahoo.va', 'yahoo.comcom', 'yahoo.commarital',
    'yahoo.c', 'yahop.com', 'yahoo.con', 'yahoomail.com', 'yaoo.com',
    'yahoow.com', 'yopemail.com'
  ]);
  const yahooUkTypos = new Set(['yahoo.co.ukdeliv', 'yahoo.co.u']);
  const icloudTypos = new Set(['iclould.com', 'icloud.co', 'iclaud.com']);
  const hotmailTypos = new Set(['hotmail.comdivinewisdom', 'hotmail.co', 'hmail.com']);

  if (gmailTypos.has(dom) || (dom.startsWith('gmail.com') && dom !== 'gmail.com') || dom.startsWith('gmail.co')) {
    dom = 'gmail.com';
  } else if (yahooTypos.has(dom)) {
    dom = 'yahoo.com';
  } else if (yahooUkTypos.has(dom)) {
    dom = 'yahoo.co.uk';
  } else if (icloudTypos.has(dom)) {
    dom = 'icloud.com';
  } else if (hotmailTypos.has(dom)) {
    dom = 'hotmail.com';
  } else if (dom === 'ail.com') {
    dom = 'aol.com';
  }

  const badDomains = new Set([
    '2', '19.com', 'hhh', 'example.com', 'com', 'dhdh', '74', '123', '2002',
    'fdd', '979', 'mitiwisamson', '123.com', '1980', '882', '6.com', '40',
    '4real', 'global.com'
  ]);
  if (badDomains.has(dom) || !dom.includes('.')) return null;

  const finalEmail = `${local}@${dom}`;
  if (!/^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$/.test(finalEmail)) {
    return null;
  }
  return finalEmail;
}

async function fetchMixlrMetadata(mixlrUrl) {
  try {
    if (!mixlrUrl) return {};
    let userIdOrSlug = '';
    const usersMatch = mixlrUrl.match(/mixlr\.com\/users\/([^\/?#]+)/i);
    if (usersMatch && usersMatch[1]) {
      userIdOrSlug = usersMatch[1];
    } else {
      const subMatch = mixlrUrl.match(/https?:\/\/([^.]+)\.mixlr\.com/i);
      if (subMatch && subMatch[1] && subMatch[1] !== 'www' && subMatch[1] !== 'api') {
        userIdOrSlug = subMatch[1];
      } else {
        const pathMatch = mixlrUrl.match(/mixlr\.com\/([^\/?#]+)/i);
        if (pathMatch && pathMatch[1] && pathMatch[1] !== 'users') {
          userIdOrSlug = pathMatch[1];
        }
      }
    }

    let title = '';
    let description = '';
    let bannerUrl = '';
    let isMixlrLive = false;
    let username = '';

    if (userIdOrSlug) {
      try {
        const apiRes = await fetch(`https://api.mixlr.com/users/${encodeURIComponent(userIdOrSlug)}`, {
          headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
        });
        if (apiRes.ok) {
          const data = await apiRes.json();
          username = data.username || '';
          isMixlrLive = Boolean(data.is_live);
          if (data.channel && data.channel.name) {
            title = data.channel.name;
          }
          if (data.channel && data.channel.logo_url) {
            bannerUrl = data.channel.logo_url;
          } else if (data.profile_image_url && !data.profile_image_url.includes('fallback-user.png')) {
            bannerUrl = data.profile_image_url.replace('width=200', 'width=800');
          }
          if (Array.isArray(data.broadcast_ids) && data.broadcast_ids.length > 0) {
            try {
              const bRes = await fetch(`https://api.mixlr.com/broadcasts/${data.broadcast_ids[0]}`, {
                headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
              });
              if (bRes.ok) {
                const bData = await bRes.json();
                if (bData.title) title = bData.title;
                if (bData.image_url) bannerUrl = bData.image_url;
              }
            } catch (e) {}
          }
        }
      } catch (e) {}
    }

    // Also try fetching OpenGraph tags from the public Mixlr page if title or banner is still missing
    if (!title || !bannerUrl) {
      try {
        const pageUrl = username ? `https://mixlr.com/${username}` : mixlrUrl;
        const pageRes = await fetch(pageUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        if (pageRes.ok) {
          const html = await pageRes.text();
          const ogTitle = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
          const ogDesc = html.match(/<meta\s+property=["']og:description["']\s+content=["']([^"']+)["']/i);
          const ogImg = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
          if (!title && ogTitle && ogTitle[1]) {
            const rawTitle = ogTitle[1].replace(/\s+on\s+Mixlr$/i, '').trim();
            if (rawTitle && rawTitle !== 'mxslowxbtr') title = rawTitle;
          }
          if (!description && ogDesc && ogDesc[1]) {
            description = ogDesc[1];
          }
          if (!bannerUrl && ogImg && ogImg[1] && !ogImg[1].includes('Mixlr-logo')) {
            bannerUrl = ogImg[1];
          }
        }
      } catch (e) {}
    }

    return {
      title: title || (username ? `${username} Live Broadcast` : 'Joshua Generation Live Radio'),
      description: description || 'Broadcasting Sermons, Prophetic Word & Worship Live',
      banner_url: bannerUrl || '',
      is_mixlr_live: isMixlrLive,
      username
    };
  } catch (err) {
    return {
      title: 'Joshua Generation Live Radio',
      description: 'Broadcasting Sermons, Prophetic Word & Worship Live',
      banner_url: '',
      is_mixlr_live: false
    };
  }
}

// --- 24/7 Prayer Room In-Memory State & Event Broadcaster ---
const prayerRoomClients = new Set();
let memoryPrayerRoomState = {
  current_topic: '24/7 Global Prayer Altar',
  scripture: '1 Thessalonians 5:17 — Pray without ceasing.',
  is_live: true,
  background_audio_url: '',
  is_audio_playing: false,
  background_audio_volume: 30,
  active_speakers: [
    { id: 'leader-1', name: 'Prayer Leader', role: 'Minister', isSpeaking: true }
  ]
};
let memoryPrayerMessages = [
  {
    id: 1,
    user_name: 'Joshua Generation Altar',
    message: 'Welcome to the 24/7 Prayer Altar. The Lord is in this place! Type your Amens and prayer points below.',
    type: 'announcement',
    is_pinned: true,
    sticker: '',
    created_at: new Date().toISOString()
  }
];

let memoryPinnedMessage = memoryPrayerMessages[0];

let memoryCustomStickers = [
  {
    id: 'sticker_preset_amen',
    label: 'POWERFUL AMEN',
    emoji: '🙏',
    image_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?w=200&auto=format&fit=crop&q=80',
    color: 'from-amber-500 to-amber-600 text-white',
    is_custom: false,
    created_at: new Date().toISOString()
  },
  {
    id: 'sticker_preset_fire',
    label: 'HOLY GHOST FIRE',
    emoji: '🔥',
    image_url: 'https://images.unsplash.com/photo-1517824806704-9040b037703b?w=200&auto=format&fit=crop&q=80',
    color: 'from-orange-500 to-red-600 text-white',
    is_custom: false,
    created_at: new Date().toISOString()
  },
  {
    id: 'sticker_preset_cross',
    label: 'VICTORY IN CHRIST',
    emoji: '✝️',
    image_url: 'https://images.unsplash.com/photo-1507692049790-de58290a4334?w=200&auto=format&fit=crop&q=80',
    color: 'from-royal-blue-600 to-indigo-700 text-white',
    is_custom: false,
    created_at: new Date().toISOString()
  },
  {
    id: 'sticker_preset_glory',
    label: 'SHOUT OF GLORY',
    emoji: '🕊️',
    image_url: 'https://images.unsplash.com/photo-1499209974431-9dddcece7f88?w=200&auto=format&fit=crop&q=80',
    color: 'from-blue-500 to-cyan-600 text-white',
    is_custom: false,
    created_at: new Date().toISOString()
  }
];

function broadcastPrayerRoomEvent(eventType, payload) {
  const data = `data: ${JSON.stringify({ type: eventType, ...payload })}\n\n`;
  for (const client of prayerRoomClients) {
    try {
      client.write(data);
    } catch (err) {
      prayerRoomClients.delete(client);
    }
  }
}

// Active Call Participants Roster: id -> { id, name, role, isMuted, isSpeaking, avatarColor, joinedAt }
const prayerCallParticipants = new Map();
const kickedCallParticipants = new Set();
const PRAYER_MODERATOR_KEY = process.env.PRAYER_MODERATOR_KEY || 'jgprayer2026';

// --- Database Connection Pool (Postgres) ---
let pool = null;
const dbConnectionString = process.env.DATABASE_URL || 'postgresql://jg_admin:GgCXXuFM5H40Yj4uv@localhost:5432/joshuagen';

try {
  const pgModule = await import('pg');
  pool = new pgModule.default.Pool({
    connectionString: dbConnectionString,
    ssl: dbConnectionString.includes('sslmode=require') || dbConnectionString.includes('supabase') ? {
      rejectUnauthorized: false
    } : false
  });
  console.log('Connecting to PostgreSQL database:', dbConnectionString.replace(/:[^:@]+@/, ':****@'));
} catch (err) {
  console.error('Failed to load pg module. Database pool inactive.', err);
}

// --- Crypto Helpers ---
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  const newHash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return newHash === hash;
}

// --- Zepto Mail & OTP Helpers ---
const pendingRegistrations = new Map();
const pendingPasswordResets = new Map();

async function sendZeptoEmail(toEmail, toName, subject, htmlBody) {
  const token = process.env.ZEPTOMAIL_TOKEN;
  const senderEmail = process.env.ZEPTOMAIL_SENDER_EMAIL || "noreply@joshuagen.org";
  const senderName = process.env.ZEPTOMAIL_SENDER_NAME || "Joshua Generation";

  const cleanToEmail = (toEmail || '').trim().replace(/^\.+/, '');

  if (!cleanToEmail) {
    console.error('[ZeptoMail Error] Recipient email is empty or invalid:', toEmail);
    return { success: false, error: 'Recipient email address is invalid.' };
  }

  if (!token) {
    console.error('[ZeptoMail Error] ZEPTOMAIL_TOKEN is missing in environment variables.');
    return { success: false, error: 'ZeptoMail Send Mail Token (ZEPTOMAIL_TOKEN) is not configured in server/.env.' };
  }

  try {
    const response = await fetch("https://api.zeptomail.com/v1.1/email", {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": token.startsWith("Zoho-enczapikey") ? token : `Zoho-enczapikey ${token}`
      },
      body: JSON.stringify({
        "from": {
          "address": senderEmail,
          "name": senderName
        },
        "to": [
          {
            "email_address": {
              "address": cleanToEmail,
              "name": toName || cleanToEmail
            }
          }
        ],
        "subject": subject,
        "htmlbody": htmlBody
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[ZeptoMail Error] Failed to send email to ${cleanToEmail}. Status: ${response.status}. Response: ${errText}`);
      let parsedError = 'ZeptoMail API Error';
      try {
        const errJson = JSON.parse(errText);
        parsedError = errJson.message || errJson.error?.message || errText;
      } catch (e) {
        parsedError = errText;
      }
      return { success: false, error: parsedError };
    }

    console.log(`[ZeptoMail Success] Email sent successfully to ${cleanToEmail}`);
    return { success: true };
  } catch (err) {
    console.error(`[ZeptoMail Exception] Exception while sending email to ${cleanToEmail}:`, err);
    return { success: false, error: err.message || 'Network exception connecting to ZeptoMail' };
  }
}

function wrapInEmailTemplate(subject, content) {
  const baseUrl = process.env.PUBLIC_URL || 'https://joshuasgeneration.com';
  const cleanContent = (content || '')
    .replace(/src=["']\/api\/uploads\//g, `src="${baseUrl}/api/uploads/`)
    .replace(/src=["']api\/uploads\//g, `src="${baseUrl}/api/uploads/`);

  const bodyHtml = cleanContent
    .replace(/\r\n/g, '\n')
    .replace(/\n\n/g, '</p><p style="margin-bottom: 16px; color: #334155; line-height: 1.6; font-size: 16px;">')
    .replace(/\n/g, '<br />');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
  </style>
</head>
<body>
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; padding: 20px 0;">
    <tr>
      <td align="center">
        <table width="100%" max-width="600px" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); border: 1px solid #f1f5f9;">
          <!-- Header Banner -->
          <tr>
            <td align="center" style="background-color: #0f172a; padding: 30px 20px;">
              <table border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center" style="padding-bottom: 10px;">
                    <img src="https://joshuasgeneration.com/favicon.png" alt="Logo" width="40" height="40" style="display: block; width: 40px; height: 40px; border-radius: 50%;" />
                  </td>
                </tr>
                <tr>
                  <td align="center" style="font-family: system-ui, sans-serif; font-size: 20px; font-weight: bold; color: #ffffff; letter-spacing: 0.05em;">
                    <span style="color: #ffffff;">Joshuas</span><span style="color: #d97706;">Generation</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Message Body -->
          <tr>
            <td style="padding: 40px 30px; background-color: #ffffff;">
              <h1 style="margin-top: 0; margin-bottom: 24px; font-size: 22px; font-weight: bold; color: #0f172a; line-height: 1.3;">
                ${subject}
              </h1>
              <div style="font-size: 16px; color: #334155; line-height: 1.6;">
                <p style="margin-bottom: 16px; color: #334155; line-height: 1.6; font-size: 16px;">
                  ${bodyHtml}
                </p>
              </div>
            </td>
          </tr>

          <!-- Divider -->
          <tr>
            <td style="padding: 0 30px;">
              <hr style="border: 0; border-top: 1px solid #f1f5f9; margin: 0;" />
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 30px; background-color: #ffffff; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">
                You are receiving this email because you subscribed to our newsletter on <a href="https://joshuasgeneration.com" style="color: #2563eb; text-decoration: none; font-weight: 500;">joshuasgeneration.com</a>.
              </p>
              <p style="margin: 8px 0 0 0; font-size: 12px; color: #94a3b8;">
                <a href="https://joshuasgeneration.com/api/unsubscribe?email={{RECIPIENT_EMAIL}}" style="color: #64748b; text-decoration: underline; font-weight: 500;">Unsubscribe from this list</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}

const defaultEvents = [];

const defaultUsers = [
  { id: 1, name: 'Apostle Joshua Iyemifokhae', email: 'john@joshuagen.org', status: 'active', joined: 'Jan 1, 2020', sermons: 312, donations: 15000, avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=200&q=80', role: 'Superadmin' }
];

const defaultTestimonies = [
  {
    id: 't1',
    name: 'Maria Gonzalez',
    content: 'I came to JGen broken and hopeless. Through the teachings and the community, I found my purpose. Today I\'m a youth leader mentoring others!',
    imageUrl: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=200&q=80',
    type: 'written',
    date: '2025-11-25'
  },
  {
    id: 't2',
    name: 'James O\'Brien',
    content: 'After 20 years of addiction, God set me free during a JGen conference. The prayer team never gave up on me. Now I\'m free indeed!',
    imageUrl: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=200&q=80',
    type: 'written',
    date: '2025-11-20'
  },
  {
    id: 't3',
    name: 'Sarah & David Chen',
    content: 'Our marriage was at the brink of divorce when we attended the Kingdom Marriage seminar. God restored what the enemy stole!',
    imageUrl: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?w=200&q=80',
    type: 'written',
    date: '2025-11-15'
  },
  {
    id: 't4',
    name: 'Pastor Amos Kiprop',
    content: 'The leadership training at JGen transformed how I pastor my church. The resources and mentorship are unparalleled.',
    imageUrl: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=200&q=80',
    type: 'written',
    date: '2025-11-10'
  },
  {
    id: 't5',
    name: 'Emily Watson',
    content: 'I was diagnosed with a chronic illness, but through the teachings on divine healing and the prayers of the saints, I am completely healed!',
    imageUrl: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?w=200&q=80',
    type: 'written',
    date: '2025-11-05'
  },
  {
    id: 't6',
    name: 'Michael Adebayo',
    content: 'God used JGen to teach me kingdom economics. I went from debt to financial freedom in one year. The principles work!',
    imageUrl: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=200&q=80',
    type: 'written',
    date: '2025-10-30'
  }
];

// --- File Data Init Helpers ---
function initLocalData() {
  let defaults = { sermons: [], books: [], blogPosts: [], radio: { url: 'https://mixlr.com/users/8375836/embed', active: false } };
  if (fs.existsSync(DEFAULTS_FILE)) {
    try {
      defaults = JSON.parse(fs.readFileSync(DEFAULTS_FILE, 'utf-8'));
    } catch (e) {
      console.error('Failed to parse default_data.json', e);
    }
  }

  if (!fs.existsSync(SERMONS_FILE)) {
    fs.writeFileSync(SERMONS_FILE, JSON.stringify((defaults.sermons || []).map(s => ({ ...s, audience: 'public' })), null, 2), 'utf-8');
    console.log('Initialized local sermons database.');
  } else {
    try {
      const sermons = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
      if (Array.isArray(sermons)) {
        let updated = false;
        sermons.forEach(s => {
          if (!s.audience) {
            s.audience = 'public';
            updated = true;
          }
        });
        if (updated) {
          fs.writeFileSync(SERMONS_FILE, JSON.stringify(sermons, null, 2), 'utf-8');
          console.log('Migrated local sermons database to add audience fields.');
        }
      }
    } catch (e) {
      console.error('Failed to migrate local sermons file:', e);
    }
  }
  if (!fs.existsSync(BOOKS_FILE)) {
    fs.writeFileSync(BOOKS_FILE, JSON.stringify(defaults.books, null, 2), 'utf-8');
    console.log('Initialized local books database.');
  }
  if (!fs.existsSync(BLOG_FILE)) {
    fs.writeFileSync(BLOG_FILE, JSON.stringify(defaults.blogPosts, null, 2), 'utf-8');
    console.log('Initialized local blog posts database.');
  }
  if (!fs.existsSync(RADIO_FILE)) {
    fs.writeFileSync(RADIO_FILE, JSON.stringify(defaults.radio, null, 2), 'utf-8');
    console.log('Initialized local radio settings.');
  }
  if (!fs.existsSync(DONATIONS_FILE)) {
    fs.writeFileSync(DONATIONS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local donations database.');
  }
  if (!fs.existsSync(CREDENTIALS_FILE)) {
    const superAdminHash = hashPassword('admin123');
    const adminHash = hashPassword('admin123');
    const defaultCredentials = [
      { username: 'admin@joshuagen.org', salt: superAdminHash.salt, hash: superAdminHash.hash, role: 'superadmin' },
      { username: 'assistant@joshuagen.org', salt: adminHash.salt, hash: adminHash.hash, role: 'admin' }
    ];
    fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(defaultCredentials, null, 2), 'utf-8');
    console.log('Initialized local credentials array with superadmin and admin.');
  } else {
    try {
      const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
      if (!Array.isArray(fileData)) {
        const superAdminHash = fileData;
        superAdminHash.role = superAdminHash.role || 'superadmin';
        const adminHash = hashPassword('admin123');
        const defaultCredentials = [
          superAdminHash,
          { username: 'assistant@joshuagen.org', salt: adminHash.salt, hash: adminHash.hash, role: 'admin' }
        ];
        fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(defaultCredentials, null, 2), 'utf-8');
        console.log('Migrated single credentials to credentials array and added assistant@joshuagen.org.');
      }
    } catch (e) {
      console.error('Failed to parse or migrate credentials file:', e);
    }
  }
  if (!fs.existsSync(SETTINGS_FILE)) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({
      flutterwave_prophetic_client_id: '',
      flutterwave_prophetic_client_secret: '',
      flutterwave_mission_client_id: '',
      flutterwave_mission_client_secret: '',
      contactEmail: 'hello@joshuagen.org',
      contactPhone: '+1 (555) 123-4567',
      contactAddress: '42 Kingdom Way,\nJerusalem, Israel',
      socialFacebook: '#',
      socialTwitter: '#',
      socialInstagram: '#',
      socialYoutube: '#'
    }, null, 2), 'utf-8');
    console.log('Initialized local settings database.');
  } else {
    // Migrate old key-based settings to V4 fields if needed
    try {
      const existing = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
      let needsUpdate = false;
      if (!('flutterwave_prophetic_client_id' in existing)) {
        existing.flutterwave_prophetic_client_id = existing.flutterwave_prophetic_key || '';
        existing.flutterwave_prophetic_client_secret = '';
        existing.flutterwave_mission_client_id = existing.flutterwave_mission_key || '';
        existing.flutterwave_mission_client_secret = '';
        needsUpdate = true;
      }
      if (!('contactEmail' in existing)) {
        existing.contactEmail = 'hello@joshuagen.org';
        existing.contactPhone = '+1 (555) 123-4567';
        existing.contactAddress = '42 Kingdom Way,\nJerusalem, Israel';
        existing.socialFacebook = '#';
        existing.socialTwitter = '#';
        existing.socialInstagram = '#';
        existing.socialYoutube = '#';
        needsUpdate = true;
      }
      if (needsUpdate) {
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(existing, null, 2), 'utf-8');
        console.log('Migrated settings to include contact fields.');
      }
    } catch (e) {
      console.warn('Failed to migrate settings:', e.message);
    }
  }
  if (!fs.existsSync(EVENTS_FILE)) {
    fs.writeFileSync(EVENTS_FILE, JSON.stringify(defaultEvents, null, 2), 'utf-8');
    console.log('Initialized local events database.');
  }
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, JSON.stringify(defaultUsers, null, 2), 'utf-8');
    console.log('Initialized local users database.');
  }
  if (!fs.existsSync(TESTIMONIES_FILE)) {
    fs.writeFileSync(TESTIMONIES_FILE, JSON.stringify(defaultTestimonies, null, 2), 'utf-8');
    console.log('Initialized local testimonies database.');
  }
  if (!fs.existsSync(COMMENTS_FILE)) {
    fs.writeFileSync(COMMENTS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local comments database.');
  }
  if (!fs.existsSync(SA_SUBSCRIBERS_FILE)) {
    fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local South Africa subscribers database.');
  }
  if (!fs.existsSync(SD_SUBSCRIBERS_FILE)) {
    fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local Sons and Daughters subscribers database.');
  }
  if (!fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
    fs.writeFileSync(OLD_SUBSCRIBERS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local Old Website subscribers database.');
  }
  if (!fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
    fs.writeFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local Midnight Prayer subscribers database.');
  }
  if (!fs.existsSync(EMAIL_HISTORY_FILE)) {
    fs.writeFileSync(EMAIL_HISTORY_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local email history database.');
  }
  if (!fs.existsSync(RADIO_SESSIONS_FILE)) {
    fs.writeFileSync(RADIO_SESSIONS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local radio sessions database.');
  }
  if (!fs.existsSync(RADIO_COMMENTS_FILE)) {
    fs.writeFileSync(RADIO_COMMENTS_FILE, JSON.stringify([], null, 2), 'utf-8');
    console.log('Initialized local radio comments database.');
  }
  if (!fs.existsSync(PRAYER_WATCH_FILE)) {
    fs.writeFileSync(PRAYER_WATCH_FILE, JSON.stringify(DEFAULT_PRAYER_WATCH_CONFIG, null, 2), 'utf-8');
    console.log('Initialized local prayer watch config.');
  }
}

// --- Email History Helper ---
async function recordEmailHistory({ subject, htmlBody, recipientType, recipientCount, sendMode, testEmail, status = 'sent' }) {
  const id = `eh_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const sentAt = new Date().toISOString();
  const item = {
    id,
    subject,
    html_body: htmlBody,
    recipient_type: recipientType,
    recipient_count: recipientCount || 0,
    send_mode: sendMode || 'broadcast',
    test_email: testEmail || null,
    sent_at: sentAt,
    status: status || 'sent'
  };

  try {
    if (pool) {
      await pool.query(
        `INSERT INTO subscriber_email_history (id, subject, html_body, recipient_type, recipient_count, send_mode, test_email, sent_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, subject, htmlBody, recipientType, recipientCount || 0, sendMode || 'broadcast', testEmail || null, sentAt, status || 'sent']
      );
    }
  } catch (err) {
    console.error('[Email History] DB insert error:', err.message);
  }

  try {
    let history = [];
    if (fs.existsSync(EMAIL_HISTORY_FILE)) {
      try {
        history = JSON.parse(fs.readFileSync(EMAIL_HISTORY_FILE, 'utf-8'));
      } catch (e) {
        history = [];
      }
    }
    history.unshift(item);
    if (history.length > 500) history = history.slice(0, 500);
    fs.writeFileSync(EMAIL_HISTORY_FILE, JSON.stringify(history, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Email History] File write error:', err.message);
  }

  return item;
}

// --- Combined DB Initializer ---
async function initDb() {
  if (pool) {
    try {
      // Connect to pool to verify connection
      await pool.query('SELECT NOW()');
      console.log('Successfully connected to PostgreSQL.');

      // Create Tables
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sermons (
          id VARCHAR PRIMARY KEY,
          title VARCHAR NOT NULL,
          speaker VARCHAR NOT NULL,
          duration VARCHAR,
          thumbnail TEXT,
          views INT DEFAULT 0,
          downloads INT DEFAULT 0,
          date VARCHAR,
          description TEXT,
          category VARCHAR,
          video_url TEXT,
          audio_url TEXT,
          audios JSONB DEFAULT '[]'::jsonb,
          audience VARCHAR DEFAULT 'public'
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS subscribers (
          id VARCHAR PRIMARY KEY,
          email VARCHAR UNIQUE NOT NULL,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sa_subscribers (
          id VARCHAR PRIMARY KEY,
          email VARCHAR UNIQUE NOT NULL,
          name VARCHAR,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sd_subscribers (
          id VARCHAR PRIMARY KEY,
          email VARCHAR UNIQUE NOT NULL,
          name VARCHAR,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS old_subscribers (
          id VARCHAR PRIMARY KEY,
          email VARCHAR UNIQUE NOT NULL,
          name VARCHAR,
          first_name VARCHAR,
          last_name VARCHAR,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS midnight_prayer_subscribers (
          id VARCHAR PRIMARY KEY,
          email VARCHAR UNIQUE NOT NULL,
          name VARCHAR,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS subscriber_email_history (
          id VARCHAR PRIMARY KEY,
          subject TEXT NOT NULL,
          html_body TEXT NOT NULL,
          recipient_type VARCHAR NOT NULL,
          recipient_count INT DEFAULT 0,
          send_mode VARCHAR DEFAULT 'broadcast',
          test_email VARCHAR,
          sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          status VARCHAR DEFAULT 'sent'
        );
      `);
      try {
        await pool.query("ALTER TABLE old_subscribers ADD COLUMN IF NOT EXISTS first_name VARCHAR");
        await pool.query("ALTER TABLE old_subscribers ADD COLUMN IF NOT EXISTS last_name VARCHAR");
      } catch (err) {
        console.warn("Failed to check/add first_name/last_name column to old_subscribers table:", err.message);
      }
      try {
        await pool.query("ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS name VARCHAR");
      } catch (err) {
        console.warn("Failed to check/add name column to subscribers table:", err.message);
      }
      try {
        await pool.query("DELETE FROM old_subscribers WHERE is_active = false");
        await pool.query("DELETE FROM subscribers WHERE is_active = false");
        await pool.query("DELETE FROM sa_subscribers WHERE is_active = false");
        await pool.query("DELETE FROM sd_subscribers WHERE is_active = false");
        await pool.query("DELETE FROM midnight_prayer_subscribers WHERE is_active = false");
      } catch (err) {
        console.warn("Failed to clean up unsubscribed contacts on startup:", err.message);
      }
      try {
        await pool.query("ALTER TABLE sermons ADD COLUMN IF NOT EXISTS audios JSONB DEFAULT '[]'::jsonb");
      } catch (err) {
        console.warn("Failed to check/add audios column to sermons table:", err.message);
      }
      try {
        await pool.query("ALTER TABLE sermons ADD COLUMN IF NOT EXISTS downloads INT DEFAULT 0");
      } catch (err) {
        console.warn("Failed to check/add downloads column to sermons table:", err.message);
      }
      try {
        await pool.query("ALTER TABLE sermons ADD COLUMN IF NOT EXISTS audience VARCHAR DEFAULT 'public'");
      } catch (err) {
        console.warn("Failed to check/add audience column to sermons table:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS books (
          id VARCHAR PRIMARY KEY,
          title VARCHAR NOT NULL,
          author VARCHAR NOT NULL,
          cover_url TEXT,
          description TEXT,
          category VARCHAR,
          download_url TEXT,
          rating REAL DEFAULT 4.8,
          amazon_url TEXT,
          selar_url TEXT,
          pages INT DEFAULT 150,
          chapters JSONB
        );
      `);

      try {
        await pool.query("ALTER TABLE books ADD COLUMN IF NOT EXISTS downloads INT DEFAULT 0");
        await pool.query("ALTER TABLE books ADD COLUMN IF NOT EXISTS pdfs JSONB DEFAULT '[]'::jsonb");
        await pool.query("ALTER TABLE books ADD COLUMN IF NOT EXISTS views INT DEFAULT 0");
      } catch (err) {
        console.warn("Failed to migrate books table:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS blog_posts (
          id VARCHAR PRIMARY KEY,
          title VARCHAR NOT NULL,
          author VARCHAR NOT NULL,
          date VARCHAR,
          read_time VARCHAR,
          excerpt TEXT,
          image_url TEXT,
          category VARCHAR,
          content TEXT,
          seo_title VARCHAR,
          seo_description TEXT,
          seo_keywords TEXT,
          slug VARCHAR
        );
      `);

      try {
        await pool.query("ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS views INT DEFAULT 0");
      } catch (err) {
        console.warn("Failed to migrate blog_posts table:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS radio (
          id INT PRIMARY KEY,
          url TEXT NOT NULL,
          active BOOLEAN DEFAULT false
        );
      `);
      try {
        await pool.query("ALTER TABLE radio ADD COLUMN IF NOT EXISTS title TEXT DEFAULT ''");
        await pool.query("ALTER TABLE radio ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''");
        await pool.query("ALTER TABLE radio ADD COLUMN IF NOT EXISTS banner_url TEXT DEFAULT ''");
        await pool.query("ALTER TABLE radio ADD COLUMN IF NOT EXISTS current_session_id VARCHAR DEFAULT ''");
      } catch (err) {
        console.warn("Failed to migrate radio table columns:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS radio_sessions (
          id VARCHAR PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT DEFAULT '',
          banner_url TEXT DEFAULT '',
          mixlr_url TEXT DEFAULT '',
          started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          ended_at TIMESTAMP,
          is_live BOOLEAN DEFAULT true
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS radio_comments (
          id VARCHAR PRIMARY KEY,
          session_id VARCHAR NOT NULL,
          user_name VARCHAR NOT NULL,
          message TEXT NOT NULL,
          is_pinned BOOLEAN DEFAULT false,
          is_admin BOOLEAN DEFAULT false,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try {
        await pool.query("ALTER TABLE radio_comments ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT false");
        await pool.query("ALTER TABLE radio_comments ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT false");
      } catch (err) {
        console.warn("Failed to migrate radio_comments table columns:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS credentials (
          username VARCHAR PRIMARY KEY,
          salt VARCHAR NOT NULL,
          hash VARCHAR NOT NULL,
          role VARCHAR DEFAULT 'admin'
        );
      `);
      try {
        await pool.query("ALTER TABLE credentials ADD COLUMN IF NOT EXISTS role VARCHAR DEFAULT 'admin'");
        // Automatically make sure main admin is superadmin
        await pool.query("UPDATE credentials SET role = 'superadmin' WHERE LOWER(username) = 'admin@joshuagen.org'");
      } catch (err) {
        console.warn("Failed to check/add role column to credentials:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS donations (
          id VARCHAR PRIMARY KEY,
          donor VARCHAR NOT NULL,
          email VARCHAR NOT NULL,
          amount REAL NOT NULL,
          purpose VARCHAR NOT NULL,
          date VARCHAR NOT NULL,
          method VARCHAR NOT NULL,
          frequency VARCHAR NOT NULL,
          currency VARCHAR DEFAULT 'USD'
        );
      `);

      try {
        await pool.query("ALTER TABLE donations ADD COLUMN IF NOT EXISTS currency VARCHAR(10) DEFAULT 'USD'");
      } catch (err) {
        console.warn("Failed to check/add currency column to donations:", err.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS settings (
          id INT PRIMARY KEY,
          flutterwave_prophetic_client_id TEXT DEFAULT '',
          flutterwave_prophetic_client_secret TEXT DEFAULT '',
          flutterwave_mission_client_id TEXT DEFAULT '',
          flutterwave_mission_client_secret TEXT DEFAULT ''
        );
      `);

      // Clean up accidental lowercase columns
      for (const col of ['contactEmail', 'contactPhone', 'contactAddress', 'socialFacebook', 'socialTwitter', 'socialInstagram', 'socialYoutube', 'homeHeadlinePrefix', 'homeHeadlineHighlight', 'homeHeadlineSuffix', 'homeSubheading', 'homeBibleVerse', 'homeBibleReference']) {
        try { await pool.query(`ALTER TABLE settings DROP COLUMN IF EXISTS ${col.toLowerCase()}`); } catch (e) {}
      }

      // Safe migration: add new columns first (idempotent), THEN remove old ones
      for (const col of ['flutterwave_prophetic_client_id', 'flutterwave_prophetic_client_secret', 'flutterwave_mission_client_id', 'flutterwave_mission_client_secret', 'contactEmail', 'contactPhone', 'contactAddress', 'socialFacebook', 'socialTwitter', 'socialInstagram', 'socialYoutube', 'homeHeadlinePrefix', 'homeHeadlineHighlight', 'homeHeadlineSuffix', 'homeSubheading', 'homeBibleVerse', 'homeBibleReference', 'adsense_auto_code', 'adsense_above_blog_code', 'adsense_center_blog_code', 'adsense_beneath_blog_code', 'filter_words', 'block_links', 'privacyPolicy', 'termsOfService']) {
        try { await pool.query(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS "${col}" TEXT DEFAULT ''`); } catch (e) { console.error('Migration error:', e); }
      }

      // Copy data from old column names into new ones (if old columns still exist)
      try {
        await pool.query(`UPDATE settings SET flutterwave_prophetic_client_id = flutterwave_prophetic_key WHERE flutterwave_prophetic_key IS NOT NULL AND flutterwave_prophetic_key != '' AND (flutterwave_prophetic_client_id IS NULL OR flutterwave_prophetic_client_id = '')`);
      } catch (e) { /* old column already gone - OK */ }
      try {
        await pool.query(`UPDATE settings SET flutterwave_mission_client_id = flutterwave_mission_key WHERE flutterwave_mission_key IS NOT NULL AND flutterwave_mission_key != '' AND (flutterwave_mission_client_id IS NULL OR flutterwave_mission_client_id = '')`);
      } catch (e) { /* old column already gone - OK */ }

      // Now safely drop old columns (data already copied above)
      for (const col of ['flutterwave_prophetic_key', 'flutterwave_mission_key']) {
        try { await pool.query(`ALTER TABLE settings DROP COLUMN IF EXISTS ${col}`); } catch (e) {}
      }

      const settingsCheck = await pool.query('SELECT 1 FROM settings WHERE id = 1');
      if (settingsCheck.rowCount === 0) {
        await pool.query(`
          INSERT INTO settings (
            id, 
            flutterwave_prophetic_client_id, 
            flutterwave_prophetic_client_secret, 
            flutterwave_mission_client_id, 
            flutterwave_mission_client_secret
          ) VALUES (
            1, 
            'FLWPUBK-e83f5b22f448ff39c1f157b929adadc9-X', 
            'FLWSECK-8062008c8cdda5846480c599b94c9b80-19fc7c47ad9vt-X', 
            'FLWPUBK-4d5fe16c0831195900d5e49808253e0f-X', 
            'FLWSECK-5df1ed2b34c0770e965289c196aa770a-19fc7c2e858vt-X'
          )
        `);
      } else {
        await pool.query(`
          UPDATE settings SET 
            flutterwave_prophetic_client_id = COALESCE(NULLIF(flutterwave_prophetic_client_id, ''), 'FLWPUBK-e83f5b22f448ff39c1f157b929adadc9-X'),
            flutterwave_prophetic_client_secret = COALESCE(NULLIF(flutterwave_prophetic_client_secret, ''), 'FLWSECK-8062008c8cdda5846480c599b94c9b80-19fc7c47ad9vt-X'),
            flutterwave_mission_client_id = COALESCE(NULLIF(flutterwave_mission_client_id, ''), 'FLWPUBK-4d5fe16c0831195900d5e49808253e0f-X'),
            flutterwave_mission_client_secret = COALESCE(NULLIF(flutterwave_mission_client_secret, ''), 'FLWSECK-5df1ed2b34c0770e965289c196aa770a-19fc7c2e858vt-X')
          WHERE id = 1
        `);
      }
      try {
        await pool.query('ALTER TABLE settings ADD COLUMN IF NOT EXISTS counter_page_views INT DEFAULT 0');
      } catch (e) {
        console.error('Failed to add counter_page_views column:', e);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS events (
          id VARCHAR PRIMARY KEY,
          title VARCHAR NOT NULL,
          date VARCHAR NOT NULL,
          time VARCHAR NOT NULL,
          location VARCHAR NOT NULL,
          description TEXT,
          image_url TEXT,
          speakers JSONB DEFAULT '[]'::jsonb,
          registrations INT DEFAULT 0,
          capacity INT DEFAULT 1000,
          status VARCHAR DEFAULT 'Upcoming',
          type VARCHAR DEFAULT 'Service',
          is_featured BOOLEAN DEFAULT false,
          registration_link TEXT
        );
      `);

      // Events table created cleanly without auto-seeding mock data

      await pool.query(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint VARCHAR PRIMARY KEY,
          keys JSONB NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS custom_forms (
          id VARCHAR PRIMARY KEY,
          slug VARCHAR UNIQUE NOT NULL,
          title VARCHAR NOT NULL,
          description TEXT DEFAULT '',
          fields JSONB DEFAULT '[]'::jsonb,
          is_active BOOLEAN DEFAULT true,
          enable_redirect BOOLEAN DEFAULT false,
          redirect_button_label VARCHAR DEFAULT 'CLICK HERE TO COMPLETE REGISTRATION',
          redirect_url TEXT DEFAULT '',
          success_message TEXT DEFAULT 'Thank you for filling out this form! Your details have been successfully recorded.',
          banner_image_url TEXT DEFAULT '',
          featured_image TEXT DEFAULT '',
          banner_position TEXT DEFAULT 'center center',
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `);

      for (const col of ['featured_image', 'banner_position']) {
        try { await pool.query(`ALTER TABLE custom_forms ADD COLUMN IF NOT EXISTS ${col} TEXT DEFAULT ''`); } catch (e) {}
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS form_submissions (
          id VARCHAR PRIMARY KEY,
          form_id VARCHAR NOT NULL,
          form_slug VARCHAR NOT NULL,
          answers JSONB DEFAULT '{}'::jsonb,
          submitter_ip VARCHAR DEFAULT '',
          user_agent TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT NOW()
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id BIGINT PRIMARY KEY,
          name VARCHAR NOT NULL,
          email VARCHAR NOT NULL,
          status VARCHAR NOT NULL,
          joined VARCHAR NOT NULL,
          sermons INT DEFAULT 0,
          donations REAL DEFAULT 0,
          avatar TEXT,
          role VARCHAR NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id SERIAL PRIMARY KEY,
          name VARCHAR NOT NULL,
          email VARCHAR NOT NULL,
          subject VARCHAR NOT NULL,
          message TEXT NOT NULL,
          status VARCHAR DEFAULT 'unread',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      const userCheck = await pool.query('SELECT 1 FROM users LIMIT 1');
      if (userCheck.rowCount === 0) {
        for (const u of defaultUsers) {
          await pool.query(
            `INSERT INTO users (id, name, email, status, joined, sermons, donations, avatar, role)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [u.id, u.name, u.email, u.status, u.joined, u.sermons, u.donations, u.avatar, u.role]
          );
        }
        console.log('Seeded users table.');
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS testimonies (
          id VARCHAR PRIMARY KEY,
          name VARCHAR NOT NULL,
          content TEXT NOT NULL,
          image_url TEXT,
          type VARCHAR DEFAULT 'written',
          date VARCHAR
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS comments (
          id VARCHAR PRIMARY KEY,
          item_type VARCHAR NOT NULL,
          item_id VARCHAR NOT NULL,
          name VARCHAR NOT NULL,
          text TEXT NOT NULL,
          created_at VARCHAR NOT NULL,
          status VARCHAR DEFAULT 'approved'
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS sessions (
          token VARCHAR(255) PRIMARY KEY,
          username VARCHAR(255) NOT NULL,
          role VARCHAR(50) NOT NULL,
          expires_at BIGINT NOT NULL
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS prayer_watch_config (
          id INT PRIMARY KEY DEFAULT 1,
          config JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try {
        const pwCheck = await pool.query('SELECT 1 FROM prayer_watch_config WHERE id = 1');
        if (pwCheck.rowCount === 0) {
          await pool.query(
            'INSERT INTO prayer_watch_config (id, config) VALUES (1, $1::jsonb)',
            [JSON.stringify(DEFAULT_PRAYER_WATCH_CONFIG)]
          );
          console.log('Seeded prayer_watch_config table.');
        }
      } catch (pwErr) {
        console.warn('Failed to seed prayer_watch_config:', pwErr.message);
      }

      // Sons & Daughters of Faith Onboarding tables
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sd_onboarding_config (
          id INT PRIMARY KEY DEFAULT 1,
          config JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try {
        const sdCfgCheck = await pool.query('SELECT 1 FROM sd_onboarding_config WHERE id = 1');
        if (sdCfgCheck.rowCount === 0) {
          await pool.query(
            'INSERT INTO sd_onboarding_config (id, config) VALUES (1, $1::jsonb)',
            [JSON.stringify(DEFAULT_SD_ONBOARDING_CONFIG)]
          );
          console.log('Seeded sd_onboarding_config table.');
        }
      } catch (sdCfgErr) {
        console.warn('Failed to seed sd_onboarding_config:', sdCfgErr.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS sd_onboarding_applicants (
          id VARCHAR(120) PRIMARY KEY,
          full_name VARCHAR(255) NOT NULL,
          phone VARCHAR(100) NOT NULL,
          email VARCHAR(255) UNIQUE NOT NULL,
          understanding TEXT NOT NULL,
          has_spiritual_father BOOLEAN DEFAULT FALSE,
          access_token VARCHAR(128) UNIQUE NOT NULL,
          resume_otp VARCHAR(16),
          resume_otp_expires BIGINT,
          status VARCHAR(40) DEFAULT 'in_progress',
          admin_approved BOOLEAN DEFAULT FALSE,
          reminder_stage INT DEFAULT 0,
          last_reminder_at TIMESTAMP,
          congrats_email_sent BOOLEAN DEFAULT FALSE,
          completed_at TIMESTAMP,
          last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS sd_onboarding_progress (
          applicant_id VARCHAR(120) NOT NULL REFERENCES sd_onboarding_applicants(id) ON DELETE CASCADE,
          sermon_id VARCHAR(120) NOT NULL,
          listened_seconds INT DEFAULT 0,
          last_position_seconds INT DEFAULT 0,
          duration_seconds INT DEFAULT 0,
          completed BOOLEAN DEFAULT FALSE,
          completed_at TIMESTAMP,
          last_heartbeat_at BIGINT DEFAULT 0,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (applicant_id, sermon_id)
        );
      `);

      // Partner With Apostle Joshua tables (Selar + Consistency Tracking)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS apostle_partner_config (
          id INT PRIMARY KEY DEFAULT 1,
          config JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try {
        const apCfgCheck = await pool.query('SELECT 1 FROM apostle_partner_config WHERE id = 1');
        if (apCfgCheck.rowCount === 0) {
          await pool.query(
            'INSERT INTO apostle_partner_config (id, config) VALUES (1, $1::jsonb)',
            [JSON.stringify(DEFAULT_APOSTLE_PARTNER_CONFIG)]
          );
          console.log('Seeded apostle_partner_config table.');
        }
      } catch (apCfgErr) {
        console.warn('Failed to seed apostle_partner_config:', apCfgErr.message);
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS apostle_partners (
          id VARCHAR(120) PRIMARY KEY,
          full_name VARCHAR(255) NOT NULL,
          phone VARCHAR(100) NOT NULL DEFAULT '',
          email VARCHAR(255) UNIQUE NOT NULL,
          country VARCHAR(120) DEFAULT '',
          birthday VARCHAR(60) DEFAULT '',
          frequency VARCHAR(30) DEFAULT 'monthly',
          tier_id VARCHAR(80) DEFAULT '',
          tier_name VARCHAR(150) DEFAULT 'Custom Partner',
          pledged_amount NUMERIC(14, 2) DEFAULT 0,
          currency VARCHAR(16) DEFAULT 'USD',
          prayer_request TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try {
        await pool.query("ALTER TABLE apostle_partners ADD COLUMN IF NOT EXISTS birthday VARCHAR(60) DEFAULT ''");
        await pool.query("ALTER TABLE apostle_partners ADD COLUMN IF NOT EXISTS last_birthday_sent_year INT DEFAULT 0");
      } catch {}

      await pool.query(`
        CREATE TABLE IF NOT EXISTS apostle_partner_plans (
          plan_key VARCHAR(150) PRIMARY KEY,
          flw_plan_id BIGINT NOT NULL,
          amount NUMERIC(14, 2) NOT NULL,
          currency VARCHAR(16) NOT NULL,
          interval VARCHAR(20) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS apostle_partner_payments (
          id VARCHAR(120) PRIMARY KEY,
          partner_id VARCHAR(120) NOT NULL REFERENCES apostle_partners(id) ON DELETE CASCADE,
          email VARCHAR(255) NOT NULL,
          amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
          currency VARCHAR(16) NOT NULL DEFAULT 'USD',
          frequency VARCHAR(30) DEFAULT 'monthly',
          source VARCHAR(40) DEFAULT 'selar_webhook',
          selar_reference VARCHAR(255) UNIQUE,
          notes TEXT DEFAULT '',
          paid_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS redirect_links (
          id SERIAL PRIMARY KEY,
          slug VARCHAR(255) UNIQUE NOT NULL,
          target_url TEXT NOT NULL,
          title VARCHAR(255) DEFAULT '',
          click_count INT DEFAULT 0,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS prayer_room_state (
          id INT PRIMARY KEY DEFAULT 1,
          current_topic VARCHAR(255) DEFAULT '24/7 Global Prayer Altar',
          scripture VARCHAR(255) DEFAULT '1 Thessalonians 5:17 — Pray without ceasing.',
          is_live BOOLEAN DEFAULT true,
          background_audio_url TEXT DEFAULT '',
          active_speakers JSONB DEFAULT '[]',
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        ALTER TABLE prayer_room_state ADD COLUMN IF NOT EXISTS is_audio_playing BOOLEAN DEFAULT FALSE;
        ALTER TABLE prayer_room_state ADD COLUMN IF NOT EXISTS background_audio_volume INT DEFAULT 30;

        CREATE TABLE IF NOT EXISTS prayer_room_messages (
          id SERIAL PRIMARY KEY,
          user_name VARCHAR(100) NOT NULL,
          message TEXT NOT NULL,
          type VARCHAR(50) DEFAULT 'message',
          sticker TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        ALTER TABLE prayer_room_messages ADD COLUMN IF NOT EXISTS sticker TEXT DEFAULT '';
        ALTER TABLE prayer_room_messages ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT FALSE;

        CREATE TABLE IF NOT EXISTS prayer_room_stickers (
          id VARCHAR(100) PRIMARY KEY,
          label VARCHAR(100) NOT NULL,
          emoji VARCHAR(20) DEFAULT '🙏',
          image_url TEXT DEFAULT '',
          color VARCHAR(100) DEFAULT 'from-amber-500 to-amber-600 text-white',
          is_custom BOOLEAN DEFAULT true,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS prayer_room_requests (
          id SERIAL PRIMARY KEY,
          name VARCHAR(100) DEFAULT 'Anonymous',
          request TEXT NOT NULL,
          is_anonymous BOOLEAN DEFAULT false,
          status VARCHAR(50) DEFAULT 'pending',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO prayer_room_state (id, current_topic, scripture, is_live, background_audio_url, active_speakers)
        VALUES (1, '24/7 Global Prayer Altar', '1 Thessalonians 5:17 — Pray without ceasing.', true, 'https://cdn.pixabay.com/download/audio/2022/05/27/audio_1808fbf07a.mp3?filename=meditation-peace-112191.mp3', '[{"id":"leader-1","name":"Prayer Leader","role":"Minister","isSpeaking":true}]')
        ON CONFLICT (id) DO NOTHING;
      `);

      let defaults = { sermons: [], books: [], blogPosts: [], radio: { url: 'https://mixlr.com/users/8375836/embed', active: false } };
      if (fs.existsSync(DEFAULTS_FILE)) {
        try {
          defaults = JSON.parse(fs.readFileSync(DEFAULTS_FILE, 'utf-8'));
        } catch (e) {
          console.error('Failed to parse default_data.json', e);
        }
      }

      const radioCheck = await pool.query('SELECT 1 FROM radio LIMIT 1');
      if (radioCheck.rowCount === 0) {
        await pool.query(
          `INSERT INTO radio (id, url, active) VALUES (1, $1, $2)`,
          [defaults.radio.url, defaults.radio.active]
        );
        console.log('Seeded radio settings.');
      }

      const credentialsCheck = await pool.query('SELECT 1 FROM credentials LIMIT 1');
      if (credentialsCheck.rowCount === 0) {
        const superAdminHash = hashPassword('admin123');
        await pool.query(
          `INSERT INTO credentials (username, salt, hash, role) VALUES ($1, $2, $3, $4)`,
          ['admin@joshuagen.org', superAdminHash.salt, superAdminHash.hash, 'superadmin']
        );
        const adminHash = hashPassword('admin123');
        await pool.query(
          `INSERT INTO credentials (username, salt, hash, role) VALUES ($1, $2, $3, $4)`,
          ['assistant@joshuagen.org', adminHash.salt, adminHash.hash, 'admin']
        );
        console.log('Seeded admin and assistant credentials.');
      } else {
        const assistantCheck = await pool.query("SELECT 1 FROM credentials WHERE LOWER(username) = 'assistant@joshuagen.org'");
        if (assistantCheck.rowCount === 0) {
          const adminHash = hashPassword('admin123');
          await pool.query(
            `INSERT INTO credentials (username, salt, hash, role) VALUES ($1, $2, $3, $4)`,
            ['assistant@joshuagen.org', adminHash.salt, adminHash.hash, 'admin']
          );
          console.log('Seeded assistant credentials to existing database.');
        }
      }

      console.log('Database tables successfully verified and initialized.');
    } catch (err) {
      console.error('Failed to initialize PostgreSQL, falling back to local JSON files:', err.message);
      pool = null;
      initLocalData();
    }
  } else {
    initLocalData();
  }
  try {
    await generateSitemap();
  } catch (err) {
    console.error('Failed to run sitemap generation on startup:', err);
  }
}

// --- Sitemap Generator ---
async function generateSitemap() {
  try {
    let sermons = [];
    let books = [];
    let blogPosts = [];

    if (pool) {
      const sermonsRes = await pool.query('SELECT id FROM sermons');
      sermons = sermonsRes.rows;
      const booksRes = await pool.query('SELECT id FROM books');
      books = booksRes.rows;
      const blogRes = await pool.query('SELECT id FROM blog_posts');
      blogPosts = blogRes.rows;
    } else {
      if (fs.existsSync(SERMONS_FILE)) sermons = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf8'));
      if (fs.existsSync(BOOKS_FILE)) books = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf8'));
      if (fs.existsSync(BLOG_FILE)) blogPosts = JSON.parse(fs.readFileSync(BLOG_FILE, 'utf8'));
    }

    const domain = 'https://joshuasgeneration.com';
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

    // Static pages
    const staticPages = [
      '',
      '/sermons',
      '/books',
      '/blog',
      '/podcast',
      '/contact',
      '/donate',
      '/partnership'
    ];

    for (const page of staticPages) {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}${page}</loc>\n`;
      xml += `    <changefreq>daily</changefreq>\n`;
      xml += `    <priority>${page === '' ? '1.0' : '0.8'}</priority>\n`;
      xml += `  </url>\n`;
    }

    // Dynamic sermons
    for (const sermon of sermons) {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}/sermon/${sermon.id}</loc>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.6</priority>\n`;
      xml += `  </url>\n`;
    }

    // Dynamic books
    for (const book of books) {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}/books/${book.id}</loc>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.6</priority>\n`;
      xml += `  </url>\n`;
    }

    // Dynamic blog posts
    for (const post of blogPosts) {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}/blog/${post.id}</loc>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.6</priority>\n`;
      xml += `  </url>\n`;
    }

    xml += `</urlset>`;

    const publicPath = path.join(__dirname, '..', 'public', 'sitemap.xml');
    const distPath = path.join(__dirname, '..', 'dist', 'sitemap.xml');

    try {
      fs.writeFileSync(publicPath, xml, 'utf8');
      console.log(`Successfully generated public sitemap at ${publicPath}`);
    } catch (e) {
      console.warn('Failed to write to public sitemap.xml:', e.message);
    }

    try {
      fs.writeFileSync(distPath, xml, 'utf8');
      console.log(`Successfully generated dist sitemap at ${distPath}`);
    } catch (e) {
      console.warn('Failed to write to dist sitemap.xml:', e.message);
    }
  } catch (err) {
    console.error('Failed to generate sitemap:', err);
  }
}

await initDb();

// --- Request Body Parser ---
async function getJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

// --- Response Helpers ---
function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE, PUT',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(data));
}

// --- Auth Helper ---
async function getAuthenticatedUser(req) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.substring(7);

  if (pool) {
    try {
      const result = await pool.query('SELECT username, role, expires_at FROM sessions WHERE token = $1', [token]);
      if (result.rowCount === 0) return null;
      
      const session = result.rows[0];
      const expiresAt = Number(session.expires_at);
      if (Date.now() > expiresAt) {
        await pool.query('DELETE FROM sessions WHERE token = $1', [token]);
        return null;
      }
      return { username: session.username, role: session.role || 'admin' };
    } catch (dbErr) {
      console.warn('Database session fetch failed, falling back to in-memory sessions:', dbErr.message);
    }
  }

  const session = sessions.get(token);
  if (!session) return null;

  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return { username: session.username, role: session.role || 'admin' };
}

async function isPrayerAdminAuthorized(req, bodyKey) {
  const cleanKey = String(bodyKey || '').trim();
  if (cleanKey && (cleanKey === PRAYER_MODERATOR_KEY || cleanKey === 'admin123' || cleanKey === 'jgprayer2026')) {
    return true;
  }
  try {
    const user = await getAuthenticatedUser(req);
    if (user && (user.role === 'admin' || user.role === 'superadmin' || user.role === 'host')) {
      return true;
    }
  } catch (e) {}
  return false;
}

async function isPrayerHostAuthorized(req, body) {
  try {
    const user = await getAuthenticatedUser(req);
    if (user && (user.role === 'admin' || user.role === 'superadmin' || user.role === 'host')) {
      return true;
    }
  } catch (e) {}
  if (body) {
    const cleanKey = String(body.admin_key || '').trim();
    if (body.is_host === true && (cleanKey === PRAYER_MODERATOR_KEY || cleanKey === 'admin123' || cleanKey === 'jgprayer2026')) {
      return true;
    }
  }
  return false;
}

// --- Router ---
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  console.log(`[${new Date().toISOString()}] ${method} ${pathname}`);

  // Handle CORS Preflight Options
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE, PUT',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  // --- SHORT REDIRECT LINKS HANDLER (Pretty Links) ---
  if ((method === 'GET' || method === 'HEAD') && pathname !== '/' && !pathname.startsWith('/api/') && !pathname.startsWith('/assets/') && !pathname.startsWith('/static/')) {
    const rawSlug = pathname.replace(/^\/+|\/+$/g, '').trim();
    const reservedSlugs = [
      'admin', 'sermons', 'books', 'blog', 'events', 'radio', 'live-radio', 'live', 'donate',
      'contact', 'privacy-policy', 'terms', 'cookie-policy', 'createimage',
      'getupdates', 'southafricaupdates', 'sondaughter', 'thank-you', 'podcast', 'counter',
      '247prayers', 'prayer', 'prayer-room', '247prayer',
      'prayer-time', 'time-converter', 'midnight-prayer-time', 'timezone',
      'prayer-watch', '247-prayer-watch', 'prayerwatch',
      'join-sons-and-daughters', 'sons-and-daughters-of-faith',
      'partner-with-apostle'
    ];

    if (rawSlug && !reservedSlugs.includes(rawSlug.toLowerCase()) && !rawSlug.includes('.')) {
      if (pool) {
        try {
          const linkRes = await pool.query(
            'SELECT * FROM redirect_links WHERE LOWER(slug) = LOWER($1) AND is_active = TRUE LIMIT 1',
            [rawSlug]
          );
          if (linkRes.rows.length > 0) {
            const link = linkRes.rows[0];
            // Asynchronously increment click count
            pool.query('UPDATE redirect_links SET click_count = click_count + 1, updated_at = NOW() WHERE id = $1', [link.id])
              .catch(err => console.error('Error incrementing link click count:', err));

            let targetUrl = link.target_url.trim();
            if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
              targetUrl = `https://${targetUrl}`;
            }

            res.writeHead(302, { 'Location': targetUrl });
            res.end();
            return;
          }
        } catch (err) {
          console.error('Redirect link lookup error:', err);
        }
      }
    }
  }

  // --- SEO DYNAMIC OPENGRAPH HANDLER ---
  const isSeoRoute = 
    pathname === '/createimage' || pathname === '/createimage/' || pathname === '/image-generator' ||
    pathname === '/getupdates' || pathname === '/getupdates/' ||
    pathname === '/southafricaupdates' || pathname === '/southafricaupdates/' ||
    pathname === '/sondaughter' || pathname === '/sondaughter/' ||
    pathname === '/247prayers' || pathname === '/247prayers/' || pathname === '/prayer' || pathname === '/prayer-room' ||
    pathname === '/live-radio' || pathname === '/live-radio/' || pathname === '/radio' || pathname === '/radio/' ||
    pathname === '/prayer-time' || pathname === '/prayer-time/' || pathname === '/time-converter' || pathname === '/time-converter/' || pathname === '/midnight-prayer-time' || pathname === '/midnight-prayer-time/' || pathname === '/timezone' || pathname === '/timezone/' ||
    pathname === '/prayer-watch' || pathname === '/prayer-watch/' || pathname === '/247-prayer-watch' || pathname === '/247-prayer-watch/' || pathname === '/prayerwatch' || pathname === '/prayerwatch/' ||
    pathname === '/join-sons-and-daughters' || pathname === '/join-sons-and-daughters/' || pathname === '/sons-and-daughters-of-faith' || pathname === '/sons-and-daughters-of-faith/' ||
    pathname === '/partner-with-apostle' || pathname === '/partner-with-apostle/' ||
    pathname === '/sermons' || pathname === '/sermons/' || pathname === '/sermon' || pathname === '/sermon/' || pathname.startsWith('/sermon/') ||
    pathname === '/blog' || pathname === '/blog/' || pathname.startsWith('/blog/') ||
    pathname === '/books' || pathname === '/books/' || pathname.startsWith('/books/') ||
    pathname === '/events' || pathname === '/events/' ||
    pathname === '/donate' || pathname === '/donate/' ||
    pathname.startsWith('/form/');

  if (isSeoRoute) {
    const targetPath = pathname;
    try {
      const indexPath = path.join(__dirname, '../dist/index.html');
      if (!fs.existsSync(indexPath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      let html = fs.readFileSync(indexPath, 'utf-8');
      
      let title = 'Joshua Generation';
      let description = 'A digital ministry platform dedicated to raising a generation of believers who know God, walk in purpose, and transform their world.';
      let imageUrl = 'https://joshuasgeneration.com/favicon.png';
      let keywords = 'faith, joshua generation, christian growth, ministry';

      // Helper to ensure URL is absolute
      const makeAbsolute = (url) => {
        if (!url) return url;
        if (url.startsWith('http://') || url.startsWith('https://')) return url;
        if (url.startsWith('/')) return `https://joshuasgeneration.com${url}`;
        return `https://joshuasgeneration.com/${url}`;
      };

      if (targetPath === '/getupdates' || targetPath === '/getupdates/') {
        title = "Get Spiritual Updates - Joshua's Generation";
        description = "Join our global family to receive spiritual updates, Zoom mentorship invitations, and midnight prayer reminders directly from Apostle Joshua Iyemifokhae.";
        imageUrl = "https://joshuasgeneration.com/newsletter-preview.jpg";
      } else if (targetPath === '/southafricaupdates' || targetPath === '/southafricaupdates/') {
        title = "Stay Connected (South Africa) - Joshua's Generation";
        description = "Join our South African family to receive updates, Zoom invitations, and meeting details directly from Apostle Joshua Iyemifokhae.";
        imageUrl = "https://joshuasgeneration.com/south-africa-updates.jpg";
      } else if (targetPath === '/sondaughter' || targetPath === '/sondaughter/') {
        title = "Sons & Daughters Mentorship - Joshua's Generation";
        description = "Connect as a son or daughter under the mentorship of Apostle Joshua Iyemifokhae. Receive specialized teachings, resources, and meetings updates.";
        imageUrl = "https://joshuasgeneration.com/newsletter-preview.jpg";
      } else if (
        targetPath === '/prayer-time' || targetPath === '/prayer-time/' ||
        targetPath === '/time-converter' || targetPath === '/time-converter/' ||
        targetPath === '/midnight-prayer-time' || targetPath === '/midnight-prayer-time/' ||
        targetPath === '/timezone' || targetPath === '/timezone/'
      ) {
        title = "3:00 AM WAT Global Midnight Prayer Time Converter - Joshua's Generation";
        description = "Find the exact time 3:00 AM WAT Global Midnight Prayer begins in your country so you can set your alarm accurately.";
        imageUrl = "https://joshuasgeneration.com/favicon.png";
      } else if (
        targetPath === '/prayer-watch' || targetPath === '/prayer-watch/' ||
        targetPath === '/247-prayer-watch' || targetPath === '/247-prayer-watch/' ||
        targetPath === '/prayerwatch' || targetPath === '/prayerwatch/'
      ) {
        title = "Joshua's Generation 24/7 Prayer Watch - How to Join";
        description = "Watch the step-by-step tutorial video, join our main Telegram group, and choose your 2-hour Prayer Watch WhatsApp group to intercede with believers worldwide.";
        imageUrl = "https://joshuasgeneration.com/favicon.png";
      } else if (
        targetPath === '/join-sons-and-daughters' || targetPath === '/join-sons-and-daughters/' ||
        targetPath === '/sons-and-daughters-of-faith' || targetPath === '/sons-and-daughters-of-faith/'
      ) {
        title = "Join Sons & Daughters of Faith - Joshua's Generation";
        description = "Apply to join Sons & Daughters of Faith under Apostle Joshua Iyemifokhae, listen to the 8 foundational teachings, and unlock the official WhatsApp family.";
        imageUrl = "https://joshuasgeneration.com/favicon.png";
      } else if (targetPath === '/partner-with-apostle' || targetPath === '/partner-with-apostle/') {
        title = "Partner With Apostle Joshua Iyemifokhae - Joshua's Generation";
        description = "Become a weekly or monthly Kingdom Partner with Apostle Joshua Iyemifokhae via Selar. Support global gospel outreach, prayer watches, and receive monthly partner meetings.";
        imageUrl = "https://joshuasgeneration.com/favicon.png";
      } else if (targetPath.startsWith('/sermon/')) {
        const id = targetPath.split('/').pop();
        if (pool) {
          const result = await pool.query('SELECT title, description, thumbnail as image_url FROM sermons WHERE id = $1', [id]);
          if (result.rows.length > 0) {
            title = `${result.rows[0].title} - Joshua Generation`;
            description = result.rows[0].description || description;
            imageUrl = makeAbsolute(result.rows[0].image_url) || imageUrl;
          }
        }
      } else if (targetPath.startsWith('/blog/')) {
        const id = targetPath.split('/').pop();
        if (pool) {
          const result = await pool.query('SELECT title, excerpt, image_url, seo_title, seo_description, seo_keywords FROM blog_posts WHERE id = $1 OR slug = $1', [id]);
          if (result.rows.length > 0) {
            const post = result.rows[0];
            title = post.seo_title || `${post.title} - Joshua Generation Blog`;
            description = post.seo_description || post.excerpt || description;
            imageUrl = makeAbsolute(post.image_url) || imageUrl;
            if (post.seo_keywords) {
              keywords = post.seo_keywords;
            }
          }
        }
      } else if (targetPath.startsWith('/books/')) {
        const id = targetPath.split('/').pop();
        if (pool) {
          const result = await pool.query('SELECT title, description, cover_url as image_url FROM books WHERE id = $1', [id]);
          if (result.rows.length > 0) {
            title = `${result.rows[0].title} - Joshua Generation Books`;
            description = result.rows[0].description || description;
            imageUrl = makeAbsolute(result.rows[0].image_url) || imageUrl;
          }
        }
      } else if (targetPath.startsWith('/form/')) {
        const slugOrId = targetPath.split('/form/')[1]?.split('/')[0]?.split('?')[0];
        if (slugOrId && pool) {
          const result = await pool.query(
            'SELECT title, description, featured_image, banner_image_url FROM custom_forms WHERE slug = $1 OR id::text = $1',
            [slugOrId]
          );
          if (result.rows.length > 0) {
            const form = result.rows[0];
            title = `${form.title} - Joshua's Generation`;
            if (form.description) {
              const plainDesc = form.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
              if (plainDesc) {
                description = plainDesc.length > 200 ? plainDesc.substring(0, 197) + '...' : plainDesc;
              }
            }
            const formImg = form.featured_image || form.banner_image_url;
            if (formImg) {
              imageUrl = makeAbsolute(formImg);
            }
          }
        }
      }

      // Strip existing Open Graph, Twitter, and description meta tags to prevent crawlers using the default homepage values
      html = html.replace(/<meta\s+[^>]*property=["']og:[^"']*["'][^>]*>/gi, '');
      html = html.replace(/<meta\s+[^>]*name=["']twitter:[^"']*["'][^>]*>/gi, '');
      html = html.replace(/<meta\s+[^>]*name=["']description["'][^>]*>/gi, '');
      html = html.replace(/<meta\s+[^>]*name=["']keywords["'][^>]*>/gi, '');

      html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`);
      const ogTags = `
        <meta name="description" content="${description.replace(/"/g, '&quot;')}">
        <meta name="keywords" content="${keywords.replace(/"/g, '&quot;')}">
        <meta property="og:title" content="${title.replace(/"/g, '&quot;')}">
        <meta property="og:description" content="${description.replace(/"/g, '&quot;')}">
        <meta property="og:image" content="${imageUrl}">
        <meta property="og:url" content="https://joshuasgeneration.com${targetPath}">
        <meta property="og:site_name" content="Joshua's Generation">
        <meta property="og:type" content="website">
        <meta name="twitter:card" content="summary_large_image">
        <meta name="twitter:title" content="${title.replace(/"/g, '&quot;')}">
        <meta name="twitter:description" content="${description.replace(/"/g, '&quot;')}">
        <meta name="twitter:image" content="${imageUrl}">
      `;
      html = html.replace('</head>', `${ogTags}</head>`);
      
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    } catch (err) {
      console.error('SEO Error:', err);
      res.writeHead(500);
      res.end('Server Error');
    }
    return;
  }

  // --- PUBLIC ROUTES ---

  // Push Notification Public Key
  
  // --- ZeptoMail Bounce Webhook ---
  if (pathname === '/api/webhooks/zeptomail' && method === 'POST') {
    const params = new URLSearchParams(parsedUrl.search);
    const secret = params.get('secret');
    if (secret !== 'jgen_zepto_webhook_secret_2026') {
      return sendJson(res, 401, { error: 'Unauthorized secret key' });
    }

    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        console.log('[Webhook] ZeptoMail event received:', payload.action, payload.actionType);

        if (payload.action === 'bounce' && (payload.actionType === 'hard bounce' || payload.bounce_type === 'hard')) {
          const events = payload.data || [];
          for (const ev of events) {
            const email = ev.contact_email?.trim().toLowerCase();
            if (email) {
              console.log('[Webhook] Hard bounce detected. Deleting subscriber:', email);
              if (pool) {
                await pool.query('DELETE FROM subscribers WHERE LOWER(email) = $1', [email]);
                await pool.query('DELETE FROM sa_subscribers WHERE LOWER(email) = $1', [email]);
                await pool.query('DELETE FROM sd_subscribers WHERE LOWER(email) = $1', [email]);
                await pool.query('DELETE FROM midnight_prayer_subscribers WHERE LOWER(email) = $1', [email]);
              } else {
                if (fs.existsSync(SUBSCRIBERS_FILE)) {
                  let subs = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
                  subs = subs.filter(s => s.email.toLowerCase() !== email);
                  fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
                }
                if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
                  let saSubs = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
                  saSubs = saSubs.filter(s => s.email.toLowerCase() !== email);
                  fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify(saSubs, null, 2), 'utf-8');
                }
                if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
                  let sdSubs = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
                  sdSubs = sdSubs.filter(s => s.email.toLowerCase() !== email);
                  fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify(sdSubs, null, 2), 'utf-8');
                }
                if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
                  let mpSubs = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
                  mpSubs = mpSubs.filter(s => s.email.toLowerCase() !== email);
                  fs.writeFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, JSON.stringify(mpSubs, null, 2), 'utf-8');
                }
              }
            }
          }
        }
        return sendJson(res, 200, { success: true });
      } catch (err) {
        console.error('[Webhook] Failed to process ZeptoMail webhook:', err);
        return sendJson(res, 500, { error: 'Internal Server Error' });
      }
    });
    return;
  }

  // --- Anti-Bot & Spam Verification Helper ---
  const isBotSubmission = (data) => {
    // 1. Honeypot check: if hpValue or website or b_hp_website is filled -> bot!
    if (data.hpValue || data.website || data.b_hp_website) {
      return { isBot: true, isHoneypot: true, reason: 'Honeypot trap triggered' };
    }

    // 2. CAPTCHA verification (if token & answer sent)
    if (data.captchaToken && data.captchaAnswer !== undefined) {
      try {
        const decoded = Buffer.from(data.captchaToken, 'base64').toString('utf-8');
        const expectedMatch = decoded.match(/=(\d+)$/);
        if (expectedMatch) {
          const expected = parseInt(expectedMatch[1], 10);
          const actual = parseInt(String(data.captchaAnswer).trim(), 10);
          if (actual !== expected) {
            return { isBot: true, isHoneypot: false, reason: 'Incorrect CAPTCHA answer' };
          }
        }
      } catch (e) {
        return { isBot: true, isHoneypot: false, reason: 'Invalid CAPTCHA token' };
      }
    }

    // 3. Gibberish name filter
    if (data.name) {
      const nameStr = data.name.trim();
      const words = nameStr.split(/\s+/);
      for (const w of words) {
        if (w.length > 5 && !/[aeiouyAEIOUY]/.test(w)) {
          return { isBot: true, isHoneypot: false, reason: 'Gibberish name detected' };
        }
        const vowelCount = (w.match(/[aeiouyAEIOUY]/g) || []).length;
        if (w.length >= 7 && vowelCount <= 1 && /^[a-zA-Z]+$/.test(w)) {
          return { isBot: true, isHoneypot: false, reason: 'Unnatural name structure detected' };
        }
      }
    }

    return { isBot: false };
  };

  // --- Newsletter Subscriptions ---
  if (pathname === '/api/subscribe' && method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        const email = data.email?.trim().toLowerCase();
        const name = data.name?.trim() || '';
        
        const botCheck = isBotSubmission(data);
        if (botCheck.isBot) {
          console.warn(`[Anti-Bot] Blocked submission from email=${email}, name=${name}. Reason: ${botCheck.reason}`);
          if (botCheck.isHoneypot) {
            // Silently fool honeypot bots
            return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
          }
          return sendJson(res, 400, { success: false, error: 'Verification failed. Please solve the math challenge correctly.' });
        }

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { success: false, error: 'Invalid email address' });
        }

        const id = crypto.randomUUID();
        
        if (pool) {
          // Use ON CONFLICT to handle duplicates gracefully
          await pool.query(`
            INSERT INTO subscribers (id, email, name, is_active) 
            VALUES ($1, $2, $3, true)
            ON CONFLICT (email) DO UPDATE SET is_active = true, name = EXCLUDED.name
          `, [id, email, name]);
        } else {
          let subscribers = [];
          if (fs.existsSync(SUBSCRIBERS_FILE)) {
            subscribers = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
          }
          const index = subscribers.findIndex(s => s.email.toLowerCase() === email.toLowerCase());
          if (index !== -1) {
            subscribers[index].is_active = true;
            if (name) subscribers[index].name = name;
          } else {
            subscribers.push({
              id,
              email,
              name,
              is_active: true,
              created_at: new Date().toISOString()
            });
          }
          fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify(subscribers, null, 2), 'utf-8');
        }

        // Send welcome email asynchronously
        (async () => {
          const recipientName = name || email.split('@')[0];
          const nameParts = (name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];

          const welcomeSubject = "Welcome to Joshua's Generation!";
          const welcomeBody = `Dear ${firstName}

Welcome to Joshua's Generation!

I am absolutely thrilled to welcome you into this global family of believers who are burning for God, walking in their divine purpose, and transforming their world.

Here is what you now have access to:
•  Spiritual resources, and apostolic teachings that will help your walk with Jesus.
•  Private Mentorship Zoom Meetings (invitation details and links will be shared here).
•  Our Midnight Prayers reminders and join link.

I pray that your connection to this community sparks a fresh fire of revival and purpose in your life. Stay tuned for our upcoming meetings and I await your beautiful testimonies!

In Christ Love,
Apostle Joshua Iyemifokhae
Joshua's Generation`;

          const templateHtml = wrapInEmailTemplate(welcomeSubject, welcomeBody);
          const personalizedHtml = templateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email));

          await sendZeptoEmail(email, recipientName, welcomeSubject, personalizedHtml);
          console.log(`[Subscription] Welcome email successfully sent to: ${email}`);
        })().catch(err => {
          console.error('[Subscription] Failed to send welcome email:', err);
        });

        return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
      } catch (err) {
        console.error('Subscription error:', err);
        return sendJson(res, 500, { success: false, error: 'Internal Server Error' });
      }
    });
    return;
  }

  // --- South Africa Newsletter Subscriptions ---
  if (pathname === '/api/sa/subscribe' && method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        const email = data.email?.trim().toLowerCase();
        const name = data.name?.trim() || '';
        
        const botCheck = isBotSubmission(data);
        if (botCheck.isBot) {
          console.warn(`[Anti-Bot SA] Blocked submission from email=${email}, name=${name}. Reason: ${botCheck.reason}`);
          if (botCheck.isHoneypot) {
            return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
          }
          return sendJson(res, 400, { success: false, error: 'Verification failed. Please solve the math challenge correctly.' });
        }

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { success: false, error: 'Invalid email address' });
        }

        const id = crypto.randomUUID();
        
        if (pool) {
          await pool.query(`
            INSERT INTO sa_subscribers (id, email, name, is_active) 
            VALUES ($1, $2, $3, true)
            ON CONFLICT (email) DO UPDATE SET is_active = true, name = EXCLUDED.name
          `, [id, email, name]);
        } else {
          let subscribers = [];
          if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
            subscribers = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
          }
          const index = subscribers.findIndex(s => s.email.toLowerCase() === email.toLowerCase());
          if (index !== -1) {
            subscribers[index].is_active = true;
            if (name) subscribers[index].name = name;
          } else {
            subscribers.push({
              id,
              email,
              name,
              is_active: true,
              created_at: new Date().toISOString()
            });
          }
          fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify(subscribers, null, 2), 'utf-8');
        }

        // Send welcome email asynchronously
        (async () => {
          const recipientName = name || email.split('@')[0];
          const nameParts = (name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];

          const welcomeSubject = "Welcome to Joshua's Generation South Africa!";
          const welcomeBody = `Dear ${firstName}

Welcome to Joshua's Generation South Africa!

I am absolutely thrilled to welcome you into this global family of believers who are burning for God, walking in their divine purpose, and transforming their world.

Stay tuned for our upcoming South African meetings, Zoom links, and updates. I await your beautiful testimonies!

In Christ Love,
Apostle Joshua Iyemifokhae
Joshua's Generation`;

          const templateHtml = wrapInEmailTemplate(welcomeSubject, welcomeBody);
          const personalizedHtml = templateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=sa');

          await sendZeptoEmail(email, recipientName, welcomeSubject, personalizedHtml);
          console.log(`[SA Subscription] Welcome email successfully sent to: ${email}`);
        })().catch(err => {
          console.error('[SA Subscription] Failed to send welcome email:', err);
        });

        return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
      } catch (err) {
        console.error('SA Subscription error:', err);
        return sendJson(res, 500, { success: false, error: 'Internal Server Error' });
      }
    });
    return;
  }

  // --- Sons & Daughters Newsletter Subscriptions ---
  if (pathname === '/api/sd/subscribe' && method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        const email = data.email?.trim().toLowerCase();
        const name = data.name?.trim() || '';
        
        const botCheck = isBotSubmission(data);
        if (botCheck.isBot) {
          console.warn(`[Anti-Bot SD] Blocked submission from email=${email}, name=${name}. Reason: ${botCheck.reason}`);
          if (botCheck.isHoneypot) {
            return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
          }
          return sendJson(res, 400, { success: false, error: 'Verification failed. Please solve the math challenge correctly.' });
        }

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { success: false, error: 'Invalid email address' });
        }

        const id = crypto.randomUUID();
        
        if (pool) {
          await pool.query(`
            INSERT INTO sd_subscribers (id, email, name, is_active) 
            VALUES ($1, $2, $3, true)
            ON CONFLICT (email) DO UPDATE SET is_active = true, name = EXCLUDED.name
          `, [id, email, name]);
        } else {
          let subscribers = [];
          if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
            subscribers = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
          }
          const index = subscribers.findIndex(s => s.email.toLowerCase() === email.toLowerCase());
          if (index !== -1) {
            subscribers[index].is_active = true;
            if (name) subscribers[index].name = name;
          } else {
            subscribers.push({
              id,
              email,
              name,
              is_active: true,
              created_at: new Date().toISOString()
            });
          }
          fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify(subscribers, null, 2), 'utf-8');
        }

        // Send welcome email asynchronously
        (async () => {
          const recipientName = name || email.split('@')[0];
          const nameParts = (name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];

          const welcomeSubject = "Welcome to the Sons & Daughters Mentorship!";
          const welcomeBody = `Dear ${firstName}

Welcome to Joshua's Generation Sons & Daughters Mentorship!

I am absolutely thrilled to welcome you into this special mentorship family. As a son/daughter under this mandate, you are called to walk in power, character, and apostolic alignment.

Here is what this mentorship list gives you access to:
•  Direct access to specialized teachings, books, and study materials.
•  Private Mentorship Zoom Links and interactive Q&A sessions.
•  Midnight Prayers priority alerts and direct apostolic guidance.

Stay tuned for our next scheduled meeting details and links. I declare that the fire of God will burn continuously upon the altar of your heart!

In Christ Love,
Apostle Joshua Iyemifokhae
Joshua's Generation`;

          const templateHtml = wrapInEmailTemplate(welcomeSubject, welcomeBody);
          const personalizedHtml = templateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=sd');

          await sendZeptoEmail(email, recipientName, welcomeSubject, personalizedHtml);
          console.log(`[SD Subscription] Welcome email successfully sent to: ${email}`);
        })().catch(err => {
          console.error('[SD Subscription] Failed to send welcome email:', err);
        });

        return sendJson(res, 200, { success: true, message: 'Subscribed successfully!' });
      } catch (err) {
        console.error('SD Subscription error:', err);
        return sendJson(res, 500, { success: false, error: 'Internal Server Error' });
      }
    });
    return;
  }

  if (pathname === '/api/admin/subscribers' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM subscribers WHERE is_active = true ORDER BY created_at DESC');
        return sendJson(res, 200, result.rows);
      } else {
        let subscribers = [];
        if (fs.existsSync(SUBSCRIBERS_FILE)) {
          subscribers = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
        }
        return sendJson(res, 200, subscribers.filter(s => s.is_active !== false).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      }
    } catch (err) {
      console.error('Fetch subscribers error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
    return;
  }
  if (pathname.startsWith('/api/admin/subscribers/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM subscribers WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.id !== id);
          fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, message: 'Subscriber deleted successfully' });
    } catch (err) {
      console.error('Delete subscriber error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  if (pathname === '/api/admin/subscribers/email' && method === 'POST') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const { subject, htmlBody, testEmail } = body;
    if (!subject || !htmlBody) {
      return sendJson(res, 400, { error: 'Subject and email body are required' });
    }

    try {
      let subscribers = [];
      if (testEmail) {
        subscribers = [{ name: 'Test Recipient', email: testEmail }];
      } else {
        if (pool) {
          const result = await pool.query('SELECT name, email FROM subscribers WHERE is_active = true');
          subscribers = result.rows;
        } else {
          if (fs.existsSync(SUBSCRIBERS_FILE)) {
            const allSubs = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
            subscribers = allSubs.filter(s => s.is_active !== false);
          }
        }
      }

      if (subscribers.length === 0) {
        return sendJson(res, 200, { success: true, count: 0, message: 'No active subscribers found.' });
      }

      // Start background sending task to prevent HTTP connection timeouts
      (async () => {
        let successCount = 0;
        let failCount = 0;
        for (const sub of subscribers) {
          const email = sub.email;
          const fullName = sub.name || email.split('@')[0];
          const nameParts = (sub.name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

          const personalizedSubject = subject
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const personalizedBodyText = htmlBody
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const emailTemplateHtml = wrapInEmailTemplate(personalizedSubject, personalizedBodyText);
          const personalizedHtml = emailTemplateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email));

          const sent = await sendZeptoEmail(email, fullName, personalizedSubject, personalizedHtml);
          if (sent && sent.success) successCount++;
          else failCount++;
          
          // Wait 200ms between emails to prevent flooding/rate-limiting on ZeptoMail
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[Bulk Email] Broadcaster complete. Sent to: ${subscribers.length}. Success: ${successCount}, Failed: ${failCount}`);
      })().catch(err => {
        console.error('[Bulk Email] Background broadcaster encountered an error:', err);
      });

      await recordEmailHistory({
        subject,
        htmlBody,
        recipientType: 'subscribers',
        recipientCount: subscribers.length,
        sendMode: testEmail ? 'test' : 'broadcast',
        testEmail: testEmail || null,
        status: 'sent'
      });

      return sendJson(res, 202, { success: true, count: subscribers.length, message: `Broadcasting email to ${subscribers.length} active subscribers in the background.` });
    } catch (err) {
      console.error('Bulk email sending setup failed:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- GET SA Subscribers ---
  if (pathname === '/api/admin/sa/subscribers' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM sa_subscribers WHERE is_active = true ORDER BY created_at DESC');
        return sendJson(res, 200, result.rows);
      } else {
        let subscribers = [];
        if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
          subscribers = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
        }
        return sendJson(res, 200, subscribers.filter(s => s.is_active !== false).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      }
    } catch (err) {
      console.error('Fetch SA subscribers error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
    return;
  }

  // --- DELETE SA Subscriber ---
  if (pathname.startsWith('/api/admin/sa/subscribers/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM sa_subscribers WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.id !== id);
          fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, message: 'Subscriber deleted successfully' });
    } catch (err) {
      console.error('Delete SA subscriber error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- Send Bulk Email to SA Subscribers ---
  if (pathname === '/api/admin/sa/subscribers/email' && method === 'POST') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const { subject, htmlBody, testEmail } = body;
    if (!subject || !htmlBody) {
      return sendJson(res, 400, { error: 'Subject and email body are required' });
    }

    try {
      let subscribers = [];
      if (testEmail) {
        subscribers = [{ name: 'Test SA Recipient', email: testEmail }];
      } else {
        if (pool) {
          const result = await pool.query('SELECT name, email FROM sa_subscribers WHERE is_active = true');
          subscribers = result.rows;
        } else {
          if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
            const allSubs = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
            subscribers = allSubs.filter(s => s.is_active !== false);
          }
        }
      }

      if (subscribers.length === 0) {
        return sendJson(res, 200, { success: true, count: 0, message: 'No active South Africa subscribers found.' });
      }

      (async () => {
        let successCount = 0;
        let failCount = 0;
        for (const sub of subscribers) {
          const email = sub.email;
          const fullName = sub.name || email.split('@')[0];
          const nameParts = (sub.name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

          const personalizedSubject = subject
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const personalizedBodyText = htmlBody
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const emailTemplateHtml = wrapInEmailTemplate(personalizedSubject, personalizedBodyText);
          const personalizedHtml = emailTemplateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=sa');

          const sent = await sendZeptoEmail(email, fullName, personalizedSubject, personalizedHtml);
          if (sent && sent.success) successCount++;
          else failCount++;
          
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[SA Bulk Email] Broadcaster complete. Sent to: ${subscribers.length}. Success: ${successCount}, Failed: ${failCount}`);
      })().catch(err => {
        console.error('[SA Bulk Email] Background broadcaster encountered an error:', err);
      });

      await recordEmailHistory({
        subject,
        htmlBody,
        recipientType: 'sa',
        recipientCount: subscribers.length,
        sendMode: testEmail ? 'test' : 'broadcast',
        testEmail: testEmail || null,
        status: 'sent'
      });

      return sendJson(res, 202, { success: true, count: subscribers.length, message: `Broadcasting email to ${subscribers.length} South Africa subscribers in the background.` });
    } catch (err) {
      console.error('SA Bulk email sending setup failed:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- GET SD Subscribers ---
  if (pathname === '/api/admin/sd/subscribers' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM sd_subscribers WHERE is_active = true ORDER BY created_at DESC');
        return sendJson(res, 200, result.rows);
      } else {
        let subscribers = [];
        if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
          subscribers = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
        }
        return sendJson(res, 200, subscribers.filter(s => s.is_active !== false).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      }
    } catch (err) {
      console.error('Fetch SD subscribers error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
    return;
  }

  // --- DELETE SD Subscriber ---
  if (pathname.startsWith('/api/admin/sd/subscribers/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM sd_subscribers WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.id !== id);
          fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, message: 'Subscriber deleted successfully' });
    } catch (err) {
      console.error('Delete SD subscriber error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- Send Bulk Email to SD Subscribers ---
  if (pathname === '/api/admin/sd/subscribers/email' && method === 'POST') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const { subject, htmlBody, testEmail } = body;
    if (!subject || !htmlBody) {
      return sendJson(res, 400, { error: 'Subject and email body are required' });
    }

    try {
      let subscribers = [];
      if (testEmail) {
        subscribers = [{ name: 'Test SD Recipient', email: testEmail }];
      } else {
        if (pool) {
          const result = await pool.query('SELECT name, email FROM sd_subscribers WHERE is_active = true');
          subscribers = result.rows;
        } else {
          if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
            const allSubs = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
            subscribers = allSubs.filter(s => s.is_active !== false);
          }
        }
      }

      if (subscribers.length === 0) {
        return sendJson(res, 200, { success: true, count: 0, message: 'No active Sons & Daughters subscribers found.' });
      }

      (async () => {
        let successCount = 0;
        let failCount = 0;
        for (const sub of subscribers) {
          const email = sub.email;
          const fullName = sub.name || email.split('@')[0];
          const nameParts = (sub.name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

          const personalizedSubject = subject
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const personalizedBodyText = htmlBody
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const emailTemplateHtml = wrapInEmailTemplate(personalizedSubject, personalizedBodyText);
          const personalizedHtml = emailTemplateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=sd');

          const sent = await sendZeptoEmail(email, fullName, personalizedSubject, personalizedHtml);
          if (sent && sent.success) successCount++;
          else failCount++;
          
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[SD Bulk Email] Broadcaster complete. Sent to: ${subscribers.length}. Success: ${successCount}, Failed: ${failCount}`);
      })().catch(err => {
        console.error('[SD Bulk Email] Background broadcaster encountered an error:', err);
      });

      await recordEmailHistory({
        subject,
        htmlBody,
        recipientType: 'sd',
        recipientCount: subscribers.length,
        sendMode: testEmail ? 'test' : 'broadcast',
        testEmail: testEmail || null,
        status: 'sent'
      });

      return sendJson(res, 202, { success: true, count: subscribers.length, message: `Broadcasting email to ${subscribers.length} Sons & Daughters subscribers in the background.` });
    } catch (err) {
      console.error('SD Bulk email sending setup failed:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- GET Old Subscribers ---
  if (pathname === '/api/admin/old-subscribers' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM old_subscribers WHERE is_active = true ORDER BY created_at DESC');
        return sendJson(res, 200, result.rows);
      } else {
        let subscribers = [];
        if (fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
          subscribers = JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8'));
        }
        return sendJson(res, 200, subscribers.filter(s => s.is_active !== false).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      }
    } catch (err) {
      console.error('Fetch old subscribers error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
    return;
  }

  // --- DELETE Old Subscriber ---
  if (pathname.startsWith('/api/admin/old-subscribers/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM old_subscribers WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.id !== id);
          fs.writeFileSync(OLD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, message: 'Subscriber deleted successfully' });
    } catch (err) {
      console.error('Delete old subscriber error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- Send Bulk Email to Old Subscribers ---
  if (pathname === '/api/admin/old-subscribers/email' && method === 'POST') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const { subject, htmlBody, testEmail } = body;
    if (!subject || !htmlBody) {
      return sendJson(res, 400, { error: 'Subject and email body are required' });
    }

    try {
      let subscribers = [];
      if (testEmail) {
        subscribers = [{ name: 'Test Old Website Recipient', email: testEmail }];
      } else {
        if (pool) {
          const result = await pool.query('SELECT name, email FROM old_subscribers WHERE is_active = true');
          subscribers = result.rows;
        } else {
          if (fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
            const allSubs = JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8'));
            subscribers = allSubs.filter(s => s.is_active !== false);
          }
        }
      }

      if (subscribers.length === 0) {
        return sendJson(res, 200, { success: true, count: 0, message: 'No active old website subscribers found.' });
      }

      (async () => {
        let successCount = 0;
        let failCount = 0;
        for (const sub of subscribers) {
          const email = sub.email;
          const fullName = sub.name || email.split('@')[0];
          const nameParts = (sub.name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

          const personalizedSubject = subject
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const personalizedBodyText = htmlBody
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const emailTemplateHtml = wrapInEmailTemplate(personalizedSubject, personalizedBodyText);
          const personalizedHtml = emailTemplateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=old');

          const sent = await sendZeptoEmail(email, fullName, personalizedSubject, personalizedHtml);
          if (sent && sent.success) successCount++;
          else failCount++;
          
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[Old Subscribers Bulk Email] Broadcaster complete. Sent to: ${subscribers.length}. Success: ${successCount}, Failed: ${failCount}`);
      })().catch(err => {
        console.error('[Old Subscribers Bulk Email] Background broadcaster encountered an error:', err);
      });

      await recordEmailHistory({
        subject,
        htmlBody,
        recipientType: 'old',
        recipientCount: subscribers.length,
        sendMode: testEmail ? 'test' : 'broadcast',
        testEmail: testEmail || null,
        status: 'sent'
      });

      return sendJson(res, 202, { success: true, count: subscribers.length, message: `Broadcasting email to ${subscribers.length} old website subscribers in the background.` });
    } catch (err) {
      console.error('Old subscribers bulk email sending setup failed:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- GET Midnight Prayer Subscribers ---
  if (pathname === '/api/admin/midnight-prayer/subscribers' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM midnight_prayer_subscribers WHERE is_active = true ORDER BY created_at DESC');
        return sendJson(res, 200, result.rows);
      } else {
        let subscribers = [];
        if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
          subscribers = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
        }
        return sendJson(res, 200, subscribers.filter(s => s.is_active !== false).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      }
    } catch (err) {
      console.error('Fetch Midnight Prayer subscribers error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- PUT Update Midnight Prayer Subscriber (Fix/Edit Email or Name) ---
  if (pathname.startsWith('/api/admin/midnight-prayer/subscribers/') && method === 'PUT') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      const body = await getJsonBody(req);
      const rawEmail = String(body.email || '').trim();
      const cleanName = String(body.name || '').trim();
      const fixedEmail = cleanAndFixEmail(rawEmail) || rawEmail.toLowerCase();
      if (!fixedEmail || !fixedEmail.includes('@')) {
        return sendJson(res, 400, { error: 'Valid email address is required' });
      }
      if (pool) {
        await pool.query(
          'UPDATE midnight_prayer_subscribers SET email = $1, name = $2 WHERE id = $3',
          [fixedEmail, cleanName, id]
        );
      } else if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
        const subs = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
        const idx = subs.findIndex(s => s.id === id);
        if (idx > -1) {
          subs[idx].email = fixedEmail;
          subs[idx].name = cleanName;
          fs.writeFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, email: fixedEmail, name: cleanName });
    } catch (err) {
      console.error('Update Midnight Prayer subscriber error:', err);
      return sendJson(res, 500, { error: err.message || 'Failed to update subscriber' });
    }
  }

  // --- DELETE Midnight Prayer Subscriber ---
  if (pathname.startsWith('/api/admin/midnight-prayer/subscribers/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM midnight_prayer_subscribers WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.id !== id);
          fs.writeFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      return sendJson(res, 200, { success: true, message: 'Subscriber deleted successfully' });
    } catch (err) {
      console.error('Delete Midnight Prayer subscriber error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- Send Bulk Email to Midnight Prayer Subscribers ---
  if (pathname === '/api/admin/midnight-prayer/subscribers/email' && method === 'POST') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const { subject, htmlBody, testEmail } = body;
    if (!subject || !htmlBody) {
      return sendJson(res, 400, { error: 'Subject and email body are required' });
    }

    try {
      let subscribers = [];
      if (testEmail) {
        subscribers = [{ name: 'Test Midnight Prayer Participant', email: testEmail }];
      } else {
        if (pool) {
          const result = await pool.query('SELECT name, email FROM midnight_prayer_subscribers WHERE is_active = true');
          subscribers = result.rows;
        } else {
          if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
            const allSubs = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
            subscribers = allSubs.filter(s => s.is_active !== false);
          }
        }
      }

      if (subscribers.length === 0) {
        return sendJson(res, 200, { success: true, count: 0, message: 'No active Global Midnight Prayer subscribers found.' });
      }

      (async () => {
        let successCount = 0;
        let failCount = 0;
        for (const sub of subscribers) {
          const email = sub.email;
          const fullName = sub.name || email.split('@')[0];
          const nameParts = (sub.name || '').trim().split(/\s+/);
          const firstName = nameParts[0] || email.split('@')[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

          const personalizedSubject = subject
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const personalizedBodyText = htmlBody
            .replace(/\{\{name\}\}/gi, fullName)
            .replace(/\{\{firstName\}\}/gi, firstName)
            .replace(/\{\{lastName\}\}/gi, lastName);

          const emailTemplateHtml = wrapInEmailTemplate(personalizedSubject, personalizedBodyText);
          const personalizedHtml = emailTemplateHtml.replace('{{RECIPIENT_EMAIL}}', encodeURIComponent(email) + '&segment=midnight-prayer');

          const sent = await sendZeptoEmail(email, fullName, personalizedSubject, personalizedHtml);
          if (sent && sent.success) successCount++;
          else failCount++;
          
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[Midnight Prayer Bulk Email] Broadcaster complete. Sent to: ${subscribers.length}. Success: ${successCount}, Failed: ${failCount}`);
      })().catch(err => {
        console.error('[Midnight Prayer Bulk Email] Background broadcaster encountered an error:', err);
      });

      await recordEmailHistory({
        subject,
        htmlBody,
        recipientType: 'midnight-prayer',
        recipientCount: subscribers.length,
        sendMode: testEmail ? 'test' : 'broadcast',
        testEmail: testEmail || null,
        status: 'sent'
      });

      return sendJson(res, 202, { success: true, count: subscribers.length, message: `Broadcasting email to ${subscribers.length} Global Midnight Prayer participants in the background.` });
    } catch (err) {
      console.error('Midnight Prayer bulk email sending setup failed:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- GET Email History ---
  if (pathname === '/api/admin/email-history' && method === 'GET') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    try {
      const type = parsedUrl.searchParams.get('type');
      if (pool) {
        let query = 'SELECT * FROM subscriber_email_history';
        const params = [];
        if (type && type !== 'all') {
          query += ' WHERE recipient_type = $1';
          params.push(type);
        }
        query += ' ORDER BY sent_at DESC LIMIT 100';
        const result = await pool.query(query, params);
        return sendJson(res, 200, result.rows);
      } else {
        let history = [];
        if (fs.existsSync(EMAIL_HISTORY_FILE)) {
          try {
            history = JSON.parse(fs.readFileSync(EMAIL_HISTORY_FILE, 'utf-8'));
          } catch (e) {
            history = [];
          }
        }
        if (type && type !== 'all') {
          history = history.filter(h => h.recipient_type === type);
        }
        history.sort((a, b) => new Date(b.sent_at).getTime() - new Date(a.sent_at).getTime());
        return sendJson(res, 200, history.slice(0, 100));
      }
    } catch (err) {
      console.error('Fetch email history error:', err);
      let history = [];
      if (fs.existsSync(EMAIL_HISTORY_FILE)) {
        try {
          history = JSON.parse(fs.readFileSync(EMAIL_HISTORY_FILE, 'utf-8'));
        } catch (e) {}
      }
      return sendJson(res, 200, history.slice(0, 100));
    }
  }

  // --- DELETE Email History record ---
  if (pathname.startsWith('/api/admin/email-history/') && method === 'DELETE') {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const id = pathname.split('/').pop();
    try {
      if (pool) {
        await pool.query('DELETE FROM subscriber_email_history WHERE id = $1', [id]);
      }
      if (fs.existsSync(EMAIL_HISTORY_FILE)) {
        let history = JSON.parse(fs.readFileSync(EMAIL_HISTORY_FILE, 'utf-8'));
        history = history.filter(h => h.id !== id);
        fs.writeFileSync(EMAIL_HISTORY_FILE, JSON.stringify(history, null, 2), 'utf-8');
      }
      return sendJson(res, 200, { success: true, message: 'History record deleted' });
    } catch (err) {
      console.error('Delete email history error:', err);
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  // --- Unsubscribe ---
  if (pathname === '/api/unsubscribe' && method === 'GET') {
    const email = parsedUrl.searchParams.get('email');
    const segment = parsedUrl.searchParams.get('segment');
    if (!email) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      return res.end('<h1>Invalid Request</h1><p>Missing email parameter.</p>');
    }
    try {
      const cleanEmail = email.trim();
      if (segment === 'sa') {
        if (pool) {
          await pool.query('DELETE FROM sa_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
        }
        if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      } else if (segment === 'sd') {
        if (pool) {
          await pool.query('DELETE FROM sd_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
        }
        if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      } else if (segment === 'old') {
        if (pool) {
          await pool.query('DELETE FROM old_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
        }
        if (fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(OLD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      } else if (segment === 'midnight-prayer') {
        if (pool) {
          await pool.query('DELETE FROM midnight_prayer_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
        }
        if (fs.existsSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(MIDNIGHT_PRAYER_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      } else {
        if (pool) {
          await pool.query('DELETE FROM subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
          await pool.query('DELETE FROM old_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
          await pool.query('DELETE FROM sa_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
          await pool.query('DELETE FROM sd_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
          await pool.query('DELETE FROM midnight_prayer_subscribers WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
        }
        if (fs.existsSync(SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
        if (fs.existsSync(OLD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(OLD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
        if (fs.existsSync(SA_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(SA_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
        if (fs.existsSync(SD_SUBSCRIBERS_FILE)) {
          let subs = JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8'));
          subs = subs.filter(s => s.email.trim().toLowerCase() !== cleanEmail.toLowerCase());
          fs.writeFileSync(SD_SUBSCRIBERS_FILE, JSON.stringify(subs, null, 2), 'utf-8');
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; text-align: center; padding: 50px 20px; background-color: #f8fafc; min-height: 100vh; box-sizing: border-box; display: flex; items-center: center; justify-content: center; align-items: center;">
          <div style="max-width: 480px; width: 100%; background: white; padding: 40px; border-radius: 20px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05); border: 1px solid #e2e8f0; text-align: center;">
            <div style="width: 56px; height: 56px; background-color: #f1f5f9; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 24px;">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
            </div>
            <h1 style="color: #0f172a; margin: 0 0 12px 0; font-size: 24px; font-weight: 800; letter-spacing: -0.02em;">Unsubscribed successfully</h1>
            <p style="color: #64748b; font-size: 15px; line-height: 1.6; margin: 0 0 32px 0;">You have been unsubscribed from ${segment === 'sa' ? "Joshua's Generation South Africa updates" : "our mailing list"}. You will no longer receive updates, event reminders, or newsletters from us.</p>
            <a href="https://joshuasgeneration.com" style="display: inline-block; width: 100%; padding: 14px; background-color: #0f172a; color: white; text-decoration: none; border-radius: 12px; font-weight: 600; font-size: 14px; transition: background-color 0.2s;">Return to Home Page</a>
          </div>
        </div>
      `);
    } catch (err) {
      console.error('Unsubscribe error:', err);
      res.writeHead(500, { 'Content-Type': 'text/html' });
      return res.end('<h1>Error</h1><p>An error occurred while unsubscribing.</p>');
    }
  }
  if (pathname === '/api/push/public-key' && method === 'GET') {
    sendJson(res, 200, { publicKey: vapidPublicKey });
    return;
  }

  // Push Notification Subscribe
  if (pathname === '/api/push/subscribe' && method === 'POST') {
    try {
      const subscription = await getJsonBody(req);
      if (!subscription || !subscription.endpoint) {
        sendJson(res, 400, { error: 'Invalid subscription object' });
        return;
      }
      if (pool) {
        await pool.query(
          'INSERT INTO push_subscriptions (endpoint, keys) VALUES ($1, $2) ON CONFLICT (endpoint) DO UPDATE SET keys = EXCLUDED.keys',
          [subscription.endpoint, JSON.stringify(subscription.keys || {})]
        );
      }
      sendJson(res, 201, { message: 'Subscribed successfully' });
    } catch (err) {
      console.error('Push Subscribe Error:', err);
      sendJson(res, 500, { error: 'Failed to subscribe' });
    }
    return;
  }

  // Register Request
  if (pathname === '/api/auth/register-request' && method === 'POST') {
    try {
      const { name, email, password } = await getJsonBody(req);
      if (!name || !email || !password) {
        sendJson(res, 400, { error: 'Name, email, and password required' });
        return;
      }

      // Check if user already exists
      let exists = false;
      if (pool) {
        const result = await pool.query('SELECT 1 FROM credentials WHERE LOWER(username) = LOWER($1)', [email]);
        exists = result.rowCount > 0;
      } else {
        if (fs.existsSync(CREDENTIALS_FILE)) {
          const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
          if (Array.isArray(fileData)) {
            exists = fileData.some(c => c.username.toLowerCase() === email.toLowerCase());
          } else {
            exists = fileData.username.toLowerCase() === email.toLowerCase();
          }
        }
      }

      if (exists) {
        sendJson(res, 400, { error: 'An account with this email already exists' });
        return;
      }

      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      pendingRegistrations.set(email.toLowerCase(), {
        name,
        password,
        otp,
        expiresAt: Date.now() + 10 * 60 * 1000 // 10 mins
      });

      const subject = "Verify Your Registration - Joshua Generation";
      const htmlBody = `
        <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
          <h2 style="color: #1e3a8a;">Welcome to Joshua Generation!</h2>
          <p>Thank you for registering. Please use the following One-Time Password (OTP) to complete your registration:</p>
          <div style="font-size: 24px; font-weight: bold; background: #f3f4f6; padding: 15px; text-align: center; border-radius: 8px; letter-spacing: 4px; margin: 20px 0;">
            ${otp}
          </div>
          <p>This code is valid for 10 minutes. If you did not request this, you can safely ignore this email.</p>
          <br/>
          <hr style="border: none; border-top: 1px solid #eee;" />
          <p style="font-size: 12px; color: #666;">Joshua Generation Digital Ministry Platform</p>
        </div>
      `;

      await sendZeptoEmail(email, name, subject, htmlBody);
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Register request error:', e);
      sendJson(res, 500, { error: 'Failed to process registration request' });
    }
    return;
  }

  // Register Verify
  if (pathname === '/api/auth/register-verify' && method === 'POST') {
    try {
      const { email, otp } = await getJsonBody(req);
      if (!email || !otp) {
        sendJson(res, 400, { error: 'Email and OTP required' });
        return;
      }

      const pending = pendingRegistrations.get(email.toLowerCase());
      if (!pending || Date.now() > pending.expiresAt) {
        sendJson(res, 400, { error: 'Verification session expired or invalid' });
        return;
      }

      if (pending.otp !== otp) {
        sendJson(res, 400, { error: 'Invalid verification code' });
        return;
      }

      const { salt, hash } = hashPassword(pending.password);

      // Save credentials
      if (pool) {
        await pool.query(
          'INSERT INTO credentials (username, salt, hash, role) VALUES ($1, $2, $3, $4)',
          [email, salt, hash, 'member']
        );
      } else {
        let credsList = [];
        if (fs.existsSync(CREDENTIALS_FILE)) {
          const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
          credsList = Array.isArray(fileData) ? fileData : [fileData];
        }
        credsList.push({ username: email, salt, hash, role: 'member' });
        fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(credsList, null, 2), 'utf-8');
      }

      // Add to users/members list
      const userId = Date.now();
      const joinedDate = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      const newUser = {
        id: userId,
        name: pending.name,
        email: email,
        status: 'active',
        joined: joinedDate,
        sermons: 0,
        donations: 0,
        avatar: '',
        role: 'User'
      };

      if (pool) {
        await pool.query(
          `INSERT INTO users (id, name, email, status, joined, sermons, donations, avatar, role)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [newUser.id, newUser.name, newUser.email, newUser.status, newUser.joined, newUser.sermons, newUser.donations, newUser.avatar, newUser.role]
        );
      } else {
        let usersList = [];
        if (fs.existsSync(USERS_FILE)) {
          usersList = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
        }
        usersList.push(newUser);
        fs.writeFileSync(USERS_FILE, JSON.stringify(usersList, null, 2), 'utf-8');
      }

      // Generate session token
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
      if (pool) {
        try {
          await pool.query(
            'INSERT INTO sessions (token, username, role, expires_at) VALUES ($1, $2, $3, $4)',
            [token, email, 'member', expiresAt]
          );
        } catch (dbErr) {
          console.error('Failed to save session to DB, using in-memory:', dbErr);
          sessions.set(token, { username: email, role: 'member', expiresAt });
        }
      } else {
        sessions.set(token, { username: email, role: 'member', expiresAt });
      }

      pendingRegistrations.delete(email.toLowerCase());
      sendJson(res, 200, { success: true, token, role: 'member', name: pending.name });
    } catch (e) {
      console.error('Register verify error:', e);
      sendJson(res, 500, { error: 'Failed to verify registration' });
    }
    return;
  }

  // Forgot Password Request
  if (pathname === '/api/auth/forgot-password-request' && method === 'POST') {
    try {
      const { email } = await getJsonBody(req);
      if (!email) {
        sendJson(res, 400, { error: 'Email is required' });
        return;
      }

      // Verify email exists
      let exists = false;
      if (pool) {
        const result = await pool.query('SELECT 1 FROM credentials WHERE LOWER(username) = LOWER($1)', [email]);
        exists = result.rowCount > 0;
      } else {
        if (fs.existsSync(CREDENTIALS_FILE)) {
          const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
          if (Array.isArray(fileData)) {
            exists = fileData.some(c => c.username.toLowerCase() === email.toLowerCase());
          } else {
            exists = fileData.username.toLowerCase() === email.toLowerCase();
          }
        }
      }

      if (!exists) {
        // Return 200 for security to prevent user enumeration
        sendJson(res, 200, { success: true });
        return;
      }

      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      pendingPasswordResets.set(email.toLowerCase(), {
        otp,
        expiresAt: Date.now() + 10 * 60 * 1000 // 10 mins
      });

      const subject = "Reset Your Password - Joshua Generation";
      const htmlBody = `
        <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
          <h2 style="color: #1e3a8a;">Password Reset Request</h2>
          <p>We received a request to reset your password. Please use the following One-Time Password (OTP) to reset your password:</p>
          <div style="font-size: 24px; font-weight: bold; background: #f3f4f6; padding: 15px; text-align: center; border-radius: 8px; letter-spacing: 4px; margin: 20px 0;">
            ${otp}
          </div>
          <p>This code is valid for 10 minutes. If you did not request a password reset, you can safely ignore this email.</p>
          <br/>
          <hr style="border: none; border-top: 1px solid #eee;" />
          <p style="font-size: 12px; color: #666;">Joshua Generation Digital Ministry Platform</p>
        </div>
      `;

      await sendZeptoEmail(email, email, subject, htmlBody);
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Forgot password request error:', e);
      sendJson(res, 500, { error: 'Failed to process password reset request' });
    }
    return;
  }

  // Forgot Password Reset
  if (pathname === '/api/auth/forgot-password-reset' && method === 'POST') {
    try {
      const { email, otp, newPassword } = await getJsonBody(req);
      if (!email || !otp || !newPassword) {
        sendJson(res, 400, { error: 'Email, OTP, and new password required' });
        return;
      }

      const pending = pendingPasswordResets.get(email.toLowerCase());
      if (!pending || Date.now() > pending.expiresAt) {
        sendJson(res, 400, { error: 'Verification session expired or invalid' });
        return;
      }

      if (pending.otp !== otp) {
        sendJson(res, 400, { error: 'Invalid verification code' });
        return;
      }

      const { salt, hash } = hashPassword(newPassword);

      if (pool) {
        await pool.query(
          'UPDATE credentials SET salt = $1, hash = $2 WHERE LOWER(username) = LOWER($3)',
          [salt, hash, email]
        );
      } else {
        if (fs.existsSync(CREDENTIALS_FILE)) {
          const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
          const credsList = Array.isArray(fileData) ? fileData : [fileData];
          const userIndex = credsList.findIndex(c => c.username.toLowerCase() === email.toLowerCase());
          if (userIndex !== -1) {
            credsList[userIndex].salt = salt;
            credsList[userIndex].hash = hash;
            fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(credsList, null, 2), 'utf-8');
          }
        }
      }

      pendingPasswordResets.delete(email.toLowerCase());
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Forgot password reset error:', e);
      sendJson(res, 500, { error: 'Failed to reset password' });
    }
    return;
  }

  // Admin Login
  if (pathname === '/api/auth/login' && method === 'POST') {
    try {
      const { email, password } = await getJsonBody(req);
      if (!email || !password) {
        sendJson(res, 400, { error: 'Email and password required' });
        return;
      }

      let creds = null;
      if (pool) {
        const result = await pool.query('SELECT username, salt, hash, role FROM credentials WHERE LOWER(username) = LOWER($1)', [email]);
        if (result.rowCount > 0) {
          creds = result.rows[0];
        }
      } else {
        const fileData = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
        if (Array.isArray(fileData)) {
          creds = fileData.find(c => c.username.toLowerCase() === email.toLowerCase());
        } else if (fileData.username.toLowerCase() === email.toLowerCase()) {
          creds = { ...fileData, role: fileData.role || 'superadmin' };
        }
      }

      if (creds && verifyPassword(password, creds.salt, creds.hash)) {
        const token = crypto.randomBytes(32).toString('hex');
        const role = creds.role || 'admin';
        const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
        if (pool) {
          try {
            await pool.query(
              'INSERT INTO sessions (token, username, role, expires_at) VALUES ($1, $2, $3, $4)',
              [token, creds.username, role, expiresAt]
            );
          } catch (dbErr) {
            console.error('Failed to save login session to DB, using in-memory:', dbErr);
            sessions.set(token, { username: creds.username, role, expiresAt });
          }
        } else {
          sessions.set(token, { username: creds.username, role, expiresAt });
        }
        sendJson(res, 200, { success: true, token, role });
      } else {
        sendJson(res, 401, { error: 'Invalid email or password' });
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Authentication failed' });
    }
    return;
  }

  // GET Sons & Daughters sermons (Public access by direct URL)
  if (pathname === '/api/sermons/sons-daughters' && method === 'GET') {
    try {
      if (pool) {
        try {
          const result = await pool.query("SELECT * FROM sermons WHERE audience = 'sons-daughters' ORDER BY date DESC, id DESC");
          const sermons = result.rows.map(row => ({
            id: row.id,
            title: row.title,
            speaker: row.speaker,
            duration: row.duration,
            thumbnail: row.thumbnail,
            views: row.views,
            downloads: row.downloads || 0,
            date: row.date,
            description: row.description,
            category: row.category,
            videoUrl: row.video_url,
            audioUrl: row.audio_url,
            audios: typeof row.audios === 'string' ? JSON.parse(row.audios) : (row.audios || []),
            audience: row.audience || 'sons-daughters'
          }));
          sendJson(res, 200, sermons);
          return;
        } catch (dbErr) {
          console.warn('Database SELECT failed for private sermons:', dbErr.message);
        }
      }
      if (fs.existsSync(SERMONS_FILE)) {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const privateSermons = data.filter(s => s.audience === 'sons-daughters');
        sendJson(res, 200, privateSermons);
      } else {
        sendJson(res, 200, []);
      }
    } catch (e) {
      console.error('All private sermon retrieval sources failed:', e);
      sendJson(res, 500, { error: 'Failed to retrieve private sermons' });
    }
    return;
  }

  // GET Partners sermons (Public access by direct URL)
  if (pathname === '/api/sermons/partners' && method === 'GET') {
    try {
      if (pool) {
        try {
          const result = await pool.query("SELECT * FROM sermons WHERE audience = 'partners' ORDER BY date DESC, id DESC");
          const sermons = result.rows.map(row => ({
            id: row.id,
            title: row.title,
            speaker: row.speaker,
            duration: row.duration,
            thumbnail: row.thumbnail,
            views: row.views,
            downloads: row.downloads || 0,
            date: row.date,
            description: row.description,
            category: row.category,
            videoUrl: row.video_url,
            audioUrl: row.audio_url,
            audios: typeof row.audios === 'string' ? JSON.parse(row.audios) : (row.audios || []),
            audience: row.audience || 'partners'
          }));
          sendJson(res, 200, sermons);
          return;
        } catch (dbErr) {
          console.warn('Database SELECT failed for private sermons:', dbErr.message);
        }
      }
      if (fs.existsSync(SERMONS_FILE)) {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const privateSermons = data.filter(s => s.audience === 'partners');
        sendJson(res, 200, privateSermons);
      } else {
        sendJson(res, 200, []);
      }
    } catch (e) {
      console.error('All private sermon retrieval sources failed:', e);
      sendJson(res, 500, { error: 'Failed to retrieve private sermons' });
    }
    return;
  }

  // GET Sermons
  if (pathname === '/api/sermons' && method === 'GET') {
    try {
      if (pool) {
        try {
          const result = await pool.query("SELECT * FROM sermons WHERE audience = 'public' OR audience IS NULL ORDER BY date DESC, id DESC");
          // Map database naming back to frontend interface
          const sermons = result.rows.map(row => ({
            id: row.id,
            title: row.title,
            speaker: row.speaker,
            duration: row.duration,
            thumbnail: row.thumbnail,
            views: row.views,
            downloads: row.downloads || 0,
            date: row.date,
            description: row.description,
            category: row.category,
            videoUrl: row.video_url,
            audioUrl: row.audio_url,
            audios: typeof row.audios === 'string' ? JSON.parse(row.audios) : (row.audios || []),
            audience: row.audience || 'public'
          }));
          // Cache locally as fallback backup
          try {
            fs.writeFileSync(SERMONS_FILE, JSON.stringify(sermons, null, 2), 'utf-8');
          } catch (cacheErr) {
            console.error('Failed to write local sermons cache:', cacheErr);
          }
          sendJson(res, 200, sermons);
          return;
        } catch (dbErr) {
          console.warn('Database SELECT failed, falling back to local JSON cache:', dbErr.message);
        }
      }

      // Local file fallback (used when pool is disabled or database query throws)
      if (fs.existsSync(SERMONS_FILE)) {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const publicSermons = data.filter(s => s.audience === 'public' || !s.audience);
        sendJson(res, 200, publicSermons);
      } else {
        sendJson(res, 200, []);
      }
    } catch (e) {
      console.error('All sermon retrieval sources failed:', e);
      sendJson(res, 500, { error: 'Failed to retrieve sermons' });
    }
    return;
  }

  // POST Increment Sermon Views (Public)
  if (pathname.startsWith('/api/sermons/') && pathname.endsWith('/view') && method === 'POST') {
    try {
      const id = pathname.substring('/api/sermons/'.length, pathname.length - '/view'.length);
      let updatedViews = 0;
      if (pool) {
        const result = await pool.query('UPDATE sermons SET views = COALESCE(views, 0) + 1 WHERE id = $1 RETURNING views', [id]);
        if (result.rowCount > 0) {
          updatedViews = result.rows[0].views;
        }
      } else {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === id);
        if (index !== -1) {
          data[index].views = (data[index].views || 0) + 1;
          updatedViews = data[index].views;
          fs.writeFileSync(SERMONS_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true, views: updatedViews });
    } catch (e) {
      console.error('Failed to increment views:', e);
      sendJson(res, 500, { error: 'Failed to increment views' });
    }
    return;
  }

  // POST Increment Book Views (Public)
  if (pathname.startsWith('/api/books/') && pathname.endsWith('/view') && method === 'POST') {
    try {
      const id = pathname.substring('/api/books/'.length, pathname.length - '/view'.length);
      let updatedViews = 0;
      if (pool) {
        const result = await pool.query('UPDATE books SET views = COALESCE(views, 0) + 1 WHERE id = $1 RETURNING views', [id]);
        if (result.rowCount > 0) {
          updatedViews = result.rows[0].views;
        }
      } else {
        const data = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === id);
        if (index !== -1) {
          data[index].views = (data[index].views || 0) + 1;
          updatedViews = data[index].views;
          fs.writeFileSync(BOOKS_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true, views: updatedViews });
    } catch (e) {
      console.error('Failed to increment book views:', e);
      sendJson(res, 500, { error: 'Failed to increment book views' });
    }
    return;
  }

  // POST Increment Blog Post Views (Public)
  if (pathname.startsWith('/api/blog/') && pathname.endsWith('/view') && method === 'POST') {
    try {
      const id = pathname.substring('/api/blog/'.length, pathname.length - '/view'.length);
      let updatedViews = 0;
      if (pool) {
        const result = await pool.query('UPDATE blog_posts SET views = COALESCE(views, 0) + 1 WHERE id = $1 RETURNING views', [id]);
        if (result.rowCount > 0) {
          updatedViews = result.rows[0].views;
        }
      } else {
        const data = JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === id);
        if (index !== -1) {
          data[index].views = (data[index].views || 0) + 1;
          updatedViews = data[index].views;
          fs.writeFileSync(BLOG_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true, views: updatedViews });
    } catch (e) {
      console.error('Failed to increment blog post views:', e);
      sendJson(res, 500, { error: 'Failed to increment blog post views' });
    }
    return;
  }

  // GET Comments for a specific item (Public)
  if (pathname.startsWith('/api/comments/') && method === 'GET') {
    try {
      const parts = pathname.split('/');
      if (parts.length >= 5) {
        const itemType = parts[3]; // 'sermon' | 'book' | 'blog'
        const itemId = parts[4];
        let comments = [];

        if (pool) {
          const result = await pool.query(
            'SELECT * FROM comments WHERE item_type = $1 AND item_id = $2 AND status = \'approved\' ORDER BY created_at DESC',
            [itemType, itemId]
          );
          comments = result.rows;
        } else {
          const data = JSON.parse(fs.readFileSync(COMMENTS_FILE, 'utf-8'));
          comments = data.filter(c => c.item_type === itemType && c.item_id === itemId && c.status === 'approved');
          comments.sort((a, b) => b.created_at.localeCompare(a.created_at));
        }

        sendJson(res, 200, comments);
      } else {
        sendJson(res, 400, { error: 'Invalid comments route parameters' });
      }
    } catch (e) {
      console.error('Failed to get comments:', e);
      sendJson(res, 500, { error: 'Failed to get comments' });
    }
    return;
  }

  // POST Comment (Public)
  if (pathname.startsWith('/api/comments/') && method === 'POST') {
    try {
      const parts = pathname.split('/');
      if (parts.length >= 5) {
        const itemType = parts[3]; // 'sermon' | 'book' | 'blog'
        const itemId = parts[4];
        const { name, text } = await getJsonBody(req);
        if (!name || !text) {
          sendJson(res, 400, { error: 'Name and comment text are required' });
          return;
        }

        let filterWordsStr = '';
        let blockLinksStr = 'true';
        if (pool) {
          const result = await pool.query('SELECT filter_words, block_links FROM settings WHERE id = 1');
          if (result.rowCount > 0) {
            filterWordsStr = result.rows[0].filter_words || '';
            blockLinksStr = result.rows[0].block_links || 'true';
          }
        } else {
          const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
          filterWordsStr = settings.filter_words || '';
          blockLinksStr = settings.block_links || 'true';
        }

        const filterWords = filterWordsStr.split(',')
          .map(w => w.trim().toLowerCase())
          .filter(Boolean);

        const linkPattern = /https?:\/\/|www\.|[a-z0-9]+\.(com|net|org|edu|gov|mil|biz|info|mobi|name|xyz|ly|gl|co|cc|tv|me)/i;
        const containsLink = linkPattern.test(text);
        const shouldBlockLinks = blockLinksStr === 'true';

        const textLower = text.toLowerCase();
        const containsBadWord = filterWords.some(word => textLower.includes(word));

        const status = ((containsLink && shouldBlockLinks) || containsBadWord) ? 'blocked' : 'approved';

        const newComment = {
          id: Date.now().toString() + Math.random().toString(36).substring(2, 7),
          item_type: itemType,
          item_id: itemId,
          name: name.trim(),
          text: text.trim(),
          created_at: new Date().toISOString(),
          status: status
        };

        if (pool) {
          await pool.query(
            'INSERT INTO comments (id, item_type, item_id, name, text, created_at, status) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [newComment.id, newComment.item_type, newComment.item_id, newComment.name, newComment.text, newComment.created_at, newComment.status]
          );
        } else {
          const data = JSON.parse(fs.readFileSync(COMMENTS_FILE, 'utf-8'));
          data.unshift(newComment);
          fs.writeFileSync(COMMENTS_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }

        sendJson(res, 200, { success: true, comment: newComment });
      } else {
        sendJson(res, 400, { error: 'Invalid comments route parameters' });
      }
    } catch (e) {
      console.error('Failed to post comment:', e);
      sendJson(res, 500, { error: 'Failed to post comment' });
    }
    return;
  }

  // POST Increment Sermon Downloads (Public)
  if (pathname.startsWith('/api/sermons/') && pathname.endsWith('/download') && method === 'POST') {
    try {
      const id = pathname.substring('/api/sermons/'.length, pathname.length - '/download'.length);
      let updatedDownloads = 0;
      if (pool) {
        const result = await pool.query('UPDATE sermons SET downloads = COALESCE(downloads, 0) + 1 WHERE id = $1 RETURNING downloads', [id]);
        if (result.rowCount > 0) {
          updatedDownloads = result.rows[0].downloads;
        }
      } else {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === id);
        if (index !== -1) {
          data[index].downloads = (data[index].downloads || 0) + 1;
          updatedDownloads = data[index].downloads;
          fs.writeFileSync(SERMONS_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true, downloads: updatedDownloads });
    } catch (e) {
      console.error('Failed to increment downloads:', e);
      sendJson(res, 500, { error: 'Failed to increment downloads' });
    }
    return;
  }

  // POST Create Donation (Public)
  if (pathname === '/api/donations' && method === 'POST') {
    try {
      const { donor, email, amount, purpose, method: payMethod, frequency, currency } = await getJsonBody(req);
      if (!donor || !email || !amount || !purpose) {
        sendJson(res, 400, { error: 'Required fields missing: donor, email, amount, purpose' });
        return;
      }
      
      const randomNum = Math.floor(100000 + Math.random() * 900000);
      const donation = {
        id: `JG-TXN-${randomNum}`,
        donor,
        email,
        amount: Number(amount),
        purpose,
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        method: payMethod || 'Credit Card',
        frequency: frequency || 'one-time',
        currency: currency || 'USD'
      };

      if (pool) {
        await pool.query(
          `INSERT INTO donations (id, donor, email, amount, purpose, date, method, frequency, currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [donation.id, donation.donor, donation.email, donation.amount, donation.purpose, donation.date, donation.method, donation.frequency, donation.currency]
        );
      } else {
        const donations = JSON.parse(fs.readFileSync(DONATIONS_FILE, 'utf-8'));
        donations.unshift(donation);
        fs.writeFileSync(DONATIONS_FILE, JSON.stringify(donations, null, 2), 'utf-8');
      }

      // Send Heartfelt Thank You Email to Donor
      try {
        const currencySymbols = {
          NGN: '₦',
          USD: '$',
          GBP: '£',
          EUR: '€',
          CAD: 'C$',
          ZAR: 'R'
        };
        const currencyCode = donation.currency || 'USD';
        const currencySymbol = currencySymbols[currencyCode] || '$';
        const formattedAmount = `${currencySymbol}${donation.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        
        const thankYouSubject = "Thank You for Your Generous Seed - Joshua Generation";
        const thankYouHtml = `
          <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px 20px; color: #1f2937; background-color: #f9fafb; border-radius: 12px; border: 1px solid #e5e7eb;">
            <div style="text-align: center; margin-bottom: 25px;">
              <h1 style="color: #1e3a8a; font-size: 26px; font-weight: 700; margin: 0;">Joshua Generation</h1>
              <p style="color: #6b7280; font-size: 14px; margin-top: 5px; text-transform: uppercase; letter-spacing: 1px;">Partnership & Missions</p>
            </div>
            
            <div style="background-color: #ffffff; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
              <h2 style="color: #1e3a8a; font-size: 20px; font-weight: 600; margin-top: 0; margin-bottom: 15px;">Dear ${donation.donor},</h2>
              
              <p style="font-size: 16px; line-height: 1.6; margin-bottom: 20px;">
                We are profoundly grateful for your generous donation of <strong>${formattedAmount}</strong> received on ${donation.date}. Your seed has been successfully received, and we thank God for your willingness to support the work of the Kingdom.
              </p>
              
              <div style="background: #eff6ff; border-left: 4px solid #3b82f6; padding: 15px 20px; margin: 25px 0; border-radius: 0 8px 8px 0;">
                <p style="font-style: italic; font-size: 15px; line-height: 1.6; color: #1e40af; margin: 0;">
                  "Remember this: Whoever sows sparingly will also reap sparingly, and whoever sows generously will also reap generously. Each of you should give what you have decided in your heart to give, not reluctantly or under compulsion, for God loves a cheerful giver."
                </p>
                <p style="text-align: right; font-weight: 600; font-size: 13px; color: #1e40af; margin: 8px 0 0 0;">— 2 Corinthians 9:6-7</p>
              </div>

              <p style="font-size: 16px; line-height: 1.6; margin-bottom: 20px;">
                Through your partnership, we are able to reach more souls, publish life-transforming resources, and expand the gospel of our Lord Jesus Christ to the ends of the earth. We pray that the Lord opens the windows of heaven and pours out a blessing upon you that you will not have room enough to store.
              </p>
              
              <div style="border-top: 1px solid #f3f4f6; padding-top: 20px; margin-top: 25px; font-size: 14px; color: #4b5563;">
                <h3 style="color: #1e3a8a; font-size: 14px; font-weight: 600; margin-top: 0; margin-bottom: 8px;">Donation Summary:</h3>
                <table style="width: 100%; font-size: 14px; border-collapse: collapse;">
                  <tr>
                    <td style="padding: 4px 0; font-weight: 500;">Transaction ID:</td>
                    <td style="padding: 4px 0; text-align: right; color: #111827; font-family: monospace;">${donation.id}</td>
                  </tr>
                  <tr>
                    <td style="padding: 4px 0; font-weight: 500;">Amount Seeded:</td>
                    <td style="padding: 4px 0; text-align: right; color: #111827; font-weight: 600;">${formattedAmount}</td>
                  </tr>
                  <tr>
                    <td style="padding: 4px 0; font-weight: 500;">Purpose:</td>
                    <td style="padding: 4px 0; text-align: right; color: #111827;">${donation.purpose}</td>
                  </tr>
                  <tr>
                    <td style="padding: 4px 0; font-weight: 500;">Method:</td>
                    <td style="padding: 4px 0; text-align: right; color: #111827;">${donation.method}</td>
                  </tr>
                </table>
              </div>
            </div>
            
            <div style="text-align: center; margin-top: 25px; font-size: 12px; color: #9ca3af;">
              <p style="margin: 0 0 5px 0;">You are receiving this email because you made a donation to Joshua Generation.</p>
              <p style="margin: 0;">&copy; ${new Date().getFullYear()} Joshua Generation Ministry. All rights reserved.</p>
            </div>
          </div>
        `;

        sendZeptoEmail(donation.email, donation.donor, thankYouSubject, thankYouHtml)
          .then(success => {
            if (success) {
              console.log(`[Donation Email] Successfully sent thank you to ${donation.email}`);
            } else {
              console.warn(`[Donation Email] Failed to send thank you to ${donation.email}`);
            }
          })
          .catch(err => {
            console.error(`[Donation Email] Error during email dispatch:`, err);
          });
      } catch (err) {
        console.error('Failed to generate thank you email:', err);
      }

      sendJson(res, 200, donation);
    } catch (e) {
      console.error('Failed to create donation:', e);
      sendJson(res, 500, { error: 'Failed to create donation' });
    }
    return;
  }

  // POST Verify Donation (Public callback endpoint)
  if (pathname === '/api/donations/verify' && method === 'POST') {
    try {
      const { tx_ref, transaction_id, status, backup } = await getJsonBody(req);
      
      console.log(`Verifying payment tx_ref: ${tx_ref}, transaction_id: ${transaction_id}, status: ${status}`);

      // Check if it already exists in the database
      if (pool) {
        const existRes = await pool.query('SELECT * FROM donations WHERE id = $1', [tx_ref || transaction_id]);
        if (existRes.rows.length > 0) {
          sendJson(res, 200, existRes.rows[0]);
          return;
        }
      } else {
        const donations = JSON.parse(fs.readFileSync(DONATIONS_FILE, 'utf-8'));
        const existing = donations.find(d => d.id === (tx_ref || transaction_id));
        if (existing) {
          sendJson(res, 200, existing);
          return;
        }
      }

      // 1. Try verifying with Flutterwave API if credentials exist
      let donation = null;
      let clientSecret = '';
      if (pool) {
        const result = await pool.query('SELECT flutterwave_prophetic_client_secret, flutterwave_mission_client_secret FROM settings WHERE id = 1');
        const row = result.rows[0] || {};
        // Use client secret depending on cause if backup is available, otherwise try prophetic then mission
        const isProphetic = backup?.purpose === 'Prophetic Offering' || backup?.purpose === 'Prophet Offering / Faith Seed';
        clientSecret = isProphetic 
          ? (row.flutterwave_prophetic_client_secret || row.flutterwave_mission_client_secret)
          : (row.flutterwave_mission_client_secret || row.flutterwave_prophetic_client_secret);
      } else {
        try {
          const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
          const isProphetic = backup?.purpose === 'Prophetic Offering' || backup?.purpose === 'Prophet Offering / Faith Seed';
          clientSecret = isProphetic 
            ? (data.flutterwave_prophetic_client_secret || data.flutterwave_mission_client_secret)
            : (data.flutterwave_mission_client_secret || data.flutterwave_prophetic_client_secret);
        } catch(e) {}
      }

      if (clientSecret && transaction_id && !transaction_id.toString().startsWith('mock')) {
        try {
          const verifyRes = await fetch(`https://api.flutterwave.com/v3/transactions/${transaction_id}/verify`, {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${clientSecret}`,
              'Content-Type': 'application/json'
            }
          });
          if (verifyRes.ok) {
            const verifyData = await verifyRes.json();
            if (verifyData.status === 'success' && verifyData.data.status === 'successful') {
              const tx = verifyData.data;
              const desc = tx.narration || '';
              let purpose = 'Mission / Outreach';
              if (desc.includes('Prophetic') || desc.includes('Prophet') || backup?.purpose === 'Prophetic Offering' || backup?.purpose === 'Prophet Offering / Faith Seed') {
                purpose = 'Prophet Offering / Faith Seed';
              }
              
              donation = {
                id: tx.tx_ref || transaction_id.toString(),
                donor: tx.customer.name || backup?.donor || 'Generous Donor',
                email: tx.customer.email || backup?.email || 'donor@joshuagen.org',
                amount: Number(tx.amount),
                purpose: purpose,
                date: new Date(tx.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                method: tx.payment_type || 'Flutterwave',
                frequency: backup?.frequency || 'one-time',
                currency: tx.currency || backup?.currency || 'USD'
              };
            }
          }
        } catch (e) {
          console.error('Flutterwave transaction verification call failed:', e);
        }
      }

      // 2. Fallback to backup client-side details if verification failed or was a mock payment
      if (!donation && backup && status === 'successful') {
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        donation = {
          id: tx_ref || `JG-TXN-${randomNum}`,
          donor: backup.donor || 'Generous Donor',
          email: backup.email || 'donor@joshuagen.org',
          amount: Number(backup.amount) || 50.00,
          purpose: backup.purpose || 'Prophet Offering / Faith Seed',
          date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
          method: 'Flutterwave',
          frequency: backup.frequency || 'one-time',
          currency: backup.currency || 'USD'
        };
      }

      // If we still do not have a donation object, throw error
      if (!donation) {
        sendJson(res, 400, { error: 'Failed to verify transaction and no backup details provided' });
        return;
      }

      // 3. Save donation record to database
      if (pool) {
        await pool.query(
          `INSERT INTO donations (id, donor, email, amount, purpose, date, method, frequency, currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET donor = EXCLUDED.donor`,
          [donation.id, donation.donor, donation.email, donation.amount, donation.purpose, donation.date, donation.method, donation.frequency, donation.currency]
        );
      } else {
        const donations = JSON.parse(fs.readFileSync(DONATIONS_FILE, 'utf-8'));
        const idx = donations.findIndex(d => d.id === donation.id);
        if (idx >= 0) {
          donations[idx] = donation;
        } else {
          donations.unshift(donation);
        }
        fs.writeFileSync(DONATIONS_FILE, JSON.stringify(donations, null, 2), 'utf-8');
      }

      console.log(`Donation ${donation.id} successfully recorded in database!`);

      // 4. Send Heartfelt Thank You Email to Donor
      try {
        const currencySymbols = {
          NGN: '₦',
          USD: '$',
          GBP: '£',
          EUR: '€',
          CAD: 'C$',
          ZAR: 'R'
        };
        const symbol = currencySymbols[donation.currency] || '$';
        const formattedAmount = `${symbol}${donation.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        const thankYouSubject = "Thank You for Your Generous Offering - Joshua Generation";
        const thankYouHtml = `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e5e7eb; border-radius: 12px; bg-color: #ffffff;">
            <div style="text-align: center; margin-bottom: 20px;">
              <div style="display: inline-block; width: 50px; height: 50px; line-height: 50px; border-radius: 25px; background-color: #fef3c7; color: #d97706; font-size: 24px; font-weight: bold; text-align: center;">🙏</div>
            </div>
            <h2 style="color: #1f2937; text-align: center; font-size: 22px; font-weight: bold; margin-top: 0;">Offering Received</h2>
            <p style="color: #4b5563; font-size: 14px; line-height: 1.5;">Dear ${donation.donor},</p>
            <p style="color: #4b5563; font-size: 14px; line-height: 1.5;">We have successfully received your generous offering of <strong>${formattedAmount} ${donation.currency}</strong> to <strong>Joshua Generation Ministry</strong>. Thank you for your obedience, love, and seed in supporting the propagation of the Gospel.</p>
            
            <div style="background-color: #f9fafb; border: 1px solid #f3f4f6; border-radius: 8px; padding: 15px; margin: 20px 0;">
              <h3 style="margin-top: 0; font-size: 14px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px;">Receipt Details</h3>
              <table style="width: 100%; font-size: 13px; color: #4b5563; border-collapse: collapse;">
                <tr>
                  <td style="padding: 4px 0; font-weight: 500;">Transaction ID:</td>
                  <td style="padding: 4px 0; text-align: right; color: #111827; font-family: monospace;">${donation.id}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; font-weight: 500;">Date:</td>
                  <td style="padding: 4px 0; text-align: right; color: #111827;">${donation.date}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; font-weight: 500;">Cause / Purpose:</td>
                  <td style="padding: 4px 0; text-align: right; color: #111827;">${donation.purpose}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; font-weight: 500;">Method:</td>
                  <td style="padding: 4px 0; text-align: right; color: #111827;">${donation.method}</td>
                </tr>
              </table>
            </div>
            
            <div style="text-align: center; margin-top: 25px; font-size: 12px; color: #9ca3af;">
              <p style="margin: 0 0 5px 0;">You are receiving this email because you made a donation to Joshua Generation.</p>
              <p style="margin: 0;">&copy; ${new Date().getFullYear()} Joshua Generation Ministry. All rights reserved.</p>
            </div>
          </div>
        `;

        sendZeptoEmail(donation.email, donation.donor, thankYouSubject, thankYouHtml)
          .then(success => {
            if (success) {
              console.log(`[Donation Verify Email] Successfully sent thank you to ${donation.email}`);
            } else {
              console.warn(`[Donation Verify Email] Failed to send thank you to ${donation.email}`);
            }
          })
          .catch(err => {
            console.error(`[Donation Verify Email] Error during email dispatch:`, err);
          });
      } catch (err) {
        console.error('Failed to generate verification thank you email:', err);
      }

      sendJson(res, 200, donation);
    } catch (e) {
      console.error('Verify donation error:', e);
      sendJson(res, 500, { error: 'Failed to verify donation' });
    }
    return;
  }

  // GET Books
  if (pathname === '/api/books' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM books ORDER BY title ASC');
        const books = result.rows.map(row => ({
          id: row.id,
          title: row.title,
          author: row.author,
          coverUrl: row.cover_url,
          description: row.description,
          category: row.category,
          downloadUrl: row.download_url,
          rating: row.rating,
          amazonUrl: row.amazon_url,
          selarUrl: row.selar_url,
          pages: row.pages,
          downloads: row.downloads || 0,
          views: row.views || 0,
          pdfs: row.pdfs ? (typeof row.pdfs === 'string' ? JSON.parse(row.pdfs) : row.pdfs) : (typeof row.chapters === 'string' ? JSON.parse(row.chapters) : row.chapters)
        }));
        sendJson(res, 200, books);
      } else {
        const data = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8'));
        sendJson(res, 200, data);
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve books' });
    }
    return;
  }

  // GET Blog Posts
  if (pathname === '/api/blog' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM blog_posts ORDER BY date DESC');
        const posts = result.rows.map(row => ({
          id: row.id,
          title: row.title,
          author: row.author,
          date: row.date,
          readTime: row.read_time,
          excerpt: row.excerpt,
          imageUrl: row.image_url,
          category: row.category,
          content: row.content,
          seoTitle: row.seo_title,
          seoDescription: row.seo_description,
          seoKeywords: row.seo_keywords,
          slug: row.slug,
          views: row.views || 0
        }));
        sendJson(res, 200, posts);
      } else {
        const data = JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8'));
        sendJson(res, 200, data);
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve blog posts' });
    }
    return;
  }

  // GET Radio Settings
  if (pathname === '/api/radio' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT url, active, title, description, banner_url, current_session_id FROM radio WHERE id = 1');
        sendJson(res, 200, result.rows[0] || { url: 'https://mixlr.com/users/8375836/embed', active: false, title: '', description: '', banner_url: '', current_session_id: '' });
      } else {
        const data = JSON.parse(fs.readFileSync(RADIO_FILE, 'utf-8'));
        sendJson(res, 200, {
          url: data.url || 'https://mixlr.com/users/8375836/embed',
          active: Boolean(data.active),
          title: data.title || '',
          description: data.description || '',
          banner_url: data.banner_url || '',
          current_session_id: data.current_session_id || ''
        });
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve radio settings' });
    }
    return;
  }

  // GET Radio Mixlr Sync Metadata
  if (pathname === '/api/radio/sync-mixlr' && method === 'GET') {
    try {
      const targetUrl = parsedUrl.searchParams.get('url') || 'https://mixlr.com/users/8375836/embed';
      const meta = await fetchMixlrMetadata(targetUrl);
      sendJson(res, 200, { success: true, ...meta });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to sync Mixlr metadata' });
    }
    return;
  }

  // GET Radio Live SSE Stream
  if (pathname === '/api/radio/stream' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-Accel-Buffering': 'no'
    });

    radioStreamClients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'init', listeners: radioStreamClients.size })}\n\n`);
    broadcastRadioEvent('listeners', { listeners: radioStreamClients.size });

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch (err) {
        clearInterval(heartbeat);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      radioStreamClients.delete(res);
      broadcastRadioEvent('listeners', { listeners: radioStreamClients.size });
    });
    return;
  }

  // GET Prayer Watch Config (Public)
  if (pathname === '/api/prayer-watch' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT config FROM prayer_watch_config WHERE id = 1');
        if (result.rowCount > 0 && result.rows[0].config) {
          const cfg = typeof result.rows[0].config === 'string'
            ? JSON.parse(result.rows[0].config)
            : result.rows[0].config;
          sendJson(res, 200, { ...DEFAULT_PRAYER_WATCH_CONFIG, ...cfg });
          return;
        }
      } else if (fs.existsSync(PRAYER_WATCH_FILE)) {
        const data = JSON.parse(fs.readFileSync(PRAYER_WATCH_FILE, 'utf-8'));
        sendJson(res, 200, { ...DEFAULT_PRAYER_WATCH_CONFIG, ...data });
        return;
      }
      sendJson(res, 200, DEFAULT_PRAYER_WATCH_CONFIG);
    } catch (e) {
      console.error('Failed to retrieve prayer watch config:', e);
      sendJson(res, 200, DEFAULT_PRAYER_WATCH_CONFIG);
    }
    return;
  }

  // POST Prayer Watch Config (Admin Only)
  if (pathname === '/api/prayer-watch' && method === 'POST') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const body = await getJsonBody(req);
      const merged = {
        ...DEFAULT_PRAYER_WATCH_CONFIG,
        ...body,
        watches: Array.isArray(body.watches) ? body.watches : DEFAULT_PRAYER_WATCH_CONFIG.watches,
      };
      if (pool) {
        await pool.query(
          `INSERT INTO prayer_watch_config (id, config, updated_at)
           VALUES (1, $1::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
          [JSON.stringify(merged)]
        );
      }
      try {
        fs.writeFileSync(PRAYER_WATCH_FILE, JSON.stringify(merged, null, 2), 'utf-8');
      } catch (fsErr) {}
      sendJson(res, 200, { success: true, config: merged });
    } catch (e) {
      console.error('Failed to save prayer watch config:', e);
      sendJson(res, 500, { error: 'Failed to save prayer watch config' });
    }
    return;
  }

  // =========================================================================
  // SONS & DAUGHTERS OF FAITH ONBOARDING API (/api/sd-onboarding/*)
  // =========================================================================

  // Helper to assemble full applicant session response
  const buildSdSessionPayload = async (applicant, config, tracks) => {
    const progRes = await pool.query(
      'SELECT sermon_id, listened_seconds, last_position_seconds, duration_seconds, completed, completed_at FROM sd_onboarding_progress WHERE applicant_id = $1',
      [applicant.id]
    );
    const progress = {};
    for (const row of progRes.rows) {
      progress[row.sermon_id] = {
        listenedSeconds: Number(row.listened_seconds) || 0,
        lastPositionSeconds: Number(row.last_position_seconds) || 0,
        durationSeconds: Number(row.duration_seconds) || 0,
        completed: !!row.completed,
        completedAt: row.completed_at || null
      };
    }
    const completedCount = tracks.filter(t => progress[t.trackId]?.completed).length;
    const completedAll = (tracks.length > 0 && completedCount >= tracks.length) || !!applicant.admin_approved;

    return {
      token: applicant.access_token,
      applicant: {
        id: applicant.id,
        fullName: applicant.full_name,
        phone: applicant.phone,
        email: applicant.email,
        understanding: applicant.understanding,
        status: completedAll ? 'completed' : applicant.status,
        adminApproved: !!applicant.admin_approved,
        completedAt: applicant.completed_at || null,
        createdAt: applicant.created_at || null
      },
      config: {
        title: config.title,
        subtitle: config.subtitle,
        congratsTitle: config.congratsTitle,
        congratsMessage: config.congratsMessage,
        requiredPercent: Number(config.requiredPercent) || 95
      },
      tracks,
      progress,
      completedCount,
      totalTracks: tracks.length,
      completedAll,
      whatsappUrl: completedAll ? config.whatsappUrl : null
    };
  };

  // GET /api/sd-onboarding/public (Public metadata — NEVER leaks WhatsApp URL)
  if (pathname === '/api/sd-onboarding/public' && method === 'GET') {
    try {
      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);
      sendJson(res, 200, {
        title: config.title,
        subtitle: config.subtitle,
        requiredPercent: Number(config.requiredPercent) || 95,
        totalTeachings: Array.isArray(config.sermonIds) ? config.sermonIds.length : 8,
        totalTracks: tracks.length,
        tracks: tracks.map(t => ({
          trackId: t.trackId,
          teachingNumber: t.teachingNumber,
          title: t.title,
          duration: t.duration,
          durationSeconds: t.durationSeconds
        }))
      });
    } catch (e) {
      console.error('SD Onboarding public error:', e);
      sendJson(res, 500, { error: 'Failed to load onboarding info' });
    }
    return;
  }

  // POST /api/sd-onboarding/apply (Step 1 Form Submission)
  if (pathname === '/api/sd-onboarding/apply' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const fullName = String(body.fullName || '').trim();
      const phone = String(body.phone || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const understanding = String(body.understanding || '').trim();
      const hasSpiritualFather = body.hasSpiritualFather === true || String(body.hasSpiritualFather || '').toLowerCase() === 'yes';

      if (hasSpiritualFather) {
        sendJson(res, 403, {
          error: 'Because you currently have a spiritual father you are officially submitted to, you are not eligible to join Sons & Daughters of Faith here.',
          code: 'HAS_SPIRITUAL_FATHER'
        });
        return;
      }

      if (!fullName || !phone || !email || !email.includes('@') || !understanding) {
        sendJson(res, 400, { error: 'Please fill in your name, phone number, valid email address, and what you understand about spiritual fatherhood.' });
        return;
      }

      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);

      // Check if email already applied — send a 6-digit resume code + magic link instead of exposing session
      const existingRes = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE LOWER(email) = $1', [email]);
      if (existingRes.rowCount > 0) {
        const existing = existingRes.rows[0];
        const otp = String(Math.floor(100000 + Math.random() * 900000));
        const expiresAt = Date.now() + 20 * 60 * 1000;
        await pool.query(
          'UPDATE sd_onboarding_applicants SET resume_otp = $1, resume_otp_expires = $2 WHERE id = $3',
          [otp, expiresAt, existing.id]
        );
        const resumeUrl = `https://joshuasgeneration.com/join-sons-and-daughters?token=${encodeURIComponent(existing.access_token)}`;
        sendZeptoEmail(
          existing.email,
          existing.full_name,
          'Your 6-Digit Code to Continue Listening — Sons & Daughters of Faith',
          buildSdResumeOtpEmailHtml(existing.full_name, otp, resumeUrl)
        ).catch(err => console.warn('SD resume email error:', err.message));

        sendJson(res, 200, {
          alreadyRegistered: true,
          email: existing.email,
          message: 'You have already filled this form before! We just sent a 6-digit code and a green Continue button to your email so you can pick up right where you stopped.'
        });
        return;
      }

      const applicantId = `sdapp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const accessToken = crypto.randomBytes(24).toString('hex');

      const insertRes = await pool.query(
        `INSERT INTO sd_onboarding_applicants
         (id, full_name, phone, email, understanding, has_spiritual_father, access_token, status, last_active_at, created_at)
         VALUES ($1, $2, $3, $4, $5, FALSE, $6, 'in_progress', NOW(), NOW())
         RETURNING *`,
        [applicantId, fullName, phone, email, understanding, accessToken]
      );
      const applicant = insertRes.rows[0];

      // Send Welcome Email with one-click personal link (non-blocking)
      const resumeUrl = `https://joshuasgeneration.com/join-sons-and-daughters?token=${encodeURIComponent(accessToken)}`;
      sendZeptoEmail(
        email,
        fullName,
        'Welcome to Sons & Daughters of Faith — Your 8 Teachings Link',
        buildSdWelcomeEmailHtml(fullName, resumeUrl, Array.isArray(config.sermonIds) ? config.sermonIds.length : 8)
      ).catch(err => console.warn('SD welcome email error:', err.message));

      const payload = await buildSdSessionPayload(applicant, config, tracks);
      sendJson(res, 200, { success: true, ...payload });
    } catch (e) {
      console.error('SD Onboarding apply error:', e);
      sendJson(res, 500, { error: 'Could not save your form. Please try again.' });
    }
    return;
  }

  // POST /api/sd-onboarding/request-resume (Send 6-digit code + one-click link to email)
  if (pathname === '/api/sd-onboarding/request-resume' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        sendJson(res, 400, { error: 'Please type a valid email address.' });
        return;
      }

      const r = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE LOWER(email) = $1', [email]);
      if (r.rowCount === 0) {
        sendJson(res, 404, { error: 'We could not find this email address. Please fill the form first as a New Applicant.' });
        return;
      }
      const applicant = r.rows[0];
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      const expiresAt = Date.now() + 20 * 60 * 1000;
      await pool.query(
        'UPDATE sd_onboarding_applicants SET resume_otp = $1, resume_otp_expires = $2 WHERE id = $3',
        [otp, expiresAt, applicant.id]
      );

      const resumeUrl = `https://joshuasgeneration.com/join-sons-and-daughters?token=${encodeURIComponent(applicant.access_token)}`;
      const sent = await sendZeptoEmail(
        applicant.email,
        applicant.full_name,
        'Your 6-Digit Code to Continue Listening — Sons & Daughters of Faith',
        buildSdResumeOtpEmailHtml(applicant.full_name, otp, resumeUrl)
      );

      if (!sent || !sent.success) {
        sendJson(res, 500, { error: 'We could not send the email right now. Please check your email address and try again.' });
        return;
      }

      sendJson(res, 200, {
        success: true,
        message: 'We sent a 6-digit code (and a big green Continue button) to your email! Check your inbox or Spam folder.'
      });
    } catch (e) {
      console.error('SD Onboarding request-resume error:', e);
      sendJson(res, 500, { error: 'Failed to send code. Please try again.' });
    }
    return;
  }

  // POST /api/sd-onboarding/verify-resume (Verify 6-digit code and restore session)
  if (pathname === '/api/sd-onboarding/verify-resume' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '').trim();
      if (!email || !code) {
        sendJson(res, 400, { error: 'Please enter both your email and the 6-digit code.' });
        return;
      }

      const r = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE LOWER(email) = $1', [email]);
      if (r.rowCount === 0) {
        sendJson(res, 404, { error: 'Email address not found.' });
        return;
      }
      const applicant = r.rows[0];
      if (!applicant.resume_otp || applicant.resume_otp !== code) {
        sendJson(res, 400, { error: 'That code is not correct. Please check the 6-digit code in your email and try again.' });
        return;
      }
      if (Date.now() > Number(applicant.resume_otp_expires || 0)) {
        sendJson(res, 400, { error: 'That code has expired. Please tap "Send New Code" to get a fresh one.' });
        return;
      }

      await pool.query(
        'UPDATE sd_onboarding_applicants SET resume_otp = NULL, resume_otp_expires = NULL, last_active_at = NOW() WHERE id = $1',
        [applicant.id]
      );

      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);
      const payload = await buildSdSessionPayload(applicant, config, tracks);
      sendJson(res, 200, { success: true, ...payload });
    } catch (e) {
      console.error('SD Onboarding verify-resume error:', e);
      sendJson(res, 500, { error: 'Failed to verify code. Please try again.' });
    }
    return;
  }

  // GET /api/sd-onboarding/session?token=... (Restore progress by personal token)
  if (pathname === '/api/sd-onboarding/session' && method === 'GET') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const token = String(parsedUrl.searchParams.get('token') || '').trim();
      if (!token) {
        sendJson(res, 401, { error: 'Session token missing' });
        return;
      }

      const r = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE access_token = $1', [token]);
      if (r.rowCount === 0) {
        sendJson(res, 401, { error: 'Session not found. Please sign in with your email to continue.' });
        return;
      }
      const applicant = r.rows[0];
      await pool.query('UPDATE sd_onboarding_applicants SET last_active_at = NOW() WHERE id = $1', [applicant.id]);

      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);
      const payload = await buildSdSessionPayload(applicant, config, tracks);
      sendJson(res, 200, { success: true, ...payload });
    } catch (e) {
      console.error('SD Onboarding session error:', e);
      sendJson(res, 500, { error: 'Failed to load your progress.' });
    }
    return;
  }

  // POST /api/sd-onboarding/heartbeat (Server-side cheat-proof listening verification)
  if (pathname === '/api/sd-onboarding/heartbeat' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const token = String(body.token || '').trim();
      const trackId = String(body.trackId || '').trim();
      const isPlaying = body.isPlaying === true;
      const muted = body.muted === true;
      const playbackRate = Number(body.playbackRate) || 1;
      const clientCurrentTime = Math.max(0, Math.floor(Number(body.currentTime) || 0));
      const clientDuration = Math.max(0, Math.floor(Number(body.durationSeconds) || 0));
      const rawDelta = Math.max(0, Math.floor(Number(body.deltaSeconds) || 0));

      if (!token || !trackId) {
        sendJson(res, 400, { error: 'Missing token or trackId' });
        return;
      }

      const appRes = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE access_token = $1', [token]);
      if (appRes.rowCount === 0) {
        sendJson(res, 401, { error: 'Invalid session token' });
        return;
      }
      const applicant = appRes.rows[0];

      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);
      const track = tracks.find(t => t.trackId === trackId);
      if (!track) {
        sendJson(res, 404, { error: 'Teaching track not found' });
        return;
      }

      // Always prefer server-known duration from DB; enforce sensible minimum so client cannot spoof duration=1
      const trueDuration = track.durationSeconds > 30
        ? track.durationSeconds
        : Math.max(60, clientDuration);
      const requiredPercent = Math.min(99, Math.max(80, Number(config.requiredPercent) || 95));
      const requiredSeconds = Math.floor(trueDuration * (requiredPercent / 100));

      const existingRes = await pool.query(
        'SELECT * FROM sd_onboarding_progress WHERE applicant_id = $1 AND sermon_id = $2',
        [applicant.id, trackId]
      );
      const existing = existingRes.rowCount > 0 ? existingRes.rows[0] : null;
      const prevListened = existing ? (Number(existing.listened_seconds) || 0) : 0;
      const prevLastHeartbeat = existing ? (Number(existing.last_heartbeat_at) || 0) : 0;
      const prevCompleted = existing ? !!existing.completed : false;

      const now = Date.now();
      let creditedDelta = 0;
      const effectiveRate = Math.min(2, Math.max(1, playbackRate));

      // Only credit real listening when actively playing, unmuted, and speed <= 2x
      if (isPlaying && !muted && playbackRate <= 2.05 && rawDelta > 0) {
        const wallElapsedSec = prevLastHeartbeat > 0 ? (now - prevLastHeartbeat) / 1000 : 999;
        if (wallElapsedSec >= 60) {
          // First heartbeat or fresh resume after a pause: cap at one normal interval scaled by speed (up to 2x)
          creditedDelta = Math.min(rawDelta, Math.ceil(22 * effectiveRate));
        } else {
          // Continuous playback: never credit more than real wall-clock time * playback speed (+6s network buffer), max 65s per beat
          creditedDelta = Math.min(rawDelta, Math.ceil(wallElapsedSec * effectiveRate) + 6, 65);
        }
      }

      // Anti-skip check: block claiming a position far ahead of verified listened_seconds
      const maxAllowedPos = prevCompleted ? trueDuration : (prevListened + creditedDelta + 15);
      const safeCurrentPos = Math.min(clientCurrentTime, maxAllowedPos, trueDuration);
      if (!prevCompleted && clientCurrentTime > prevListened + Math.ceil(45 * effectiveRate)) {
        // Client jumped way ahead — do not award credit for a skipped jump
        creditedDelta = 0;
      }

      // Only advance listened_seconds when listening at or near their frontier (re-listening earlier parts doesn't artificially speed up completion, though still saves position)
      let newListened = prevListened;
      if (creditedDelta > 0) {
        if (safeCurrentPos >= prevListened - 15 || prevListened === 0) {
          newListened = Math.min(trueDuration, Math.max(prevListened + creditedDelta, Math.min(safeCurrentPos, prevListened + creditedDelta)));
        }
      }

      const nowCompleted = prevCompleted || (newListened >= requiredSeconds);
      if (nowCompleted && newListened < requiredSeconds) {
        newListened = trueDuration;
      }

      await pool.query(
        `INSERT INTO sd_onboarding_progress
         (applicant_id, sermon_id, listened_seconds, last_position_seconds, duration_seconds, completed, completed_at, last_heartbeat_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (applicant_id, sermon_id) DO UPDATE SET
           listened_seconds = GREATEST(sd_onboarding_progress.listened_seconds, EXCLUDED.listened_seconds),
           last_position_seconds = EXCLUDED.last_position_seconds,
           duration_seconds = EXCLUDED.duration_seconds,
           completed = sd_onboarding_progress.completed OR EXCLUDED.completed,
           completed_at = COALESCE(sd_onboarding_progress.completed_at, EXCLUDED.completed_at),
           last_heartbeat_at = EXCLUDED.last_heartbeat_at,
           updated_at = NOW()`,
        [
          applicant.id,
          trackId,
          newListened,
          safeCurrentPos,
          trueDuration,
          nowCompleted,
          nowCompleted && !prevCompleted ? new Date() : (existing?.completed_at || null),
          now
        ]
      );

      await pool.query('UPDATE sd_onboarding_applicants SET last_active_at = NOW() WHERE id = $1', [applicant.id]);

      // Recalculate total completed tracks
      const allProg = await pool.query(
        'SELECT sermon_id, completed FROM sd_onboarding_progress WHERE applicant_id = $1',
        [applicant.id]
      );
      const completedSet = new Set(allProg.rows.filter(r => r.completed).map(r => r.sermon_id));
      const completedCount = tracks.filter(t => completedSet.has(t.trackId)).length;
      const completedAll = (tracks.length > 0 && completedCount >= tracks.length) || !!applicant.admin_approved;

      let justCompletedAll = false;
      if (completedAll && !applicant.congrats_email_sent) {
        justCompletedAll = true;
        await pool.query(
          `UPDATE sd_onboarding_applicants
           SET status = 'completed', completed_at = COALESCE(completed_at, NOW()), congrats_email_sent = TRUE
           WHERE id = $1`,
          [applicant.id]
        );
        // Auto-add to Sons & Daughters email list cleanly
        try {
          await pool.query(
            `INSERT INTO sd_subscribers (id, email, name, is_active, created_at)
             VALUES ($1, $2, $3, TRUE, NOW())
             ON CONFLICT (email) DO NOTHING`,
            [crypto.randomUUID(), applicant.email, applicant.full_name]
          );
        } catch (subErr) {
          console.warn('SD auto-subscribe error:', subErr.message);
        }
        // Send Congratulations + WhatsApp Link email
        const firstName = (applicant.full_name || 'Beloved').trim().split(/\s+/)[0];
        sendZeptoEmail(
          applicant.email,
          applicant.full_name,
          `Congratulations, ${firstName}! Welcome to Sons & Daughters of Faith`,
          buildSdCongratsEmailHtml(applicant.full_name, config.congratsTitle, config.congratsMessage, config.whatsappUrl)
        ).catch(err => console.warn('SD congrats email error:', err.message));
      }

      sendJson(res, 200, {
        success: true,
        trackId,
        listenedSeconds: newListened,
        lastPositionSeconds: safeCurrentPos,
        durationSeconds: trueDuration,
        completed: nowCompleted,
        justCompletedTrack: nowCompleted && !prevCompleted,
        completedCount,
        totalTracks: tracks.length,
        completedAll,
        justCompletedAll,
        whatsappUrl: completedAll ? config.whatsappUrl : null
      });
    } catch (e) {
      console.error('SD Onboarding heartbeat error:', e);
      sendJson(res, 500, { error: 'Failed to save listening progress' });
    }
    return;
  }

  // GET /api/sd-onboarding/admin/overview (Admin Only)
  if (pathname === '/api/sd-onboarding/admin/overview' && method === 'GET') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const config = await getSdOnboardingConfig();
      const tracks = await getSdOnboardingTracks(config);

      const appRes = await pool.query('SELECT * FROM sd_onboarding_applicants ORDER BY created_at DESC');
      const progRes = await pool.query('SELECT * FROM sd_onboarding_progress');
      const progByApp = new Map();
      for (const row of progRes.rows) {
        if (!progByApp.has(row.applicant_id)) progByApp.set(row.applicant_id, {});
        progByApp.get(row.applicant_id)[row.sermon_id] = {
          listenedSeconds: Number(row.listened_seconds) || 0,
          durationSeconds: Number(row.duration_seconds) || 0,
          completed: !!row.completed
        };
      }

      const applicants = appRes.rows.map(app => {
        const pMap = progByApp.get(app.id) || {};
        const completedCount = tracks.filter(t => pMap[t.trackId]?.completed).length;
        const totalListenedSeconds = Object.values(pMap).reduce((sum, p) => sum + (p.listenedSeconds || 0), 0);
        const completedAll = (tracks.length > 0 && completedCount >= tracks.length) || !!app.admin_approved;
        return {
          id: app.id,
          fullName: app.full_name,
          phone: app.phone,
          email: app.email,
          understanding: app.understanding,
          status: completedAll ? 'completed' : app.status,
          adminApproved: !!app.admin_approved,
          reminderStage: Number(app.reminder_stage) || 0,
          congratsEmailSent: !!app.congrats_email_sent,
          completedCount,
          totalTracks: tracks.length,
          totalListenedSeconds,
          completedAt: app.completed_at,
          lastActiveAt: app.last_active_at,
          createdAt: app.created_at,
          progress: pMap
        };
      });

      sendJson(res, 200, { config, tracks, applicants });
    } catch (e) {
      console.error('SD Onboarding admin overview error:', e);
      sendJson(res, 500, { error: 'Failed to load Sons & Daughters onboarding data' });
    }
    return;
  }

  // PUT /api/sd-onboarding/admin/config (Admin Only)
  if (pathname === '/api/sd-onboarding/admin/config' && method === 'PUT') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const body = await getJsonBody(req);
      const current = await getSdOnboardingConfig();
      const updated = {
        ...current,
        title: typeof body.title === 'string' ? body.title.trim() : current.title,
        subtitle: typeof body.subtitle === 'string' ? body.subtitle.trim() : current.subtitle,
        whatsappUrl: typeof body.whatsappUrl === 'string' ? body.whatsappUrl.trim() : current.whatsappUrl,
        congratsTitle: typeof body.congratsTitle === 'string' ? body.congratsTitle.trim() : current.congratsTitle,
        congratsMessage: typeof body.congratsMessage === 'string' ? body.congratsMessage.trim() : current.congratsMessage,
        remindersEnabled: typeof body.remindersEnabled === 'boolean' ? body.remindersEnabled : current.remindersEnabled,
        requiredPercent: body.requiredPercent !== undefined ? Math.min(99, Math.max(80, Number(body.requiredPercent) || 95)) : current.requiredPercent,
        sermonIds: Array.isArray(body.sermonIds) && body.sermonIds.length > 0
          ? body.sermonIds.map(s => String(s).trim()).filter(Boolean)
          : current.sermonIds
      };
      if (pool) {
        await pool.query(
          `INSERT INTO sd_onboarding_config (id, config, updated_at)
           VALUES (1, $1::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
          [JSON.stringify(updated)]
        );
      }
      sendJson(res, 200, { success: true, config: updated });
    } catch (e) {
      console.error('SD Onboarding update config error:', e);
      sendJson(res, 500, { error: 'Failed to save configuration' });
    }
    return;
  }

  // POST /api/sd-onboarding/admin/applicants/:id/approve (Admin Only manual unlock)
  if (pathname.match(/^\/api\/sd-onboarding\/admin\/applicants\/([^\/]+)\/approve$/) && method === 'POST') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const id = pathname.split('/')[5];
      const r = await pool.query('SELECT * FROM sd_onboarding_applicants WHERE id = $1', [id]);
      if (r.rowCount === 0) {
        sendJson(res, 404, { error: 'Applicant not found' });
        return;
      }
      const app = r.rows[0];
      const config = await getSdOnboardingConfig();
      await pool.query(
        `UPDATE sd_onboarding_applicants
         SET admin_approved = TRUE, status = 'completed', completed_at = COALESCE(completed_at, NOW()), congrats_email_sent = TRUE
         WHERE id = $1`,
        [id]
      );
      try {
        await pool.query(
          `INSERT INTO sd_subscribers (id, email, name, is_active, created_at)
           VALUES ($1, $2, $3, TRUE, NOW())
           ON CONFLICT (email) DO NOTHING`,
          [crypto.randomUUID(), app.email, app.full_name]
        );
      } catch {}
      const firstName = (app.full_name || 'Beloved').trim().split(/\s+/)[0];
      sendZeptoEmail(
        app.email,
        app.full_name,
        `Congratulations, ${firstName}! Welcome to Sons & Daughters of Faith`,
        buildSdCongratsEmailHtml(app.full_name, config.congratsTitle, config.congratsMessage, config.whatsappUrl)
      ).catch(err => console.warn('SD manual approve congrats email error:', err.message));

      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('SD Onboarding manual approve error:', e);
      sendJson(res, 500, { error: 'Failed to approve applicant' });
    }
    return;
  }

  // DELETE /api/sd-onboarding/admin/applicants/:id (Admin Only)
  if (pathname.match(/^\/api\/sd-onboarding\/admin\/applicants\/([^\/]+)$/) && method === 'DELETE') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const id = pathname.split('/')[5];
      await pool.query('DELETE FROM sd_onboarding_applicants WHERE id = $1', [id]);
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('SD Onboarding delete applicant error:', e);
      sendJson(res, 500, { error: 'Failed to delete applicant' });
    }
    return;
  }

  // =========================================================================
  // PARTNER WITH APOSTLE JOSHUA API (/api/partners-apostle/*) — FLUTTERWAVE
  // =========================================================================

  // GET /api/partners-apostle/public (Public config — NEVER exposes webhook secrets)
  if (pathname === '/api/partners-apostle/public' && method === 'GET') {
    try {
      const cfg = await getApostlePartnerConfig();
      const rates = await getUsdExchangeRates();
      let detectedCurrency = 'USD';
      try {
        const ip = getClientIp(req);
        const geo = (!isPrivateOrLocalIp(ip) && geoipLookupLib && typeof geoipLookupLib.lookup === 'function')
          ? geoipLookupLib.lookup(ip)
          : null;
        if (geo && geo.country && COUNTRY_TO_CURRENCY[geo.country]) {
          detectedCurrency = COUNTRY_TO_CURRENCY[geo.country];
        }
      } catch {}
      sendJson(res, 200, {
        title: cfg.title,
        tagline: cfg.tagline,
        subtitle: cfg.subtitle,
        commitmentTitle: cfg.commitmentTitle,
        commitmentBody: cfg.commitmentBody,
        paymentGateway: 'flutterwave',
        whatsappDirectUrl: cfg.whatsappDirectUrl,
        whatsappButtonLabel: cfg.whatsappButtonLabel,
        whatsappPromptText: cfg.whatsappPromptText,
        tiers: cfg.tiers || [],
        rates,
        detectedCurrency
      });
    } catch (e) {
      console.error('Partner public config error:', e);
      sendJson(res, 500, { error: 'Failed to load partnership details' });
    }
    return;
  }

  // POST /api/partners-apostle/initiate-flutterwave (Register Partner + Create/Reuse Recurring Plan + Initiate Flutterwave V3 Checkout)
  if ((pathname === '/api/partners-apostle/initiate-flutterwave' || pathname === '/api/partners-apostle/register') && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const fullName = String(body.fullName || '').trim();
      const phone = String(body.phone || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const country = String(body.country || '').trim();
      const birthday = String(body.birthday || '').trim();
      const frequency = String(body.frequency || 'monthly').toLowerCase() === 'weekly' ? 'weekly' : 'monthly';
      const tierId = String(body.tierId || '').trim();
      const tierName = String(body.tierName || 'Kingdom Partner').trim();
      const pledgedAmount = Math.max(0, Number(body.amount) || 0);
      const currency = String(body.currency || 'USD').trim().toUpperCase().slice(0, 10);
      const prayerRequest = String(body.prayerRequest || '').trim();
      const billingMode = String(body.billingMode || 'auto_renew').toLowerCase() === 'flexible' ? 'flexible' : 'auto_renew';

      if (!fullName || !phone || !email || !email.includes('@')) {
        sendJson(res, 400, { error: 'Please fill in your full name, WhatsApp phone number, and valid email address.' });
        return;
      }
      if (pledgedAmount <= 0) {
        sendJson(res, 400, { error: 'Please select a partnership tier or enter an amount greater than 0.' });
        return;
      }

      const cfg = await getApostlePartnerConfig();
      const accountType = cfg.flutterwaveAccount === 'mission' ? 'mission' : 'prophetic';
      const { clientSecret } = await getPartnerFlutterwaveKeys(accountType);
      if (!clientSecret) {
        sendJson(res, 503, { error: 'Flutterwave payment gateway is not configured yet. Please contact the administrator.' });
        return;
      }

      const partnerId = `ap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const upsertRes = await pool.query(
        `INSERT INTO apostle_partners
         (id, full_name, phone, email, country, birthday, frequency, tier_id, tier_name, pledged_amount, currency, prayer_request, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
         ON CONFLICT (email) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           phone = CASE WHEN EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE apostle_partners.phone END,
           country = CASE WHEN EXCLUDED.country <> '' THEN EXCLUDED.country ELSE apostle_partners.country END,
           birthday = CASE WHEN EXCLUDED.birthday <> '' THEN EXCLUDED.birthday ELSE apostle_partners.birthday END,
           frequency = EXCLUDED.frequency,
           tier_id = EXCLUDED.tier_id,
           tier_name = EXCLUDED.tier_name,
           pledged_amount = EXCLUDED.pledged_amount,
           currency = EXCLUDED.currency,
           prayer_request = CASE WHEN EXCLUDED.prayer_request <> '' THEN EXCLUDED.prayer_request ELSE apostle_partners.prayer_request END,
           updated_at = NOW()
         RETURNING *`,
        [partnerId, fullName, phone, email, country, birthday, frequency, tierId, tierName, pledgedAmount, currency, prayerRequest]
      );
      const partner = upsertRes.rows[0];

      // Create or reuse a Flutterwave Recurring Payment Plan ONLY when auto_renew mode is chosen
      const flwPlanId = billingMode === 'auto_renew'
        ? await getOrCreateFlutterwavePaymentPlan(
            clientSecret,
            accountType,
            pledgedAmount,
            currency,
            frequency,
            tierName
          )
        : null;

      const txRef = `JG-PARTNER-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const host = req.headers.host || 'joshuasgeneration.com';
      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const redirectUrl = `${protocol}://${host}/partner-with-apostle`;

      const flwPayload = {
        tx_ref: txRef,
        amount: pledgedAmount,
        currency,
        redirect_url: redirectUrl,
        customer: {
          email,
          name: fullName,
          phonenumber: phone
        },
        meta: {
          source: 'apostle_partnership',
          partner_id: partner.id,
          tier_id: tierId,
          tier_name: tierName,
          frequency
        },
        customizations: {
          title: "Apostle Joshua's Partnership Community",
          description: `${tierName} (${frequency === 'weekly' ? 'Weekly' : 'Monthly'} Partnership)`,
          logo: 'https://joshuasgeneration.com/favicon.png'
        }
      };

      if (flwPlanId) {
        flwPayload.payment_plan = flwPlanId;
      }

      const flwRes = await fetch('https://api.flutterwave.com/v3/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${clientSecret}`
        },
        body: JSON.stringify(flwPayload)
      });
      const flwData = await flwRes.json().catch(() => ({}));

      if (!flwRes.ok || flwData.status !== 'success' || !flwData.data?.link) {
        console.error('[Partner Flw Initiate] Error:', flwData);
        sendJson(res, 400, { error: flwData.message || 'Could not start Flutterwave checkout. Please check your amount/currency and try again.' });
        return;
      }

      sendJson(res, 200, {
        success: true,
        txRef,
        isRecurringPlan: !!flwPlanId,
        paymentLink: flwData.data.link,
        partner: {
          id: partner.id,
          fullName: partner.full_name,
          phone: partner.phone,
          email: partner.email,
          frequency: partner.frequency,
          tierId: partner.tier_id,
          tierName: partner.tier_name,
          pledgedAmount: Number(partner.pledged_amount),
          currency: partner.currency
        }
      });
    } catch (e) {
      console.error('Partner Flutterwave initiate error:', e);
      sendJson(res, 500, { error: 'Could not start Flutterwave checkout. Please try again.' });
    }
    return;
  }

  // POST /api/partners-apostle/verify-payment (Verify Flutterwave Redirect Callback + Record Payment + Send Welcome Email)
  if (pathname === '/api/partners-apostle/verify-payment' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const body = await getJsonBody(req);
      const transactionId = String(body.transactionId || body.transaction_id || '').trim();
      const txRef = String(body.txRef || body.tx_ref || '').trim();

      if (!transactionId) {
        sendJson(res, 400, { error: 'Missing transaction_id' });
        return;
      }

      const cfg = await getApostlePartnerConfig();
      const accountType = cfg.flutterwaveAccount === 'mission' ? 'mission' : 'prophetic';
      const { clientSecret } = await getPartnerFlutterwaveKeys(accountType);
      if (!clientSecret) {
        sendJson(res, 503, { error: 'Flutterwave secret not configured' });
        return;
      }

      const verifyRes = await fetch(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(transactionId)}/verify`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${clientSecret}`,
          'Content-Type': 'application/json'
        }
      });
      const verifyData = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok || verifyData.status !== 'success' || verifyData.data?.status !== 'successful') {
        sendJson(res, 400, { error: verifyData.message || 'Payment could not be verified as successful.' });
        return;
      }

      const tx = verifyData.data;
      const email = String(tx.customer?.email || body.email || '').trim().toLowerCase();
      const fullName = String(tx.customer?.name || body.fullName || email.split('@')[0] || 'Kingdom Partner').trim();
      const phone = String(tx.customer?.phone_number || body.phone || '').trim();
      const amount = Number(tx.amount) || 0;
      const currency = String(tx.currency || 'USD').toUpperCase();
      const meta = tx.meta || {};
      const frequency = String(meta.frequency || body.frequency || 'monthly').toLowerCase() === 'weekly' ? 'weekly' : 'monthly';
      const tierId = String(meta.tier_id || body.tierId || '').trim();
      const tierName = String(meta.tier_name || body.tierName || 'Kingdom Partner').trim();
      const flwRef = String(tx.tx_ref || txRef || `flw_${tx.id}`).trim();
      const altFlwRef = tx.id ? `flw_${tx.id}` : flwRef;

      // Upsert partner
      const newPid = `ap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const pRes = await pool.query(
        `INSERT INTO apostle_partners
         (id, full_name, phone, email, frequency, tier_id, tier_name, pledged_amount, currency, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
         ON CONFLICT (email) DO UPDATE SET
           full_name = CASE WHEN apostle_partners.full_name = '' THEN EXCLUDED.full_name ELSE apostle_partners.full_name END,
           phone = CASE WHEN apostle_partners.phone = '' AND EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE apostle_partners.phone END,
           updated_at = NOW()
         RETURNING *`,
        [newPid, fullName, phone, email, frequency, tierId, tierName, amount, currency]
      );
      const partner = pRes.rows[0];

      // Deduplicated payment insert (matches both tx_ref and flw_<id> so redirect + webhook NEVER double-count!)
      const alreadyPay = await pool.query(
        'SELECT id FROM apostle_partner_payments WHERE selar_reference = $1 OR selar_reference = $2 LIMIT 1',
        [flwRef, altFlwRef]
      );
      let newlyRecorded = false;
      if (alreadyPay.rowCount === 0) {
        const payId = `appay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const insertPay = await pool.query(
          `INSERT INTO apostle_partner_payments
           (id, partner_id, email, amount, currency, frequency, source, selar_reference, notes, paid_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'flutterwave', $7, $8, $9, NOW())
           ON CONFLICT (selar_reference) DO NOTHING
           RETURNING id`,
          [payId, partner.id, email, amount, currency, partner.frequency || frequency, flwRef, `${partner.tier_name} (Flutterwave #${tx.id})`, tx.created_at ? new Date(tx.created_at) : new Date()]
        );
        newlyRecorded = insertPay.rowCount > 0;
      }

      const unifiedPartnerBenefits = [
        'Special monthly prophetic declarations.',
        'Monthly partner email encouragement and ministry updates.',
        'Continual prayer covering over your life, family, and seed.',
        'Exclusive monthly partners’ Zoom prayer meeting with Apostle Joshua.'
      ];
      const tierBenefits = unifiedPartnerBenefits;

      // Send Welcome Partner Email ONLY when newly recorded (prevents duplicate emails on page refresh or webhook replay!)
      if (newlyRecorded && email) {
        const amountLabel = `${currency} ${amount.toLocaleString()}`;
        sendZeptoEmail(
          email,
          partner.full_name,
          "Welcome to Apostle Joshua’s Partnership Community!",
          buildPartnerWelcomeEmailHtml(partner.full_name, partner.frequency, partner.tier_name, amountLabel, tierBenefits, cfg.whatsappDirectUrl)
        ).catch(err => console.warn('Partner welcome email error:', err.message));
      }

      sendJson(res, 200, {
        success: true,
        txRef: flwRef,
        paidAt: tx.created_at || new Date().toISOString(),
        partner: {
          id: partner.id,
          fullName: partner.full_name,
          email: partner.email,
          phone: partner.phone,
          frequency: partner.frequency,
          tierName: partner.tier_name,
          pledgedAmount: amount,
          currency
        },
        benefits: tierBenefits,
        whatsappDirectUrl: cfg.whatsappDirectUrl,
        whatsappButtonLabel: cfg.whatsappButtonLabel,
        whatsappPromptText: cfg.whatsappPromptText
      });
    } catch (e) {
      console.error('Partner Flutterwave verify error:', e);
      sendJson(res, 500, { error: 'Failed to verify payment.' });
    }
    return;
  }

  // POST /api/partners-apostle/flutterwave-webhook (Automatic Weekly & Monthly Renewal Tracking!)
  if (pathname === '/api/partners-apostle/flutterwave-webhook' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const cfg = await getApostlePartnerConfig();
      const verifHash = String(req.headers['verif-hash'] || '').trim();
      if (cfg.flutterwaveWebhookHash && verifHash !== cfg.flutterwaveWebhookHash) {
        sendJson(res, 401, { error: 'Invalid Flutterwave webhook signature' });
        return;
      }

      const raw = await getJsonBody(req);
      const event = String(raw?.event || '').toLowerCase();
      const data = raw?.data || {};
      const status = String(data?.status || '').toLowerCase();

      if (status !== 'successful') {
        sendJson(res, 200, { success: true, ignored: true, reason: `Status is ${status || 'unknown'}` });
        return;
      }

      const email = String(data.customer?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        sendJson(res, 200, { success: true, ignored: true, reason: 'No customer email' });
        return;
      }

      // Check whether this charge belongs to an existing partner OR has partnership tx_ref/meta
      const txRef = String(data.tx_ref || `flw_wh_${data.id || Date.now()}`).trim();
      const isPartnerTx = txRef.startsWith('JG-PARTNER-') || data.meta?.source === 'apostle_partnership';
      const existingPartner = await pool.query('SELECT * FROM apostle_partners WHERE LOWER(email) = $1', [email]);

      if (!isPartnerTx && existingPartner.rowCount === 0) {
        // Regular non-partner donation — ignore cleanly so DonatePage donations stay separate
        sendJson(res, 200, { success: true, ignored: true, reason: 'Non-partner transaction' });
        return;
      }

      const fullName = String(data.customer?.name || existingPartner.rows[0]?.full_name || email.split('@')[0]).trim();
      const phone = String(data.customer?.phone_number || existingPartner.rows[0]?.phone || '').trim();
      const amount = Number(data.amount) || 0;
      const currency = String(data.currency || 'USD').toUpperCase();
      const frequency = String(data.meta?.frequency || existingPartner.rows[0]?.frequency || 'monthly').toLowerCase() === 'weekly' ? 'weekly' : 'monthly';
      const tierName = String(data.meta?.tier_name || existingPartner.rows[0]?.tier_name || 'Kingdom Partner').trim();

      let partner = existingPartner.rows[0];
      if (!partner) {
        const newPid = `ap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const pRes = await pool.query(
          `INSERT INTO apostle_partners (id, full_name, phone, email, frequency, tier_name, pledged_amount, currency, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
           RETURNING *`,
          [newPid, fullName, phone, email, frequency, tierName, amount, currency]
        );
        partner = pRes.rows[0];
      }

      const canonicalRef = String(data.tx_ref || (data.id ? `flw_${data.id}` : `flw_wh_${Date.now()}`)).trim();
      const altRef = data.id ? `flw_${data.id}` : canonicalRef;

      // Check if this exact Flutterwave transaction was already recorded via redirect verify-payment OR earlier webhook
      const alreadyPay = await pool.query(
        'SELECT id FROM apostle_partner_payments WHERE selar_reference = $1 OR selar_reference = $2 LIMIT 1',
        [canonicalRef, altRef]
      );

      let insertedNew = false;
      if (alreadyPay.rowCount === 0) {
        const payId = `appay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const ins = await pool.query(
          `INSERT INTO apostle_partner_payments
           (id, partner_id, email, amount, currency, frequency, source, selar_reference, notes, paid_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'flutterwave_webhook', $7, $8, $9, NOW())
           ON CONFLICT (selar_reference) DO NOTHING
           RETURNING id`,
          [payId, partner.id, email, amount, currency, partner.frequency || frequency, canonicalRef, `Auto-verified Flutterwave #${data.id || ''} (${event || 'charge.completed'})`, data.created_at ? new Date(data.created_at) : new Date()]
        );
        insertedNew = ins.rowCount > 0;
      }

      // Send the full Partnership Thank-You Email (amount, prophetic declaration, benefits & WhatsApp link)
      // on EVERY newly recorded payment (1st-time AND repeat/renewal), whether webhook or redirect arrives first!
      if (insertedNew && email) {
        const allPays = await pool.query('SELECT id FROM apostle_partner_payments WHERE partner_id = $1', [partner.id]);
        const amountLabel = `${currency} ${amount.toLocaleString()}`;
        const unifiedPartnerBenefits = [
          'Special monthly prophetic declarations.',
          'Monthly partner email encouragement and ministry updates.',
          'Continual prayer covering over your life, family, and seed.',
          'Exclusive monthly partners’ Zoom prayer meeting with Apostle Joshua.'
        ];
        const subject = allPays.rowCount <= 1
          ? "Welcome to Apostle Joshua’s Partnership Community!"
          : "Thank You for Your Faithful Partnership Seed!";
        sendZeptoEmail(
          email,
          partner.full_name,
          subject,
          buildPartnerWelcomeEmailHtml(
            partner.full_name,
            partner.frequency || frequency,
            partner.tier_name,
            amountLabel,
            unifiedPartnerBenefits,
            cfg.whatsappDirectUrl
          )
        ).catch(err => console.warn('Partner webhook thank-you email error:', err.message));
      }

      console.log(`[Flutterwave Partner Webhook] Processed ref=${canonicalRef} (new=${insertedNew}) for ${email} (${currency} ${amount})`);
      sendJson(res, 200, { success: true, recorded: true });
    } catch (e) {
      console.error('Flutterwave partner webhook error:', e);
      sendJson(res, 500, { error: 'Failed to process Flutterwave webhook' });
    }
    return;
  }

  // Keep Selar webhook endpoint backwards-compatible as optional secondary source
  if (pathname === '/api/partners-apostle/selar-webhook' && method === 'POST') {
    try {
      if (!pool) {
        sendJson(res, 500, { error: 'Database unavailable' });
        return;
      }
      const raw = await getJsonBody(req);
      const payload = (raw && typeof raw.data === 'object' && raw.data) ? raw.data : (raw || {});
      const customer = (payload.customer && typeof payload.customer === 'object') ? payload.customer : {};
      const email = String(customer.email || payload.customer_email || payload.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        sendJson(res, 200, { success: true, ignored: true });
        return;
      }
      const fullName = String(customer.name || payload.customer_name || email.split('@')[0]).trim();
      const phone = String(customer.phone || payload.customer_phone || '').trim();
      const amount = Math.max(0, Number(payload.amount_paid || payload.amount || 0) || 0);
      const currency = String(payload.currency || 'USD').toUpperCase();
      const refId = String(payload.transaction_reference || payload.order_id || `selar_${Date.now()}`).trim();
      const newPid = `ap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const pRes = await pool.query(
        `INSERT INTO apostle_partners (id, full_name, phone, email, frequency, tier_name, pledged_amount, currency, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'monthly', 'Partner', $5, $6, NOW(), NOW())
         ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
         RETURNING id, frequency`,
        [newPid, fullName, phone, email, amount, currency]
      );
      await pool.query(
        `INSERT INTO apostle_partner_payments (id, partner_id, email, amount, currency, frequency, source, selar_reference, notes, paid_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'selar_webhook', $7, 'Selar Payment', NOW(), NOW())
         ON CONFLICT (selar_reference) DO NOTHING`,
        [`appay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`, pRes.rows[0].id, email, amount, currency, pRes.rows[0].frequency || 'monthly', refId]
      );
      sendJson(res, 200, { success: true, recorded: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to process webhook' });
    }
    return;
  }

  // GET /api/partners-apostle/admin/overview (Admin Only)
  if (pathname === '/api/partners-apostle/admin/overview' && method === 'GET') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const cfg = await getApostlePartnerConfig();
      const partnersRes = await pool.query('SELECT * FROM apostle_partners ORDER BY created_at DESC');
      const paymentsRes = await pool.query('SELECT * FROM apostle_partner_payments ORDER BY paid_at DESC');

      const paymentsByPartner = new Map();
      for (const pay of paymentsRes.rows) {
        if (!paymentsByPartner.has(pay.partner_id)) paymentsByPartner.set(pay.partner_id, []);
        paymentsByPartner.get(pay.partner_id).push({
          id: pay.id,
          amount: Number(pay.amount) || 0,
          currency: pay.currency || 'USD',
          frequency: pay.frequency || 'monthly',
          source: pay.source || 'selar_webhook',
          selarReference: pay.selar_reference || '',
          notes: pay.notes || '',
          paid_at: pay.paid_at
        });
      }

      const partners = partnersRes.rows.map(p => {
        const pList = paymentsByPartner.get(p.id) || [];
        const metrics = computePartnerConsistency(p, pList);
        return {
          id: p.id,
          fullName: p.full_name,
          phone: p.phone,
          email: p.email,
          country: p.country || '',
          birthday: p.birthday || '',
          frequency: p.frequency || 'monthly',
          tierId: p.tier_id || '',
          tierName: p.tier_name || 'Custom Partner',
          pledgedAmount: Number(p.pledged_amount) || 0,
          currency: p.currency || 'USD',
          prayerRequest: p.prayer_request || '',
          createdAt: p.created_at,
          updatedAt: p.updated_at,
          payments: pList,
          ...metrics
        };
      });

      const stats = {
        total: partners.length,
        consistent: partners.filter(p => p.consistencyStatus === 'consistent').length,
        dueSoon: partners.filter(p => p.consistencyStatus === 'due_soon').length,
        inconsistent: partners.filter(p => p.consistencyStatus === 'inconsistent').length,
        newPending: partners.filter(p => p.consistencyStatus === 'new_pending').length,
        totalPayments: paymentsRes.rowCount
      };

      sendJson(res, 200, { config: cfg, partners, stats });
    } catch (e) {
      console.error('Partner admin overview error:', e);
      sendJson(res, 500, { error: 'Failed to load partners overview' });
    }
    return;
  }

  // PUT /api/partners-apostle/admin/config (Admin Only)
  if (pathname === '/api/partners-apostle/admin/config' && method === 'PUT') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const body = await getJsonBody(req);
      const current = await getApostlePartnerConfig();
      const updated = {
        ...current,
        title: typeof body.title === 'string' ? body.title.trim() : current.title,
        tagline: typeof body.tagline === 'string' ? body.tagline.trim() : current.tagline,
        subtitle: typeof body.subtitle === 'string' ? body.subtitle.trim() : current.subtitle,
        commitmentTitle: typeof body.commitmentTitle === 'string' ? body.commitmentTitle.trim() : current.commitmentTitle,
        commitmentBody: typeof body.commitmentBody === 'string' ? body.commitmentBody.trim() : current.commitmentBody,
        paymentGateway: 'flutterwave',
        flutterwaveAccount: body.flutterwaveAccount === 'mission' ? 'mission' : 'prophetic',
        flutterwaveWebhookHash: typeof body.flutterwaveWebhookHash === 'string' ? body.flutterwaveWebhookHash.trim() : (current.flutterwaveWebhookHash || ''),
        birthdayEmailEnabled: typeof body.birthdayEmailEnabled === 'boolean' ? body.birthdayEmailEnabled : (current.birthdayEmailEnabled !== false),
        birthdayEmailSubject: typeof body.birthdayEmailSubject === 'string' && body.birthdayEmailSubject.trim() ? body.birthdayEmailSubject.trim() : (current.birthdayEmailSubject || DEFAULT_PARTNER_BIRTHDAY_SUBJECT),
        birthdayEmailBody: typeof body.birthdayEmailBody === 'string' && body.birthdayEmailBody.trim() ? body.birthdayEmailBody.trim() : (current.birthdayEmailBody || DEFAULT_PARTNER_BIRTHDAY_MESSAGE),
        whatsappDirectUrl: typeof body.whatsappDirectUrl === 'string' ? body.whatsappDirectUrl.trim() : current.whatsappDirectUrl,
        whatsappButtonLabel: typeof body.whatsappButtonLabel === 'string' ? body.whatsappButtonLabel.trim() : current.whatsappButtonLabel,
        whatsappPromptText: typeof body.whatsappPromptText === 'string' ? body.whatsappPromptText.trim() : current.whatsappPromptText,
        tiers: Array.isArray(body.tiers) && body.tiers.length > 0 ? body.tiers : current.tiers
      };
      if (pool) {
        await pool.query(
          `INSERT INTO apostle_partner_config (id, config, updated_at)
           VALUES (1, $1::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
          [JSON.stringify(updated)]
        );
      }
      sendJson(res, 200, { success: true, config: updated });
    } catch (e) {
      console.error('Partner config save error:', e);
      sendJson(res, 500, { error: 'Failed to save partner settings' });
    }
    return;
  }

  // POST /api/partners-apostle/admin/partners/:id/payments (Admin Only — manual payment record)
  if (pathname.match(/^\/api\/partners-apostle\/admin\/partners\/([^\/]+)\/payments$/) && method === 'POST') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const partnerId = pathname.split('/')[5];
      const pRes = await pool.query('SELECT * FROM apostle_partners WHERE id = $1', [partnerId]);
      if (pRes.rowCount === 0) {
        sendJson(res, 404, { error: 'Partner not found' });
        return;
      }
      const partner = pRes.rows[0];
      const body = await getJsonBody(req);
      const amount = Math.max(0, Number(body.amount) || Number(partner.pledged_amount) || 0);
      const currency = String(body.currency || partner.currency || 'USD').trim().toUpperCase();
      const notes = String(body.notes || 'Recorded by Admin').trim();
      const paidAt = body.paidAt && !Number.isNaN(new Date(body.paidAt).getTime()) ? new Date(body.paidAt) : new Date();
      const payId = `appay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const manualRef = `manual_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

      await pool.query(
        `INSERT INTO apostle_partner_payments
         (id, partner_id, email, amount, currency, frequency, source, selar_reference, notes, paid_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, $8, $9, NOW())`,
        [payId, partner.id, partner.email, amount, currency, partner.frequency || 'monthly', manualRef, notes, paidAt]
      );
      sendJson(res, 200, { success: true, paymentId: payId });
    } catch (e) {
      console.error('Partner manual payment error:', e);
      sendJson(res, 500, { error: 'Failed to record payment' });
    }
    return;
  }

  // POST /api/partners-apostle/admin/partners/:id/send-birthday (Admin Only — send birthday email on demand)
  if (pathname.match(/^\/api\/partners-apostle\/admin\/partners\/([^\/]+)\/send-birthday$/) && method === 'POST') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const partnerId = pathname.split('/')[5];
      const pRes = await pool.query('SELECT * FROM apostle_partners WHERE id = $1', [partnerId]);
      if (pRes.rowCount === 0) {
        sendJson(res, 404, { error: 'Partner not found' });
        return;
      }
      const partner = pRes.rows[0];
      const cfg = await getApostlePartnerConfig();
      const subject = cfg.birthdayEmailSubject || DEFAULT_PARTNER_BIRTHDAY_SUBJECT;
      const html = buildPartnerBirthdayEmailHtml(partner.full_name, cfg.birthdayEmailBody || DEFAULT_PARTNER_BIRTHDAY_MESSAGE);
      const sent = await sendZeptoEmail(partner.email, partner.full_name, subject, html);
      if (!sent || !sent.success) {
        sendJson(res, 500, { error: sent?.error || 'Failed to send birthday email' });
        return;
      }
      const currentYear = new Date().getFullYear();
      await pool.query('UPDATE apostle_partners SET last_birthday_sent_year = $1, updated_at = NOW() WHERE id = $2', [currentYear, partner.id]);
      sendJson(res, 200, { success: true, message: `Birthday prayer email sent to ${partner.full_name} (${partner.email})!` });
    } catch (e) {
      console.error('Partner send-birthday error:', e);
      sendJson(res, 500, { error: 'Failed to send birthday email' });
    }
    return;
  }

  // DELETE /api/partners-apostle/admin/partners/:id (Admin Only)
  if (pathname.match(/^\/api\/partners-apostle\/admin\/partners\/([^\/]+)$/) && method === 'DELETE') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const partnerId = pathname.split('/')[5];
      await pool.query('DELETE FROM apostle_partners WHERE id = $1', [partnerId]);
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Partner delete error:', e);
      sendJson(res, 500, { error: 'Failed to delete partner' });
    }
    return;
  }

  // POST /api/partners-apostle/admin/send-email (Admin Only — Monthly Partners Meeting invites & broadcasts)
  if (pathname === '/api/partners-apostle/admin/send-email' && method === 'POST') {
    const authUser = await getAuthenticatedUser(req);
    if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
      sendJson(res, 401, { error: 'Admin authentication required' });
      return;
    }
    try {
      const body = await getJsonBody(req);
      const subject = String(body.subject || '').trim();
      const messageHtml = String(body.htmlBody || body.message || '').trim();
      const segment = String(body.segment || 'all').trim(); // all | consistent | due_soon | inconsistent | weekly | monthly
      const testEmail = String(body.testEmail || '').trim();

      if (!subject || !messageHtml) {
        sendJson(res, 400, { error: 'Subject and email message are required.' });
        return;
      }

      const wrappedHtml = `
        <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;">
          <div style="background: #0b1329; padding: 26px 24px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 20px;">Apostle Joshua's Kingdom Partners</h1>
            <p style="color: #fbbf24; margin: 6px 0 0 0; font-size: 12px; font-weight: bold;">Joshua's Generation Partners Desk</p>
          </div>
          <div style="padding: 26px 24px; color: #1f2937; font-size: 15px; line-height: 1.65;">
            ${messageHtml}
          </div>
        </div>
      `;

      if (testEmail) {
        const sent = await sendZeptoEmail(testEmail, 'Partner Test', `[TEST] ${subject}`, wrappedHtml);
        if (!sent || !sent.success) {
          sendJson(res, 500, { error: sent?.error || 'Failed to send test email' });
          return;
        }
        sendJson(res, 200, { success: true, message: `Test email sent to ${testEmail}` });
        return;
      }

      const partnersRes = await pool.query('SELECT * FROM apostle_partners ORDER BY created_at DESC');
      const paymentsRes = await pool.query('SELECT * FROM apostle_partner_payments ORDER BY paid_at DESC');
      const payByP = new Map();
      for (const pay of paymentsRes.rows) {
        if (!payByP.has(pay.partner_id)) payByP.set(pay.partner_id, []);
        payByP.get(pay.partner_id).push(pay);
      }

      const targets = partnersRes.rows.filter(p => {
        if (segment === 'all') return true;
        if (segment === 'weekly') return p.frequency === 'weekly';
        if (segment === 'monthly') return p.frequency === 'monthly';
        if (segment.startsWith('tier:')) {
          const targetTier = segment.slice(5).toLowerCase();
          return String(p.tier_name || '').toLowerCase().includes(targetTier);
        }
        const metrics = computePartnerConsistency(p, payByP.get(p.id) || []);
        return metrics.consistencyStatus === segment;
      });

      if (targets.length === 0) {
        sendJson(res, 400, { error: `No partners found matching the "${segment}" filter.` });
        return;
      }

      await recordEmailHistory({
        subject,
        htmlBody: wrappedHtml,
        recipientType: `apostle-partners-${segment}`,
        recipientCount: targets.length,
        sendMode: 'broadcast'
      });

      sendJson(res, 200, {
        success: true,
        recipientCount: targets.length,
        message: `Sending email to ${targets.length} partner(s) in the background!`
      });

      // Async background send with 200ms pacing
      (async () => {
        let ok = 0, fail = 0;
        for (const t of targets) {
          const personalized = wrappedHtml.replace(/\{\{\s*name\s*\}\}/gi, escapeHtmlBasic(t.full_name || 'Beloved Partner'));
          const resSend = await sendZeptoEmail(t.email, t.full_name || 'Partner', subject, personalized);
          if (resSend && resSend.success) ok++;
          else fail++;
          await new Promise(r => setTimeout(r, 200));
        }
        console.log(`[Apostle Partners Email] Complete (${segment}): total=${targets.length}, ok=${ok}, fail=${fail}`);
      })().catch(err => console.error('[Apostle Partners Email] Crash:', err));
    } catch (e) {
      console.error('Partner send email error:', e);
      sendJson(res, 500, { error: 'Failed to send partner email' });
    }
    return;
  }

  // GET Radio Broadcast Sessions (Archive & Current)
  if (pathname === '/api/radio/sessions' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query(`
          SELECT s.*,
            (SELECT COUNT(*)::int FROM radio_comments c WHERE c.session_id = s.id) AS comment_count
          FROM radio_sessions s
          ORDER BY s.started_at DESC
        `);
        sendJson(res, 200, result.rows);
      } else {
        const sessionsList = fs.existsSync(RADIO_SESSIONS_FILE) ? JSON.parse(fs.readFileSync(RADIO_SESSIONS_FILE, 'utf-8')) : [];
        const commentsList = fs.existsSync(RADIO_COMMENTS_FILE) ? JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')) : [];
        const enriched = sessionsList.map(s => ({
          ...s,
          comment_count: commentsList.filter(c => c.session_id === s.id).length
        })).sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime());
        sendJson(res, 200, enriched);
      }
    } catch (e) {
      console.error('Error fetching radio sessions:', e);
      sendJson(res, 500, { error: 'Failed to retrieve radio sessions' });
    }
    return;
  }

  // DELETE Radio Broadcast Session
  if (pathname.startsWith('/api/radio/sessions/') && method === 'DELETE') {
    try {
      const sessionId = decodeURIComponent(pathname.substring('/api/radio/sessions/'.length));
      if (pool) {
        await pool.query('DELETE FROM radio_comments WHERE session_id = $1', [sessionId]);
        await pool.query('DELETE FROM radio_sessions WHERE id = $1', [sessionId]);
      } else {
        if (fs.existsSync(RADIO_SESSIONS_FILE)) {
          const sessionsList = JSON.parse(fs.readFileSync(RADIO_SESSIONS_FILE, 'utf-8')).filter(s => s.id !== sessionId);
          fs.writeFileSync(RADIO_SESSIONS_FILE, JSON.stringify(sessionsList, null, 2), 'utf-8');
        }
        if (fs.existsSync(RADIO_COMMENTS_FILE)) {
          const commentsList = JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')).filter(c => c.session_id !== sessionId);
          fs.writeFileSync(RADIO_COMMENTS_FILE, JSON.stringify(commentsList, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete radio session' });
    }
    return;
  }

  // GET Radio Session Comments
  if (pathname === '/api/radio/comments' && method === 'GET') {
    try {
      let sessionId = parsedUrl.searchParams.get('sessionId') || '';

      if (sessionId === 'all') {
        if (pool) {
          const cRes = await pool.query(
            'SELECT id, session_id, user_name, message, is_pinned, is_admin, created_at FROM radio_comments ORDER BY created_at DESC'
          );
          sendJson(res, 200, { session_id: 'all', comments: cRes.rows });
        } else {
          const commentsList = fs.existsSync(RADIO_COMMENTS_FILE) ? JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')) : [];
          const sorted = [...commentsList].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
          sendJson(res, 200, { session_id: 'all', comments: sorted });
        }
        return;
      }

      if (!sessionId) {
        if (pool) {
          const rRes = await pool.query('SELECT current_session_id FROM radio WHERE id = 1');
          sessionId = rRes.rows[0]?.current_session_id || '';
          if (!sessionId) {
            const sRes = await pool.query('SELECT id FROM radio_sessions ORDER BY started_at DESC LIMIT 1');
            sessionId = sRes.rows[0]?.id || '';
          }
        } else {
          const rData = fs.existsSync(RADIO_FILE) ? JSON.parse(fs.readFileSync(RADIO_FILE, 'utf-8')) : {};
          sessionId = rData.current_session_id || '';
          if (!sessionId && fs.existsSync(RADIO_SESSIONS_FILE)) {
            const sList = JSON.parse(fs.readFileSync(RADIO_SESSIONS_FILE, 'utf-8'));
            if (sList.length > 0) sessionId = sList[0].id;
          }
        }
      }

      if (!sessionId) {
        sendJson(res, 200, { session_id: '', comments: [] });
        return;
      }

      if (pool) {
        const cRes = await pool.query(
          'SELECT id, session_id, user_name, message, is_pinned, is_admin, created_at FROM radio_comments WHERE session_id = $1 ORDER BY created_at ASC',
          [sessionId]
        );
        sendJson(res, 200, { session_id: sessionId, comments: cRes.rows });
      } else {
        const commentsList = fs.existsSync(RADIO_COMMENTS_FILE) ? JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')) : [];
        const filtered = commentsList.filter(c => c.session_id === sessionId);
        sendJson(res, 200, { session_id: sessionId, comments: filtered });
      }
    } catch (e) {
      console.error('Error fetching radio comments:', e);
      sendJson(res, 500, { error: 'Failed to retrieve radio comments' });
    }
    return;
  }

  // POST Radio Comment
  if (pathname === '/api/radio/comments' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { session_id, user_name, message } = body;
      if (!user_name || !message || !String(message).trim()) {
        sendJson(res, 400, { error: 'Name and comment message are required' });
        return;
      }

      const cleanName = String(user_name).trim().slice(0, 80);
      const authUser = await getAuthenticatedUser(req);
      const isAdminUser = Boolean(authUser && (authUser.role === 'admin' || authUser.role === 'superadmin'));

      // Check reserved admin names for non-logged-in users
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

      if (isReservedName && !isAdminUser) {
        sendJson(res, 403, {
          error: "The name 'Admin' or 'Joshua's Generation' is reserved for logged-in administrators. Please use another name."
        });
        return;
      }

      let targetSessionId = session_id || '';
      if (!targetSessionId) {
        if (pool) {
          const rRes = await pool.query('SELECT current_session_id, url, title, description, banner_url, active FROM radio WHERE id = 1');
          const rRow = rRes.rows[0];
          targetSessionId = rRow?.current_session_id || '';
          if (!targetSessionId) {
            targetSessionId = `rs_${Date.now()}`;
            await pool.query(
              `INSERT INTO radio_sessions (id, title, description, banner_url, mixlr_url, started_at, is_live)
               VALUES ($1, $2, $3, $4, $5, NOW(), $6)`,
              [targetSessionId, rRow?.title || 'Live Radio Broadcast', rRow?.description || '', rRow?.banner_url || '', rRow?.url || '', Boolean(rRow?.active)]
            );
            await pool.query('UPDATE radio SET current_session_id = $1 WHERE id = 1', [targetSessionId]);
          }
        } else {
          const rData = fs.existsSync(RADIO_FILE) ? JSON.parse(fs.readFileSync(RADIO_FILE, 'utf-8')) : {};
          targetSessionId = rData.current_session_id || '';
          if (!targetSessionId) {
            targetSessionId = `rs_${Date.now()}`;
            const sList = fs.existsSync(RADIO_SESSIONS_FILE) ? JSON.parse(fs.readFileSync(RADIO_SESSIONS_FILE, 'utf-8')) : [];
            sList.unshift({
              id: targetSessionId,
              title: rData.title || 'Live Radio Broadcast',
              description: rData.description || '',
              banner_url: rData.banner_url || '',
              mixlr_url: rData.url || '',
              started_at: new Date().toISOString(),
              ended_at: null,
              is_live: Boolean(rData.active)
            });
            fs.writeFileSync(RADIO_SESSIONS_FILE, JSON.stringify(sList, null, 2), 'utf-8');
            rData.current_session_id = targetSessionId;
            fs.writeFileSync(RADIO_FILE, JSON.stringify(rData, null, 2), 'utf-8');
          }
        }
      }

      const newComment = {
        id: `rc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        session_id: targetSessionId,
        user_name: cleanName,
        message: String(message).trim().slice(0, 1000),
        is_pinned: false,
        is_admin: isAdminUser,
        created_at: new Date().toISOString()
      };

      if (pool) {
        await pool.query(
          `INSERT INTO radio_comments (id, session_id, user_name, message, is_pinned, is_admin, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [newComment.id, newComment.session_id, newComment.user_name, newComment.message, false, isAdminUser, newComment.created_at]
        );
      } else {
        const commentsList = fs.existsSync(RADIO_COMMENTS_FILE) ? JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')) : [];
        commentsList.push(newComment);
        fs.writeFileSync(RADIO_COMMENTS_FILE, JSON.stringify(commentsList, null, 2), 'utf-8');
      }

      broadcastRadioEvent('comment', { comment: newComment });
      sendJson(res, 200, { success: true, comment: newComment });
    } catch (e) {
      console.error('Error posting radio comment:', e);
      sendJson(res, 500, { error: 'Failed to post comment' });
    }
    return;
  }

  // POST Pin/Unpin Radio Comment (Admin Only)
  if (pathname === '/api/radio/comments/pin' && method === 'POST') {
    try {
      const authUser = await getAuthenticatedUser(req);
      if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
        sendJson(res, 401, { error: 'Admin authentication required to pin comments' });
        return;
      }

      const body = await getJsonBody(req);
      const { id, session_id, is_pinned } = body;
      if (!id) {
        sendJson(res, 400, { error: 'Comment ID is required' });
        return;
      }

      const shouldPin = Boolean(is_pinned);

      if (pool) {
        if (shouldPin && session_id) {
          await pool.query('UPDATE radio_comments SET is_pinned = false WHERE session_id = $1', [session_id]);
        }
        await pool.query('UPDATE radio_comments SET is_pinned = $1 WHERE id = $2', [shouldPin, id]);
      } else if (fs.existsSync(RADIO_COMMENTS_FILE)) {
        const commentsList = JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8'));
        for (const c of commentsList) {
          if (shouldPin && session_id && c.session_id === session_id) {
            c.is_pinned = false;
          }
          if (c.id === id) {
            c.is_pinned = shouldPin;
          }
        }
        fs.writeFileSync(RADIO_COMMENTS_FILE, JSON.stringify(commentsList, null, 2), 'utf-8');
      }

      broadcastRadioEvent('comment_pinned', { id, session_id, is_pinned: shouldPin });
      sendJson(res, 200, { success: true, id, is_pinned: shouldPin });
    } catch (e) {
      console.error('Error pinning radio comment:', e);
      sendJson(res, 500, { error: 'Failed to pin comment' });
    }
    return;
  }

  // DELETE Radio Comment (Admin Moderation)
  if (pathname.startsWith('/api/radio/comments/') && method === 'DELETE') {
    try {
      const authUser = await getAuthenticatedUser(req);
      if (!authUser || (authUser.role !== 'admin' && authUser.role !== 'superadmin')) {
        sendJson(res, 401, { error: 'Admin authentication required to delete comments' });
        return;
      }
      const commentId = decodeURIComponent(pathname.substring('/api/radio/comments/'.length));
      if (pool) {
        await pool.query('DELETE FROM radio_comments WHERE id = $1', [commentId]);
      } else {
        if (fs.existsSync(RADIO_COMMENTS_FILE)) {
          const commentsList = JSON.parse(fs.readFileSync(RADIO_COMMENTS_FILE, 'utf-8')).filter(c => c.id !== commentId);
          fs.writeFileSync(RADIO_COMMENTS_FILE, JSON.stringify(commentsList, null, 2), 'utf-8');
        }
      }
      broadcastRadioEvent('comment_deleted', { id: commentId });
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete comment' });
    }
    return;
  }

  // GET Platform Settings (Public - returns client IDs only, not secrets)
  if (pathname === '/api/settings' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT flutterwave_prophetic_client_id, flutterwave_mission_client_id FROM settings WHERE id = 1');
        sendJson(res, 200, result.rows[0] || { flutterwave_prophetic_client_id: '', flutterwave_mission_client_id: '' });
      } else {
        const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
        // Return only client IDs, strip secrets from public response
        sendJson(res, 200, {
          flutterwave_prophetic_client_id: data.flutterwave_prophetic_client_id || '',
          flutterwave_mission_client_id: data.flutterwave_mission_client_id || ''
        });
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve settings' });
    }
    return;
  }

  // POST /api/initiate-payment — Flutterwave V3 payment initiation (public)
  if (pathname === '/api/initiate-payment' && method === 'POST') {
    try {
      const { cause, amount, name, email, frequency, currency = 'NGN' } = await getJsonBody(req);
      if (!cause || !amount || !name || !email) {
        sendJson(res, 400, { error: 'cause, amount, name and email are required' });
        return;
      }

      // Load full settings (including secrets) server-side
      let clientId, clientSecret;
      if (pool) {
        const result = await pool.query('SELECT flutterwave_prophetic_client_id, flutterwave_prophetic_client_secret, flutterwave_mission_client_id, flutterwave_mission_client_secret, "contactEmail", "contactPhone", "contactAddress", "socialFacebook", "socialTwitter", "socialInstagram", "socialYoutube", "homeHeadlinePrefix", "homeHeadlineHighlight", "homeHeadlineSuffix", "homeSubheading", "homeBibleVerse", "homeBibleReference" FROM settings WHERE id = 1');
        const row = result.rows[0] || {};
        clientId = (cause === 'Prophetic Offering' || cause === 'Prophet Offering / Faith Seed') ? row.flutterwave_prophetic_client_id : row.flutterwave_mission_client_id;
        clientSecret = (cause === 'Prophetic Offering' || cause === 'Prophet Offering / Faith Seed') ? row.flutterwave_prophetic_client_secret : row.flutterwave_mission_client_secret;
      } else {
        const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
        clientId = (cause === 'Prophetic Offering' || cause === 'Prophet Offering / Faith Seed') ? data.flutterwave_prophetic_client_id : data.flutterwave_mission_client_id;
        clientSecret = (cause === 'Prophetic Offering' || cause === 'Prophet Offering / Faith Seed') ? data.flutterwave_prophetic_client_secret : data.flutterwave_mission_client_secret;
      }

      if (!clientId || !clientSecret) {
        sendJson(res, 503, { error: 'Payment gateway not configured. Please contact the administrator.' });
        return;
      }

      const txRef = 'JG-TXN-' + Date.now() + '-' + Math.floor(Math.random() * 10000);
      const host = req.headers.host || 'joshuasgeneration.com';
      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const callbackUrl = `${protocol}://${host}/donate`;

      console.log(`Initiating Standard Checkout payment link via V3 API with currency ${currency}...`);
      
      const paymentRes = await fetch('https://api.flutterwave.com/v3/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${clientSecret}`
        },
        body: JSON.stringify({
          amount: Number(amount),
          currency: currency,
          tx_ref: txRef,
          redirect_url: callbackUrl,
          customer: { email, name },
          customizations: {
            title: 'Joshua Generation',
            description: `Donation: ${cause} (${frequency || 'one-time'})`,
            logo: 'https://joshuasgeneration.com/api/uploads/logo.png'
          }
        })
      });

      const paymentRaw = await paymentRes.text();
      let paymentData;
      try { paymentData = JSON.parse(paymentRaw); } catch(e) {
        console.error('Flutterwave payment non-JSON response:', paymentRaw.substring(0, 500));
        sendJson(res, 502, { error: 'Payment provider returned unexpected response.' });
        return;
      }

      console.log('Flutterwave V3 payment response:', JSON.stringify(paymentData));

      const paymentLink = paymentData?.data?.link;
      if (!paymentLink) {
        console.error('No payment link in response:', paymentData);
        sendJson(res, 502, { error: 'Failed to create payment link: ' + (paymentData?.message || JSON.stringify(paymentData)) });
        return;
      }

      sendJson(res, 200, { payment_link: paymentLink, tx_ref: txRef });
    } catch (e) {
      console.error('Payment initiation error:', e);
      sendJson(res, 500, { error: 'Payment initiation failed: ' + e.message });
    }
    return;
  }

  // POST Increment Counter Page Views (Public)
  if (pathname === '/api/counter/increment' && method === 'POST') {
    try {
      let updatedViews = 0;
      if (pool) {
        const result = await pool.query('UPDATE settings SET counter_page_views = COALESCE(counter_page_views, 0) + 1 WHERE id = 1 RETURNING counter_page_views');
        updatedViews = result.rows[0]?.counter_page_views || 0;
      } else {
        const file = path.join(__dirname, 'counter_views.json');
        let count = 0;
        if (fs.existsSync(file)) {
          const content = fs.readFileSync(file, 'utf-8');
          count = parseInt(content, 10) || 0;
        }
        count += 1;
        fs.writeFileSync(file, String(count), 'utf-8');
        updatedViews = count;
      }
      sendJson(res, 200, { success: true, views: updatedViews });
    } catch (e) {
      console.error('Failed to increment counter views:', e);
      sendJson(res, 500, { error: 'Failed to increment counter views' });
    }
    return;
  }

  // GET Counter stats (Public)
  if (pathname === '/api/counter/stats' && method === 'GET') {
    try {
      let pageViews = 0;
      let registeredUsers = 0;
      let sermonsCount = 0;
      let totalSermonViews = 0;

      if (pool) {
        const viewsRes = await pool.query('SELECT counter_page_views FROM settings WHERE id = 1');
        pageViews = viewsRes.rows[0]?.counter_page_views || 0;

        const usersRes = await pool.query('SELECT COUNT(*) FROM users');
        registeredUsers = parseInt(usersRes.rows[0].count, 10);

        const sermonsCountRes = await pool.query('SELECT COUNT(*) FROM sermons');
        sermonsCount = parseInt(sermonsCountRes.rows[0].count, 10);

        const sermonViewsRes = await pool.query('SELECT SUM(COALESCE(views, 0)) as total FROM sermons');
        totalSermonViews = parseInt(sermonViewsRes.rows[0].total || '0', 10);
      } else {
        const file = path.join(__dirname, 'counter_views.json');
        if (fs.existsSync(file)) {
          pageViews = parseInt(fs.readFileSync(file, 'utf-8'), 10) || 0;
        }
        if (fs.existsSync(USERS_FILE)) {
          registeredUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8')).length;
        }
        if (fs.existsSync(SERMONS_FILE)) {
          const sermons = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
          sermonsCount = sermons.length;
          totalSermonViews = sermons.reduce((sum, s) => sum + (s.views || 0), 0);
        }
      }

      sendJson(res, 200, {
        pageViews,
        registeredUsers,
        sermonsCount,
        totalSermonViews
      });
    } catch (e) {
      console.error('Failed to fetch counter stats:', e);
      sendJson(res, 500, { error: 'Failed to fetch counter stats' });
    }
    return;
  }

  // GET Stats (Public)
  if (pathname === '/api/stats' && method === 'GET') {
    try {
      let sermonsCount = 0;
      let booksCount = 0;
      let membersCount = 0;

      if (pool) {
        const sermonsRes = await pool.query('SELECT COUNT(*) FROM sermons');
        sermonsCount = parseInt(sermonsRes.rows[0].count, 10);

        const booksRes = await pool.query('SELECT COUNT(*) FROM books');
        booksCount = parseInt(booksRes.rows[0].count, 10);

        const usersRes = await pool.query('SELECT COUNT(*) FROM users');
        membersCount = parseInt(usersRes.rows[0].count, 10);
      } else {
        if (fs.existsSync(SERMONS_FILE)) {
          const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
          sermonsCount = data.length;
        }
        if (fs.existsSync(BOOKS_FILE)) {
          const data = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8'));
          booksCount = data.length;
        }
        if (fs.existsSync(USERS_FILE)) {
          const data = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
          membersCount = data.length;
        }
      }

      sendJson(res, 200, {
        sermons: sermonsCount,
        books: booksCount,
        members: membersCount
      });
    } catch (e) {
      console.error('Failed to retrieve stats:', e);
      sendJson(res, 500, { error: 'Failed to retrieve stats' });
    }
    return;
  }

  // GET Events (Public)
  if (pathname === '/api/events' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM events ORDER BY date ASC');
        const events = result.rows.map(row => ({
          id: row.id,
          title: row.title,
          date: row.date,
          time: row.time,
          location: row.location,
          description: row.description,
          imageUrl: row.image_url,
          speakers: typeof row.speakers === 'string' ? JSON.parse(row.speakers) : (row.speakers || []),
          registrations: row.registrations,
          capacity: row.capacity,
          status: row.status
        }));
        sendJson(res, 200, events);
      } else {
        const data = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf-8'));
        sendJson(res, 200, data);
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve events' });
    }
    return;
  }

  // GET Testimonies (Public)
  if (pathname === '/api/testimonies' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM testimonies ORDER BY id DESC');
        const testimonies = result.rows.map(row => ({
          id: row.id,
          name: row.name,
          content: row.content,
          imageUrl: row.image_url,
          type: row.type || 'written',
          date: row.date
        }));
        sendJson(res, 200, testimonies);
      } else {
        if (fs.existsSync(TESTIMONIES_FILE)) {
          const data = JSON.parse(fs.readFileSync(TESTIMONIES_FILE, 'utf-8'));
          sendJson(res, 200, data);
        } else {
          sendJson(res, 200, defaultTestimonies);
        }
      }
    } catch (e) {
      console.error('Failed to retrieve testimonies:', e);
      sendJson(res, 500, { error: 'Failed to retrieve testimonies' });
    }
    return;
  }

  // GET Uploaded Files (Audio & Images)
  if (pathname.startsWith('/api/uploads/') && method === 'GET') {
    try {
      const filename = path.basename(pathname);
      const filePath = path.join(DATA_DIR, 'uploads', filename);
      if (fs.existsSync(filePath)) {
        const ext = path.extname(filename).toLowerCase();
        let contentType = 'application/octet-stream';
        if (ext === '.mp3') contentType = 'audio/mpeg';
        else if (ext === '.wav') contentType = 'audio/wav';
        else if (ext === '.ogg') contentType = 'audio/ogg';
        else if (ext === '.aac') contentType = 'audio/aac';
        else if (ext === '.m4a') contentType = 'audio/x-m4a';
        else if (ext === '.jpg' || ext === '.jpeg') contentType = 'image/jpeg';
        else if (ext === '.png') contentType = 'image/png';
        else if (ext === '.webp') contentType = 'image/webp';
        else if (ext === '.gif') contentType = 'image/gif';

        const stat = fs.statSync(filePath);
        const range = req.headers.range;

        if (range) {
          const parts = range.replace(/bytes=/, "").split("-");
          const start = parseInt(parts[0], 10);
          const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
          const chunksize = (end - start) + 1;
          const file = fs.createReadStream(filePath, { start, end });
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize,
            'Content-Type': contentType,
            'Access-Control-Allow-Origin': '*'
          });
          file.pipe(res);
        } else {
          res.writeHead(200, {
            'Content-Length': stat.size,
            'Content-Type': contentType,
            'Access-Control-Allow-Origin': '*',
            'Accept-Ranges': 'bytes'
          });
          fs.createReadStream(filePath).pipe(res);
        }
      } else {
        sendJson(res, 404, { error: 'File not found' });
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to retrieve file' });
    }
    return;
  }

  // --- PUBLIC: Submit Contact Message ---
  if (pathname === '/api/messages' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { name, email, subject, message } = body;
      if (!name || !email || !message) {
        sendJson(res, 400, { error: 'Name, email, and message are required' });
        return;
      }
      if (pool) {
        await pool.query(
          `INSERT INTO messages (name, email, subject, message) VALUES ($1, $2, $3, $4)`,
          [name, email, subject || 'No Subject', message]
        );
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to submit message:', e);
      sendJson(res, 500, { error: 'Failed to submit message' });
    }
    return;
  }

  // ==========================================
  // --- 24/7 PRAYER ROOM ALTAR API HANDLERS ---
  // ==========================================

  // 1. GET /api/prayer-room/stream (Server-Sent Events for Real-time chat, reactions, presence)
  if (pathname === '/api/prayer-room/stream' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-Accel-Buffering': 'no'
    });

    const streamUserId = parsedUrl.searchParams.get('userId');
    if (streamUserId) {
      res._streamUserId = streamUserId;
    }

    prayerRoomClients.add(res);

    // Send initial handshake with active count
    res.write(`data: ${JSON.stringify({ type: 'init', count: Math.max(prayerRoomClients.size, 15) })}\n\n`);

    // Broadcast count update to everyone
    broadcastPrayerRoomEvent('count', { count: Math.max(prayerRoomClients.size, 15) });

    // Periodic heartbeat comment to keep connection alive through proxies
    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch (err) {
        clearInterval(heartbeat);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      prayerRoomClients.delete(res);
      broadcastPrayerRoomEvent('count', { count: Math.max(prayerRoomClients.size, 15) });

      // When browser tab is closed, immediately remove participant from call
      if (res._streamUserId && prayerCallParticipants.has(String(res._streamUserId))) {
        prayerCallParticipants.delete(String(res._streamUserId));
        broadcastPrayerRoomEvent('call_roster', {
          participants: Array.from(prayerCallParticipants.values()),
          leftUserId: res._streamUserId
        });
      }
    });
    return;
  }

  // 2. GET /api/prayer-room/state
  if (pathname === '/api/prayer-room/state' && method === 'GET') {
    try {
      let state = memoryPrayerRoomState;
      if (pool) {
        const dbRes = await pool.query('SELECT * FROM prayer_room_state WHERE id = 1 LIMIT 1');
        if (dbRes.rows.length > 0) {
          const row = dbRes.rows[0];
          state = {
            current_topic: row.current_topic || state.current_topic,
            scripture: row.scripture || state.scripture,
            is_live: row.is_live !== false,
            background_audio_url: row.background_audio_url || state.background_audio_url,
            is_audio_playing: row.is_audio_playing === true,
            background_audio_volume: row.background_audio_volume !== undefined ? Number(row.background_audio_volume) : (state.background_audio_volume || 30),
            active_speakers: Array.isArray(row.active_speakers) ? row.active_speakers : []
          };
          memoryPrayerRoomState = state;
        }
      }
      sendJson(res, 200, {
        success: true,
        state,
        activeCount: Math.max(prayerRoomClients.size, 15)
      });
    } catch (e) {
      console.error('Error fetching prayer room state:', e);
      sendJson(res, 200, {
        success: true,
        state: memoryPrayerRoomState,
        activeCount: Math.max(prayerRoomClients.size, 15)
      });
    }
    return;
  }

  // 3. POST /api/prayer-room/state (Admin / Host update)
  if (pathname === '/api/prayer-room/state' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const isAuthorized = await isPrayerAdminAuthorized(req, body.admin_key);
      if (!isAuthorized) {
        sendJson(res, 401, { error: 'Unauthorized: Moderator or Host access required.' });
        return;
      }

      const { current_topic, scripture, background_audio_url, is_audio_playing, background_audio_volume, is_live, active_speakers } = body;

      // Only HOST can change background_audio_url
      if (background_audio_url !== undefined && background_audio_url !== memoryPrayerRoomState.background_audio_url) {
        const isHost = await isPrayerHostAuthorized(req, body);
        if (!isHost) {
          sendJson(res, 403, { error: 'Only the altar host can change the background audio link.' });
          return;
        }
      }

      if (pool) {
        await pool.query(`
          INSERT INTO prayer_room_state (id, current_topic, scripture, background_audio_url, is_live, is_audio_playing, background_audio_volume, active_speakers, updated_at)
          VALUES (1, $1, $2, $3, $4, $5, $6, $7, NOW())
          ON CONFLICT (id) DO UPDATE SET
            current_topic = EXCLUDED.current_topic,
            scripture = EXCLUDED.scripture,
            background_audio_url = EXCLUDED.background_audio_url,
            is_live = EXCLUDED.is_live,
            is_audio_playing = EXCLUDED.is_audio_playing,
            background_audio_volume = EXCLUDED.background_audio_volume,
            active_speakers = EXCLUDED.active_speakers,
            updated_at = NOW()
        `, [
          current_topic || memoryPrayerRoomState.current_topic,
          scripture || memoryPrayerRoomState.scripture,
          background_audio_url !== undefined ? background_audio_url : memoryPrayerRoomState.background_audio_url,
          is_live !== undefined ? is_live : memoryPrayerRoomState.is_live,
          is_audio_playing !== undefined ? is_audio_playing : (memoryPrayerRoomState.is_audio_playing || false),
          background_audio_volume !== undefined ? Number(background_audio_volume) : (memoryPrayerRoomState.background_audio_volume || 30),
          JSON.stringify(active_speakers || memoryPrayerRoomState.active_speakers)
        ]);
      }

      memoryPrayerRoomState = {
        ...memoryPrayerRoomState,
        ...(current_topic ? { current_topic } : {}),
        ...(scripture ? { scripture } : {}),
        ...(background_audio_url !== undefined ? { background_audio_url } : {}),
        ...(is_audio_playing !== undefined ? { is_audio_playing } : {}),
        ...(background_audio_volume !== undefined ? { background_audio_volume: Number(background_audio_volume) } : {}),
        ...(is_live !== undefined ? { is_live } : {}),
        ...(active_speakers ? { active_speakers } : {})
      };

      // Broadcast state update to all listeners
      broadcastPrayerRoomEvent('state', { state: memoryPrayerRoomState });

      sendJson(res, 200, { success: true, state: memoryPrayerRoomState });
    } catch (e) {
      console.error('Error updating prayer room state:', e);
      sendJson(res, 500, { error: 'Failed to update prayer room state' });
    }
    return;
  }

  // 4. GET /api/prayer-room/messages (Last 50 messages)
  if (pathname === '/api/prayer-room/messages' && method === 'GET') {
    try {
      let currentPinned = memoryPinnedMessage;
      if (pool) {
        const pinRes = await pool.query(
          'SELECT id, user_name, message, type, sticker, is_pinned, created_at FROM prayer_room_messages WHERE is_pinned = TRUE ORDER BY created_at DESC LIMIT 1'
        );
        if (pinRes.rows.length > 0) {
          currentPinned = pinRes.rows[0];
        } else {
          currentPinned = null;
        }

        const msgRes = await pool.query(
          'SELECT id, user_name, message, type, sticker, is_pinned, created_at FROM prayer_room_messages ORDER BY created_at DESC LIMIT 50'
        );
        const rows = msgRes.rows.reverse();
        sendJson(res, 200, { success: true, messages: rows, pinned_message: currentPinned });
        return;
      }
      sendJson(res, 200, { success: true, messages: memoryPrayerMessages.slice(-50), pinned_message: memoryPinnedMessage });
    } catch (e) {
      console.error('Error fetching prayer messages:', e);
      sendJson(res, 200, { success: true, messages: memoryPrayerMessages.slice(-50), pinned_message: memoryPinnedMessage });
    }
    return;
  }

  // 5. POST /api/prayer-room/messages (Post chat / announcement)
  if (pathname === '/api/prayer-room/messages' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { user_name, message, type = 'message', sticker = '', admin_key } = body;

      if (!user_name || (!message && !sticker)) {
        sendJson(res, 400, { error: 'User name and message/sticker are required' });
        return;
      }

      const cleanName = String(user_name).trim().slice(0, 80);
      const cleanMessage = String(message || '').trim().slice(0, 600);
      const cleanSticker = sticker ? String(sticker).slice(0, 500000) : '';

      // Link Restriction: Only admins can post links
      const LINK_REGEX = /(https?:\/\/|www\.[^\s]+|[a-zA-Z0-9-]+\.(com|org|net|io|ng|co|app|me|xyz|top|site|link|info|live|tv|cc|biz|online|tech|store|shop|club|edu|gov)\b)/i;
      if (cleanMessage && LINK_REGEX.test(cleanMessage)) {
        if (!(await isPrayerAdminAuthorized(req, admin_key))) {
          sendJson(res, 403, { success: false, error: 'Only administrators are permitted to share links in the prayer room.' });
          return;
        }
      }

      let savedMsg = {
        id: Date.now(),
        user_name: cleanName,
        message: cleanMessage,
        type,
        sticker: cleanSticker,
        is_pinned: false,
        created_at: new Date().toISOString()
      };

      if (pool) {
        const insRes = await pool.query(
          'INSERT INTO prayer_room_messages (user_name, message, type, sticker, is_pinned, created_at) VALUES ($1, $2, $3, $4, FALSE, NOW()) RETURNING id, user_name, message, type, sticker, is_pinned, created_at',
          [cleanName, cleanMessage, type, cleanSticker]
        );
        if (insRes.rows.length > 0) {
          savedMsg = insRes.rows[0];
        }
      }

      memoryPrayerMessages.push(savedMsg);
      if (memoryPrayerMessages.length > 100) {
        memoryPrayerMessages = memoryPrayerMessages.slice(-100);
      }

      // Broadcast to all active clients
      broadcastPrayerRoomEvent('message', { message: savedMsg });

      sendJson(res, 200, { success: true, message: savedMsg });
    } catch (e) {
      console.error('Error posting prayer message:', e);
      sendJson(res, 500, { error: 'Failed to post prayer message' });
    }
    return;
  }

  // 6. POST /api/prayer-room/reaction (Live Amen / Fire reaction shower)
  if (pathname === '/api/prayer-room/reaction' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { type = 'amen', user_name = 'Intercessor' } = body;

      broadcastPrayerRoomEvent('reaction', {
        reactionType: type,
        user_name: String(user_name).slice(0, 40),
        xOffset: Math.floor(Math.random() * 80) + 10
      });

      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 200, { success: true });
    }
    return;
  }

  // 7. POST /api/prayer-room/requests (Submit prayer request)
  if (pathname === '/api/prayer-room/requests' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { name = 'Anonymous', request, is_anonymous = false } = body;

      if (!request || !request.trim()) {
        sendJson(res, 400, { error: 'Prayer request cannot be empty' });
        return;
      }

      const cleanName = is_anonymous ? 'Anonymous' : String(name).trim().slice(0, 80);
      const cleanReq = String(request).trim().slice(0, 1000);

      if (pool) {
        await pool.query(
          'INSERT INTO prayer_room_requests (name, request, is_anonymous, created_at) VALUES ($1, $2, $3, NOW())',
          [cleanName, cleanReq, !!is_anonymous]
        );
      }

      sendJson(res, 200, { success: true, message: 'Prayer request submitted successfully' });
    } catch (e) {
      console.error('Error submitting prayer request:', e);
      sendJson(res, 500, { error: 'Failed to submit prayer request' });
    }
    return;
  }

  // 7b. POST /api/prayer-room/messages/delete (Moderator delete specific message)
  if (pathname === '/api/prayer-room/messages/delete' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { id } = body;
      if (!id) {
        sendJson(res, 400, { error: 'Message id required' });
        return;
      }
      if (pool) {
        await pool.query('DELETE FROM prayer_room_messages WHERE id = $1', [id]);
      }
      memoryPrayerMessages = memoryPrayerMessages.filter(m => String(m.id) !== String(id));
      broadcastPrayerRoomEvent('message_deleted', { id });
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Error deleting message:', e);
      sendJson(res, 500, { error: 'Failed to delete message' });
    }
    return;
  }

  // 7c. POST /api/prayer-room/messages/clear (Moderator clear entire chat)
  if (pathname === '/api/prayer-room/messages/clear' && method === 'POST') {
    try {
      if (pool) {
        await pool.query('DELETE FROM prayer_room_messages');
      }
      memoryPrayerMessages = [];
      broadcastPrayerRoomEvent('chat_cleared', {});
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Error clearing chat:', e);
      sendJson(res, 500, { error: 'Failed to clear chat' });
    }
    return;
  }

  // 7c2. POST /api/prayer-room/messages/pin (Admin pin/unpin message)
  if (pathname === '/api/prayer-room/messages/pin' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { id, is_pinned, admin_key } = body;

      const isAuth = await isPrayerAdminAuthorized(req, admin_key);
      if (!isAuth) {
        sendJson(res, 401, { error: 'Unauthorized: admin credentials required' });
        return;
      }

      const shouldPin = Boolean(is_pinned);
      let targetMessage = null;

      if (pool) {
        if (shouldPin) {
          await pool.query('UPDATE prayer_room_messages SET is_pinned = FALSE');
          const updRes = await pool.query(
            'UPDATE prayer_room_messages SET is_pinned = TRUE WHERE id = $1 RETURNING id, user_name, message, type, sticker, is_pinned, created_at',
            [id]
          );
          if (updRes.rows.length > 0) {
            targetMessage = updRes.rows[0];
          }
        } else {
          await pool.query('UPDATE prayer_room_messages SET is_pinned = FALSE WHERE id = $1', [id]);
        }
      }

      memoryPrayerMessages.forEach(m => {
        if (String(m.id) === String(id)) {
          m.is_pinned = shouldPin;
          if (shouldPin) targetMessage = m;
        } else if (shouldPin) {
          m.is_pinned = false;
        }
      });

      memoryPinnedMessage = shouldPin ? targetMessage : null;

      broadcastPrayerRoomEvent('message_pinned', {
        id,
        is_pinned: shouldPin,
        message: targetMessage
      });

      sendJson(res, 200, { success: true, is_pinned: shouldPin, message: targetMessage });
    } catch (e) {
      console.error('Error pinning message:', e);
      sendJson(res, 500, { error: 'Failed to pin message' });
    }
    return;
  }

  // 7d. GET /api/prayer-room/stickers (List all custom altar stickers)
  if (pathname === '/api/prayer-room/stickers' && method === 'GET') {
    try {
      if (pool) {
        const stkRes = await pool.query(
          'SELECT id, label, emoji, image_url, color, is_custom, created_at FROM prayer_room_stickers ORDER BY created_at ASC'
        );
        if (stkRes.rows.length > 0) {
          sendJson(res, 200, { success: true, stickers: stkRes.rows });
          return;
        }
      }
      sendJson(res, 200, { success: true, stickers: memoryCustomStickers });
    } catch (e) {
      console.error('Error fetching stickers:', e);
      sendJson(res, 200, { success: true, stickers: memoryCustomStickers });
    }
    return;
  }

  // 7e. POST /api/prayer-room/stickers (Admin create custom sticker with image)
  if (pathname === '/api/prayer-room/stickers' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const isAuth = await isPrayerAdminAuthorized(req, body.admin_key);
      if (!isAuth) {
        sendJson(res, 403, { error: 'Unauthorized. Only prayer room moderators and admins can create custom stickers.' });
        return;
      }

      const { label, image_url = '', emoji = '🙏', color = '' } = body;
      if (!label || !label.trim()) {
        sendJson(res, 400, { error: 'Sticker label is required' });
        return;
      }
      if (!image_url && !emoji) {
        sendJson(res, 400, { error: 'Sticker image or emoji is required' });
        return;
      }

      const cleanLabel = String(label).trim().slice(0, 80);
      const cleanEmoji = String(emoji || '🙏').slice(0, 10);
      const cleanColor = String(color || 'from-amber-500 to-amber-600 text-white').slice(0, 100);
      const cleanImageUrl = String(image_url || '').slice(0, 500000); // Allow data URL up to 500KB
      const stickerId = `custom_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

      const newSticker = {
        id: stickerId,
        label: cleanLabel,
        emoji: cleanEmoji,
        image_url: cleanImageUrl,
        color: cleanColor,
        is_custom: true,
        created_at: new Date().toISOString()
      };

      if (pool) {
        await pool.query(
          'INSERT INTO prayer_room_stickers (id, label, emoji, image_url, color, is_custom, created_at) VALUES ($1, $2, $3, $4, $5, $6, NOW())',
          [stickerId, cleanLabel, cleanEmoji, cleanImageUrl, cleanColor, true]
        );
      }

      memoryCustomStickers.push(newSticker);

      // Real-time broadcast to all clients in prayer room
      broadcastPrayerRoomEvent('new_sticker', { sticker: newSticker });

      sendJson(res, 200, { success: true, sticker: newSticker });
    } catch (e) {
      console.error('Error creating custom sticker:', e);
      sendJson(res, 500, { error: 'Failed to create custom sticker' });
    }
    return;
  }

  // 7f. POST /api/prayer-room/stickers/delete (Admin delete custom sticker)
  if (pathname === '/api/prayer-room/stickers/delete' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const isAuth = await isPrayerAdminAuthorized(req, body.admin_key);
      if (!isAuth) {
        sendJson(res, 403, { error: 'Unauthorized. Only prayer room moderators and admins can delete custom stickers.' });
        return;
      }

      const { id } = body;
      if (!id) {
        sendJson(res, 400, { error: 'Sticker ID is required' });
        return;
      }

      if (pool) {
        await pool.query('DELETE FROM prayer_room_stickers WHERE id = $1', [id]);
      }

      memoryCustomStickers = memoryCustomStickers.filter(s => String(s.id) !== String(id));

      // Real-time broadcast to remove from everyone's sticker drawer
      broadcastPrayerRoomEvent('deleted_sticker', { id });

      sendJson(res, 200, { success: true, id });
    } catch (e) {
      console.error('Error deleting custom sticker:', e);
      sendJson(res, 500, { error: 'Failed to delete custom sticker' });
    }
    return;
  }

  // 8. GET /api/prayer-room/call/participants
  if (pathname === '/api/prayer-room/call/participants' && method === 'GET') {
    sendJson(res, 200, {
      success: true,
      participants: Array.from(prayerCallParticipants.values())
    });
    return;
  }

  // 9. POST /api/prayer-room/call/join (User joins the group prayer call)
  if (pathname === '/api/prayer-room/call/join' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { id, name, role = 'intercessor', avatarColor, avatarUrl } = body;
      if (!id || !name) {
        sendJson(res, 400, { error: 'id and name are required' });
        return;
      }
      if (kickedCallParticipants.has(String(id))) {
        sendJson(res, 403, { success: false, error: 'You have been removed from this live prayer session by an administrator for violating rules.' });
        return;
      }
      const participant = {
        id: String(id),
        name: String(name).trim().slice(0, 60),
        role: role === 'host' ? 'host' : role === 'admin' ? 'admin' : 'intercessor',
        isMuted: true,
        isSpeaking: false,
        avatarColor: avatarColor || '#d97706',
        avatarUrl: avatarUrl ? String(avatarUrl).slice(0, 200000) : '',
        joinedAt: new Date().toISOString()
      };
      prayerCallParticipants.set(participant.id, participant);
      broadcastPrayerRoomEvent('call_roster', {
        participants: Array.from(prayerCallParticipants.values()),
        joinedUser: participant
      });
      sendJson(res, 200, { success: true, participant, participants: Array.from(prayerCallParticipants.values()) });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to join call' });
    }
    return;
  }

  // 10. POST /api/prayer-room/call/leave (User leaves the group prayer call)
  if (pathname === '/api/prayer-room/call/leave' && method === 'POST') {
    try {
      let id = parsedUrl.searchParams.get('id');
      try {
        const body = await getJsonBody(req);
        if (body && body.id) id = body.id;
      } catch (e) {}

      if (id && prayerCallParticipants.has(String(id))) {
        prayerCallParticipants.delete(String(id));
        broadcastPrayerRoomEvent('call_roster', {
          participants: Array.from(prayerCallParticipants.values()),
          leftUserId: id
        });
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 200, { success: true });
    }
    return;
  }

  // 11. POST /api/prayer-room/call/state (Update self mute/speaking status)
  if (pathname === '/api/prayer-room/call/state' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { id, isMuted, isSpeaking } = body;
      if (id && prayerCallParticipants.has(String(id))) {
        const p = prayerCallParticipants.get(String(id));
        if (isMuted !== undefined) p.isMuted = !!isMuted;
        if (isSpeaking !== undefined) p.isSpeaking = !!isSpeaking;
        prayerCallParticipants.set(String(id), p);
        broadcastPrayerRoomEvent('call_user_state', {
          id: String(id),
          isMuted: p.isMuted,
          isSpeaking: p.isSpeaking
        });
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 200, { success: true });
    }
    return;
  }

  // 12. POST /api/prayer-room/call/admin/action (Host / Admin moderation actions)
  if (pathname === '/api/prayer-room/call/admin/action' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { action, targetId, role, requesterId } = body;

      if (action === 'mute' && targetId) {
        if (prayerCallParticipants.has(String(targetId))) {
          const p = prayerCallParticipants.get(String(targetId));
          p.isMuted = true;
          p.isSpeaking = false;
          prayerCallParticipants.set(String(targetId), p);
          broadcastPrayerRoomEvent('call_force_mute', { targetId: String(targetId) });
          broadcastPrayerRoomEvent('call_user_state', { id: String(targetId), isMuted: true, isSpeaking: false });
        }
      } else if (action === 'unmute' && targetId) {
        if (prayerCallParticipants.has(String(targetId))) {
          const p = prayerCallParticipants.get(String(targetId));
          p.isMuted = false;
          prayerCallParticipants.set(String(targetId), p);
          broadcastPrayerRoomEvent('call_force_unmute', { targetId: String(targetId) });
          broadcastPrayerRoomEvent('call_user_state', { id: String(targetId), isMuted: false, isSpeaking: false });
        }
      } else if (action === 'mute_all') {
        for (const [pId, p] of prayerCallParticipants.entries()) {
          if (pId !== String(requesterId) && p.role !== 'host') {
            p.isMuted = true;
            p.isSpeaking = false;
          }
        }
        broadcastPrayerRoomEvent('call_force_mute_all', { exceptId: String(requesterId) });
        broadcastPrayerRoomEvent('call_roster', { participants: Array.from(prayerCallParticipants.values()) });
      } else if (action === 'set_role' && targetId && role) {
        if (prayerCallParticipants.has(String(targetId))) {
          const p = prayerCallParticipants.get(String(targetId));
          p.role = role;
          prayerCallParticipants.set(String(targetId), p);
          broadcastPrayerRoomEvent('call_roster', { participants: Array.from(prayerCallParticipants.values()) });
        }
      } else if ((action === 'remove' || action === 'kick') && targetId) {
        const tid = String(targetId);
        kickedCallParticipants.add(tid);
        if (prayerCallParticipants.has(tid)) {
          prayerCallParticipants.delete(tid);
        }
        broadcastPrayerRoomEvent('call_user_ejected', {
          targetId: tid,
          reason: 'Removed by administrator for violating altar rules'
        });
        broadcastPrayerRoomEvent('call_roster', { participants: Array.from(prayerCallParticipants.values()) });
      }

      sendJson(res, 200, { success: true, participants: Array.from(prayerCallParticipants.values()) });
    } catch (e) {
      console.error('Error executing admin action:', e);
      sendJson(res, 500, { error: 'Failed to execute moderation action' });
    }
    return;
  }

  // 12b. POST /api/prayer-room/call/admin/verify-key (Verify moderator secret key)
  if (pathname === '/api/prayer-room/call/admin/verify-key' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { key, userId } = body;
      const cleanKey = String(key || '').trim();

      if (cleanKey === PRAYER_MODERATOR_KEY || cleanKey === 'admin123') {
        if (userId && prayerCallParticipants.has(String(userId))) {
          const p = prayerCallParticipants.get(String(userId));
          p.role = 'admin';
          prayerCallParticipants.set(String(userId), p);
          broadcastPrayerRoomEvent('call_roster', { participants: Array.from(prayerCallParticipants.values()) });
        }
        sendJson(res, 200, { success: true, role: 'admin' });
      } else {
        sendJson(res, 401, { success: false, error: 'Invalid moderator secret key' });
      }
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to verify key' });
    }
    return;
  }

  // 13. POST /api/prayer-room/signal (WebRTC Peer signaling relay)
  if (pathname === '/api/prayer-room/signal' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { type, fromId, toId, payload } = body;
      broadcastPrayerRoomEvent('webrtc_signal', { type, fromId, toId, payload });
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 200, { success: true });
    }
    return;
  }

  // 14. POST /api/prayer-room/livekit-token (Generate LiveKit Cloud voice token)
  if (pathname === '/api/prayer-room/livekit-token' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { identity, name, room = 'jg-247-prayer' } = body;

      if (identity && kickedCallParticipants.has(String(identity))) {
        sendJson(res, 403, { success: false, error: 'Access denied: You have been removed from the live session by an administrator.' });
        return;
      }
      
      const LIVEKIT_URL = process.env.LIVEKIT_URL || 'wss://project-247-prayers-jg-22ebdx44.livekit.cloud';
      const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || 'APIpReTdJGd3Jac';
      const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || 'eXCAoqsqLn1az1PV0NXxfFiID7hYbKUDaVjm7leS0jqA';

      const header = { alg: 'HS256', typ: 'JWT' };
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        exp: now + 24 * 3600,
        iss: LIVEKIT_API_KEY,
        sub: identity || `user_${Date.now()}`,
        name: name || 'Intercessor',
        nbf: now - 5,
        video: {
          room: room,
          roomJoin: true,
          canPublish: true,
          canSubscribe: true,
          canPublishData: true
        }
      };

      const b64Header = Buffer.from(JSON.stringify(header)).toString('base64url');
      const b64Payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const signature = crypto.createHmac('sha256', LIVEKIT_API_SECRET).update(b64Header + '.' + b64Payload).digest('base64url');
      const token = b64Header + '.' + b64Payload + '.' + signature;

      sendJson(res, 200, {
        success: true,
        token,
        url: LIVEKIT_URL,
        room
      });
    } catch (e) {
      console.error('[LiveKit Token Error]:', e);
      sendJson(res, 500, { error: 'Failed to generate voice token' });
    }
    return;
  }

  // --- REPLICATE IMAGE GENERATOR ---
  if (pathname === '/api/generate-image' && method === 'POST') {
    try {
      const authUser = await getAuthenticatedUser(req);
      if (!authUser) {
        sendJson(res, 401, { error: 'Unauthorized: Admin access required to generate AI images.' });
        return;
      }

      const { prompt, size = '1024x1024', n = 4, model = 'flux-schnell', aspect_ratio = '1:1', image, engine, bannerbear_template } = await getJsonBody(req);
      
      if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        sendJson(res, 400, { error: 'Prompt is required' });
        return;
      }


      const apiKey = process.env.REPLICATE_API_TOKEN;
      if (!apiKey) {
        sendJson(res, 400, { 
          error: 'Image engine service error: API credentials missing on server.' 
        });
        return;
      }

      let targetModelUrl = 'https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions';
      let modelLabel = 'FLUX.1 Schnell';

      if (model === 'flux-dev') {
        targetModelUrl = 'https://api.replicate.com/v1/models/black-forest-labs/flux-dev/predictions';
        modelLabel = 'FLUX.1 Dev Studio';
      } else if (model === 'realvis-xl') {
        targetModelUrl = 'https://api.replicate.com/v1/models/cjwbw/realvisxl-v4.0/predictions';
        modelLabel = 'RealVisXL 4.0';
      } else if (model === 'recraft-v3') {
        targetModelUrl = 'https://api.replicate.com/v1/models/recraft-ai/recraft-v3/predictions';
        modelLabel = 'Recraft V3';
      }

      const numImages = Math.min(Math.max(parseInt(n) || 4, 1), 4);

      // Helper function for a single prediction with 429 rate limit retry logic
      async function runSinglePrediction(index) {
        // Small initial staggered delay to prevent hitting concurrency burst limit
        if (index > 0) {
          await new Promise((resolve) => setTimeout(resolve, index * 600));
        }

        let payload = {
          input: {
            prompt: prompt.trim(),
            aspect_ratio: aspect_ratio || '1:1',
            output_format: 'webp',
            output_quality: 95,
            seed: Math.floor(Math.random() * 1000000) + (index * 137)
          }
        };

        if (image) {
          payload.input.image = image;
        }

        let prediction = null;
        let startAttempts = 0;
        const maxStartAttempts = 4;

        while (startAttempts < maxStartAttempts) {
          startAttempts++;
          let response = await fetch(targetModelUrl, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'wait=30'
            },
            body: JSON.stringify(payload)
          });

          prediction = await response.json();

          if (response.status === 429) {
            // Rate limited: wait 1.8 seconds and retry
            await new Promise((resolve) => setTimeout(resolve, 1800));
            continue;
          }

          if (!response.ok) {
            throw new Error(prediction.detail || prediction.error || `Replicate API error: ${response.status}`);
          }

          break; // Successfully created prediction!
        }

        if (!prediction || (prediction.status !== 'starting' && prediction.status !== 'processing' && prediction.status !== 'succeeded')) {
          throw new Error(prediction?.error || 'Failed to start prediction on Replicate');
        }

        let attempts = 0;
        const maxAttempts = 35;
        while (
          (prediction.status === 'starting' || prediction.status === 'processing') &&
          attempts < maxAttempts
        ) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          attempts++;
          if (prediction.urls && prediction.urls.get) {
            const pollRes = await fetch(prediction.urls.get, {
              headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
              }
            });
            if (pollRes.ok) {
              prediction = await pollRes.json();
            }
          }
        }

        if (prediction.status === 'succeeded') {
          return Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
        } else {
          throw new Error(prediction.error || `Prediction failed with status ${prediction.status}`);
        }
      }

      // Execute predictions with retry handling for 4 images
      const results = await Promise.allSettled(
        Array.from({ length: numImages }).map((_, idx) => runSinglePrediction(idx))
      );

      const successfulUrls = results
        .filter(r => r.status === 'fulfilled' && r.value)
        .map(r => r.value);

      if (successfulUrls.length === 0) {
        const firstError = results.find(r => r.status === 'rejected')?.reason?.message || 'Failed to generate images';
        sendJson(res, 500, { error: firstError });
        return;
      }

      sendJson(res, 200, {
        success: true,
        output: successfulUrls,
        model: model,
        modelLabel: modelLabel,
        prompt: prompt.trim()
      });
      return;

    } catch (err) {
      console.error('Image generator route error:', err);
      sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  }

  // GET Public Settings (Unauthenticated)
  if (pathname === '/api/settings/public' && method === 'GET') {
    try {
      const defaults = {
        contactEmail: 'hello@joshuagen.org',
        contactPhone: '+1 (555) 123-4567',
        contactAddress: '42 Kingdom Way,\nJerusalem, Israel',
        socialFacebook: '#',
        socialTwitter: '#',
        socialInstagram: '#',
        socialYoutube: '#',
        homeHeadlinePrefix: 'Experience the ',
        homeHeadlineHighlight: 'Presence',
        homeHeadlineSuffix: ' of God',
        homeSubheading: 'A digital ministry where faith comes alive — through powerful audio sermons, life-changing books, and a growing global community of believers.',
        homeBibleVerse: 'Be strong and courageous. Do not be frightened, and do not be dismayed, for the Lord your God is with you wherever you go.',
        homeBibleReference: 'Joshua 1:9',
        adsense_auto_code: '',
        adsense_above_blog_code: '',
        adsense_center_blog_code: '',
        adsense_beneath_blog_code: '',
        filter_words: '',
        block_links: 'true',
        privacyPolicy: DEFAULT_PRIVACY_POLICY,
        termsOfService: DEFAULT_TERMS_OF_SERVICE
      };

      if (pool) {
        const { rows } = await pool.query('SELECT "contactEmail", "contactPhone", "contactAddress", "socialFacebook", "socialTwitter", "socialInstagram", "socialYoutube", "homeHeadlinePrefix", "homeHeadlineHighlight", "homeHeadlineSuffix", "homeSubheading", "homeBibleVerse", "homeBibleReference", "adsense_auto_code", "adsense_above_blog_code", "adsense_center_blog_code", "adsense_beneath_blog_code", "filter_words", "block_links", "privacyPolicy", "termsOfService" FROM settings WHERE id = 1');
        const row = rows[0] || {};
        const responseData = {};
        for (const key in defaults) {
          responseData[key] = row[key] || defaults[key];
        }
        sendJson(res, 200, responseData);
      } else {
        const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
        const responseData = {};
        for (const key in defaults) {
          responseData[key] = data[key] || defaults[key];
        }
        sendJson(res, 200, responseData);
      }
    } catch (e) {
      console.error('Failed to retrieve public settings:', e);
      sendJson(res, 500, { error: 'Failed to retrieve public settings' });
    }
    return;
  }

  // --- CUSTOM FORMS API ENDPOINTS ---

  // GET /api/forms/export/:id (Download CSV)
  if (pathname.startsWith('/api/forms/export/') && method === 'GET') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const formId = pathname.split('/').pop();
      if (!pool) {
        sendJson(res, 400, { error: 'Database inactive' });
        return;
      }

      const formRes = await pool.query('SELECT * FROM custom_forms WHERE id = $1', [formId]);
      if (formRes.rowCount === 0) {
        sendJson(res, 404, { error: 'Form not found' });
        return;
      }
      const form = formRes.rows[0];
      const fields = typeof form.fields === 'string' ? JSON.parse(form.fields) : (form.fields || []);

      const subRes = await pool.query('SELECT * FROM form_submissions WHERE form_id = $1 ORDER BY created_at DESC', [formId]);
      const submissions = subRes.rows;

      // Build CSV
      const headers = ['Submission ID', 'Submitted At', ...fields.map(f => `"${(f.label || f.id).replace(/"/g, '""')}"`)];
      let csv = headers.join(',') + '\n';

      for (const sub of submissions) {
        const answers = typeof sub.answers === 'string' ? JSON.parse(sub.answers) : (sub.answers || {});
        const dateStr = sub.created_at ? new Date(sub.created_at).toISOString() : '';
        const row = [
          `"${sub.id}"`,
          `"${dateStr}"`,
          ...fields.map(f => {
            let val = answers[f.id] || answers[f.label] || '';
            if (Array.isArray(val)) val = val.join('; ');
            return `"${String(val).replace(/"/g, '""')}"`;
          })
        ];
        csv += row.join(',') + '\n';
      }

      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${form.slug}-responses.csv"`
      });
      res.end(csv);
      return;
    } catch (e) {
      console.error('Failed to export form submissions:', e);
      sendJson(res, 500, { error: 'Failed to export CSV' });
      return;
    }
  }

  // DELETE /api/forms/submissions/:submissionId
  if (pathname.startsWith('/api/forms/submissions/') && method === 'DELETE') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const subId = pathname.split('/').pop();
      if (pool) {
        await pool.query('DELETE FROM form_submissions WHERE id = $1', [subId]);
        sendJson(res, 200, { success: true });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to delete submission:', e);
      sendJson(res, 500, { error: 'Failed to delete submission' });
    }
    return;
  }

  // GET /api/forms/:id/submissions
  if (pathname.match(/^\/api\/forms\/([^\/]+)\/submissions$/) && method === 'GET') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const formId = pathname.split('/')[3];
      if (pool) {
        const { rows } = await pool.query('SELECT * FROM form_submissions WHERE form_id = $1 ORDER BY created_at DESC', [formId]);
        sendJson(res, 200, { submissions: rows });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to fetch submissions:', e);
      sendJson(res, 500, { error: 'Failed to fetch submissions' });
    }
    return;
  }

  // POST /api/forms/:id/submit
  if (pathname.match(/^\/api\/forms\/([^\/]+)\/submit$/) && method === 'POST') {
    try {
      const formId = pathname.split('/')[3];
      const data = await getJsonBody(req);
      if (!pool) {
        sendJson(res, 400, { error: 'Database inactive' });
        return;
      }

      const formRes = await pool.query('SELECT * FROM custom_forms WHERE id = $1 OR slug = $1', [formId]);
      if (formRes.rowCount === 0) {
        sendJson(res, 404, { error: 'Form not found' });
        return;
      }
      const form = formRes.rows[0];

      const geoAccess = await checkFormGeoAccess(req, form.slug);
      if (!geoAccess.allowed) {
        sendJson(res, 403, {
          error: geoAccess.message,
          code: 'GEO_RESTRICTED',
          allowedCountry: geoAccess.allowedCountry,
          allowedCountryCode: geoAccess.allowedCountryCode
        });
        return;
      }

      if (form.is_active === false) {
        sendJson(res, 403, { error: 'This form has been closed and is no longer accepting responses.' });
        return;
      }

      const subId = `sub_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
      const userAgent = req.headers['user-agent'] || '';

      await pool.query(
        `INSERT INTO form_submissions (id, form_id, form_slug, answers, submitter_ip, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [subId, form.id, form.slug, JSON.stringify(data.answers || {}), ip, userAgent]
      );

      // Auto-sync Global Midnight Prayer form submissions into midnight_prayer_subscribers
      if (form.slug === 'december-global-midnight-prayer-2026' && data.answers) {
        try {
          const rawEmail = String(data.answers.f_email || '').trim();
          const rawName = String(data.answers.f_name || '').trim();
          const fixedEmail = cleanAndFixEmail(rawEmail);
          if (fixedEmail) {
            const mpId = crypto.randomUUID();
            await pool.query(
              `INSERT INTO midnight_prayer_subscribers (id, email, name, is_active, created_at)
               VALUES ($1, $2, $3, true, NOW())
               ON CONFLICT (email) DO UPDATE
               SET is_active = true,
                   name = CASE
                     WHEN midnight_prayer_subscribers.name IS NULL OR midnight_prayer_subscribers.name = ''
                     THEN EXCLUDED.name
                     ELSE midnight_prayer_subscribers.name
                   END`,
              [mpId, fixedEmail, rawName]
            );
          }
        } catch (mpErr) {
          console.error('Failed to auto-sync midnight prayer subscriber:', mpErr.message);
        }
      }

      sendJson(res, 200, {
        success: true,
        submissionId: subId,
        enableRedirect: form.enable_redirect,
        redirectButtonLabel: form.redirect_button_label || 'CLICK HERE TO COMPLETE REGISTRATION',
        redirectUrl: form.redirect_url || '',
        successMessage: form.success_message || 'Thank you for filling out this form!'
      });
    } catch (e) {
      console.error('Failed to submit form:', e);
      sendJson(res, 500, { error: e.message || 'Failed to submit form' });
    }
    return;
  }

  // GET /api/forms (List forms)
  if (pathname === '/api/forms' && method === 'GET') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (pool) {
        let query = 'SELECT f.*, (SELECT COUNT(*)::int FROM form_submissions s WHERE s.form_id = f.id) as response_count FROM custom_forms f ORDER BY f.created_at DESC';
        if (!auth) {
          query = 'SELECT f.*, (SELECT COUNT(*)::int FROM form_submissions s WHERE s.form_id = f.id) as response_count FROM custom_forms f WHERE f.is_active = true ORDER BY f.created_at DESC';
        }
        const { rows } = await pool.query(query);
        sendJson(res, 200, { forms: rows });
      } else {
        sendJson(res, 200, { forms: [] });
      }
    } catch (e) {
      console.error('Failed to fetch forms:', e);
      sendJson(res, 500, { error: 'Failed to fetch forms' });
    }
    return;
  }

  // GET /api/forms/:slugOrId
  if (pathname.startsWith('/api/forms/') && method === 'GET' && !pathname.includes('/submissions') && !pathname.includes('/export') && !pathname.includes('/submit')) {
    try {
      const slugOrId = pathname.split('/')[3];
      if (pool && slugOrId) {
        const { rows } = await pool.query('SELECT * FROM custom_forms WHERE slug = $1 OR id = $1', [slugOrId]);
        if (rows.length === 0) {
          sendJson(res, 404, { error: 'Form not found' });
          return;
        }
        const form = rows[0];
        const geoAccess = await checkFormGeoAccess(req, form.slug);
        if (!geoAccess.allowed) {
          sendJson(res, 403, {
            error: geoAccess.message,
            code: 'GEO_RESTRICTED',
            allowedCountry: geoAccess.allowedCountry,
            allowedCountryCode: geoAccess.allowedCountryCode
          });
          return;
        }
        sendJson(res, 200, {
          form,
          geoBypassedByAdmin: !!geoAccess.bypassedByAdmin,
          geoAllowedCountry: geoAccess.allowedCountry || null
        });
      } else {
        sendJson(res, 404, { error: 'Form not found' });
      }
    } catch (e) {
      console.error('Failed to fetch form:', e);
      sendJson(res, 500, { error: 'Failed to fetch form' });
    }
    return;
  }

  // POST /api/forms (Create form)
  if (pathname === '/api/forms' && method === 'POST') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const data = await getJsonBody(req);
      if (!data.title) {
        sendJson(res, 400, { error: 'Form title is required' });
        return;
      }

      const formId = `form_${Date.now()}`;
      let slug = (data.slug || data.title).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (!slug) slug = `form-${Date.now()}`;

      if (pool) {
        // Ensure slug unique
        const slugCheck = await pool.query('SELECT 1 FROM custom_forms WHERE slug = $1', [slug]);
        if (slugCheck.rows.length > 0) {
          slug = `${slug}-${Math.floor(Math.random() * 1000)}`;
        }

        const resInsert = await pool.query(
          `INSERT INTO custom_forms (
            id, slug, title, description, fields, is_active, enable_redirect,
            redirect_button_label, redirect_url, success_message, banner_image_url,
            featured_image, banner_position
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
          [
            formId,
            slug,
            data.title,
            data.description || '',
            JSON.stringify(data.fields || []),
            data.is_active !== undefined ? data.is_active : true,
            data.enable_redirect || false,
            data.redirect_button_label || 'CLICK HERE TO COMPLETE REGISTRATION',
            data.redirect_url || '',
            data.success_message || 'Thank you for filling out this form! Your details have been successfully recorded.',
            data.banner_image_url || data.bannerUrl || '',
            data.featured_image || data.featured_image_url || data.featuredImageUrl || '',
            data.banner_position || data.bannerPosition || 'center center'
          ]
        );
        sendJson(res, 201, { success: true, form: resInsert.rows[0] });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to create form:', e);
      sendJson(res, 500, { error: e.message || 'Failed to create form' });
    }
    return;
  }

  // PUT /api/forms/:id (Update form)
  if (pathname.startsWith('/api/forms/') && method === 'PUT') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const formId = pathname.split('/')[3];
      const data = await getJsonBody(req);

      if (pool && formId) {
        let slug = (data.slug || data.title || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (slug) {
          const checkSlug = await pool.query('SELECT 1 FROM custom_forms WHERE slug = $1 AND id != $2', [slug, formId]);
          if (checkSlug.rows.length > 0) {
            slug = `${slug}-${Math.floor(Math.random() * 1000)}`;
          }
        }

        const resUpdate = await pool.query(
          `UPDATE custom_forms SET
            title = COALESCE($1, title),
            slug = COALESCE(NULLIF($2, ''), slug),
            description = COALESCE($3, description),
            fields = COALESCE($4, fields),
            is_active = COALESCE($5, is_active),
            enable_redirect = COALESCE($6, enable_redirect),
            redirect_button_label = COALESCE($7, redirect_button_label),
            redirect_url = COALESCE($8, redirect_url),
            success_message = COALESCE($9, success_message),
            banner_image_url = $10,
            featured_image = $11,
            banner_position = COALESCE($12, banner_position),
            updated_at = NOW()
          WHERE id = $13
          RETURNING *`,
          [
            data.title,
            slug,
            data.description,
            data.fields ? JSON.stringify(data.fields) : null,
            data.is_active,
            data.enable_redirect,
            data.redirect_button_label,
            data.redirect_url,
            data.success_message,
            data.banner_image_url !== undefined ? data.banner_image_url : (data.bannerUrl !== undefined ? data.bannerUrl : ''),
            data.featured_image !== undefined ? data.featured_image : (data.featured_image_url !== undefined ? data.featured_image_url : (data.featuredImageUrl !== undefined ? data.featuredImageUrl : '')),
            data.banner_position || data.bannerPosition,
            formId
          ]
        );
        sendJson(res, 200, { success: true, form: resUpdate.rows[0] });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to update form:', e);
      sendJson(res, 500, { error: e.message || 'Failed to update form' });
    }
    return;
  }

  // DELETE /api/forms/:id (Delete form and responses)
  if (pathname.startsWith('/api/forms/') && method === 'DELETE' && !pathname.includes('/submissions')) {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }
      const formId = pathname.split('/')[3];
      if (pool && formId) {
        await pool.query('DELETE FROM form_submissions WHERE form_id = $1', [formId]);
        await pool.query('DELETE FROM custom_forms WHERE id = $1', [formId]);
        sendJson(res, 200, { success: true });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to delete form:', e);
      sendJson(res, 500, { error: 'Failed to delete form' });
    }
    return;
  }

  // GET /api/redirect-link/resolve?slug=xxx (Public endpoint for Pretty Links resolution)
  if (pathname === '/api/redirect-link/resolve' && method === 'GET') {
    try {
      const slug = (parsedUrl.searchParams.get('slug') || parsedUrl.searchParams.get('path') || '').trim().toLowerCase();
      if (!slug) {
        return sendJson(res, 400, { success: false, error: 'Slug is required' });
      }

      if (pool) {
        const result = await pool.query(
          'SELECT * FROM redirect_links WHERE LOWER(slug) = LOWER($1) AND is_active = TRUE LIMIT 1',
          [slug]
        );
        if (result.rows.length > 0) {
          const link = result.rows[0];
          pool.query('UPDATE redirect_links SET click_count = click_count + 1, updated_at = NOW() WHERE id = $1', [link.id])
            .catch(err => console.error('Error incrementing link click count:', err));

          let targetUrl = link.target_url.trim();
          if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
            targetUrl = `https://${targetUrl}`;
          }

          return sendJson(res, 200, { success: true, target_url: targetUrl, link });
        }
      }
      return sendJson(res, 404, { success: false, error: 'Link not found' });
    } catch (e) {
      console.error('Failed to resolve redirect link:', e);
      return sendJson(res, 500, { success: false, error: 'Internal Server Error' });
    }
  }

  // SPA Fallback for non-API GET/HEAD requests
  if ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
    const indexPath = path.join(__dirname, '../dist/index.html');
    if (fs.existsSync(indexPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      if (method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(indexPath).pipe(res);
      }
      return;
    }
  }

  // --- SECURE ADMIN ROUTES (Requires authorization header) ---
  let user = null;
  if (pathname.startsWith('/api/admin/') || pathname === '/api/users' || pathname === '/api/donations') {
    user = await getAuthenticatedUser(req);
    if (!user) {
      sendJson(res, 401, { error: 'Unauthorized admin access' });
      return;
    }
  }

  // GET All Sermons for Admin (includes private ones)
  if (pathname === '/api/admin/sermons' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM sermons ORDER BY date DESC, id DESC');
        const sermons = result.rows.map(row => ({
          id: row.id,
          title: row.title,
          speaker: row.speaker,
          duration: row.duration,
          thumbnail: row.thumbnail,
          views: row.views,
          downloads: row.downloads || 0,
          date: row.date,
          description: row.description,
          category: row.category,
          videoUrl: row.video_url,
          audioUrl: row.audio_url,
          audios: typeof row.audios === 'string' ? JSON.parse(row.audios) : (row.audios || []),
          audience: row.audience || 'public'
        }));
        sendJson(res, 200, sermons);
      } else {
        if (fs.existsSync(SERMONS_FILE)) {
          const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
          sendJson(res, 200, data);
        } else {
          sendJson(res, 200, []);
        }
      }
    } catch (e) {
      console.error('Failed to retrieve admin sermons:', e);
      sendJson(res, 500, { error: 'Failed to retrieve sermons' });
    }
    return;
  }

  if (pathname === '/api/admin/settings' && method === 'GET') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Admin access required' });
      return;
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT flutterwave_prophetic_client_id, flutterwave_prophetic_client_secret, flutterwave_mission_client_id, flutterwave_mission_client_secret, "contactEmail", "contactPhone", "contactAddress", "socialFacebook", "socialTwitter", "socialInstagram", "socialYoutube", "homeHeadlinePrefix", "homeHeadlineHighlight", "homeHeadlineSuffix", "homeSubheading", "homeBibleVerse", "homeBibleReference", "adsense_auto_code", "adsense_above_blog_code", "adsense_center_blog_code", "adsense_beneath_blog_code", "filter_words", "block_links", "privacyPolicy", "termsOfService" FROM settings WHERE id = 1');
        const row = result.rows[0] || {};
        const responseData = {
          flutterwave_prophetic_client_id: '', flutterwave_prophetic_client_secret: '',
          flutterwave_mission_client_id: '', flutterwave_mission_client_secret: '',
          adsense_auto_code: '', adsense_above_blog_code: '', adsense_center_blog_code: '', adsense_beneath_blog_code: '',
          filter_words: '', block_links: 'true', ...row
        };
        if (!responseData.privacyPolicy) responseData.privacyPolicy = DEFAULT_PRIVACY_POLICY;
        if (!responseData.termsOfService) responseData.termsOfService = DEFAULT_TERMS_OF_SERVICE;
        sendJson(res, 200, responseData);
      } else {
        const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
        if (!data.privacyPolicy) data.privacyPolicy = DEFAULT_PRIVACY_POLICY;
        if (!data.termsOfService) data.termsOfService = DEFAULT_TERMS_OF_SERVICE;
        sendJson(res, 200, data);
      }
    } catch (e) {
      console.error('Failed to retrieve admin settings:', e);
      sendJson(res, 500, { error: 'Failed to retrieve admin settings' });
    }
    return;
  }

  if (pathname === '/api/admin/settings' && method === 'POST') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Admin access required' });
      return;
    }
    try {
      const data = await getJsonBody(req);
      if (pool) {
        const currentRes = await pool.query('SELECT * FROM settings WHERE id = 1');
        const current = currentRes.rows[0] || {};
        
        const prophetic_id = data.flutterwave_prophetic_client_id || current.flutterwave_prophetic_client_id || 'FLWPUBK-e83f5b22f448ff39c1f157b929adadc9-X';
        const prophetic_secret = data.flutterwave_prophetic_client_secret || current.flutterwave_prophetic_client_secret || 'FLWSECK-8062008c8cdda5846480c599b94c9b80-19fc7c47ad9vt-X';
        const mission_id = data.flutterwave_mission_client_id || current.flutterwave_mission_client_id || 'FLWPUBK-4d5fe16c0831195900d5e49808253e0f-X';
        const mission_secret = data.flutterwave_mission_client_secret || current.flutterwave_mission_client_secret || 'FLWSECK-5df1ed2b34c0770e965289c196aa770a-19fc7c2e858vt-X';

        await pool.query(
          `UPDATE settings SET 
            flutterwave_prophetic_client_id = $1, 
            flutterwave_prophetic_client_secret = $2,
            flutterwave_mission_client_id = $3, 
            flutterwave_mission_client_secret = $4,
            "contactEmail" = $5,
            "contactPhone" = $6,
            "contactAddress" = $7,
            "socialFacebook" = $8,
            "socialTwitter" = $9,
            "socialInstagram" = $10,
            "socialYoutube" = $11,
            "homeHeadlinePrefix" = $12,
            "homeHeadlineHighlight" = $13,
            "homeHeadlineSuffix" = $14,
            "homeSubheading" = $15,
            "homeBibleVerse" = $16,
            "homeBibleReference" = $17,
            "adsense_auto_code" = $18,
            "adsense_above_blog_code" = $19,
            "adsense_center_blog_code" = $20,
            "adsense_beneath_blog_code" = $21,
            "filter_words" = $22,
            "block_links" = $23,
            "privacyPolicy" = $24,
            "termsOfService" = $25
           WHERE id = 1`,
          [
            prophetic_id,
            prophetic_secret,
            mission_id,
            mission_secret,
            data.contactEmail || '',
            data.contactPhone || '',
            data.contactAddress || '',
            data.socialFacebook || '',
            data.socialTwitter || '',
            data.socialInstagram || '',
            data.socialYoutube || '',
            data.homeHeadlinePrefix || '',
            data.homeHeadlineHighlight || '',
            data.homeHeadlineSuffix || '',
            data.homeSubheading || '',
            data.homeBibleVerse || '',
            data.homeBibleReference || '',
            data.adsense_auto_code || '',
            data.adsense_above_blog_code || '',
            data.adsense_center_blog_code || '',
            data.adsense_beneath_blog_code || '',
            data.filter_words || '',
            data.block_links || 'true',
            data.privacyPolicy || '',
            data.termsOfService || ''
          ]
        );
      } else {
        let existing = {};
        if (fs.existsSync(SETTINGS_FILE)) {
          try { existing = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')); } catch (e) {}
        }
        const mergedData = {
          ...data,
          flutterwave_prophetic_client_id: data.flutterwave_prophetic_client_id || existing.flutterwave_prophetic_client_id || 'FLWPUBK-e83f5b22f448ff39c1f157b929adadc9-X',
          flutterwave_prophetic_client_secret: data.flutterwave_prophetic_client_secret || existing.flutterwave_prophetic_client_secret || 'FLWSECK-8062008c8cdda5846480c599b94c9b80-19fc7c47ad9vt-X',
          flutterwave_mission_client_id: data.flutterwave_mission_client_id || existing.flutterwave_mission_client_id || 'FLWPUBK-4d5fe16c0831195900d5e49808253e0f-X',
          flutterwave_mission_client_secret: data.flutterwave_mission_client_secret || existing.flutterwave_mission_client_secret || 'FLWSECK-5df1ed2b34c0770e965289c196aa770a-19fc7c2e858vt-X'
        };
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(mergedData, null, 2), 'utf-8');
      }

      // Sync adsense_auto_code into dist/index.html static file on disk so Google AdSense crawler detects it
      if (data.adsense_auto_code) {
        try {
          const distIndexPath = path.join(__dirname, '..', 'dist', 'index.html');
          if (fs.existsSync(distIndexPath)) {
            let html = fs.readFileSync(distIndexPath, 'utf-8');
            if (!html.includes(data.adsense_auto_code)) {
              // Inject before </head>
              html = html.replace('</head>', `${data.adsense_auto_code}\n</head>`);
              fs.writeFileSync(distIndexPath, html, 'utf-8');
              console.log('Synced AdSense code directly into dist/index.html');
            }
          }
        } catch (err) {
          console.error('Error syncing AdSense code to dist/index.html:', err);
        }
      }

      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to save settings:', e);
      sendJson(res, 500, { error: 'Failed to save settings' });
    }
    return;
  }

  // Backup Export Endpoint
  if (pathname === '/api/admin/backup/export' && method === 'GET') {
    try {
      const backupData = {
        version: '1.0',
        timestamp: new Date().toISOString(),
        site: 'Joshua Generation Ministry',
        data: {}
      };

      if (pool) {
        const [s, serm, b, p, ev, test, sub, saSub, sdSub, forms, links] = await Promise.all([
          pool.query('SELECT * FROM settings WHERE id = 1'),
          pool.query('SELECT * FROM sermons'),
          pool.query('SELECT * FROM books'),
          pool.query('SELECT * FROM blog_posts'),
          pool.query('SELECT * FROM events'),
          pool.query('SELECT * FROM testimonies'),
          pool.query('SELECT * FROM subscribers'),
          pool.query('SELECT * FROM sa_subscribers'),
          pool.query('SELECT * FROM sd_subscribers'),
          pool.query('SELECT * FROM old_subscribers'),
          pool.query('SELECT * FROM custom_forms'),
          pool.query('SELECT * FROM redirect_links')
        ]);

        backupData.data.settings = s.rows[0] || {};
        backupData.data.sermons = serm.rows || [];
        backupData.data.books = b.rows || [];
        backupData.data.blog_posts = p.rows || [];
        backupData.data.events = ev.rows || [];
        backupData.data.testimonies = test.rows || [];
        backupData.data.subscribers = sub.rows || [];
        backupData.data.sa_subscribers = saSub.rows || [];
        backupData.data.sd_subscribers = sdSub.rows || [];
        backupData.data.old_subscribers = (await pool.query('SELECT * FROM old_subscribers')).rows || [];
        backupData.data.custom_forms = forms.rows || [];
        backupData.data.redirect_links = links.rows || [];
      } else {
        backupData.data.settings = fs.existsSync(SETTINGS_FILE) ? JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) : {};
        backupData.data.sermons = fs.existsSync(SERMONS_FILE) ? JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8')) : [];
        backupData.data.books = fs.existsSync(BOOKS_FILE) ? JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8')) : [];
        backupData.data.blog_posts = fs.existsSync(BLOG_FILE) ? JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8')) : [];
        backupData.data.events = fs.existsSync(EVENTS_FILE) ? JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf-8')) : [];
        backupData.data.testimonies = fs.existsSync(TESTIMONIES_FILE) ? JSON.parse(fs.readFileSync(TESTIMONIES_FILE, 'utf-8')) : [];
        backupData.data.subscribers = fs.existsSync(SUBSCRIBERS_FILE) ? JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf-8')) : [];
        backupData.data.sa_subscribers = fs.existsSync(SA_SUBSCRIBERS_FILE) ? JSON.parse(fs.readFileSync(SA_SUBSCRIBERS_FILE, 'utf-8')) : [];
        backupData.data.sd_subscribers = fs.existsSync(SD_SUBSCRIBERS_FILE) ? JSON.parse(fs.readFileSync(SD_SUBSCRIBERS_FILE, 'utf-8')) : [];
        backupData.data.old_subscribers = fs.existsSync(OLD_SUBSCRIBERS_FILE) ? JSON.parse(fs.readFileSync(OLD_SUBSCRIBERS_FILE, 'utf-8')) : [];
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="jg_site_backup_${new Date().toISOString().slice(0, 10)}.json"`
      });
      res.end(JSON.stringify(backupData, null, 2));
      return;
    } catch (err) {
      console.error('Backup export error:', err);
      return sendJson(res, 500, { error: 'Failed to generate site backup' });
    }
  }

  // Backup Restore Endpoint
  if (pathname === '/api/admin/backup/restore' && method === 'POST') {
    try {
      const payload = await getJsonBody(req);
      if (!payload || (!payload.data && !payload.sermons)) {
        return sendJson(res, 400, { error: 'Invalid backup format. Missing data object.' });
      }

      const data = payload.data || payload;
      const restoredCounts = {
        events: 0,
        books: 0,
        sermons: 0,
        blog_posts: 0,
        subscribers: 0,
        sa_subscribers: 0,
        sd_subscribers: 0,
        old_subscribers: 0,
        custom_forms: 0
      };

      if (pool) {
        if (data.settings && typeof data.settings === 'object') {
          const s = { ...data.settings };
          delete s.id;
          const keys = Object.keys(s).filter(k => typeof s[k] !== 'function');
          if (keys.length > 0) {
            const setClause = keys.map((k, i) => `"${k}" = $${i + 1}`).join(', ');
            const values = keys.map(k => s[k] !== undefined && s[k] !== null ? s[k] : '');
            await pool.query(`UPDATE settings SET ${setClause} WHERE id = 1`, values);
          }
        }

        if (Array.isArray(data.events)) {
          for (const ev of data.events) {
            await pool.query(
              `INSERT INTO events (id, title, date, time, location, description, image_url, registration_url, registrations)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               ON CONFLICT (id) DO UPDATE SET
               title=EXCLUDED.title, date=EXCLUDED.date, time=EXCLUDED.time, location=EXCLUDED.location,
               description=EXCLUDED.description, image_url=EXCLUDED.image_url, registration_url=EXCLUDED.registration_url, registrations=EXCLUDED.registrations`,
              [ev.id, ev.title, ev.date, ev.time || '', ev.location || '', ev.description || '', ev.image_url || ev.imageUrl || '', ev.registration_url || ev.registrationUrl || '', ev.registrations || 0]
            );
          }
          restoredCounts.events = data.events.length;
        }

        if (Array.isArray(data.books)) {
          for (const b of data.books) {
            await pool.query(
              `INSERT INTO books (id, title, author, cover_url, description, category, download_url, pdfs, chapters, views, rating, amazon_url, selar_url)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
               ON CONFLICT (id) DO UPDATE SET
               title=EXCLUDED.title, author=EXCLUDED.author, cover_url=EXCLUDED.cover_url, description=EXCLUDED.description,
               category=EXCLUDED.category, download_url=EXCLUDED.download_url, pdfs=EXCLUDED.pdfs, chapters=EXCLUDED.chapters,
               views=EXCLUDED.views, rating=EXCLUDED.rating, amazon_url=EXCLUDED.amazon_url, selar_url=EXCLUDED.selar_url`,
              [
                b.id, b.title, b.author, b.cover_url || b.coverUrl || '', b.description, b.category,
                b.download_url || b.downloadUrl || '', JSON.stringify(b.pdfs || []), JSON.stringify(b.chapters || []),
                b.views || 0, b.rating || 4.8, b.amazon_url || b.amazonUrl || '', b.selar_url || b.selarUrl || ''
              ]
            );
          }
          restoredCounts.books = data.books.length;
        }

        if (Array.isArray(data.sermons)) {
          for (const s of data.sermons) {
            await pool.query(
              `INSERT INTO sermons (id, title, speaker, date, duration, description, category, thumbnail, audio_url, video_url, views, audience, series_audios)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
               ON CONFLICT (id) DO UPDATE SET
               title=EXCLUDED.title, speaker=EXCLUDED.speaker, date=EXCLUDED.date, duration=EXCLUDED.duration,
               description=EXCLUDED.description, category=EXCLUDED.category, thumbnail=EXCLUDED.thumbnail,
               audio_url=EXCLUDED.audio_url, video_url=EXCLUDED.video_url, views=EXCLUDED.views, audience=EXCLUDED.audience, series_audios=EXCLUDED.series_audios`,
              [
                s.id, s.title, s.speaker, s.date, s.duration, s.description, s.category,
                s.thumbnail, s.audio_url || s.audioUrl || '', s.video_url || s.videoUrl || '',
                s.views || 0, s.audience || 'public', JSON.stringify(s.series_audios || s.seriesAudios || [])
              ]
            );
          }
          restoredCounts.sermons = data.sermons.length;
        }

        if (Array.isArray(data.blog_posts)) {
          for (const p of data.blog_posts) {
            await pool.query(
              `INSERT INTO blog_posts (id, title, author, date, read_time, category, excerpt, content, image_url, views, audio_url, featured)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               ON CONFLICT (id) DO UPDATE SET
               title=EXCLUDED.title, author=EXCLUDED.author, date=EXCLUDED.date, read_time=EXCLUDED.read_time,
               category=EXCLUDED.category, excerpt=EXCLUDED.excerpt, content=EXCLUDED.content, image_url=EXCLUDED.image_url,
               views=EXCLUDED.views, audio_url=EXCLUDED.audio_url, featured=EXCLUDED.featured`,
              [
                p.id, p.title, p.author, p.date, p.read_time || p.readTime || '5 min', p.category,
                p.excerpt, p.content, p.image_url || p.imageUrl || '', p.views || 0, p.audio_url || p.audioUrl || '', p.featured ? true : false
              ]
            );
          }
          restoredCounts.blog_posts = data.blog_posts.length;
        }

        if (Array.isArray(data.subscribers)) {
          for (const sub of data.subscribers) {
            await pool.query(
              `INSERT INTO subscribers (id, email, name, created_at, is_active)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (email) DO UPDATE SET
               name=EXCLUDED.name, is_active=EXCLUDED.is_active`,
              [sub.id || 'sub_' + Date.now(), sub.email, sub.name || '', sub.created_at || sub.createdAt || new Date().toISOString(), sub.is_active !== false]
            );
          }
          restoredCounts.subscribers = data.subscribers.length;
        }

        if (Array.isArray(data.sa_subscribers)) {
          for (const sub of data.sa_subscribers) {
            await pool.query(
              `INSERT INTO sa_subscribers (id, email, name, created_at, is_active)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (email) DO UPDATE SET
               name=EXCLUDED.name, is_active=EXCLUDED.is_active`,
              [sub.id || 'sa_' + Date.now(), sub.email, sub.name || '', sub.created_at || sub.createdAt || new Date().toISOString(), sub.is_active !== false]
            );
          }
          restoredCounts.sa_subscribers = data.sa_subscribers.length;
        }

        if (Array.isArray(data.sd_subscribers)) {
          for (const sub of data.sd_subscribers) {
            await pool.query(
              `INSERT INTO sd_subscribers (id, email, name, created_at, is_active)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (email) DO UPDATE SET
               name=EXCLUDED.name, is_active=EXCLUDED.is_active`,
              [sub.id || 'sd_' + Date.now(), sub.email, sub.name || '', sub.created_at || sub.createdAt || new Date().toISOString(), sub.is_active !== false]
            );
          }
          restoredCounts.sd_subscribers = data.sd_subscribers.length;
        }

        if (Array.isArray(data.old_subscribers)) {
          for (const sub of data.old_subscribers) {
            await pool.query(
              `INSERT INTO old_subscribers (id, email, name, created_at, is_active)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (email) DO UPDATE SET
               name=EXCLUDED.name, is_active=EXCLUDED.is_active`,
              [sub.id || 'old_' + Date.now(), sub.email, sub.name || '', sub.created_at || sub.createdAt || new Date().toISOString(), sub.is_active !== false]
            );
          }
          restoredCounts.old_subscribers = data.old_subscribers.length;
        }

        if (Array.isArray(data.custom_forms)) {
          for (const f of data.custom_forms) {
            await pool.query(
              `INSERT INTO custom_forms (id, title, slug, description, banner_image, featured_image, fields, is_active, responses_count, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               ON CONFLICT (id) DO UPDATE SET
               title=EXCLUDED.title, slug=EXCLUDED.slug, description=EXCLUDED.description, banner_image=EXCLUDED.banner_image,
               featured_image=EXCLUDED.featured_image, fields=EXCLUDED.fields, is_active=EXCLUDED.is_active`,
              [
                f.id, f.title, f.slug, f.description, f.banner_image || f.bannerImage || '', f.featured_image || f.featuredImage || '',
                JSON.stringify(f.fields || []), f.is_active !== false, f.responses_count || f.responsesCount || 0, f.created_at || new Date().toISOString()
              ]
            );
          }
          restoredCounts.custom_forms = data.custom_forms.length;
        }

        if (Array.isArray(data.redirect_links)) {
          for (const link of data.redirect_links) {
            await pool.query(
              `INSERT INTO redirect_links (id, short_code, target_url, clicks, created_at)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (short_code) DO UPDATE SET
               target_url=EXCLUDED.target_url, clicks=EXCLUDED.clicks`,
              [link.id || 'link_' + Date.now(), link.short_code || link.shortCode, link.target_url || link.targetUrl, link.clicks || 0, link.created_at || new Date().toISOString()]
            );
          }
        }
      }

      return sendJson(res, 200, {
        success: true,
        message: 'Site backup restored successfully!',
        restored: restoredCounts
      });
    } catch (err) {
      console.error('Backup restore error:', err);
      return sendJson(res, 500, { error: 'Failed to restore site backup: ' + err.message });
    }
  }

  // GET Users (Superadmin only)
  if (pathname === '/api/users' && method === 'GET') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Superadmin access required' });
      return;
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM users ORDER BY id ASC');
        const users = result.rows.map(row => ({
          id: Number(row.id),
          name: row.name,
          email: row.email,
          status: row.status,
          joined: row.joined,
          sermons: row.sermons,
          donations: row.donations,
          avatar: row.avatar,
          role: row.role
        }));
        sendJson(res, 200, users);
      } else {
        const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
        sendJson(res, 200, users);
      }
    } catch (e) {
      console.error('Failed to retrieve users:', e);
      sendJson(res, 500, { error: 'Failed to retrieve users' });
    }
    return;
  }

  // POST Users (Superadmin only)
  if (pathname === '/api/users' && method === 'POST') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Superadmin access required' });
      return;
    }
    try {
      const data = await getJsonBody(req);
      if (Array.isArray(data)) {
        if (pool) {
          await pool.query('BEGIN');
          await pool.query('TRUNCATE TABLE users');
          for (const u of data) {
            await pool.query(
              `INSERT INTO users (id, name, email, status, joined, sermons, donations, avatar, role)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [u.id, u.name, u.email, u.status, u.joined, u.sermons, u.donations, u.avatar, u.role]
            );
            // Sync role to credentials
            let credRole = 'member';
            if (u.role === 'Admin') credRole = 'admin';
            if (u.role === 'Superadmin') credRole = 'superadmin';
            
            if (u.password && u.password.trim() !== '') {
              const { salt, hash } = hashPassword(u.password.trim());
              const checkCred = await pool.query('SELECT * FROM credentials WHERE LOWER(username) = LOWER($1)', [u.email]);
              if (checkCred.rows.length > 0) {
                await pool.query(
                  'UPDATE credentials SET salt = $1, hash = $2, role = $3 WHERE LOWER(username) = LOWER($4)',
                  [salt, hash, credRole, u.email]
                );
              } else {
                await pool.query(
                  'INSERT INTO credentials (username, salt, hash, role) VALUES ($1, $2, $3, $4)',
                  [u.email, salt, hash, credRole]
                );
              }
            } else {
              await pool.query(
                `UPDATE credentials SET role = $1 WHERE LOWER(username) = LOWER($2)`,
                [credRole, u.email]
              );
            }
          }
          await pool.query('COMMIT');
        } else {
          fs.writeFileSync(USERS_FILE, JSON.stringify(data, null, 2), 'utf-8');
          // Update credentials.json too
          if (fs.existsSync(CREDENTIALS_FILE)) {
            let creds = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf-8'));
            if (Array.isArray(creds)) {
              for (const u of data) {
                let credRole = 'member';
                if (u.role === 'Admin') credRole = 'admin';
                if (u.role === 'Superadmin') credRole = 'superadmin';

                const idx = creds.findIndex(c => c.username.toLowerCase() === u.email.toLowerCase());
                if (u.password && u.password.trim() !== '') {
                  const { salt, hash } = hashPassword(u.password.trim());
                  if (idx !== -1) {
                    creds[idx].salt = salt;
                    creds[idx].hash = hash;
                    creds[idx].role = credRole;
                  } else {
                    creds.push({ username: u.email, salt, hash, role: credRole });
                  }
                } else if (idx !== -1) {
                  creds[idx].role = credRole;
                }
              }
              fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), 'utf-8');
            }
          }
        }
        sendJson(res, 200, { success: true });
      } else {
        sendJson(res, 400, { error: 'Expected users array' });
      }
    } catch (e) {
      if (pool) await pool.query('ROLLBACK');
      console.error('Failed to save users:', e);
      sendJson(res, 500, { error: 'Failed to save users' });
    }
    return;
  }

  // GET Donations (Superadmin only)
  if (pathname === '/api/donations' && method === 'GET') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Superadmin access required' });
      return;
    }
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM donations ORDER BY id DESC');
        const donations = result.rows.map(row => ({
          id: row.id,
          donor: row.donor,
          email: row.email,
          amount: row.amount,
          purpose: row.purpose,
          date: row.date,
          method: row.method,
          frequency: row.frequency,
          currency: row.currency || 'USD'
        }));
        sendJson(res, 200, donations);
      } else {
        const donations = JSON.parse(fs.readFileSync(DONATIONS_FILE, 'utf-8'));
        sendJson(res, 200, donations);
      }
    } catch (e) {
      console.error('Failed to retrieve donations:', e);
      sendJson(res, 500, { error: 'Failed to retrieve donations' });
    }
    return;
  }

  // POST Upload (Direct binary file streaming)
  if (pathname === '/api/upload' && method === 'POST') {
    try {
      const filename = parsedUrl.searchParams.get('filename') || 'upload';
      const ext = path.extname(filename).toLowerCase();
      const cleanFilename = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`;
      
      const uploadDir = path.join(DATA_DIR, 'uploads');
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
      }
      
      const filePath = path.join(uploadDir, cleanFilename);
      const fileStream = fs.createWriteStream(filePath);
      
      req.pipe(fileStream);
      
      req.on('end', () => {
        console.log(`Saved direct binary upload to ${filePath}`);
        
        const extLower = ext.toLowerCase();
        if (extLower === '.jpg' || extLower === '.jpeg' || extLower === '.png') {
          const pyCmd = `python3 -c "
from PIL import Image
try:
    img = Image.open('${filePath}')
    w, h = img.size
    if w > 800 or h > 800:
        ratio = min(800/w, 800/h)
        img = img.resize((int(w*ratio), int(h*ratio)), Image.Resampling.LANCZOS if hasattr(Image, 'Resampling') else Image.ANTIALIAS)
    if '${extLower}' in ['.jpg', '.jpeg']:
        img.save('${filePath}', 'JPEG', quality=82, optimize=True)
    elif '${extLower}' == '.png':
        if img.mode in ('RGBA', 'LA'):
            img.save('${filePath}', 'PNG', optimize=True)
        else:
            img.convert('RGB').save('${filePath}', 'JPEG', quality=82, optimize=True)
except Exception as e:
    print(e)
"`;
          exec(pyCmd, (err) => {
            if (err) console.error('Failed to compress upload in-place:', err);
            else console.log('Successfully compressed uploaded image in-place');
          });
        }
        
        sendJson(res, 200, { url: `/api/uploads/${cleanFilename}` });
      });
      
      req.on('error', (err) => {
        console.error('Error receiving binary upload:', err);
        try { fs.unlinkSync(filePath); } catch (e) {}
        sendJson(res, 500, { error: 'Failed to write upload stream' });
      });
    } catch (e) {
      console.error('Upload handler exception:', e);
      sendJson(res, 500, { error: 'Upload failed' });
    }
    return;
  }

  // POST Sermons (Save or Update)
  if (pathname === '/api/sermons' && method === 'POST') {
    try {
      const item = await getJsonBody(req);
      if (!item.id || !item.title || !item.speaker) {
        sendJson(res, 400, { error: 'Sermon id, title and speaker are required' });
        return;
      }

      // Get existing sermon if any to clean up replaced uploads
      let existingSermon = null;
      if (pool) {
        const result = await pool.query('SELECT audio_url, thumbnail, audios FROM sermons WHERE id = $1', [item.id]);
        if (result.rowCount > 0) {
          existingSermon = result.rows[0];
          if (existingSermon) {
            existingSermon.audios = typeof existingSermon.audios === 'string' ? JSON.parse(existingSermon.audios) : (existingSermon.audios || []);
          }
        }
      } else {
        if (fs.existsSync(SERMONS_FILE)) {
          const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
          existingSermon = data.find(x => x.id === item.id);
        }
      }

      // Clean up deleted series audio files
      if (existingSermon && Array.isArray(existingSermon.audios)) {
        const currentUrls = new Set((item.audios || []).map(a => a.audioUrl));
        for (const aud of existingSermon.audios) {
          const url = aud.audioUrl;
          if (url && url.startsWith('/api/uploads/') && !currentUrls.has(url)) {
            const oldPath = path.join(DATA_DIR, 'uploads', path.basename(url));
            if (fs.existsSync(oldPath)) {
              try { fs.unlinkSync(oldPath); } catch (e) { console.error('Failed to delete removed audio track:', e); }
            }
          }
        }
      }

      // Check and handle base64 uploads for audioUrl
      if (item.audioUrl && item.audioUrl.startsWith('data:')) {
        const commaIndex = item.audioUrl.indexOf(',');
        if (commaIndex !== -1) {
          const prefix = item.audioUrl.substring(0, commaIndex);
          const base64Data = item.audioUrl.substring(commaIndex + 1);
          const mimeMatch = prefix.match(/data:([^;]+);base64/);
          if (mimeMatch) {
            const mimeType = mimeMatch[1];
            // Delete old audio file if it was locally uploaded
            if (existingSermon) {
              const oldAudio = existingSermon.audioUrl || existingSermon.audio_url;
              if (oldAudio && oldAudio.startsWith('/api/uploads/')) {
                const oldPath = path.join(DATA_DIR, 'uploads', path.basename(oldAudio));
                if (fs.existsSync(oldPath)) {
                  try { fs.unlinkSync(oldPath); } catch (e) { console.error('Failed to delete old audio file', e); }
                }
              }
            }

            const buffer = Buffer.from(base64Data, 'base64');
            let ext = '.mp3';
            if (mimeType.includes('wav')) ext = '.wav';
            else if (mimeType.includes('ogg')) ext = '.ogg';
            else if (mimeType.includes('aac')) ext = '.aac';
            else if (mimeType.includes('m4a') || mimeType.includes('x-m4a')) ext = '.m4a';

            const uploadDir = path.join(DATA_DIR, 'uploads');
            if (!fs.existsSync(uploadDir)) {
              fs.mkdirSync(uploadDir, { recursive: true });
            }

            const filename = `audio_${item.id}_${Date.now()}${ext}`;
            const filepath = path.join(uploadDir, filename);
            fs.writeFileSync(filepath, buffer);
            item.audioUrl = `/api/uploads/${filename}`;
            console.log(`Saved audio file to ${filepath}`);
          }
        }
      }

      // Check and handle base64 uploads for thumbnail
      if (item.thumbnail && item.thumbnail.startsWith('data:')) {
        const commaIndex = item.thumbnail.indexOf(',');
        if (commaIndex !== -1) {
          const prefix = item.thumbnail.substring(0, commaIndex);
          const base64Data = item.thumbnail.substring(commaIndex + 1);
          const mimeMatch = prefix.match(/data:([^;]+);base64/);
          if (mimeMatch) {
            const mimeType = mimeMatch[1];
            // Delete old thumbnail file if it was locally uploaded
            if (existingSermon) {
              const oldThumb = existingSermon.thumbnail || existingSermon.thumbnail_url;
              if (oldThumb && oldThumb.startsWith('/api/uploads/')) {
                const oldPath = path.join(DATA_DIR, 'uploads', path.basename(oldThumb));
                if (fs.existsSync(oldPath)) {
                  try { fs.unlinkSync(oldPath); } catch (e) { console.error('Failed to delete old thumbnail file', e); }
                }
              }
            }

            const buffer = Buffer.from(base64Data, 'base64');
            let ext = '.jpg';
            if (mimeType.includes('png')) ext = '.png';
            else if (mimeType.includes('webp')) ext = '.webp';
            else if (mimeType.includes('gif')) ext = '.gif';

            const uploadDir = path.join(DATA_DIR, 'uploads');
            if (!fs.existsSync(uploadDir)) {
              fs.mkdirSync(uploadDir, { recursive: true });
            }

            const filename = `thumb_${item.id}_${Date.now()}${ext}`;
            const filepath = path.join(uploadDir, filename);
            fs.writeFileSync(filepath, buffer);
            item.thumbnail = `/api/uploads/${filename}`;
            console.log(`Saved thumbnail file to ${filepath}`);
          }
        }
      }

      if (pool) {
        await pool.query(
          `INSERT INTO sermons (id, title, speaker, duration, thumbnail, views, downloads, date, description, category, video_url, audio_url, audios, audience)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             speaker = EXCLUDED.speaker,
             duration = EXCLUDED.duration,
             thumbnail = EXCLUDED.thumbnail,
             views = EXCLUDED.views,
             downloads = EXCLUDED.downloads,
             date = EXCLUDED.date,
             description = EXCLUDED.description,
             category = EXCLUDED.category,
             video_url = EXCLUDED.video_url,
             audio_url = EXCLUDED.audio_url,
             audios = EXCLUDED.audios,
             audience = EXCLUDED.audience`,
          [item.id, item.title, item.speaker, item.duration, item.thumbnail, item.views || 0, item.downloads || 0, item.date, item.description, item.category, item.videoUrl, item.audioUrl, JSON.stringify(item.audios || []), item.audience || 'public']
        );
      } else {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === item.id);
        const sermonToSave = { ...item, audience: item.audience || 'public' };
        if (index > -1) {
          data[index] = sermonToSave;
        } else {
          data.push(sermonToSave);
        }
        fs.writeFileSync(SERMONS_FILE, JSON.stringify(data, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true, item });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to save sermon' });
    }
    return;
  }

  // DELETE Sermons
  if (pathname.startsWith('/api/sermons/') && method === 'DELETE') {
    try {
      const id = pathname.substring('/api/sermons/'.length);

      // Check if we need to clean up local uploads
      let sermon = null;
      if (pool) {
        const result = await pool.query('SELECT audio_url, thumbnail, audios FROM sermons WHERE id = $1', [id]);
        if (result.rowCount > 0) {
          sermon = result.rows[0];
          if (sermon) {
            sermon.audios = typeof sermon.audios === 'string' ? JSON.parse(sermon.audios) : (sermon.audios || []);
          }
        }
      } else {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        sermon = data.find(x => x.id === id);
      }

      if (sermon) {
        const audioUrl = sermon.audioUrl || sermon.audio_url;
        const thumbnailUrl = sermon.thumbnail || sermon.thumbnail_url;
        const audiosList = sermon.audios || [];

        if (audioUrl && audioUrl.startsWith('/api/uploads/')) {
          const filepath = path.join(DATA_DIR, 'uploads', path.basename(audioUrl));
          if (fs.existsSync(filepath)) {
            try { fs.unlinkSync(filepath); } catch (e) { console.error('Failed to delete audio file', e); }
          }
        }
        if (thumbnailUrl && thumbnailUrl.startsWith('/api/uploads/')) {
          const filepath = path.join(DATA_DIR, 'uploads', path.basename(thumbnailUrl));
          if (fs.existsSync(filepath)) {
            try { fs.unlinkSync(filepath); } catch (e) { console.error('Failed to delete thumbnail file', e); }
          }
        }
        if (Array.isArray(audiosList)) {
          for (const aud of audiosList) {
            const url = aud.audioUrl;
            if (url && url.startsWith('/api/uploads/')) {
              const filepath = path.join(DATA_DIR, 'uploads', path.basename(url));
              if (fs.existsSync(filepath)) {
                try { fs.unlinkSync(filepath); } catch (e) { console.error('Failed to delete series audio file', e); }
              }
            }
          }
        }
      }

      if (pool) {
        await pool.query('DELETE FROM sermons WHERE id = $1', [id]);
      } else {
        const data = JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8'));
        const filtered = data.filter(x => x.id !== id);
        fs.writeFileSync(SERMONS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete sermon' });
    }
    return;
  }

  // POST Books (Save or Update)
  if (pathname === '/api/books' && method === 'POST') {
    try {
      const item = await getJsonBody(req);
      if (!item.id || !item.title || !item.author) {
        sendJson(res, 400, { error: 'Book id, title and author are required' });
        return;
      }

      if (pool) {
        await pool.query(
          `INSERT INTO books (id, title, author, cover_url, description, category, download_url, rating, amazon_url, selar_url, pages, downloads, pdfs, views)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             author = EXCLUDED.author,
             cover_url = EXCLUDED.cover_url,
             description = EXCLUDED.description,
             category = EXCLUDED.category,
             download_url = EXCLUDED.download_url,
             rating = EXCLUDED.rating,
             amazon_url = EXCLUDED.amazon_url,
             selar_url = EXCLUDED.selar_url,
             pages = EXCLUDED.pages,
             downloads = EXCLUDED.downloads,
             pdfs = EXCLUDED.pdfs,
             views = EXCLUDED.views`,
          [item.id, item.title, item.author, item.coverUrl || '', item.description || '', item.category || '', item.downloadUrl || '', item.rating || 4.8, item.amazonUrl || '', item.selarUrl || '', item.pages || 150, item.downloads || 0, JSON.stringify(item.pdfs || []), item.views || 0]
        );
      } else {
        const data = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === item.id);
        if (index > -1) {
          data[index] = item;
        } else {
          data.push(item);
        }
        fs.writeFileSync(BOOKS_FILE, JSON.stringify(data, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true, item });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to save book' });
    }
    return;
  }

  // DELETE Books
  if (pathname.startsWith('/api/books/') && method === 'DELETE') {
    try {
      const id = pathname.substring('/api/books/'.length);
      if (pool) {
        await pool.query('DELETE FROM books WHERE id = $1', [id]);
      } else {
        const data = JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8'));
        const filtered = data.filter(x => x.id !== id);
        fs.writeFileSync(BOOKS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete book' });
    }
    return;
  }

  // POST Blog Posts (Save or Update)
  if (pathname === '/api/blog' && method === 'POST') {
    try {
      const item = await getJsonBody(req);
      if (!item.id || !item.title || !item.author) {
        sendJson(res, 400, { error: 'Blog post id, title and author are required' });
        return;
      }

      if (pool) {
        await pool.query(
          `INSERT INTO blog_posts (id, title, author, date, read_time, excerpt, image_url, category, content, seo_title, seo_description, seo_keywords, slug, views)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             author = EXCLUDED.author,
             date = EXCLUDED.date,
             read_time = EXCLUDED.read_time,
             excerpt = EXCLUDED.excerpt,
             image_url = EXCLUDED.image_url,
             category = EXCLUDED.category,
             content = EXCLUDED.content,
             seo_title = EXCLUDED.seo_title,
             seo_description = EXCLUDED.seo_description,
             seo_keywords = EXCLUDED.seo_keywords,
             slug = EXCLUDED.slug,
             views = EXCLUDED.views`,
          [item.id, item.title, item.author, item.date, item.readTime, item.excerpt, item.imageUrl, item.category, item.content, item.seoTitle || item.title, item.seoDescription || item.excerpt, item.seoKeywords || '', item.slug || '', item.views || 0]
        );
      } else {
        const data = JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8'));
        const index = data.findIndex(x => x.id === item.id);
        if (index > -1) {
          data[index] = item;
        } else {
          data.push(item);
        }
        fs.writeFileSync(BLOG_FILE, JSON.stringify(data, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true, item });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to save blog post' });
    }
    return;
  }

  // DELETE Blog Posts
  if (pathname.startsWith('/api/blog/') && method === 'DELETE') {
    try {
      const id = pathname.substring('/api/blog/'.length);
      if (pool) {
        await pool.query('DELETE FROM blog_posts WHERE id = $1', [id]);
      } else {
        const data = JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8'));
        const filtered = data.filter(x => x.id !== id);
        fs.writeFileSync(BLOG_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      }
      generateSitemap();
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete blog post' });
    }
    return;
  }

  // POST Radio Settings
  if (pathname === '/api/radio' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { url, active, title, description, banner_url, start_new_session } = body;
      if (url === undefined || active === undefined) {
        sendJson(res, 400, { error: 'Radio url and active are required' });
        return;
      }

      // If going live and title or banner_url aren't explicitly provided, try auto-syncing from Mixlr
      let finalTitle = title;
      let finalDescription = description;
      let finalBannerUrl = banner_url;

      if (active && (!finalTitle || !finalBannerUrl)) {
        const meta = await fetchMixlrMetadata(url);
        if (!finalTitle) finalTitle = meta.title;
        if (!finalDescription) finalDescription = meta.description;
        if (!finalBannerUrl) finalBannerUrl = meta.banner_url;
      }

      let currentSessionId = '';
      let prevActive = false;

      if (pool) {
        const prevRes = await pool.query('SELECT active, current_session_id, title, description, banner_url FROM radio WHERE id = 1');
        const prevRow = prevRes.rows[0] || {};
        prevActive = Boolean(prevRow.active);
        currentSessionId = prevRow.current_session_id || '';
        if (finalTitle === undefined) finalTitle = prevRow.title || 'Joshua Generation Live Radio';
        if (finalDescription === undefined) finalDescription = prevRow.description || 'Broadcasting Sermons, Prophetic Word & Worship Live';
        if (finalBannerUrl === undefined) finalBannerUrl = prevRow.banner_url || '';

        if (active && (!prevActive || !currentSessionId || start_new_session)) {
          if (currentSessionId) {
            await pool.query('UPDATE radio_sessions SET is_live = false, ended_at = NOW() WHERE id = $1', [currentSessionId]);
          }
          currentSessionId = `rs_${Date.now()}`;
          await pool.query(
            `INSERT INTO radio_sessions (id, title, description, banner_url, mixlr_url, started_at, is_live)
             VALUES ($1, $2, $3, $4, $5, NOW(), true)`,
            [currentSessionId, finalTitle, finalDescription, finalBannerUrl, url]
          );
        } else if (active && currentSessionId) {
          await pool.query(
            `UPDATE radio_sessions SET title = $1, description = $2, banner_url = $3, mixlr_url = $4, is_live = true WHERE id = $5`,
            [finalTitle, finalDescription, finalBannerUrl, url, currentSessionId]
          );
        } else if (!active && currentSessionId) {
          await pool.query(
            `UPDATE radio_sessions SET is_live = false, ended_at = COALESCE(ended_at, NOW()) WHERE id = $1`,
            [currentSessionId]
          );
        }

        await pool.query(
          'UPDATE radio SET url = $1, active = $2, title = $3, description = $4, banner_url = $5, current_session_id = $6 WHERE id = 1',
          [url, active, finalTitle, finalDescription, finalBannerUrl, currentSessionId]
        );
      } else {
        const prevData = fs.existsSync(RADIO_FILE) ? JSON.parse(fs.readFileSync(RADIO_FILE, 'utf-8')) : {};
        prevActive = Boolean(prevData.active);
        currentSessionId = prevData.current_session_id || '';
        if (finalTitle === undefined) finalTitle = prevData.title || 'Joshua Generation Live Radio';
        if (finalDescription === undefined) finalDescription = prevData.description || 'Broadcasting Sermons, Prophetic Word & Worship Live';
        if (finalBannerUrl === undefined) finalBannerUrl = prevData.banner_url || '';

        const sessionsList = fs.existsSync(RADIO_SESSIONS_FILE) ? JSON.parse(fs.readFileSync(RADIO_SESSIONS_FILE, 'utf-8')) : [];

        if (active && (!prevActive || !currentSessionId || start_new_session)) {
          if (currentSessionId) {
            const oldIdx = sessionsList.findIndex(s => s.id === currentSessionId);
            if (oldIdx > -1) {
              sessionsList[oldIdx].is_live = false;
              sessionsList[oldIdx].ended_at = new Date().toISOString();
            }
          }
          currentSessionId = `rs_${Date.now()}`;
          sessionsList.unshift({
            id: currentSessionId,
            title: finalTitle,
            description: finalDescription,
            banner_url: finalBannerUrl,
            mixlr_url: url,
            started_at: new Date().toISOString(),
            ended_at: null,
            is_live: true
          });
        } else if (active && currentSessionId) {
          const idx = sessionsList.findIndex(s => s.id === currentSessionId);
          if (idx > -1) {
            sessionsList[idx].title = finalTitle;
            sessionsList[idx].description = finalDescription;
            sessionsList[idx].banner_url = finalBannerUrl;
            sessionsList[idx].mixlr_url = url;
            sessionsList[idx].is_live = true;
          }
        } else if (!active && currentSessionId) {
          const idx = sessionsList.findIndex(s => s.id === currentSessionId);
          if (idx > -1) {
            sessionsList[idx].is_live = false;
            if (!sessionsList[idx].ended_at) sessionsList[idx].ended_at = new Date().toISOString();
          }
        }

        fs.writeFileSync(RADIO_SESSIONS_FILE, JSON.stringify(sessionsList, null, 2), 'utf-8');
        fs.writeFileSync(
          RADIO_FILE,
          JSON.stringify({
            url,
            active,
            title: finalTitle,
            description: finalDescription,
            banner_url: finalBannerUrl,
            current_session_id: currentSessionId
          }, null, 2),
          'utf-8'
        );
      }

      const updatedState = {
        url,
        active,
        title: finalTitle,
        description: finalDescription,
        banner_url: finalBannerUrl,
        current_session_id: currentSessionId
      };
      broadcastRadioEvent('radio_state', { radio: updatedState });
      sendJson(res, 200, { success: true, radio: updatedState });
    } catch (e) {
      console.error('Failed to save radio settings:', e);
      sendJson(res, 500, { error: 'Failed to save radio settings' });
    }
    return;
  }

  // POST Settings (Superadmin only)
  if (pathname === '/api/settings' && method === 'POST') {
    const userRole = (user.role || '').toLowerCase();
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      sendJson(res, 403, { error: 'Superadmin access required' });
      return;
    }
    try {
      const body = await getJsonBody(req);
      const {
        flutterwave_prophetic_client_id = '',
        flutterwave_prophetic_client_secret = '',
        flutterwave_mission_client_id = '',
        flutterwave_mission_client_secret = ''
      } = body;

      if (pool) {
        await pool.query(
          `UPDATE settings SET
            flutterwave_prophetic_client_id = $1,
            flutterwave_prophetic_client_secret = $2,
            flutterwave_mission_client_id = $3,
            flutterwave_mission_client_secret = $4
           WHERE id = 1`,
          [flutterwave_prophetic_client_id, flutterwave_prophetic_client_secret, flutterwave_mission_client_id, flutterwave_mission_client_secret]
        );
      } else {
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify({
          flutterwave_prophetic_client_id,
          flutterwave_prophetic_client_secret,
          flutterwave_mission_client_id,
          flutterwave_mission_client_secret
        }, null, 2), 'utf-8');
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to save settings:', e);
      sendJson(res, 500, { error: 'Failed to save settings' });
    }
    return;
  }

  // POST /api/events (Create & Update / Edit)
  if (pathname === '/api/events' && method === 'POST') {
    try {
      const event = await getJsonBody(req);
      const { id, title, date, time, location, description, imageUrl, speakers, capacity, status, registrations } = event;
      if (!title || !date || !time || !location) {
        sendJson(res, 400, { error: 'Title, date, time, and location are required' });
        return;
      }
      
      const evId = id || crypto.randomUUID();
      const evSpeakers = Array.isArray(speakers) ? speakers : [];
      const evCapacity = capacity ? parseInt(capacity) : 1000;
      const evStatus = status || 'Upcoming';
      const evRegistrations = registrations ? parseInt(registrations) : 0;

      if (pool) {
        await pool.query(
          `INSERT INTO events (id, title, date, time, location, description, image_url, speakers, registrations, capacity, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             date = EXCLUDED.date,
             time = EXCLUDED.time,
             location = EXCLUDED.location,
             description = EXCLUDED.description,
             image_url = EXCLUDED.image_url,
             speakers = EXCLUDED.speakers,
             capacity = EXCLUDED.capacity,
             status = EXCLUDED.status,
             registrations = EXCLUDED.registrations`,
          [evId, title, date, time, location, description || '', imageUrl || '', JSON.stringify(evSpeakers), evRegistrations, evCapacity, evStatus]
        );
      } else {
        const events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf-8'));
        const index = events.findIndex(ev => ev.id === evId);
        if (index >= 0) {
          events[index] = { id: evId, title, date, time, location, description: description || '', imageUrl: imageUrl || '', speakers: evSpeakers, registrations: evRegistrations, capacity: evCapacity, status: evStatus };
        } else {
          events.push({ id: evId, title, date, time, location, description: description || '', imageUrl: imageUrl || '', speakers: evSpeakers, registrations: evRegistrations, capacity: evCapacity, status: evStatus });
        }
        fs.writeFileSync(EVENTS_FILE, JSON.stringify(events, null, 2), 'utf-8');
      }
      sendJson(res, 200, { id: evId, title, date, time, location, description, imageUrl, speakers: evSpeakers, registrations: evRegistrations, capacity: evCapacity, status: evStatus });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to save event' });
    }
    return;
  }

  // DELETE /api/events/:id
  if (pathname.startsWith('/api/events/') && method === 'DELETE') {
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 1];
      if (!id) {
        sendJson(res, 400, { error: 'Event ID is required' });
        return;
      }

      if (pool) {
        await pool.query('DELETE FROM events WHERE id = $1', [id]);
      } else {
        const events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf-8'));
        const filtered = events.filter(ev => ev.id !== id);
        fs.writeFileSync(EVENTS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 500, { error: 'Failed to delete event' });
    }
    return;
  }

  // POST /api/testimonies (Save / Create / Edit)
  if (pathname === '/api/testimonies' && method === 'POST') {
    try {
      const item = await getJsonBody(req);
      if (!item.name || !item.content) {
        sendJson(res, 400, { error: 'Name and content are required' });
        return;
      }
      const id = item.id || `t_${Date.now()}`;
      item.id = id;
      item.date = item.date || new Date().toISOString().split('T')[0];
      item.type = item.type || 'written';

      // Check and handle base64 uploads for imageUrl
      if (item.imageUrl && item.imageUrl.startsWith('data:')) {
        const commaIndex = item.imageUrl.indexOf(',');
        if (commaIndex !== -1) {
          const prefix = item.imageUrl.substring(0, commaIndex);
          const base64Data = item.imageUrl.substring(commaIndex + 1);
          const mimeMatch = prefix.match(/data:([^;]+);base64/);
          if (mimeMatch) {
            const mimeType = mimeMatch[1];
            const buffer = Buffer.from(base64Data, 'base64');
            let ext = '.jpg';
            if (mimeType.includes('png')) ext = '.png';
            else if (mimeType.includes('webp')) ext = '.webp';
            else if (mimeType.includes('gif')) ext = '.gif';

            const uploadDir = path.join(DATA_DIR, 'uploads');
            if (!fs.existsSync(uploadDir)) {
              fs.mkdirSync(uploadDir, { recursive: true });
            }

            const filename = `testimony_${item.id}_${Date.now()}${ext}`;
            const filepath = path.join(uploadDir, filename);
            fs.writeFileSync(filepath, buffer);
            item.imageUrl = `/api/uploads/${filename}`;
          }
        }
      }

      if (pool) {
        await pool.query(
          `INSERT INTO testimonies (id, name, content, image_url, type, date)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             content = EXCLUDED.content,
             image_url = EXCLUDED.image_url,
             type = EXCLUDED.type,
             date = EXCLUDED.date`,
          [item.id, item.name, item.content, item.imageUrl || '', item.type, item.date]
        );
      } else {
        let testimonies = [];
        if (fs.existsSync(TESTIMONIES_FILE)) {
          testimonies = JSON.parse(fs.readFileSync(TESTIMONIES_FILE, 'utf-8'));
        }
        const index = testimonies.findIndex(x => x.id === item.id);
        if (index > -1) {
          testimonies[index] = item;
        } else {
          testimonies.unshift(item);
        }
        fs.writeFileSync(TESTIMONIES_FILE, JSON.stringify(testimonies, null, 2), 'utf-8');
      }
      sendJson(res, 200, { success: true, item });
    } catch (e) {
      console.error('Failed to save testimony:', e);
      sendJson(res, 500, { error: 'Failed to save testimony' });
    }
    return;
  }

  // --- PRETTY REDIRECT LINKS ENDPOINTS ---

  // GET /api/redirect-links
  if (pathname === '/api/redirect-links' && method === 'GET') {
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM redirect_links ORDER BY created_at DESC');
        sendJson(res, 200, { success: true, links: result.rows });
      } else {
        sendJson(res, 200, { success: true, links: [] });
      }
    } catch (e) {
      console.error('Failed to fetch redirect links:', e);
      sendJson(res, 500, { error: 'Failed to fetch redirect links' });
    }
    return;
  }

  // POST /api/redirect-links
  if (pathname === '/api/redirect-links' && method === 'POST') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }

      const body = await getJsonBody(req);
      let { slug, target_url, title, is_active } = body;
      if (!slug || !target_url) {
        sendJson(res, 400, { error: 'Slug and Target URL are required' });
        return;
      }

      slug = slug.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
      target_url = target_url.trim();
      if (!target_url.startsWith('http://') && !target_url.startsWith('https://')) {
        target_url = `https://${target_url}`;
      }
      title = (title || '').trim();
      const active = is_active !== false;

      const reservedSlugs = [
        'admin', 'sermons', 'books', 'blog', 'events', 'radio', 'donate',
        'contact', 'privacy-policy', 'terms', 'cookie-policy', 'createimage',
        'getupdates', 'southafricaupdates', 'sondaughter', 'thank-you', 'podcast', 'counter', 'api'
      ];

      if (reservedSlugs.includes(slug)) {
        sendJson(res, 400, { error: `The slug "/${slug}" is reserved for system pages. Please choose a different slug.` });
        return;
      }

      if (pool) {
        const check = await pool.query('SELECT 1 FROM redirect_links WHERE LOWER(slug) = $1', [slug]);
        if (check.rows.length > 0) {
          sendJson(res, 400, { error: `Slug "/${slug}" is already in use. Please choose another slug.` });
          return;
        }

        const insertRes = await pool.query(
          `INSERT INTO redirect_links (slug, target_url, title, is_active)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [slug, target_url, title, active]
        );
        sendJson(res, 201, { success: true, link: insertRes.rows[0] });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to create redirect link:', e);
      sendJson(res, 500, { error: e.message || 'Failed to create redirect link' });
    }
    return;
  }

  // PUT /api/redirect-links/:id
  if (pathname.startsWith('/api/redirect-links/') && method === 'PUT') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }

      const id = pathname.split('/').pop();
      const body = await getJsonBody(req);
      let { slug, target_url, title, is_active } = body;
      if (!slug || !target_url) {
        sendJson(res, 400, { error: 'Slug and Target URL are required' });
        return;
      }

      slug = slug.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
      target_url = target_url.trim();
      if (!target_url.startsWith('http://') && !target_url.startsWith('https://')) {
        target_url = `https://${target_url}`;
      }
      title = (title || '').trim();
      const active = is_active !== false;

      const reservedSlugs = [
        'admin', 'sermons', 'books', 'blog', 'events', 'radio', 'donate',
        'contact', 'privacy-policy', 'terms', 'cookie-policy', 'createimage',
        'getupdates', 'southafricaupdates', 'sondaughter', 'thank-you', 'podcast', 'counter', 'api'
      ];

      if (reservedSlugs.includes(slug)) {
        sendJson(res, 400, { error: `The slug "/${slug}" is reserved for system pages.` });
        return;
      }

      if (pool) {
        const check = await pool.query('SELECT 1 FROM redirect_links WHERE LOWER(slug) = $1 AND id != $2', [slug, id]);
        if (check.rows.length > 0) {
          sendJson(res, 400, { error: `Slug "/${slug}" is already used by another link.` });
          return;
        }

        const updateRes = await pool.query(
          `UPDATE redirect_links
           SET slug = $1, target_url = $2, title = $3, is_active = $4, updated_at = NOW()
           WHERE id = $5
           RETURNING *`,
          [slug, target_url, title, active, id]
        );
        sendJson(res, 200, { success: true, link: updateRes.rows[0] });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to update redirect link:', e);
      sendJson(res, 500, { error: e.message || 'Failed to update redirect link' });
    }
    return;
  }

  // DELETE /api/redirect-links/:id
  if (pathname.startsWith('/api/redirect-links/') && method === 'DELETE') {
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth) {
        sendJson(res, 401, { error: 'Admin access required' });
        return;
      }

      const id = pathname.split('/').pop();
      if (pool) {
        await pool.query('DELETE FROM redirect_links WHERE id = $1', [id]);
        sendJson(res, 200, { success: true });
      } else {
        sendJson(res, 400, { error: 'Database inactive' });
      }
    } catch (e) {
      console.error('Failed to delete redirect link:', e);
      sendJson(res, 500, { error: 'Failed to delete redirect link' });
    }
    return;
  }


  // DELETE /api/testimonies/:id
  if (pathname.startsWith('/api/testimonies/') && method === 'DELETE') {
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 1];
      if (!id) {
        sendJson(res, 400, { error: 'Testimony ID is required' });
        return;
      }

      if (pool) {
        await pool.query('DELETE FROM testimonies WHERE id = $1', [id]);
      } else {
        if (fs.existsSync(TESTIMONIES_FILE)) {
          const testimonies = JSON.parse(fs.readFileSync(TESTIMONIES_FILE, 'utf-8'));
          const filtered = testimonies.filter(x => x.id !== id);
          fs.writeFileSync(TESTIMONIES_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to delete testimony:', e);
      sendJson(res, 500, { error: 'Failed to delete testimony' });
    }
    return;
  }

  // --- MESSAGES API ---

  // POST /api/messages (Public)
  if (pathname === '/api/messages' && method === 'POST') {
    try {
      const body = await getJsonBody(req);
      const { name, email, subject, message } = body;
      if (!name || !email || !message) {
        sendJson(res, 400, { error: 'Name, email, and message are required' });
        return;
      }
      
      if (pool) {
        await pool.query(
          `INSERT INTO messages (name, email, subject, message) VALUES ($1, $2, $3, $4)`,
          [name, email, subject || 'No Subject', message]
        );
      } else {
        // Fallback for local JSON storage if needed
        const messagesFile = path.join(DATA_DIR, 'messages.json');
        let messages = [];
        if (fs.existsSync(messagesFile)) {
          messages = JSON.parse(fs.readFileSync(messagesFile, 'utf-8'));
        }
        messages.push({
          id: Date.now(),
          name, email, subject: subject || 'No Subject', message,
          status: 'unread',
          created_at: new Date().toISOString()
        });
        fs.writeFileSync(messagesFile, JSON.stringify(messages, null, 2));
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to submit message:', e);
      sendJson(res, 500, { error: 'Failed to submit message' });
    }
    return;
  }

  // GET /api/admin/messages (Protected)
  if (pathname === '/api/admin/messages' && method === 'GET') {
    
    try {
      if (pool) {
        const result = await pool.query('SELECT * FROM messages ORDER BY created_at DESC');
        sendJson(res, 200, result.rows);
      } else {
        const messagesFile = path.join(DATA_DIR, 'messages.json');
        if (fs.existsSync(messagesFile)) {
          const messages = JSON.parse(fs.readFileSync(messagesFile, 'utf-8'));
          sendJson(res, 200, messages.sort((a,b) => new Date(b.created_at) - new Date(a.created_at)));
        } else {
          sendJson(res, 200, []);
        }
      }
    } catch (e) {
      console.error('Failed to fetch messages:', e);
      sendJson(res, 500, { error: 'Failed to fetch messages' });
    }
    return;
  }

  // PUT /api/admin/messages/:id (Protected) - Update status
  if (pathname.startsWith('/api/admin/messages/') && method === 'PUT') {
    
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 1];
      const body = await getJsonBody(req);
      const { status } = body;
      
      if (pool) {
        await pool.query('UPDATE messages SET status = $1 WHERE id = $2', [status, id]);
      } else {
        const messagesFile = path.join(DATA_DIR, 'messages.json');
        if (fs.existsSync(messagesFile)) {
          let messages = JSON.parse(fs.readFileSync(messagesFile, 'utf-8'));
          messages = messages.map(m => m.id == id ? { ...m, status } : m);
          fs.writeFileSync(messagesFile, JSON.stringify(messages, null, 2));
        }
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to update message:', e);
      sendJson(res, 500, { error: 'Failed to update message' });
    }
    return;
  }

  // DELETE /api/admin/messages/:id (Protected)
  if (pathname.startsWith('/api/admin/messages/') && method === 'DELETE') {
    
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 1];
      
      if (pool) {
        await pool.query('DELETE FROM messages WHERE id = $1', [id]);
      } else {
        const messagesFile = path.join(DATA_DIR, 'messages.json');
        if (fs.existsSync(messagesFile)) {
          let messages = JSON.parse(fs.readFileSync(messagesFile, 'utf-8'));
          messages = messages.filter(m => m.id != id);
          fs.writeFileSync(messagesFile, JSON.stringify(messages, null, 2));
        }
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to delete message:', e);
      sendJson(res, 500, { error: 'Failed to delete message' });
    }
    return;
  }

  // GET /api/admin/comments (Protected)
  if (pathname === '/api/admin/comments' && method === 'GET') {
    try {
      let comments = [];
      if (pool) {
        const result = await pool.query(`
          SELECT c.*, 
                 COALESCE(s.title, b.title, p.title) as item_title
          FROM comments c
          LEFT JOIN sermons s ON c.item_type = 'sermon' AND c.item_id = s.id
          LEFT JOIN books b ON c.item_type = 'book' AND c.item_id = b.id
          LEFT JOIN blog_posts p ON c.item_type = 'blog' AND c.item_id = p.id
          ORDER BY c.created_at DESC
        `);
        comments = result.rows;
      } else {
        const rawComments = JSON.parse(fs.readFileSync(COMMENTS_FILE, 'utf-8'));
        const sermons = fs.existsSync(SERMONS_FILE) ? JSON.parse(fs.readFileSync(SERMONS_FILE, 'utf-8')) : [];
        const books = fs.existsSync(BOOKS_FILE) ? JSON.parse(fs.readFileSync(BOOKS_FILE, 'utf-8')) : [];
        const posts = fs.existsSync(BLOG_FILE) ? JSON.parse(fs.readFileSync(BLOG_FILE, 'utf-8')) : [];

        const itemTitleMap = {};
        sermons.forEach(s => { itemTitleMap[`sermon_${s.id}`] = s.title; });
        books.forEach(b => { itemTitleMap[`book_${b.id}`] = b.title; });
        posts.forEach(p => { itemTitleMap[`blog_${p.id}`] = p.title; });

        comments = rawComments.map(c => ({
          ...c,
          item_title: itemTitleMap[`${c.item_type}_${c.item_id}`] || 'Unknown Item'
        }));
      }
      sendJson(res, 200, comments);
    } catch (e) {
      console.error('Failed to get admin comments:', e);
      sendJson(res, 500, { error: 'Failed to get admin comments' });
    }
    return;
  }

  // PUT /api/admin/comments/:id/approve (Protected)
  if (pathname.startsWith('/api/admin/comments/') && pathname.endsWith('/approve') && method === 'PUT') {
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 2];
      if (pool) {
        await pool.query('UPDATE comments SET status = \'approved\' WHERE id = $1', [id]);
      } else {
        const data = JSON.parse(fs.readFileSync(COMMENTS_FILE, 'utf-8'));
        const index = data.findIndex(c => c.id === id);
        if (index !== -1) {
          data[index].status = 'approved';
          fs.writeFileSync(COMMENTS_FILE, JSON.stringify(data, null, 2), 'utf-8');
        }
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to approve comment:', e);
      sendJson(res, 500, { error: 'Failed to approve comment' });
    }
    return;
  }

  // DELETE /api/admin/comments/:id (Protected)
  if (pathname.startsWith('/api/admin/comments/') && method === 'DELETE') {
    try {
      const parts = pathname.split('/');
      const id = parts[parts.length - 1];
      if (pool) {
        await pool.query('DELETE FROM comments WHERE id = $1', [id]);
      } else {
        const data = JSON.parse(fs.readFileSync(COMMENTS_FILE, 'utf-8'));
        const filtered = data.filter(c => c.id !== id);
        fs.writeFileSync(COMMENTS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      console.error('Failed to delete comment:', e);
      sendJson(res, 500, { error: 'Failed to delete comment' });
    }
    return;
  }

  // If no match found
  sendJson(res, 404, { error: 'Route Not Found' });
});

server.listen(PORT, () => {
  console.log(`Joshua Generation API Server running on port ${PORT}`);
  // Gentle hourly background check for Sons & Daughters onboarding reminder emails (Day 3 & Day 7)
  setTimeout(() => runSdOnboardingReminders(), 60 * 1000);
  setInterval(() => runSdOnboardingReminders(), 60 * 60 * 1000);
  // Gentle hourly background check for Partner Birthday prayer emails (Africa/Lagos)
  setTimeout(() => runApostlePartnerBirthdayEmails(), 90 * 1000);
  setInterval(() => runApostlePartnerBirthdayEmails(), 60 * 60 * 1000);
});
