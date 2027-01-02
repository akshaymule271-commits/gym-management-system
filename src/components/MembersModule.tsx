import { formatCurrency } from '../lib/currency';
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Search, Pencil, Trash2, RefreshCw, UserCheck, X, QrCode } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MemberRecord, MembershipPlan, TrainerRecord, UserRole } from '../types/gym';
import { StatusText } from './StatusText';

export function MembersModule({ role }: { role: UserRole }) {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [trainers, setTrainers] = useState<TrainerRecord[]>([]);
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Query state
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('id');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // Modals
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberRecord | null>(null);
  const [renewMember, setRenewMember] = useState<MemberRecord | null>(null);
  const [assignTrainerMember, setAssignTrainerMember] = useState<MemberRecord | null>(null);
  const [memberQr, setMemberQr] = useState<{ member_code: string; full_name: string; image: string } | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [renewPaymentMethod, setRenewPaymentMethod] = useState<'Cash' | 'UPI' | 'Card'>('Cash');
  const [renewTransactionId, setRenewTransactionId] = useState('');
  const [selectedTrainerId, setSelectedTrainerId] = useState<string>('');

  // Form fields
  const [formData, setFormData] = useState({
    full_name: '',
    email: '',
    phone: '',
    password: '',
    age: '26',
    gender: 'Female' as 'Male' | 'Female' | 'Other',
    address: '',
    joining_date: new Date().toISOString().slice(0, 10),
    trainer_id: '',
    plan_id: '',
    membership_status: 'Pending' as 'Active' | 'Expired' | 'Pending',
  });

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '8',
        sortBy,
        sortDir,
      });
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);

      const data = await apiFetch<{
        items: MemberRecord[];
        total: number;
        totalPages: number;
      }>(`/api/members?${params.toString()}`);
      setMembers(data.items);
      setTotal(data.total);
      setTotalPages(data.totalPages);
    } catch (err: any) {
      setError(err.message || 'Unable to load members.');
    } finally {
      setLoading(false);
    }
  }, [page, q, statusFilter, sortBy, sortDir]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    apiFetch<{ items: TrainerRecord[] }>('/api/trainers')
      .then((d) => setTrainers(d.items))
      .catch(() => {});
    apiFetch<{ items: MembershipPlan[] }>('/api/plans')
      .then((d) => setPlans(d.items))
      .catch(() => {});
  }, []);

  const openAddModal = () => {
    setEditingMember(null);
    setFormData({
      full_name: '',
      email: '',
      phone: '',
      password: '',
      age: '26',
      gender: 'Female',
      address: '',
      joining_date: new Date().toISOString().slice(0, 10),
      trainer_id: '',
      plan_id: '',
      membership_status: 'Pending',
    });
    setShowFormModal(true);
  };

  const openEditModal = (m: MemberRecord) => {
    setEditingMember(m);
    setFormData({
      full_name: m.full_name,
      email: m.email,
      phone: m.phone,
      password: '',
      age: String(m.age),
      gender: m.gender,
      address: m.address,
      joining_date: m.joining_date,
      trainer_id: m.trainer_id ? String(m.trainer_id) : '',
      plan_id: m.plan_id ? String(m.plan_id) : '',
      membership_status: m.membership_status === 'Expiring Soon' ? 'Active' : m.membership_status === 'Pending Renewal' ? 'Pending' : m.membership_status,
    });
    setShowFormModal(true);
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      if (editingMember) {
        await apiFetch(`/api/members/${editingMember.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            full_name: formData.full_name,
            email: formData.email,
            phone: formData.phone,
            age: Number(formData.age),
            gender: formData.gender,
            address: formData.address,
            joining_date: formData.joining_date,
            trainer_id: formData.trainer_id ? Number(formData.trainer_id) : null,
            membership_status: formData.membership_status,
          }),
        });
        setNotice(`Updated member record for ${formData.full_name}.`);
      } else {
        await apiFetch('/api/members', {
          method: 'POST',
          body: JSON.stringify({
            ...formData,
            age: Number(formData.age),
            trainer_id: formData.trainer_id ? Number(formData.trainer_id) : null,
            plan_id: formData.plan_id ? Number(formData.plan_id) : null,
          }),
        });
        setNotice(`Added ${formData.full_name} to the member directory.`);
      }
      setShowFormModal(false);
      loadMembers();
    } catch (err: any) {
      setError(err.message || 'Unable to save member.');
    }
  };

  const handleDelete = async (m: MemberRecord) => {
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/members/${m.id}`, { method: 'DELETE' });
      setNotice(`Removed member ${m.full_name}.`);
      loadMembers();
    } catch (err: any) {
      setError(err.message || 'Unable to delete member.');
    }
  };

  const handleRenewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewMember) return;
    setError('');
    try {
      const res = await apiFetch<{ end_date: string }>(`/api/members/${renewMember.id}/renew`, {
        method: 'POST',
        body: JSON.stringify({ plan_id: Number(selectedPlanId), payment_method: renewPaymentMethod, transaction_id: renewTransactionId }),
      });
      setNotice(`Membership for ${renewMember.full_name} renewed through ${res.end_date}. Payment is pending confirmation.`);
      setRenewTransactionId('');
      setRenewMember(null);
      loadMembers();
    } catch (err: any) {
      setError(err.message || 'Renewal failed.');
    }
  };

  const handleAssignTrainerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTrainerMember) return;
    setError('');
    try {
      await apiFetch(`/api/members/${assignTrainerMember.id}/assign-trainer`, {
        method: 'POST',
        body: JSON.stringify({ trainer_id: selectedTrainerId ? Number(selectedTrainerId) : null }),
      });
      setNotice(`Trainer assignment updated for ${assignTrainerMember.full_name}.`);
      setAssignTrainerMember(null);
      loadMembers();
    } catch (err: any) {
      setError(err.message || 'Trainer assignment failed.');
    }
  };

  const showMemberQr = async (member: MemberRecord) => {
    setError('');
    try {
      const result = await apiFetch<{ member_code: string; full_name: string; qr_token: string }>(`/api/members/${member.id}/qr`);
      const qr = await import('qrcode');
      const image = await qr.toDataURL(result.qr_token, { width: 300, margin: 2, errorCorrectionLevel: 'M' });
      setMemberQr({ member_code: result.member_code, full_name: result.full_name, image });
    } catch (err: any) { setError(err.message || 'Unable to load member QR pass.'); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">
            {role === 'trainer' ? 'Assigned Members' : 'Member Directory'}
          </h2>
          <p className="text-sm text-slate-500">
            {total} total records · Search, filter by status, or manage membership plans
          </p>
        </div>
        {role === 'admin' && (
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Add Member
          </button>
        )}
      </div>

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

      {/* Search, Filter & Sort Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name, email, phone, or member ID..."
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-slate-900 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {['', 'Active', 'Expiring Soon', 'Expired', 'Pending Renewal'].map((st) => (
              <button
                key={st || 'All'}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st || 'All'}
              </button>
            ))}
          </div>

          <select
            aria-label="Sort members"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col);
              setSortDir(dir as 'asc' | 'desc');
            }}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
          >
            <option value="id:desc">Sort: Newest First</option>
            <option value="name:asc">Sort: Name (A–Z)</option>
            <option value="joining_date:desc">Sort: Joining Date</option>
            <option value="membership_end_date:asc">Sort: Expiry Soonest</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Member</th>
              <th className="px-4 py-3">Contact</th>
              <th className="px-4 py-3">Plan & Expiry</th>
              <th className="px-4 py-3">Trainer</th>
              <th className="px-4 py-3">Status</th>
              {role === 'admin' && <th className="px-4 py-3 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                  Loading member records...
                </td>
              </tr>
            ) : members.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                  No members match the current filters.
                </td>
              </tr>
            ) : (
              members.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/75 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{m.full_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {m.member_code} · {m.age}y · {m.gender}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-slate-800">{m.email}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{m.phone || '—'}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{m.plan_name || 'No Plan'}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {m.membership_start_date ? `Started ${m.membership_start_date}` : `Joined ${m.joining_date}`}
                    </div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {m.membership_end_date ? `Expires ${m.membership_end_date}` : 'No expiry date'}
                    </div>
                    <div className="text-[11px] text-slate-500">Payment: {m.payment_status || 'Unpaid'} · Renewed: {m.last_renewal_date || 'Never'}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{m.trainer_name || 'Unassigned'}</td>
                  <td className="px-4 py-3">
                    <StatusText status={m.membership_status} />
                  </td>
                  {role === 'admin' && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button type="button" title="View member QR code" onClick={() => void showMemberQr(m)} className="rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"><QrCode className="h-4 w-4" /></button>
                        <button
                          type="button"
                          title="Assign Trainer"
                          onClick={() => {
                            setAssignTrainerMember(m);
                            setSelectedTrainerId(m.trainer_id ? String(m.trainer_id) : '');
                          }}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        >
                          <UserCheck className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="Assign / Renew Plan"
                          onClick={() => {
                            setRenewMember(m);
                            setSelectedPlanId(
                              m.plan_id ? String(m.plan_id) : plans[0] ? String(plans[0].id) : ''
                            );
                            setRenewPaymentMethod('Cash');
                            setRenewTransactionId('');
                          }}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        >
                          <RefreshCw className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="Edit Member"
                          onClick={() => openEditModal(m)}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="Delete Member"
                          onClick={() => handleDelete(m)}
                          className="rounded p-1.5 text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-600">
          <span className="tabular-nums">
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40 hover:bg-slate-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40 hover:bg-slate-50"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Add/Edit Member Modal */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingMember ? 'Update Member Record' : 'Register New Member'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveMember} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={formData.full_name}
                    onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Age</label>
                  <input
                    type="number"
                    min={14}
                    max={100}
                    required
                    value={formData.age}
                    onChange={(e) => setFormData({ ...formData, age: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={formData.gender}
                    onChange={(e) => setFormData({ ...formData, gender: e.target.value as any })}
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
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Joining Date</label>
                  <input
                    type="date"
                    required
                    value={formData.joining_date}
                    onChange={(e) => setFormData({ ...formData, joining_date: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assign Trainer</label>
                  <select
                    value={formData.trainer_id}
                    onChange={(e) => setFormData({ ...formData, trainer_id: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">Unassigned</option>
                    {trainers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name} ({t.specialization})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!editingMember ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Initial Plan (Optional)
                    </label>
                    <select
                      value={formData.plan_id}
                      onChange={(e) => setFormData({ ...formData, plan_id: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                    >
                      <option value="">Pending / No Plan</option>
                      {plans.filter((p) => p.is_active).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({formatCurrency(p.price)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Initial Password
                    </label>
                    <input
                      type="password"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      placeholder="Default: Member@123"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Membership Status
                  </label>
                  <select
                    value={formData.membership_status}
                    onChange={(e) =>
                      setFormData({ ...formData, membership_status: e.target.value as any })
                    }
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="Active">Active</option>
                    <option value="Pending">Pending</option>
                    <option value="Expired">Expired</option>
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  {editingMember ? 'Save Changes' : 'Add Member'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Renew / Assign Plan Modal */}
      {renewMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                Assign or Renew Membership
              </h3>
              <button
                type="button"
                onClick={() => setRenewMember(null)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRenewSubmit} className="space-y-4 p-4 sm:p-6">
              <div className="text-sm text-slate-700">
                Member: <span className="font-semibold text-slate-900">{renewMember.full_name}</span>{' '}
                ({renewMember.member_code})
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Select Membership Plan
                </label>
                <select
                  required
                  value={selectedPlanId}
                  onChange={(e) => setSelectedPlanId(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                >
                  {plans.filter((p) => p.is_active).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {p.duration_days} days ({formatCurrency(p.price)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label><select value={renewPaymentMethod} onChange={(e) => setRenewPaymentMethod(e.target.value as 'Cash' | 'UPI' | 'Card')} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"><option>Cash</option><option>UPI</option><option>Card</option></select></div>
                <div><label className="block text-xs font-medium text-slate-700 mb-1">Payment Reference</label><input required value={renewTransactionId} onChange={(e) => setRenewTransactionId(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRenewMember(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Activate / Renew Plan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Trainer Modal */}
      {assignTrainerMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Assign Personal Trainer</h3>
              <button
                type="button"
                onClick={() => setAssignTrainerMember(null)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAssignTrainerSubmit} className="space-y-4 p-4 sm:p-6">
              <div className="text-sm text-slate-700">
                Assigning coach for{' '}
                <span className="font-semibold text-slate-900">{assignTrainerMember.full_name}</span>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Trainer</label>
                <select
                  value={selectedTrainerId}
                  onChange={(e) => setSelectedTrainerId(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                >
                  <option value="">Unassigned</option>
                  {trainers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name} — {t.specialization}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAssignTrainerMember(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Save Assignment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {memberQr && <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4"><div className="w-full max-w-sm rounded-lg bg-white p-6 text-center shadow-xl"><div className="flex justify-end"><button type="button" onClick={() => setMemberQr(null)} aria-label="Close QR code" className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button></div><h3 className="font-semibold text-slate-900">{memberQr.full_name}</h3><p className="text-xs text-slate-500">{memberQr.member_code}</p><img src={memberQr.image} alt={`QR code for ${memberQr.member_code}`} className="mx-auto mt-4 h-60 w-60" /><a href={memberQr.image} download={`ironpeak-${memberQr.member_code}-qr.png`} className="mt-4 inline-flex rounded-md bg-slate-900 px-4 py-2 text-sm text-white">Download QR code</a></div></div>}
    </div>
  );
}
