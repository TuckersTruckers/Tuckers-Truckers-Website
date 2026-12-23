const COMPANY_DEFAULT="Tucker's Truckers LLC";
const $=id=>document.getElementById(id);

export async function initOwnerDispatcherCompanyProfile({supabase,user,root=$('dispatcher-company-profile-root')}={}){
 if(!root)return;
 const form=document.createElement('form');form.className='card dispatcher-company-form';
 const intro=document.createElement('p');intro.textContent='Manage the company information carriers see when they open your Dispatcher card. Select Hide for any item you do not want shared.';
 form.append(intro);
 const fields=[
  ['company_name','Company name','text',false],
  ['contact_name','Contact name','text',true],
  ['phone','Business phone','tel',true],
  ['email','Business email','email',true]
 ];
 const controls={};
 for(const [key,label,type,canHide] of fields){
  const wrap=document.createElement('div');wrap.className='dispatcher-company-field';
  const title=document.createElement('label');title.textContent=label;title.htmlFor='dispatcher-company-'+key;
  const input=document.createElement('input');input.id='dispatcher-company-'+key;input.type=type;input.required=key==='company_name';input.value=key==='company_name'?COMPANY_DEFAULT:'';
  wrap.append(title,input);controls[key]=input;
  if(canHide){const hideLabel=document.createElement('label');hideLabel.className='dispatcher-hide-option';const check=document.createElement('input');check.type='checkbox';check.id='dispatcher-company-hide-'+key;hideLabel.append(check,document.createTextNode('Hide'));wrap.append(hideLabel);controls['hide_'+key]=check}
  else {const hideLabel=document.createElement('label');hideLabel.className='dispatcher-hide-option';const check=document.createElement('input');check.type='checkbox';check.id='dispatcher-company-hide-'+key;hideLabel.append(check,document.createTextNode('Hide'));wrap.append(hideLabel);controls['hide_'+key]=check}
  form.append(wrap);
 }
 const actions=document.createElement('div');actions.className='carrier-actions';
 const save=document.createElement('button');save.type='submit';save.className='button primary';save.textContent='Save company profile';
 const status=document.createElement('p');status.className='dispatcher-company-status';status.setAttribute('role','status');
 actions.append(save);form.append(actions,status);root.replaceChildren(form);
 const {data,error}=await supabase.from('dispatcher_company_profiles').select('*').eq('dispatcher_user_id',user.id).maybeSingle();
 if(error){status.textContent='Could not load your dispatcher company profile: '+error.message;save.disabled=true;return}
 if(data){for(const key of ['company_name','contact_name','phone','email'])controls[key].value=data[key]||'';for(const key of ['company_name','contact_name','phone','email'])controls['hide_'+key].checked=Boolean(data['hide_'+key])}
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(!form.reportValidity())return;
  save.disabled=true;status.textContent='Saving…';
  const payload={dispatcher_user_id:user.id,company_name:controls.company_name.value.trim(),contact_name:controls.contact_name.value.trim()||null,phone:controls.phone.value.trim()||null,email:controls.email.value.trim()||null,hide_company_name:controls.hide_company_name.checked,hide_contact_name:controls.hide_contact_name.checked,hide_phone:controls.hide_phone.checked,hide_email:controls.hide_email.checked,updated_at:new Date().toISOString()};
  const {error:saveError}=await supabase.from('dispatcher_company_profiles').upsert(payload,{onConflict:'dispatcher_user_id'});
  status.textContent=saveError?'Could not save your profile: '+saveError.message:'Company profile saved. Carriers will see only the information you have not hidden.';
  save.disabled=false;
 });
}

export async function initCarrierDispatcherCards({supabase,carrierUserId,root=$('dispatchers-root')}={}){
 if(!root)return;
 root.replaceChildren();
 const {data:assignments,error}=await supabase.from('dispatcher_carrier_assignments').select('dispatcher_user_id').eq('carrier_user_id',carrierUserId);
 if(error){root.textContent='Dispatcher information could not be loaded: '+error.message;return}
 const ids=[...new Set((assignments||[]).map(x=>x.dispatcher_user_id))];
 if(!ids.length){root.textContent='No dispatcher has been assigned to this carrier account yet.';return}
 const [{data:profiles,error:profileError},{data:fees,error:feeError}]=await Promise.all([
  supabase.from('dispatcher_company_profiles').select('dispatcher_user_id,company_name,contact_name,phone,email,hide_company_name,hide_contact_name,hide_phone,hide_email').in('dispatcher_user_id',ids),
  supabase.from('carrier_billing_settings').select('carrier_user_id,dispatch_fee_percent').eq('carrier_user_id',carrierUserId).maybeSingle()
 ]);
 if(profileError){root.textContent='Dispatcher company profiles could not be loaded: '+profileError.message;return}
 if(feeError){root.textContent='Dispatch fee information could not be loaded: '+feeError.message;return}
 const byId=new Map((profiles||[]).map(x=>[x.dispatcher_user_id,x]));
 for(const id of ids){
  const p=byId.get(id)||{company_name:COMPANY_DEFAULT};
  const details=document.createElement('details');details.className='card dispatcher-company-card';
  const summary=document.createElement('summary');summary.textContent=p.hide_company_name?'Dispatcher':(p.company_name||COMPANY_DEFAULT);
  const body=document.createElement('div');body.className='dispatcher-company-card-body';
  const fields=[['Contact',p.contact_name,p.hide_contact_name],['Phone',p.phone,p.hide_phone],['Email',p.email,p.hide_email]];
  for(const [label,value,hidden] of fields){if(hidden||!value)continue;const line=document.createElement('p');const strong=document.createElement('strong');strong.textContent=label+': ';line.append(strong,document.createTextNode(value));body.append(line)}
  const fee=document.createElement('small');fee.className='dispatcher-fee';fee.textContent='Dispatch fee '+Number(fees?.dispatch_fee_percent??10).toFixed(2).replace(/\\.?0+$/,'')+'%';body.append(fee);
  details.append(summary,body);root.append(details);
 }
}
