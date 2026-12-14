import { useState, useEffect, lazy, Suspense, useMemo } from 'react';
import { getSavedBlogPosts, saveBlogPost, deleteBlogPost } from '@/data/blogStore';
import { getSavedBooks, saveBook, deleteBook } from '@/data/bookStore';
import { getSavedSermons, saveSermon, deleteSermon } from '@/data/sermonStore';
import { getSavedEvents, saveEvent, deleteEvent } from '@/data/eventStore';
import { api } from '@/utils/api';
import Navbar from '@/components/Navbar';
import HeroSection from '@/components/HeroSection';
const FeaturedSermons = lazy(() => import('@/components/FeaturedSermons'));
const BooksSection = lazy(() => import('@/components/BooksSection'));

const BlogSection = lazy(() => import('@/components/BlogSection'));
const EventsSection = lazy(() => import('@/components/EventsSection'));
const DonationBanner = lazy(() => import('@/components/DonationBanner'));
const TestimonialsSection = lazy(() => import('@/components/TestimonialsSection'));
const StatsSection = lazy(() => import('@/components/StatsSection'));

import Footer from '@/components/Footer';
import { PushNotificationPrompt } from '@/components/PushNotificationPrompt';
import RadioPlayer from '@/components/RadioPlayer';
import NewsletterPopup from '@/components/NewsletterPopup';

const AdminDashboard = lazy(() => import('@/components/AdminDashboard'));
const AdminLogin = lazy(() => import('@/components/AdminLogin'));
const SermonPlayer = lazy(() => import('@/components/SermonPlayer'));
const BooksPage = lazy(() => import('@/components/BooksPage'));
const BookReader = lazy(() => import('@/components/BookReader'));
const BlogPage = lazy(() => import('@/components/BlogPage'));
const BlogPostReader = lazy(() => import('@/components/BlogPostReader'));
const DonatePage = lazy(() => import('@/components/DonatePage'));
const ThankYouPage = lazy(() => import('@/components/ThankYouPage'));
const PartnershipPage = lazy(() => import('@/components/PartnershipPage'));
const PodcastPage = lazy(() => import('@/components/PodcastPage'));
const SermonsPage = lazy(() => import('@/components/SermonsPage'));
const ContactPage = lazy(() => import('@/components/ContactPage'));
const PrivacyPolicyPage = lazy(() => import('@/components/PrivacyPolicyPage'));
const TermsOfServicePage = lazy(() => import('@/components/TermsOfServicePage'));
const CookiePolicyPage = lazy(() => import('@/components/CookiePolicyPage'));
const GetUpdatesPage = lazy(() => import('@/components/GetUpdatesPage'));
const SouthAfricaUpdatesPage = lazy(() => import('@/components/SouthAfricaUpdatesPage'));
const SonsDaughtersPage = lazy(() => import('@/components/SonsDaughtersPage'));
const ImageGeneratorPage = lazy(() => import('@/components/ImageGeneratorPage'));
const CustomFormPage = lazy(() => import('@/components/CustomFormPage'));
const CounterPage = lazy(() => import('@/components/CounterPage'));
const PrayerRoomPage = lazy(() => import('@/components/PrayerRoomPage'));
const LiveRadioPage = lazy(() => import('@/components/LiveRadioPage'));
const PrayerTimePage = lazy(() => import('@/components/PrayerTimePage'));
const PrayerWatchPage = lazy(() => import('@/components/PrayerWatchPage'));
const SonsDaughtersOnboardingPage = lazy(() => import('@/components/SonsDaughtersOnboardingPage'));
const PartnerWithApostlePage = lazy(() => import('@/components/PartnerWithApostlePage'));
import type { Sermon, Book, BlogPost, Event } from '@/types';

const PageLoader = () => (
  <div className="min-h-[60vh] flex flex-col items-center justify-center bg-white">
    <div className="flex flex-col items-center gap-3">
      <div className="w-10 h-10 rounded-full border-4 border-gold-500 border-t-transparent animate-spin" />
      <p className="text-gray-500 text-xs font-semibold tracking-widest uppercase animate-pulse">Loading Presence...</p>
    </div>
  </div>
);


export type Page = string;

const getPageFromPath = (): Page => {
  const rawPath = window.location.pathname.replace(/^\//, '').replace(/\/$/, '') as Page;
  const search = window.location.search;

  const params = new URLSearchParams(search);
  const status = params.get('status');
  const txRef = params.get('tx_ref');
  const transactionId = params.get('transaction_id');

  if (rawPath === 'thank-you' || rawPath.startsWith('thank-you')) {
    return 'thank-you';
  }

  // Only redirect other pages to thank-you if payment callback status is successful or completed
  if (rawPath !== 'donate' && rawPath !== 'partner-with-apostle' && (txRef || transactionId) && (status === 'successful' || status === 'completed')) {
    return 'thank-you';
  }
  if (rawPath.startsWith('blog/')) return 'blog-details';
  if (rawPath.startsWith('sermon/')) return 'sermon-player';
  if (rawPath.startsWith('books/')) return 'book-details';
  if (rawPath === 'counter' || rawPath.startsWith('counter')) {
    window.location.href = '/counter/index.html';
    return 'home';
  }
  if (rawPath === '247prayers' || rawPath === 'prayer' || rawPath === 'prayer-room' || rawPath === '247prayer') {
    return '247prayers';
  }
  if (rawPath === 'live-radio' || rawPath === 'radio') {
    return 'live-radio';
  }
  if (rawPath === 'prayer-time' || rawPath === 'time-converter' || rawPath === 'midnight-prayer-time' || rawPath === 'timezone') {
    return 'prayer-time';
  }
  if (rawPath === 'prayer-watch' || rawPath === '247-prayer-watch' || rawPath === 'prayerwatch') {
    return 'prayer-watch';
  }
  if (rawPath === 'join-sons-and-daughters' || rawPath === 'sons-and-daughters-of-faith') {
    return 'join-sons-and-daughters';
  }
  if (rawPath === 'partner-with-apostle') {
    return 'partner-with-apostle';
  }

  const validPages: string[] = ['home', 'admin', 'admin-login', 'getupdates', 'southafricaupdates', 'sondaughter', 'sermons', 'sermon-player', 'books', 'book-details', 'blog', 'blog-details', 'donate', 'thank-you', 'partnership', 'podcast', 'contact', 'privacy-policy', 'terms-of-service', 'cookie-policy', 'sons-daughters', 'partners', 'encounter', 'encounters', 'daily-devotional', 'events', 'createimage', 'create-image', 'image-generator', 'ai-generator', 'dall-e', 'custom-form', '247prayers', 'prayer', 'prayer-room', '247prayer', 'live-radio', 'radio', 'prayer-time', 'time-converter', 'midnight-prayer-time', 'timezone', 'prayer-watch', '247-prayer-watch', 'prayerwatch', 'join-sons-and-daughters', 'sons-and-daughters-of-faith', 'partner-with-apostle'];
  if (validPages.includes(rawPath)) {
    return rawPath;
  }
  return 'home';
};

export default function App() {

  const [currentPage, setCurrentPage] = useState<Page>(() => getPageFromPath());
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(() => {
    return api.isAuthenticated() && (api.getRole() === 'admin' || api.getRole() === 'superadmin');
  });
  const [users, setUsers] = useState<any[]>([]);
  const [stats, setStats] = useState<{ sermons: number; books: number; members: number } | null>(null);
  const [selectedSermon, setSelectedSermon] = useState<Sermon | null>(null);
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [books, setBooks] = useState<Book[]>([]);
  const [sermons, setSermons] = useState<Sermon[]>([]);
  const [isLoadingSermons, setIsLoadingSermons] = useState(true);
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const sortedPosts = useMemo(() => {
    return [...posts].sort((a, b) => {
      const dateA = a.date ? new Date(a.date) : null;
      const dateB = b.date ? new Date(b.date) : null;
      const timeA = dateA && !isNaN(dateA.getTime()) ? dateA.getTime() : 0;
      const timeB = dateB && !isNaN(dateB.getTime()) ? dateB.getTime() : 0;
      return timeB - timeA;
    });
  }, [posts]);
  const [selectedPost, setSelectedPost] = useState<BlogPost | null>(null);  const [donateCause, setDonateCause] = useState<string | undefined>(undefined);
  const [events, setEvents] = useState<Event[]>([]);

  const [mixlrUrl, setMixlrUrl] = useState('https://mixlr.com/users/8375836/embed');
  const [isRadioActive, setIsRadioActive] = useState(false);
  const [radioTitle, setRadioTitle] = useState('');
  const [radioDescription, setRadioDescription] = useState('');
  const [radioBannerUrl, setRadioBannerUrl] = useState('');
  const [radioSessionId, setRadioSessionId] = useState('');

  // Sync history routing on popstate & handle global auth session expiration
  useEffect(() => {
    const handlePopState = () => {
      const page = getPageFromPath();
      setCurrentPage(page);
    };
    const handleUnauthorized = () => {
      setIsAdminAuthenticated(false);
      navigate('admin-login');
      alert('Session expired. Please log in again.');
    };
    
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('jg_unauthorized', handleUnauthorized);
    
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('jg_unauthorized', handleUnauthorized);
    };
  }, []);

  // Check if current URL path is a Pretty Short Link (Redirect Link)
  useEffect(() => {
    const rawPath = window.location.pathname.replace(/^\//, '').replace(/\/$/, '').trim();
    if (!rawPath) return;

    const validPages: string[] = ['home', 'admin', 'admin-login', 'getupdates', 'southafricaupdates', 'sondaughter', 'sermons', 'sermon-player', 'books', 'book-details', 'blog', 'blog-details', 'donate', 'thank-you', 'partnership', 'podcast', 'contact', 'privacy-policy', 'terms-of-service', 'cookie-policy', 'sons-daughters', 'partners', 'encounter', 'encounters', 'daily-devotional', 'events', 'createimage', 'create-image', 'image-generator', 'ai-generator', 'dall-e', 'custom-form', 'counter', '247prayers', 'prayer', 'prayer-room', '247prayer', 'live-radio', 'radio', 'prayer-time', 'time-converter', 'midnight-prayer-time', 'timezone', 'prayer-watch', '247-prayer-watch', 'prayerwatch', 'join-sons-and-daughters', 'sons-and-daughters-of-faith', 'partner-with-apostle'];
    
    const isStandardPage = validPages.includes(rawPath.toLowerCase()) || 
      rawPath.startsWith('blog/') || 
      rawPath.startsWith('sermon/') || 
      rawPath.startsWith('books/') || 
      rawPath.startsWith('form/') ||
      rawPath.startsWith('counter');

    if (!isStandardPage) {
      api.resolveRedirectLink(rawPath).then(res => {
        if (res.success && res.target_url) {
          window.location.replace(res.target_url);
        }
      }).catch(err => console.error('Pretty link resolution error:', err));
    }
  }, []);

  // Load Google AdSense Auto Ads
  useEffect(() => {
    const loadAdSenseAuto = async () => {
      try {
        const settings = await api.getPublicSettings();
        if (settings.adsense_auto_code) {
          const tempDiv = document.createElement('div');
          tempDiv.innerHTML = settings.adsense_auto_code;
          const scriptTags = tempDiv.getElementsByTagName('script');
          for (let i = 0; i < scriptTags.length; i++) {
            const script = document.createElement('script');
            Array.from(scriptTags[i].attributes).forEach(attr => {
              script.setAttribute(attr.name, attr.value);
            });
            script.id = 'adsense-auto-script';
            script.innerHTML = scriptTags[i].innerHTML;
            document.head.appendChild(script);
          }
        }
      } catch (err) {
        console.error('Failed to load AdSense Auto Ads:', err);
      }
    };
    loadAdSenseAuto();
  }, []);

  // Listen for navigation selections from Love Popup
  useEffect(() => {
    const handleSelectSermon = (e: any) => {
      const sermon = e.detail;
      setSelectedSermon(sermon);
      navigate('sermon-player', sermon.id);
    };
    const handleSelectBook = (e: any) => {
      const book = e.detail;
      setSelectedBook(book);
      navigate('book-details', book.id);
    };
    const handleSelectPost = (e: any) => {
      const post = e.detail;
      setSelectedPost(post);
      navigate('blog-details', post.id);
    };

    window.addEventListener('select-sermon', handleSelectSermon);
    window.addEventListener('select-book', handleSelectBook);
    window.addEventListener('select-post', handleSelectPost);

    return () => {
      window.removeEventListener('select-sermon', handleSelectSermon);
      window.removeEventListener('select-book', handleSelectBook);
      window.removeEventListener('select-post', handleSelectPost);
    };
  }, []);

  // Listen to events update triggers
  useEffect(() => {
    const handleEventsUpdated = async () => {
      try {
        const loadedEvents = await getSavedEvents();
        setEvents(loadedEvents);
      } catch (err) {
        console.error('Failed to reload events:', err);
      }
    };
    window.addEventListener('events_updated', handleEventsUpdated);
    return () => {
      window.removeEventListener('events_updated', handleEventsUpdated);
    };
  }, []);


  // Listen to sermons update triggers
  useEffect(() => {
    const handleSermonsUpdated = async () => {
      try {
        const fetchSermonsFunc = isAdminAuthenticated ? () => api.getAdminSermons() : () => getSavedSermons();
        const loadedSermons = await fetchSermonsFunc();
        setSermons(loadedSermons);
        setSelectedSermon(prev => {
          if (!prev) return null;
          return loadedSermons.find(s => s.id === prev.id) || prev;
        });
      } catch (err) {
        console.error('Failed to reload sermons:', err);
      }
    };
    window.addEventListener('sermons_updated', handleSermonsUpdated);
    return () => {
      window.removeEventListener('sermons_updated', handleSermonsUpdated);
    };
  }, [isAdminAuthenticated]);

  // Redirect detail views to list views if reloaded with empty state
  useEffect(() => {
    if (currentPage === 'sermon-player' && !selectedSermon && !window.location.pathname.startsWith('/sermon/')) {
      navigate('sermons');
    } else if (currentPage === 'book-details' && !selectedBook && !window.location.pathname.startsWith('/books/')) {
      navigate('books');
    } else if (currentPage === 'blog-details' && !selectedPost && !window.location.pathname.startsWith('/blog/')) {
      navigate('blog');
    }
  }, [currentPage, selectedSermon, selectedBook, selectedPost]);

  // Handle shared link initial load
  useEffect(() => {
    const path = window.location.pathname.replace(/^\//, '');
    if (path.startsWith('blog/')) {
      const id = path.split('/')[1];
      getSavedBlogPosts().then(posts => {
        const post = posts.find(p => String(p.id) === String(id) || p.slug === id);
        if (post) {
          setSelectedPost(post);
        } else {
          navigate('blog');
        }
      }).catch((err) => {
        console.error('Failed to resolve shared blog link:', err);
        navigate('blog');
      });
    } else if (path.startsWith('sermon/')) {
      const id = path.split('/')[1];
      getSavedSermons().then(async (sermons) => {
        let sermon = sermons.find(s => String(s.id) === String(id));
        if (sermon) {
          setSelectedSermon(sermon);
          return;
        }

        // If not found in public, try sons-daughters private sermons
        try {
          const sdSermons = await api.getSermonsByAudience('sons-daughters');
          sermon = sdSermons.find(s => String(s.id) === String(id));
          if (sermon) {
            setSelectedSermon(sermon);
            return;
          }
        } catch (e) {
          console.error('Failed to search in sons-daughters sermons:', e);
        }

        // If still not found, try partners private sermons
        try {
          const partnerSermons = await api.getSermonsByAudience('partners');
          sermon = partnerSermons.find(s => String(s.id) === String(id));
          if (sermon) {
            setSelectedSermon(sermon);
            return;
          }
        } catch (e) {
          console.error('Failed to search in partners sermons:', e);
        }

        // Redirect fallback if not found anywhere
        navigate('sermons');
      }).catch((err) => {
        console.error('Failed to resolve shared sermon link:', err);
        navigate('sermons');
      });
    } else if (path.startsWith('books/')) {
      const id = path.split('/')[1];
      getSavedBooks().then(books => {
        const book = books.find(b => String(b.id) === String(id));
        if (book) {
          setSelectedBook(book);
        } else {
          navigate('books');
        }
      }).catch((err) => {
        console.error('Failed to resolve shared book link:', err);
        navigate('books');
      });
    }
  }, []);

  // Fetch initial data from Backend
  useEffect(() => {
    // 1. Instantly load cached data for "Speed of Light" rendering
    const cachedSermons = localStorage.getItem('jg_cache_sermons');
    if (cachedSermons) setSermons(JSON.parse(cachedSermons));
    else setIsLoadingSermons(true);

    const cachedStats = localStorage.getItem('jg_cache_stats');
    if (cachedStats) setStats(JSON.parse(cachedStats));

    const cachedBooks = localStorage.getItem('jg_cache_books');
    if (cachedBooks) setBooks(JSON.parse(cachedBooks));

    const cachedPosts = localStorage.getItem('jg_cache_posts');
    if (cachedPosts) setPosts(JSON.parse(cachedPosts));

    const cachedEvents = localStorage.getItem('jg_cache_events');
    if (cachedEvents) setEvents(JSON.parse(cachedEvents));

    // 2. Fetch fresh data in the background and update UI + Cache
    const fetchSermonsFunc = isAdminAuthenticated ? () => api.getAdminSermons() : () => getSavedSermons();
    fetchSermonsFunc()
      .then(loadedSermons => {
        setSermons(loadedSermons);
        localStorage.setItem('jg_cache_sermons', JSON.stringify(loadedSermons));
      })
      .catch(err => console.error('Failed to load sermons:', err))
      .finally(() => setIsLoadingSermons(false));

    api.getStats()
      .then(loadedStats => {
        setStats(loadedStats);
        localStorage.setItem('jg_cache_stats', JSON.stringify(loadedStats));
      })
      .catch(err => console.error('Failed to load stats:', err));

    getSavedBooks()
      .then(loadedBooks => {
        setBooks(loadedBooks);
        localStorage.setItem('jg_cache_books', JSON.stringify(loadedBooks));
      })
      .catch(err => console.error('Failed to load books:', err));

    getSavedBlogPosts()
      .then(loadedPosts => {
        setPosts(loadedPosts);
        localStorage.setItem('jg_cache_posts', JSON.stringify(loadedPosts));
      })
      .catch(err => console.error('Failed to load posts:', err));

    getSavedEvents()
      .then(loadedEvents => {
        setEvents(loadedEvents);
        localStorage.setItem('jg_cache_events', JSON.stringify(loadedEvents));
      })
      .catch(err => console.error('Failed to load events:', err));

    api.getRadio()
      .then(radio => {
        setMixlrUrl(radio.url);
        setIsRadioActive(radio.active);
        if (radio.title !== undefined) setRadioTitle(radio.title);
        if (radio.description !== undefined) setRadioDescription(radio.description);
        if (radio.banner_url !== undefined) setRadioBannerUrl(radio.banner_url);
        if (radio.current_session_id !== undefined) setRadioSessionId(radio.current_session_id);
      })
      .catch(err => console.error('Failed to load radio settings:', err));
  }, [isAdminAuthenticated]);

  // Fetch users when authenticated
  useEffect(() => {
    if (isAdminAuthenticated) {
      const fetchUsers = async () => {
        try {
          const loadedUsers = await api.getUsers();
          setUsers(loadedUsers);
        } catch (err) {
          console.error('Failed to load users:', err);
        }
      };
      fetchUsers();
    }
  }, [isAdminAuthenticated]);

  const handleUpdateRadio = async (
    url: string,
    active: boolean,
    details?: {
      title?: string;
      description?: string;
      banner_url?: string;
      start_new_session?: boolean;
    }
  ) => {
    setMixlrUrl(url);
    setIsRadioActive(active);
    if (details?.title !== undefined) setRadioTitle(details.title);
    if (details?.description !== undefined) setRadioDescription(details.description);
    if (details?.banner_url !== undefined) setRadioBannerUrl(details.banner_url);
    try {
      const updated = await api.saveRadio(url, active, details);
      if (updated.title !== undefined) setRadioTitle(updated.title);
      if (updated.description !== undefined) setRadioDescription(updated.description);
      if (updated.banner_url !== undefined) setRadioBannerUrl(updated.banner_url);
      if (updated.current_session_id !== undefined) setRadioSessionId(updated.current_session_id);
    } catch (err) {
      console.error('Failed to save radio settings:', err);
    }
  };

  const reloadStats = async () => {
    try {
      const loadedStats = await api.getStats();
      setStats(loadedStats);
    } catch (err) {
      console.error('Failed to reload stats:', err);
    }
  };

  const handleUpdateUsers = async (newUsers: any[]) => {
    try {
      await api.saveUsers(newUsers);
      setUsers(newUsers);
      await reloadStats();
    } catch (err) {
      console.error('Failed to update users:', err);
      alert('Failed to update users list.');
    }
  };

  const navigate = (page: Page, id?: string) => {
    console.log('[Routing] Navigating to page:', page);
    let path = page === 'home' ? '/' : `/${page}`;
    if (page === 'blog-details' && id) {
      const post = posts.find(p => String(p.id) === String(id));
      const urlParam = post?.slug || id;
      path = `/blog/${urlParam}`;
    }
    if (page === 'sermon-player' && id) path = `/sermon/${id}`;
    if (page === 'book-details' && id) path = `/books/${id}`;
    window.history.pushState(null, '', path);
    setCurrentPage(page);
    window.scrollTo(0, 0);
  };

  const navigateToDonate = (cause?: string) => {
    setDonateCause(cause);
    navigate('donate');
  };

  const handleAdminLogin = () => {
    setIsAdminAuthenticated(true);
    navigate('admin');
  };

  const handleLogout = () => {
    api.logout();
    setIsAdminAuthenticated(false);
    navigate('home');
  };

  const handleAdminClick = () => {
    if (isAdminAuthenticated) {
      navigate('admin');
    } else {
      navigate('admin-login');
    }
  };

  if (currentPage === 'admin-login') {
    return (
      <Suspense fallback={
        <div className="min-h-screen bg-gray-50 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-10 h-10 rounded-full border-4 border-royal-blue-600 border-t-transparent animate-spin" />
            <p className="text-gray-500 text-sm font-medium">Loading Login portal...</p>
          </div>
        </div>
      }>
        <AdminLogin
          onLogin={handleAdminLogin}
          onBack={() => navigate('home')}
        />
      </Suspense>
    );
  }

  if (currentPage === 'getupdates') {
    return (
      <Suspense fallback={<PageLoader />}>
        <GetUpdatesPage onBack={() => navigate('home')} />
      </Suspense>
    );
  }

  if (currentPage === 'southafricaupdates') {
    return (
      <Suspense fallback={<PageLoader />}>
        <SouthAfricaUpdatesPage onBack={() => navigate('home')} />
      </Suspense>
    );
  }

  if (currentPage === '247prayers' || currentPage === 'prayer' || currentPage === 'prayer-room' || currentPage === '247prayer') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PrayerRoomPage onNavigate={navigate} />
      </Suspense>
    );
  }

  if (currentPage === 'sondaughter') {
    return (
      <Suspense fallback={<PageLoader />}>
        <SonsDaughtersPage onBack={() => navigate('home')} />
      </Suspense>
    );
  }

  if (currentPage === 'admin') {
    if (!isAdminAuthenticated) {
      navigate('admin-login');
      return null;
    }
    return (
      <Suspense fallback={
        <div className="min-h-screen bg-gray-50 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-full border-4 border-royal-blue-600 border-t-transparent animate-spin" />
            <p className="text-gray-500 text-sm font-medium">Loading Dashboard...</p>
          </div>
        </div>
      }>
        <AdminDashboard
          onLogout={handleLogout}
          posts={sortedPosts}
          onUpdatePosts={async (newPosts) => {
            if (newPosts.length < posts.length) {
              const deleted = posts.find(p => !newPosts.some(x => x.id === p.id));
              if (deleted) {
                try {
                  await deleteBlogPost(deleted.id);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            } else {
              const changed = newPosts.find(p => {
                const original = posts.find(x => x.id === p.id);
                return !original || JSON.stringify(original) !== JSON.stringify(p);
              });
              if (changed) {
                try {
                  await saveBlogPost(changed);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            }
            setPosts(newPosts);
          }}
          books={books}
          onUpdateBooks={async (newBooks) => {
            if (newBooks.length < books.length) {
              const deleted = books.find(b => !newBooks.some(x => x.id === b.id));
              if (deleted) {
                try {
                  await deleteBook(deleted.id);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            } else {
              const changed = newBooks.find(b => {
                const original = books.find(x => x.id === b.id);
                return !original || JSON.stringify(original) !== JSON.stringify(b);
              });
              if (changed) {
                try {
                  await saveBook(changed);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            }
            setBooks(newBooks);
            await reloadStats();
          }}
          sermons={sermons}
          onUpdateSermons={async (newSermons) => {
            if (newSermons.length < sermons.length) {
              const deleted = sermons.find(s => !newSermons.some(x => x.id === s.id));
              if (deleted) {
                try {
                  await deleteSermon(deleted.id);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            } else {
              const changed = newSermons.find(s => {
                const original = sermons.find(x => x.id === s.id);
                return !original || JSON.stringify(original) !== JSON.stringify(s);
              });
              if (changed) {
                try {
                  await saveSermon(changed);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            }
            setSermons(newSermons);
            await reloadStats();
          }}
          mixlrUrl={mixlrUrl}
          isRadioActive={isRadioActive}
          onUpdateRadio={handleUpdateRadio}
          users={users}
          onUpdateUsers={handleUpdateUsers}
          events={events}
          onUpdateEvents={async (newEvents: Event[]) => {
            if (newEvents.length < events.length) {
              const deleted = events.find((ev: Event) => !newEvents.some((x: Event) => x.id === ev.id));
              if (deleted) {
                try {
                  await deleteEvent(deleted.id);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            } else {
              const changed = newEvents.find((ev: Event) => {
                const original = events.find((x: Event) => x.id === ev.id);
                return !original || JSON.stringify(original) !== JSON.stringify(ev);
              });
              if (changed) {
                try {
                  await saveEvent(changed);
                } catch (e) {
                  console.error(e);
                  throw e;
                }
              }
            }
            setEvents(newEvents);
          }}
        />
      </Suspense>
    );
  }



  const handleSelectSermon = (sermon: Sermon) => {
    setSelectedSermon(sermon);
    navigate('sermon-player', sermon.id);
  };

  const handleSelectBook = (book: Book) => {
    setSelectedBook(book);
    navigate('book-details', book.id);
  };

  const handleSelectPost = (post: BlogPost) => {
    setSelectedPost(post);
    navigate('blog-details', post.id);
  };

  const renderNavbar = (page: Page) => (
    <Navbar
      onNavigate={navigate}
      onAdminClick={handleAdminClick}
      currentPage={page}
      onSelectSermon={handleSelectSermon}
      onSelectBook={handleSelectBook}
      onSelectPost={handleSelectPost}
    />
  );

  if (currentPage === 'sermons') {
    return (
      <div className="min-h-screen bg-white">
        {renderNavbar(currentPage)}
        <Suspense fallback={<PageLoader />}>
          <SermonsPage
            sermons={sermons}
            isLoading={isLoadingSermons}
            onSermonSelect={(sermon: Sermon) => {
              setSelectedSermon(sermon);
              navigate('sermon-player', sermon.id);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'sons-daughters') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <SermonsPage
            audience="sons-daughters"
            sermons={[]}
            isLoading={false}
            onSermonSelect={(sermon: Sermon) => {
              setSelectedSermon(sermon);
              navigate('sermon-player', sermon.id);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'partners') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <SermonsPage
            audience="partners"
            sermons={[]}
            isLoading={false}
            onSermonSelect={(sermon: Sermon) => {
              setSelectedSermon(sermon);
              navigate('sermon-player', sermon.id);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'sermon-player' && selectedSermon) {
    return (
      <div className="min-h-screen bg-white">
        {renderNavbar(currentPage)}
        <Suspense fallback={<PageLoader />}>
          <SermonPlayer
            sermons={sermons}
            sermon={selectedSermon}
            onSermonSelect={(sermon) => {
              setSelectedSermon(sermon);
              window.scrollTo(0, 0);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'books') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <BooksPage
            books={books}
            onBookSelect={(book) => {
              setSelectedBook(book);
              navigate('book-details', book.id);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'book-details' && selectedBook) {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <BookReader
            book={selectedBook}
            onBack={() => navigate('books')}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'blog') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <BlogPage
            posts={sortedPosts}
            onPostSelect={(post) => {
              setSelectedPost(post);
              navigate('blog-details', post.id);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'blog-details' && !selectedPost) return <PageLoader />;
  if (currentPage === 'sermon-player' && !selectedSermon) return <PageLoader />;
  if (currentPage === 'book-details' && !selectedBook) return <PageLoader />;

  if (currentPage === 'blog-details' && selectedPost) {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <BlogPostReader
            posts={sortedPosts}
            post={selectedPost}
            onBack={() => navigate('blog')}
            onPostSelect={(post) => {
              setSelectedPost(post);
              window.scrollTo(0, 0);
            }}
          />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'privacy-policy') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <PrivacyPolicyPage onBack={() => navigate('home')} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'terms-of-service') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <TermsOfServicePage onBack={() => navigate('home')} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'cookie-policy') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <CookiePolicyPage onBack={() => navigate('home')} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'contact') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <ContactPage />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'partnership') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <PartnershipPage onBack={() => navigate('home')} onNavigateToDonate={navigateToDonate} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'donate') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <DonatePage onBack={() => navigate('home')} initialCause={donateCause} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'thank-you') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <ThankYouPage onNavigateHome={() => navigate('home')} onNavigateSermons={() => navigate('sermons')} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }

  if (currentPage === 'podcast') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <PodcastPage onBack={() => navigate('home')} />
        </Suspense>
        <Footer onNavigate={navigate} />

        <NewsletterPopup />
      </div>
    );
  }


  if (currentPage === 'createimage' || currentPage === 'create-image' || currentPage === 'image-generator' || currentPage === 'ai-generator' || currentPage === 'dall-e') {
    return (
      <div className="min-h-screen bg-slate-950">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <main>
          <Suspense fallback={<PageLoader />}>
            <ImageGeneratorPage />
          </Suspense>
        </main>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'events' || currentPage === 'encounter' || currentPage === 'encounters') {
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <main className="pt-20">
          <Suspense fallback={<PageLoader />}>
            <EventsSection events={events} />
            <StatsSection
              sermonsCount={stats?.sermons}
              booksCount={stats?.books}
              membersCount={stats?.members}
            />
          </Suspense>
        </main>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'custom-form' || window.location.pathname.startsWith('/form/')) {
    const slug = window.location.pathname.replace(/^\/form\//, '').replace(/\/$/, '');
    return (
      <div className="min-h-screen bg-white">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <main className="pt-16">
          <Suspense fallback={<PageLoader />}>
            <CustomFormPage slug={slug} onNavigateHome={() => navigate('home')} />
          </Suspense>
        </main>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'partner-with-apostle') {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <main className="pt-16">
          <Suspense fallback={<PageLoader />}>
            <PartnerWithApostlePage onBack={() => navigate('home')} />
          </Suspense>
        </main>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'join-sons-and-daughters' || currentPage === 'sons-and-daughters-of-faith') {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <main className="pt-16">
          <Suspense fallback={<PageLoader />}>
            <SonsDaughtersOnboardingPage onBack={() => navigate('home')} />
          </Suspense>
        </main>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'prayer-watch' || currentPage === '247-prayer-watch' || currentPage === 'prayerwatch') {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <PrayerWatchPage
            onBack={() => navigate('home')}
            onOpenTimeConverter={() => navigate('prayer-time')}
          />
        </Suspense>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'prayer-time' || currentPage === 'time-converter' || currentPage === 'midnight-prayer-time' || currentPage === 'timezone') {
    return (
      <div className="min-h-screen bg-[#020818]">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <PrayerTimePage onBack={() => navigate('home')} />
        </Suspense>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'live-radio' || currentPage === 'radio') {
    return (
      <div className="min-h-screen bg-slate-950">
        <Navbar
          onNavigate={navigate}
          onAdminClick={handleAdminClick}
          currentPage={currentPage}
        />
        <Suspense fallback={<PageLoader />}>
          <LiveRadioPage
            mixlrUrl={mixlrUrl}
            isRadioActive={isRadioActive}
            radioTitle={radioTitle}
            radioDescription={radioDescription}
            radioBannerUrl={radioBannerUrl}
            currentSessionId={radioSessionId}
            onBack={() => navigate('home')}
          />
        </Suspense>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  if (currentPage === 'counter') {
    return (
      <div className="min-h-screen bg-white">
        {renderNavbar(currentPage)}
        <Suspense fallback={<PageLoader />}>
          <CounterPage onNavigate={navigate} />
        </Suspense>
        <Footer onNavigate={navigate} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white">
      {renderNavbar(currentPage)}
      <main>
        <HeroSection 
          onSermonsClick={() => navigate('sermons')}
          onBooksClick={() => navigate('books')}
          onBlogClick={() => navigate('blog')}
          sermonsCount={stats?.sermons}
          booksCount={stats?.books}
        />
        <Suspense fallback={<div className="h-40 flex items-center justify-center bg-gray-50"><div className="w-8 h-8 rounded-full border-4 border-gold-500 border-t-transparent animate-spin" /></div>}>
          <StatsSection
            sermonsCount={stats?.sermons}
            booksCount={stats?.books}
            membersCount={stats?.members}
          />
          <FeaturedSermons
            sermons={sermons}
            isLoading={isLoadingSermons}
            onSermonSelect={(sermon) => {
              setSelectedSermon(sermon);
              navigate('sermon-player', sermon.id);
            }}
            onViewAll={() => navigate('sermons')}
          />
          <BooksSection
            books={books}
            onBookSelect={(book) => {
              setSelectedBook(book);
              navigate('book-details', book.id);
            }}
            onViewAll={() => navigate('books')}
          />
          <EventsSection events={events} />
          <BlogSection
            posts={sortedPosts}
            onPostSelect={(post) => {
              setSelectedPost(post);
              navigate('blog-details', post.id);
            }}
            onViewAll={() => navigate('blog')}
          />
          <TestimonialsSection />
          <DonationBanner onGiveClick={navigateToDonate} />
        </Suspense>
      </main>
      <Footer onNavigate={navigate} />
      <PushNotificationPrompt />
      <RadioPlayer
        mixlrUrl={mixlrUrl}
        isActive={isRadioActive}
        onOpenPage={() => navigate('live-radio')}
      />

        <NewsletterPopup />
    </div>
  );
}
