import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AuthUser, NotificationItem } from '../types/gym';

export function NotificationsModule({ onUnreadChange }: { onUnreadChange?: (count: number) => void }) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{ items: NotificationItem[]; unreadCount: number }>('/api/notifications');
      setItems(data.items);
      onUnreadChange?.(data.unreadCount);
    } catch (err: any) {
      setError(err.message || 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [onUnreadChange]);

  useEffect(() => {
    load();
  }, [load]);

  const markRead = async (id: number) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    load();
  };

  const markAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'PATCH' });
    load();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Notifications</h2>
          <p className="text-sm text-slate-500">
            Membership expiry alerts, payment confirmations, and workout or diet updates
          </p>
        </div>
        <button
          type="button"
          onClick={markAllRead}
          className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          <CheckCheck className="h-4 w-4" />
          Mark All Read
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading notifications...</div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <Bell className="mx-auto mb-2 h-6 w-6 text-slate-300" />
            No notifications yet.
          </div>
        ) : (
          items.map((n) => (
            <div
              key={n.id}
              className={`flex items-start justify-between gap-4 p-4 ${
                n.is_read ? 'bg-white' : 'bg-slate-50/90'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="capitalize font-medium text-slate-700">{n.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">{n.created_at.slice(0, 16).replace('T', ' ')}</span>
                  {!n.is_read && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-blue-700">Unread</span>
                    </>
                  )}
                </div>
                <div className="font-medium text-sm text-slate-900">{n.title}</div>
                <div className="text-sm text-slate-600">{n.message}</div>
              </div>
              {!n.is_read && (
                <button
                  type="button"
                  onClick={() => markRead(n.id)}
                  className="shrink-0 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Mark Read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function MemberQrPass() {
  const [pass, setPass] = useState<{ member_code: string; qr_token: string; image: string; plan_name: string | null; membership_start_date: string | null; membership_end_date: string | null; membership_status: string; payment_status: string; last_renewal_date: string | null } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    apiFetch<Omit<NonNullable<typeof pass>, 'image'> & { member_code: string; qr_token: string }>('/api/members/me/qr')
      .then(async (result) => {
        const qr = await import('qrcode');
        const image = await qr.toDataURL(result.qr_token, { width: 240, margin: 2, errorCorrectionLevel: 'M' });
        if (mounted) setPass({ ...result, image });
      })
      .catch((err) => { if (mounted) setError(err.message || 'Unable to load member QR pass.'); });
    return () => { mounted = false; };
  }, []);
  return <section className="flex flex-col items-center gap-4 rounded-lg border border-blue-200 bg-gradient-to-br from-blue-50 to-white p-6 text-center sm:flex-row sm:text-left">
    <div className="shrink-0 rounded-lg border border-slate-200 bg-white p-2 shadow-sm">{pass ? <img src={pass.image} alt={`Secure gym access QR pass for ${pass.member_code}`} className="h-40 w-40" /> : <div className="grid h-40 w-40 place-items-center text-xs text-slate-500">{error || 'Loading QR pass…'}</div>}</div>
    <div className="min-w-0 flex-1"><h3 className="text-base font-semibold text-slate-900">Your Gym Access Pass</h3><p className="mt-1 text-sm text-slate-600">Show this QR code to staff to record your check-in or check-out.</p>{pass && <><p className="mt-3 font-mono-tabular text-sm font-semibold text-slate-800">Member ID: {pass.member_code}</p><dl className="mt-3 grid grid-cols-2 gap-x-5 gap-y-2 text-xs"><div><dt className="text-slate-500">Plan</dt><dd className="font-medium text-slate-800">{pass.plan_name || 'No plan assigned'}</dd></div><div><dt className="text-slate-500">Membership status</dt><dd className="font-medium text-slate-800">{pass.membership_status}</dd></div><div><dt className="text-slate-500">Start date</dt><dd className="font-medium text-slate-800">{pass.membership_start_date || '—'}</dd></div><div><dt className="text-slate-500">Expiry date</dt><dd className="font-medium text-slate-800">{pass.membership_end_date || '—'}</dd></div><div><dt className="text-slate-500">Payment status</dt><dd className="font-medium text-slate-800">{pass.payment_status}</dd></div><div><dt className="text-slate-500">Last renewal</dt><dd className="font-medium text-slate-800">{pass.last_renewal_date || 'Never'}</dd></div></dl><a href={pass.image} download={`ironpeak-${pass.member_code}-qr.png`} className="mt-4 inline-flex rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white">Download QR code</a></>}{error && <p className="mt-2 text-xs text-red-700">{error}</p>}</div>
  </section>;
}

export function ProfileSettingsModule({
  user,
  onUserUpdated,
}: {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
}) {
  const [fullName, setFullName] = useState(user.full_name);
  const [phone, setPhone] = useState(user.phone);
  const [age, setAge] = useState('26');
  const [gender, setGender] = useState<'Male' | 'Female' | 'Other'>('Female');
  const [address, setAddress] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [bio, setBio] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (user.role === 'member') {
      apiFetch<{ member: any }>('/api/dashboard/member')
        .then((d) => {
          if (d.member) {
            setAge(String(d.member.age || 26));
            setGender(d.member.gender || 'Other');
            setAddress(d.member.address || '');
          }
        })
        .catch(() => {});
    } else if (user.role === 'trainer') {
      apiFetch<{ trainer: any }>('/api/dashboard/trainer')
        .then((d) => {
          if (d.trainer) {
            setSpecialization(d.trainer.specialization || '');
            setBio(d.trainer.bio || '');
          }
        })
        .catch(() => {});
    }
  }, [user.role]);

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setSavingProfile(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: fullName,
          phone,
          age: Number(age),
          gender,
          address,
          specialization,
          bio,
        }),
      });
      onUserUpdated(res.user);
      setNotice('Profile information updated successfully.');
    } catch (err: any) {
      setError(err.message || 'Failed to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setSavingPassword(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setNotice(res.message);
    } catch (err: any) {
      setError(err.message || 'Password change failed.');
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h2 className="font-display text-xl font-bold text-slate-900">Profile & Security</h2>
        <p className="text-sm text-slate-500">
          Update your contact information, role profile, and account password
        </p>
      </div>

      {user.role === 'member' && <MemberQrPass />}

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">Personal Details</h3>
        <form onSubmit={handleProfileSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
              <input
                type="text"
                disabled
                value={user.email}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <input
                type="text"
                disabled
                value={user.role.charAt(0).toUpperCase() + user.role.slice(1)}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500"
              />
            </div>
          </div>

          {user.role === 'member' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Age</label>
                  <input
                    type="number"
                    min={14}
                    max={100}
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value as any)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
            </>
          )}

          {user.role === 'trainer' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Specialization</label>
                <input
                  type="text"
                  value={specialization}
                  onChange={(e) => setSpecialization(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Coaching Bio</label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingProfile}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {savingProfile ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </form>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">Change Password</h3>
        <form onSubmit={handlePasswordSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPassword}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              {savingPassword ? 'Updating...' : 'Update Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
