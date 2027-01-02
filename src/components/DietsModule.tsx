import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { DietPlan, MemberRecord, UserRole } from '../types/gym';

const MEAL_CATEGORIES: Array<'Breakfast' | 'Lunch' | 'Dinner' | 'Snacks'> = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Snacks',
];

export function DietsModule({ role }: { role: UserRole }) {
  const [diets, setDiets] = useState<DietPlan[]>([]);
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<DietPlan | null>(null);
  const [form, setForm] = useState({
    member_id: '',
    meal_category: 'Breakfast' as 'Breakfast' | 'Lunch' | 'Dinner' | 'Snacks',
    meal_name: '',
    food_items: '',
    quantity: '',
    calories: '450',
    protein_grams: '35',
    notes: '',
  });

  const canEdit = role === 'trainer' || role === 'admin';

  const loadDiets = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = selectedMemberId ? `?memberId=${selectedMemberId}` : '';
      const data = await apiFetch<{ items: DietPlan[] }>(`/api/diets${qs}`);
      setDiets(data.items);
    } catch (err: any) {
      setError(err.message || 'Unable to load diet plans.');
    } finally {
      setLoading(false);
    }
  }, [selectedMemberId]);

  useEffect(() => {
    loadDiets();
  }, [loadDiets]);

  useEffect(() => {
    if (canEdit) {
      apiFetch<{ items: MemberRecord[] }>('/api/members?pageSize=50')
        .then((d) => {
          setMembers(d.items);
          if (d.items[0]) setForm((f) => ({ ...f, member_id: String(d.items[0].id) }));
        })
        .catch(() => {});
    }
  }, [canEdit]);

  const openAdd = () => {
    setEditing(null);
    setForm((f) => ({
      ...f,
      meal_category: 'Breakfast',
      meal_name: '',
      food_items: '',
      quantity: '',
      calories: '450',
      protein_grams: '35',
      notes: '',
    }));
    setShowModal(true);
  };

  const openEdit = (d: DietPlan) => {
    setEditing(d);
    setForm({
      member_id: String(d.member_id),
      meal_category: d.meal_category,
      meal_name: d.meal_name,
      food_items: d.food_items,
      quantity: d.quantity,
      calories: String(d.calories),
      protein_grams: String(d.protein_grams),
      notes: d.notes,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      if (editing) {
        await apiFetch(`/api/diets/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            meal_category: form.meal_category,
            meal_name: form.meal_name,
            food_items: form.food_items,
            quantity: form.quantity,
            calories: Number(form.calories),
            protein_grams: Number(form.protein_grams),
            notes: form.notes,
          }),
        });
        setNotice(`Updated meal "${form.meal_name}".`);
      } else {
        await apiFetch('/api/diets', {
          method: 'POST',
          body: JSON.stringify({
            member_id: Number(form.member_id),
            meal_category: form.meal_category,
            meal_name: form.meal_name,
            food_items: form.food_items,
            quantity: form.quantity,
            calories: Number(form.calories),
            protein_grams: Number(form.protein_grams),
            notes: form.notes,
          }),
        });
        setNotice(`Assigned ${form.meal_category} meal "${form.meal_name}" and notified member.`);
      }
      setShowModal(false);
      loadDiets();
    } catch (err: any) {
      setError(err.message || 'Failed to save diet meal.');
    }
  };

  const handleDelete = async (d: DietPlan) => {
    try {
      await apiFetch(`/api/diets/${d.id}`, { method: 'DELETE' });
      setNotice(`Removed meal "${d.meal_name}".`);
      loadDiets();
    } catch (err: any) {
      setError(err.message || 'Failed to delete diet meal.');
    }
  };

  const totalCalories = diets.reduce((sum, d) => sum + Number(d.calories || 0), 0);
  const totalProtein = diets.reduce((sum, d) => sum + Number(d.protein_grams || 0), 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Diet & Nutrition Plans</h2>
          <p className="text-sm text-slate-500 tabular-nums">
            Structured across Breakfast, Lunch, Dinner, and Snacks · {totalCalories} kcal · {totalProtein}g protein
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <select
              value={selectedMemberId}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
            >
              <option value="">All Assigned Members</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.member_code})
                </option>
              ))}
            </select>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Add Meal
            </button>
          )}
        </div>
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
        <div className="py-12 text-center text-sm text-slate-500">Loading diet plans...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {MEAL_CATEGORIES.map((category) => {
            const catItems = diets.filter((d) => d.meal_category === category);
            const catCalories = catItems.reduce((s, d) => s + Number(d.calories || 0), 0);
            const catProtein = catItems.reduce((s, d) => s + Number(d.protein_grams || 0), 0);
            return (
              <div key={category} className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h3 className="font-display text-base font-bold text-slate-900">{category}</h3>
                  <div className="font-mono-tabular text-xs text-slate-500">
                    {catCalories} kcal · {catProtein}g protein
                  </div>
                </div>

                {catItems.length === 0 ? (
                  <div className="py-6 text-xs text-slate-400">No meals scheduled for {category}.</div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {catItems.map((item) => (
                      <div key={item.id} className="py-3.5 flex items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="font-medium text-sm text-slate-900">{item.meal_name}</div>
                          <div className="text-xs text-slate-600">{item.food_items}</div>
                          <div className="font-mono-tabular text-xs text-slate-500">
                            Qty: {item.quantity} · {item.calories} kcal · {item.protein_grams}g protein
                          </div>
                          {canEdit && (
                            <div className="text-xs text-slate-500">
                              Member: {item.member_name} ({item.member_code})
                            </div>
                          )}
                          {item.notes && <div className="text-xs text-slate-400">{item.notes}</div>}
                        </div>
                        {canEdit && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEdit(item)}
                              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                              title="Edit meal"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(item)}
                              className="rounded p-1.5 text-red-600 hover:bg-red-50"
                              title="Delete meal"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? 'Update Diet Meal' : 'Assign Diet Meal'}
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
              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Member</label>
                  <select
                    required
                    value={form.member_id}
                    onChange={(e) => setForm({ ...form, member_id: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.full_name} ({m.member_code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Meal Slot</label>
                  <select
                    value={form.meal_category}
                    onChange={(e) => setForm({ ...form, meal_category: e.target.value as any })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    {MEAL_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Meal Name</label>
                  <input
                    type="text"
                    required
                    value={form.meal_name}
                    onChange={(e) => setForm({ ...form, meal_name: e.target.value })}
                    placeholder="e.g. Grilled Salmon & Rice"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Food Items</label>
                <input
                  type="text"
                  required
                  value={form.food_items}
                  onChange={(e) => setForm({ ...form, food_items: e.target.value })}
                  placeholder="Salmon fillet, brown rice, steamed broccoli"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Quantity</label>
                  <input
                    type="text"
                    required
                    value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                    placeholder="380g plate"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Calories (kcal)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={form.calories}
                    onChange={(e) => setForm({ ...form, calories: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Protein (g)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    required
                    value={form.protein_grams}
                    onChange={(e) => setForm({ ...form, protein_grams: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Timing or hydration guidance"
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
                  {editing ? 'Save Changes' : 'Assign Meal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
