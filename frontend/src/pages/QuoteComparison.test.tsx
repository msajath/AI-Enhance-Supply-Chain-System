import { describe, it, expect } from 'vitest';
import { quotedSubtotal } from './quotationMath';
describe('recorded quotation subtotal',()=>{
 it('rounds line amounts to cents',()=>expect(quotedSubtotal([{id:'1',quantity:'3',unit_price:'1.25'}])).toBe(3.75));
 it('accepts zero prices',()=>expect(quotedSubtotal([{id:'1',quantity:1,unit_price:0}])).toBe(0));
 it('rejects absent and invalid values',()=>{for(const value of [undefined,NaN,Infinity,-1,'']) expect(quotedSubtotal([{id:'1',quantity:1,unit_price:value}])).toBeNull();});
 it('rejects empty lines and invalid quantities',()=>{expect(quotedSubtotal([])).toBeNull();expect(quotedSubtotal([{id:'1',quantity:0,unit_price:2}])).toBeNull();});
});

it('rounds decimal half cents exactly',()=>expect(quotedSubtotal([{id:'x',quantity:'1',unit_price:'1.005'}])).toBeNull());
it('rounds fractional quantities half up',()=>expect(quotedSubtotal([{id:'x',quantity:'0.5',unit_price:'0.29'}])).toBe(0.15));
