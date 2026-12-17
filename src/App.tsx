import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  UserCog,
  CreditCard,
  Award,
  Dumbbell,
  Utensils,
  CalendarCheck,
  TrendingUp,
  Bell,
  Settings,
  QrCode,
  FileSpreadsheet,
  Waves,
  CalendarClock,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken } from './lib/api';
import type { AuthUser } from './types/gym';
import { AuthView } from './components/AuthView';
import { AdminDashboard, TrainerDashboard, MemberDashboard } from './components/Dashboards';
import { MembersModule } from './components/MembersModule';
import { TrainersModule } from './components/TrainersModule';
import { PlansModule } from './components/PlansModule';
import { PaymentsModule } from './components/PaymentsModule';
import { WorkoutsModule } from './components/WorkoutsModule';
import { DietsModule } from './components/DietsModule';
import { AttendanceModule } from './components/AttendanceModule';
import { SteamBathModule } from './components/SteamBathModule';
import { MemberQrPass } from './components/NotificationsAndProfile';
import { ProgressModule } from './components/ProgressModule';
import { NotificationsModule, ProfileSettingsModule } from './components/NotificationsAndProfile';

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

function getNavItems(role: AuthUser['role']): NavItem[] {
  if (role === 'admin') {
    return [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'members', label: 'Members', icon: Users },
      { id: 'trainers', label: 'Trainers', icon: UserCog },
      { id: 'plans', label: 'Membership Plans', icon: Award },
      { id: 'payments', label: 'Payments', icon: CreditCard },
      { id: 'attendance', label: 'Attendance Management', icon: CalendarCheck },
      { id: 'attendance-scanner', label: 'QR Scanner', icon: QrCode },
      { id: 'attendance-reports', label: 'Attendance Reports', icon: FileSpreadsheet },
      { id: 'steam-appointments', label: 'Steam Bath Appointments', icon: Waves },
      { id: 'steam-slots', label: 'Steam Bath Slot Management', icon: CalendarClock },
      { id: 'workouts', label: 'Workout Plans', icon: Dumbbell },
      { id: 'diets', label: 'Diet Plans', icon: Utensils },
      { id: 'progress', label: 'Fitness Progress', icon: TrendingUp },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'profile', label: 'Profile & Security', icon: Settings },
    ];
  }
  if (role === 'trainer') {
    return [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'members', label: 'Assigned Members', icon: Users },
      { id: 'workouts', label: 'Workout Plans', icon: Dumbbell },
      { id: 'diets', label: 'Diet Plans', icon: Utensils },
      { id: 'attendance', label: 'Attendance', icon: CalendarCheck },
      { id: 'attendance-scanner', label: 'QR Scanner', icon: QrCode },
      { id: 'progress', label: 'Fitness Progress', icon: TrendingUp },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'profile', label: 'Profile & Security', icon: Settings },
    ];
  }
  return [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'workouts', label: 'My Workouts', icon: Dumbbell },
    { id: 'diets', label: 'My Diet Plan', icon: Utensils },
    { id: 'attendance', label: 'My Attendance', icon: CalendarCheck },
    { id: 'my-qr-code', label: 'My QR Code', icon: QrCode },
    { id: 'steam-appointments', label: 'Steam Bath Appointment', icon: Waves },
    { id: 'my-appointments', label: 'My Appointments', icon: CalendarClock },
    { id: 'progress', label: 'Fitness Progress', icon: TrendingUp },
    { id: 'plans', label: 'Membership Plans', icon: Award },
    { id: 'payments', label: 'Payments & Receipts', icon: CreditCard },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'profile', label: 'Profile & Security', icon: Settings },
  ];
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [restoringSession, setRestoringSession] = useState(true);

  // Restore the session from the persisted token on first load so refreshing
  // the page no longer signs the user out.
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ user: AuthUser }>('/api/auth/me')
      .then((res) => {
        if (!cancelled) setUser(res.user);
      })
      .catch(() => {
        // No valid session; AuthView will be shown.
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // apiFetch clears the stored token and emits this event when the server
  // rejects it (expired/revoked session), so the UI returns to the login form.
  useEffect(() => {
    const onAuthExpired = () => {
      setUser(null);
      setActiveTab('dashboard');
      setUnreadCount(0);
    };
    window.addEventListener('ironpeak:auth-expired', onAuthExpired);
    return () => window.removeEventListener('ironpeak:auth-expired', onAuthExpired);
  }, []);

  const refreshUnreadCount = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ unreadCount: number }>('/api/notifications');
      setUnreadCount(res.unreadCount);
    } catch {
      // silent fallback
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      refreshUnreadCount();
    }
  }, [user, activeTab, refreshUnreadCount]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // proceed with client reset
    }
    setAuthToken(null);
    setUser(null);
    setActiveTab('dashboard');
    setUnreadCount(0);
  };

  if (restoringSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading your workspace...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        onAuthenticated={(authUser) => {
          setUser(authUser);
          setActiveTab('dashboard');
        }}
      />
    );
  }

  const navItems = getNavItems(user.role);
  const currentNav = navItems.find((n) => n.id === activeTab) || navItems[0];

  const roleLabel =
    user.role === 'admin' ? 'Admin' : user.role === 'trainer' ? 'Trainer' : 'Member';

  const initials = user.full_name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        if (user.role === 'admin') return <AdminDashboard onNavigate={setActiveTab} />;
        if (user.role === 'trainer') return <TrainerDashboard onNavigate={setActiveTab} />;
        return <MemberDashboard onNavigate={setActiveTab} />;
      case 'members':
        return <MembersModule role={user.role} />;
      case 'trainers':
        return user.role === 'admin' ? <TrainersModule /> : null;
      case 'plans':
        return <PlansModule role={user.role} />;
      case 'payments':
        return <PaymentsModule role={user.role} />;
      case 'workouts':
        return <WorkoutsModule role={user.role} />;
      case 'diets':
        return <DietsModule role={user.role} />;
      case 'attendance':
        return <AttendanceModule role={user.role} />;
      case 'attendance-scanner':
        return <AttendanceModule role={user.role} view="scanner" />;
      case 'attendance-reports':
        return <AttendanceModule role={user.role} view="reports" />;
      case 'my-qr-code':
        return user.role === 'member' ? <MemberQrPass /> : null;
      case 'steam-appointments':
        return user.role !== 'trainer' ? <SteamBathModule role={user.role} /> : null;
      case 'my-appointments':
        return user.role === 'member' ? <SteamBathModule role={user.role} /> : null;
      case 'steam-slots':
        return user.role === 'admin' ? <SteamBathModule role={user.role} mode="slots" /> : null;
      case 'progress':
        return <ProgressModule role={user.role} />;
      case 'notifications':
        return <NotificationsModule onUnreadChange={setUnreadCount} />;
      case 'profile':
        return <ProfileSettingsModule user={user} onUserUpdated={setUser} />;
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-900 text-slate-100 no-print">
        <div className="flex h-16 items-center gap-3 px-6 border-b border-slate-800">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-white text-slate-900">
            <Dumbbell className="h-4 w-4" />
          </div>
          <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
            IronPeak
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'notifications' && unreadCount > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold text-amber-300">
                    {unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-4">
          <div className="flex items-center gap-3">
            {user.avatar_url ? (
              <img
                src={user.avatar_url}
                alt={user.full_name}
                referrerPolicy="no-referrer"
                className="h-9 w-9 rounded-full object-cover bg-slate-800 shrink-0"
              />
            ) : (
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold text-white shrink-0">
                {initials}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-white">{user.full_name}</div>
              <div className="truncate text-xs text-slate-400">{roleLabel}</div>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden no-print">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative flex w-64 max-w-[80vw] h-full flex-col bg-slate-900 text-slate-100">
            <div className="flex h-16 items-center justify-between px-5 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <Dumbbell className="h-5 w-5 text-white" />
                <span className="font-display text-lg font-bold text-white">IronPeak</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded p-1 text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium ${
                      active
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {item.id === 'notifications' && unreadCount > 0 && (
                      <span className="font-mono-tabular text-xs font-semibold text-amber-300">
                        {unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 truncate">
              <span className="font-medium text-slate-900">{roleLabel} Portal</span>
              <span aria-hidden="true">/</span>
              <span className="truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              aria-label="Notifications"
              className="relative inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Bell className="h-3.5 w-3.5" />
              <span className="tabular-nums">{unreadCount}</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {renderContent()}
        </main>
      </div>
    </div>
  );
}
