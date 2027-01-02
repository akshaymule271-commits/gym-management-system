import { formatCurrency } from '../lib/currency';
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { TrainerRecord } from '../types/gym';

export function TrainersModule() {
  const [trainers, setTrainers] = useState<TrainerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<TrainerRecord | null>(null);

  const [form, setForm] = useState({
    full_name: '',
    email: '',
    phone: '',
    password: '',
    specialization: '',
    experience_years: '4',
    salary: '5000',
    bio: '',
  });

  const loadTrainers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{ items: TrainerRecord[] }>('/api/trainers');
      setTrainers(data.items);
    } catch (err: any) {
      setError(err.message || 'Unable to load trainers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTrainers();
  }, [loadTrainers]);

  const openAdd = () => {
    setEditing(null);
    setForm({
      full_name: '',
      email: '',
      phone: '',
      password: '',
      specialization: '',
      experience_years: '4',
      salary: '5000',
      bio: '',
    });
    setShowModal(true);
  };

  const openEdit = (t: TrainerRecord) => {
    setEditing(t);
    setForm({
      full_name: t.full_name,
      email: t.email,
      phone: t.phone,
      password: '',
      specialization: t.specialization,
      experience_years: String(t.experience_years),
      salary: String(t.salary),
      bio: t.bio,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      if (editing) {
        await apiFetch(`/api/trainers/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            full_name: form.full_name,
            email: form.email,
            phone: form.phone,
            specialization: form.specialization,
            experience_years: Number(form.experience_years),
            salary: Number(form.salary),
            bio: form.bio,
          }),
        });
        setNotice(`Updated trainer profile for ${form.full_name}.`);
      } else {
        await apiFetch('/api/trainers', {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            experience_years: Number(form.experience_years),
            salary: Number(form.salary),
          }),
        });
        setNotice(`Added trainer ${form.full_name}.`);
      }
      setShowModal(false);
      loadTrainers();
    } catch (err: any) {
      setError(err.message || 'Unable to save trainer.');
    }
  };

  const handleDelete = async (t: TrainerRecord) => {
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/trainers/${t.id}`, { method: 'DELETE' });
      setNotice(`Removed trainer ${t.full_name}.`);
      loadTrainers();
    } catch (err: any) {
      setError(err.message || 'Unable to delete trainer.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Trainer Roster</h2>
          <p className="text-sm text-slate-500">
            Manage coaching staff, specializations, compensation, and assigned member load
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Add Trainer
        </button>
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

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Trainer</th>
              <th className="px-4 py-3">Contact</th>
              <th className="px-4 py-3">Specialization</th>
              <th className="px-4 py-3 text-right">Experience</th>
              <th className="px-4 py-3 text-right">Monthly Salary</th>
              <th className="px-4 py-3 text-right">Assigned Members</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  Loading trainers...
                </td>
              </tr>
            ) : trainers.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  No trainers registered yet.
                </td>
              </tr>
            ) : (
              trainers.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50/75">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{t.full_name}</div>
                    {t.bio && <div className="text-xs text-slate-500 max-w-xs truncate">{t.bio}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-slate-800">{t.email}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{t.phone || '—'}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{t.specialization}</td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {t.experience_years} yrs
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-900 font-medium">
                    {formatCurrency(t.salary)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {t.assigned_count}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(t)}
                        className="rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        title="Edit Trainer"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(t)}
                        className="rounded p-1.5 text-red-600 hover:bg-red-50"
                        title="Delete Trainer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? 'Update Trainer' : 'Add New Trainer'}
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={form.full_name}
                    onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Specialization</label>
                  <input
                    type="text"
                    required
                    value={form.specialization}
                    onChange={(e) => setForm({ ...form, specialization: e.target.value })}
                    placeholder="e.g. Strength & Conditioning"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Experience (Years)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={form.experience_years}
                    onChange={(e) => setForm({ ...form, experience_years: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Monthly Salary (&#8377;)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={form.salary}
                    onChange={(e) => setForm({ ...form, salary: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Initial Password</label>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder="Default: Trainer@123"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Coaching Bio</label>
                <textarea
                  rows={2}
                  value={form.bio}
                  onChange={(e) => setForm({ ...form, bio: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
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
                  {editing ? 'Save Changes' : 'Add Trainer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
