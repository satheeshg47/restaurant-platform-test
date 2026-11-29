import { useEffect, useState } from 'react'
import { apiFetch } from './auth'
const API=(import.meta.env.VITE_API_BASE_URL||'/api').replace(/\/$/,'')
type Lead={id:string;business_name:string;instagram_handle:string|null;phone:string|null;city:string;outreach_channel:string;status:string;created_at:string}
export default function PartnerLeads(){
 const [leads,setLeads]=useState<Lead[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(''),[invite,setInvite]=useState('')
 async function refresh(){try{const r=await apiFetch(API+'/admin/partner-leads',{headers:{Accept:'application/json'},cache:'no-store'});if(!r.ok)throw new Error(r.status===403?'Super Admin access required.':'Lead queue unavailable.');const p=await r.json();setLeads(Array.isArray(p.leads)?p.leads:[]);setError('')}catch(e){setError(e instanceof Error?e.message:'Unable to load leads.')}}
 useEffect(()=>{void refresh()},[])
 async function createInvite(id:string){setBusy(id);setError('');setInvite('');try{const r=await apiFetch(API+'/admin/partner-leads/'+id+'/invite',{method:'POST',headers:{Accept:'application/json'},cache:'no-store'});const p=await r.json();if(!r.ok)throw new Error(p.error||'Invite creation failed.');setInvite(p.invite.url);await refresh()}catch(e){setError(e instanceof Error?e.message:'Invite creation failed.')}finally{setBusy('')}}
 return <section className="panel"><div className="panel-heading"><div><span className="eyebrow">PARTNER PIPELINE</span><h2>Restaurant leads</h2><p>Qualified leads arrive from an external, policy-compliant discovery runner. Instagram scraping does not run in this Worker.</p></div><button className="button secondary small" onClick={()=>void refresh()}>Refresh</button></div>
 {error&&<p role="alert" className="signin-error">{error}</p>}
 {invite&&<div className="feature-note"><b>One-time onboarding link</b><p style={{overflowWrap:'anywhere'}}>{invite}</p><button className="button primary" onClick={()=>void navigator.clipboard?.writeText(invite)}>Copy invite link</button><small>Shown once. Expires in seven days. Generate a new link if it is lost.</small></div>}
 {!leads.length&&!error?<div className="empty-activity">No partner leads received yet.</div>:<div className="monitoring-event-list">{leads.map(lead=><article className="monitoring-event" key={lead.id}><div><b>{lead.business_name}</b><small>{lead.city} · {lead.outreach_channel} · {lead.status}</small><small>{lead.instagram_handle?'@'+lead.instagram_handle:'No Instagram handle'} · {lead.phone||'No phone'}</small></div><button className="button secondary small" disabled={busy===lead.id||lead.status==='converted'||lead.status==='declined'} onClick={()=>void createInvite(lead.id)}>{busy===lead.id?'Creating…':'Generate onboarding link'}</button></article>)}</div>}
 <p className="service-health-footnote">External integration endpoint: POST /api/integrations/partner-leads · Requires X-Partner-Secret. Configure PARTNER_INGEST_SECRET before connecting a runner.</p></section>
}
