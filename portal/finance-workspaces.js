export async function initFinanceWorkspaces({supabase,user,role}) {
 const $=id=>document.getElementById(id), canGenerate=['dispatcher','dispatcher_admin','platform_owner'].includes(role), isCarrier=['carrier','carrier_admin'].includes(role);
 const money=v=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(v)||0);
 const dateText=v=>v?new Date(v+'T00:00:00').toLocaleDateString('en-US'):'—';
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
 const cell=(tr,v,head=false)=>tr.append(el(head?'th':'td','',v??'—'));
 const errorBox=(root,msg)=>root.replaceChildren(el('div','empty',msg));
 const {data:carriers,error:carrierError}=isCarrier?{data:[{user_id:user.id,business_name:'My company'}],error:null}:await supabase.from('carrier_profiles').select('user_id,business_name').order('business_name');
 const selectedCarrier=()=>$('dispatch-invoice-carrier')?.value||user.id;
 async function getRows(){
  const {data:loads,error}=await supabase.from('dispatch_loads').select('*').order('created_at',{ascending:false});if(error)throw error;
  const ids=(loads||[]).map(x=>x.id);if(!ids.length)return [];
  const [f,s,a]=await Promise.all([supabase.from('dispatch_load_financials').select('*').in('load_id',ids),supabase.from('dispatch_load_stops').select('*').in('load_id',ids).order('stop_order'),supabase.from('dispatch_load_accessorials').select('*').in('load_id',ids)]);
  if(f.error)throw f.error;if(s.error)throw s.error;if(a.error)throw a.error;
  const fm=new Map((f.data||[]).map(x=>[x.load_id,x])),sm=new Map(),am=new Map();
  (s.data||[]).forEach(x=>{if(!sm.has(x.load_id))sm.set(x.load_id,[]);sm.get(x.load_id).push(x)});
  (a.data||[]).filter(x=>['received','paid'].includes(x.payment_status)).forEach(x=>{if(!am.has(x.load_id))am.set(x.load_id,[]);am.get(x.load_id).push(x)});
  return loads.map(l=>{const ss=sm.get(l.id)||[],p=ss.find(x=>x.stop_type==='pickup'),d=ss.filter(x=>x.stop_type==='delivery').at(-1),fin=fm.get(l.id)||{},base=Number(fin.carrier_pay)||0,access=(am.get(l.id)||[]).reduce((n,x)=>n+(Number(x.amount)||0),0),miles=Number(l.miles)||0,rpm=miles?base/miles:0,market=Number(fin.market_rpm)||0;return {...l,pickup:p,delivery:d,base,access,total:base+access,miles,rpm,variance:market?rpm-market:null}});
 }
 function localDate(d){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
 function weekStart(v){const d=new Date(v+'T00:00:00');d.setDate(d.getDate()-(d.getDay()+6)%7);return localDate(d)}
 function plusDays(v,n){const d=new Date(v+'T00:00:00');d.setDate(d.getDate()+n);return localDate(d)}
 function table(headers,rows){const wrap=el('div','load-board-table-wrap'),t=el('table','load-board-table'),head=el('thead'),tr=el('tr');headers.forEach(x=>cell(tr,x,true));head.append(tr);t.append(head);const body=el('tbody');rows.forEach(row=>{const r=el('tr');row.forEach(x=>cell(r,x));body.append(r)});t.append(body);wrap.append(t);return wrap}
 function finance(rows){
  const root=$('finance-workspace-root');if(!root)return;root.replaceChildren();
  const delivered=rows.filter(x=>x.status==='delivered'&&x.delivery?.appointment_date),groups=new Map();
  delivered.forEach(x=>{const w=weekStart(x.delivery.appointment_date);if(!groups.has(w))groups.set(w,[]);groups.get(w).push(x)});
  if(!groups.size){root.append(el('div','empty','No delivered loads with delivery dates were found.'));return}
  [...groups.keys()].sort().reverse().forEach(w=>{const list=groups.get(w).sort((a,b)=>a.delivery.appointment_date.localeCompare(b.delivery.appointment_date)),end=plusDays(w,6),base=list.reduce((n,x)=>n+x.base,0),acc=list.reduce((n,x)=>n+x.access,0),d=el('details','card finance-week'),summary=el('summary','finance-week-summary');
   summary.append(el('strong','',dateText(w)+' – '+dateText(end)),el('span','',list.length+' loads'),el('span','',money(base+acc)+' total'));d.append(summary);
   d.append(table(['Delivery Date','PO','Lane','VS Market','Miles','RPM','Pay','Accessorial Payments','Total'],list.map(x=>[dateText(x.delivery.appointment_date),x.po_number||'—',[x.pickup?.city,x.pickup?.state].filter(Boolean).join(', ')+' → '+[x.delivery?.city,x.delivery?.state].filter(Boolean).join(', '),x.variance===null?'Market unavailable':(x.variance>=0?'+':'')+money(x.variance)+'/mi',x.miles.toLocaleString(),money(x.rpm)+'/mi',money(x.base),money(x.access),money(x.total)])));
   d.append(el('p','finance-week-total','Base pay: '+money(base)+' · Accessorials: '+money(acc)+' · Total carrier pay: '+money(base+acc)));root.append(d);
  });
 }
 async function invoices(){
  const root=$('dispatch-invoices-root');if(!root)return;root.replaceChildren(el('div','empty','Loading invoices…'));
  let q=supabase.from('dispatch_invoices').select('*').order('created_at',{ascending:false});if(isCarrier)q=q.eq('carrier_user_id',user.id);
  const {data,error}=await q;if(error){errorBox(root,'Invoices could not be loaded: '+error.message);return}root.replaceChildren();
  if(!data?.length){root.append(el('div','empty','No dispatch invoices have been generated yet.'));return}
  for(const inv of data){const d=el('details','card finance-week'),s=el('summary','finance-week-summary');s.append(el('strong','','Invoice #'+String(inv.invoice_number).padStart(6,'0')),el('span','',dateText(inv.week_start)+' – '+dateText(inv.week_end)),el('span','',money(inv.total_fee)+' due'));d.append(s);
   const {data:lines,error:le}=await supabase.from('dispatch_invoice_lines').select('*').eq('invoice_id',inv.id).order('delivery_date');
   if(le)d.append(el('div','empty','Invoice lines unavailable: '+le.message));else d.append(table(['Delivery Date','PO','PU State','DEL State','Revenue','Dispatch Fee','Total'],(lines||[]).map(x=>[dateText(x.delivery_date),x.po_number||'—',x.pickup_state||'—',x.delivery_state||'—',money(x.revenue),money(x.dispatch_fee),money(x.dispatch_fee)])));
   d.append(el('p','finance-week-total','Fee rate: '+Number(inv.fee_percent).toFixed(2)+'% · Base revenue: '+money(inv.total_revenue)+' · Dispatch fee due: '+money(inv.total_fee)));root.append(d);
  }
 }
 function lookup(rows){
  const root=$('lookup-workspace-root');if(!root)return;const search=$('load-lookup-search'),status=$('load-lookup-status'),from=$('load-lookup-from'),to=$('load-lookup-to');
  const draw=()=>{const term=search.value.trim().toLowerCase(),shown=rows.filter(x=>{if(status.value&&x.status!==status.value)return false;const dd=x.delivery?.appointment_date||'';if(from.value&&dd&&dd<from.value)return false;if(to.value&&dd&&dd>to.value)return false;const hay=[x.po_number,x.broker_name,x.broker_load_number,x.pickup?.city,x.pickup?.state,x.delivery?.city,x.delivery?.state].filter(Boolean).join(' ').toLowerCase();return !term||hay.includes(term)}).sort((a,b)=>(b.delivery?.appointment_date||b.pickup?.appointment_date||'').localeCompare(a.delivery?.appointment_date||a.pickup?.appointment_date||''));
   root.querySelector('.load-board-table-wrap')?.remove();root.querySelector('.empty')?.remove();if(!shown.length)root.append(el('div','empty','No loads match these filters.'));
   root.append(table(['Pickup Date','Delivery Date','PO','Lane','Broker','Status','Miles','RPM','Pay'],shown.map(x=>[dateText(x.pickup?.appointment_date),dateText(x.delivery?.appointment_date),x.po_number||'—',[x.pickup?.city,x.pickup?.state].filter(Boolean).join(', ')+' → '+[x.delivery?.city,x.delivery?.state].filter(Boolean).join(', '),x.broker_name||'—',String(x.status||'pending').replaceAll('_',' '),x.miles.toLocaleString(),money(x.rpm)+'/mi',money(x.total)])));
  };[search,status,from,to].forEach(x=>x.addEventListener('input',draw));draw();
 }
 async function feeSetting(){
  if(!isCarrier)return;const root=$('carrier-dispatch-fee-root');if(!root)return;
  const {data,error}=await supabase.from('carrier_billing_settings').select('dispatch_fee_percent').eq('carrier_user_id',user.id).maybeSingle();if(error){errorBox(root,'Fee setting unavailable. Apply the carrier finance migration first. '+error.message);return}
  const form=el('form','fee-setting-form'),label=el('label','','Agreed dispatch fee (%)'),input=el('input');input.type='number';input.min='0';input.max='100';input.step='0.01';input.required=true;input.value=data?.dispatch_fee_percent??10;
  const save=el('button','button primary','Save fee rate');save.type='submit';const msg=el('p','','Changes apply to future invoices only. Existing invoices retain their original calculations.');form.append(label,input,save,msg);
  form.addEventListener('submit',async e=>{e.preventDefault();const n=Number(input.value);if(!Number.isFinite(n)||n<0||n>100){msg.textContent='Enter a rate from 0 to 100.';return}save.disabled=true;const {error:e2}=await supabase.from('carrier_billing_settings').upsert({carrier_user_id:user.id,dispatch_fee_percent:n,updated_at:new Date().toISOString()},{onConflict:'carrier_user_id'});msg.textContent=e2?'Could not save: '+e2.message:'Saved. Future invoices will use '+n.toFixed(2)+'%.';save.disabled=false});root.replaceChildren(form);
 }
 async function generator(){
  if(!canGenerate)return;const root=$('dispatch-invoice-generator');if(!root)return;
  const form=el('form','card invoice-generator'),h=el('h3','','Generate weekly dispatch invoice'),cl=el('label','','Carrier'),select=el('select');select.id='dispatch-invoice-carrier';
  (carriers||[]).forEach(c=>{const o=el('option');o.value=c.user_id;o.textContent=c.business_name||c.user_id;select.append(o)});
  const dl=el('label','','Choose any date in the invoice week'),date=el('input');date.type='date';date.required=true;date.value=new Date().toISOString().slice(0,10);
  const preview=el('p',''),button=el('button','button primary','Generate Invoice'),msg=el('p','');button.type='submit';
  const update=()=>{const start=weekStart(date.value);preview.textContent='Invoice week: '+dateText(start)+' – '+dateText(plusDays(start,6))};date.addEventListener('change',update);update();
  form.append(h);if(!isCarrier)form.append(cl,select);form.append(dl,date,preview,button,msg);
  form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;msg.textContent='Generating invoice…';const start=weekStart(date.value),{data,error}=await supabase.rpc('generate_dispatch_invoice',{p_carrier_user_id:select.value,p_week_start:start});if(error)msg.textContent=error.message;else{const {data:invoice,error:readError}=await supabase.from('dispatch_invoices').select('invoice_number,total_fee').eq('id',data).single();msg.textContent=readError?'Invoice generated, but could not load its number: '+readError.message:'Invoice #'+String(invoice.invoice_number).padStart(6,'0')+' generated or already exists. Dispatch fee due: '+money(invoice.total_fee)}button.disabled=false;await invoices()});root.replaceChildren(form);
 }
 try{
  if(carrierError)throw carrierError;const rows=await getRows();finance(rows);lookup(rows);await feeSetting();await generator();await invoices();
 }catch(e){['finance-workspace-root','lookup-workspace-root','dispatch-invoices-root','carrier-dispatch-fee-root'].forEach(id=>{const root=$(id);if(root)errorBox(root,'Could not load workspace: '+e.message)})}
}
