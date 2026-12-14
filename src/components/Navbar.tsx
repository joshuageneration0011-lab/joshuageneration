import React, { useState, useEffect } from 'react';
import { Menu, X, Search, Heart, BookOpen, Tv, Home, Library, Gift, Shield, Radio, Mail, Sparkles, Target, Users } from 'lucide-react';
import { cn } from '@/utils/cn';
import type { Page } from '@/App';
import LovePopup from './LovePopup';
import SearchModal from './SearchModal';

const navLinks = [
  { name: 'Home', href: '/', icon: Home, page: 'home' as Page },
  { name: '24/7 Prayer', href: '/247prayers', icon: Radio, page: '247prayers' as Page, isLive: true },
  { name: 'Sermons', href: '/sermons', icon: Tv, page: 'sermons' as Page },
  { name: 'Books', href: '/books', icon: BookOpen, page: 'books' as Page },
  { name: 'Blog', href: '/blog', icon: Library, page: 'blog' as Page },
  { name: 'Declaration Counter', href: '/counter/index.html', icon: Target, page: 'counter' as Page, directUrl: '/counter/index.html' },
  { name: 'AI Studio', href: '/createimage', icon: Sparkles, page: 'createimage' as Page },
  // { name: 'Partnership', href: '/partnership', icon: Heart, page: 'partnership' as Page },
  { name: 'Events', href: '#events', icon: Gift },
  { name: 'Join Sons & Daughters', href: '/join-sons-and-daughters', icon: Users, page: 'join-sons-and-daughters' as Page },
  // { name: 'School of the Prophet', href: 'https://sop.joshuasgeneration.com', icon: Shield, external: true },
];

import type { Sermon, Book, BlogPost } from '@/types';

interface NavbarProps {
  onNavigate?: (page: Page, id?: string) => void;
  onAdminClick?: () => void;
  currentPage?: Page;
  onSelectSermon?: (sermon: Sermon) => void;
  onSelectBook?: (book: Book) => void;
  onSelectPost?: (post: BlogPost) => void;
}

export default function Navbar({
  onNavigate,
  onAdminClick,
  currentPage = 'home',
  onSelectSermon,
  onSelectBook,
  onSelectPost
}: NavbarProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [isSermonDropdownOpen, setIsSermonDropdownOpen] = useState(false);
  const [isLovePopupOpen, setIsLovePopupOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 50);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const handleLinkClick = (link: typeof navLinks[0], e: React.MouseEvent) => {
    console.log('[Navbar] Clicked link:', link.name, 'page:', link.page);
    if ('directUrl' in link && link.directUrl) {
      e.preventDefault();
      setIsOpen(false);
      window.location.href = link.directUrl;
      return;
    }
    if ('external' in link && link.external) {
      e.preventDefault();
      setIsOpen(false);
      window.open(link.href, '_blank', 'noopener,noreferrer');
      return;
    }
    e.preventDefault();
    setIsOpen(false);
    if (link.page && onNavigate) {
      onNavigate(link.page);
    } else {
      if (currentPage !== 'home' && onNavigate) {
        onNavigate('home');
        setTimeout(() => {
          const element = document.getElementById(link.href.replace('#', ''));
          if (element) {
            element.scrollIntoView({ behavior: 'smooth' });
          }
        }, 100);
      } else {
        const element = document.getElementById(link.href.replace('#', ''));
        if (element) {
          element.scrollIntoView({ behavior: 'smooth' });
        }
      }
    }
  };

  const isLinkActive = (link: typeof navLinks[0]) => {
    if (link.page) {
      if (link.page === 'home') {
        return currentPage === 'home' || currentPage === 'sermon-player'; // home is base, or sermon player fallback
      }
      if (link.page === 'books') {
        return currentPage === 'books' || currentPage === 'book-details';
      }
      if (link.page === 'blog') {
        return currentPage === 'blog' || currentPage === 'blog-details';
      }
      if (link.page === 'sermons') {
        return currentPage === 'sermons' || currentPage === 'podcast';
      }
      if (link.page === 'join-sons-and-daughters') {
        return currentPage === 'join-sons-and-daughters' || currentPage === 'sons-and-daughters-of-faith';
      }
      return currentPage === link.page;
    }
    return false;
  };

  return (
    <>
      <nav
        className={cn(
          'fixed top-0 left-0 right-0 z-50 transition-all duration-500',
          currentPage !== 'home'
            ? 'bg-white border-b border-gray-200 shadow-sm'
            : isScrolled
              ? 'bg-white/80 backdrop-blur-xl shadow-sm border-b border-gray-100/50'
              : 'bg-transparent'
        )}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 lg:h-20">
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                if (onNavigate) onNavigate('home');
              }}
              className="flex items-center gap-2.5 group"
            >
              <div className="w-9 h-9 rounded-xl bg-gray-950 flex items-center justify-center shadow-lg shadow-gray-950/20 transition-transform duration-300 group-hover:scale-105 overflow-hidden border border-white/[0.08]">
                <img src="/favicon.png" alt="Logo" className="w-full h-full object-cover" />
              </div>
              <span className={cn(
                'font-bold text-lg tracking-tight transition-colors duration-300',
                isScrolled || currentPage !== 'home' ? 'text-gray-900' : 'text-white'
              )}>
                Joshuas<span className="text-gold-500">Generation</span>
              </span>
            </a>

            {/* Desktop Nav */}
            <div className="hidden lg:flex items-center gap-1">
              {navLinks.map((link) => {
                const active = isLinkActive(link);
                if (link.name === 'Sermons') {
                  return (
                    <div
                      key={link.name}
                      className="relative"
                      onMouseEnter={() => setIsSermonDropdownOpen(true)}
                      onMouseLeave={() => setIsSermonDropdownOpen(false)}
                    >
                      <button
                        onClick={(e) => handleLinkClick(link, e)}
                        className={cn(
                          'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 inline-flex items-center gap-1',
                          active
                            ? isScrolled || currentPage !== 'home'
                              ? 'text-royal-blue-600 bg-royal-blue-50/50'
                              : 'text-white bg-white/20'
                            : isScrolled || currentPage !== 'home'
                              ? 'text-gray-600 hover:text-royal-blue-600 hover:bg-royal-blue-50/30'
                              : 'text-white/80 hover:text-white hover:bg-white/10'
                        )}
                      >
                        Sermons
                        <svg className={cn("w-4 h-4 transition-transform duration-200", isSermonDropdownOpen && "rotate-180")} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>
                      
                      {isSermonDropdownOpen && (
                        <div className="absolute left-0 mt-1 w-44 bg-white rounded-xl border border-gray-100 shadow-lg py-1.5 z-50 animate-in fade-in slide-in-from-top-1 duration-200">
                          <button
                            onClick={() => {
                              setIsSermonDropdownOpen(false);
                              if (onNavigate) onNavigate('sermons');
                            }}
                            className="flex items-center gap-2.5 w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-700 hover:bg-royal-blue-50 hover:text-royal-blue-600 transition-colors"
                          >
                            <Tv className="w-4 h-4 text-gray-400" />
                            All Sermons
                          </button>
                          <button
                            onClick={() => {
                              setIsSermonDropdownOpen(false);
                              if (onNavigate) onNavigate('podcast');
                            }}
                            className="flex items-center gap-2.5 w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-700 hover:bg-royal-blue-50 hover:text-royal-blue-600 transition-colors"
                          >
                            <Radio className="w-4 h-4 text-gray-400" />
                            Podcasts
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }
                return (
                  <button
                    key={link.name}
                    onClick={(e) => handleLinkClick(link, e)}
                    className={cn(
                      'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200',
                      active
                        ? isScrolled || currentPage !== 'home'
                          ? 'text-royal-blue-600 bg-royal-blue-50/50'
                          : 'text-white bg-white/20'
                        : isScrolled || currentPage !== 'home'
                          ? 'text-gray-600 hover:text-royal-blue-600 hover:bg-royal-blue-50/30'
                          : 'text-white/80 hover:text-white hover:bg-white/10'
                    )}
                  >
                    {link.name}
                    {(link as any).isLive && (
                      <span className="ml-1.5 relative inline-flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right Side */}
            <div className="flex items-center gap-2 sm:gap-3">
              {onAdminClick && (
                <button
                  onClick={onAdminClick}
                  className={cn(
                    'hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium transition-all duration-200',
                    isScrolled || currentPage !== 'home'
                      ? 'text-gray-500 hover:text-royal-blue-600 hover:bg-royal-blue-50 border border-gray-200'
                      : 'text-white/60 hover:text-white hover:bg-white/10 border border-white/20'
                  )}
                >
                  Admin
                </button>
              )}
            
              <button
                onClick={() => setIsSearchOpen(true)}
                className={cn(
                  'p-2.5 rounded-xl transition-all duration-200 cursor-pointer',
                  isScrolled || currentPage !== 'home'
                    ? 'text-gray-500 hover:text-royal-blue-600 hover:bg-royal-blue-50'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                )}
                title="Search Ministry Archive"
              >
                <Search className="w-5 h-5" />
              </button>

              <button 
                onClick={() => setIsLovePopupOpen(true)}
                className={cn(
                  'p-2.5 rounded-xl transition-all duration-200',
                  isScrolled || currentPage !== 'home'
                    ? 'text-gray-500 hover:text-red-500 hover:bg-red-50/50'
                    : 'text-white/70 hover:text-red-400 hover:bg-white/10'
                )}
                title="Open Love Hub"
              >
                <Heart className="w-5 h-5" />
              </button>

              <button 
                onClick={() => onNavigate && onNavigate('donate')}
                className="hidden sm:inline-flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-gold-500 to-gold-600 text-white rounded-xl font-semibold text-sm shadow-lg shadow-gold-500/20 hover:shadow-gold-500/30 hover:scale-105 transition-all duration-300"
              >
                <Gift className="w-4 h-4" />
                Donate
              </button>
              <button
                onClick={() => onNavigate && onNavigate('contact')}
                className={cn(
                  'hidden lg:inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-sm border transition-all duration-200',
                  isScrolled || currentPage !== 'home'
                    ? 'border-royal-blue-200 text-royal-blue-600 hover:bg-royal-blue-50'
                    : 'border-white/30 text-white hover:bg-white/10'
                )}
              >
                <Mail className="w-4 h-4" />
                Contact
              </button>
              <button
                onClick={() => setIsOpen(!isOpen)}
                className={cn(
                  'lg:hidden p-2.5 rounded-xl transition-all duration-200',
                  isScrolled || currentPage !== 'home'
                    ? 'text-gray-500 hover:text-royal-blue-600 hover:bg-royal-blue-50'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                )}
              >
                {isOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </div>
        </div>
      </nav>

      {/* Mobile Menu */}
      <div
        className={cn(
          'fixed inset-0 z-40 lg:hidden transition-all duration-300',
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        )}
      >
        <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setIsOpen(false)} />
        <div
          className={cn(
            'absolute top-20 left-4 right-4 bg-white rounded-2xl shadow-soft-lg border border-gray-100 p-6 max-h-[calc(100vh-6rem)] overflow-y-auto transition-all duration-300',
            isOpen ? 'translate-y-0' : '-translate-y-4'
          )}
        >
          <div className="flex flex-col gap-1">
            {navLinks.map((link) => {
              if (link.name === 'Sermons') {
                return (
                  <React.Fragment key={link.name}>
                    <a
                      href={link.href}
                      onClick={(e) => handleLinkClick(link, e)}
                      className={cn(
                        'flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 font-medium',
                        currentPage === 'sermons' || currentPage === 'sermon-player'
                          ? 'text-royal-blue-600 bg-royal-blue-50'
                          : 'text-gray-700 hover:text-royal-blue-600 hover:bg-royal-blue-50/50'
                      )}
                    >
                      <link.icon className={cn('w-5 h-5', (currentPage === 'sermons' || currentPage === 'sermon-player') ? 'text-royal-blue-500' : 'text-gray-400')} />
                      {link.name}
                    </a>
                    <a
                      href="/podcast"
                      onClick={(e) => {
                        e.preventDefault();
                        setIsOpen(false);
                        if (onNavigate) onNavigate('podcast');
                      }}
                      className={cn(
                        'flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 font-medium',
                        currentPage === 'podcast'
                          ? 'text-royal-blue-600 bg-royal-blue-50'
                          : 'text-gray-700 hover:text-royal-blue-600 hover:bg-royal-blue-50/50'
                      )}
                    >
                      <Radio className={cn('w-5 h-5', currentPage === 'podcast' ? 'text-royal-blue-500' : 'text-gray-400')} />
                      Podcasts
                    </a>
                  </React.Fragment>
                );
              }
              const active = isLinkActive(link);
              return (
                <a
                  key={link.name}
                  href={link.href}
                  onClick={(e) => handleLinkClick(link, e)}
                  className={cn(
                    'flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 font-medium',
                    active
                      ? 'text-royal-blue-600 bg-royal-blue-50'
                      : 'text-gray-700 hover:text-royal-blue-600 hover:bg-royal-blue-50/50'
                  )}
                >
                  <link.icon className={cn('w-5 h-5', active ? 'text-royal-blue-500' : 'text-gray-400')} />
                  <span>{link.name}</span>
                  {(link as any).isLive && (
                    <span className="ml-auto inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700 uppercase">
                      LIVE
                    </span>
                  )}
                </a>
              );
            })}
            <div className="h-px bg-gray-100 my-2" />

            <button 
              onClick={() => { setIsOpen(false); setIsLovePopupOpen(true); }}
              className="flex items-center gap-3 px-4 py-3 rounded-xl text-gray-700 hover:text-red-600 hover:bg-red-50/30 transition-all duration-200 font-medium w-full text-left"
            >
              <Heart className="w-5 h-5 text-gray-400" />
              Saved / Loved Items
            </button>


            {onAdminClick && (
              <button onClick={() => { setIsOpen(false); onAdminClick(); }} className="flex items-center gap-3 px-4 py-3 rounded-xl text-gray-700 hover:text-royal-blue-600 hover:bg-royal-blue-50 transition-all duration-200 font-medium">
                <Shield className="w-5 h-5 text-gray-400" />
                Admin Portal
              </button>
            )}
            <button 
              onClick={() => { setIsOpen(false); onNavigate && onNavigate('donate'); }}
              className="mt-3 w-full px-5 py-3.5 bg-gradient-to-r from-gold-500 to-gold-600 text-white rounded-xl font-semibold shadow-lg hover:shadow-xl hover:scale-[1.02] transition-all duration-300"
            >
              <div className="flex items-center justify-center gap-2">
                <Gift className="w-4 h-4" />
                Click here to Give
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Navigation (Mobile) */}
      <div className="fixed bottom-0 left-0 right-0 z-40 lg:hidden bg-white/90 backdrop-blur-xl border-t border-gray-200/50 safe-area-bottom">
        <div className="flex items-center justify-around py-2 px-2">
          {[
            { icon: Home, label: 'Home', page: 'home' as Page },
            { icon: Tv, label: 'Sermons', page: 'sermons' as Page },
            { icon: Target, label: 'Counter', page: 'counter' as Page },
            { icon: Library, label: 'Books', page: 'books' as Page },
            { icon: BookOpen, label: 'Blog', page: 'blog' as Page },
          ].map((item, idx) => {
            const active = currentPage === item.page ||
              (item.label === 'Home' && currentPage === 'sermon-player') ||
              (item.label === 'Books' && currentPage === 'book-details') ||
              (item.label === 'Blog' && currentPage === 'blog-details');
            return (
              <button
                key={idx}
                onClick={() => {
                  if (item.page === 'counter') {
                    window.location.href = '/counter/index.html';
                  } else if (onNavigate) {
                    onNavigate(item.page);
                  }
                }}
                className={cn(
                  'flex flex-col items-center gap-1 px-3 py-1.5 rounded-xl transition-all duration-200',
                  active
                    ? 'text-royal-blue-600'
                    : 'text-gray-400 hover:text-gray-600'
                )}
              >
                <item.icon className={cn('w-5 h-5', active && 'drop-shadow-sm')} />
                <span className="text-[10px] font-medium">{item.label}</span>
              </button>
            );
          })}
          {/* Floating Donate */}
          <button
            onClick={() => onNavigate && onNavigate('donate')}
            className="flex flex-col items-center gap-1 px-3 py-1.5 relative cursor-pointer"
          >
            <div className="absolute -top-4 w-10 h-10 rounded-full bg-gradient-to-r from-gold-500 to-gold-600 flex items-center justify-center shadow-lg shadow-gold-500/30 animate-[pulse-glow_2s_ease-in-out_infinite]">
              <Gift className="w-4 h-4 text-white" />
            </div>
            <span className="text-[10px] font-medium text-gray-400 mt-4">Give</span>
          </button>
        </div>
      </div>

      <LovePopup
        isOpen={isLovePopupOpen}
        onClose={() => setIsLovePopupOpen(false)}
        onNavigate={onNavigate}
      />

      <SearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onNavigate={onNavigate}
        onSelectSermon={onSelectSermon}
        onSelectBook={onSelectBook}
        onSelectPost={onSelectPost}
      />
    </>
  );
}
