import type { Row } from '../services/management';
export type Line = Row & { quantity: number|string; unit_price?: number|string; requisition_item_id?: string };
function scaled(value: unknown, places: number): bigint | null {
 if (typeof value !== 'string' && typeof value !== 'number') return null;
 const text = String(value);
 if (!new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`).test(text) || text.length > 24) return null;
 const [whole, fraction=''] = text.split('.');
 return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places,'0'));
}
/** PostgreSQL quantity(3dp) and price(2dp); round each positive line half up. */
export function quotedSubtotal(items: Line[] | undefined): number | null {
 if (!items?.length) return null;
 let cents=0n;
 for (const item of items) {
  const quantity=scaled(item.quantity,3), price=scaled(item.unit_price,2);
  if (quantity===null || quantity<=0n || price===null) return null;
  cents+=(quantity*price+500n)/1000n;
  if (cents>BigInt(Number.MAX_SAFE_INTEGER)) return null;
 }
 return Number(cents)/100;
}
