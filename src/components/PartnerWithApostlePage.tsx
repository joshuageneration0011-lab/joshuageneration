import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Crown,
  Heart,
  CheckCircle2,
  User,
  Phone,
  Mail,
  Globe,
  MessageCircle,
  AlertCircle,
  ShieldCheck,
  Cake,
  Repeat,
  Lock,
  Search,
  ChevronDown,
  Sparkles
} from 'lucide-react';
import { api } from '@/utils/api';
import { cn } from '@/utils/cn';
import type { ApostlePartnerPublicConfig } from '@/types';

interface PartnerWithApostlePageProps {
  onBack?: () => void;
}

const PENDING_PARTNER_KEY = 'jg_pending_apostle_partner';

interface CurrencyOption {
  code: string;
  symbol: string;
  name: string;
  countries: string;
}

const CURRENCIES: CurrencyOption[] = [
  { code: 'USD', symbol: '$', name: 'US Dollar', countries: 'United States, USA, Zimbabwe, Liberia, Ecuador, El Salvador, Panama, Puerto Rico, International' },
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', countries: 'Nigeria, Lagos, Abuja' },
  { code: 'ZAR', symbol: 'R', name: 'South African Rand', countries: 'South Africa, Namibia, Lesotho, Eswatini, Johannesburg, Cape Town' },
  { code: 'GBP', symbol: '£', name: 'British Pound Sterling', countries: 'United Kingdom, UK, England, Scotland, Wales, Northern Ireland, London' },
  { code: 'EUR', symbol: '€', name: 'Euro', countries: 'Germany, France, Ireland, Italy, Spain, Netherlands, Belgium, Austria, Portugal, Finland, Greece, Luxembourg, Cyprus, Malta, Slovakia, Slovenia, Estonia, Latvia, Lithuania, Croatia, Europe' },
  { code: 'GHS', symbol: 'GH₵', name: 'Ghanaian Cedi', countries: 'Ghana, Accra' },
  { code: 'KES', symbol: 'KSh', name: 'Kenyan Shilling', countries: 'Kenya, Nairobi' },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', countries: 'Canada, Toronto, Vancouver' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', countries: 'Australia, Sydney, Melbourne' },
  { code: 'UGX', symbol: 'USh', name: 'Ugandan Shilling', countries: 'Uganda, Kampala' },
  { code: 'TZS', symbol: 'TSh', name: 'Tanzanian Shilling', countries: 'Tanzania, Dar es Salaam' },
  { code: 'RWF', symbol: 'FRw', name: 'Rwandan Franc', countries: 'Rwanda, Kigali' },
  { code: 'ZMW', symbol: 'ZK', name: 'Zambian Kwacha', countries: 'Zambia, Lusaka' },
  { code: 'MWK', symbol: 'MK', name: 'Malawian Kwacha', countries: 'Malawi, Lilongwe' },
  { code: 'BWP', symbol: 'P', name: 'Botswana Pula', countries: 'Botswana, Gaborone' },
  { code: 'XAF', symbol: 'FCFA ', name: 'Central African CFA Franc', countries: 'Cameroon, Gabon, Congo, Chad, Central African Republic, Equatorial Guinea' },
  { code: 'XOF', symbol: 'CFA ', name: 'West African CFA Franc', countries: 'Senegal, Ivory Coast, Cote d Ivoire, Benin, Togo, Burkina Faso, Mali, Niger, Guinea-Bissau' },
  { code: 'SLL', symbol: 'Le ', name: 'Sierra Leonean Leone', countries: 'Sierra Leone, Freetown' },
  { code: 'ETB', symbol: 'Br ', name: 'Ethiopian Birr', countries: 'Ethiopia, Addis Ababa' },
  { code: 'EGP', symbol: 'E£', name: 'Egyptian Pound', countries: 'Egypt, Cairo' },
  { code: 'MAD', symbol: 'DH ', name: 'Moroccan Dirham', countries: 'Morocco, Casablanca' },
  { code: 'MUR', symbol: 'Rs ', name: 'Mauritian Rupee', countries: 'Mauritius' },
  { code: 'GMD', symbol: 'D', name: 'Gambian Dalasi', countries: 'Gambia, Banjul' },
  { code: 'MZN', symbol: 'MT ', name: 'Mozambican Metical', countries: 'Mozambique, Maputo' },
  { code: 'BIF', symbol: 'FBu ', name: 'Burundian Franc', countries: 'Burundi' },
  { code: 'GNF', symbol: 'FG ', name: 'Guinean Franc', countries: 'Guinea, Conakry' },
  { code: 'KMF', symbol: 'CF ', name: 'Comorian Franc', countries: 'Comoros' },
  { code: 'MGA', symbol: 'Ar ', name: 'Malagasy Ariary', countries: 'Madagascar' },
  { code: 'AED', symbol: 'AED ', name: 'UAE Dirham', countries: 'United Arab Emirates, UAE, Dubai, Abu Dhabi' },
  { code: 'SAR', symbol: 'SAR ', name: 'Saudi Riyal', countries: 'Saudi Arabia, Riyadh' },
  { code: 'QAR', symbol: 'QR ', name: 'Qatari Riyal', countries: 'Qatar, Doha' },
  { code: 'BHD', symbol: 'BD ', name: 'Bahraini Dinar', countries: 'Bahrain' },
  { code: 'OMR', symbol: 'OMR ', name: 'Omani Rial', countries: 'Oman' },
  { code: 'ILS', symbol: '₪', name: 'Israeli New Shekel', countries: 'Israel, Jerusalem, Tel Aviv' },
  { code: 'CHF', symbol: 'CHF ', name: 'Swiss Franc', countries: 'Switzerland, Zurich, Liechtenstein' },
  { code: 'NOK', symbol: 'kr ', name: 'Norwegian Krone', countries: 'Norway, Oslo' },
  { code: 'SEK', symbol: 'kr ', name: 'Swedish Krona', countries: 'Sweden, Stockholm' },
  { code: 'DKK', symbol: 'kr ', name: 'Danish Krone', countries: 'Denmark, Copenhagen' },
  { code: 'PLN', symbol: 'zł ', name: 'Polish Złoty', countries: 'Poland, Warsaw' },
  { code: 'CZK', symbol: 'Kč ', name: 'Czech Koruna', countries: 'Czech Republic, Czechia, Prague' },
  { code: 'HUF', symbol: 'Ft ', name: 'Hungarian Forint', countries: 'Hungary, Budapest' },
  { code: 'BGN', symbol: 'лв ', name: 'Bulgarian Lev', countries: 'Bulgaria' },
  { code: 'TRY', symbol: '₺', name: 'Turkish Lira', countries: 'Turkey, Turkiye, Istanbul' },
  { code: 'RUB', symbol: '₽', name: 'Russian Ruble', countries: 'Russia, Moscow' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee', countries: 'India, Mumbai, Delhi' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen', countries: 'Japan, Tokyo' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan', countries: 'China, Beijing, Shanghai' },
  { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', countries: 'Singapore' },
  { code: 'HKD', symbol: 'HK$', name: 'Hong Kong Dollar', countries: 'Hong Kong' },
  { code: 'MOP', symbol: 'MOP$', name: 'Macanese Pataca', countries: 'Macau' },
  { code: 'MYR', symbol: 'RM ', name: 'Malaysian Ringgit', countries: 'Malaysia, Kuala Lumpur' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso', countries: 'Philippines, Manila' },
  { code: 'THB', symbol: '฿', name: 'Thai Baht', countries: 'Thailand, Bangkok' },
  { code: 'VND', symbol: '₫', name: 'Vietnamese Dong', countries: 'Vietnam' },
  { code: 'NZD', symbol: 'NZ$', name: 'New Zealand Dollar', countries: 'New Zealand, Auckland' },
  { code: 'BRL', symbol: 'R$', name: 'Brazilian Real', countries: 'Brazil, Sao Paulo' },
  { code: 'MXN', symbol: 'Mex$', name: 'Mexican Peso', countries: 'Mexico' },
  { code: 'ARS', symbol: 'ARS ', name: 'Argentine Peso', countries: 'Argentina' },
  { code: 'CLP', symbol: 'CLP$', name: 'Chilean Peso', countries: 'Chile' },
  { code: 'COP', symbol: 'COP$', name: 'Colombian Peso', countries: 'Colombia' },
  { code: 'PEN', symbol: 'S/ ', name: 'Peruvian Sol', countries: 'Peru' },
  { code: 'CRC', symbol: '₡', name: 'Costa Rican Colón', countries: 'Costa Rica' }
];

const WORLD_COUNTRIES: string[] = [
  'Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Antigua and Barbuda', 'Argentina', 'Armenia',
  'Australia', 'Austria', 'Azerbaijan', 'Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belarus',
  'Belgium', 'Belize', 'Benin', 'Bhutan', 'Bolivia', 'Bosnia and Herzegovina', 'Botswana', 'Brazil',
  'Brunei', 'Bulgaria', 'Burkina Faso', 'Burundi', 'Cabo Verde', 'Cambodia', 'Cameroon', 'Canada',
  'Central African Republic', 'Chad', 'Chile', 'China', 'Colombia', 'Comoros', 'Congo (Brazzaville)',
  'Congo (DR Congo)', 'Costa Rica', 'Côte d’Ivoire (Ivory Coast)', 'Croatia', 'Cuba', 'Cyprus',
  'Czech Republic', 'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic', 'Ecuador', 'Egypt',
  'El Salvador', 'Equatorial Guinea', 'Eritrea', 'Estonia', 'Eswatini', 'Ethiopia', 'Fiji', 'Finland',
  'France', 'Gabon', 'Gambia', 'Georgia', 'Germany', 'Ghana', 'Greece', 'Grenada', 'Guatemala',
  'Guinea', 'Guinea-Bissau', 'Guyana', 'Haiti', 'Honduras', 'Hong Kong', 'Hungary', 'Iceland', 'India',
  'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Israel', 'Italy', 'Jamaica', 'Japan', 'Jordan', 'Kazakhstan',
  'Kenya', 'Kiribati', 'Kuwait', 'Kyrgyzstan', 'Laos', 'Latvia', 'Lebanon', 'Lesotho', 'Liberia',
  'Libya', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Madagascar', 'Malawi', 'Malaysia', 'Maldives',
  'Mali', 'Malta', 'Mauritania', 'Mauritius', 'Mexico', 'Moldova', 'Monaco', 'Mongolia', 'Montenegro',
  'Morocco', 'Mozambique', 'Myanmar', 'Namibia', 'Nepal', 'Netherlands', 'New Zealand', 'Nicaragua',
  'Niger', 'Nigeria', 'North Macedonia', 'Norway', 'Oman', 'Pakistan', 'Palestine', 'Panama',
  'Papua New Guinea', 'Paraguay', 'Peru', 'Philippines', 'Poland', 'Portugal', 'Qatar', 'Romania',
  'Russia', 'Rwanda', 'Saint Kitts and Nevis', 'Saint Lucia', 'Saint Vincent and the Grenadines',
  'Samoa', 'Saudi Arabia', 'Senegal', 'Serbia', 'Seychelles', 'Sierra Leone', 'Singapore', 'Slovakia',
  'Slovenia', 'Solomon Islands', 'Somalia', 'South Africa', 'South Korea', 'South Sudan', 'Spain',
  'Sri Lanka', 'Sudan', 'Suriname', 'Sweden', 'Switzerland', 'Syria', 'Taiwan', 'Tajikistan',
  'Tanzania', 'Thailand', 'Timor-Leste', 'Togo', 'Tonga', 'Trinidad and Tobago', 'Tunisia', 'Turkey',
  'Turkmenistan', 'Uganda', 'Ukraine', 'United Arab Emirates (UAE)', 'United Kingdom (UK)',
  'United States (USA)', 'Uruguay', 'Uzbekistan', 'Vanuatu', 'Venezuela', 'Vietnam', 'Yemen',
  'Zambia', 'Zimbabwe'
];

const PARTNERSHIP_BENEFITS = [
  'Special monthly prophetic declarations',
  'Monthly partner email encouragement and ministry updates',
  'Continual prayer covering over your life, family, and seed',
  'Monthly partners Zoom prayer meeting with Apostle Joshua'
];

const FALLBACK_CONFIG: ApostlePartnerPublicConfig = {
  title: "APOSTLE JOSHUA’S PARTNERSHIP COMMUNITY",
  tagline: "A community built on honour, fellowship and spiritual growth.",
  subtitle: "The Apostle Joshua Partnership Community brings together individuals who share a special connection with his life, teachings and apostolic assignment. Through this platform, partners voluntarily support Apostle Joshua personally as God leads them while enjoying fellowship, spiritual growth, and continual prayer covering.",
  commitmentTitle: "OUR COMMITMENT TO OUR PARTNERS",
  commitmentBody: "We are committed to nurturing meaningful relationships, encouraging spiritual growth and creating an atmosphere of fellowship within our partnership community.\n\nEvery partner is deeply valued and appreciated, irrespective of the amount they give.\n\nGod has taken sides with you!",
  paymentGateway: "flutterwave",
  whatsappDirectUrl: "https://wa.link/uo7ory",
  whatsappButtonLabel: "Message Apostle Joshua on WhatsApp",
  whatsappPromptText: "Hi Apostle Joshua, I just signed up to be a partner!",
  tiers: []
};

export default function PartnerWithApostlePage({ onBack }: PartnerWithApostlePageProps) {
  const [config, setConfig] = useState<ApostlePartnerPublicConfig>(FALLBACK_CONFIG);
  const [frequency, setFrequency] = useState<'monthly' | 'weekly'>('monthly');
  const [currency, setCurrency] = useState<string>('USD');
  const [amount, setAmount] = useState<string>('');
  const [billingMode, setBillingMode] = useState<'auto_renew' | 'flexible'>('auto_renew');

  // Searchable dropdowns
  const [currencyDropdownOpen, setCurrencyDropdownOpen] = useState(false);
  const [currencySearch, setCurrencySearch] = useState('');
  const [countryDropdownOpen, setCountryDropdownOpen] = useState(false);

  // Partner form fields
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  const [birthdayMonth, setBirthdayMonth] = useState('');
  const [birthdayDay, setBirthdayDay] = useState('');
  const [prayerRequest, setPrayerRequest] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [verifiedPartner, setVerifiedPartner] = useState<{
    fullName: string;
    email: string;
    frequency: string;
    pledgedAmount: number;
    currency: string;
    txRef: string;
    paidAt: string;
    whatsappDirectUrl: string;
    whatsappButtonLabel: string;
    whatsappPromptText: string;
  } | null>(null);

  useEffect(() => {
    document.title = "Apostle Joshua’s Partnership Community - Joshua's Generation";
    let cancelled = false;

    api.getApostlePartnerPublic()
      .then((data) => {
        if (!cancelled && data) {
          setConfig({
            ...FALLBACK_CONFIG,
            ...data
          });
          if (data.detectedCurrency && CURRENCIES.some(c => c.code === data.detectedCurrency)) {
            setCurrency(data.detectedCurrency);
          }
        }
      })
      .catch(() => {});

    // Check Flutterwave redirect callback
    const params = new URLSearchParams(window.location.search);
    const status = (params.get('status') || '').toLowerCase();
    const transactionId = (params.get('transaction_id') || '').trim();
    const txRef = (params.get('tx_ref') || '').trim();

    if (transactionId && (status === 'successful' || status === 'completed')) {
      setVerifyingPayment(true);
      let backup: any = {};
      try {
        const raw = localStorage.getItem(PENDING_PARTNER_KEY);
        if (raw) backup = JSON.parse(raw);
      } catch {}

      api.verifyApostlePartnerPayment({
        transactionId,
        txRef,
        email: backup.email,
        fullName: backup.fullName,
        phone: backup.phone,
        frequency: backup.frequency,
        tierId: 'freewill',
        tierName: backup.tierName || 'Kingdom Partner'
      })
        .then((res) => {
          if (!cancelled && res.success) {
            localStorage.removeItem(PENDING_PARTNER_KEY);
            setVerifiedPartner({
              fullName: res.partner.fullName,
              email: res.partner.email,
              frequency: res.partner.frequency,
              pledgedAmount: res.partner.pledgedAmount,
              currency: res.partner.currency,
              txRef: res.txRef || txRef || transactionId,
              paidAt: res.paidAt || new Date().toISOString(),
              whatsappDirectUrl: res.whatsappDirectUrl,
              whatsappButtonLabel: res.whatsappButtonLabel,
              whatsappPromptText: res.whatsappPromptText
            });
            try {
              window.history.replaceState({}, '', window.location.pathname);
            } catch {}
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(err.message || 'We could not verify your payment yet. If you were debited, please contact our Partners Desk.');
          }
        })
        .finally(() => {
          if (!cancelled) setVerifyingPayment(false);
        });
    } else if (status === 'cancelled' || status === 'failed') {
      setError('Payment was not completed. Tip: Make sure the currency selected matches your card (e.g. NGN for Nigerian Naira cards, ZAR for South African cards), or choose "Flexible Payment (Bank Transfer & All Cards)" below.');
      try {
        window.history.replaceState({}, '', window.location.pathname);
      } catch {}
    }

    return () => {
      cancelled = true;
    };
  }, []);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.partner-currency-dropdown')) {
        setCurrencyDropdownOpen(false);
      }
      if (!target.closest('.partner-country-dropdown')) {
        setCountryDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const activeCurrencyObj = CURRENCIES.find(c => c.code === currency) || CURRENCIES[0];

  const filteredCurrencies = currencySearch.trim()
    ? CURRENCIES.filter(c => {
        const q = currencySearch.trim().toLowerCase();
        return (
          c.code.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q) ||
          c.countries.toLowerCase().includes(q) ||
          c.symbol.toLowerCase().includes(q)
        );
      })
    : CURRENCIES;

  const filteredCountries = country.trim()
    ? WORLD_COUNTRIES.filter(c => c.toLowerCase().includes(country.trim().toLowerCase()))
    : WORLD_COUNTRIES;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const amountVal = Number(amount);
    if (!amountVal || amountVal <= 0) {
      setError(`Please enter the amount you want to give per ${frequency === 'weekly' ? 'week' : 'month'}.`);
      return;
    }
    if (!fullName.trim() || !phone.trim() || !email.trim()) {
      setError('Please enter your full name, WhatsApp phone number, and email address.');
      return;
    }

    const partnerLabel = frequency === 'weekly' ? 'Weekly Kingdom Partner' : 'Monthly Kingdom Partner';

    setSubmitting(true);
    try {
      const formattedBirthday = birthdayDay && birthdayMonth ? `${birthdayDay} ${birthdayMonth}` : '';
      const res = await api.initiateApostlePartnerFlutterwave({
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        country: country.trim(),
        birthday: formattedBirthday,
        frequency,
        tierId: 'freewill',
        tierName: partnerLabel,
        amount: amountVal,
        currency,
        billingMode,
        prayerRequest: prayerRequest.trim()
      });

      if (res.paymentLink) {
        try {
          localStorage.setItem(PENDING_PARTNER_KEY, JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            phone: phone.trim(),
            frequency,
            tierName: partnerLabel,
            amount: amountVal,
            currency
          }));
        } catch {}
        window.location.href = res.paymentLink;
      } else {
        setError('Could not open Flutterwave checkout link. Please try again.');
        setSubmitting(false);
      }
    } catch (err: any) {
      setError(err.message || 'Could not start checkout. Please try again.');
      setSubmitting(false);
    }
  };

  if (verifyingPayment) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center py-24 px-4">
        <div className="bg-white rounded-3xl border border-gray-200 shadow-xl p-10 max-w-md w-full text-center space-y-4">
          <div className="w-14 h-14 rounded-full border-4 border-amber-500 border-t-transparent animate-spin mx-auto" />
          <h2 className="text-xl font-extrabold text-gray-900">Confirming Your Partnership...</h2>
          <p className="text-sm text-gray-600">
            Please wait a moment while we verify your Flutterwave payment and activate your partner profile.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 pb-20">
      {/* Light Royal Hero */}
      <div className="bg-white border-b border-gray-200/90 relative overflow-hidden">
        <div className="absolute -top-36 left-1/2 -translate-x-1/2 w-[780px] h-[380px] bg-gradient-to-b from-amber-100/60 via-blue-50/40 to-transparent rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-8 pb-10 relative z-10">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold transition-colors mb-6 cursor-pointer border-none"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </button>
          )}

          <div className="text-center max-w-3xl mx-auto space-y-3.5">
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-xs font-extrabold uppercase tracking-wider">
              <Crown className="w-3.5 h-3.5 text-amber-600" />
              Joshua's Generation • Apostle Joshua Iyemifokhae
            </div>
            <h1 className="text-3xl sm:text-5xl font-extrabold text-[#0b1329] tracking-tight font-cormorant uppercase">
              {config.title}
            </h1>
            {config.tagline && (
              <p className="text-base sm:text-lg font-bold text-amber-700 italic font-cormorant">
                {config.tagline}
              </p>
            )}
            <p className="text-sm sm:text-base text-gray-600 leading-relaxed max-w-2xl mx-auto">
              {config.subtitle}
            </p>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-8 space-y-8">
        {verifiedPartner ? (
          /* VERIFIED PARTNERSHIP THANK-YOU RECEIPT + PROPHETIC DECLARATION + DIRECT WHATSAPP */
          (() => {
            const paidCurObj = CURRENCIES.find(c => c.code === verifiedPartner.currency);
            const paidSymbol = paidCurObj ? paidCurObj.symbol.trim() : `${verifiedPartner.currency} `;
            const formattedAmt = `${paidSymbol}${Number(verifiedPartner.pledgedAmount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            const formattedDate = new Date(verifiedPartner.paidAt || Date.now()).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              year: 'numeric'
            });

            return (
              <div className="bg-white rounded-3xl border border-gray-200 shadow-xl overflow-hidden">
                {/* Royal Navy Success Header with Exact Amount */}
                <div className="bg-gradient-to-br from-[#0b1329] via-[#13224a] to-[#0b1329] text-white px-6 sm:px-10 py-10 text-center space-y-3">
                  <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-9 h-9" />
                  </div>
                  <div>
                    <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-amber-400/20 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-wider">
                      <Sparkles className="w-3.5 h-3.5" />
                      Partnership Payment Successful
                    </span>
                  </div>
                  <h2 className="text-2xl sm:text-4xl font-extrabold font-cormorant text-white">
                    Thank You, {verifiedPartner.fullName}!
                  </h2>
                  <p className="text-sm sm:text-base text-blue-100/90 max-w-xl mx-auto">
                    Your generous <strong>{verifiedPartner.frequency === 'weekly' ? 'Weekly' : 'Monthly'} Partnership</strong> seed of{' '}
                    <strong className="text-amber-300 text-lg">{formattedAmt} ({verifiedPartner.currency})</strong> has been successfully received!
                  </p>
                </div>

                <div className="p-6 sm:p-10 space-y-7">
                  {/* Prophetic Declaration from Apostle Joshua */}
                  <div className="rounded-2xl bg-amber-50/80 border-2 border-amber-200 p-6 sm:p-7 space-y-4 text-left text-gray-800 leading-relaxed">
                    <div className="text-sm sm:text-base font-extrabold text-[#0b1329]">
                      Dear Beloved Partner,
                    </div>
                    <p className="text-sm sm:text-base">
                      I decree and declare that you have entered your season of speedy harvest. Every seed you have sown shall produce an abundant harvest without delay, in Jesus’ name.{' '}
                      <strong className="text-[#0b1329]">(Amos 9:13, Genesis 26:12)</strong>
                    </p>
                    <p className="text-sm sm:text-base">
                      Let the dew of heaven rest upon your life, family, business, career and finances. May the works of your hands experience supernatural increase, and may every dry season give way to overflowing abundance, in Jesus name.{' '}
                      <strong className="text-[#0b1329]">(Genesis 27:28, Deuteronomy 28:12, Isaiah 44:3–4)</strong>
                    </p>
                  </div>

                  {/* Official Partnership Receipt Box */}
                  <div className="rounded-2xl bg-gray-50 border border-gray-200 p-5 sm:p-6 space-y-4">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-gray-200">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                          <Crown className="w-5 h-5" />
                        </div>
                        <div>
                          <div className="text-[10px] font-extrabold uppercase tracking-wider text-gray-500">
                            Partnership Category
                          </div>
                          <div className="text-sm font-extrabold text-gray-900">
                            Apostle Joshua’s Partnership Community
                          </div>
                        </div>
                      </div>
                      <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold uppercase">
                        Successful
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
                      <div>
                        <div className="text-gray-500">Transaction Reference</div>
                        <div className="font-bold text-gray-900 break-all">{verifiedPartner.txRef}</div>
                      </div>
                      <div>
                        <div className="text-gray-500">Giving Date</div>
                        <div className="font-bold text-gray-900">{formattedDate}</div>
                      </div>
                      <div>
                        <div className="text-gray-500">Payment Method</div>
                        <div className="font-bold text-gray-900">Flutterwave Payment Gateway</div>
                      </div>
                      <div>
                        <div className="text-gray-500">Giving Frequency</div>
                        <div className="font-bold text-gray-900 capitalize">{verifiedPartner.frequency} Partnership</div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-gray-200 flex items-center justify-between">
                      <span className="text-sm font-extrabold text-gray-800">Total Amount Seeded</span>
                      <span className="text-xl sm:text-2xl font-extrabold text-[#0b1329]">
                        {formattedAmt} <span className="text-xs font-bold text-gray-500">{verifiedPartner.currency}</span>
                      </span>
                    </div>
                  </div>

                  {/* Direct WhatsApp Button to Apostle Joshua */}
                  <div className="p-6 rounded-2xl bg-emerald-50 border-2 border-emerald-300 text-center space-y-4">
                    <div className="space-y-1">
                      <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-800">
                        Direct WhatsApp Line to Apostle Joshua
                      </div>
                      <p className="text-sm text-gray-800">
                        Tap below to send Apostle Joshua a direct WhatsApp message: <em>"{verifiedPartner.whatsappPromptText}"</em>
                      </p>
                    </div>
                    <a
                      href={verifiedPartner.whatsappDirectUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full inline-flex items-center justify-center gap-2.5 px-6 py-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-base shadow-lg shadow-emerald-600/25 transition-all"
                    >
                      <svg className="w-5 h-5 fill-current flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M20.52 3.48A11.86 11.86 0 0 0 12.05 0C5.49 0 .16 5.33.16 11.89c0 2.09.55 4.14 1.59 5.95L0 24l6.33-1.66a11.85 11.85 0 0 0 5.71 1.46h.01c6.56 0 11.89-5.33 11.89-11.89 0-3.18-1.24-6.16-3.42-8.43zM12.05 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.84 9.84 0 0 1-1.51-5.27c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 0 1 2.9 6.99c0 5.46-4.44 9.91-9.88 9.91zm5.43-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51-.17-.01-.37-.01-.57-.01-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z" />
                      </svg>
                      <span>{verifiedPartner.whatsappButtonLabel || 'Message Apostle Joshua on WhatsApp'}</span>
                    </a>
                  </div>

                  {/* Partnership Benefits */}
                  <div className="bg-gray-50 border border-gray-200 rounded-2xl p-5 text-left space-y-2.5">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-amber-800">
                      Your Partnership Benefits:
                    </div>
                    <ul className="space-y-2">
                      {PARTNERSHIP_BENEFITS.map((b, i) => (
                        <li key={i} className="flex items-start gap-2.5 text-sm text-gray-800">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <p className="text-center text-xs sm:text-sm text-gray-500">
                    A copy of this receipt, prophetic declaration, and WhatsApp link has also been emailed to <strong>{verifiedPartner.email}</strong>.
                  </p>
                  <p className="text-center text-sm font-extrabold text-[#0b1329]">God has taken sides with you!</p>
                </div>
              </div>
            );
          })()
        ) : (
          <>
            {/* UNIFIED BENEFITS OF PARTNERSHIP CARD */}
            <section className="bg-white rounded-3xl border border-amber-200/90 shadow-md p-6 sm:p-8 space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center flex-shrink-0">
                  <Sparkles className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-800">
                    Free-Will Kingdom Partnership
                  </span>
                  <h2 className="text-xl sm:text-2xl font-extrabold text-[#0b1329] font-cormorant">
                    Benefits of Partnership
                  </h2>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {PARTNERSHIP_BENEFITS.map((benefit, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-2xl bg-amber-50/50 border border-amber-200/70 flex items-start gap-3"
                  >
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                    <span className="text-sm font-bold text-gray-800 leading-snug">{benefit}</span>
                  </div>
                ))}
              </div>
            </section>

            {/* COMPLETE YOUR PARTNER PROFILE + FREE-WILL CURRENCY & AMOUNT */}
            <form onSubmit={handleSubmit} className="bg-white rounded-3xl border border-gray-200 shadow-lg p-6 sm:p-9 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-100">
                <div>
                  <span className="inline-block px-3 py-1 rounded-full bg-blue-50 text-blue-800 text-xs font-extrabold uppercase tracking-wider">
                    Become a Partner
                  </span>
                  <h2 className="text-2xl font-extrabold text-gray-900 mt-1">
                    Complete Your Partner Profile
                  </h2>
                  <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                    Give freely as God leads you — choose your currency and enter any amount.
                  </p>
                </div>

                {/* Monthly / Weekly Toggle */}
                <div className="inline-flex bg-gray-100 p-1.5 rounded-2xl border border-gray-200 self-start">
                  <button
                    type="button"
                    onClick={() => setFrequency('monthly')}
                    className={cn(
                      "px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer border-none flex items-center gap-1.5",
                      frequency === 'monthly'
                        ? "bg-[#0b1329] text-white shadow-md"
                        : "bg-transparent text-gray-600 hover:text-gray-900"
                    )}
                  >
                    <Repeat className="w-3.5 h-3.5" />
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setFrequency('weekly')}
                    className={cn(
                      "px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer border-none flex items-center gap-1.5",
                      frequency === 'weekly'
                        ? "bg-[#0b1329] text-white shadow-md"
                        : "bg-transparent text-gray-600 hover:text-gray-900"
                    )}
                  >
                    <Repeat className="w-3.5 h-3.5" />
                    Weekly
                  </button>
                </div>
              </div>

              {error && (
                <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-semibold flex items-start gap-2.5">
                  <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {/* PROMINENT CURRENCY + FREE-WILL AMOUNT BOX */}
              <div className="p-5 sm:p-6 rounded-2xl bg-amber-50/60 border-2 border-amber-300 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Searchable Currency / Country Selector */}
                  <div className="space-y-1.5 relative partner-currency-dropdown">
                    <label className="block text-sm font-extrabold text-[#0b1329]">
                      1. Choose Your Currency / Country <span className="text-red-500">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setCurrencyDropdownOpen(o => !o)}
                      className="w-full px-4 py-3.5 rounded-xl bg-white border-2 border-amber-400 hover:border-[#0b1329] text-left flex items-center justify-between gap-2 cursor-pointer shadow-xs"
                    >
                      <span className="text-sm font-extrabold text-[#0b1329] truncate">
                        {activeCurrencyObj.symbol.trim()} {activeCurrencyObj.code} — {activeCurrencyObj.name}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-800 flex-shrink-0">
                        <Search className="w-3.5 h-3.5" />
                        <ChevronDown className={cn("w-4 h-4 transition-transform", currencyDropdownOpen && "rotate-180")} />
                      </span>
                    </button>

                    {currencyDropdownOpen && (
                      <div className="absolute left-0 right-0 mt-1.5 bg-white rounded-2xl border-2 border-[#0b1329]/20 shadow-2xl z-40 overflow-hidden">
                        <div className="p-2.5 border-b border-gray-100 bg-gray-50">
                          <div className="relative">
                            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              autoFocus
                              value={currencySearch}
                              onChange={(e) => setCurrencySearch(e.target.value)}
                              placeholder="Search country or currency (Nigeria, UK, ZAR)..."
                              className="w-full pl-9 pr-3 py-2 rounded-xl bg-white border border-gray-200 text-xs text-gray-900 focus:outline-none focus:border-[#0b1329]"
                            />
                          </div>
                        </div>
                        <div className="max-h-64 overflow-y-auto divide-y divide-gray-100">
                          {filteredCurrencies.length === 0 ? (
                            <div className="p-4 text-center text-xs text-gray-500">
                              No matching country or currency. Try "USD".
                            </div>
                          ) : (
                            filteredCurrencies.map(c => (
                              <button
                                key={c.code}
                                type="button"
                                onClick={() => {
                                  setCurrency(c.code);
                                  setCurrencyDropdownOpen(false);
                                  setCurrencySearch('');
                                }}
                                className={cn(
                                  "w-full text-left px-3.5 py-2.5 hover:bg-amber-50 transition-colors cursor-pointer border-none flex items-center justify-between gap-2",
                                  currency === c.code ? "bg-amber-50" : "bg-white"
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-extrabold text-gray-900">{c.code} — {c.name}</div>
                                  <div className="text-[11px] text-gray-500 truncate">{c.countries}</div>
                                </div>
                                <span className="text-xs font-extrabold text-amber-900 bg-amber-100 px-2 py-0.5 rounded-md flex-shrink-0">
                                  {c.symbol.trim()}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Free-Will Amount Input */}
                  <div className="space-y-1.5">
                    <label className="block text-sm font-extrabold text-[#0b1329]">
                      2. Amount per {frequency === 'weekly' ? 'Week' : 'Month'} ({activeCurrencyObj.symbol.trim()} {currency}) <span className="text-red-500">*</span>
                    </label>
                    <div className="relative">
                      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-base font-extrabold text-amber-800">
                        {activeCurrencyObj.symbol.trim()}
                      </span>
                      <input
                        type="number"
                        min="1"
                        step="any"
                        required
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        placeholder={currency === 'NGN' ? 'e.g. 20000' : 'Enter amount'}
                        className="w-full pl-12 pr-4 py-3.5 rounded-xl bg-white border-2 border-amber-400 text-base font-extrabold text-[#0b1329] focus:outline-none focus:border-[#0b1329]"
                      />
                    </div>
                  </div>
                </div>

                {/* Quick 1-Tap Popular Currency Pills */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-900 mr-1">
                    Popular:
                  </span>
                  {['NGN', 'USD', 'ZAR', 'GBP', 'EUR', 'GHS', 'KES', 'CAD', 'AUD'].map((code) => {
                    const c = CURRENCIES.find(x => x.code === code);
                    if (!c) return null;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setCurrency(code)}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-xs font-extrabold transition-all cursor-pointer border",
                          currency === code
                            ? "bg-[#0b1329] text-white border-[#0b1329]"
                            : "bg-white hover:bg-amber-100 text-gray-800 border-amber-200"
                        )}
                      >
                        {c.symbol.trim()} {c.code}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setCurrencyDropdownOpen(true)}
                    className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 cursor-pointer"
                  >
                    + All 62 Currencies
                  </button>
                </div>
              </div>

              {/* Partner Contact Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-sm font-bold text-gray-900">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your full name"
                      className="w-full pl-11 pr-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-sm font-bold text-gray-900">
                    WhatsApp Phone Number <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+234 / +27 / +44 / +1..."
                      className="w-full pl-11 pr-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-sm font-bold text-gray-900">
                    Email Address <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="yourname@gmail.com"
                      className="w-full pl-11 pr-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 relative partner-country-dropdown">
                  <label className="block text-sm font-bold text-gray-900">
                    Country (Search by Name)
                  </label>
                  <div className="relative">
                    <Globe className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={country}
                      onFocus={() => setCountryDropdownOpen(true)}
                      onChange={(e) => {
                        setCountry(e.target.value);
                        setCountryDropdownOpen(true);
                      }}
                      placeholder="Type to search your country..."
                      className="w-full pl-11 pr-9 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                    />
                    <ChevronDown className="w-4 h-4 text-gray-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {countryDropdownOpen && (
                    <div className="absolute left-0 right-0 mt-1 bg-white rounded-2xl border border-gray-200 shadow-2xl z-40 max-h-56 overflow-y-auto divide-y divide-gray-50">
                      {filteredCountries.length === 0 ? (
                        <div className="p-3 text-xs text-gray-500 text-center">No matching country found.</div>
                      ) : (
                        filteredCountries.slice(0, 60).map((cName) => (
                          <button
                            key={cName}
                            type="button"
                            onClick={() => {
                              setCountry(cName);
                              setCountryDropdownOpen(false);
                              const matchCur = CURRENCIES.find(cur =>
                                cur.countries.toLowerCase().includes(cName.split('(')[0].trim().toLowerCase())
                              );
                              if (matchCur) setCurrency(matchCur.code);
                            }}
                            className="w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-800 hover:bg-amber-50 transition-colors cursor-pointer border-none bg-white"
                          >
                            {cName}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Birthday (Clean Month + Day dropdowns for Automatic Birthday Prayers!) */}
              <div className="space-y-1.5">
                <label className="block text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <Cake className="w-4 h-4 text-amber-600" />
                  Your Birthday — Month &amp; Day (Optional, for Apostle Joshua's Birthday Prayer Email)
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={birthdayMonth}
                    onChange={(e) => setBirthdayMonth(e.target.value)}
                    className="w-full px-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm font-semibold text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                  >
                    <option value="">-- Select Month --</option>
                    {['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                  <select
                    value={birthdayDay}
                    onChange={(e) => setBirthdayDay(e.target.value)}
                    className="w-full px-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm font-semibold text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329]"
                  >
                    <option value="">-- Select Day --</option>
                    {Array.from({ length: 31 }, (_, i) => String(i + 1)).map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional Prayer Request */}
              <div className="space-y-1.5">
                <label className="block text-sm font-bold text-gray-900">
                  Prayer Request (Optional)
                </label>
                <textarea
                  rows={3}
                  value={prayerRequest}
                  onChange={(e) => setPrayerRequest(e.target.value)}
                  placeholder="Share any prayer point you would like Apostle Joshua to agree with you on..."
                  className="w-full px-4 py-3.5 rounded-xl bg-gray-50 border-2 border-gray-200 text-sm text-gray-900 focus:outline-none focus:bg-white focus:border-[#0b1329] resize-y"
                />
              </div>

              {/* Payment Mode: Auto-Renew Card vs Flexible */}
              <div className="space-y-2.5 pt-2">
                <label className="block text-sm font-bold text-gray-900">
                  How Would You Like to Pay?
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setBillingMode('auto_renew')}
                    className={cn(
                      "p-4 rounded-2xl border-2 text-left transition-all cursor-pointer",
                      billingMode === 'auto_renew'
                        ? "bg-amber-50/70 border-amber-500 shadow-xs"
                        : "bg-gray-50 border-gray-200 hover:border-gray-300"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold uppercase tracking-wider text-amber-900">Auto-Renew Card</span>
                      {billingMode === 'auto_renew' && <CheckCircle2 className="w-4 h-4 text-amber-600" />}
                    </div>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                      Automatically bills your debit/credit card every {frequency === 'weekly' ? 'week' : 'month'} in <strong>{currency}</strong>.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setBillingMode('flexible')}
                    className={cn(
                      "p-4 rounded-2xl border-2 text-left transition-all cursor-pointer",
                      billingMode === 'flexible'
                        ? "bg-blue-50/70 border-[#0b1329] shadow-xs"
                        : "bg-gray-50 border-gray-200 hover:border-gray-300"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold uppercase tracking-wider text-[#0b1329]">Flexible (Bank Transfer &amp; All Cards)</span>
                      {billingMode === 'flexible' && <CheckCircle2 className="w-4 h-4 text-[#0b1329]" />}
                    </div>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                      Use Bank Transfer, USSD, Mobile Money, or virtual/bank cards that block auto-debits.
                    </p>
                  </button>
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 text-xs text-gray-600 flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <span>
                  Secured by <strong>Flutterwave</strong> in <strong>{currency}</strong> — make sure <strong>{currency}</strong> matches your card currency (e.g. NGN for Nigerian Naira cards).
                </span>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-4.5 px-6 rounded-2xl bg-gradient-to-r from-amber-500 to-gold-600 hover:from-amber-600 hover:to-gold-700 text-white font-extrabold text-base sm:text-lg shadow-xl shadow-amber-500/25 transition-all cursor-pointer border-none disabled:opacity-50 flex items-center justify-center gap-2.5"
              >
                {submitting ? (
                  <>
                    <div className="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin" />
                    Connecting to Flutterwave Checkout...
                  </>
                ) : (
                  <>
                    <Heart className="w-5 h-5 fill-current" />
                    <span>Proceed to Secure Flutterwave Checkout →</span>
                  </>
                )}
              </button>
            </form>

            {/* OUR COMMITMENT TO OUR PARTNERS + DIRECT WHATSAPP */}
            <section className="space-y-5">
              <div className="bg-[#0b1329] text-white rounded-3xl p-7 sm:p-10 text-center space-y-4 shadow-xl">
                <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-400/20 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-wider">
                  <ShieldCheck className="w-4 h-4" />
                  {config.commitmentTitle || 'OUR COMMITMENT TO OUR PARTNERS'}
                </div>
                <div className="space-y-3 max-w-2xl mx-auto text-sm sm:text-base text-blue-100/90 leading-relaxed whitespace-pre-line">
                  {config.commitmentBody || FALLBACK_CONFIG.commitmentBody}
                </div>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="space-y-1 text-center sm:text-left">
                  <div className="font-extrabold text-gray-900 text-base">
                    Already Signed Up as a Partner?
                  </div>
                  <p className="text-xs sm:text-sm text-gray-700">
                    Tap to send Apostle Joshua a direct WhatsApp message: <em>"{config.whatsappPromptText}"</em>
                  </p>
                </div>
                <a
                  href={config.whatsappDirectUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm whitespace-nowrap shadow-md transition-all"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>{config.whatsappButtonLabel || 'Message Apostle Joshua'}</span>
                </a>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
