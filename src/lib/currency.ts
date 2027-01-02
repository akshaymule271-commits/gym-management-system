/** Application currency helpers. Monetary values returned by the API are INR. */
export const APP_CURRENCY = 'INR' as const;

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: APP_CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatCurrency(value: number | string | null | undefined): string {
  const amount = Number(value ?? 0);
  return inrFormatter.format(Number.isFinite(amount) ? amount : 0);
}
