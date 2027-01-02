import { formatCurrency } from '../lib/currency';
import React, { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PaymentRecord } from '../types/gym';
import { StatusText } from './StatusText';

export function ReceiptModal({
  paymentId,
  onClose,
}: {
  paymentId: number;
  onClose: () => void;
}) {
  const [receipt, setReceipt] = useState<PaymentRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<{ receipt: PaymentRecord }>(`/api/payments/${paymentId}/receipt`)
      .then((res) => {
        if (active) setReceipt(res.receipt);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Unable to load receipt.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [paymentId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
      <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 no-print">
          <h3 className="text-base font-semibold text-slate-900">Official Payment Receipt</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Receipt
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close receipt"
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-6">
          {loading ? (
            <div className="py-12 text-center text-sm text-slate-500">Loading receipt details...</div>
          ) : error ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
          ) : receipt ? (
            <div className="space-y-5">
              <div className="flex items-start justify-between border-b border-slate-200 pb-4">
                <div>
                  <div className="font-display text-lg font-bold text-slate-900">IronPeak Gym</div>
                  <div className="text-xs text-slate-500">Strength · Conditioning · Operations</div>
                </div>
                <div className="text-right">
                  <div className="font-mono-tabular text-sm font-semibold text-slate-900">
                    {receipt.receipt_number}
                  </div>
                  <div className="mt-1">
                    <StatusText status={receipt.status} />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Billed To</div>
                  <div className="mt-0.5 font-medium text-slate-900">{receipt.member_name}</div>
                  <div className="font-mono-tabular text-xs text-slate-600">{receipt.member_code}</div>
                  {receipt.member_email && <div className="text-xs text-slate-500">{receipt.member_email}</div>}
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-500">Payment Date</div>
                  <div className="mt-0.5 font-mono-tabular font-medium text-slate-900">
                    {receipt.payment_date}
                  </div>
                  <div className="mt-2 text-xs text-slate-500">Method · Transaction ID</div>
                  <div className="font-mono-tabular text-xs text-slate-800">
                    {receipt.payment_method} · {receipt.transaction_id}
                  </div>
                </div>
              </div>

              <div className="border-t border-b border-slate-200 py-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-700">
                    Membership Fee {receipt.plan_name ? `(${receipt.plan_name})` : ''}
                  </span>
                  <span className="font-mono-tabular font-semibold text-slate-900">
                    {formatCurrency(receipt.amount)}
                  </span>
                </div>
                {receipt.notes && (
                  <div className="mt-1 text-xs text-slate-500">Note: {receipt.notes}</div>
                )}
              </div>

              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  {receipt.status === 'Completed'
                    ? `Confirmed by ${receipt.confirmed_by_name || 'Administrator'}`
                    : 'Pending Administrator Confirmation'}
                </span>
                <span className="font-mono-tabular text-base font-bold text-slate-900">
                  Total Paid: {formatCurrency(receipt.status === 'Completed' ? receipt.amount : 0)}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
