import { useState } from 'react';
import type { Row } from '../services/management';

import { quotedSubtotal, type Line } from './quotationMath';
export type Quote = Row & { items?: Line[] };
export default function QuoteComparison({ quotations, rfqs }: { quotations: Quote[]; rfqs: Row[] }) {
 const [rfq,setRfq]=useState(''),[search,setSearch]=useState(''),[status,setStatus]=useState(''),[sort,setSort]=useState('supplier');
 const [project,setProject]=useState('');
 const selected=rfqs.find(r=>r.id===rfq);
 const rows=quotations.filter(q=>(!project||q.project_id===project)&&(!rfq||q.rfq_id===rfq)&&String(q.supplier_name??'').toLowerCase().includes(search.toLowerCase())&&(!status||(quotedSubtotal(q.items)===null?'incomplete':'recorded')===status)).sort((a,b)=>sort==='lead'?lead(a)-lead(b):String(a.supplier_name).localeCompare(String(b.supplier_name)));
 function lead(q:Quote) { return typeof q.lead_time_days==='number'&&Number.isInteger(q.lead_time_days)&&q.lead_time_days>=0?q.lead_time_days:Infinity; }
 const expired=(q:Quote)=>typeof q.valid_until!=='string'||!/^\d{4}-\d{2}-\d{2}/.test(q.valid_until)||q.valid_until.slice(0,10)<new Date().toLocaleDateString('en-CA');
 const fastest=rfq?Math.min(...rows.filter(q=>!expired(q)&&quotedSubtotal(q.items)!==null).map(lead)):Infinity;
 return <section className="manage-card"><h2>Quotation comparison</h2>
 <p>Persisted supplier submissions. Subtotals exclude unrecorded tax and charges. Currency is not recorded; total price ranking is unavailable. Lowest price alone does not determine supplier suitability.</p>
 <div className="manage-form"><label className="manage-field">Project scope<select value={project} onChange={e=>{setProject(e.target.value);setRfq('');}}><option value="">All authorized projects</option>{[...new Set(rfqs.map(r=>String(r.project_id??'')))].filter(Boolean).map(id=><option key={id} value={id}>{id}</option>)}</select></label>
 <label className="manage-field">Compare RFQ<select value={rfq} onChange={e=>setRfq(e.target.value)}><option value="">All requests (overview)</option>{rfqs.map(r=><option key={r.id} value={r.id}>{String(r.requisition_code)} / {r.id}</option>)}</select></label>
 <label className="manage-field">Search suppliers<input value={search} onChange={e=>setSearch(e.target.value)}/></label>
 <label className="manage-field">Data completeness<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">All</option><option value="recorded">Prices recorded</option><option value="incomplete">Incomplete prices</option></select></label>
 <label className="manage-field">Sort quotations<select value={sort} onChange={e=>setSort(e.target.value)}><option value="supplier">Supplier name</option><option value="lead">Lead time</option></select></label>
 <button type="button" className="button button-outline" onClick={()=>{setProject('');setRfq('');setSearch('');setStatus('');setSort('supplier');}}>Reset comparison filters</button></div>
 {selected&&<p>Project: {String(selected.project_id)} · RFQ: {selected.id}</p>}
 <p role="status">{rows.length} quotations shown. {rfq?'Lead time highlights use the selected RFQ.':'Select an RFQ to compare lead times.'}</p>
 {!rows.length?<p>No quotations match these filters.</p>:<div style={{overflowX:'auto'}}><table className="manage-table"><caption>Supplier quotations and recorded line prices</caption><thead><tr><th scope="col">Quotation / supplier</th>{rows.map(q=><th scope="col" key={q.id}><span>{String(q.supplier_name)}</span><br/>{q.id}</th>)}</tr></thead><tbody>
 <tr><th scope="row">Submitted / valid until</th>{rows.map(q=><td key={q.id}>{String(q.created_at??'Not recorded').slice(0,10)} / {String(q.valid_until??'Not recorded').slice(0,10)}</td>)}</tr>
 <tr><th scope="row">Recorded subtotal (currency unknown)</th>{rows.map(q=><td key={q.id}>{quotedSubtotal(q.items)?.toFixed(2)??'Incomplete'}</td>)}</tr>
 <tr><th scope="row">Validity</th>{rows.map(q=><td key={q.id}>{expired(q)?'Expired or validity unverified':'Within recorded validity'}</td>)}</tr><tr><th scope="row">Lead time</th>{rows.map(q=><td key={q.id}>{Number.isFinite(lead(q))?`${lead(q)} days`:'Not recorded'}{!expired(q)&&Number.isFinite(fastest)&&lead(q)===fastest?' · Shortest shown':''}{Number.isFinite(fastest)&&Number.isFinite(lead(q))?` (+${lead(q)-fastest} days)`:''}</td>)}</tr>
 <tr><th scope="row">Requested item / quantity / unit price</th>{rows.map(q=><td key={q.id}>{q.items?.map(i=><p key={i.id}>{i.requisition_item_id??'Unverified item'}: {String(i.quantity)} × {String(i.unit_price??'Missing')}</p>)}</td>)}</tr>
 </tbody></table></div>}
 <p>Material names, units, expected RFQ quantities and currency require an enriched verified API response before price equivalence and completeness can be confirmed. Quotation status is not recorded.</p>
 </section>;
}
