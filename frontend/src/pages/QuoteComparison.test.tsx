import { describe, it, expect } from 'vitest';
import { quotedSubtotal } from './QuoteComparison';
describe('recorded quotation subtotal',()=>{
 it('rounds line amounts to cents',()=>expect(quotedSubtotal([{id:'1',quantity:'3',unit_price:'1.25'}])).toBe(3.75));
 it('accepts zero prices',()=>expect(quotedSubtotal([{id:'1',quantity:1,unit_price:0}])).toBe(0));
 it('rejects absent and invalid values',()=>{for(const value of [undefined,NaN,Infinity,-1,'']) expect(quotedSubtotal([{id:'1',quantity:1,unit_price:value}])).toBeNull();});
 it('rejects empty lines and invalid quantities',()=>{expect(quotedSubtotal([])).toBeNull();expect(quotedSubtotal([{id:'1',quantity:0,unit_price:2}])).toBeNull();});
});
