export interface SermonAudio {
  id: string;
  title: string;
  audioUrl: string;
  duration: string;
}

export interface Sermon {
  id: string;
  title: string;
  speaker: string;
  duration: string;
  thumbnail: string;
  audioUrl?: string;
  videoUrl?: string;
  views: number;
  downloads?: number;
  date: string;
  description: string;
  category: string;
  audios?: SermonAudio[];
  audience?: 'public' | 'sons-daughters' | 'partners';
}

export interface Book {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  description: string;
  category: string;
  downloadUrl?: string;
  readUrl?: string;
  pdfs?: {
    title: string;
    url: string;
  }[];
  amazonUrl?: string;
  selarUrl?: string;
  downloads?: number;
  pages?: number;
  rating?: number;
  views?: number;
}

export interface Event {
  id: string;
  title: string;
  date: string;
  time: string;
  location: string;
  description: string;
  imageUrl: string;
  speakers: string[];
  registrations?: number;
  capacity?: number;
  status?: 'Upcoming' | 'Completed' | 'Cancelled';
}

export interface BlogPost {
  id: string;
  title: string;
  author: string;
  date: string;
  readTime: string;
  excerpt: string;
  imageUrl: string;
  category: string;
  content?: string;
  seoTitle?: string;
  seoDescription?: string;
  seoKeywords?: string;
  slug?: string;
  isDeleted?: boolean;
  views?: number;
}

export interface Testimony {
  id: string;
  name: string;
  content: string;
  imageUrl: string;
  type: 'written' | 'video';
  date: string;
}

export interface PrayerRequest {
  id: string;
  name: string;
  request: string;
  isAnonymous: boolean;
  isUrgent: boolean;
  prayerCount: number;
  date: string;
}

export interface Donation {
  id: string;
  donor: string;
  email: string;
  name?: string;
  amount: number;
  purpose: string;
  date: string;
  method: string;
  frequency: string;
  currency?: string;
}

export interface Settings {
  flutterwave_prophetic_client_id: string;
  flutterwave_prophetic_client_secret: string;
  flutterwave_mission_client_id: string;
  flutterwave_mission_client_secret: string;
  contactEmail?: string;
  contactPhone?: string;
  contactAddress?: string;
  socialFacebook?: string;
  socialTwitter?: string;
  socialInstagram?: string;
  socialYoutube?: string;
  homeHeadlinePrefix?: string;
  homeHeadlineHighlight?: string;
  homeHeadlineSuffix?: string;
  homeSubheading?: string;
  homeBibleVerse?: string;
  homeBibleReference?: string;
  adsense_auto_code?: string;
  adsense_above_blog_code?: string;
  adsense_center_blog_code?: string;
  adsense_beneath_blog_code?: string;
  filter_words?: string;
  block_links?: string;
  privacyPolicy?: string;
  termsOfService?: string;
}


export interface Subscriber {
  id: string;
  email: string;
  name?: string;
  first_name?: string;
  last_name?: string;
  is_active: boolean;
  created_at: string;
}

export interface SubscriberEmailHistory {
  id: string;
  subject: string;
  html_body: string;
  recipient_type: 'subscribers' | 'sa' | 'sd' | 'old' | string;
  recipient_count: number;
  send_mode: 'broadcast' | 'test';
  test_email?: string | null;
  sent_at: string;
  status: string;
}

export interface FormField {
  id: string;
  label: string;
  type: 'text' | 'paragraph' | 'email' | 'phone' | 'number' | 'select' | 'radio' | 'checkbox' | 'date';
  options?: string[];
  required: boolean;
  placeholder?: string;
  helpText?: string;
  textColor?: string;
}

export interface CustomForm {
  id: string;
  slug: string;
  title: string;
  description?: string;
  fields: FormField[];
  is_active: boolean;
  enable_redirect: boolean;
  redirect_button_label?: string;
  redirect_url?: string;
  success_message?: string;
  banner_image_url?: string;
  created_at?: string;
  updated_at?: string;
  response_count?: number;
}

export interface FormSubmission {
  id: string;
  form_id: string;
  form_slug: string;
  answers: Record<string, any>;
  submitter_ip?: string;
  user_agent?: string;
  created_at: string;
}

export interface RadioSession {
  id: string;
  title: string;
  description?: string;
  banner_url?: string;
  mixlr_url: string;
  started_at: string;
  ended_at?: string | null;
  is_live: boolean;
  comment_count?: number;
}

export interface RadioComment {
  id: string;
  session_id: string;
  user_name: string;
  message: string;
  is_pinned?: boolean;
  is_admin?: boolean;
  created_at: string;
}

export interface PrayerWatchItem {
  id: string;
  name: string;
  timeSlot: string;
  startHourWat?: number; // 0..22 for local time helper
  whatsappUrl: string;
}

export interface PrayerWatchConfig {
  title: string;
  subtitle: string;
  videoUrl: string;
  videoPosterUrl?: string;
  videoTitle: string;
  videoDescription: string;
  telegramUrl: string;
  telegramTitle: string;
  telegramDescription: string;
  watches: PrayerWatchItem[];
}



