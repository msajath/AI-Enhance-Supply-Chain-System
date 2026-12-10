import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../config/database';
import { ApiResponse, AppError } from '../utils/apiResponse';
import { hasPermission, isRole } from '../auth/permissions';
import { safe, permit, uuid, project, site, fail, insert, audit, text } from '../modules/management/shared';
import { assertIndependentPending, assignedPolicy, calendarDate, decisionSchema, quotationSchema, reference, requisitionSchema, requisitionSelect, requireFuture, scope, scopeParams, supplierActions, supplierIdentity, supplierSchema } from '../modules/procurement/shared';

// One quotation per supplier per RFQ (unique constraint); the specific code lets the UI explain the 409.
const duplicateQuotation=()=>new AppError('You have already submitted a quotation for this RFQ.',409,'QUOTATION_ALREADY_SUBMITTED');

/** Auth/session and JSON/origin checks must be installed by the application before mounting. */
export function createProcurementRouter():Router {
 const r=Router();
 r.use((req,res,next)=>{res.setHeader('Cache-Control','no-store');if(!req.auth){res.status(401).json(ApiResponse.error('Authentication required.','UNAUTHENTICATED'));return;}next();});
 r.get('/suppliers',permit('supplier.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query('SELECT * FROM suppliers WHERE organization_id=$1 ORDER BY name',[req.auth!.organizationId])).rows}))));
 r.post('/suppliers',permit('supplier.manage'),safe(async(req,res)=>{
  const v=supplierSchema.parse(req.body),a=req.auth!;
  const row=await withTransaction(async c=>{const row=await insert(c,'suppliers',{...v,organization_id:a.organizationId,submitted_by:a.userId});await audit(c,a,'SUPPLIER_CREATED',{id:row.id});return row;});res.status(201).json(ApiResponse.success({row}));
 }));
 r.patch('/suppliers/:id',permit('supplier.manage'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),v=supplierSchema.partial().parse(req.body),a=req.auth!; if(!Object.keys(v).length) fail('No changes supplied.',400);
  const row=await withTransaction(async c=>{const old=(await c.query('SELECT id FROM suppliers WHERE id=$1 AND organization_id=$2 FOR UPDATE',[id,a.organizationId])).rows[0];if(!old)fail('Supplier not found.',404);
   const keys=Object.keys(v);const row=(await c.query(`UPDATE suppliers SET ${keys.map((k,i)=>`${k}=$${i+3}`).join(',')} WHERE id=$1 AND organization_id=$2 RETURNING *`,[id,a.organizationId,...Object.values(v)])).rows[0];await audit(c,a,'SUPPLIER_UPDATED',{id});return row;});res.json(ApiResponse.success({row}));
 }));
 for(const [name,rule] of Object.entries(supplierActions)) {
  r.post('/suppliers/:id/'+name,permit(rule.permission),safe(async(req,res)=>{
   const id=uuid.parse(req.params.id),a=req.auth!;
   const {reason}=z.object({reason:z.string().trim().max(2000).optional()}).strict().parse(req.body);
   if(rule.needsReason && !reason) fail('A reason is required.',400,'reason');
   const row=await withTransaction(async c=>{
    const old=(await c.query('SELECT * FROM suppliers WHERE id=$1 AND organization_id=$2 FOR UPDATE',[id,a.organizationId])).rows[0];
    if(!old) fail('Supplier not found.',404);
    if(!(rule.from as readonly string[]).includes(old.status)) fail(`A ${old.status} supplier cannot use: ${name}.`,409);
    if(rule.permission==='supplier.approve' && old.submitted_by===a.userId) fail('You cannot review a supplier you submitted.',403);
    // A resubmission makes this user the submitter, so they cannot also approve it.
    const submitter=name==='resubmit'?a.userId:old.submitted_by;
    const saved=(await c.query('UPDATE suppliers SET status=$3,submitted_by=$4 WHERE id=$1 AND organization_id=$2 RETURNING *',[id,a.organizationId,rule.to,submitter])).rows[0];
    await insert(c,'supplier_status_history',{organization_id:a.organizationId,supplier_id:id,from_status:old.status,to_status:rule.to,reason:reason??null,actor_id:a.userId});
    await audit(c,a,'SUPPLIER_'+name.toUpperCase(),{id,from:old.status,to:rule.to});
    return saved;
   });
   res.json(ApiResponse.success({row}));
  }));
 }
 r.get('/suppliers/:id/history',permit('supplier.read'),safe(async(req,res)=>{
  const rows=(await pool.query('SELECT h.*,u.full_name actor FROM supplier_status_history h JOIN users u ON u.id=h.actor_id WHERE h.supplier_id=$1 AND h.organization_id=$2 ORDER BY h.created_at DESC',[uuid.parse(req.params.id),req.auth!.organizationId])).rows;
  res.json(ApiResponse.success({rows}));
 }));
 r.put('/suppliers/:id/users/:userId',permit('users.update'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),userId=uuid.parse(req.params.userId),a=req.auth!;
  await withTransaction(async c=>{if(!(await c.query('SELECT id FROM suppliers WHERE id=$1 AND organization_id=$2 FOR SHARE',[id,a.organizationId])).rowCount)fail('Supplier not found.',404);
   if(!(await c.query("SELECT id FROM users WHERE id=$1 AND organization_id=$2 AND role='SUPPLIER_USER' AND is_active FOR SHARE",[userId,a.organizationId])).rowCount)fail('An active supplier account in this company is required.',400);
   await c.query('INSERT INTO supplier_users(user_id,supplier_id,organization_id) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET supplier_id=EXCLUDED.supplier_id WHERE supplier_users.organization_id=EXCLUDED.organization_id',[userId,id,a.organizationId]);await audit(c,a,'SUPPLIER_USER_LINKED',{supplier_id:id,user_id:userId});});res.json(ApiResponse.success(null));
 }));
 r.get('/suppliers/:id/pricing-history',permit('procurement.pricing.read'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),filter=z.object({start_date:calendarDate.optional(),end_date:calendarDate.optional()}).strict().parse(req.query);if(filter.start_date&&filter.end_date&&filter.start_date>filter.end_date)fail('Start date must precede end date.',400);
  const a=req.auth!;if(!(await pool.query('SELECT id FROM suppliers WHERE id=$1 AND organization_id=$2',[id,a.organizationId])).rowCount)fail('Supplier not found.',404);
  const rows=(await pool.query(`SELECT qi.id,q.supplier_id,i.material_id,m.code material_code,m.name material_name,m.unit,qi.unit_price,q.created_at::date effective_date,q.valid_until expiry_date,'Supplier quotation' note FROM procurement_quotation_items qi JOIN procurement_quotations q ON q.id=qi.quotation_id JOIN requisition_items i ON i.id=qi.requisition_item_id JOIN materials m ON m.id=i.material_id JOIN procurement_rfqs f ON f.id=q.rfq_id JOIN requisitions r ON r.id=f.requisition_id WHERE ${scope('r')} AND q.supplier_id=$4 AND ($5::date IS NULL OR q.created_at::date >= $5::date) AND ($6::date IS NULL OR q.created_at::date <= $6::date) ORDER BY q.created_at DESC`,[...scopeParams(a),id,filter.start_date??null,filter.end_date??null])).rows;res.json(ApiResponse.success({rows}));
 }));
 r.get('/approval-policies',(req,_res,next)=>req.query.view==='workspace'?next():next('route'),permit('procurement.policy.manage'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query('SELECT * FROM approval_policies WHERE organization_id=$1 ORDER BY project_id,kind',[req.auth!.organizationId])).rows}))));
 r.put('/approval-policies',permit('procurement.policy.manage'),safe(async(req,res)=>{
  const v=z.object({project_id:uuid,approver_id:uuid,kind:z.enum(['REQUISITION','PURCHASE_ORDER']),is_active:z.boolean().default(true),max_amount:z.number().finite().positive().max(999999999).multipleOf(0.01)}).strict().parse(req.body),a=req.auth!;
  const row=await withTransaction(async c=>{await project(c,a,v.project_id);const u=(await c.query('SELECT role,is_active FROM users WHERE id=$1 AND organization_id=$2 FOR SHARE',[v.approver_id,a.organizationId])).rows[0];
   if(!u?.is_active||!isRole(u.role)||!hasPermission(u.role,v.kind==='REQUISITION'?'requisition.approve':'purchase_order.approve'))fail('Reviewer lacks the required approval permission.',400);
   await project(c,{...a,userId:v.approver_id,role:u.role},v.project_id);
   const version=(await c.query('INSERT INTO requisition_approval_policies(organization_id,max_amount,configured_by) VALUES($1,$2,$3) RETURNING id',[a.organizationId,v.max_amount,a.userId])).rows[0];
   const row=(await c.query('INSERT INTO approval_policies(organization_id,project_id,approver_id,kind,is_active,max_amount,legacy_policy_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(organization_id,project_id,kind) DO UPDATE SET approver_id=EXCLUDED.approver_id,is_active=EXCLUDED.is_active,max_amount=EXCLUDED.max_amount,legacy_policy_id=EXCLUDED.legacy_policy_id RETURNING *',[a.organizationId,v.project_id,v.approver_id,v.kind,v.is_active,v.max_amount,version.id])).rows[0];await audit(c,a,'APPROVAL_POLICY_SET',{id:row.id,max_amount:v.max_amount,version_id:version.id});return row;});res.json(ApiResponse.success({row}));
 }));
 r.get('/requisitions',(req,_res,next)=>req.query.view==='workspace'?next():next('route'),permit('requisition.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`${requisitionSelect} WHERE ${scope('r')} ORDER BY r.created_at DESC`,scopeParams(req.auth!))).rows}))));
 r.post('/requisitions',(req,_res,next)=>req.body.required_by_date!==undefined?next():next('route'),permit('requisition.create'),safe(async(req,res)=>{
  const v=requisitionSchema.parse(req.body),a=req.auth!;
  const row=await withTransaction(async c=>{await site(c,a,v.site_id,v.project_id);await requireFuture(c,v.required_by_date);const policy=await assignedPolicy(c,a,v.project_id,'REQUISITION',v.site_id);
   const ids=v.items.map(i=>i.material_id);if((await c.query('SELECT id FROM materials WHERE organization_id=$1 AND id=ANY($2::uuid[]) FOR SHARE',[a.organizationId,ids])).rowCount!==ids.length)fail('One or more materials are outside your company.',403);
   const row=await insert(c,'requisitions',{organization_id:a.organizationId,project_id:v.project_id,site_id:v.site_id,requester_id:a.userId,status:'SUBMITTED',code:reference('PR'),required_by_date:v.required_by_date,notes:v.notes??null});
   for(const i of v.items)await insert(c,'requisition_items',{...i,organization_id:a.organizationId,requisition_id:row.id});
   if(!(await c.query('SELECT sum(quantity*estimated_unit_price)<=$2::numeric within_limit FROM requisition_items WHERE requisition_id=$1',[row.id,policy.max_amount])).rows[0]?.within_limit)fail('The estimate exceeds the configured independent reviewer limit.',403);
   await insert(c,'approval_requests',{organization_id:a.organizationId,policy_id:policy.id,requisition_id:row.id,approver_id:policy.approver_id,requester_id:a.userId,max_amount:policy.max_amount,legacy_policy_id:policy.legacy_policy_id});await audit(c,a,'REQUISITION_SUBMITTED',{id:row.id});return (await c.query(`${requisitionSelect} WHERE r.id=$1 AND r.organization_id=$2`,[row.id,a.organizationId])).rows[0];});res.status(201).json(ApiResponse.success({row}));
 }));
 r.get('/approvals/queue',permit('requisition.approve'),safe(async(req,res)=>{
  const a=req.auth!,rows=(await pool.query(`SELECT ar.id,r.id requisition_id,r.code requisition_code,p.name project_name,u.full_name requester_name,ar.approver_id,reviewer.role approver_role,ar.status,r.required_by_date,ar.created_at,(SELECT count(*)::int FROM requisition_items WHERE requisition_id=r.id) total_items,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'material_id',i.material_id,'material_code',m.code,'material_name',m.name,'unit',m.unit,'quantity',i.quantity)) FROM requisition_items i JOIN materials m ON m.id=i.material_id WHERE i.requisition_id=r.id),'[]'::jsonb) items FROM approval_requests ar JOIN requisitions r ON r.id=ar.requisition_id JOIN projects p ON p.id=r.project_id JOIN users u ON u.id=r.requester_id JOIN users reviewer ON reviewer.id=ar.approver_id WHERE ${scope('r')} AND ar.approver_id=$3 AND ar.status='PENDING' ORDER BY ar.created_at`,scopeParams(a))).rows;res.json(ApiResponse.success({rows}));
 }));
 for(const action of ['approve','reject'] as const)r.post('/approvals/:id/'+action,permit('requisition.approve'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),v=decisionSchema.parse(req.body),a=req.auth!;if(action==='reject'&&!v.comments)fail('Rejection comments are required.',400);
  await withTransaction(async c=>{const ar=(await c.query('SELECT ar.*,r.project_id,r.site_id,r.status document_status FROM approval_requests ar JOIN requisitions r ON r.id=ar.requisition_id WHERE ar.id=$1 AND ar.organization_id=$2 FOR UPDATE OF ar,r',[id,a.organizationId])).rows[0];if(!ar)fail('Approval request not found.',404);
   await site(c,a,ar.site_id,ar.project_id);assertIndependentPending(a,ar);
   if(!(await c.query('SELECT sum(quantity*estimated_unit_price)<=$2::numeric within_limit FROM requisition_items WHERE requisition_id=$1',[ar.requisition_id,ar.max_amount])).rows[0]?.within_limit)fail('The estimate exceeds the snapshotted approval limit.',403);
   const status=action==='approve'?'APPROVED':'REJECTED';await insert(c,'requisition_decisions',{organization_id:a.organizationId,requisition_id:ar.requisition_id,policy_id:ar.legacy_policy_id,actor_id:a.userId,decision:status,reason:v.comments?.trim()||'Approved by assigned independent reviewer'});await c.query('UPDATE approval_requests SET status=$2 WHERE id=$1',[id,status]);await c.query('UPDATE requisitions SET status=$2 WHERE id=$1',[ar.requisition_id,status]);await insert(c,'approval_actions',{organization_id:a.organizationId,approval_request_id:id,actor_id:a.userId,decision:status,comments:v.comments??null});await audit(c,a,'REQUISITION_'+status,{id:ar.requisition_id});});res.json(ApiResponse.success(null));
 }));
 r.get('/materials',permit('requisition.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query('SELECT id,code,name,unit,category,reorder_level FROM materials WHERE organization_id=$1 ORDER BY name',[req.auth!.organizationId])).rows}))));
 r.get('/reviewers',permit('procurement.policy.manage'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query('SELECT id,full_name,role FROM users WHERE organization_id=$1 AND is_active ORDER BY full_name',[req.auth!.organizationId])).rows.filter(u=>isRole(u.role)&&(hasPermission(u.role,'requisition.approve')||hasPermission(u.role,'purchase_order.approve')))}))));
 r.get('/rfqs',permit('quotation.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT f.*,r.code requisition_code,r.project_id FROM procurement_rfqs f JOIN requisitions r ON r.id=f.requisition_id WHERE ${scope('r')} ORDER BY f.created_at DESC`,scopeParams(req.auth!))).rows}))));
 r.post('/rfqs',permit('rfq.create'),safe(async(req,res)=>{
  const v=z.object({requisition_id:uuid,due_date:calendarDate,supplier_ids:z.array(uuid).min(1).max(100)}).strict().parse(req.body),a=req.auth!;if(new Set(v.supplier_ids).size!==v.supplier_ids.length)fail('Duplicate suppliers.',400);
  const row=await withTransaction(async c=>{const pr=(await c.query('SELECT * FROM requisitions WHERE id=$1 AND organization_id=$2 FOR SHARE',[v.requisition_id,a.organizationId])).rows[0];if(!pr)fail('Requisition not found.',404);await site(c,a,pr.site_id,pr.project_id);if(pr.status!=='APPROVED')fail('Only approved requisitions may be quoted.',409);await requireFuture(c,v.due_date);
   if((await c.query("SELECT id FROM suppliers WHERE organization_id=$1 AND id=ANY($2::uuid[]) AND status='ACTIVE' FOR SHARE",[a.organizationId,v.supplier_ids])).rowCount!==v.supplier_ids.length)fail('Select active company suppliers.',400);
   const row=await insert(c,'procurement_rfqs',{organization_id:a.organizationId,requisition_id:v.requisition_id,due_date:v.due_date,created_by:a.userId});for(const supplier_id of v.supplier_ids)await insert(c,'procurement_rfq_suppliers',{organization_id:a.organizationId,rfq_id:row.id,supplier_id});await audit(c,a,'RFQ_CREATED',{id:row.id});return row;});res.status(201).json(ApiResponse.success({row}));
 }));
 r.get('/supplier/rfqs',permit('rfq.supplier.read'),safe(async(req,res)=>{
  const rows=await withTransaction(async c=>{const s=await supplierIdentity(c,req.auth!);return (await c.query(`SELECT f.*,r.code requisition_code,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'material_id',i.material_id,'material_code',m.code,'material_name',m.name,'unit',m.unit,'quantity',i.quantity)) FROM requisition_items i JOIN materials m ON m.id=i.material_id WHERE i.requisition_id=r.id),'[]'::jsonb) items FROM procurement_rfqs f JOIN procurement_rfq_suppliers fs ON fs.rfq_id=f.id JOIN requisitions r ON r.id=f.requisition_id WHERE fs.supplier_id=$1 AND f.organization_id=$2 ORDER BY f.created_at DESC`,[s.id,req.auth!.organizationId])).rows;});res.json(ApiResponse.success({rows}));
 }));
 r.get('/supplier/quotations',permit('quotation.supplier.submit'),safe(async(req,res)=>{
  const rows=await withTransaction(async c=>{const s=await supplierIdentity(c,req.auth!);return (await c.query('SELECT q.*,COALESCE((SELECT jsonb_agg(i) FROM procurement_quotation_items i WHERE i.quotation_id=q.id),\'[]\'::jsonb) items FROM procurement_quotations q WHERE supplier_id=$1 AND organization_id=$2 ORDER BY created_at DESC',[s.id,req.auth!.organizationId])).rows;});res.json(ApiResponse.success({rows}));
 }));
 r.post('/supplier/quotations',permit('quotation.supplier.submit'),safe(async(req,res)=>{
  const v=quotationSchema.parse(req.body),a=req.auth!;
  const row=await withTransaction(async c=>{const s=await supplierIdentity(c,a);const f=(await c.query(`SELECT f.*,r.status, f.due_date>=current_date open FROM procurement_rfqs f JOIN procurement_rfq_suppliers fs ON fs.rfq_id=f.id JOIN requisitions r ON r.id=f.requisition_id WHERE f.id=$1 AND f.organization_id=$2 AND fs.supplier_id=$3 FOR SHARE OF f,r`,[v.rfq_id,a.organizationId,s.id])).rows[0];if(!f)fail('RFQ is not assigned to this supplier.',403);if(!f.open||f.status!=='APPROVED')fail('RFQ is closed.',409);if((await c.query('SELECT 1 FROM procurement_quotations WHERE rfq_id=$1 AND supplier_id=$2',[v.rfq_id,s.id])).rowCount)throw duplicateQuotation();await requireFuture(c,v.valid_until);
   const lines=(await c.query('SELECT id,quantity FROM requisition_items WHERE requisition_id=$1 AND organization_id=$2 FOR SHARE',[f.requisition_id,a.organizationId])).rows;
   if(lines.length!==v.items.length||v.items.some(i=>!lines.some(l=>l.id===i.requisition_item_id&&Number(l.quantity)===i.quantity)))fail('Quote every RFQ line with its exact requested quantity.',400);
   const row=await insert(c,'procurement_quotations',{organization_id:a.organizationId,rfq_id:f.id,supplier_id:s.id,valid_until:v.valid_until,lead_time_days:v.lead_time_days,delivery_terms:v.delivery_terms??null}).catch((e:{code?:string;constraint?:string})=>{throw e.code==='23505'&&e.constraint==='procurement_quotations_rfq_id_supplier_id_key'?duplicateQuotation():e;});for(const line of v.items)await insert(c,'procurement_quotation_items',{...line,organization_id:a.organizationId,quotation_id:row.id});await audit(c,a,'QUOTATION_SUBMITTED',{id:row.id});return row;});res.status(201).json(ApiResponse.success({row}));
 }));
 r.get('/quotations',permit('quotation.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT q.*,s.name supplier_name,r.project_id,r.code requisition_code,COALESCE((SELECT jsonb_agg(i) FROM procurement_quotation_items i WHERE i.quotation_id=q.id),'[]'::jsonb) items FROM procurement_quotations q JOIN suppliers s ON s.id=q.supplier_id JOIN procurement_rfqs f ON f.id=q.rfq_id JOIN requisitions r ON r.id=f.requisition_id WHERE ${scope('r')} ORDER BY q.created_at DESC`,scopeParams(req.auth!))).rows}))));
 r.get('/purchase-orders',permit('purchase_order.read'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT po.*,s.name supplier_name,COALESCE((SELECT jsonb_agg(i) FROM procurement_purchase_order_items i WHERE i.purchase_order_id=po.id),'[]'::jsonb) items FROM procurement_purchase_orders po JOIN suppliers s ON s.id=po.supplier_id WHERE ${scope('po')} ORDER BY po.created_at DESC`,scopeParams(req.auth!))).rows}))));
 r.post('/purchase-orders',permit('purchase_order.create'),safe(async(req,res)=>{
  const v=z.object({quotation_id:uuid,reference_no:text}).strict().parse(req.body),a=req.auth!;
  const row=await withTransaction(async c=>{const q=(await c.query(`SELECT q.*,r.project_id,r.site_id,r.id requisition_id,r.status requisition_status,q.valid_until>=current_date valid,s.status supplier_status FROM procurement_quotations q JOIN procurement_rfqs f ON f.id=q.rfq_id JOIN requisitions r ON r.id=f.requisition_id JOIN suppliers s ON s.id=q.supplier_id WHERE q.id=$1 AND q.organization_id=$2 FOR UPDATE OF r FOR SHARE OF q,s`,[v.quotation_id,a.organizationId])).rows[0];if(!q)fail('Quotation not found.',404);await site(c,a,q.site_id,q.project_id);if(!q.valid||q.supplier_status!=='ACTIVE'||q.requisition_status!=='APPROVED')fail('Quotation, supplier or requisition is no longer eligible.',409);
   const policy=await assignedPolicy(c,a,q.project_id,'PURCHASE_ORDER',q.site_id);const lines=(await c.query('SELECT * FROM procurement_quotation_items WHERE quotation_id=$1 ORDER BY id',[q.id])).rows;if(!lines.length)fail('Quotation has no lines.',409);
   for(const line of lines){const remaining=(await c.query(`SELECT i.quantity-COALESCE((SELECT sum(pi.quantity) FROM procurement_purchase_order_items pi JOIN procurement_purchase_orders po ON po.id=pi.purchase_order_id WHERE pi.requisition_item_id=i.id AND po.status<>'REJECTED'),0) remaining FROM requisition_items i WHERE i.id=$1 AND i.requisition_id=$2`,[line.requisition_item_id,q.requisition_id])).rows[0];if(!remaining||Number(remaining.remaining)<Number(line.quantity))fail('Requested quantity is already ordered or pending approval.',409);}
   const totalRow=(await c.query('SELECT sum(quantity*unit_price)::numeric(18,2) total,sum(quantity*unit_price)<=$2::numeric within_limit FROM procurement_quotation_items WHERE quotation_id=$1',[q.id,policy.max_amount])).rows[0];if(!totalRow?.within_limit)fail('Order value exceeds the configured independent reviewer limit.',403);const total=totalRow.total;
   const row=await insert(c,'procurement_purchase_orders',{organization_id:a.organizationId,quotation_id:q.id,project_id:q.project_id,supplier_id:q.supplier_id,created_by:a.userId,reference_no:v.reference_no,total_value:total});for(const line of lines)await insert(c,'procurement_purchase_order_items',{organization_id:a.organizationId,purchase_order_id:row.id,requisition_item_id:line.requisition_item_id,quantity:line.quantity,unit_price:line.unit_price});
   await insert(c,'approval_requests',{organization_id:a.organizationId,policy_id:policy.id,purchase_order_id:row.id,approver_id:policy.approver_id,requester_id:a.userId,max_amount:policy.max_amount,legacy_policy_id:policy.legacy_policy_id});await audit(c,a,'PURCHASE_ORDER_SUBMITTED',{id:row.id});return row;});res.status(201).json(ApiResponse.success({row}));
 }));
 r.get('/supplier/purchase-orders',permit('purchase_order.supplier.read'),safe(async(req,res)=>{
  const rows=await withTransaction(async c=>{const s=await supplierIdentity(c,req.auth!);return (await c.query(`SELECT po.*,COALESCE((SELECT jsonb_agg(jsonb_build_object('material_id',ri.material_id,'material_name',m.name,'unit',m.unit,'quantity',i.quantity,'unit_price',i.unit_price)) FROM procurement_purchase_order_items i JOIN requisition_items ri ON ri.id=i.requisition_item_id JOIN materials m ON m.id=ri.material_id WHERE i.purchase_order_id=po.id),'[]'::jsonb) items FROM procurement_purchase_orders po WHERE po.supplier_id=$1 AND po.organization_id=$2 AND po.status='OPEN' ORDER BY po.created_at DESC`,[s.id,req.auth!.organizationId])).rows;});res.json(ApiResponse.success({rows}));
 }));
 r.get('/purchase-order-approvals/queue',permit('purchase_order.approve'),safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT ar.id,po.id purchase_order_id,po.reference_no,po.project_id,po.total_value,ar.created_at FROM approval_requests ar JOIN procurement_purchase_orders po ON po.id=ar.purchase_order_id WHERE ${scope('po')} AND ar.approver_id=$3 AND ar.status='PENDING' ORDER BY ar.created_at`,scopeParams(req.auth!))).rows}))));
 for(const action of ['approve','reject'] as const)r.post('/purchase-order-approvals/:id/'+action,permit('purchase_order.approve'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),v=decisionSchema.parse(req.body),a=req.auth!;if(action==='reject'&&!v.comments)fail('Rejection comments are required.',400);
  await withTransaction(async c=>{const ar=(await c.query('SELECT ar.*,po.project_id,r.site_id,po.status document_status FROM approval_requests ar JOIN procurement_purchase_orders po ON po.id=ar.purchase_order_id JOIN procurement_quotations q ON q.id=po.quotation_id JOIN procurement_rfqs f ON f.id=q.rfq_id JOIN requisitions r ON r.id=f.requisition_id WHERE ar.id=$1 AND ar.organization_id=$2 FOR UPDATE OF ar,po',[id,a.organizationId])).rows[0];if(!ar)fail('Approval not found.',404);await site(c,a,ar.site_id,ar.project_id);assertIndependentPending(a,ar,'PENDING_APPROVAL');
   if(action==='approve'){const eligible=(await c.query("SELECT s.id FROM procurement_purchase_orders po JOIN suppliers s ON s.id=po.supplier_id JOIN procurement_quotations q ON q.id=po.quotation_id WHERE po.id=$1 AND po.organization_id=$2 AND s.status='ACTIVE' AND q.valid_until>=current_date FOR SHARE OF s,q",[ar.purchase_order_id,a.organizationId])).rowCount;if(!eligible)fail('Supplier or quotation is no longer eligible.',409);}
   const decision=action==='approve'?'APPROVED':'REJECTED';await c.query('UPDATE approval_requests SET status=$2 WHERE id=$1',[id,decision]);await c.query('UPDATE procurement_purchase_orders SET status=$2 WHERE id=$1',[ar.purchase_order_id,action==='approve'?'OPEN':'REJECTED']);await insert(c,'approval_actions',{organization_id:a.organizationId,approval_request_id:id,actor_id:a.userId,decision,comments:v.comments??null});await audit(c,a,'PURCHASE_ORDER_'+decision,{id:ar.purchase_order_id});});res.json(ApiResponse.success(null));
 }));
 return r;
}
