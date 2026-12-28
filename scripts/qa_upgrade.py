def seed_v8(cdp):
    print('v8',cdp.evaluate('''new Promise((ok,fail)=>{
      const r=indexedDB.open('san-martin-pos',8);
      r.onupgradeneeded=()=>{for(const name of ['catalog','sale_drafts','pending_payments','offline_access','shift_cache','offline_orders','offline_shift_events','offline_cancellations','print_jobs']){
        const keyPath=name==='offline_cancellations'?'order_uuid':['offline_orders','print_jobs'].includes(name)?'uuid':'key';
        const st=r.result.createObjectStore('pos_'+name,{keyPath});
        if(['pending_payments','sale_drafts','offline_orders','offline_cancellations'].includes(name))st.put({[keyPath]:'test-v8',amount:4567});
      }};
      r.onsuccess=()=>{r.result.close();ok(8)};r.onerror=()=>fail(r.error);
    })'''))

def verify_v9(cdp):
    result=cdp.evaluate('''new Promise((ok,fail)=>{const r=indexedDB.open('san-martin-pos');r.onsuccess=async()=>{
      const db=r.result;
      const data=await Promise.all(['pending_payments','sale_drafts','offline_orders','offline_cancellations'].map(name=>new Promise(resolve=>{const req=db.transaction('pos_'+name).objectStore('pos_'+name).get('test-v8');req.onsuccess=()=>resolve(req.result?.amount)})));
      ok([db.version,db.objectStoreNames.length,...data]);db.close()
    };r.onerror=()=>fail(r.error)})''')
    print('v9',result)
    assert result==[9,11,4567,4567,4567,4567]
