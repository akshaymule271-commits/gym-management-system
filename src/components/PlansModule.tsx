import { formatCurrency } from '../lib/currency';
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Check, X, Power } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MembershipPlan, UserRole } from '../types/gym';

export function PlansModule({ role }: { role: UserRole }) {
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<MembershipPlan | null>(null);
  const [form, setForm] = useState({ name: '', duration_days: '30', price: '59', benefits: '', description: '' });

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{ items: MembershipPlan[] }>('/api/plans');
      setPlans(data.items);
    } catch (err: any) {
      setError(err.message || 'Unable to load membership plans.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', duration_days: '30', price: '59', benefits: '', description: '' });
    setShowModal(true);
  };

  const openEdit = (p: MembershipPlan) => {
    setEditing(p);
    setForm({
      name: p.name,
      duration_days: String(p.duration_days),
      price: String(p.price),
      benefits: p.benefits,
      description: p.description || '',
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      if (editing) {
        await apiFetch(`/api/plans/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name,
            duration_days: Number(form.duration_days),
            price: Number(form.price),
            benefits: form.benefits,
            description: form.description,
          }),
        });
        setNotice(`Updated plan "${form.name}".`);
      } else {
        await apiFetch('/api/plans', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name,
            duration_days: Number(form.duration_days),
            price: Number(form.price),
            benefits: form.benefits,
            description: form.description,
          }),
        });
        setNotice(`Created plan "${form.name}".`);
      }
      setShowModal(false);
      loadPlans();
    } catch (err: any) {
      setError(err.message || 'Failed to save plan.');
    }
  };

  const handleDelete = async (p: MembershipPlan) => {
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/plans/${p.id}`, { method: 'DELETE' });
      setNotice(`Removed plan "${p.name}".`);
      loadPlans();
    } catch (err: any) {
      setError(err.message || 'Failed to delete plan.');
    }
  };

  const togglePlan = async (p: MembershipPlan) => {
    setError('');
    try {
      await apiFetch(`/api/plans/${p.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: p.is_active ? 0 : 1 }) });
      setNotice(`${p.name} plan ${p.is_active ? 'deactivated' : 'activated'}.`);
      loadPlans();
    } catch (err: any) {
      setError(err.message || 'Unable to update plan status.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Membership Plans</h2>
          <p className="text-sm text-slate-500">
            Structured tiers with automatic start/end date calculation and renewal reminders
          </p>
        </div>
        {role === 'admin' && (
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Create Plan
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

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">Loading plans...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {plans.map((p) => {
            const benefitList = p.benefits
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            return (
              <div
                key={p.id}
                className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-display text-lg font-bold text-slate-900">{p.name}</h3>
                      <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        {p.duration_days} days · {p.active_subscribers} active
                      </div>
                      <div className={`mt-1 text-xs font-medium ${p.is_active ? 'text-emerald-700' : 'text-slate-500'}`}>{p.is_active ? 'Available' : 'Inactive'}</div>
                    </div>
                    {role === 'admin' && (
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => togglePlan(p)} className="rounded p-1 text-slate-500 hover:bg-slate-100" title={p.is_active ? 'Deactivate plan' : 'Activate plan'} aria-label={p.is_active ? `Deactivate ${p.name}` : `Activate ${p.name}`}>
                          <Power className={`h-3.5 w-3.5 ${p.is_active ? 'text-emerald-700' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(p)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          title="Edit Plan"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(p)}
                          className="rounded p-1 text-red-600 hover:bg-red-50"
                          title="Delete Plan"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex items-baseline gap-1 border-b border-slate-100 pb-4">
                    <span className="font-mono-tabular text-3xl font-bold text-slate-900">
                      {formatCurrency(p.price)}
                    </span>
                    <span className="text-xs text-slate-500">/ {p.duration_days} days</span>
                  </div>
                  {p.description && <p className="mt-3 text-xs text-slate-600">{p.description}</p>}

                  <ul className="mt-4 space-y-2 text-xs text-slate-700">
                    {benefitList.map((b, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <Check className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-600" />
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? 'Edit Membership Plan' : 'New Membership Plan'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-4 p-4 sm:p-6">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Plan Name</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Quarterly"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Duration (Days)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.duration_days}
                    onChange={(e) => setForm({ ...form, duration_days: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Price (&#8377;)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={form.price}
                    onChange={(e) => setForm({ ...form, price: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Who this plan is for and what's included" className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Benefits (comma-separated)
                </label>
                <textarea
                  rows={3}
                  required
                  value={form.benefits}
                  onChange={(e) => setForm({ ...form, benefits: e.target.value })}
                  placeholder="Full gym floor access, 2 trainer check-ins, Custom workout split"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  {editing ? 'Save Changes' : 'Create Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
