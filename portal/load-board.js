import { initLoadHistoryImport } from './load-history-import.js';

export async function initLoadBoard({supabase,user,role,root,carrierUserId=null}) {
  if (!supabase || !user || !role || !root) return;
  const canManage = role === 'platform_owner' || role === 'dispatcher' || role === 'dispatcher_admin';
  const isDriver = role === 'driver';
  const fixedCarrierId = carrierUserId || (role === 'carrier' || role === 'carrier_admin' ? user.id : null);
  const $ = (tag, cls, value) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value !== undefined && value !== null) n.textContent = String(value);
    return n;
  };
  const button = (label, cls, fn) => {
    const b = $('button', cls || 'button', label); b.type = 'button'; b.addEventListener('click', fn); return b;
  };
  const safe = v => v === null || v === undefined || v === '' ? '—' : String(v);
  const money = v => v === null || v === undefined ? '—' : new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(v));
  const fmtDate = v => v ? new Date(v).toLocaleString() : 'Not entered';
  const statusText = s => ({pending:'Pending',booked:'Booked',in_transit:'In Transit',delivered:'Delivered',canceled:'Canceled'}[s] || 'Pending');
  const stopSchedule = st => [st?.appointment_date,st?.appointment_label || (st?.appointment_type==='fcfs'?'FCFS':(st?.appointment_start?fmtDate(st.appointment_start):''))].filter(Boolean).join(' · ') || 'Not entered';
  const notice = $('div','load-board-notice'); notice.hidden = true;
  const say = (msg,error=false) => { notice.textContent=msg; notice.className='load-board-notice'+(error?' error':''); notice.hidden=false; };
  const header = $('div','load-board-header');
  const intro = $('div'); intro.append($('h2','',isDriver?'My Assigned Loads':'Load Board'),$('p','',isDriver?'Loads assigned to you. Broker pay and dispatch financials are not shown.':fixedCarrierId?'Loads assigned to this carrier.':'Choose a carrier to work within its load board, or view all authorized carriers.'));
  header.append(intro);
  const tools = $('div','load-board-tools');
  const search = $('input','load-board-search'); search.type='search'; search.placeholder='Search PO, broker, city, or load number';
  const filter = $('select','load-board-filter'); [['','All statuses'],['pending','Pending'],['booked','Booked'],['in_transit','In Transit'],['delivered','Delivered'],['canceled','Canceled']].forEach(([v,t])=>filter.append(new Option(t,v)));
  const viewSelect = $('select','load-board-view');
  [['table','Table'],['compact','Compact list'],['cards','Cards']].forEach(([v,t])=>viewSelect.append(new Option(t,v)));
  viewSelect.setAttribute('aria-label','Load display view');
  try { const savedView=localStorage.getItem('tt-load-board-view'); viewSelect.value=['table','compact','cards'].includes(savedView)?savedView:'table'; } catch (_) { viewSelect.value='table'; }
  let activeCarrierId=fixedCarrierId||'';
  const boardCarrierSelect=$('select','load-board-filter');
  boardCarrierSelect.setAttribute('aria-label','Carrier workspace');
  boardCarrierSelect.append(new Option(fixedCarrierId?'Selected carrier':'All authorized carriers',''));
  if(canManage&&!fixedCarrierId){
    let carrierQuery=supabase.from('carrier_profiles').select('user_id,business_name,company_name,mc_number');
    if(role!=='platform_owner'){
      const {data:assigned,error:assignedError}=await supabase.from('dispatcher_carrier_assignments').select('carrier_user_id').eq('dispatcher_user_id',user.id);
      if(assignedError)say(assignedError.message,true);
      const ids=(assigned||[]).map(x=>x.carrier_user_id);
      carrierQuery=carrierQuery.in('user_id',ids.length?ids:['00000000-0000-0000-0000-000000000000']);
    }
    const {data:available,error:availableError}=await carrierQuery.order('business_name');
    if(availableError)say(availableError.message,true);
    (available||[]).forEach(carrier=>boardCarrierSelect.append(new Option((carrier.business_name||carrier.company_name||'Carrier')+(carrier.mc_number?' · MC '+carrier.mc_number:''),carrier.user_id)));
    boardCarrierSelect.value='';
    boardCarrierSelect.addEventListener('change',()=>{activeCarrierId=boardCarrierSelect.value;refresh()});
  }else{boardCarrierSelect.value=fixedCarrierId||'';boardCarrierSelect.disabled=true}
  tools.append(boardCarrierSelect,search,filter,viewSelect);
  if(canManage){
    const headerActions=$('div','load-board-header-actions');
    headerActions.append(
      button('Import Load History','button',()=>{if(importCard){importCard.hidden=!importCard.hidden;if(!importCard.hidden)importCard.scrollIntoView({behavior:'smooth',block:'start'})}}),
      button('Upload Rate Confirmation','button',()=>window.dispatchEvent(new CustomEvent('tt-open-rate-confirmation'))),
      button('Build Load +','button primary',()=>{formCard.hidden=!formCard.hidden; if(!formCard.hidden)formCard.scrollIntoView({behavior:'smooth',block:'start'});})
    );
    header.append(headerActions);
  }
  root.replaceChildren(header,notice,tools);
  const formCard = $('section','load-board-form card'); formCard.hidden=true;
  let importCard=null;
  const list = $('div','load-board-list');
  const loadPage = $('section','load-detail-page'); loadPage.hidden=true;
  root.append(formCard,list,loadPage);
  let sortState={key:'pickup',direction:'desc'};
  function openLoadPage(load,p,d,fin,detailPanel,accessorialEntries=[]){
    const back=button('← Back to Load Board','button',()=>{loadPage.hidden=true;list.hidden=false;tools.hidden=false;header.hidden=false;notice.hidden=false;});
    const broker=$('section','load-page-broker-card');
    broker.append($('small','','BROKER / BROKERAGE'),$('h2','',load.broker_name||'Broker not entered'));
    broker.append($('p','',load.broker_contact_name||'Booking contact not entered'));
    const contactLinks=$('div','load-page-contact-links');
    if(load.broker_phone){const a=$('a','',load.broker_phone);a.href='tel:'+load.broker_phone;contactLinks.append(a)}
    if(load.broker_email){const a=$('a','',load.broker_email);a.href='mailto:'+load.broker_email;contactLinks.append(a)}
    broker.append(contactLinks);
    const lane=$('section','load-page-lane');
    lane.append($('h1','',([p?.city,p?.state].filter(Boolean).join(', ')||'Pickup not entered')+' → '+([d?.city,d?.state].filter(Boolean).join(', ')||'Delivery not entered')));
    const metrics=$('div','load-page-metrics');
    [['Loaded miles',safe(load.miles)],['Deadhead miles',safe(load.deadhead_miles)],['Weight',load.weight_lbs?Number(load.weight_lbs).toLocaleString()+' lbs':'—']].forEach(([k,v])=>{const x=$('div');x.append($('small','',k),$('strong','',v));metrics.append(x)});
    lane.append(metrics);
    const finance=$('section','load-page-financial-card');
    finance.append($('h3','','Load Pay & Accessorials'));
    const base=fin?.carrier_pay;
    const rpm=base!=null&&Number(load.miles)>0?Number(base)/Number(load.miles):null;
    const payGrid=$('div','load-page-pay-grid');
    const accessorialTotal=accessorialEntries.reduce((sum,item)=>sum+Number(item.amount||0),0);
    [['Base carrier pay',money(base)],['Base RPM',rpm==null?'—':money(rpm)],['Accessorial payments',money(accessorialTotal)],['Total carrier pay',money((base==null?0:Number(base))+accessorialTotal)]].forEach(([k,v])=>{const x=$('div');x.append($('small','',k),$('strong','',v));payGrid.append(x)});
    finance.append(payGrid);
    const route=$('section','load-page-route-card');route.append($('h3','','Planned route'));
    const origin=[p?.address_line_1,p?.city,p?.state,p?.postal_code].filter(Boolean).join(', ');
    const destination=[d?.address_line_1,d?.city,d?.state,d?.postal_code].filter(Boolean).join(', ');
    if(origin&&destination){const map=$('a','button primary','Open route in Google Maps');map.href='https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(origin)+'&destination='+encodeURIComponent(destination)+'&travelmode=driving';map.target='_blank';map.rel='noopener';route.append(map);route.append($('p','','Route preview integration will be added with the mapping provider.'))}
    else route.append($('p','','Add complete pickup and delivery addresses to view the route.'));
    const heading=$('div','load-page-heading');heading.append(back,$('span','load-status load-status-'+load.status,statusText(load.status)));
    loadPage.replaceChildren(heading,broker,lane,finance,route);
    const accessorialBox=detailPanel.querySelector('.load-accessorials');if(accessorialBox)finance.append(accessorialBox);
    detailPanel.hidden=false;detailPanel.classList.add('load-page-existing-details');loadPage.append(detailPanel);
    header.hidden=true;notice.hidden=true;tools.hidden=true;formCard.hidden=true;list.hidden=true;loadPage.hidden=false;
    window.scrollTo({top:0,behavior:'instant'});
  }

  const carriers = fixedCarrierId ? [] : (canManage ? await loadCarriers() : []);
  async function loadCarriers(){
    let q=supabase.from('carrier_profiles').select('user_id,business_name,company_name,mc_number');
    if(role!=='platform_owner'){
      const {data:assigned,error:assignmentError}=await supabase.from('dispatcher_carrier_assignments').select('carrier_user_id').eq('dispatcher_user_id',user.id);
      if(assignmentError)throw assignmentError;
      const ids=(assigned||[]).map(x=>x.carrier_user_id);
      q=q.in('user_id',ids.length?ids:['00000000-0000-0000-0000-000000000000']);
    }
    const {data,error}=await q.order('business_name');
    if(error)throw error;
    return data||[];
  }
  let carrierChoices = carriers;
  const carrierName = id => carrierChoices.find(c=>c.user_id===id)?.business_name || carrierChoices.find(c=>c.user_id===id)?.company_name || 'Carrier';
  const selectedCarrier = fixedCarrierId;
  if(selectedCarrier){
    const {data,error}=await supabase.from('carrier_profiles').select('user_id,business_name,company_name,mc_number').eq('user_id',selectedCarrier).maybeSingle();
    if(error) say(error.message,true);
    carrierChoices=data?[data]:[];
  }

  if(canManage){
    importCard=await initLoadHistoryImport({supabase,user,carriers:carrierChoices,root,onNotice:say,onImported:async()=>{await refresh()}});
    if(importCard)root.insertBefore(importCard,list);
  }

  const carrierSelect = $('select',''); carrierSelect.append(new Option('Select carrier',''));
  carrierChoices.forEach(c=>carrierSelect.append(new Option((c.business_name||c.company_name||'Carrier')+' · MC '+(c.mc_number||'—'),c.user_id)));
  if(fixedCarrierId){carrierSelect.value=fixedCarrierId;carrierSelect.disabled=true;}

  const makeField=(label,name,type='text',placeholder='')=>{
    const wrap=$('label','load-field');wrap.append($('span','',label));
    const input= type==='select' ? $('select') : $('input');
    if(type!=='select')input.type=type;
    if(placeholder)input.placeholder=placeholder;
    input.name=name;wrap.append(input);return {wrap,input};
  };
  const fieldGrid=$('div','load-form-grid');
  const defs=[
    ['PO number','po_number'],['Broker load number','broker_load_number'],['Pickup number','pickup_number'],['BOL number','bol_number'],
    ['Broker / brokerage','broker_name'],['Broker contact','broker_contact_name'],['Broker phone','broker_phone','tel'],['Broker email','broker_email','email'],
    ['Commodity','commodity'],['Weight (lbs)','weight_lbs','number'],['Loaded miles','miles','number'],['Deadhead miles','deadhead_miles','number']
  ];
  const inputs={};
  for(const [label,name,type='text'] of defs){const f=makeField(label,name,type);if(type==='number'){f.input.min='0';f.input.step='0.01'}inputs[name]=f.input;fieldGrid.append(f.wrap)}
  const carrierWrap=$('label','load-field');carrierWrap.append($('span','','Carrier'));carrierWrap.append(carrierSelect);fieldGrid.prepend(carrierWrap);
  const driverWrap=$('label','load-field');driverWrap.append($('span','','Driver'));const driverSelect=$('select');driverSelect.append(new Option('Select driver',''));driverWrap.append(driverSelect);fieldGrid.append(driverWrap);
  const truckWrap=$('label','load-field');truckWrap.append($('span','','Saved truck profile'));const truckSelect=$('select');truckSelect.append(new Option('Select truck profile',''));truckWrap.append(truckSelect);fieldGrid.append(truckWrap);
  const stopHeading=$('div','load-form-section-title','Pickup and delivery');
  const stopGrid=$('div','load-stop-grid');
  const stopDefs=[['Pickup','pickup'],['Delivery','delivery']];
  const stopInputs={};
  for(const [label,prefix] of stopDefs){
    const card=$('div','load-stop-card');card.append($('h3','',label));
    const fds=[['Facility','facility_name'],['Address','address_line_1'],['City','city'],['State','state'],['ZIP','postal_code'],['Date and time','appointment_start','datetime-local'],['Hours / window','facility_hours']];
    stopInputs[prefix]={};
    for(const [caption,key,type='text'] of fds){
      const f=makeField(caption,prefix+'_'+key,type);stopInputs[prefix][key]=f.input;card.append(f.wrap);
    }
    const ap=makeField('Appointment type',prefix+'_appointment_type','select');
    ap.input.append(new Option('Appointment','appointment'),new Option('FCFS','fcfs'));
    stopInputs[prefix].appointment_type=ap.input;card.append(ap.wrap);
    const contact=makeField('Facility contact name',prefix+'_contact_name');
    const phone=makeField('Facility phone',prefix+'_contact_phone','tel');
    const email=makeField('Facility email',prefix+'_contact_email','email');
    const notes=makeField('Instructions / notes',prefix+'_instructions');
    for(const f of [contact,phone,email,notes]){stopInputs[prefix][f.input.name.replace(prefix+'_','')]=f.input;card.append(f.wrap)}
    stopGrid.append(card);
  }
  const financialHeading=$('div','load-form-section-title','Dispatcher financials');
  const financialGrid=$('div','load-form-grid');
  const pay=makeField('Carrier pay ($)','carrier_pay','number');pay.input.min='0';pay.input.step='0.01';
  const market=makeField('Market RPM','market_rpm','number');market.input.min='0';market.input.step='0.0001';
  const source=makeField('Market RPM source','market_rpm_source');
  const internal=makeField('Internal dispatch notes','internal_notes');inputs.internal_notes=internal.input;
  [pay,market,source,internal].forEach(f=>financialGrid.append(f.wrap));
  const actions=$('div','load-form-actions');
  const save=button('Save and publish load','button primary',()=>submitLoad());
  const cancel=button('Cancel','button',()=>{formCard.hidden=true});
  actions.append(save,cancel);
  formCard.append($('h3','','Build a load'),$('p','load-form-help','Enter the load information, assign the carrier and driver, and verify both stops before publishing. Rate-confirmation AI upload is a later phase.'),fieldGrid,stopHeading,stopGrid,financialHeading,financialGrid,actions);

  async function loadCarrierResources(id){
    driverSelect.replaceChildren(new Option('Select driver',''));
    truckSelect.replaceChildren(new Option('Select truck profile',''));
    if(!id)return;
    const [drivers,driverAccounts,trucks]=await Promise.all([
      supabase.from('carrier_drivers').select('id,display_name,driver_status').eq('carrier_user_id',id).eq('driver_status','active').order('display_name'),
      supabase.from('driver_profiles').select('user_id,full_name').eq('carrier_user_id',id).order('full_name'),
      supabase.from('carrier_truck_profiles').select('id,profile_name,profile_status').eq('carrier_user_id',id).eq('profile_status','active').order('profile_name')
    ]);
    if(drivers.error)throw drivers.error;if(driverAccounts.error)throw driverAccounts.error;if(trucks.error)throw trucks.error;
    (driverAccounts.data||[]).forEach(d=>driverSelect.append(new Option((d.full_name||'Driver')+' · Portal login','profile:'+d.user_id)));
    (drivers.data||[]).forEach(d=>driverSelect.append(new Option((d.display_name||'Driver')+' · Employee profile','record:'+d.id)));
    (trucks.data||[]).forEach(t=>truckSelect.append(new Option(t.profile_name,t.id)));
  }
  if(canManage && carrierSelect.value) await loadCarrierResources(carrierSelect.value).catch(e=>say(e.message,true));
  carrierSelect.addEventListener('change',()=>loadCarrierResources(carrierSelect.value).catch(e=>say(e.message,true)));

  async function submitLoad(){
    const carrierId=carrierSelect.value;
    if(!carrierId)return say('Select a carrier before creating a load.',true);
    const pickupCity=stopInputs.pickup.city.value.trim(), pickupState=stopInputs.pickup.state.value.trim();
    const deliveryCity=stopInputs.delivery.city.value.trim(), deliveryState=stopInputs.delivery.state.value.trim();
    if(!pickupCity||!pickupState||!deliveryCity||!deliveryState)return say('Enter pickup and delivery cities and states.',true);
    save.disabled=true;save.textContent='Saving…';
    let loadId=null;
    try{
      const driverChoice=driverSelect.value||'';
      const payload={carrier_user_id:carrierId,
        driver_id:driverChoice.startsWith('record:')?driverChoice.slice(7):null,
        driver_user_id:driverChoice.startsWith('profile:')?driverChoice.slice(8):null,
        truck_profile_id:truckSelect.value||null,
        created_by:user.id,status:'pending',internal_notes:inputs.internal_notes.value.trim()||null};
      for(const key of ['po_number','broker_load_number','pickup_number','bol_number','broker_name','broker_contact_name','broker_phone','broker_email','commodity'])payload[key]=inputs[key].value.trim()||null;
      for(const key of ['weight_lbs','miles','deadhead_miles'])payload[key]=inputs[key].value?Number(inputs[key].value):null;
      const {data:load,error}=await supabase.from('dispatch_loads').insert(payload).select('id').single();
      if(error)throw error;loadId=load.id;
      const stops=[];
      for(const [index,prefix] of ['pickup','delivery'].entries()){
        const v=stopInputs[prefix];
        stops.push({load_id:loadId,stop_order:index+1,stop_type:prefix,facility_name:v.facility_name.value.trim()||null,
          address_line_1:v.address_line_1.value.trim()||null,city:v.city.value.trim(),state:v.state.value.trim(),postal_code:v.postal_code.value.trim()||null,
          appointment_type:v.appointment_type.value,appointment_start:v.appointment_start.value?new Date(v.appointment_start.value).toISOString():null,
          facility_hours:v.facility_hours.value.trim()||null,contact_name:v.contact_name.value.trim()||null,
          contact_phone:v.contact_phone.value.trim()||null,contact_email:v.contact_email.value.trim()||null,instructions:v.instructions.value.trim()||null});
      }
      const {error:stopError}=await supabase.from('dispatch_load_stops').insert(stops);if(stopError)throw stopError;
      const financial={load_id:loadId,carrier_pay:pay.input.value?Number(pay.input.value):null,
        market_rpm:market.input.value?Number(market.input.value):null,market_rpm_source:source.input.value.trim()||null,
        updated_by:user.id,updated_at:new Date().toISOString()};
      const {error:finError}=await supabase.from('dispatch_load_financials').insert(financial);if(finError)throw finError;
      const {error:publishError}=await supabase.from('dispatch_loads').update({status:'booked'}).eq('id',loadId);if(publishError)throw publishError;
      Object.values(inputs).forEach(input=>input.value='');Object.values(stopInputs).forEach(group=>Object.values(group).forEach(input=>input.value=''));pay.input.value='';market.input.value='';source.input.value='';if(fixedCarrierId)carrierSelect.value=fixedCarrierId;driverSelect.value='';truckSelect.value='';formCard.hidden=true;
      say('Load created and published.');await refresh();
    }catch(e){
      say((loadId?'Load saved as a draft, but the remaining setup did not finish: ':'Could not create load: ')+(e.message||e),true);
    }finally{save.disabled=false;save.textContent='Save and publish load'}
  }
  // Form fields are independent controls; prevent accidental page submission from browser Enter key.
  fieldGrid.addEventListener('keydown',e=>{if(e.key==='Enter' && e.target.tagName!=='TEXTAREA')e.preventDefault()});

  async function refresh(){
    list.replaceChildren($('div','load-board-loading','Loading loads…'));
    let query=supabase.from('dispatch_loads').select('*').order('created_at',{ascending:false});
    if(activeCarrierId)query=query.eq('carrier_user_id',activeCarrierId);
    const {data:loads,error}=await query;
    if(error){list.replaceChildren($('div','load-board-empty',error.message));return}
    const ids=(loads||[]).map(x=>x.id);
    let financials=[],stops=[],documents=[],accessorials=[];
    const driverNames=new Map(),driverAccountNames=new Map();
    if(!isDriver && loads?.length){const carrierIds=[...new Set(loads.map(x=>x.carrier_user_id))];const [driverRows,accountRows]=await Promise.all([
      supabase.from('carrier_drivers').select('id,display_name').in('carrier_user_id',carrierIds),
      supabase.from('driver_profiles').select('user_id,full_name').in('carrier_user_id',carrierIds)
    ]);if(driverRows.error)say(driverRows.error.message,true);if(accountRows.error)say(accountRows.error.message,true);(driverRows.data||[]).forEach(x=>driverNames.set(x.id,x.display_name));(accountRows.data||[]).forEach(x=>driverAccountNames.set(x.user_id,x.full_name))}
    if(ids.length){
      const [f,s,d,a]=await Promise.all([
        isDriver?Promise.resolve({data:[]}):supabase.from('dispatch_load_financials').select('*').in('load_id',ids),
        supabase.from('dispatch_load_stops').select('*').in('load_id',ids).order('stop_order'),
        supabase.from('dispatch_load_documents').select('*').in('load_id',ids).order('uploaded_at',{ascending:false}),
        isDriver?Promise.resolve({data:[]}):supabase.from('dispatch_load_accessorials').select('*').in('load_id',ids).order('created_at')
      ]);
      if(f.error) say(f.error.message,true);if(s.error)say(s.error.message,true);if(d.error)say(d.error.message,true);if(a.error)say(a.error.message,true);
      financials=f.data||[];stops=s.data||[];documents=d.data||[];accessorials=a.data||[];
    }
    const finById=new Map(financials.map(x=>[x.load_id,x]));
    const stopById=new Map();stops.forEach(s=>{if(!stopById.has(s.load_id))stopById.set(s.load_id,[]);stopById.get(s.load_id).push(s)});
    const docById=new Map();documents.forEach(d=>{if(!docById.has(d.load_id))docById.set(d.load_id,[]);docById.get(d.load_id).push(d)});
    const accessorialById=new Map();accessorials.forEach(a=>{if(!accessorialById.has(a.load_id))accessorialById.set(a.load_id,[]);accessorialById.get(a.load_id).push(a)});
    const term=search.value.trim().toLowerCase(),state=filter.value;
    let shown=(loads||[]).filter(l=>{
      if(state&&l.status!==state)return false;
      const ss=stopById.get(l.id)||[];
      const hay=[l.po_number,l.broker_load_number,l.broker_name,...ss.flatMap(s=>[s.city,s.state,s.facility_name])].filter(Boolean).join(' ').toLowerCase();
      return !term||hay.includes(term);
    });
    const stopDate=(load,type)=>{const st=(stopById.get(load.id)||[]).find(x=>x.stop_type===type);return st?.appointment_date||(st?.appointment_start?String(st.appointment_start).slice(0,10):'')};
    shown.sort((a,b)=>{const av=sortState.key==='pickup'?stopDate(a,'pickup'):stopDate(a,'delivery');const bv=sortState.key==='pickup'?stopDate(b,'pickup'):stopDate(b,'delivery');return (av||'').localeCompare(bv||'')*(sortState.direction==='asc'?1:-1)});
    list.replaceChildren();
    const tableMode=viewSelect.value==='table';
    let tableBody=null;
    if(tableMode){
      const wrap=$('div','load-board-table-wrap'),table=$('table','load-board-table'),thead=$('thead'),headRow=$('tr');
      [['Pickup date','pickup'],['Delivery date','delivery'],['PO / Load','po'],['Pickup','pickupCity'],['Delivery','deliveryCity'],['Broker','broker'],['Driver','driver'],['Miles','miles'],['Deadhead','deadhead'],['Gross pay','pay'],['RPM','rpm'],['Status','status']].forEach(([label,key])=>{const th=$('th','load-board-sort-header',label+(sortState.key===key?(sortState.direction==='asc'?' ↑':' ↓'):''));if(key==='pickup'||key==='delivery')th.addEventListener('click',()=>{sortState={key,direction:sortState.key===key&&sortState.direction==='asc'?'desc':'asc'};refresh()});headRow.append(th)});
      thead.append(headRow);table.append(thead);tableBody=$('tbody');table.append(tableBody);wrap.append(table);list.append(wrap);
    }
    if(!shown.length){list.append($('div','load-board-empty','No loads match this view yet. Use Build Load to create the first record.'));return}
    for(const load of shown){
      const ss=stopById.get(load.id)||[],p=ss.find(x=>x.stop_type==='pickup'),d=ss.find(x=>x.stop_type==='delivery'),fin=finById.get(load.id);
      const card=$('article','load-board-card'+(viewSelect.value==='compact'?' load-board-card-compact':''));
      const top=$('div','load-card-top');
      const name=$('div');name.append($('strong','',load.po_number||load.broker_load_number||'Load '+load.id.slice(0,8)),$('span','',safe(load.broker_name)));
      const badge=$('span','load-status load-status-'+load.status,statusText(load.status));
      top.append(name,badge);
      const route=$('div','load-route');
      const from=$('div');from.append($('small','','PICKUP'),$('strong','',[p?.city,p?.state].filter(Boolean).join(', ')||'Not entered'),$('span','',stopSchedule(p)));
      const arrow=$('span','load-route-arrow','→');
      const to=$('div');to.append($('small','','DELIVERY'),$('strong','',[d?.city,d?.state].filter(Boolean).join(', ')||'Not entered'),$('span','',stopSchedule(d)));
      route.append(from,arrow,to);
      const meta=$('div','load-card-meta');
      const metaValues=[['Carrier',carrierName(load.carrier_user_id)],['Driver',isDriver?'You':(driverAccountNames.get(load.driver_user_id)||driverNames.get(load.driver_id)||'Unassigned')],['Miles',safe(load.miles)],['Deadhead',safe(load.deadhead_miles)],['Weight',load.weight_lbs?Number(load.weight_lbs).toLocaleString()+' lb':'—']];
      if(!fixedCarrierId && canManage)metaValues[0][1]=carrierName(load.carrier_user_id);
      metaValues.forEach(([k,v])=>{const x=$('div');x.append($('small','',k),$('strong','',v));meta.append(x)});
      if(!isDriver && fin){const x=$('div');x.append($('small','','Gross carrier pay'),$('strong','',money(fin.carrier_pay)));meta.append(x);const calculatedRpm=(load.miles>0&&fin.carrier_pay!=null)?'$'+(Number(fin.carrier_pay)/Number(load.miles)).toFixed(2):(fin.source_rpm!=null?'$'+Number(fin.source_rpm).toFixed(2):'—');const rpm=$('div');rpm.append($('small','','Carrier RPM'),$('strong','',calculatedRpm));meta.append(rpm)}
      const detailPanel=$('div','load-detail-panel');detailPanel.hidden=true;
      detailPanel.append($('h3','','Load details'));
      const info=$('div','load-detail-grid');
      const pairs=[['PO number',load.po_number],['Broker load #',load.broker_load_number],['Pickup #',load.pickup_number],['BOL #',load.bol_number],['Broker',load.broker_name],['Broker contact',load.broker_contact_name],['Broker phone',load.broker_phone],['Broker email',load.broker_email],['Commodity',load.commodity],['Weight',load.weight_lbs],['Loaded miles',load.miles],['Deadhead',load.deadhead_miles],['Status',statusText(load.status)],['Assigned driver',isDriver?'You':(driverAccountNames.get(load.driver_user_id)||driverNames.get(load.driver_id)||'Unassigned')]];
      if(!isDriver&&fin){const calculatedRpm=(load.miles>0&&fin.carrier_pay!=null)?'$'+(Number(fin.carrier_pay)/Number(load.miles)).toFixed(2):(fin.source_rpm??'—');pairs.push(['Gross carrier pay',money(fin.carrier_pay)],['Calculated RPM',calculatedRpm],['Market RPM',fin.market_rpm??'—'],['Market RPM source',fin.market_rpm_source??'Not provided']);}
      if(load.load_notes)pairs.push(['Load notes',load.load_notes]);
      pairs.forEach(([k,v])=>{const x=$('div');x.append($('small','',k),$('strong','',safe(v)));info.append(x)});
      detailPanel.append(info);
      if(canManage){const statusRow=$('div','load-status-editor');const statusSelect=$('select');[['pending','Pending'],['booked','Booked'],['in_transit','In Transit'],['delivered','Delivered'],['canceled','Canceled']].forEach(([v,t])=>statusSelect.append(new Option(t,v)));statusSelect.value=load.status;const updateStatus=button('Update status','button',async()=>{updateStatus.disabled=true;const {error}=await supabase.from('dispatch_loads').update({status:statusSelect.value}).eq('id',load.id);updateStatus.disabled=false;if(error)say(error.message,true);else{say('Load status updated.');await refresh()}});statusRow.append($('span','','Status'),statusSelect,updateStatus);detailPanel.append(statusRow)}
      for(const st of ss){
        const box=$('div','load-detail-stop');box.append($('h4','',st.stop_type.toUpperCase()+' · '+(st.facility_name||'Facility')));
        const address=[st.address_line_1,st.address_line_2,st.city,st.state,st.postal_code].filter(Boolean).join(', ');
        box.append($('p','',address||'Address not entered'));
        if(address){const links=$('div','load-inline-links');const copy=button('Copy address','button',()=>{if(!navigator.clipboard)return say('Clipboard access is unavailable in this browser.',true);navigator.clipboard.writeText(address).then(()=>say('Address copied.')).catch(()=>say('Could not copy address.',true))});const map=$('a','button','Open map');map.href='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(address);map.target='_blank';map.rel='noopener';links.append(copy,map);box.append(links)}
        box.append($('p','',stopSchedule(st)),$('p','',st.facility_hours||''),$('p','',st.instructions||''));
        if(st.contact_phone){const a=$('a','','Call facility');a.href='tel:'+st.contact_phone;box.append(a)}
        if(st.contact_email){const a=$('a','','Email facility');a.href='mailto:'+st.contact_email;box.append(a)}
        detailPanel.append(box);
      }
      if(!isDriver){
        const entries=accessorialById.get(load.id)||[];
        const box=$('div','load-accessorials');box.append($('h4','','Additional Charges & Payments'));
        if(entries.length){for(const entry of entries){const row=$('div','load-accessorial-row');row.append($('span','',(entry.accessorial_type||'other').replaceAll('_',' ')+' · '+(entry.description||entry.payment_status)));row.append($('strong','',money(entry.amount)));box.append(row)}}
        else box.append($('p','','No additional payments recorded.'));
        if(canManage){
          const form=$('form','load-accessorial-form');const type=$('select');[['detention','Detention'],['layover','Layover'],['tonu','TONU'],['lumper','Lumper'],['stop_off','Stop-off'],['driver_assist','Driver assist'],['other','Other']].forEach(([v,t])=>type.append(new Option(t,v)));
          const amount=$('input');amount.type='number';amount.min='0.01';amount.step='0.01';amount.placeholder='Amount';amount.required=true;
          const description=$('input');description.type='text';description.placeholder='Description / notes';
          const add=$('button','button primary','Add payment');add.type='submit';form.append(type,amount,description,add);
          form.addEventListener('submit',async e=>{e.preventDefault();const value=Number(amount.value);if(!Number.isFinite(value)||value<=0)return say('Enter a valid accessorial amount.',true);add.disabled=true;const {error}=await supabase.from('dispatch_load_accessorials').insert({load_id:load.id,accessorial_type:type.value,amount:value,description:description.value.trim()||null,created_by:user.id});add.disabled=false;if(error)say(error.message,true);else{say('Additional payment added.');await refresh()}});
        }
        detailPanel.append(box);
      }
      const docs=docById.get(load.id)||[];
      if(docs.length){const docBox=$('div','load-detail-docs');docBox.append($('h4','','Documents'));for(const doc of docs){const row=$('div','load-document-row');row.append($('span','',doc.file_name+' · '+doc.document_type.replaceAll('_',' ')));const open=button('Open','button',async()=>{const {data,error}=await supabase.storage.from(doc.storage_bucket||'load-documents').createSignedUrl(doc.file_path,300);if(error)say(error.message,true);else window.open(data.signedUrl,'_blank','noopener')});row.append(open);docBox.append(row)}detailPanel.append(docBox)}
      if(canManage){
        const upload=$('form','load-document-upload');const type=$('select');[['rate_confirmation','Rate confirmation'],['info_sheet','Info sheet'],['bol','BOL'],['receipt','Receipt'],['other','Other']].forEach(([v,t])=>type.append(new Option(t,v)));
        const file=$('input');file.type='file';file.accept='.pdf,.jpg,.jpeg,.png';file.required=true;
        upload.append(type,file);const upBtn=$('button','button','Upload document');upBtn.type='submit';upload.append(upBtn);
        upload.addEventListener('submit',async e=>{e.preventDefault();if(!file.files[0])return;upBtn.disabled=true;try{const f=file.files[0];if(!['application/pdf','image/jpeg','image/png'].includes(f.type)||f.size>52428800)throw new Error('Use a PDF, JPG, or PNG under 50 MB.');const path=load.id+'/'+crypto.randomUUID()+'-'+f.name.replace(/[^a-zA-Z0-9._-]+/g,'-');const {error:u}=await supabase.storage.from('load-documents').upload(path,f,{contentType:f.type,upsert:false});if(u)throw u;const {error:ins}=await supabase.from('dispatch_load_documents').insert({load_id:load.id,document_type:type.value,file_name:f.name,file_path:path,content_type:f.type,uploaded_by:user.id});if(ins){await supabase.storage.from('load-documents').remove([path]);throw ins}say('Document uploaded.');await refresh()}catch(e){say(e.message,true)}finally{upBtn.disabled=false}});
        detailPanel.append(upload);
      }
      card.append(top,route,meta,detailPanel);
      if(tableMode){
        const row=$('tr','load-board-table-row');
        const driverLabel=isDriver?'You':(driverAccountNames.get(load.driver_user_id)||driverNames.get(load.driver_id)||'Unassigned');
        const rpmValue=(!isDriver&&fin&&load.miles>0&&fin.carrier_pay!=null)?'$'+(Number(fin.carrier_pay)/Number(load.miles)).toFixed(2):(!isDriver&&fin&&fin.source_rpm!=null?'$'+Number(fin.source_rpm).toFixed(2):'—');
        const cells=[p?.appointment_date||(p?.appointment_start?String(p.appointment_start).slice(0,10):'—'),d?.appointment_date||(d?.appointment_start?String(d.appointment_start).slice(0,10):'—'),load.po_number||load.broker_load_number||'Load '+load.id.slice(0,8),[p?.city,p?.state].filter(Boolean).join(', ')||'—',[d?.city,d?.state].filter(Boolean).join(', ')||'—',load.broker_name||'—',driverLabel,safe(load.miles),safe(load.deadhead_miles),isDriver?'—':money(fin?.carrier_pay),isDriver?'—':rpmValue,statusText(load.status)];
        cells.forEach((value,index)=>row.append($('td',index===2?'load-board-table-po':'',value)));
        row.addEventListener('click',()=>openLoadPage(load,p,d,fin,detailPanel,accessorialById.get(load.id)||[]));row.tabIndex=0;row.setAttribute('role','button');row.setAttribute('aria-label','Open load '+(load.po_number||load.id));row.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openLoadPage(load,p,d,fin,detailPanel,accessorialById.get(load.id)||[])}});tableBody.append(row);
      } else {card.addEventListener('click',e=>{if(e.target.closest('button,a,input,select'))return;openLoadPage(load,p,d,fin,detailPanel,accessorialById.get(load.id)||[])});card.style.cursor='pointer';list.append(card)}
    }
  }
  search.addEventListener('input',()=>refresh());filter.addEventListener('change',()=>refresh());
  viewSelect.addEventListener('change',()=>{try{localStorage.setItem('tt-load-board-view',viewSelect.value)}catch(_){};refresh()});
  window.addEventListener('tt-loads-updated',refresh);
  await refresh();
}

