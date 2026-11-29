import { apiFetch } from './auth'
import { useCallback, useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Copy, ExternalLink, Plus, RefreshCw, Table2, QrCode, AlertCircle, Check, Pencil, Save, X, Power } from 'lucide-react'

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
type TableRecord = { id:string; table_number:number|null; label:string; table_type:'dine_in'|'takeaway'; active:boolean; session_id:string|null; opened_at:string|null; guest_count:number|null; open_requests:number; qr_url?:string|null }
type CreatedQr = { label:string; url:string; persistent?:boolean }

const fieldStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  height: '42px',
  minHeight: '42px',
  boxSizing: 'border-box',
  padding: '10px 12px',
  border: '1px solid #D1D5DB',
  borderRadius: '8px',
  background: '#F9FAFB',
  color: '#111827',
  fontSize: '14px',
  lineHeight: '20px',
}

const fieldLabelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  minWidth: 0,
  color: '#374151',
  fontSize: '13px',
  fontWeight: 600,
}

export default function RestaurantTables({ initialSlug = '' }: { initialSlug?: string } = {}) {
  const [slug,setSlug] = useState(initialSlug)
  const [tables,setTables] = useState<TableRecord[]>([])
  const [state,setState] = useState<'idle'|'loading'|'ready'|'auth'|'forbidden'|'error'>('idle')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [creating,setCreating] = useState(false)
  const [addTableOpen,setAddTableOpen] = useState(false)
  const [createError,setCreateError] = useState('')
  const [label,setLabel] = useState('')
  const [number,setNumber] = useState('')
  const [kind,setKind] = useState<'dine_in'|'takeaway'>('dine_in')
  const [created,setCreated] = useState<CreatedQr|null>(null)
  const [qrImage,setQrImage] = useState('')
  const [qrError,setQrError] = useState('')
  const [editingId,setEditingId] = useState('')
  const [editLabel,setEditLabel] = useState('')
  const endpoint = slug.trim().toLowerCase()

  const request = useCallback(async (path:string, init?:RequestInit) => {
    const response = await apiFetch(`${API_BASE}/restaurant/${encodeURIComponent(endpoint)}${path}`, {
      ...init, credentials:'same-origin', cache:'no-store',
      headers:{ Accept:'application/json', ...(init?.body ? {'Content-Type':'application/json'} : {}), ...init?.headers },
    })
    let payload:any = {}
    try { payload = await response.json() } catch {}
    if (response.status===401) { setState('auth'); throw new Error('Sign in with your restaurant owner or manager account.') }
    if (response.status===403) { setState('forbidden'); throw new Error('Your account cannot manage restaurant tables.') }
    if (!response.ok) throw new Error(payload.error || 'Table request failed.')
    return payload
  },[endpoint])

  const load = useCallback(async () => {
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(endpoint)) { setError('Enter a valid restaurant slug.'); return }
    setBusy(true); setError(''); setState('loading')
    try { const payload=await request('/tables'); setTables(payload.tables||[]); setState('ready') }
    catch (e) { setState(s=>s==='auth'||s==='forbidden'?s:'error'); setError(e instanceof Error?e.message:'Could not load tables.') }
    finally { setBusy(false) }
  },[endpoint,request])

  useEffect(()=>{ setTables([]); setCreated(null); setQrImage(''); setQrError(''); setState('idle') },[endpoint])
  useEffect(()=>{ if(initialSlug) void load() },[initialSlug])

  useEffect(()=>{
    let cancelled=false
    if (!created?.url) { setQrImage(''); return }
    QRCode.toDataURL(created.url,{ errorCorrectionLevel:'H', margin:2, width:420, color:{dark:'#111827',light:'#ffffff'} })
      .then(value=>{ if(!cancelled) { setQrImage(value); setQrError('') } })
      .catch(()=>{ if(!cancelled) setQrError('QR artwork could not be generated on this device. You can still copy the secure link.') })
    return ()=>{ cancelled=true }
  },[created])

  async function createTable(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setCreateError('')
    const cleanLabel=label.trim()
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(endpoint)) { setCreateError('Restaurant workspace is not selected. Go back and open a restaurant before adding a table.'); return }
    if (!cleanLabel) { setCreateError('Enter a table name or label.'); return }
    if (cleanLabel.length>80) { setCreateError('Table label must be 80 characters or fewer.'); return }
    if (kind==='dine_in' && number.trim() && (!Number.isInteger(Number(number)) || Number(number)<1 || Number(number)>9999)) { setCreateError('Table number must be a whole number between 1 and 9999.'); return }
    setCreating(true); setError('')
    try {
      const payload=await request('/tables',{method:'POST',body:JSON.stringify({label:cleanLabel,table_type:kind,table_number:kind==='dine_in'&&number.trim()?Number(number):null})})
      if (!payload?.table?.id || !payload?.qr_token) throw new Error('The server returned an incomplete table response. Refresh the table list before retrying.')
      const url=window.location.origin+'/r/'+encodeURIComponent(endpoint)+'/'+encodeURIComponent(payload.qr_token)
      const newTable:TableRecord={...payload.table,table_number:payload.table.table_number??(kind==='dine_in'&&number.trim()?Number(number):null),label:payload.table.label||cleanLabel,table_type:payload.table.table_type||kind,active:payload.table.active!==false,session_id:null,opened_at:null,guest_count:null,open_requests:0,qr_url:payload.table.qr_url||url}
      setTables(current=>[newTable,...current.filter(item=>item.id!==newTable.id)])
      setState('ready'); setCreated({label:newTable.label,url}); setLabel(''); setNumber(''); setCreateError(''); setAddTableOpen(false)
      void request('/tables').then(refreshed=>{if(Array.isArray(refreshed.tables))setTables(refreshed.tables)}).catch(()=>{})
    } catch(e) { setCreateError(e instanceof Error?e.message:'Could not create table. Please try again.') }
    finally { setCreating(false) }
  }

  async function saveTable(tableId:string) {
    if (!editLabel.trim()) { setError('Enter a table label.'); return }
    setBusy(true); setError('')
    try {
      await request('/tables/'+encodeURIComponent(tableId),{method:'PATCH',body:JSON.stringify({label:editLabel.trim()})})
      setEditingId(''); setEditLabel('')
      await load()
    } catch(e) { setError(e instanceof Error?e.message:'Could not rename table.') }
    finally { setBusy(false) }
  }

  async function setTableActive(table:TableRecord,active:boolean) {
    const action=active?'activate':'deactivate'
    if (!active && table.session_id) { setError('Close the open session before deactivating this table.'); return }
    if (!window.confirm((active?'Activate ':'Deactivate ')+table.label+'?'+(active?' The table and its QR link will become available again.':' Guests will no longer be able to use its QR link. Past orders will be preserved.'))) return
    setBusy(true); setError('')
    try {
      await request('/tables/'+encodeURIComponent(table.id),{method:'PATCH',body:JSON.stringify({active})})
      await load()
    } catch(e) { setError(e instanceof Error?e.message:'Could not '+action+' table.') }
    finally { setBusy(false) }
  }

  async function copy(value:string) {
    try { await navigator.clipboard.writeText(value); setError('Copied to clipboard.') }
    catch { setError('Clipboard access is unavailable. Select and copy the link manually.') }
  }

  return <section className="panel restaurant-tables" style={{paddingTop:'12px',paddingBottom:'14px'}}>
    <div className="panel-heading" style={{paddingTop:'4px',paddingBottom:'10px',marginBottom:'10px',minHeight:'auto'}}>
      <div><h2 style={{margin:'0 0 3px'}}>Tables & QR access</h2><p style={{margin:0}}>Create table records and issue secure guest QR links.</p></div>
      <Table2 size={20}/>
    </div>
    {!initialSlug && <div className="restaurant-table-connect" style={{marginBottom:'12px',gap:'10px'}}>
      <label style={fieldLabelStyle}>Restaurant slug<input style={fieldStyle} value={slug} onChange={e=>setSlug(e.target.value)} placeholder="your-restaurant" autoCapitalize="none"/></label>
      <button type="button" className="button secondary" onClick={()=>void load()} disabled={busy}><RefreshCw size={15}/>{busy?'Loading':'Load tables'}</button>
    </div>}
    {state==='auth'&&<div className="restaurant-inline-error"><AlertCircle size={16}/>Owner sign-in required.</div>}
    {state==='forbidden'&&<div className="restaurant-inline-error"><AlertCircle size={16}/>Owner or manager access required.</div>}
    {error&&<p className="restaurant-table-message" role="status">{error}</p>}

    {created&&<div className="restaurant-qr-backdrop" role="presentation" onClick={()=>setCreated(null)}><section className="restaurant-qr-issued" role="dialog" aria-modal="true" aria-label={`QR code for ${created.label}`} onClick={event=>event.stopPropagation()}><div className="restaurant-qr-title"><QrCode size={18}/><b>{created.persistent?'Table QR code':'New guest QR link issued'}: {created.label}</b><button type="button" className="restaurant-qr-close" onClick={()=>setCreated(null)} aria-label="Close QR dialog"><X size={19}/></button></div><p>{created.persistent?'This demo QR can be reopened from the table list at any time.':'This secure token is shown only once. Save or print this QR now.'}</p><div className="restaurant-qr-print-card"><div className="restaurant-qr-print-brand">SCAN TO VIEW MENU</div>{qrImage?<img className="restaurant-qr-image" src={qrImage} alt={`Guest menu QR code for ${created.label}`}/>:<div className="restaurant-qr-image-placeholder">{qrError||"Generating QR code…"}</div>}<b>{created.label}</b><small>Scan with your phone camera to open the menu</small></div><div className="restaurant-qr-url">{created.url}</div>{qrError&&<p role="status">{qrError}</p>}<div className="restaurant-qr-actions"><button type="button" className="button secondary" onClick={()=>void copy(created.url)}><Copy size={15}/>Copy link</button><button type="button" className="button secondary" onClick={()=>window.print()} disabled={!qrImage}><QrCode size={15}/>Print table QR</button><a className="button secondary" href={created.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>Open guest menu</a></div></section></div>}
    <div className="restaurant-table-list-head"><h3>Restaurant tables <span>{tables.length} records</span></h3><button type="button" className="button primary small" onClick={()=>setAddTableOpen(value=>!value)} aria-expanded={addTableOpen}><Plus size={15}/>{addTableOpen?'Cancel':'Add table'}</button></div>
    {addTableOpen&&<form className="restaurant-table-form" onSubmit={createTable} noValidate style={{boxSizing:'border-box',width:'100%',padding:'14px',marginTop:'10px',marginBottom:'14px',display:'flex',flexDirection:'column',gap:'10px'}}>
      <h3 style={{display:'flex',alignItems:'center',gap:'7px',margin:'0 0 2px',fontSize:'16px'}}><Plus size={17}/> Add a table</h3>
      <label style={fieldLabelStyle}>Table label<input style={fieldStyle} value={label} onChange={e=>{setLabel(e.target.value);if(createError)setCreateError('')}} placeholder="e.g. Table 01 or Takeaway" maxLength={80} required aria-invalid={Boolean(createError&&!label.trim())}/></label>
      <div className="restaurant-table-form-row" style={{display:'flex',flexDirection:'row',alignItems:'flex-end',gap:'10px',width:'100%'}}>
        <label style={{...fieldLabelStyle,flex:kind==='dine_in'?'6 1 0':'1 1 100%',width:kind==='dine_in'?'60%':'100%'}}>Type<select style={{...fieldStyle,appearance:'auto'}} value={kind} onChange={e=>{setKind(e.target.value as 'dine_in'|'takeaway');setCreateError('')}}><option value="dine_in">Dine-in</option><option value="takeaway">Takeaway</option></select></label>
        {kind==='dine_in'&&<label style={{...fieldLabelStyle,flex:'4 1 0',width:'40%'}}>Table number<input style={{...fieldStyle,background:'#FFFFFF'}} type="number" min="1" max="9999" step="1" inputMode="numeric" value={number} onChange={e=>{setNumber(e.target.value);if(createError)setCreateError('')}} placeholder="Optional"/></label>}
      </div>
      {createError&&<p className="restaurant-inline-error" role="alert" style={{margin:0,padding:'9px 10px',borderRadius:'7px',display:'flex',alignItems:'flex-start',gap:'7px',lineHeight:1.4}}><AlertCircle size={15} style={{flexShrink:0,marginTop:'1px'}}/>{createError}</p>}
      <div style={{display:'flex',gap:'8px'}}><button type="button" className="button secondary" onClick={()=>{setAddTableOpen(false);setCreateError('')}} style={{minHeight:'42px'}}>Cancel</button><button type="submit" className="button primary restaurant-table-create-button" disabled={creating||busy||!endpoint} aria-busy={creating} style={{flex:1,minHeight:'42px',justifyContent:'center'}}>{creating?<><RefreshCw size={15} className="owner-comms-spin"/>Creating table…</>:'Create table & issue QR link'}</button></div>
      {!endpoint&&<p className="restaurant-table-hint" style={{margin:0}}>Select a restaurant workspace before creating tables.</p>}
    </form>}
    {state==='ready'&&tables.length===0&&<div className="restaurant-table-empty"><Table2 size={22}/><b>No tables yet</b><span>Create the first dine-in or takeaway table above.</span></div>}
    <div className="restaurant-table-list">{tables.map(table=><article className="restaurant-table-row" key={table.id}>
      <div className="restaurant-table-card-header">
        <div className="restaurant-table-icon"><Table2 size={18}/></div>
        <div className="restaurant-table-copy">
          {editingId===table.id?<input aria-label={'Rename '+table.label} value={editLabel} maxLength={80} onChange={e=>setEditLabel(e.target.value)}/>:<b>{table.label}</b>}
          <small>{table.table_type==='takeaway'?'Takeaway':'Dine-in'}{table.table_number? ` · #${table.table_number}`:''} · {table.session_id?'Session open':'No open session'}</small>
          {table.open_requests>0&&<small className="restaurant-table-requests">{table.open_requests} open requests</small>}
        </div>
        <span className={`restaurant-table-active-badge ${table.active?'active':'inactive'}`}>{table.active?'Active':'Inactive'}</span>
      </div>
      <div className="restaurant-table-actions">
        {editingId===table.id?<><button type="button" className="button secondary small" disabled={busy} onClick={()=>void saveTable(table.id)}><Save size={15}/>Save</button><button type="button" className="restaurant-table-icon-action" onClick={()=>setEditingId('')} aria-label="Cancel rename" title="Cancel"><X size={17}/></button></>:<>
          {table.qr_url&&<button type="button" className="restaurant-table-show-qr" onClick={()=>setCreated({label:table.label,url:new URL(table.qr_url!,window.location.origin).toString(),persistent:true})}><QrCode size={16}/>Show QR</button>}
          {table.active&&<button type="button" className="restaurant-table-icon-action" onClick={()=>{setEditingId(table.id);setEditLabel(table.label)}} aria-label={'Rename '+table.label} title="Rename"><Pencil size={17}/></button>}
          {table.active
            ? <button type="button" className="restaurant-table-icon-action danger" disabled={busy||Boolean(table.session_id)} onClick={()=>void setTableActive(table,false)} aria-label={'Deactivate '+table.label} title={table.session_id?'Close the session before deactivating':'Deactivate table'}><Power size={17}/></button>
            : <button type="button" className="restaurant-table-icon-action activate" disabled={busy} onClick={()=>void setTableActive(table,true)} aria-label={'Activate '+table.label} title="Activate table"><Power size={17}/></button>}
        </>}
      </div>
    </article>)}</div>
    <p className="restaurant-table-footnote"><Check size={14}/> Demo table QR links remain available here after refreshing. Other restaurants keep their secure one-time QR token behavior.</p>
  </section>
}
